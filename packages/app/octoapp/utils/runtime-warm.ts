import { serverAuthHeaders } from "./headers"

export type RuntimeWarmTarget = {
  directory: string
  provider: string
  model: string
}

/** A repeat for the same route inside this window is a duplicate, not a new warm-up. */
const WARM_COOLDOWN_MS = 30_000
const lastWarm = new Map<string, number>()

/**
 * Fire-and-forget pre-start of the DSH runtime for one workspace/model route.
 *
 * The runtime is otherwise started lazily by the first prompt, which puts the
 * child process boot (and DSH's bounded MCP startup wait) on the user's first
 * message. Warming it while the composer is open moves that work ahead of the
 * send. Failures are intentionally silent: the first prompt still starts the
 * runtime, so this is only an optimization.
 */
export function warmRuntime(
  baseUrl: string | undefined,
  target: RuntimeWarmTarget | undefined,
  options?: { force?: boolean },
) {
  if (!baseUrl || !URL.canParse(baseUrl)) return
  if (!target?.directory || !target.provider || !target.model) return
  const url = new URL("/experimental/runtime/warm", baseUrl)
  url.searchParams.set("directory", target.directory)
  const key = `${url.origin}\n${target.directory}\n${target.provider}\n${target.model}`
  const now = Date.now()
  if (!options?.force && now - (lastWarm.get(key) ?? 0) < WARM_COOLDOWN_MS) return
  lastWarm.set(key, now)
  void fetch(url, {
    method: "POST",
    headers: { ...serverAuthHeaders(url.toString()), "content-type": "application/json" },
    body: JSON.stringify({ provider: target.provider, model: target.model }),
  })
    .then((response) => {
      if (!response.ok) lastWarm.delete(key)
    })
    .catch(() => {
      lastWarm.delete(key)
    })
}
