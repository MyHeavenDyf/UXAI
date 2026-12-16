import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { SessionID } from "@/session/schema"
import * as Log from "@opencode-ai/core/util/log"
import { RuntimeSessionMap } from "./session-map"
import { evaluate } from "@/permission/evaluate"
import type { Ruleset } from "@/permission"

const log = Log.create({ service: "runtime-approval" })

/**
 * Product permission keys for DSH tools whose DSH name differs (the inverse of
 * the preset plugin's alias table in `packages/octo-agent-tools`).
 */
const PERMISSION_KEY: Record<string, string> = {
  webfetch: "web_fetch",
  task: "subagent",
  question: "ask_user_question",
  todowrite: "todo_write",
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
      // differ from the product permission key are checked under both names
      // (ninth review P1-28).
      const specific = policy.filter(
        (rule) => !(rule.permission === "*" && rule.pattern === "*" && rule.action === "allow"),
      )
      const key = PERMISSION_KEY[params.toolName] ?? params.toolName
      const allowed = [key, params.toolName].some((name) => evaluate(name, "*", specific).action === "allow")
      return allowed ? "allowed-once" : "rejected"
    }

    const mapping = RuntimeSessionMap.get(params.sessionId)
    if (!mapping) {
      // Unknown session: never grant an approval silently.
      log.warn("approval for unmapped session", { sessionId: params.sessionId, toolName: params.toolName })
      return "cancelled"
    }

    const id = PermissionID.ascending()
    inflight.set(id, { dshSessionID: params.sessionId, directory: mapping.directory })

    try {
      await WithInstance.provide({
        directory: mapping.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              // The product ruleset applies exactly as in the in-tree loop:
              // an agent-level deny is final, an allow settles silently and
              // only an unmatched rule waits for the user (ninth review P1-27).
              const agents = yield* Agent.Service
              const agent = yield* agents
                .get(mapping.agent ?? (yield* agents.defaultAgent()))
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
              const ruleset = Permission.merge(agent?.permission ?? [])
              const denied = [params.toolName, PERMISSION_KEY[params.toolName]]
                .filter((key): key is string => key !== undefined)
                .some((key) => evaluate(key, "*", ruleset).action === "deny")
              if (denied) return yield* Effect.fail(new Error(`denied by the agent ruleset: ${params.toolName}`))
              const permission = yield* Permission.Service
              // A cancel that arrived while this request was still being set up
              // must not leave an approval nobody can answer (ninth review P1-13).
              if (inflight.get(id)?.cancelled !== undefined) return yield* Effect.fail(new Error("approval cancelled before it was shown"))
              yield* permission.ask({
                id,
                sessionID: SessionID.make(mapping.octoSessionID),
                permission: params.toolName,
                patterns: [params.toolName],
                metadata: {
                  runtime: "dsh",
                  ...(params.callId === undefined ? {} : { callId: params.callId }),
                  ...(params.reason === undefined ? {} : { reason: params.reason }),
                },
                always: [],
                ruleset,
              })
            }),
          ),
      })
      return "allowed-once"
    } catch (error) {
      const cancelled = inflight.get(id)?.cancelled
      if (cancelled !== undefined) return cancelled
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
