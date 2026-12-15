import path from "node:path"
import { existsSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { Flag } from "@opencode-ai/core/flag/flag"
import { AgentRuntime } from "./adapter"
import { startModelBridge, type ModelBridge } from "./model-bridge"
import { startToolBridge, type ToolBridge } from "./tool-bridge"
import { startMcpBridge, type McpBridge } from "./mcp-bridge"
import { listRuntimeAgents, startAgentBridge, type AgentBridge } from "./agent-bridge"
import { startTaskBridge, type TaskBridge } from "./task-bridge"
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
import { beginAutoContinue, clearAutoContinue, commitAutoContinue, recoverInterruptedPlans, stalledPlans, TaskPlan } from "./task-plan"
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
  directory: string
  profile: string
  /** Profile default agent preset (the only preset a top-level SDK session gets). */
  defaultAgent?: string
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
}

/**
 * One DSH runtime **per workspace** (D-066 #1).
 *
 * DSH resolves skills, MCP servers, the tool allowlist and the working directory
 * per process, so two projects in one process would share them. Each workspace
 * therefore owns its own child process plus its own bridge servers; the map is
 * bounded (LRU) and idle entries are reclaimed so a long-running server does not
 * accumulate ~500 MB runtimes.
 */
const runtimes = new Map<string, RuntimeEntry>()
const starting = new Map<string, Promise<RuntimeEntry>>()
let lastError: string | undefined

// Read lazily so operators (and tests) can tune them without a module reload.
const maxRuntimes = () => Math.max(1, Number(Flag.OPENCODE_RUNTIME_MAX_WORKSPACES ?? 4))
const idleReclaimMs = () => Math.max(0, Number(Flag.OPENCODE_RUNTIME_IDLE_MS ?? 10 * 60_000))

/** Profile directory for a workspace: the base name for cwd, a hashed name otherwise. */
function profileFor(directory: string) {
  const base = Flag.OPENCODE_RUNTIME_PROFILE ?? "octo"
  if (path.resolve(directory) === path.resolve(process.cwd())) return base
  return `${base}-${createHash("sha1").update(path.resolve(directory)).digest("hex").slice(0, 8)}`
}

function disposeEntry(entry: RuntimeEntry) {
  void entry.runtime.dispose().catch((error) => log.warn("runtime dispose failed", { directory: entry.directory, error: String(error) }))
  for (const bridge of Object.values(entry.bridges)) {
    void bridge.close().catch((error) => log.warn("bridge close failed", { directory: entry.directory, error: String(error) }))
  }
}

