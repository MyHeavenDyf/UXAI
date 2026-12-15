import type { Agent, Config, Project, Provider, ProviderListResponse } from "@opencode-ai/sdk/v2/client"
import { pathKey } from "@/utils/path-key"
export { pathKey as directoryKey, type PathKey as DirectoryKey } from "@/utils/path-key"

/**
 * Child-store keys that represent the same physical directory as an event.
 *
 * A workspace can be opened under two spellings: the raw SDK path the client
 * sends (`/var/...`) and the server-resolved real path (`/private/var/...`)
 * that events carry. Each spelling creates its own child store, so applying an
 * event only to the exact key leaves the store a page is reading empty and
 * streamed text never renders. Match the exact key plus any child whose loaded
 * `path.directory` resolves to the event directory.
 */
export function directoryTargets<T>(
  children: Record<string, T>,
  directory: string,
  resolved: (store: T) => string | undefined,
): string[] {
  const key = pathKey(directory)
  const targets = new Set<string>()
  if (children[key]) targets.add(key)
  for (const [childKey, store] of Object.entries(children)) {
    if (targets.has(childKey)) continue
    const path = resolved(store)
    if (path === directory || path === key) targets.add(childKey)
  }
  return [...targets]
}

export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const REMOVED_PROVIDER_IDS = new Set(["opencode", "bpit"])

export function replaceProviderConfig(current: Config | undefined, saved: Config, providerID: string): Config {
  const provider = saved.provider?.[providerID]
  if (!provider) throw new Error("Provider configuration missing from save response")
  return { ...current, provider: { ...current?.provider, [providerID]: provider } }
}

function isAgent(input: unknown): input is Agent {
  if (!input || typeof input !== "object") return false
  const item = input as { name?: unknown; mode?: unknown }
  if (typeof item.name !== "string") return false
  return item.mode === "subagent" || item.mode === "primary" || item.mode === "all"
}

export function normalizeAgentList(input: unknown): Agent[] {
  if (Array.isArray(input)) return input.filter(isAgent)
  if (isAgent(input)) return [input]
  if (!input || typeof input !== "object") return []
  return Object.values(input).filter(isAgent)
}

export function normalizeProviderList(input: ProviderListResponse): ProviderListResponse {
  const all = input.all.filter((provider) => !REMOVED_PROVIDER_IDS.has(provider.id))
  const ids = new Set(all.map((provider) => provider.id))
  return {
    ...input,
    all: all.map((provider) => ({
      ...provider,
      models: Object.fromEntries(Object.entries(provider.models).filter(([, info]) => info.status !== "deprecated")),
    })),
    connected: input.connected.filter((id) => ids.has(id)),
    default: Object.fromEntries(Object.entries(input.default).filter(([id]) => ids.has(id))),
  }
}

export function replaceProviderList(current: ProviderListResponse, incoming: Provider[]): ProviderListResponse {
  const remote = incoming
    .filter((provider) => !REMOVED_PROVIDER_IDS.has(provider.id))
    .map((provider) => {
      const existing = current.all.find((item) => item.id === provider.id)
      if (provider.options.requires_api_key !== true || existing?.options.api_key_configured !== true) return provider
      return { ...provider, options: { ...provider.options, api_key_configured: true } }
    })
  const remoteIDs = new Set(remote.map((provider) => provider.id))
  const custom = current.all.filter(
    (provider) => provider.source === "config" && !remoteIDs.has(provider.id) && !REMOVED_PROVIDER_IDS.has(provider.id),
  )
  const all = [...remote, ...custom]
  return {
    ...current,
    all,
    connected: [
      ...remote.map((provider) => provider.id),
      ...custom.filter((provider) => current.connected.includes(provider.id)).map((provider) => provider.id),
    ],
    default: Object.fromEntries(
      all.flatMap((provider) => {
        const existing = current.default[provider.id]
        const modelID = existing && provider.models[existing] ? existing : Object.keys(provider.models)[0]
        return modelID ? [[provider.id, modelID] as const] : []
      }),
    ),
  }
}

export function sanitizeProject(project: Project) {
  if (!project.icon?.url && !project.icon?.override) return project
  return {
    ...project,
    icon: {
      ...project.icon,
      url: undefined,
      override: undefined,
    },
  }
}
