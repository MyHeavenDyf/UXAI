import { Flag } from "@opencode-ai/core/flag/flag"
import { AgentRuntime } from "./adapter"

export type RuntimeStatus = {
  enabled: boolean
  started: boolean
  pid?: number
  error?: string
  profile?: string
  dshHome?: string
}

let runtime: AgentRuntime | undefined
let starting: Promise<AgentRuntime> | undefined
let lastError: string | undefined

/** The runtime switch: only `OPENCODE_RUNTIME=dsh` routes work to DeepSeek Harness. */
export function runtimeEnabled() {
  return Flag.OPENCODE_RUNTIME === "dsh"
}

export function runtimeStatus(): RuntimeStatus {
  return {
    enabled: runtimeEnabled(),
    started: runtime !== undefined,
    ...(runtime?.pid === undefined ? {} : { pid: runtime.pid }),
    ...(lastError === undefined ? {} : { error: lastError }),
    ...(Flag.OPENCODE_RUNTIME_PROFILE === undefined ? {} : { profile: Flag.OPENCODE_RUNTIME_PROFILE }),
    ...(Flag.OPENCODE_RUNTIME_DSH_HOME === undefined ? {} : { dshHome: Flag.OPENCODE_RUNTIME_DSH_HOME }),
  }
}

function requireEnv(value: string | undefined, name: string) {
  if (!value) throw new Error(`${name} must be set when OPENCODE_RUNTIME=dsh`)
  return value
}

/** Start the runtime on first use; subsequent calls reuse the same process. */
export async function getRuntime(): Promise<AgentRuntime> {
  if (!runtimeEnabled()) throw new Error("OPENCODE_RUNTIME is not set to dsh")
  if (runtime) return runtime
  if (starting) return starting

  starting = (async () => {
    try {
      const started = await AgentRuntime.start({
        dshBin: requireEnv(Flag.OPENCODE_RUNTIME_DSH_BIN, "OPENCODE_RUNTIME_DSH_BIN"),
        dshHome: requireEnv(Flag.OPENCODE_RUNTIME_DSH_HOME, "OPENCODE_RUNTIME_DSH_HOME"),
        profile: Flag.OPENCODE_RUNTIME_PROFILE ?? "octo",
        nodeBin: Flag.OPENCODE_RUNTIME_NODE_BIN,
        cwd: process.cwd(),
        provider: requireEnv(Flag.OPENCODE_RUNTIME_PROVIDER, "OPENCODE_RUNTIME_PROVIDER"),
        model: requireEnv(Flag.OPENCODE_RUNTIME_MODEL, "OPENCODE_RUNTIME_MODEL"),
      })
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
}
