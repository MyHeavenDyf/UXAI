import path from "node:path"
import { existsSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Auth } from "@/auth"
import { AgentRuntime } from "./adapter"
import { startModelBridge, type ModelBridge } from "./model-bridge"
import { startToolBridge, type ToolBridge } from "./tool-bridge"
import { startMcpBridge, type McpBridge } from "./mcp-bridge"
import { listRuntimeAgents, startAgentBridge, type AgentBridge } from "./agent-bridge"
import { startTaskBridge, type TaskBridge } from "./task-bridge"
import { PLAN_TOOL_IDS } from "./plan-tools"
import { ensureSessionMapping, resolveSessionMappingForApproval } from "./session-resolve"
import { RuntimeInstances, readOrCreateHostID } from "./runtime-registry"
import { Dispatch } from "./dispatch"
import { collectRuntimeEvents } from "./event-log"
import { extractForRuntimeSession, releaseMemorySessionState, sweepMemorySessionState } from "./memory"
import { RuntimeSessionMap } from "./session-map"
import { Approvals } from "./approval"
import { Questions } from "./question"
import { SessionStatus } from "@/session/status"
import { SessionID } from "@/session/schema"
import { ensureProfile, isDsh03, readDshVersion } from "./profile"
import { Global } from "@opencode-ai/core/global"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import {
  beginAutoContinue,
  bumpRecoveryEpoch,
  planRecoveryEpoch,
  clearAutoContinue,
  commitAutoContinue,
  planBelongsToDirectory,
  planDshSessionID,
  planOwner,
  recoverInterruptedPlans,
  stalledPlans,
  TaskPlan,
} from "./task-plan"
import { recoverInterruptedBoardPlans } from "./plan-board"
import { attachRuntimeEventBridge, releaseSessionState, sweepSessionState } from "./event-bridge"
import { RUNTIME_CAPABILITY_MATRIX } from "./capability"
import { SubmitGate } from "./submit-gate"
import { engineForSession, legacyRecoveryEligible } from "./engine"

const log = Log.create({ service: "runtime" })

/**
 * DSH capabilities the product UI actually opens (M10-C-6 / M11-0-11).
 *
 * `toolResultPruner` is mounted but has no product surface, so it stays
 * undeclared and `exposed` answers false. M13 opens the session Goal/Team
 * surface and the Jobs panel, so `agentTeams` and `jobs` are declared here in
 * the same batch. The list must change with the product entry that opens a
 * capability.
 */
const PRODUCT_EXPOSED_CAPABILITIES = [
  "subagents",
  "agentPresets",
  "mcpManager",
  "compaction",
  "tokenMeter",
  // M13: the session surface opens Goal/Team and the Jobs panel.
  "agentTeams",
  "jobs",
] as const

export type RuntimeStatus = {
  enabled: boolean
  mode?: RuntimeMode
  started: boolean
  pid?: number
  error?: string
  profile?: string
  dshHome?: string
  /** C22: the DSH version the last started runtime launched, for diagnostics. */
  dshVersion?: string
  modelBridge?: string
  toolBridge?: string
  mcpBridge?: string
  agentBridge?: string
  taskBridge?: string
  /** Workspaces with a live runtime (one DSH process each). */
  workspaces?: string[]
  /** Session capability matrix (native / overlay / unsupported). */
  sessionCapabilities?: typeof RUNTIME_CAPABILITY_MATRIX
}

type RuntimeEntry = {
  /** Absolute workspace directory. */
  directory: string
  /** Provider/model the DSH process was started with (its default session route). */
  provider: string
  model: string
  profile: string
  /** Profile default agent preset (the only preset a top-level SDK session gets). */
  defaultAgent?: string
  /** Registry id of the DSH instance that executes this workspace's steps (B04). */
  instanceID?: string
  runtime: AgentRuntime
  /** Releases the event bridge's per-session state with the runtime (M10-A-3). */
  detachEventBridge?: () => void
  bridges: {
    model: ModelBridge
    tool: ToolBridge
    mcp: McpBridge
    agent: AgentBridge
    task: TaskBridge
  }
  lastUsed: number
  /** In-flight turns; a busy runtime is never reclaimed (P1-04). */
  active: number
  /**
   * In-flight turns per DSH session. Idle notifications arrive per session, so
   * a per-runtime counter would let session A ending release session B's marker
   * (ninth review P1-02). `at` is the last activity seen for that session.
   */
  turns: Map<string, { count: number; at: number }>
}

/** A turn with no idle notification for this long is treated as lost. */
const TURN_STALE_MS = 6 * 60 * 60 * 1000

/** Drop turn markers that never received their idle notice; returns whether any changed. */
function pruneStaleTurns(entry: RuntimeEntry) {
  const now = Date.now()
  for (const [sessionID, turn] of entry.turns) {
    if (now - turn.at < TURN_STALE_MS) continue
    entry.active = Math.max(0, entry.active - turn.count)
    entry.turns.delete(sessionID)
  }
}

/**
 * Runtimes are scoped by workspace **and** the provider/model route they were
 * started with (R-64).
 *
 * DSH resolves skills, MCP servers, the tool allowlist and the working directory
 * per process, so two projects in one process would share them. Each workspace
 * therefore owns its own child process plus its own bridge servers. The same
 * workspace can host two sessions on different providers at the same time; a
 * single runtime has one default session route, so the first turn of a new
 * session would otherwise inherit the other provider. Keying the registry by
 * `directory + provider + model` gives every first turn a runtime started with
 * exactly the composer's route, while sessions of the same route still share a
 * process. The map is bounded (LRU) and idle entries are reclaimed.
 */
const runtimeKey = (directory: string, provider: string, model: string) =>
  `${path.resolve(directory)}\0${provider}\0${model}`
const runtimes = new Map<string, RuntimeEntry>()
const starting = new Map<string, Promise<RuntimeEntry>>()
/** dshSessionID → runtime key that serves its turns (refreshed on every prompt). */
const sessionOwners = new Map<string, string>()
let lastError: string | undefined
/** C22: the DSH version the last started runtime launched, for diagnostics. */
let lastDshVersion: string | undefined
/**
 * Periodic lease-expiry sweep for running steps whose owner is gone or silent.
 *
 * The interval bounds how long a lost attempt stays stuck: with a 180s lease the
 * sweep runs every 60s, so recovery starts well inside the 180s target (M3).
 */
const LEASE_SWEEP_MS = 60_000
let leaseTimer: ReturnType<typeof setInterval> | undefined
/** Workspaces the operator stopped; the sweep must not resurrect them (M12-2-5). */
const stoppedWorkspaces = new Set<string>()
function workspaceStopped(directory: string | undefined) {
  return directory !== undefined && stoppedWorkspaces.has(path.resolve(directory))
}
function planWorkspaceStopped(planId: string) {
  return workspaceStopped(planOwner(planId).directory)
}
/**
 * A09: old TaskPlan sweeps skip a workspace the operator stopped, and any
 * session explicitly bound to the native engine. Native work is driven by DSH;
 * a stale legacy row must not get a second continuation from this recovery.
 */
function skipLegacyPlanRecovery(planId: string) {
  if (planWorkspaceStopped(planId)) return true
  return !legacyRecoveryEligible(TaskPlan.status(planId).sessionID)
}
function releaseLeaseSweepIfIdle() {
  if (leaseTimer === undefined || runtimes.size > 0 || starting.size > 0) return
  clearInterval(leaseTimer)
  leaseTimer = undefined
}
function scheduleLeaseSweep() {
  if (leaseTimer) return
  leaseTimer = setInterval(() => {
    const recovered = recoverInterruptedPlans({ skip: skipLegacyPlanRecovery })
    if (recovered.resumed.length > 0) {
      log.info("recovered expired task claims", { resumed: recovered.resumed })
      // A sweep that only logs leaves the plan waiting for the next restart.
      // Continue the recovered plans from the runtime that owns them (B08).
      for (const entry of recovered.resumed) void continueRecoveredPlan(entry.planId)
    }
    void recoverInterruptedBoardPlans({ skip: planWorkspaceStopped })
      .then(continueRecoveredBoard)
      .catch((error) => log.warn("board-backed task recovery failed", { error: String(error) }))
    // Dispatches whose backoff ran out (a submit that failed, a host that
    // restarted mid-flight) are retried here instead of waiting for a restart.
    for (const record of Dispatch.due()) void continueRecoveredPlan(record.planId)
    // Plans waiting out a transient provider condition (quota / network) are
    // continued once the wait expires; nothing is failed and no limit is
    // worked around (AT19).
    for (const planId of TaskPlan.waitingPlans()) void continueRecoveredPlan(planId)
    // M10-A-3: per-session state of the event bridge and of the memory
    // extractor is a live cache; a session that has been silent past the idle
    // expiry must not keep it alive for the whole life of the process.
    const released = sweepSessionState()
    const releasedLogs = sweepMemorySessionState()
    if (released + releasedLogs > 0) log.info("released idle session state", { bridge: released, memory: releasedLogs })
  }, LEASE_SWEEP_MS)
  leaseTimer.unref?.()
}

