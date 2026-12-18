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

const log = Log.create({ service: "runtime-approval" })

/**
 * DSH tool names that differ from their product permission key, as
 * `[DSH name, product key]` pairs — the same aliases `src/runtime/memory.ts`
 * and the preset plugin `packages/octo-agent-tools` use. DSH sends its own
 * names (`web_fetch`, `subagent`, `ask_user_question`, `todo_write`) while
 * product rulesets are written with the product keys (`webfetch`, `task`,
 * `question`, `todowrite`), so a rule on either side has to bind the call.
 */
const ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["web_fetch", "webfetch"],
  ["subagent", "task"],
  ["ask_user_question", "question"],
  ["todo_write", "todowrite"],
]

/** Every permission key a DSH tool name may be governed by (itself plus its alias). */
function permissionKeys(toolName: string) {
  const pair = ALIASES.find(([dsh, product]) => dsh === toolName || product === toolName)
  return pair ? [...new Set([toolName, pair[0], pair[1]])] : [toolName]
}

/** The product permission key a DSH tool name is asked under (itself when it has no alias). */
function productKey(toolName: string) {
  return ALIASES.find(([dsh]) => dsh === toolName)?.[1] ?? toolName
}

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

/** Marker for an ask that reached its limit without an answer. */
class ApprovalTimeoutError extends Error {}

/**
 * Headless rules for unattended runs (schedule). When present, the policy is
 * authoritative: `allow` grants the call, everything else is rejected, and the
 * product UI is never asked (a scheduled run must not wait for a human).
 */
const policies = new Map<string, Ruleset>()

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
      const names = permissionKeys(params.toolName)
      if (names.some((name) => evaluate(name, "*", policy).action === "deny")) return "rejected"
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
      const denied = permissionKeys(params.toolName).some(
        (key) => evaluate(key, "*", ruleset).action === "deny",
      )
      if (denied) return yield* Effect.fail(new Error(`denied by the agent ruleset: ${params.toolName}`))
      const permission = yield* Permission.Service
      // A cancel that arrived while this request was still being set up
      // must not leave an approval nobody can answer (ninth review P1-13).
      if (inflight.get(id)?.cancelled !== undefined) return yield* Effect.fail(new Error("approval cancelled before it was shown"))
      yield* permission.ask({
        id,
        sessionID: SessionID.make(mapping.octoSessionID),
        // Asked under the product key so rulesets written with it apply.
        permission: productKey(params.toolName),
        patterns: [productKey(params.toolName)],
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
        ruleset,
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
   * Fail every pending approval of a DSH session closed. Used when the session
   * is cancelled or the runtime is disposed, so a dead process never leaves the
   * UI waiting on a decision.
   */
  cancelSession(dshSessionID: string, outcome: ApprovalOutcome = "cancelled") {
    for (const [id, entry] of inflight) {
      if (entry.dshSessionID !== dshSessionID) continue
      entry.cancelled = outcome
      void WithInstance.provide({
        directory: entry.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const permission = yield* Permission.Service
              yield* permission.reply({ requestID: id, reply: "reject", message: "runtime closed" })
            }),
          ),
      }).catch((error) => {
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
