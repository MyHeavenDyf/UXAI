import path from "node:path"
import { randomUUID } from "node:crypto"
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
import { markAutoContinued, recoverInterruptedPlans, stalledPlans, TaskPlan } from "./task-plan"
import { attachRuntimeEventBridge } from "./event-bridge"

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
}

let runtime: AgentRuntime | undefined
let starting: Promise<AgentRuntime> | undefined
let lastError: string | undefined
let modelBridge: ModelBridge | undefined
let toolBridge: ToolBridge | undefined
let mcpBridge: McpBridge | undefined
let agentBridge: AgentBridge | undefined
let taskBridge: TaskBridge | undefined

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
  return {
    enabled: runtimeEnabled(),
    mode: runtimeMode(),
    started: runtime !== undefined,
    ...(runtime?.pid === undefined ? {} : { pid: runtime.pid }),
    ...(lastError === undefined ? {} : { error: lastError }),
    ...(Flag.OPENCODE_RUNTIME_PROFILE === undefined ? {} : { profile: Flag.OPENCODE_RUNTIME_PROFILE }),
    ...(Flag.OPENCODE_RUNTIME_DSH_HOME === undefined ? {} : { dshHome: Flag.OPENCODE_RUNTIME_DSH_HOME }),
    ...(modelBridge === undefined ? {} : { modelBridge: modelBridge.url }),
    ...(toolBridge === undefined ? {} : { toolBridge: toolBridge.url }),
    ...(mcpBridge === undefined ? {} : { mcpBridge: mcpBridge.url }),
    ...(agentBridge === undefined ? {} : { agentBridge: agentBridge.url }),
    ...(taskBridge === undefined ? {} : { taskBridge: taskBridge.url }),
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
          // Do not guess a provider: an unauthenticated guess fails later with a
          // confusing provider error, so an unconfigured deployment is told
          // exactly what to set.
          throw new Error(
            "no model configured for the DeepSeek Harness runtime: set `model` in the OpenCode config " +
              "or OPENCODE_RUNTIME_PROVIDER / OPENCODE_RUNTIME_MODEL",
          )
        }),
      ),
  })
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

function repoRoot() {
  return path.resolve(import.meta.dir, "..", "..", "..", "..")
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

/** Start the runtime on first use; subsequent calls reuse the same process. */
export async function getRuntime(): Promise<AgentRuntime> {
  if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
  if (runtime) return runtime
  if (starting) return starting

  starting = (async () => {
    try {
      if (!runtimeEnabled()) throw new Error("the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)")
      const dshBin = requireEnv(Flag.OPENCODE_RUNTIME_DSH_BIN, "OPENCODE_RUNTIME_DSH_BIN")
      const dshHome = requireEnv(Flag.OPENCODE_RUNTIME_DSH_HOME, "OPENCODE_RUNTIME_DSH_HOME")
      const profile = Flag.OPENCODE_RUNTIME_PROFILE ?? "octo"
      const root = repoRoot()
      const directory = process.cwd()
      // P0-01: env wins; otherwise the user's configured model is used so a
      // clean installation does not need runtime-specific env variables.
      const routed =
        Flag.OPENCODE_RUNTIME_PROVIDER && Flag.OPENCODE_RUNTIME_MODEL
          ? { provider: Flag.OPENCODE_RUNTIME_PROVIDER, model: Flag.OPENCODE_RUNTIME_MODEL }
          : await resolveProviderModel(directory)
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
          { name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(root, "packages", "octo-runtime") },
          { name: "@octo-agent-ai/dsh-model-bridge-plugin", path: path.join(root, "packages", "octo-model-bridge") },
          { name: "@octo-agent-ai/dsh-tool-bridge-plugin", path: path.join(root, "packages", "octo-tool-bridge") },
          { name: "@octo-agent-ai/dsh-mcp-bridge-plugin", path: path.join(root, "packages", "octo-mcp-bridge") },
          { name: "@octo-agent-ai/dsh-agent-presets-plugin", path: path.join(root, "packages", "octo-agent-presets") },
          { name: "@octo-agent-ai/dsh-task-bridge-plugin", path: path.join(root, "packages", "octo-task-bridge") },
          {
            name: "@octo-agent-ai/dsh-agent-persona-plugin",
            path: path.join(root, "packages", "octo-agent-persona"),
            // Only mounted as a child of an agent preset, never as a top-level row.
            mountOnly: true,
          },
        ],
        mcpManager: true,
        security: { defaultPreset: "workspace-write" },
        compaction: OCTO_COMPACTION_POLICY,
      })

      // P1-08: bridge bearer token must be cryptographically random.
      const bridgeToken = `octo-bridge-${randomUUID()}`
      modelBridge = await startModelBridge({ directory, token: bridgeToken })
      toolBridge = await startToolBridge({ directory, token: bridgeToken })
      mcpBridge = await startMcpBridge({ directory, token: bridgeToken })
      agentBridge = await startAgentBridge({ directory, token: bridgeToken })
      taskBridge = await startTaskBridge({ token: bridgeToken })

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
          OCTO_MODEL_BRIDGE_PROVIDERS: provider,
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
        // `markAutoContinued` makes this once per plan so a restart loop cannot
        // re-prompt the same plan forever (P0-09).
        const candidates = [...recovery.resumed.map((entry) => entry.planId), ...stalledPlans().map((plan) => plan.planId)]
        for (const planId of candidates) {
          const plan = TaskPlan.status(planId)
          if (!plan.sessionID) continue
          if (!markAutoContinued(planId)) continue
          const text =
            `检测到未完成的任务计划 ${plan.planId}（${plan.title ?? "未命名"}）。` +
            `请先用 octo_plan_status 查看状态，再用 octo_plan_claim 领取可执行步骤继续执行；` +
            `副作用步骤需要显式确认（force）后再执行。`
          void started
            .submit(plan.sessionID, [{ type: "text", text }])
            .catch((error) => log.warn("task auto-continue submit failed", { planId, error: String(error) }))
        }
      }

      runtime = started
      lastError = undefined
      return started
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      starting = undefined
    }
  })()

  return starting
}

export async function stopRuntime() {
  const current = runtime
  runtime = undefined
  await current?.dispose()
  await modelBridge?.close()
  await toolBridge?.close()
  await mcpBridge?.close()
  await agentBridge?.close()
  await taskBridge?.close()
  taskBridge = undefined
  agentBridge = undefined
  mcpBridge = undefined
  modelBridge = undefined
  toolBridge = undefined
}