function continueRecoveredBoard(recovered: Awaited<ReturnType<typeof recoverInterruptedBoardPlans>>) {
  if (recovered.resumed.length > 0) {
    log.info("recovered board-backed task claims", { resumed: recovered.resumed })
    for (const entry of recovered.resumed) void continueRecoveredPlan(entry.planId)
  }
  if (recovered.failed.length > 0) log.warn("board-backed task recovery failed", { failed: recovered.failed })
}

/**
 * The prompt that asks a session to continue a recovered plan.
 *
 * Exported so the crash harness of M8-08 submits the very same payload: a retry
 * under the same idempotency key with a different payload is a conflict, not a
 * second enqueue.
 */
export function autoContinuePrompt(plan: { planId: string; title?: string }) {
  return (
    `检测到未完成的任务计划 ${plan.planId}（${plan.title ?? "未命名"}）。` +
    `请先用 octo_plan_status 查看状态，再用 octo_plan_claim 领取可执行步骤继续执行；` +
    `被中断或失败的副作用步骤仍处于待确认状态：不要尝试领取或重放它，必须等待用户在产品界面确认后才会解除。`
  )
}

/**
 * D-C4-5 hybrid: execute the auto-continue prompt as a DSH job while the
 * product dispatch record keeps the durable message receipt. The job's detail
 * carries `accepted:<messageId>` when the admitted message can be found in the
 * session log; an unavailable job path falls back to the product submit.
 */
async function submitAutoContinueViaJob(
  control: AgentRuntime["control"],
  dshSessionID: string,
  text: string,
  idempotencyKey: string,
  onStarted?: (jobId: string) => void,
): Promise<{ messageId: string; reused?: boolean } | undefined> {
  try {
    const started = await control.startJob(dshSessionID, {
      kind: "dispatch",
      label: "auto-continue",
      prompt: text,
      requestId: idempotencyKey,
    })
    if (started?.live !== true || typeof started.jobId !== "string") return undefined
    try {
      onStarted?.(started.jobId)
    } catch (error) {
      log.warn("auto-continue job id could not be recorded", { error: String(error) })
    }
    const waited = await control.waitJob(dshSessionID, started.jobId, 10_000)
    if (waited?.live !== true || waited.job === undefined) return undefined
    const detail = typeof waited.job.detail === "string" ? waited.job.detail : ""
    const match = /^accepted:([^:]+)(:reused)?$/.exec(detail)
    if (match === null || match[1] === undefined) return undefined
    return { messageId: match[1], ...(match[2] === undefined ? {} : { reused: true }) }
  } catch (error) {
    log.warn("auto-continue job path unavailable; falling back to submit", { error: String(error) })
    return undefined
  }
}

/** Ask the owning session to continue a plan the sweep just recovered. */
export async function continueRecoveredPlan(planId: string, directory?: string) {
  if (process.env.OCTO_TASK_AUTO_CONTINUE === "0") return
  try {
    const plan = TaskPlan.status(planId)
    if (!plan.sessionID) return
    // A09: a native session owns its own Goal driver. Old TaskPlan
    // compensation must never enqueue an auto-continue prompt for it, or a
    // stale legacy record could run a second continuation in parallel.
    if (engineForSession(plan.sessionID) === "native") return
    const dshSessionID = planDshSessionID(planId)
    if (dshSessionID === undefined) return
    // M9-01: a stop that is being confirmed right now must not get a new turn,
    // and the next sweep retries — no dispatch record is spent on it.
    if (SubmitGate.stopping(dshSessionID)) return
    // M12.1-3-1: a workspace stopped by the operator is never continued by a
    // sweep. Check before a dispatch record is even opened.
    const planDirectory = directory ?? planOwner(planId).directory
    if (workspaceStopped(planDirectory)) return
    // M3: the decision is durable before it is attempted. The dispatch record
    // carries the generation and the idempotency key, so a crash between the
    // decision and the submit cannot lose it, a failed submit is retried after a
    // backoff, and concurrent callers submit once per generation.
    const epoch = planRecoveryEpoch(planId)
    // The claim hands out the owner token of this attempt: every later
    // transition must carry it, so a superseded attempt cannot write the
    // record (M8-01). `reconciled` marks a pass over an unproven submission
    // (M9-06): it has to reach the idempotent submit path to be worth anything.
    const { record, claimed, owner: token, escalated, reconciled } = Dispatch.begin({
      planId,
      kind: "auto-continue",
      recoveryEpoch: epoch,
    })
    if (!claimed) {
      if (escalated) {
        log.warn("task auto-continue needs an operator", { planId, actionId: record.actionId, error: record.error })
      }
      // M9-05: DSH has the turn of an attempt that died before it could settle.
      if (record.status === "accepted") await recoverAcceptedGeneration(planId, record, dshSessionID, directory)
      return
    }
    /**
     * End an attempt that never reached the idempotent submit. A reconciliation
     * pass is given back (M9-06): only a submit that really asked whether the
     * turn was queued may spend one of the few passes.
     */
    const abandon = (reason: string) => {
      if (reconciled) Dispatch.refundReconciliation(record.actionId, token)
      else Dispatch.fail(record.actionId, reason, token)
    }
    // M7-2 / M8-07 / M9-03: the plan is continued by the runtime that really
    // owns its session, on the route the session really ran on. A session whose
    // route was never recorded is blocked instead of being run on a default
    // model (D-M8-01); the decision stays retryable, so a later prompt that
    // records the route lets the plan continue.
    const mapping = RuntimeSessionMap.get(dshSessionID)
    const route =
      mapping?.provider !== undefined && mapping?.model !== undefined
        ? { provider: mapping.provider, model: mapping.model }
        : undefined
    if (!route) {
      TaskPlan.markBlocked(planId, "route-unknown")
      abandon("the session has no recorded route")
      log.warn("task auto-continue is blocked: the session has no recorded route", { planId })
      return
    }
    let target = ownerEntry(dshSessionID)
    // A live owner that serves another route than the recorded one must not run
    // this plan: the steps would execute on the wrong model.
    if (target && (target.provider !== route.provider || target.model !== route.model)) target = undefined
    if (!target) {
      if (planDirectory === undefined) {
        TaskPlan.markBlocked(planId, "route-unknown")
        abandon("the plan has no resolvable workspace")
        log.warn("task auto-continue is blocked: the plan has no resolvable workspace", { planId })
        return
      }
      try {
        const runtime = await runtimeForPrompt(dshSessionID, planDirectory, route)
        target = [...runtimes.values()].find((entry) => entry.runtime === runtime)
      } catch (error) {
        // The route is known but the runtime cannot be rebuilt right now: keep
        // the decision durable and let the backoff retry it.
        abandon(String(error))
        return
      }
    }
    if (!target || !target.runtime.alive || !planBelongsToDirectory(planId, target.directory)) {
      // Nothing may run this plan right now: keep the decision durable and let
      // the backoff retry it, instead of dropping it or guessing an executor.
      abandon("no live runtime owns the plan's session")
      return
    }
    if (!Dispatch.dispatching(record.actionId, token)) return
    // M9-01: the gate is entered before the last phase check, so a stop that
    // lands after it waits for this submit (and aborts the turn it enqueues)
    // instead of confirming a stop that a later prompt would undo.
    const ticket = SubmitGate.enter(dshSessionID)
    if (!ticket) {
      abandon("the session is being stopped")
      return
    }
    try {
      // M9-06: a reconciliation asks the idempotent path whether the earlier turn
      // was queued. The marker that attempt left must not block it, or the pass
      // would be spent without ever asking.
      if (!reconciled) {
        const gate = beginAutoContinue(planId)
        if (gate === "submitted") {
          // This generation already asked the session to continue.
          Dispatch.settle(record.actionId, undefined, token)
          return
        }
        if (gate === "in-flight") {
          // A prompt of this generation was opened and is not resolved: it may
          // already be queued. Never settle it as "nothing to do" — the record
          // waits for reconciliation (M8-03).
          Dispatch.unknown(record.actionId, "an auto-continue prompt of this generation is still unresolved", token)
          return
        }
      }
      const text = autoContinuePrompt(plan)
      // M8-04: a pause or a cancel can land between the claim and the enqueue. A
      // plan that is stopping must not get a new turn.
      const current = TaskPlan.status(planId)
      if (current.paused === true || current.phase === "pausing" || current.phase === "resuming" || current.phase === "cancelling") {
        abandon("the plan is stopping")
        return
      }
      markRuntimeBusy(target.runtime, dshSessionID)
      // Whether DSH took the turn. Only then may the idle notice release the busy
      // marker; every other path has to release it here (M7-3).
      let handed = false
      try {
        const jobReceipt =
          process.env.OCTO_DISPATCH_JOBS !== "0"
            ? await submitAutoContinueViaJob(
                target.runtime.control,
                dshSessionID,
                text,
                record.idempotencyKey,
                (jobId) => {
                  if (!Dispatch.job(record.actionId, token, jobId)) {
                    log.warn("auto-continue job id was not recorded", {
                      planId,
                      actionId: record.actionId,
                      jobId,
                    })
                  }
                },
              )
            : undefined
        const receipt =
          jobReceipt ?? (await target.runtime.submit(dshSessionID, [{ type: "text", text }], record.idempotencyKey))
        handed = true
        if ((receipt as { reused?: boolean } | undefined)?.reused === true) {
          // An earlier attempt enqueued this turn: the busy marker this call
          // added belongs to a turn it does not own, so it releases it again
          // instead of waiting for an idle notice that already came (M8-03).
          markRuntimeIdle(target.runtime, dshSessionID)
        }
        // From here on DSH has the turn: nothing below may turn the record into a
        // plain failure or drop the marker, or a later sweep would submit again
        // (M8-02).
        const messageID = typeof receipt?.messageId === "string" && receipt.messageId.length > 0 ? receipt.messageId : undefined
        if (messageID === undefined) {
          // Accepted without a verifiable id: only the idempotent submit path can
          // resolve it, so the record waits for reconciliation.
          Dispatch.unknown(record.actionId, "the runtime accepted the turn without a message id", token)
          return
        }
        // A record that was cancelled or taken over meanwhile is fenced out and stays as it is.
        if (!Dispatch.accepted(record.actionId, token, messageID)) return
        try {
          commitAutoContinue(planId, epoch)
          Dispatch.settle(record.actionId, messageID, token)
        } catch (error) {
          // The record stays `accepted`, so this generation is never enqueued
          // again; the next sweep only has to see that DSH owns the turn.
          log.warn("task auto-continue was accepted but could not be settled", {
            planId,
            actionId: record.actionId,
            error: String(error),
          })
        }
      } catch (error) {
        if ((error as { code?: string } | undefined)?.code === "idempotency/pending") {
          // The turn may already be queued: never resend blindly. The idempotent
          // submit path resolves it later, and the busy marker stays for the idle
          // notice in case the turn really runs.
          handed = true
          Dispatch.unknown(record.actionId, String(error), token)
        } else {
          clearAutoContinue(planId)
          Dispatch.fail(record.actionId, String(error), token)
        }
        log.warn("task auto-continue submit failed", { planId, error: String(error) })
      } finally {
        if (!handed) markRuntimeIdle(target.runtime, dshSessionID)
      }
    } finally {
      SubmitGate.leave(ticket)
    }
  } catch (error) {
    // Every background trigger calls this without awaiting: a throw here would
    // become an unhandled rejection (M7-5).
    log.warn("task auto-continue failed", { planId, error: String(error) })
  }
}