/** Reclaim idle runtimes and enforce the per-process cap (least recently used first). */
function reclaim(keep: string) {
  const now = Date.now()
  for (const [directory, entry] of [...runtimes]) {
    if (directory === keep) continue
    // A runtime with an in-flight turn is never reclaimed, even when idle-looking.
    if (entry.active > 0) continue
    const idle = idleReclaimMs()
    if (idle > 0 && now - entry.lastUsed >= idle) {
      log.info("reclaiming idle runtime", { directory })
      runtimes.delete(directory)
      disposeEntry(entry)
    }
  }
  // The cap is inclusive: exactly `maxRuntimes` live processes are allowed.
  while (runtimes.size > maxRuntimes()) {
    const oldest = [...runtimes.entries()]
      .filter(([directory]) => directory !== keep)
      .filter(([, entry]) => entry.active === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]
    if (!oldest) {
      // Every other workspace is busy: allow a temporary over-cap process rather
      // than interrupting an active turn (fifth review P1-04).
      log.warn("workspace runtime cap exceeded; all other runtimes are busy", { keep, live: runtimes.size })
      break
    }
    log.info("reclaiming least recently used runtime", { directory: oldest[0] })
    runtimes.delete(oldest[0])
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
  const primary = runtimes.get(path.resolve(process.cwd())) ?? [...runtimes.values()][0]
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
          // No explicit `model`: use the first explicitly configured provider
          // that has **credentials** and a model catalog, so a clean install
          // can list and read sessions (and prompt) without a top-level model.
          // Providers without credentials are skipped: guessing those produced
          // a confusing ProviderModelNotFoundError and a dead sidebar.
          for (const [provider, entry] of Object.entries(cfg.provider ?? {})) {
            const models = Object.keys((entry as { models?: Record<string, unknown> }).models ?? {})
            const options = (entry as { options?: { apiKey?: string; headers?: Record<string, string> } }).options
            const authenticated = Boolean(options?.apiKey) || Boolean(options?.headers && Object.keys(options.headers).length > 0)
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
 * Start (or reuse) the runtime that owns one workspace directory. Sessions are
 * routed to the runtime of their own directory (P0-02), so two workspaces never
 * share skills, MCP servers, tool allowlists or a working directory.
 */
export async function getRuntime(
  directory: string = process.cwd(),
  /**
   * Model to start a fresh runtime with. A clean install has providers but no
   * top-level `model`, and the first prompt carries the model chosen in the
   * composer; using it here avoids the chicken-and-egg where the runtime cannot
   * start before a session model is selected.
   */
  route?: { provider: string; model: string },
): Promise<AgentRuntime> {
  const key = path.resolve(directory)
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
  const existing = runtimes.get(key)
  if (existing) {
    existing.lastUsed = Date.now()
    reclaim(key)
    return existing.runtime
  }
  const pending = starting.get(key)
  if (pending) return (await pending).runtime

  const task = (async (): Promise<RuntimeEntry> => {
    try {
      if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
      const dshBin = requireEnv(Flag.OPENCODE_RUNTIME_DSH_BIN, "OPENCODE_RUNTIME_DSH_BIN")
      const dshHome = requireEnv(Flag.OPENCODE_RUNTIME_DSH_HOME, "OPENCODE_RUNTIME_DSH_HOME")
      const profile = profileFor(directory)
      const root = pluginRoot()
      // P0-01: env wins; otherwise the user's configured model is used so a
      // clean installation does not need runtime-specific env variables.
      const routed =
        route ??
        (Flag.OPENCODE_RUNTIME_PROVIDER && Flag.OPENCODE_RUNTIME_MODEL
          ? { provider: Flag.OPENCODE_RUNTIME_PROVIDER, model: Flag.OPENCODE_RUNTIME_MODEL }
          : await resolveProviderModel(directory))
      const provider = routed.provider
      const model = routed.model

      // Multi-agent delegation (phase 7): OctoAgent agents become DSH agent
      // presets, so the `subagent` tool can delegate to them by name.
      const delegable = (await listRuntimeAgents(directory)).filter(
        (agent) => !agent.hidden && typeof agent.prompt === "string" && agent.prompt.length > 0,
      )

      await ensureProfile({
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
          { name: "@octo-agent-ai/dsh-task-bridge-plugin", path: path.join(root, "octo-task-bridge") },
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
      })

      // P1-08: bridge bearer token must be cryptographically random.
      const bridgeToken = `octo-bridge-${randomUUID()}`
      const modelBridge = await startModelBridge({ directory, token: bridgeToken })
      const toolBridge = await startToolBridge({ directory, token: bridgeToken })
      const mcpBridge = await startMcpBridge({ directory, token: bridgeToken })
      const agentBridge = await startAgentBridge({ directory, token: bridgeToken })
      const taskBridge = await startTaskBridge({ token: bridgeToken })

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
          OCTO_MODEL_BRIDGE_TOKEN: bridgeToken,
          // Register every configured provider: a session may select a
          // different provider later without restarting the workspace runtime.
          OCTO_MODEL_BRIDGE_PROVIDERS: [...new Set([provider, ...(await configuredProviderIds(directory))])].join(","),
          OCTO_TOOL_BRIDGE_URL: toolBridge.url,
          OCTO_TOOL_BRIDGE_TOKEN: bridgeToken,
          OCTO_MCP_BRIDGE_URL: mcpBridge.url,
          OCTO_MCP_BRIDGE_TOKEN: bridgeToken,
          OCTO_AGENT_BRIDGE_URL: agentBridge.url,
          OCTO_AGENT_BRIDGE_TOKEN: bridgeToken,
          // The delegation tool's preset enum is fixed at materialization time;
          // the plugin compares it with the live catalog and reports drift.
          ...(delegable.length === 0 ? {} : { OCTO_AGENT_PRESET_ALLOWLIST: delegable.map((agent) => agent.name).join(",") }),
          OCTO_TASK_BRIDGE_URL: taskBridge.url,
          OCTO_TASK_BRIDGE_TOKEN: bridgeToken,
        },
      })
      // Memory adaptation (D-037): extract on DSH session idle, using the
      // shadow mapping for the OctoAgent directory and the event log for
      // messages. Failures stay silent, matching the in-tree worker.
      started.onSessionIdle((sessionID) => {
        // An async submit marked the workspace busy; any idle turn releases one.
        markRuntimeIdle(directory)
        const mapping = RuntimeSessionMap.get(sessionID)
        void extractForRuntimeSession({
          control: started.control,
          dshSessionID: sessionID,
          directory: mapping?.directory ?? directory,
        }).catch(() => {})
      })

      // Product event bus bridge (review §3.4): committed DSH messages are
      // republished as the product's own message events.
      attachRuntimeEventBridge(started)

      // Long-running task recovery (review §3.3): plans whose steps were
      // running when the process died are resumed on startup — safe steps are
      // requeued, side-effect steps stay blocked until they are forced — and the
      // owning session is asked to continue, so no user "continue" is needed.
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
          const plan = TaskPlan.status(planId)
          if (!plan.sessionID) continue
          // Mark pending first (dedupe concurrent restarts), commit only after a
          // successful receipt, and clear on failure so the next restart retries.
          if (!beginAutoContinue(planId)) continue
          const text =
            `检测到未完成的任务计划 ${plan.planId}（${plan.title ?? "未命名"}）。` +
            `请先用 octo_plan_status 查看状态，再用 octo_plan_claim 领取可执行步骤继续执行；` +
            `副作用步骤需要显式确认（force）后再执行。`
          // Stable idempotency key + busy marker: a crash after the enqueue and
          // before the commit must not resubmit, and the LRU must not reclaim the
          // runtime mid-recovery (sixth review P1-03).
          markRuntimeBusy(directory)
          void started
            .submit(plan.sessionID, [{ type: "text", text }], `auto-continue:${planId}`)
            .then(() => commitAutoContinue(planId))
            .catch((error) => {
              clearAutoContinue(planId)
              log.warn("task auto-continue submit failed", { planId, error: String(error) })
            })
        }
      }

      const entry: RuntimeEntry = {
        directory: key,
        profile,
        ...(delegable.length === 0 ? {} : { defaultAgent: delegable[0]!.name }),
        runtime: started,
        bridges: { model: modelBridge, tool: toolBridge, mcp: mcpBridge, agent: agentBridge, task: taskBridge },
        lastUsed: Date.now(),
        active: 0,
      }
      runtimes.set(key, entry)
      reclaim(key)
      lastError = undefined
      return entry
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      starting.delete(key)
    }
  })()

  starting.set(key, task)
  return (await task).runtime
}

