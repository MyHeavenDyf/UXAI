import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import * as Log from "@opencode-ai/core/util/log"
import { RuntimeSessionMap, governedAgent } from "./session-map"
import { evaluate } from "@/permission/evaluate"
import type { Ruleset } from "@/permission"
import { deniedByRuleset, permissionKeys, productKey } from "./permission-alias"

const log = Log.create({ service: "runtime-approval" })

/**
 * M10-C-5: the alias table and the deny decision live in
 * `./permission-alias` — the host is the only side that judges them; the
 * preset plugin forwards the mask it computes.
 */

/** The only outcomes DSH accepts for `approval/request`. */
export type ApprovalOutcome = "allowed-once" | "rejected" | "cancelled"

/** Parameters DSH sends with `approval/request`. */
export type ApprovalParams = {
  sessionId: string
  toolName: string
  callId?: string
  reason?: string
}

type Inflight = {
  dshSessionID: string
  directory: string
  /** Set by `cancelSession` so the resolution reason survives the rejection. */
  cancelled?: ApprovalOutcome
}

const inflight = new Map<PermissionID, Inflight>()
/**
 * M10-A-6: an approval nobody answers must not wait forever. Without a limit,
 * a session that keeps calling gated tools while no client is watching grew
 * `inflight` (and the product's pending permission registry) without bound and
 * DSH waited on a request that could never be answered.
 */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60_000
/** Hard cap on concurrent asks; beyond it a request is refused (fail closed). */
export const DEFAULT_MAX_INFLIGHT = 64

function envNumber(name: string, fallback: number) {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/** How long one ask waits for a human; `OCTO_APPROVAL_TIMEOUT_MS` overrides. */
export function approvalTimeoutMs() {
  return envNumber("OCTO_APPROVAL_TIMEOUT_MS", DEFAULT_APPROVAL_TIMEOUT_MS)
}

/** How many asks may be pending at once; `OCTO_APPROVAL_MAX_INFLIGHT` overrides. */
export function maxInflight() {
  return envNumber("OCTO_APPROVAL_MAX_INFLIGHT", DEFAULT_MAX_INFLIGHT)
}

/**
 * Run one operation on the product Permission service through AppRuntime.
 *
 * The runtime bridge asks through AppRuntime while the HTTP reply routes use
 * their own Effect layer; under the effect-httpapi backend those layers build
 * separate Permission services. Resolving through AppRuntime keeps the pending
 * ask answerable no matter which layer mounts the route.
 */
const withPermission = <A>(directory: string, run: (permission: Permission.Interface) => Effect.Effect<A>) =>
  WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          return yield* run(permission)
        }),
      ),
  })

/** Marker for an ask that reached its limit without an answer. */
class ApprovalTimeoutError extends Error {}

/**
 * Headless rules for unattended runs (schedule). When present, the policy is
 * authoritative: `allow` grants the call, everything else is rejected, and the
 * product UI is never asked (a scheduled run must not wait for a human).
 */
const policies = new Map<string, Ruleset>()

/**
 * DSH escalation requests (`dsh-sandbox/escalation.ts`) arrive with a reason of
 * `escalate sandbox to <mode>…`. An escalation is a far stronger grant than the
 * tool's ordinary in-sandbox permission: the product ruleset's `write: allow`
 * style rules were written for sandboxed calls and must NOT settle an
 * escalation silently (R1 E2E: a danger-full-access retry was auto-granted
 * with no prompt). Escalation asks therefore ride their own `sandbox` key —
 * only an explicit sandbox rule can auto-settle them — while the underlying
 * tool's deny rules still apply first (fail closed).
 */
const ESCALATION_REASON_PREFIX = "escalate sandbox to "

/** Whether one DSH approval request is a sandbox-mode escalation. */
function isEscalation(params: ApprovalParams) {
  return (params.reason ?? "").startsWith(ESCALATION_REASON_PREFIX)
}

/**
 * DSH approvals (P0-06).
 *
 * DSH asks the host before running a gated operation. Rather than inventing a
 * second approval surface, the request is routed into the product's existing
 * `Permission` service: that publishes `permission.asked`, keeps the pending
 * ask in its registry and is answered through the existing
 * `POST /session/:id/permission/:id` route — so every current client (TUI,
 * desktop, web) shows and answers it with no UI change.
 *
 * The mapping to DSH's outcome vocabulary is:
 *   ask resolved  → "allowed-once"
 *   ask rejected  → "rejected"
 *   runtime gone  → "cancelled" (fail closed)
 */