/**
 * Close an `accepted` dispatch record whose attempt died before it could settle
 * (M9-05).
 *
 * DSH has the turn, so nothing is resubmitted: the receipt is looked up in the
 * session's event log (a prompt reaches it as `agent/inbox/spliced` and, once
 * the turn materializes it, as `user/message`) and in the queue. A prompt that
 * is in neither means the generation never reached DSH, or its log is gone: a
 * new generation is opened so the plan can be continued instead of stalling for
 * good. An unreadable log leaves the record alone and the next sweep retries.
 */
async function recoverAcceptedGeneration(
  planId: string,
  record: { actionId: string; recoveryEpoch: number; receipt?: string },
  dshSessionID: string,
  directory?: string,
) {
  const mapping = RuntimeSessionMap.get(dshSessionID)
  const route =
    mapping?.provider !== undefined && mapping?.model !== undefined
      ? { provider: mapping.provider, model: mapping.model }
      : undefined
  const planDirectory = directory ?? planOwner(planId).directory
  if (!route || planDirectory === undefined) {
    TaskPlan.markBlocked(planId, "route-unknown")
    return
  }
  const runtime = await runtimeForPrompt(dshSessionID, planDirectory, route).catch(() => undefined)
  if (!runtime) return
  const receipt = record.receipt
  if (receipt === undefined) {
    // An accepted record always carries a verifiable receipt; without one the
    // turn cannot be proven, so the generation is reopened.
    bumpRecoveryEpoch(planId)
    return
  }
  const plain = receipt.replace(/^msg_/, "")
  const matches = (value: unknown) => typeof value === "string" && value.replace(/^msg_/, "") === plain
  type LoggedEvent = { data?: { id?: unknown; inserted?: Array<{ id?: unknown }> } }
  let events: LoggedEvent[] = []
  let complete = true
  try {
    events = (await collectRuntimeEvents(runtime.control, dshSessionID)) as LoggedEvent[]
  } catch {
    complete = false
  }
  const logged = events.some(
    (event) => matches(event.data?.id) || (event.data?.inserted ?? []).some((item) => matches(item?.id)),
  )
  const state = await runtime.control.state(dshSessionID).catch(() => undefined)
  const queued = ((state?.queue ?? []) as Array<{ id?: unknown }>).some((item) => matches(item?.id))
  if (logged || queued) {
    commitAutoContinue(planId, record.recoveryEpoch)
    Dispatch.recoverAccepted(record.actionId, receipt)
    log.info("task auto-continue was recovered as accepted", { planId, actionId: record.actionId })
    return
  }
  if (!complete) return
  bumpRecoveryEpoch(planId)
  log.warn("task auto-continue was accepted but its prompt is gone: a new generation is open", {
    planId,
    actionId: record.actionId,
  })
}

/**
 * Stop every DSH child before the host exits. Installed only once a runtime
 * exists, so processes that never start DSH keep the default signal behaviour
 * (ninth review P0-07).
 */
let shutdownHooked = false
function hookShutdown() {
  if (shutdownHooked) return
  shutdownHooked = true
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    process.once(signal, () => {
      void stopRuntime().finally(() => process.exit(code))
    })
  }
}

// Read lazily so operators (and tests) can tune them without a module reload.
// `MAX_WORKSPACES` is kept for compatibility; the value now caps live runtimes
// (a workspace may own more than one when providers differ).
const maxRuntimes = () => Math.max(1, Number(Flag.OPENCODE_RUNTIME_MAX_WORKSPACES ?? 4))
const idleReclaimMs = () => Math.max(0, Number(Flag.OPENCODE_RUNTIME_IDLE_MS ?? 10 * 60_000))
const parseStartupWaitMs = (raw: string | undefined) => {
  if (raw === undefined || raw.trim() === "") return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

const entriesForDirectory = (directory: string) => {
  const resolved = path.resolve(directory)
  return [...runtimes.entries()].filter(([, entry]) => entry.directory === resolved)
}

/** The persisted host identity of this process (M8-06 / D-M8-03). */
let hostIdentity: string | undefined
function ensureHostIdentity(dshHome: string) {
  hostIdentity ??= readOrCreateHostID(dshHome)
  RuntimeInstances.setHostID(hostIdentity)
  return hostIdentity
}

const ownerEntry = (dshSessionID: string) => {
  const key = sessionOwners.get(dshSessionID)
  return key === undefined ? undefined : runtimes.get(key)
}

const forgetOwner = (key: string) => {
  for (const [sessionID, owner] of sessionOwners) if (owner === key) sessionOwners.delete(sessionID)
}

/** Profile directory for a workspace: the base name for cwd, a hashed name otherwise. */
function profileFor(directory: string) {
  const base = Flag.OPENCODE_RUNTIME_PROFILE ?? "octo"
  if (path.resolve(directory) === path.resolve(process.cwd())) return base
  return `${base}-${createHash("sha1").update(path.resolve(directory)).digest("hex").slice(0, 8)}`
}

/**
 * `ensureProfile` writes the profile package and patch layer. Two providers may
 * start concurrently in the same workspace (R-64); serializing the write avoids
 * one process reading a half-written patch.
 */
const profileReady = new Map<string, Promise<unknown>>()
function ensureProfileOnce<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = profileReady.get(key)
  if (existing) return existing as Promise<T>
  const task = run().finally(() => profileReady.delete(key))
  profileReady.set(key, task)
  return task
}

function disposeEntry(entry: RuntimeEntry) {
  // A reclaimed runtime stops being an executor candidate (M7-2).
  if (entry.instanceID) RuntimeInstances.unregister(entry.instanceID)
  void entry.runtime.dispose().catch((error) => log.warn("runtime dispose failed", { directory: entry.directory, error: String(error) }))
  for (const bridge of Object.values(entry.bridges)) {
    void bridge.close().catch((error) => log.warn("bridge close failed", { directory: entry.directory, error: String(error) }))
  }
}