/** Dispose one workspace's runtime, or every runtime when no directory is given. */
export async function stopRuntime(directory?: string) {
  const keys = directory === undefined ? [...runtimes.keys()] : [path.resolve(directory)]
  for (const key of keys) {
    const entry = runtimes.get(key)
    if (!entry) continue
    runtimes.delete(key)
    await entry.runtime.dispose().catch(() => {})
    await entry.bridges.model.close().catch(() => {})
    await entry.bridges.tool.close().catch(() => {})
    await entry.bridges.mcp.close().catch(() => {})
    await entry.bridges.agent.close().catch(() => {})
    await entry.bridges.task.close().catch(() => {})
  }
}

/** The profile's default agent preset for a workspace (undefined when unknown). */
export function runtimeDefaultAgent(directory: string) {
  return runtimes.get(path.resolve(directory))?.defaultAgent
}

/** Mark a workspace busy for the duration of a turn (P1-04 LRU protection). */
export function markRuntimeBusy(directory: string) {
  const entry = runtimes.get(path.resolve(directory))
  if (entry) entry.active += 1
}

export function markRuntimeIdle(directory: string) {
  const entry = runtimes.get(path.resolve(directory))
  if (entry && entry.active > 0) entry.active -= 1
}

/** Workspace directories that currently own a live runtime. */
export function runningWorkspaces() {
  return [...runtimes.keys()]
}

