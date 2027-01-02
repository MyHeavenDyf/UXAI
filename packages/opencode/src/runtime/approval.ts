import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import * as Log from "@opencode-ai/core/util/log"
import { RuntimeSessionMap, governedAgent, type RuntimeSessionMapping } from "./session-map"
import { evaluate } from "@/permission/evaluate"
import type { Ruleset } from "@/permission"
import { deniedByRuleset, permissionKeys, productKey } from "./permission-alias"

const log = Log.create({ service: "runtime-approval" })

/**
 * DSH tools the host gates itself in every session. DSH's workspace-write
 * preset runs in-workspace bash and file writes without an approval/request, so
 * the product's own permission UI is the only place a user decision can happen.
 */
export const NATIVE_GATED_TOOLS: ReadonlySet<string> = new Set(["bash", "write", "edit", "apply_patch"])

/**
 * The ruleset a host-gated native write is asked under (`manual` = the call
 * came through the host's own tool gate, not through a DSH approval/request).
 *
 * A blanket allow (the agent default `*: allow`) must not admit a file write
 * silently: the product's manual-approval mode would have nothing to answer and
 * the user could not refuse it. An explicit rule for the tool — an agent's
 * `write: "allow"`, a session rule, a deny — still decides; only the blanket
 * case gets an `ask`. Bash and DSH's own approval requests keep the ruleset.
 */
export function nativeWriteRuleset(toolName: string, ruleset: Ruleset, manual = false): Ruleset {
  const key = productKey(toolName)
  if (!manual || toolName === "bash" || ruleset.some((rule) => rule.permission === key)) return ruleset
  return [...ruleset, { permission: key, pattern: "*", action: "ask" }]
}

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
  /** A mapping resolved for this call only; it is never written to the registry. */
  mapping?: RuntimeSessionMapping
}

type Inflight = {
  parents: string[]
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

  async request(
    params: ApprovalParams,
    gate?: { previous?: string; command?: string; signal: AbortSignal; manual?: boolean },
  ): Promise<ApprovalOutcome> {
    const replay = gate?.previous
    // Unattended session: evaluate the frozen rules instead of the UI. Anything
    // not explicitly allowed fails closed.
    const mapping = params.mapping ?? RuntimeSessionMap.get(params.sessionId)
    const parents = mapping?.parentDSHSessionID && NATIVE_GATED_TOOLS.has(params.toolName)
      ? [mapping.parentDSHSessionID, ...RuntimeSessionMap.ancestry(mapping.parentDSHSessionID)]
      : []
    const policy = policies.get(params.sessionId)
    if (replay && policy) return "rejected"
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
      if (deniedByRuleset(params.toolName, policy)) return "rejected"
      const allowed = names.some((name) => evaluate(name, gate?.command ?? "*", specific).action === "allow")
      if (!allowed) return "rejected"
      if (!parents.length) return "allowed-once"
    }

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
    inflight.set(id, { dshSessionID: params.sessionId, directory: mapping.directory, parents })

    const ask = Effect.gen(function* () {
      // The product ruleset applies exactly as in the in-tree loop
      // (`Permission.merge(agent.permission, session.permission ?? [])`,
      // see `src/session/prompt.ts`): a deny is final, an allow settles
      // silently and only an unmatched rule waits for the user
      // (ninth review P1-27).
      const agents = yield* Agent.Service
      const sessions = yield* Session.Service
      // A native delegated write must satisfy every ancestor as well as
      // the child's own preset. Ask once on the visible root session.
      const chain = [mapping, ...parents.map((id) => RuntimeSessionMap.resolve(id))]
      const root = chain.at(-1)
      if (!root || (parents.length && root.parentDSHSessionID))
        return yield* Effect.fail(new Error("incomplete approval ancestry"))
      const key = productKey(params.toolName)
      const pattern = gate?.command ?? key
      const decisions: Ruleset = []
      for (const owner of chain) {
        if (!owner) return yield* Effect.fail(new Error("unknown approval ancestor"))
        const recorded = governedAgent(owner)
        const named = recorded ?? (yield* agents.defaultAgent())
        const agent = yield* agents.get(named)
        if (!agent) return yield* Effect.fail(new Error(`agent "${named}" is not configured`))
        const session = yield* sessions.get(SessionID.make(owner.octoSessionID))
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
        const rules = nativeWriteRuleset(
          params.toolName,
          Permission.merge(agent.permission, session?.permission ?? []),
          gate?.manual === true,
        )
        const decision = evaluate(key, pattern, rules)
        if (deniedByRuleset(params.toolName, rules) || decision.action === "deny")
          return yield* Effect.fail(new Error(`denied by the agent ruleset: ${params.toolName}`))
        const policy = policies.get(owner.dshSessionID)
        if (policy && (replay || evaluate(key, pattern, policy.filter((rule) => rule.permission === key)).action !== "allow" ||
          deniedByRuleset(params.toolName, policy)))
          return yield* Effect.fail(new Error("denied by unattended parent"))
        decisions.push(decision)
      }
      const ruleset = [decisions.find((rule) => rule.action === "ask") ?? decisions[0]!]
      if (parents.length && chain.some((owner) => owner && policies.has(owner.dshSessionID)) && ruleset[0]?.action !== "allow")
        return yield* Effect.fail(new Error("unattended delegation requires explicit approval"))
      const permission = yield* Permission.Service
      // A cancel that arrived while this request was still being set up
      // must not leave an approval nobody can answer (ninth review P1-13).
      if (inflight.get(id)?.cancelled !== undefined) return yield* Effect.fail(new Error("approval cancelled before it was shown"))
      yield* permission.ask({
        id,
        sessionID: SessionID.make(root.octoSessionID),
        // Asked under the product key so rulesets written with it apply.
        permission: replay ? "retry_interrupted_tool" : productKey(params.toolName),
        patterns: [gate?.command ?? productKey(params.toolName)],
        ...(replay && { manualOnly: true }),
        metadata: {
          runtime: "dsh",
          ...(parents.length ? { delegatedSessionID: mapping.octoSessionID } : {}),
          ...(replay && { previousCallId: replay }),
          ...(params.callId === undefined ? {} : { callId: params.callId }),
          ...(params.reason === undefined ? {} : { reason: params.reason }),
        },
        // M10-A-6: DSH only has a one-shot grant (`allowed-once`), so the
        // durable "always allow" lives in the product's own ruleset — the
        // same option the in-tree loop offers. It stays under the preset:
        // the deny check above runs on every alias of the tool first, so a
        // grant can never override an agent or session deny.
        always: replay ? [] : ["*"],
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
            { signal: gate?.signal },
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
      if (entry.dshSessionID !== dshSessionID && !entry.parents.includes(dshSessionID)) continue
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