/** Reclaim idle runtimes and enforce the per-process cap (least recently used first). */
function reclaim(keep: string) {
  const now = Date.now()
  for (const [key, entry] of [...runtimes]) {
    if (key === keep) continue
    pruneStaleTurns(entry)
    // A runtime with an in-flight turn is never reclaimed, even when idle-looking.
    if (entry.active > 0) continue
    const idle = idleReclaimMs()
    if (idle > 0 && now - entry.lastUsed >= idle) {
      log.info("reclaiming idle runtime", { directory: entry.directory, provider: entry.provider, model: entry.model })
      runtimes.delete(key)
      forgetOwner(key)
      disposeEntry(entry)
    }
  }
  // The cap is inclusive: exactly `maxRuntimes` live processes are allowed.
  while (runtimes.size > maxRuntimes()) {
    const oldest = [...runtimes.entries()]
      .filter(([key]) => key !== keep)
      .filter(([, entry]) => {
        pruneStaleTurns(entry)
        return entry.active === 0
      })
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]
    if (!oldest) {
      // Every other runtime is busy: allow a temporary over-cap process rather
      // than interrupting an active turn (fifth review P1-04).
      log.warn("runtime cap exceeded; all other runtimes are busy", { keep, live: runtimes.size })
      break
    }
    log.info("reclaiming least recently used runtime", { directory: oldest[1].directory, provider: oldest[1].provider })
    runtimes.delete(oldest[0])
    forgetOwner(oldest[0])
    disposeEntry(oldest[1])
  }
}

/**
 * Runtime mode (phase 9, review P0): DeepSeek Harness is the **default**
 * execution backend. The legacy in-tree loop stays available only as an
 * explicit compatibility / rollback switch.
 */
export type RuntimeMode = "dsh" | "in-tree"

const IN_TREE_VALUES = new Set(["in-tree", "intree", "legacy", "off", "false", "0"])

export function runtimeMode(): RuntimeMode {
  const value = Flag.OPENCODE_RUNTIME?.trim().toLowerCase()
  return value !== undefined && IN_TREE_VALUES.has(value) ? "in-tree" : "dsh"
}

/** The runtime switch: DSH by default, `OPENCODE_RUNTIME=in-tree` opts out. */
export function runtimeEnabled() {
  return runtimeMode() === "dsh"
}

export function runtimeStatus(): RuntimeStatus {
  const primary = entriesForDirectory(process.cwd())[0]?.[1] ?? [...runtimes.values()][0]
  return {
    enabled: runtimeEnabled(),
    mode: runtimeMode(),
    started: runtimes.size > 0,
    ...(primary?.runtime.pid === undefined ? {} : { pid: primary.runtime.pid }),
    ...(lastError === undefined ? {} : { error: lastError }),
    ...(primary === undefined ? {} : { profile: primary.profile }),
    ...(Flag.OPENCODE_RUNTIME_DSH_HOME === undefined ? {} : { dshHome: Flag.OPENCODE_RUNTIME_DSH_HOME }),
    ...(lastDshVersion === undefined ? {} : { dshVersion: lastDshVersion }),
    ...(primary === undefined ? {} : { modelBridge: primary.bridges.model.url }),
    ...(primary === undefined ? {} : { toolBridge: primary.bridges.tool.url }),
    ...(primary === undefined ? {} : { mcpBridge: primary.bridges.mcp.url }),
    ...(primary === undefined ? {} : { agentBridge: primary.bridges.agent.url }),
    ...(primary === undefined ? {} : { taskBridge: primary.bridges.task.url }),
    workspaces: runningWorkspaces(),
    sessionCapabilities: RUNTIME_CAPABILITY_MATRIX,
  }
}


/**
 * Resolve the routed provider/model for the runtime (P0-01): explicit env wins,
 * otherwise the user's own configuration (`model: provider/model`) is used, then
 * the first configured provider that has a model.
 */
export async function resolveProviderModel(directory: string): Promise<{ provider: string; model: string }> {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const config = yield* Config.Service
          const cfg = yield* config.get()
          if (cfg.model) {
            const parsed = Provider.parseModel(cfg.model)
            return { provider: parsed.providerID, model: parsed.modelID }
          }
          // No explicit `model`: use the first configured provider that has
          // **credentials** and a model catalog, so a clean install can list and
          // read sessions (and prompt) without a top-level model. Credentials
          // may live inline, in the auth store (`auth.json`, written by
          // `POST /auth/:providerID`) or in the environment (ninth review P1-06).
          const auth = yield* Auth.Service
          const authenticatedProviders = yield* auth.all().pipe(
            Effect.map((entries) => new Set(Object.keys(entries))),
            Effect.catch(() => Effect.succeed(new Set<string>())),
          )
          for (const [provider, entry] of Object.entries(cfg.provider ?? {})) {
            const models = Object.keys((entry as { models?: Record<string, unknown> }).models ?? {})
            const options = (entry as { options?: { apiKey?: string; headers?: Record<string, string> } }).options
            const envKey = Object.keys(process.env).some((key) => /^[A-Z0-9_]+_API_KEY$/.test(key) && key.toLowerCase().includes(provider.toLowerCase()))
            const authenticated =
              Boolean(options?.apiKey) ||
              Boolean(options?.headers && Object.keys(options.headers).length > 0) ||
              authenticatedProviders.has(provider) ||
              envKey
            if (models.length > 0 && authenticated) return { provider, model: models[0]! }
          }
          throw new Error(
            "no model configured for the DeepSeek Harness runtime: set `model` in the OpenCode config " +
              "or OPENCODE_RUNTIME_PROVIDER / OPENCODE_RUNTIME_MODEL",
          )
        }),
      ),
  })
}

/** Providers configured for a workspace (the model bridge registers each). */
async function configuredProviderIds(directory: string): Promise<string[]> {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const config = yield* Config.Service
          const cfg = yield* config.get()
          return Object.keys(cfg.provider ?? {})
        }),
      ),
  }).catch(() => [])
}

function requireEnv(value: string | undefined, name: string) {
  if (!value) {
    throw new Error(
      `${name} must be set for the DeepSeek Harness runtime (the default backend). ` +
        `Set OPENCODE_RUNTIME=in-tree to fall back to the legacy in-tree loop.`,
    )
  }
  return value
}

/** Directory of this module: Bun has `import.meta.dir`, Node has `dirname`. */
function moduleDirectory() {
  const meta = import.meta as unknown as { dir?: string; dirname?: string; url?: string }
  if (meta.dir) return meta.dir
  if (meta.dirname) return meta.dirname
  return path.dirname(new URL(meta.url ?? import.meta.url).pathname)
}

/**
 * Directory that contains the OctoAgent DSH plugin packages.
 *
 * A packaged desktop build ships them under `resources/runtime-plugins` and
 * sets `OPENCODE_RUNTIME_PLUGIN_ROOT`; in a source checkout the repo layout is
 * found by walking up from this module. `import.meta.dir` is Bun-only, so the
 * Node-hosted sidecar needs the explicit env (packaged) or the walk (tests).
 */
function pluginRoot() {
  const explicit = Flag.OPENCODE_RUNTIME_PLUGIN_ROOT
  if (explicit) return explicit
  let dir = moduleDirectory()
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(path.join(dir, "packages", "octo-runtime"))) return path.join(dir, "packages")
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(
    "cannot locate the OctoAgent DSH plugins: set OPENCODE_RUNTIME_PLUGIN_ROOT " +
      "to the directory that contains octo-runtime / octo-model-bridge / ...",
  )
}

/**
 * Compaction policy mapped from OctoAgent's own implementation
 * (`session/overflow.ts` `COMPACTION_THRESHOLD = 0.85`, `session/compaction.ts`
 * preserve-recent share 0.25 and `SUMMARY_RESERVE_MIN = 16_000`) onto DSH's
 * `compaction-basic` configuration surface (decision D-035).
 *
 * `thresholdRatio` is 0.8 rather than the in-tree 0.85: pressure is checked at
 * `agent/pre-step`, so the gap between the threshold and the provider's hard
 * limit is the only room one step has to grow in. At 0.85 that room was ~153k
 * tokens on a 1,024,000 window, which a single tool result plus one inlined
 * image can exceed (2026-12-31 context-overflow incident).
 */
export const OCTO_COMPACTION_POLICY = {
  thresholdRatio: 0.8,
  retainRatio: 0.25,
  headroomTokens: 16_000,
  compactionRetries: 1,
  maxOverflowRetries: 1,
  auto: true,
} as const

/**
 * Start (or reuse) the runtime that owns one workspace directory and route.
 *
 * With no `route` the caller asks for "any runtime of this workspace" (history
 * reads, listing). A busy runtime wins, then the most recently used one; only
 * when the workspace has none is the configured default route started.
 */