export const Approvals = {
  /**
   * Ask the user and wait for the decision. The returned promise settles only
   * when the user answers or the session is cancelled/closed.
   */
  /** Install a headless rule set for one runtime session (schedule). */
  registerPolicy(dshSessionID: string, ruleset: Ruleset | undefined) {
    if (ruleset === undefined || ruleset.length === 0) policies.delete(dshSessionID)
    else policies.set(dshSessionID, ruleset)
  },

  clearPolicy(dshSessionID: string) {
    policies.delete(dshSessionID)
  },

  async request(params: ApprovalParams): Promise<ApprovalOutcome> {
    // Unattended session: evaluate the frozen rules instead of the UI. Anything
    // not explicitly allowed fails closed.
    const policy = policies.get(params.sessionId)
    if (policy !== undefined) {
      // Unattended sessions: anything not explicitly allowed is rejected. A
      // blanket `*: allow` rule (agent defaults) must not let arbitrary DSH
      // tools through; only a tool-specific allow counts. DSH tool names that
      // differ from the product permission key are checked under every name of
      // the pair (ninth review P1-28), and a deny on either side wins.
      const specific = policy.filter(
        (rule) => !(rule.permission === "*" && rule.pattern === "*" && rule.action === "allow"),
      )
      // Escalations grant only on an explicit sandbox-key allow; the tool's own
      // deny (checked below on every alias) still wins.
      const names = isEscalation(params) ? ["sandbox"] : permissionKeys(params.toolName)
      if (deniedByRuleset(params.toolName, policy)) return "rejected"
      const allowed = names.some((name) => evaluate(name, "*", specific).action === "allow")
      return allowed ? "allowed-once" : "rejected"
    }

    const mapping = RuntimeSessionMap.get(params.sessionId)
    if (!mapping) {
      // Unknown session: never grant an approval silently.
      log.warn("approval for unmapped session", { sessionId: params.sessionId, toolName: params.toolName })
      return "cancelled"
    }

    // M10-A-6: a peer that floods gated calls while nobody answers must not
    // grow the registry — beyond the cap the call is refused, never queued.
    if (inflight.size >= maxInflight()) {
      log.warn("approval refused: too many approvals in flight", {
        sessionId: params.sessionId,
        toolName: params.toolName,
        inflight: inflight.size,
      })
      return "rejected"
    }

    const id = PermissionID.ascending()
    inflight.set(id, { dshSessionID: params.sessionId, directory: mapping.directory })

    const ask = Effect.gen(function* () {
      // The product ruleset applies exactly as in the in-tree loop
      // (`Permission.merge(agent.permission, session.permission ?? [])`,
      // see `src/session/prompt.ts`): a deny is final, an allow settles
      // silently and only an unmatched rule waits for the user
      // (ninth review P1-27).
      const agents = yield* Agent.Service
      // M9-15: a delegated child is governed by the DSH agent preset it
      // was delegated to, not by the default agent.
      const recorded = governedAgent(mapping)
      const named = yield* (
        recorded === undefined ? agents.defaultAgent() : Effect.succeed(recorded)
      ).pipe(Effect.catch(() => Effect.succeed(undefined)))
      const agent =
        named === undefined
          ? undefined
          : yield* agents.get(named).pipe(Effect.catch(() => Effect.succeed(undefined)))
      // An unknown agent is a configuration error: there is no policy to
      // evaluate, so the call is refused instead of asking the user (an
      // empty ruleset must never be read as "nothing configured").
      if (!agent) {
        log.warn("approval for a session whose agent is not configured", {
          sessionId: params.sessionId,
          agent: named ?? recorded,
          toolName: params.toolName,
        })
        return yield* Effect.fail(new Error(`agent "${named ?? recorded}" is not configured`))
      }
      const sessions = yield* Session.Service
      const session = yield* sessions
        .get(SessionID.make(mapping.octoSessionID))
        .pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!session) {
        log.warn("approval for a session that no longer exists", {
          sessionId: params.sessionId,
          octoSessionID: mapping.octoSessionID,
        })
      }
      const ruleset = Permission.merge(agent.permission, session?.permission ?? [])
      // Deny wins across every name of the tool: an alias on one side of
      // the pair must not be bypassed by an allow on the other.
      const denied = deniedByRuleset(params.toolName, ruleset)
      if (denied) return yield* Effect.fail(new Error(`denied by the agent ruleset: ${params.toolName}`))
      // An escalation's ask evaluates only rules written for the sandbox key
      // exactly (M15 T2's plugin_manager precedent: the default ruleset's
      // blanket `*: allow` must never settle a danger-full-access grant; the
      // deny check above already ran the tool's own rules). A durable
      // always-allow answer writes `sandbox: allow`, which still applies.
      const askRuleset = isEscalation(params)
        ? ruleset.filter((rule) => rule.permission === "sandbox")
        : ruleset
      const permission = yield* Permission.Service
      // A cancel that arrived while this request was still being set up
      // must not leave an approval nobody can answer (ninth review P1-13).
      if (inflight.get(id)?.cancelled !== undefined) return yield* Effect.fail(new Error("approval cancelled before it was shown"))
      yield* permission.ask({
        id,
        sessionID: SessionID.make(mapping.octoSessionID),
        // Asked under the product key so rulesets written with it apply.
        // Escalations ride the dedicated `sandbox` key instead: an ordinary
        // `write: allow` rule must not silently settle a danger-full-access
        // grant — only an explicit sandbox rule (or the human) can.
        permission: isEscalation(params) ? "sandbox" : productKey(params.toolName),
        patterns: [isEscalation(params) ? "sandbox" : productKey(params.toolName)],
        metadata: {
          runtime: "dsh",
          ...(params.callId === undefined ? {} : { callId: params.callId }),
          ...(params.reason === undefined ? {} : { reason: params.reason }),
        },
        // M10-A-6: DSH only has a one-shot grant (`allowed-once`), so the
        // durable "always allow" lives in the product's own ruleset — the
        // same option the in-tree loop offers. It stays under the preset:
        // the deny check above runs on every alias of the tool first, so a
        // grant can never override an agent or session deny.
        always: ["*"],
        ruleset: askRuleset,
      })
    })

    try {
      await WithInstance.provide({
        directory: mapping.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.timeoutOrElse(
              ask,
              {
                duration: approvalTimeoutMs(),
                // Interrupting the ask runs its finalizer, so the product
                // prompt is withdrawn instead of being left answerable.
                orElse: () =>
                  Effect.fail(
                    new ApprovalTimeoutError(
                      `approval for "${params.toolName}" timed out after ${approvalTimeoutMs()}ms`,
                    ),
                  ),
              },
            ),
          ),
      })
      // M12-2-6: an answer that races the session stop must not grant the tool.
      const cancelled = inflight.get(id)?.cancelled
      if (cancelled !== undefined) return cancelled
      return "allowed-once"
    } catch (error) {
      const cancelled = inflight.get(id)?.cancelled
      if (cancelled !== undefined) return cancelled
      if (error instanceof ApprovalTimeoutError) {
        log.warn("approval timed out without an answer", {
          sessionId: params.sessionId,
          toolName: params.toolName,
          error: String(error),
        })
        return "rejected"
      }
      log.info("approval rejected", { sessionId: params.sessionId, toolName: params.toolName, error: String(error) })
      return "rejected"
    } finally {
      inflight.delete(id)
    }
  },

  /**
   * Answer a pending runtime approval through the AppRuntime service.
   * Returns false when this request is not a runtime approval, so the HTTP
   * route can fall through to its own layer's pending table.
   */
  async reply(requestID: PermissionID, reply: Permission.Reply, message?: string) {
    const entry = inflight.get(requestID)
    if (!entry) return false
    await withPermission(entry.directory, (permission) =>
      permission.reply({ requestID, reply, ...(message === undefined ? {} : { message }) }),
    )
    return true
  },

  /**
   * Fail every pending approval of a DSH session closed. Used when the session
   * is cancelled or the runtime is disposed, so a dead process never leaves the
   * UI waiting on a decision.
   */
  cancelSession(dshSessionID: string, outcome: ApprovalOutcome = "cancelled") {
    for (const [id, entry] of inflight) {
      if (entry.dshSessionID !== dshSessionID) continue
      entry.cancelled = outcome
      void withPermission(entry.directory, (permission) =>
        permission.reply({ requestID: id, reply: "reject", message: "runtime closed" }),
      ).catch((error) => {
        // With the set-up race closed, a failed reply is a real anomaly.
        log.warn("approval reply after cancel failed", { id: String(id), error: String(error) })
      })
    }
  },

  /** The unattended rule set of a session, if one is installed (schedules never wait for a human). */
  policyFor(dshSessionID: string) {
    return policies.get(dshSessionID)
  },

  /** Pending DSH approvals (product session ids, for diagnostics). */
  pending(dshSessionID?: string) {
    return [...inflight.entries()]
      .filter(([, entry]) => dshSessionID === undefined || entry.dshSessionID === dshSessionID)
      .map(([id, entry]) => ({ id: String(id), dshSessionID: entry.dshSessionID }))
  },
}

export * as RuntimeApproval from "./approval"
