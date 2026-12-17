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
import { ensureSessionMapping } from "./session-resolve"
import { RuntimeInstances, readOrCreateHostID } from "./runtime-registry"
import { Dispatch } from "./dispatch"
import { extractForRuntimeSession } from "./memory"
import { RuntimeSessionMap } from "./session-map"
import { ensureProfile } from "./profile"
import { Global } from "@opencode-ai/core/global"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import {
  beginAutoContinue,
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
import { attachRuntimeEventBridge } from "./event-bridge"
import { RUNTIME_CAPABILITY_MATRIX } from "./capability"

const log = Log.create({ service: "runtime" })

export type RuntimeStatus = {
  enabled: boolean
  mode?: RuntimeMode
  started: boolean
  pid?: number
  error?: string
  profile?: string
  dshHome?: string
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
/**
 * Periodic lease-expiry sweep for running steps whose owner is gone or silent.
 *
 * The interval bounds how long a lost attempt stays stuck: with a 180s lease the
 * sweep runs every 60s, so recovery starts well inside the 180s target (M3).
 */
const LEASE_SWEEP_MS = 60_000
let leaseTimer: ReturnType<typeof setInterval> | undefined
function scheduleLeaseSweep() {
  if (leaseTimer) return
  leaseTimer = setInterval(() => {
    const recovered = recoverInterruptedPlans()
    if (recovered.resumed.length > 0) {
      log.info("recovered expired task claims", { resumed: recovered.resumed })
      // A sweep that only logs leaves the plan waiting for the next restart.
      // Continue the recovered plans from the runtime that owns them (B08).
      for (const entry of recovered.resumed) void continueRecoveredPlan(entry.planId)
    }
    // Dispatches whose backoff ran out (a submit that failed, a host that
    // restarted mid-flight) are retried here instead of waiting for a restart.
    for (const record of Dispatch.due()) void continueRecoveredPlan(record.planId)
    // Plans waiting out a transient provider condition (quota / network) are
    // continued once the wait expires; nothing is failed and no limit is
    // worked around (AT19).
    for (const planId of TaskPlan.waitingPlans()) void continueRecoveredPlan(planId)
  }, LEASE_SWEEP_MS)
  leaseTimer.unref?.()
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

/** Ask the owning session to continue a plan the sweep just recovered. */
export async function continueRecoveredPlan(planId: string, directory?: string) {
  if (process.env.OCTO_TASK_AUTO_CONTINUE === "0") return
  try {
    const plan = TaskPlan.status(planId)
    if (!plan.sessionID) return
    const dshSessionID = planDshSessionID(planId)
    if (dshSessionID === undefined) return
    // M3: the decision is durable before it is attempted. The dispatch record
    // carries the generation and the idempotency key, so a crash between the
    // decision and the submit cannot lose it, a failed submit is retried after a
    // backoff, and concurrent callers submit once per generation.
    const epoch = planRecoveryEpoch(planId)
    // The claim hands out the owner token of this attempt: every later
    // transition must carry it, so a superseded attempt cannot write the
    // record (M8-01).
    const { record, claimed, owner: token, escalated } = Dispatch.begin({ planId, kind: "auto-continue", recoveryEpoch: epoch })
    if (!claimed) {
      if (escalated) {
        log.warn("task auto-continue needs an operator", { planId, actionId: record.actionId, error: record.error })
      }
      return
    }
    // M7-2 / M8-07: the plan is continued by the runtime that really owns its
    // session. Handing the turn to another runtime of the same workspace would
    // run it with another provider, model, skill set and cwd. With no live
    // binding, the route the session really used is rebuilt — and a session
    // whose route was never recorded is blocked instead of being run on a
    // default model (D-M8-01).
    const mapping = RuntimeSessionMap.get(dshSessionID)
    const route =
      mapping?.provider !== undefined && mapping?.model !== undefined
        ? { provider: mapping.provider, model: mapping.model }
        : undefined
    const planDirectory = directory ?? planOwner(planId).directory
    let target = ownerEntry(dshSessionID)
    if (!target) {
      if (!route || planDirectory === undefined) {
        // D-M8-01: no recorded route, no default model. The user has to send a
        // message (which records the route) before the plan continues.
        TaskPlan.markBlocked(planId, "route-unknown")
        Dispatch.settle(record.actionId, undefined, token)
        log.warn("task auto-continue is blocked: the session has no recorded route", { planId })
        return
      }
      try {
        const runtime = await runtimeForPrompt(dshSessionID, planDirectory, route)
        target = [...runtimes.values()].find((entry) => entry.runtime === runtime)
      } catch (error) {
        // The route is known but the runtime cannot be rebuilt right now: keep
        // the decision durable and let the backoff retry it.
        Dispatch.fail(record.actionId, String(error), token)
        return
      }
    }
    if (!target || !target.runtime.alive || !planBelongsToDirectory(planId, target.directory)) {
      // Nothing may run this plan right now: keep the decision durable and let
      // the backoff retry it, instead of dropping it or guessing an executor.
      Dispatch.fail(record.actionId, "no live runtime owns the plan's session", token)
      return
    }
    if (!Dispatch.dispatching(record.actionId, token)) return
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
    const text = autoContinuePrompt(plan)
    // M8-04: a pause or a cancel can land between the claim and the enqueue. A
    // plan that is stopping must not get a new turn.
    const current = TaskPlan.status(planId)
    if (current.paused === true || current.phase === "pausing" || current.phase === "resuming" || current.phase === "cancelling") {
      Dispatch.fail(record.actionId, "the plan is stopping", token)
      return
    }
    markRuntimeBusy(target.runtime, dshSessionID)
    // Whether DSH took the turn. Only then may the idle notice release the busy
    // marker; every other path has to release it here (M7-3).
    let handed = false
    try {
      const receipt = await target.runtime.submit(dshSessionID, [{ type: "text", text }], record.idempotencyKey)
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
  } catch (error) {
    // Every background trigger calls this without awaiting: a throw here would
    // become an unhandled rejection (M7-5).
    log.warn("task auto-continue failed", { planId, error: String(error) })
  }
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
 */
export const OCTO_COMPACTION_POLICY = {
  thresholdRatio: 0.85,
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
): Promise<AgentRuntime> {
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
  const resolved = path.resolve(directory)
  if (route) return (await startRuntime(resolved, route)).runtime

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
  return (await startRuntime(resolved, fallback)).runtime
}

/** Start (or reuse) the runtime for one exact workspace route. */
async function startRuntime(directory: string, route: { provider: string; model: string }): Promise<RuntimeEntry> {
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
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
        const recovered = recoverInterruptedPlans({ instanceID: runtimeInstanceID })
        if (recovered.resumed.length > 0) {
          log.info("recovered task plans after the runtime exited", { resumed: recovered.resumed })
          for (const entry of recovered.resumed) void continueRecoveredPlan(entry.planId)
        }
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
      attachRuntimeEventBridge(started)

      const entry: RuntimeEntry = {
        directory,
        provider,
        model,
        profile,
        ...(delegable.length === 0 ? {} : { defaultAgent: delegable[0]!.name }),
        runtime: started,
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
        const current = runtimes.get(key)
        if (current?.runtime !== started) return
        runtimes.delete(key)
        forgetOwner(key)
        void disposeStopped(current).catch(() => {})
      })

      // Long-running task recovery (review §3.3): plans whose steps were
      // running when their owning process died are resumed — safe steps are
      // requeued, side-effect steps stay blocked until they are forced — and
      // the owning session is asked to continue, so no user "continue" is
      // needed. Plans still owned by a live process are never touched, so this
      // is safe to run on every runtime start.
      const recovery = recoverInterruptedPlans()
      if (recovery.resumed.length > 0) log.info("recovered interrupted task plans", { resumed: recovery.resumed })
      if (process.env.OCTO_TASK_AUTO_CONTINUE !== "0") {
        // Interrupted plans (a step was running) and stalled plans (queued steps,
        // nothing running) both continue without the user typing "continue".
        // `beginAutoContinue`/`commitAutoContinue` make this once per plan so a
        // restart loop cannot re-prompt the same plan forever; a failed submit
        // clears the marker so the next restart retries (P0-09/P1-06).
        const candidates = [...recovery.resumed.map((entry) => entry.planId), ...stalledPlans().map((plan) => plan.planId)]
        for (const planId of candidates) {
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
  for (const key of keys) {
    const entry = runtimes.get(key)
    if (!entry) continue
    runtimes.delete(key)
    forgetOwner(key)
    await disposeStopped(entry)
  }
}

/** Stop the process that owns one workspace route (leaving other providers running). */
export async function stopRuntimeEntry(directory: string, runtime: AgentRuntime) {
  for (const [key, entry] of entriesForDirectory(directory)) {
    if (entry.runtime !== runtime) continue
    runtimes.delete(key)
    forgetOwner(key)
    await disposeStopped(entry)
    return true
  }
  return false
}

/** Every live runtime of one workspace (used by the session list). */
export function runtimesForDirectory(directory: string): AgentRuntime[] {
  return entriesForDirectory(directory).map(([, entry]) => entry.runtime)
}

/** Record which runtime serves a DSH session (R-64 routing). */
export function bindRuntimeSession(dshSessionID: string, runtime: AgentRuntime) {
  for (const [key, entry] of runtimes) {
    if (entry.runtime !== runtime) continue
    sessionOwners.set(dshSessionID, key)
    // M7-2: a claim resolves the executor of a step through this binding
    // instead of guessing from the workspace directory.
    if (entry.instanceID) RuntimeInstances.bindSession(dshSessionID, entry.instanceID)
    // M8-07: a recovered plan is continued on the route the session really used.
    RuntimeSessionMap.setRoute(dshSessionID, { provider: entry.provider, model: entry.model })
    return
  }
}

/**
 * The runtime that should execute one session's turn.
 *
 * A session already bound to a runtime keeps using it. When the prompt route
 * differs (the composer switched provider/model) the previous idle process is
 * released so the session is resumed exactly once in the new one; a busy owner
 * is never stopped (that would interrupt an in-flight turn).
 */
export async function runtimeForPrompt(
  dshSessionID: string,
  directory: string,
  route?: { provider: string; model: string },
): Promise<AgentRuntime> {
  const owner = ownerEntry(dshSessionID)
  // Only *this* session's in-flight turn pins it to its runtime: another
  // session being busy must not silently swallow a model change (B07).
  if (owner && (owner.turns.get(dshSessionID)?.count ?? 0) > 0) {
    owner.lastUsed = Date.now()
    bindRuntimeSession(dshSessionID, owner.runtime)
    return owner.runtime
  }
  if (route === undefined) {
    if (owner) {
      owner.lastUsed = Date.now()
      bindRuntimeSession(dshSessionID, owner.runtime)
      return owner.runtime
    }
    const runtime = await getRuntime(directory)
    bindRuntimeSession(dshSessionID, runtime)
    return runtime
  }
  const next = await startRuntime(path.resolve(directory), route)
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
  next.lastUsed = Date.now()
  return next.runtime
}

/** Registry key of an entry (its runtimes map key). */
function runtimeKeyOf(entry: RuntimeEntry) {
  for (const [key, candidate] of runtimes) if (candidate === entry) return key
  return undefined
}

/** Runtime that owns a session for cancel/rename/fork/command (owner, else any). */
export async function runtimeForSession(dshSessionID: string, directory: string): Promise<AgentRuntime> {
  const owner = ownerEntry(dshSessionID)
  if (owner) {
    owner.lastUsed = Date.now()
    bindRuntimeSession(dshSessionID, owner.runtime)
    return owner.runtime
  }
  const runtime = await getRuntime(directory)
  bindRuntimeSession(dshSessionID, runtime)
  return runtime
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