export async function getRuntime(
  directory: string = process.cwd(),
  route?: { provider: string; model: string },
  options: { explicit?: boolean } = {},
): Promise<AgentRuntime> {
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
  const resolved = path.resolve(directory)
  if (route) return (await startRuntime(resolved, route, options)).runtime

  const candidates = entriesForDirectory(resolved)
    .filter(([, entry]) => entry.runtime.alive)
    .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
  const chosen = candidates.find(([, entry]) => entry.active > 0) ?? candidates[0]
  if (chosen) {
    chosen[1].lastUsed = Date.now()
    reclaim(chosen[0])
    return chosen[1].runtime
  }
  const pending = [...starting.entries()].find(([key]) => key.startsWith(`${resolved}\0`))
  if (pending) return (await pending[1]).runtime

  // Fail with the missing-runtime message before model resolution: an
  // unconfigured switch must say which DSH variable is missing (P0-09).
  requireEnv(Flag.OPENCODE_RUNTIME_DSH_BIN, "OPENCODE_RUNTIME_DSH_BIN")
  requireEnv(Flag.OPENCODE_RUNTIME_DSH_HOME, "OPENCODE_RUNTIME_DSH_HOME")

  // P0-01: env wins; otherwise the user's configured model, so a clean install
  // without a top-level `model` can still list and read sessions.
  const fallback =
    Flag.OPENCODE_RUNTIME_PROVIDER && Flag.OPENCODE_RUNTIME_MODEL
      ? { provider: Flag.OPENCODE_RUNTIME_PROVIDER, model: Flag.OPENCODE_RUNTIME_MODEL }
      : await resolveProviderModel(resolved)
  return (await startRuntime(resolved, fallback, options)).runtime
}

/**
 * Best-effort pre-start of the runtime a workspace's first prompt would use.
 * The caller (the UI) fires and forgets; an operator stop is respected because
 * this is not an explicit start.
 */
export async function warmRuntime(
  directory: string,
  route?: { provider: string; model: string },
): Promise<{ started: boolean; pid?: number; reason?: string }> {
  if (!runtimeEnabled()) return { started: false, reason: "runtime disabled" }
  try {
    const runtime = await getRuntime(directory, route)
    return { started: true, ...(runtime.pid === undefined ? {} : { pid: runtime.pid }) }
  } catch (error) {
    return { started: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Start (or reuse) the runtime for one exact workspace route. */
async function startRuntime(
  directory: string,
  route: { provider: string; model: string },
  options: { explicit?: boolean } = {},
): Promise<RuntimeEntry> {
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
  // M12.1-3-2: only an explicit start (a prompt or a manual start) clears the
  // operator's stop. An implicit read must neither clear it nor spawn a new
  // child process for a workspace that was stopped.
  if (workspaceStopped(directory)) {
    if (options.explicit !== true) {
      throw new Error(`workspace "${path.resolve(directory)}" was stopped by the operator; start it explicitly`)
    }
    stoppedWorkspaces.delete(path.resolve(directory))
  }
  const key = runtimeKey(directory, route.provider, route.model)
  const existing = runtimes.get(key)
  if (existing) {
    if (existing.runtime.alive) {
      existing.lastUsed = Date.now()
      reclaim(key)
      return existing
    }
    // A crashed runtime is discarded and replaced instead of being handed out
    // forever (ninth review P1-01).
    runtimes.delete(key)
    forgetOwner(key)
    void disposeStopped(existing).catch(() => {})
  }
  const pending = starting.get(key)
  if (pending) return pending

  // Resources acquired by this start, released if a later step fails. Without
  // this the bridges and the child outlive the failed start (ninth review P0-07).
  const bridges: Array<{ close: () => Promise<void> }> = []
  let startedRuntime: AgentRuntime | undefined
  let runtimeInstanceID: string | undefined
  const task = (async (): Promise<RuntimeEntry> => {
    try {
      if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
      const dshBin = requireEnv(Flag.OPENCODE_RUNTIME_DSH_BIN, "OPENCODE_RUNTIME_DSH_BIN")
      const dshHome = requireEnv(Flag.OPENCODE_RUNTIME_DSH_HOME, "OPENCODE_RUNTIME_DSH_HOME")
      // M8-06 / D-M8-03: every runtime of this host carries one persisted identity.
      ensureHostIdentity(dshHome)
      const profile = profileFor(directory)
      const root = pluginRoot()
      // M10-B-2: 0.3 moved several rows into the bundles and changed their shapes, so
      // the profile is written for the DSH version this runtime actually launches.
      const dshVersion = await readDshVersion(dshBin)
      // `<resources>/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js` → `<resources>/pnpm/bin/pnpm`
      const stagedPnpmBin = path.join(path.resolve(dshBin, "..", "..", "..", "..", "..", ".."), "pnpm", "bin", "pnpm")
      lastDshVersion = dshVersion
      const startupWaitMs = parseStartupWaitMs(Flag.OPENCODE_RUNTIME_STARTUP_WAIT_MS)
      const provider = route.provider
      const model = route.model

      // Multi-agent delegation (phase 7): OctoAgent agents become DSH agent
      // presets, so the `subagent` tool can delegate to them by name.
      const delegable = (await listRuntimeAgents(directory)).filter(
        (agent) => !agent.hidden && typeof agent.prompt === "string" && agent.prompt.length > 0,
      )

      await ensureProfileOnce(path.join(dshHome, "profiles", profile), () =>
        ensureProfile({
          dshHome,
          profile,
          dshVersion,
          ...(startupWaitMs === undefined ? {} : { startupWaitMs }),
          // C17: the packaged app stages pnpm beside DSH, so the plugin manager
          // must not depend on a global one. An `id`-targeted entry overrides the
          // row the base bundle already inserted.
          extraPatchRows: [
            "- id: plugin-manager",
            "  config:",
            `    pnpmCommand: ${JSON.stringify(existsSync(stagedPnpmBin) ? stagedPnpmBin : "pnpm")}`,
            "",
          ],
          ...(delegable.length === 0
            ? {}
            : { agentPresets: { default: delegable[0]!.name, allowed: delegable.map((agent) => agent.name) } }),
          skillDirs: [
            path.join(Global.Path.octoConfig, "skill"),
            path.join(directory, ".opencode", "skill"),
            path.join(directory, ".opencode", "skills"),
            path.join(directory, ".claude", "skills"),
          ],
          plugins: [
            { name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(root, "octo-runtime") },
            { name: "@octo-agent-ai/dsh-model-bridge-plugin", path: path.join(root, "octo-model-bridge") },
            { name: "@octo-agent-ai/dsh-tool-bridge-plugin", path: path.join(root, "octo-tool-bridge") },
            { name: "@octo-agent-ai/dsh-mcp-bridge-plugin", path: path.join(root, "octo-mcp-bridge") },
            { name: "@octo-agent-ai/dsh-agent-presets-plugin", path: path.join(root, "octo-agent-presets") },
            {
              name: "@octo-agent-ai/dsh-agent-persona-plugin",
              path: path.join(root, "octo-agent-persona"),
              // Only mounted as a child of an agent preset, never as a top-level row.
              mountOnly: true,
            },
            {
              name: "@octo-agent-ai/dsh-agent-tools-plugin",
              path: path.join(root, "octo-agent-tools"),
              mountOnly: true,
            },
            // 0.3's client UIs read the settings controller and `dsh-sdk-app` does not mount
            // it. A bare row cannot be resolved (the package sits outside the base/sdk-app
            // dependency closure), so it is linked into the profile like our own plugins and
            // mounted under the id the web-app bundle uses (spike finding, 第一百一十八批).
            ...(isDsh03(dshVersion)
              ? [
                  {
                    name: "@deepseek-ai/dsh-api-settings-controller",
                    path: path.join(path.resolve(dshBin, "..", "..", ".."), "dsh-api-settings-controller"),
                    id: "settings-controller",
                  },
                ]
              : []),
          ],
          mcpManager: true,
          security: { defaultPreset: "workspace-write" },
          compaction: OCTO_COMPACTION_POLICY,
        }),
      )

      // P1-08: bridge bearer tokens must be cryptographically random, and each
      // bridge gets its own (eleventh review B17): one leaked token must not
      // unlock the others.
      const bridgeToken = () => `octo-bridge-${randomUUID()}`
      const modelBridgeToken = bridgeToken()
      const modelBridge = await startModelBridge({ directory, token: modelBridgeToken })
      bridges.push(modelBridge)
      const toolBridgeToken = bridgeToken()
      const toolBridge = await startToolBridge({
        directory,
        token: toolBridgeToken,
        provider,
        model,
        // Delegated child sessions are mapped on first use (M2).
        resolveSession: (dshSessionID) => ensureSessionMapping(startedRuntime, dshSessionID, directory, { provider, model }),
        resolveSessionForApproval: (dshSessionID) =>
          resolveSessionMappingForApproval(startedRuntime, dshSessionID, directory),
        // Durable plan tools are host tools: the model reaches them through the
        // tool bridge, which authenticates the session and applies the agent's
        // ruleset, instead of addressing the task bridge directly (D-114).
        allow: [...PLAN_TOOL_IDS],
      })
      bridges.push(toolBridge)
      const mcpBridgeToken = bridgeToken()
      const mcpBridge = await startMcpBridge({ directory, token: mcpBridgeToken })
      bridges.push(mcpBridge)
      const agentBridgeToken = bridgeToken()
      const agentBridge = await startAgentBridge({ directory, token: agentBridgeToken })
      bridges.push(agentBridge)
      // Host-side only: the task bridge keeps serving the product API and host
      // recovery, but its coordinates are no longer handed to the model side.
      const taskBridge = await startTaskBridge({ token: bridgeToken() })
      bridges.push(taskBridge)

      const started = await AgentRuntime.start({
        dshBin,
        dshHome,
        profile,
        nodeBin: Flag.OPENCODE_RUNTIME_NODE_BIN,
        cwd: directory,
        provider,
        model,
        // P0-06: DSH asks the host before gated operations; those asks are
        // surfaced through the product permission UI.
        approvalRequests: true,
        env: {
          OCTO_MODEL_BRIDGE_URL: modelBridge.url,
          OCTO_MODEL_BRIDGE_TOKEN: modelBridgeToken,
          // Register every configured provider: a session may select a
          // different provider later without restarting the workspace runtime.
          OCTO_MODEL_BRIDGE_PROVIDERS: [...new Set([provider, ...(await configuredProviderIds(directory))])].join(","),
          OCTO_TOOL_BRIDGE_URL: toolBridge.url,
          OCTO_TOOL_BRIDGE_TOKEN: toolBridgeToken,
          OCTO_MCP_BRIDGE_URL: mcpBridge.url,
          OCTO_MCP_BRIDGE_TOKEN: mcpBridgeToken,
          OCTO_AGENT_BRIDGE_URL: agentBridge.url,
          OCTO_AGENT_BRIDGE_TOKEN: agentBridgeToken,
          // M11-0-11 / R-143: declare the product-open dimension so the child's
          // `/capabilities` reports exposed/exposedDeclared instead of nothing.
          OCTO_RUNTIME_EXPOSED: PRODUCT_EXPOSED_CAPABILITIES.join(","),
          // The delegation tool's preset enum is fixed at materialization time;
          // the plugin compares it with the live catalog and reports drift.
          ...(delegable.length === 0 ? {} : { OCTO_AGENT_PRESET_ALLOWLIST: delegable.map((agent) => agent.name).join(",") }),
        },
      })
      startedRuntime = started
      // The executor of this workspace's steps is the DSH child (B04).
      runtimeInstanceID = RuntimeInstances.register({ directory, ...(started.pid === undefined ? {} : { pid: started.pid }) })
      // Memory adaptation (D-037): extract on DSH session idle, using the
      // shadow mapping for the OctoAgent directory and the event log for
      // messages. Failures stay silent, matching the in-tree worker.
      // A DSH child that exits takes its attempts with it: recover them now
      // instead of waiting for the next sweep (M3 supervisor triggers).
      started.onExit(() => {
        // M7-2: only the attempts this instance really executed are recovered;
        // a sibling runtime of the same workspace keeps its own.
        const recovered = recoverInterruptedPlans({ instanceID: runtimeInstanceID, skip: skipLegacyPlanRecovery })
        if (recovered.resumed.length > 0) {
          log.info("recovered task plans after the runtime exited", { resumed: recovered.resumed })
          for (const entry of recovered.resumed) void continueRecoveredPlan(entry.planId)
        }
        void recoverInterruptedBoardPlans({ instanceID: runtimeInstanceID, skip: planWorkspaceStopped })
          .then(continueRecoveredBoard)
          .catch((error) => log.warn("board-backed task recovery failed", { error: String(error) }))
      })
      started.onSessionIdle((sessionID) => {
        // An async submit marked this runtime busy; idle is per session.
        markRuntimeIdle(started, sessionID)
        // M3: a session that went idle while its plan still has queued work is
        // asked to continue — the user never has to type "continue". The
        // dispatch record keeps this once per recovery generation.
        const mapping = RuntimeSessionMap.get(sessionID)
        if (mapping) {
          for (const plan of TaskPlan.list({ sessionID: mapping.octoSessionID, limit: 20 }).items) {
            const stalled =
              plan.steps.some((step) => step.status === "queued") && !plan.steps.some((step) => step.status === "running")
            if (stalled && plan.paused !== true) void continueRecoveredPlan(plan.planId, directory)
          }
        }
        void extractForRuntimeSession({
          control: started.control,
          dshSessionID: sessionID,
          directory: mapping?.directory ?? directory,
        }).catch(() => {})
      })

      // Product event bus bridge (review §3.4): committed DSH messages are
      // republished as the product's own message events.
      const detachEventBridge = attachRuntimeEventBridge(started)

      const entry: RuntimeEntry = {
        directory,
        provider,
        model,
        profile,
        ...(delegable.length === 0 ? {} : { defaultAgent: delegable[0]!.name }),
        runtime: started,
        detachEventBridge,
        bridges: { model: modelBridge, tool: toolBridge, mcp: mcpBridge, agent: agentBridge, task: taskBridge },
        ...(runtimeInstanceID === undefined ? {} : { instanceID: runtimeInstanceID }),
        lastUsed: Date.now(),
        active: 0,
        turns: new Map(),
      }
      // Registered before any turn is enqueued so busy marks below are kept.
      // A stop requested while this start was in flight wins over it.
      if (stopping.has(key)) {
        stopping.delete(key)
        throw new Error(`the runtime start for ${directory} was cancelled`)
      }
      hookShutdown()
      scheduleLeaseSweep()
      runtimes.set(key, entry)
      // A crash must release this runtime so the next request starts a fresh
      // child instead of failing against a dead one (ninth review P1-01).
      started.onExit(() => {
        log.warn("dsh runtime exited", { directory, provider, model })
        // M10-A-3: a dead runtime takes its per-session bridge state with it.
        detachEventBridge()
        const current = runtimes.get(key)
        if (current?.runtime !== started) return
        // A turn that was in flight died with the child. Withdraw what it was
        // waiting on and release the product session, so the UI is never left
        // "generating" with nobody to answer (H18 DSH-target recovery).
        for (const dshSessionID of current.turns.keys()) {
          Approvals.cancelSession(dshSessionID)
          Questions.cancelSession(dshSessionID)
          const mapping = RuntimeSessionMap.get(dshSessionID)
          if (!mapping) continue
          void WithInstance.provide({
            directory: mapping.directory,
            fn: () =>
              AppRuntime.runPromise(
                Effect.gen(function* () {
                  yield* (yield* SessionStatus.Service).set(SessionID.make(mapping.octoSessionID), { type: "idle" })
                }),
              ),
          }).catch((error) => log.warn("releasing a session after the runtime exited failed", { error: String(error) }))
        }
        runtimes.delete(key)
        forgetOwner(key)
        releaseLeaseSweepIfIdle()
        void disposeStopped(current).catch(() => {})
      })

      // Long-running task recovery (review §3.3): plans whose steps were
      // running when their owning process died are resumed — safe steps are
      // requeued, side-effect steps stay blocked until they are forced — and
      // the owning session is asked to continue, so no user "continue" is
      // needed. Plans still owned by a live process are never touched, so this
      // is safe to run on every runtime start.
      const recovery = recoverInterruptedPlans({ skip: skipLegacyPlanRecovery })
      if (recovery.resumed.length > 0) log.info("recovered interrupted task plans", { resumed: recovery.resumed })
      // A host restart creates a new runtime instance with no old attempts to
      // its name. Board recovery must therefore scan globally, like the legacy
      // sweep above; filtering by this new instance would skip every running
      // board step left by the previous child (A31 four-sample restart).
      const boardRecovery = await recoverInterruptedBoardPlans({
        skip: planWorkspaceStopped,
      })
      if (boardRecovery.resumed.length > 0) {
        log.info("recovered board-backed interrupted task plans", { resumed: boardRecovery.resumed })
      }
      if (boardRecovery.failed.length > 0) {
        log.warn("board-backed task recovery failed", { failed: boardRecovery.failed })
      }
      if (process.env.OCTO_TASK_AUTO_CONTINUE !== "0") {
        // Interrupted plans (a step was running) and stalled plans (queued steps,
        // nothing running) both continue without the user typing "continue".
        // `beginAutoContinue`/`commitAutoContinue` make this once per plan so a
        // restart loop cannot re-prompt the same plan forever; a failed submit
        // clears the marker so the next restart retries (P0-09/P1-06).
        const candidates = [...recovery.resumed.map((entry) => entry.planId), ...stalledPlans().map((plan) => plan.planId)]
        for (const planId of candidates) {
          // A09: only the legacy path auto-continues; native goals keep their
          // own driver and must not receive an old plan prompt on restart.
          if (!legacyRecoveryEligible(TaskPlan.status(planId).sessionID)) continue
          // Only this workspace's plans are continued from this runtime: another
          // workspace's session would run with the wrong cwd, skills and tools
          // (ninth review P1-05). Its own runtime continues it when it starts.
          if (!planBelongsToDirectory(planId, directory)) continue
          void continueRecoveredPlan(planId, directory)
        }
      }

      reclaim(key)
      lastError = undefined
      return entry
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      if (runtimeInstanceID) RuntimeInstances.unregister(runtimeInstanceID)
      await startedRuntime?.dispose().catch(() => {})
      for (const bridge of bridges) await bridge.close().catch(() => {})
      throw error
    } finally {
      starting.delete(key)
    }
  })()

  starting.set(key, task)
  return task
}

/** Dispose one workspace's runtime, or every runtime when no directory is given. */
async function disposeStopped(entry: RuntimeEntry) {
  if (entry.instanceID) RuntimeInstances.unregister(entry.instanceID)
  // M10-A-3: the bridge's per-session maps die with the runtime.
  entry.detachEventBridge?.()
  await entry.runtime.dispose().catch(() => {})
  await entry.bridges.model.close().catch(() => {})
  await entry.bridges.tool.close().catch(() => {})
  await entry.bridges.mcp.close().catch(() => {})
  await entry.bridges.agent.close().catch(() => {})
  await entry.bridges.task.close().catch(() => {})
}

/** Runtime keys whose in-flight start must not be registered once it finishes. */
const stopping = new Set<string>()

/** Mark in-flight starts of one workspace (or all) as cancelled; they are disposed instead of registered. */
function stopStarting(directory?: string) {
  const prefix = directory === undefined ? "" : `${path.resolve(directory)}\0`
  for (const key of starting.keys()) {
    if (key.startsWith(prefix)) stopping.add(key)
  }
}

export async function stopRuntime(directory?: string) {
  stopStarting(directory)
  const keys = directory === undefined ? [...runtimes.keys()] : entriesForDirectory(directory).map(([key]) => key)
  // M12.1-3-1: a stop is remembered for every workspace it touched, including
  // "stop everything"; otherwise the sweep would revive one on its next tick.
  if (directory === undefined) {
    for (const key of keys) {
      const entry = runtimes.get(key)
      if (entry !== undefined) stoppedWorkspaces.add(path.resolve(entry.directory))
    }
    for (const key of starting.keys()) {
      const index = key.indexOf("\u0000")
      if (index > 0) stoppedWorkspaces.add(path.resolve(key.slice(0, index)))
    }
  } else {
    stoppedWorkspaces.add(path.resolve(directory))
  }
  for (const key of keys) {
    const entry = runtimes.get(key)
    if (!entry) continue
    runtimes.delete(key)
    forgetOwner(key)
    await disposeStopped(entry)
  }
  releaseLeaseSweepIfIdle()
}

/** Stop the process that owns one workspace route (leaving other providers running). */
export async function stopRuntimeEntry(directory: string, runtime: AgentRuntime) {
  for (const [key, entry] of entriesForDirectory(directory)) {
    if (entry.runtime !== runtime) continue
    runtimes.delete(key)
    forgetOwner(key)
    await disposeStopped(entry)
    releaseLeaseSweepIfIdle()
    return true
  }
  return false
}

/** Every live runtime of one workspace (used by the session list). */
export function runtimesForDirectory(directory: string): AgentRuntime[] {
  return entriesForDirectory(directory).map(([, entry]) => entry.runtime)
}

/** Forget the in-memory owner of a deleted session (M9-13). */
export function forgetSessionOwner(dshSessionID: string) {
  sessionOwners.delete(dshSessionID)
  // M10-A-1: a deleted session must not keep a queued model switch alive.
  queuedRoutes.delete(dshSessionID)
  // M10-A-3: nor its event-bridge state or its cached memory log.
  releaseSessionState(dshSessionID)
  releaseMemorySessionState(dshSessionID)
}

/** Record which runtime serves a DSH session (R-64 routing). */
export function bindRuntimeSession(dshSessionID: string, runtime: AgentRuntime) {
  for (const [key, entry] of runtimes) {
    if (entry.runtime !== runtime) continue
    sessionOwners.set(dshSessionID, key)
    // M7-2: a claim resolves the executor of a step through this binding
    // instead of guessing from the workspace directory.
    if (entry.instanceID) RuntimeInstances.bindSession(dshSessionID, entry.instanceID)
    return
  }
}

/** The entry of one live runtime, when this process owns it. */
function entryOfRuntime(runtime: AgentRuntime) {
  for (const entry of runtimes.values()) if (entry.runtime === runtime) return entry
  return undefined
}

/**
 * Persist the route a session's turns really run on (M8-07 / M9-03).
 *
 * Only the prompt path may write it. A read or control path that happens to
 * start a runtime must never record a route the session never ran on: a later
 * recovery would then execute side-effect steps on a default model.
 *
 * M10-A-1: without an explicit route the recorded one wins over the process
 * default. A runtime started for another session of the workspace carries *its*
 * route, and recording that as this session's route silently moved the session
 * to a model it never selected.
 */
function recordSessionRoute(dshSessionID: string, runtime: AgentRuntime, route?: { provider: string; model: string }) {
  const effective = route ?? effectiveRoute(dshSessionID, runtime)
  if (effective) RuntimeSessionMap.setRoute(dshSessionID, effective)
}

/** The route a session's turns really run on: the recorded one, else the process default. */
function effectiveRoute(dshSessionID: string, runtime: AgentRuntime) {
  const recorded = recordedRoute(dshSessionID)
  if (recorded) return recorded
  const entry = entryOfRuntime(runtime)
  return entry ? { provider: entry.provider, model: entry.model } : undefined
}

/** The route the prompt path recorded for a session, when it has one. */
function recordedRoute(dshSessionID: string) {
  const mapping = RuntimeSessionMap.get(dshSessionID)
  if (mapping?.provider === undefined || mapping?.model === undefined) return undefined
  return { provider: mapping.provider, model: mapping.model }
}

/** Route a prompt asks for, with the optional reasoning effort (M10-0-3b). */
type PromptRoute = { provider: string; model: string; reasoningEffort?: string }

/**
 * Model switch a busy session asked for (M10-A-1).
 *
 * A turn that is already running cannot be moved to another model, and stopping
 * the owner would interrupt it. The switch used to be dropped without a trace:
 * the user selected N, the turn ran on M, the recorded route stayed M, and
 * nothing ever told the user. It is queued here and applied before the session's
 * next turn; `queuedPromptRoute` lets the product show that it is pending.
 */
const queuedRoutes = new Map<string, { route: PromptRoute; at: number }>()

/** The model switch a busy session is waiting for, when there is one. */
export function queuedPromptRoute(dshSessionID: string) {
  const queued = queuedRoutes.get(dshSessionID)
  if (!queued) return undefined
  if (Date.now() - queued.at > TURN_STALE_MS) {
    queuedRoutes.delete(dshSessionID)
    return undefined
  }
  return queued.route
}

/**
 * The runtime that should execute one session's turn.
 *
 * A session already bound to a runtime keeps using it. When the prompt route
 * differs (the composer switched provider/model) the previous idle process is
 * released so the session is resumed exactly once in the new one; a busy owner
 * is never stopped (that would interrupt an in-flight turn).
 *
 * M10-A-1: intent and reality may not diverge silently. A switch requested while
 * the session is busy is queued (never dropped) and applied before the next
 * turn; a prompt without an explicit route runs on the session's recorded route
 * and declares it instead of falling back to the workspace default.
 */
export async function runtimeForPrompt(
  dshSessionID: string,
  directory: string,
  route?: PromptRoute,
): Promise<AgentRuntime> {
  const owner = ownerEntry(dshSessionID)
  let busy = owner !== undefined && (owner.turns.get(dshSessionID)?.count ?? 0) > 0
  // A queued switch with no explicit route is the user's next prompt. The DSH
  // state can be idle before the host idle event releases the local marker
  // under load; in that case apply the queue instead of keeping the old model.
  if (busy && route === undefined && queuedPromptRoute(dshSessionID) !== undefined) {
    const state = await owner!.runtime.control.state(dshSessionID).catch(() => undefined)
    if ((state as { running?: boolean } | undefined)?.running === false) {
      markRuntimeIdle(owner!.runtime, dshSessionID)
      busy = false
    }
  }
  // Only *this* session's in-flight turn pins it to its runtime: another
  // session being busy must not silently swallow a model change (B07).
  if (owner && busy) {
    owner.lastUsed = Date.now()
    bindRuntimeSession(dshSessionID, owner.runtime)
    const running = effectiveRoute(dshSessionID, owner.runtime)
    // A switch that is already queued stays queued when the caller asks for
    // nothing; an explicit route either replaces the queue or clears it.
    if (route !== undefined) {
      const current = running
      if (current !== undefined && (route.provider !== current.provider || route.model !== current.model)) {
        queuedRoutes.set(dshSessionID, { route, at: Date.now() })
        log.warn("model switch queued until the running turn ends", {
          dshSessionID,
          requested: `${route.provider}/${route.model}`,
          running: `${current.provider}/${current.model}`,
        })
      } else queuedRoutes.delete(dshSessionID)
    }
    // M9-03: the turn really runs on the owner's route, so that is the route a
    // later recovery has to rebuild.
    recordSessionRoute(dshSessionID, owner.runtime, running)
    return owner.runtime
  }
  // A queued switch is the user's intent and wins over "no route at all".
  const wanted = route ?? queuedPromptRoute(dshSessionID)
  if (wanted === undefined) {
    if (owner) {
      owner.lastUsed = Date.now()
      bindRuntimeSession(dshSessionID, owner.runtime)
      const declared = effectiveRoute(dshSessionID, owner.runtime)
      log.warn("prompt without an explicit route runs on the session's recorded route", { dshSessionID, declared })
      recordSessionRoute(dshSessionID, owner.runtime, declared)
      return owner.runtime
    }
    // M10-A-1: no route and no owner. The recorded route is rebuilt as it was;
    // only a session that never ran anywhere falls back to the workspace
    // default, and that fallback is declared instead of being silent.
    const recorded = recordedRoute(dshSessionID)
    const runtime = await getRuntime(directory, recorded, { explicit: true })
    const declared = effectiveRoute(dshSessionID, runtime)
    log.warn("prompt without an explicit route runs on the declared route", { dshSessionID, declared, rebuilt: recorded !== undefined })
    bindRuntimeSession(dshSessionID, runtime)
    if (declared) RuntimeSessionMap.setRoute(dshSessionID, declared)
    return runtime
  }
  // M9-11: a session that is already served by a live runtime is switched
  // inside that runtime. A second runtime cannot resume a session whose write
  // handle the first one still holds, so starting one fails with
  // "already owned by an active write handle" for as long as the old runtime
  // keeps serving another session of the workspace.
  if (owner && owner.runtime.alive) {
    const current = effectiveRoute(dshSessionID, owner.runtime)
    // The prompt asks for the process's own route and for the route the
    // session already ran on. Issuing session/select-model is not only
    // redundant: on a cold persisted session the control plane resumes it with
    // its own Agent (not the SDK server's), and the SDK prompt that follows can
    // no longer attach to it.
    const sameRoute =
      wanted.provider === owner.provider &&
      wanted.model === owner.model &&
      (current === undefined || (current.provider === wanted.provider && current.model === wanted.model))
    if (sameRoute && wanted.reasoningEffort === undefined) {
      owner.lastUsed = Date.now()
      bindRuntimeSession(dshSessionID, owner.runtime)
      recordSessionRoute(dshSessionID, owner.runtime, wanted)
      queuedRoutes.delete(dshSessionID)
      return owner.runtime
    }
    // Switching models/effort through the control plane is only safe for a
    // session this runtime already has live. A cold session must take the
    // dedicated-route path below instead: there the SDK creates the Agent and
    // owns its write handle.
    if (await owner.runtime.hasLiveAgent(dshSessionID)) {
      // M10-0-3b: DSH replaces the whole selection, so an omitted effort resets a
      // previously selected one. The caller's effort travels with the route.
      const outcome = await owner.runtime
        .selectModel(dshSessionID, wanted.provider, wanted.model, wanted.reasoningEffort)
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        )
      if (outcome.ok) {
        owner.lastUsed = Date.now()
        bindRuntimeSession(dshSessionID, owner.runtime)
        recordSessionRoute(dshSessionID, owner.runtime, wanted)
        queuedRoutes.delete(dshSessionID)
        return owner.runtime
      }
      const code = (outcome.error as { code?: string } | undefined)?.code
      // The session is not materialized in that runtime, or the model is not
      // available there: fall back to a dedicated runtime.
      if (code !== "session/not-found" && code !== "session/model-unavailable") throw outcome.error
      // M10-0-3b: an explicitly requested reasoning effort the owner refuses must
      // not be answered with that silent fallback — it would drop the effort and
      // run the turn on the model default.
      if (wanted.reasoningEffort !== undefined && code === "session/model-unavailable") throw outcome.error
    }
  }
  const next = await startRuntime(path.resolve(directory), wanted, { explicit: true })
  if (owner && owner.runtime !== next.runtime) {
    // B07: migrating one session must not take the process away from the other
    // sessions it still serves. The old runtime is stopped only when nothing
    // else is bound to it and it has no turn in flight.
    const stillUsed =
      owner.active > 0 ||
      [...sessionOwners.entries()].some(([session, key]) => session !== dshSessionID && key === runtimeKeyOf(owner))
    if (!stillUsed) await stopRuntimeEntry(directory, owner.runtime)
  }
  bindRuntimeSession(dshSessionID, next.runtime)
  recordSessionRoute(dshSessionID, next.runtime, wanted)
  queuedRoutes.delete(dshSessionID)
  next.lastUsed = Date.now()
  return next.runtime
}

/** Registry key of an entry (its runtimes map key). */
function runtimeKeyOf(entry: RuntimeEntry) {
  for (const [key, candidate] of runtimes) if (candidate === entry) return key
  return undefined
}

/**
 * Runtime that serves a session's reads and control operations.
 *
 * M9-03: it neither binds the session nor records a route. A read must not
 * decide which model a later recovery runs on, so a session whose route was
 * never recorded is read through any runtime of its workspace instead of being
 * pinned to a default one; a recorded route is rebuilt as it was.
 */
export async function runtimeForSession(dshSessionID: string, directory: string): Promise<AgentRuntime> {
  const owner = ownerEntry(dshSessionID)
  if (owner) {
    owner.lastUsed = Date.now()
    return owner.runtime
  }
  const mapping = RuntimeSessionMap.get(dshSessionID)
  const route =
    mapping?.provider !== undefined && mapping?.model !== undefined
      ? { provider: mapping.provider, model: mapping.model }
      : undefined
  return getRuntime(directory, route)
}

/** A03: abort the in-flight provider requests for one DSH session. */
export function cancelModelRequests(runtime: AgentRuntime, dshSessionID: string) {
  for (const entry of runtimes.values()) {
    if (entry.runtime !== runtime) continue
    return entry.bridges.model.cancelSession(dshSessionID)
  }
  return 0
}

/** The profile's default agent preset for a workspace (undefined when unknown). */
export function runtimeDefaultAgent(directory: string) {
  return entriesForDirectory(directory)
    .map(([, entry]) => entry.defaultAgent)
    .find((agent): agent is string => agent !== undefined)
}

/** Mark a turn of one DSH session busy (P1-04 LRU protection, per session since P1-02). */
export function markRuntimeBusy(runtime: AgentRuntime, dshSessionID: string) {
  for (const entry of runtimes.values()) {
    if (entry.runtime !== runtime) continue
    pruneStaleTurns(entry)
    entry.active += 1
    const turn = entry.turns.get(dshSessionID)
    if (turn) {
      turn.count += 1
      turn.at = Date.now()
    } else entry.turns.set(dshSessionID, { count: 1, at: Date.now() })
    return
  }
}

/**
 * Mark one DSH session idle; a different session ending leaves other markers
 * alone (B10).
 *
 * An idle notice without a matching busy marker must release nothing: a turn
 * that ran through a direct runtime submit never got a marker, and decrementing
 * on its idle event zeroed the counter while another session's turn was still
 * in flight — the LRU then reclaimed a live runtime. The marker is the only
 * thing that authorizes a release, so a double release (prompt `finally` plus
 * the DSH idle notice) is impossible too.
 */
export function markRuntimeIdle(runtime: AgentRuntime, dshSessionID: string) {
  for (const entry of runtimes.values()) {
    if (entry.runtime !== runtime) continue
    const turn = entry.turns.get(dshSessionID)
    if (!turn || turn.count <= 0) return
    if (entry.active > 0) entry.active -= 1
    turn.count -= 1
    if (turn.count === 0) entry.turns.delete(dshSessionID)
    return
  }
}


/** Workspace directories that currently own a live runtime. */
export function runningWorkspaces() {
  return [...new Set([...runtimes.values()].map((entry) => entry.directory))]
}
