/**
 * M10-C-1: the product entries of the four composition plugins the DeepSeek
 * Harness backend mounts (`session-stats`, `session-turn-outline`,
 * `session-log-export`, `workspace-changes`).
 *
 * The app cannot import the server module, so the payload shapes are mirrored
 * here and the pure helpers are asserted by the test next to this file. Every
 * value shown comes from DSH: an unknown or unmounted unit stays unknown and is
 * never rendered as a zero.
 */
import { useServer } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"
import { serverAuthHeaders } from "@/utils/headers"
import type { AgentTaskList, AgentTaskPlan } from "@/context/agent-task"
import { createSharedEventStream } from "@/utils/shared-event-stream"
import type { RuntimeCapabilitiesPayload } from "@/utils/runtime-capability-state"

const sessionEventStream = createSharedEventStream()

/** `sessionStats` projection unit (whole-log counts and wall times). */
export type SessionStats = {
  turns: number
  steps: number
  llmMs: number
  toolMs: number
  ttftMs: number
  ttftSteps: number
  decodeMs: number
  decodeTokens: number
}

/** DSH token-usage projection; reasoning/cost are not exposed by this projection. */
export type RuntimeTokenUsage = {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** One `/file/content` read; binary payloads carry base64 content. */
export type RuntimeFileContent = {
  type: "text" | "binary"
  content: string
  encoding?: "base64"
  mimeType?: string
}

export type RuntimeFileNode = {
  name: string
  path: string
  absolute: string
  type: "file" | "directory"
  ignored: boolean
}

/** One entry of the `turnOutline` projection unit. */
export type TurnOutlineEntry = {
  turn: number
  seq: number
  prompt: string
  response: string
}

/** One projection read of a session. */
export type RuntimeProjection = {
  /** False when the runtime holds no in-memory log for the session. */
  live: boolean
  units: string[]
  values: Record<string, unknown>
  asOfSeq: number
}

/** The session log export payload (`zip` carries base64 bytes). */
export type RuntimeLogExport = {
  format: string
  markdown?: string
  filename?: string
  bytes?: number
  base64?: string
}

/** One pending queue mutation the DSH queue dock can send. */
export type RuntimeQueueAction = {
  itemId: string
  action: "remove" | "steer" | "edit"
  text?: string
}

/** A model switch the runtime queued for a busy session's next turn (R-120). */
export type RuntimeQueuedRoute = {
  queued: { provider: string; model: string; reasoningEffort?: string } | null
}

/** One member of the DSH agent family, as the Agent Instance route reports it. */
export type RuntimeAgentInstance = {
  id: string
  productSessionID?: string
  parentInstanceID?: string
  parentDSHSessionID?: string
  preset?: string
  agent?: string
  title?: string
  status: string
  live?: boolean
  running?: boolean
  queued?: boolean
  provider?: string
  model?: string
  cwd?: string
  delegationDepth?: number
  startedAt?: number
  finishedAt?: number
  runtimeInstanceID?: string
  currentStep?: { turn: number; step: number }
  goal?: { objective?: string; phase?: string }
  currentTask?: { id: string; subject: string; status: string; revision?: number }
  teamFailure?: string
}

/** The family returned by `GET /experimental/runtime/session/:id/agent-instances`. */
export type RuntimeAgentInstances = {
  rootID?: string
  requestedID: string
  instances: RuntimeAgentInstance[]
}

export type RuntimePluginOperation =
  | "list-bundles"
  | "list-plugins"
  | "inspect"
  | "list-versions"
  | "install"
  | "cancel-install"
  | "wait-install"
  | "set-plugin-enabled"
  | "set-bundle-enabled"
  | "update"
  | "remove"
  | "market-list-indexes"
  | "market-set-indexes"
  | "market-search"
  | "market-detail"
  | "config-forms"
  | "config-form-update"
  | "config-raw"
  | "config-raw-update"
  | "registries"
  | "registries-probe"

export type RuntimeLocalizedText = string | Record<string, string>

export type RuntimePluginMeta = {
  title?: RuntimeLocalizedText
  description?: RuntimeLocalizedText
  [key: string]: unknown
}

export type RuntimePluginRow = {
  rowId: string
  moduleName: string
  meta?: RuntimePluginMeta
  entryId?: string
}

export type RuntimePluginBundle = {
  name: string
  official: boolean
  availability: "installation" | "profile" | "missing"
  installTarget?: { spec: string; version: string }
  version?: string
  meta?: RuntimePluginMeta
  description?: string
  enabled: boolean
  installed: boolean
  optional: boolean
  removable: boolean
  source?: string
  update?: "registry" | "git"
  readOnlyReason?: "management-required" | "unaddressable"
  error?: { code: string; diagnostic?: string }
  rows: RuntimePluginRow[]
  overrides: string[]
}

export type RuntimePluginInfo = {
  entryId: string
  moduleName: string
  meta?: RuntimePluginMeta
  enabled: boolean
  fiberPhase: "pending" | "loading" | "active" | "failed" | "unloading" | null
  diagnostic?: string
  patchId?: string
  readOnlyReason?: "management-required" | "unaddressable"
}

export type RuntimePluginChangeResult = {
  changed: boolean
  application: "applied" | "restart-required" | "overridden" | "failed" | "cancelled"
  restartReason?: string
  stage: "install" | "enable" | "remove"
  target: string
  enabled?: boolean
  error?: { code: string; diagnostic?: string }
  warnings?: string[]
  bundle?: string
  version?: string
  pendingBuilds?: string[]
  approvedBuilds?: string[]
  /** What the last failed run could not reach: the registry asked, or the host a git/tarball spec is fetched from. */
  failedAt?: "registry" | "spec-host"
  /** The registries the installation asked, in order. */
  registries?: Array<string | null>
  packageResult?: {
    exitCode: number
    output: string
    truncated: boolean
    logPath: string
    /** What kind of failure the run describes, as DSH read it; absent for a successful run. */
    kind?:
      | "pnpm-missing"
      | "timeout"
      | "not-found"
      | "no-matching-version"
      | "network"
      | "disk-full"
      | "permission"
      | "build-blocked"
      | "integrity"
      | "unknown"
    timedOut?: boolean
  }
}

export type RuntimePluginInstallLog = {
  requestId?: string
  jobId: string
  argv: string[]
  cwd: string
  stream: "stdout" | "stderr"
  text: string
  exitCode?: number | null
}

export type RuntimePluginInstallState = {
  requestId: string
  phase: "installing" | "cancelling" | "applying"
  attempt?: { registry: string | null; index: number; total: number }
}

export type RuntimePluginInspection =
  | {
      status: "accepted"
      kind: "registry" | "path" | "git" | "tarball"
      name?: string
      version?: string
      description?: string
      bundle: boolean | null
      registry: string | null
      host?: string
    }
  | {
      status: "refused"
      problem: string
      reason: string
      registries?: Array<{ registry: string | null; problem?: string; reason?: string }>
    }

export type RuntimePluginVersionList =
  | {
      status: "listed"
      installed: string
      registry: string | null
      attempts: Array<{ registry: string | null; problem?: string; reason?: string }>
      versions: Array<{
        version: string
        publishedAt?: string
        tags: string[]
        prerelease: boolean
        deprecated?: string
        bundle: boolean
        incompatible?: unknown
      }>
      omitted: number
    }
  | {
      status: "refused"
      problem: string
      reason: string
      attempts: Array<{ registry: string | null; problem?: string; reason?: string }>
    }

export type RuntimePluginUpdateResult = {
  from: string
  to: string
  step: "check" | "remove" | "install"
  result: RuntimePluginChangeResult
  restore?: RuntimePluginChangeResult
}

export type RuntimeMarketIndex = {
  url: string
  title?: RuntimeLocalizedText
  description?: RuntimeLocalizedText
  error?: string
}

export type RuntimeMarketVersion = {
  version: string
  publishTimestamp?: number
  install: { spec: string; registry?: string }
  compatibility:
    | { compatible: true }
    | { compatible: false; runtimeVersion: string; requirements: Record<string, string>; exempted: boolean }
  update: boolean
}

export type RuntimeMarketEntry = {
  name: string
  title?: RuntimeLocalizedText
  description?: RuntimeLocalizedText
  icon?: string
  author?: string
  homepage?: string
  repository?: { url: string; directory?: string }
  metadata?: { keywords?: string[]; labels?: string[]; category?: string }
  versions: RuntimeMarketVersion[]
  defaultVersion?: string
  installation: {
    status: "not-installed" | "installed" | "update-available" | "different-version" | "provided"
    installedVersion?: string
  }
}

/** A category, label or sort key an index declares, titled per locale. */
export type RuntimeMarketDeclaration = { title: RuntimeLocalizedText; order?: "asc" | "desc" }

export type RuntimeMarketSearchResult = {
  url: string
  title: RuntimeLocalizedText
  description?: RuntimeLocalizedText
  /** What the index declares for filtering and sorting; absent in older DSH. */
  metadata?: {
    categories: Record<string, RuntimeMarketDeclaration>
    labels: Record<string, RuntimeMarketDeclaration>
    sortKeys: Record<string, RuntimeMarketDeclaration>
  }
  entries: RuntimeMarketEntry[]
  total: number
  offset: number
  nextOffset: number | null
  fetchedAt: number
}

export type RuntimeMarketDetail =
  | { status: "found"; origin: "locale" | "readme" | "repository"; markdown: string; document?: string }
  | { status: "none" }

/** Pick a display string from DSH's string-or-locale-map metadata. */
export function localizedText(value: RuntimeLocalizedText | undefined, locale: string): string | undefined {
  if (typeof value === "string") return value
  if (value === undefined) return undefined
  const candidates = [locale, locale === "zht" ? "zh" : undefined, "zh", "en"]
  for (const candidate of candidates) {
    if (candidate !== undefined && typeof value[candidate] === "string") return value[candidate]
  }
  const first = Object.values(value).find((entry) => typeof entry === "string")
  return typeof first === "string" ? first : undefined
}

/** One durable goal returned by the global Goal overview read. */
export type RuntimeGoalEntry = {
  dshSessionID: string
  productSessionID?: string
  title?: string
  agent?: string
  goal: { objective?: string; phase?: string }
}

/** M13: the session's own DSH goal (`live: false` for a cold session). */
export type RuntimeGoal = {
  live: boolean
  goal?: {
    id: string
    revision: number
    objective: string
    phase: "active" | "paused" | "blocked" | "complete"
    maxGoalRounds?: number
    roundsStarted?: number
    activation?: "armed" | "disarmed"
    blockedReason?: { code: string; message: string }
  } | null
}

/** M13: one task of DSH's shared team board. */
export type RuntimeTeamTask = {
  id: string
  revision: number
  subject: string
  description: string
  status: "pending" | "in_progress" | "completed" | "deleted"
  blockedBy: string[]
  writeScopes: string[]
  ownerId?: string
  ownerName?: string
  ready: boolean
  writeScopeWarnings: string[]
}

export type RuntimeTeamTasks = {
  live: boolean
  source?: "projection" | "service"
  enabled?: boolean
  tasks?: RuntimeTeamTask[]
  failure?: string
}

/** M13: one process-local DSH background job. */
export type RuntimeJob = {
  id: string
  kind: string
  label: string
  owner?: string
  status: "running" | "stopping" | "completed" | "killed" | "failed"
  detail?: string
  exitCode?: number
  progress?: string
  startedAt: number
  finishedAt?: number
  output?: { total: number; earliest: number; spillPaths?: string[] }
}

export type RuntimeJobs = {
  live: boolean
  jobs?: RuntimeJob[]
}

export type RuntimeJobRead = {
  live: boolean
  read?: {
    text?: string
    from?: number
    next?: number
    total?: number
    truncated?: boolean
  }
}

export type RuntimeDeliverableShareReceipt = {
  live: boolean
  receiver: "simulated"
  count: number
  files: Array<{ sessionID: string; path: string }>
}

export type RuntimeSubagentTree = {
  live: boolean
  root?: string
  capacity?: { maxDepth?: number; maxConcurrent?: number; running?: number }
  children?: Array<{ id: string; name?: string; status?: string }>
}

/** One step of the backend-built Inspector trace. */
export type RuntimeTraceStep = {
  turn: number
  step: number
  startSeq?: number
  endSeq?: number
  assistantSeqs: number[]
  attempts: Array<{ seq: number; usage?: unknown }>
  toolCallIds: string[]
  usage?: unknown
}

/** One turn of the backend-built Inspector trace. */
export type RuntimeTraceTurn = {
  turn: number
  startSeq?: number
  endSeq?: number
  reason?: unknown
  steps: RuntimeTraceStep[]
}

/** One paired or orphan tool call of the backend-built Inspector trace. */
export type RuntimeTraceToolCall = {
  callId: string
  name: string
  arguments: string
  callSeq?: number
  resultSeq?: number
  output?: string
  isError?: boolean
  error?: unknown
  turn?: number
  step?: number
}

/** One backend-built conversation message in a trace page. */
export type RuntimeTraceMessage = {
  id: string
  role: "user" | "assistant" | "tool"
  seq: number
  time: number
  text: string
  tool?: { callId: string; name: string; arguments: string; output?: string; isError?: boolean }
}

/** One raw DSH event in a trace page. */
export type RuntimeTraceEvent = {
  type?: string
  seq?: number
  time?: number
  data?: unknown
  /** Set only when Timeline merges traces from several family agents. */
  agentID?: string
}

/** The Inspector trace page returned by the experimental runtime surface. */
export type RuntimeTrace = {
  sessionID: string
  dshSessionID: string
  fromSeq: number
  limit: number
  events: RuntimeTraceEvent[]
  eventState?: unknown
  messages: RuntimeTraceMessage[]
  trace: { turns: RuntimeTraceTurn[]; toolCalls: RuntimeTraceToolCall[] }
  nextFromSeq: number
  hasMore: boolean
}

/** Read one projection unit out of a snapshot; `undefined` when it is absent. */
export function projectionUnit<T>(snapshot: RuntimeProjection | undefined, unit: string): T | undefined {
  const value = snapshot?.values?.[unit]
  return value === undefined || value === null ? undefined : (value as T)
}

/** `1 234 ms` → `1.2 s`; an unknown duration stays unknown. */
export function formatDuration(ms: number | undefined) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "—"
  if (ms < 1_000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1_000)
  return `${minutes} min ${seconds} s`
}

/** Average first-token latency over the steps that recorded one. */
export function averageTtft(stats: SessionStats | undefined) {
  if (!stats || stats.ttftSteps <= 0) return undefined
  return stats.ttftMs / stats.ttftSteps
}

/** Sum provider-reported reasoning tokens from real per-assistant trace attempts. */
export function reasoningTokensFromTrace(trace: RuntimeTrace | undefined): number | undefined {
  const values = (trace?.trace.turns ?? [])
    .flatMap((turn) => turn.steps)
    .flatMap((step) => step.attempts)
    .flatMap((attempt) => {
      const usage = attempt.usage
      if (usage === null || typeof usage !== "object") return []
      const value = (usage as { reasoningTokens?: unknown }).reasoningTokens
      return typeof value === "number" && Number.isFinite(value) ? [value] : []
    })
  if (values.length === 0) return undefined
  return values.reduce((sum, value) => sum + value, 0)
}

/** Decode a base64 export payload into bytes. */
export function decodeBase64(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Download filename of one export, preferring the name the plugin chose. */
export function exportFilename(sessionID: string, payload: RuntimeLogExport) {
  if (payload.filename && payload.filename.length > 0) return payload.filename
  return payload.format === "zip" ? `session-${sessionID}.zip` : `session-${sessionID}.md`
}

/** The downloadable artifact of one export payload. */
export function exportArtifact(sessionID: string, payload: RuntimeLogExport) {
  const filename = exportFilename(sessionID, payload)
  if (payload.format === "zip") {
    return { filename, blob: new Blob([decodeBase64(payload.base64 ?? "")], { type: "application/zip" }), markdown: undefined }
  }
  const markdown = payload.markdown ?? ""
  return { filename, blob: new Blob([markdown], { type: "text/markdown" }), markdown }
}

/** Start a browser download for one artifact. */
export function downloadArtifact(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/**
 * Credentials for one raw runtime request.
 *
 * These requests read `server.current` at call time, while the SDK keeps the
 * connection it captured at startup (`context/global-sdk.tsx`). A current
 * connection that carries no password used to send the request anonymously:
 * the server answered 401 for the runtime surface while every SDK request kept
 * working, and nothing told the two apart. Fall back to the credentials the SDK
 * captured for the same origin, exactly like `runtime-warm.ts` does.
 */
export function runtimeAuthHeaders(url: string, http: { username?: string; password?: string }) {
  if (!http.password) return serverAuthHeaders(url)
  return { authorization: `Basic ${authTokenFromCredentials({ username: http.username, password: http.password })}` }
}

type WorkspaceChanges = {
  available: boolean
  live: boolean
  changes: Array<{
    seq: number
    turn: number
    messageID?: string
    summary: {
      turn: number
      cwd: string
      files: Array<{
        path: string
        display: string
        added: number
        deleted: number
        binary?: true
        oversized?: true
        present?: boolean
      }>
      total: number
      added: number
      deleted: number
    } | null
  }>
}

// Turns mounted together share a single scan. A later diff event must
// start a new request even if the initial scan has not returned yet.
const scans = new WeakMap<object, Map<string, Promise<WorkspaceChanges>>>()

/**
 * The runtime endpoints of the composition-gap capabilities.
 *
 * They are served by the experimental runtime surface, which the generated SDK
 * does not carry, so they are fetched directly with the server's own
 * credentials.
 */
export function useRuntimeComposition(sdk?: { readonly directory: string }) {
  const server = useServer()

  const request = async <T,>(
    path: string,
    init?: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number },
  ): Promise<T> => {
    const current = server.current
    if (!current) throw new Error("no server available")
    const headers: Record<string, string> = { ...runtimeAuthHeaders(current.http.url, current.http) }
    // Session endpoints check ownership against the routed workspace. Match
    // the SDK's encoded header, including on the very first Teams request.
    if (path.startsWith("/experimental/runtime/session/") && sdk?.directory)
      headers["x-opencode-directory"] = encodeURIComponent(sdk.directory)
    if (init?.body !== undefined) headers["content-type"] = "application/json"
    const timeoutMs = init?.timeoutMs
    const controller = timeoutMs === undefined ? undefined : new AbortController()
    const timeout = controller === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(new URL(path, current.http.url), {
        method: init?.method ?? "GET",
        headers,
        ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        ...(controller === undefined ? {} : { signal: controller.signal }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as
          | { error?: { message?: string; code?: string; name?: string } }
          | undefined
        // A 401 here means the request went out without credentials the server
        // accepts; say so instead of a bare status the caller cannot act on.
        const message =
          body?.error?.message ??
          (response.status === 401
            ? "request unauthorized (401): the active server connection carries no valid credentials"
            : `request failed (${response.status})`)
        // C10: a caller must be able to tell a stale-revision conflict (409)
        // from a plain failure, so the status and the server's code travel with
        // the error. The message stays exactly what it was.
        throw Object.assign(new Error(message), { status: response.status, code: body?.error?.code })
      }
      return (await response.json()) as T
    } catch (error) {
      if (controller?.signal.aborted === true) {
        throw new Error(`request timed out after ${timeoutMs}ms`)
      }
      throw error
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
    }
  }

  const taskAction = (planId: string, action: "pause" | "cancel", directory?: string) => {
    const query = new URLSearchParams()
    if (directory !== undefined && directory.length > 0) query.set("directory", directory)
    const suffix = query.toString().length > 0 ? `?${query.toString()}` : ""
    return request<{ ok: boolean; plan: unknown }>(
      `/agent-tasks/${encodeURIComponent(planId)}/${action}${suffix}`,
      { method: "POST" },
    )
  }

  const openSessionEvents = (
    sessionID: string,
    onEvent: (event?: string, data?: unknown) => void,
    signal?: AbortSignal,
  ) => {
    const current = server.current
    if (!current) return Promise.reject(new Error("no server available"))
    const headers: Record<string, string> = { ...runtimeAuthHeaders(current.http.url, current.http) }
    // Reconnect to the original session's directory after navigation.
    if (sdk?.directory) headers["x-opencode-directory"] = encodeURIComponent(sdk.directory)
    const aborted = () => signal?.aborted === true
    const retry = (failures: number) =>
      new Promise((resolve) => setTimeout(resolve, Math.min(1_000 * 2 ** Math.min(failures, 4), 15_000)))
    const connect = async () => {
      let lastEventId: string | undefined
      let failures = 0
      while (!aborted()) {
        let response: Response
        try {
          response = await fetch(
            new URL(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/events`, current.http.url),
            {
              headers: {
                ...headers,
                ...(lastEventId === undefined ? {} : { "last-event-id": lastEventId }),
              },
              ...(signal === undefined ? {} : { signal }),
            },
          )
        } catch {
          if (aborted()) return
          failures += 1
          await retry(failures)
          continue
        }
        if (!response.ok) {
          if (aborted()) return
          failures += 1
          await retry(failures)
          continue
        }
        failures = 0
        // A stream that breaks mid-read (dropped connection, server restart, a
        // runtime swapped for another one) rejects `read()`. It must reconnect
        // from `last-event-id` instead of ending this subscription: every panel
        // reading the stream would otherwise stop observing the session for
        // good, and a goal created afterwards would never reach the goal bar.
        try {
          const reader = response.body?.getReader()
          if (reader === undefined) throw new Error("the event stream carries no body")
          const decoder = new TextDecoder()
          let buffer = ""
          while (!aborted()) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let separator = buffer.indexOf("\n\n")
            while (separator >= 0) {
              const block = buffer.slice(0, separator)
              buffer = buffer.slice(separator + 2)
              const idLine = block.split("\n").find((line) => line.startsWith("id:"))
              if (idLine !== undefined) lastEventId = idLine.slice(3).trim()
              const eventLine = block.split("\n").find((line) => line.startsWith("event:"))
              const eventName = eventLine?.slice(6).trim()
              const dataLines = block.split("\n").filter((line) => line.startsWith("data:"))
              if (eventName !== "ping" && dataLines.length > 0) {
                let data: unknown
                try {
                  data = JSON.parse(dataLines.map((line) => line.slice(5).trim()).join("\n"))
                } catch {
                  data = undefined
                }
                onEvent(eventName, data)
              }
              separator = buffer.indexOf("\n\n")
            }
          }
        } catch {
          if (aborted()) return
          failures += 1
          await retry(failures)
          continue
        }
        if (aborted()) return
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
    return connect()
  }

  return {
    projection(sessionID: string, unit: string) {
      return request<RuntimeProjection>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/projection?unit=${encodeURIComponent(unit)}`,
      )
    },
    logExport(sessionID: string, format: "zip" | "markdown") {
      return request<RuntimeLogExport>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/log-export?format=${format}`,
      )
    },
    queuedRoute(sessionID: string) {
      return request<RuntimeQueuedRoute>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/queued-route`,
      )
    },
    queueAction(sessionID: string, input: RuntimeQueueAction) {
      return request<{ accepted: true }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/queue`,
        { method: "POST", body: input },
      )
    },
    agentInstances(sessionID: string) {
      return request<RuntimeAgentInstances>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/agent-instances`,
      )
    },
    workspaceChanges(sessionID: string) {
      const current = server.current
      if (!current) return Promise.reject<WorkspaceChanges>(new Error("no server available"))
      const key = JSON.stringify([sdk?.directory, sessionID])
      const changes = scans.get(current) ?? new Map<string, Promise<WorkspaceChanges>>()
      const pending = changes.get(key)
      if (pending) return pending
      const result = request<WorkspaceChanges>(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/workspace-changes`)
      changes.set(key, result)
      scans.set(current, changes)
      queueMicrotask(() => changes.delete(key))
      return result
    },
    messageTurns(sessionID: string) {
      return request<{ turns: Record<string, number> }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/message-turns`,
      )
    },
    sessionTools(sessionID: string) {
      return request<{
        live: boolean
        tools?: string[]
        sources?: Record<string, { kind: "mcp"; server: string } | { kind: "builtin" }>
      }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/tools`,
      )
    },
    sessionCommands(sessionID: string) {
      return request<{
        live: boolean
        mounted?: boolean
        commands?: Array<{
          name: string
          description: string
          input?: { hint?: string; attachments?: unknown }
          definitionId?: string
        }>
      }>(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/commands`)
    },
    /**
     * C22: host runtime status. `dshVersion` is the DSH version the last
     * started runtime launched; it is absent until a runtime has started.
     */
    runtimeStatus() {
      return request<{ enabled: boolean; started: boolean; dshVersion?: string }>("/experimental/runtime/status")
    },
    /**
     * C01: mounted services plus the product-open dimension. Availability is
     * `exposed` ∧ probe — see `runtime-capability-state.ts`.
     */
    capabilities() {
      return request<RuntimeCapabilitiesPayload>("/experimental/runtime/capabilities")
    },
    /**
     * C05: stop the session family, clear its queue and confirm the outcome.
     * Unlike `cancel`, this waits for the host's verdict, so the caller can
     * tell a finished stop from one that may still be running.
     */
    stop(sessionID: string) {
      return request<{ outcome: "stopped" | "unconfirmed" | "no-runtime" | "unavailable" }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/stop`,
        { method: "POST", timeoutMs: 20_000 },
      )
    },
    trace(sessionID: string, fromSeq = 0, limit = 500) {
      return request<RuntimeTrace>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/trace?fromSeq=${fromSeq}&limit=${limit}`,
      )
    },
    /** Bounded tail read of the durable workflow records; `beforeSeq` loads the next older page. */
    workflowTrace(sessionID: string, limit = 5_000, beforeSeq?: number) {
      const query = beforeSeq === undefined ? `limit=${limit}` : `limit=${limit}&beforeSeq=${beforeSeq}`
      return request<RuntimeTrace>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/workflow-trace?${query}`,
        { timeoutMs: 10_000 },
      )
    },
    events(
      sessionID: string,
      onEvent: (event?: string, data?: unknown) => void,
      signal?: AbortSignal,
    ) {
      const current = server.current
      if (!current) return Promise.reject(new Error("no server available"))
      sessionEventStream.subscribe({
        key: `session:${current.http.url}\u0000${sessionID}`,
        connect: (streamSignal, emit) => openSessionEvents(sessionID, emit, streamSignal),
        listener: onEvent,
        signal,
      })
      return Promise.resolve()
    },
    plugins(operation: RuntimePluginOperation, args: Record<string, unknown> = {}, directory?: string) {
      return request<unknown>("/experimental/runtime/plugins", {
        method: "POST",
        body: { operation, args, ...(directory === undefined ? {} : { directory }) },
      })
    },
    pluginEvents(
      onEvent: (event?: string, data?: unknown) => void,
      signal?: AbortSignal,
      directory?: string,
    ) {
      const current = server.current
      if (!current) return Promise.reject(new Error("no server available"))
      const headers: Record<string, string> = { ...runtimeAuthHeaders(current.http.url, current.http) }
      const aborted = () => signal?.aborted === true
      const query = directory === undefined ? "" : `?directory=${encodeURIComponent(directory)}`
      const connect = async () => {
        while (!aborted()) {
          let response: Response
          try {
            response = await fetch(new URL(`/experimental/runtime/plugins/events${query}`, current.http.url), {
              headers,
              ...(signal === undefined ? {} : { signal }),
            })
          } catch {
            if (aborted()) return
            await new Promise((resolve) => setTimeout(resolve, 1000))
            continue
          }
          if (!response.ok) {
            if (aborted()) return
            await new Promise((resolve) => setTimeout(resolve, 1000))
            continue
          }
          const reader = response.body?.getReader()
          if (reader === undefined) return
          const decoder = new TextDecoder()
          let buffer = ""
          while (!aborted()) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let separator = buffer.indexOf("\n\n")
            while (separator >= 0) {
              const block = buffer.slice(0, separator)
              buffer = buffer.slice(separator + 2)
              const eventLine = block.split("\n").find((line) => line.startsWith("event:"))
              const eventName = eventLine?.slice(6).trim()
              const dataLines = block.split("\n").filter((line) => line.startsWith("data:"))
              if (eventName !== "ping" && dataLines.length > 0) {
                let data: unknown
                try {
                  data = JSON.parse(dataLines.map((line) => line.slice(5).trim()).join("\n"))
                } catch {
                  data = undefined
                }
                onEvent(eventName, data)
              }
              separator = buffer.indexOf("\n\n")
            }
          }
          if (aborted()) return
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
      }
      return connect()
    },
    goals() {
      return request<{ items: RuntimeGoalEntry[] }>("/experimental/runtime/goals")
    },
    /** M13: the engine bound to this session. */
    engine(sessionID: string) {
      return request<{ engine: "native" | "legacy" }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/engine`,
      )
    },
    /** M13 native Goal surface. */
    goal(sessionID: string) {
      return request<RuntimeGoal>(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/goal`, {
        timeoutMs: 10_000,
      })
    },
    goalAction(
      sessionID: string,
      input: {
        action: "create" | "edit" | "pause" | "resume" | "complete" | "block" | "clear"
        ref?: { id: string; revision: number }
        objective?: string
        maxGoalRounds?: number
        reason?: { code: string; message: string }
      },
    ) {
      return request<{ live: boolean; goal?: RuntimeGoal["goal"]; ref?: { id: string; revision: number } }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/goal`,
        { method: "POST", body: input, timeoutMs: 15_000 },
      )
    },
    /** M13 native shared task board and Team mode. */
    teamTasks(sessionID: string) {
      return request<RuntimeTeamTasks>(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/team-tasks`)
    },
    teamTaskCreate(
      sessionID: string,
      input: { subject: string; description: string; blockedBy?: string[]; writeScopes?: string[] },
    ) {
      return request<{ live: boolean; task: RuntimeTeamTask }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/team-tasks`,
        { method: "POST", body: input },
      )
    },
    teamTaskUpdate(
      sessionID: string,
      input: {
        taskId: string
        expectedRevision: number
        action: "claim" | "release" | "edit" | "set_dependencies" | "complete" | "reopen" | "reassign" | "delete"
        subject?: string
        description?: string
        blockedBy?: string[]
        writeScopes?: string[]
        owner?: string
      },
    ) {
      return request<{ live: boolean; task: RuntimeTeamTask }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/team-tasks/update`,
        { method: "POST", body: input },
      )
    },
    teamTaskEnabled(sessionID: string, enabled: boolean) {
      return request<{ live: boolean; enabled: boolean; pending?: boolean }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/team-tasks/enabled`,
        { method: "POST", body: { enabled } },
      )
    },
    /** M13 background jobs: read on demand, stop one, release on panel close. */
    jobs(sessionID: string) {
      return request<RuntimeJobs>(`/experimental/runtime/session/${encodeURIComponent(sessionID)}/jobs`)
    },
    jobRead(sessionID: string, jobId: string, from = 0) {
      return request<RuntimeJobRead>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/jobs/read?jobId=${encodeURIComponent(jobId)}&from=${from}`,
      )
    },
    jobKill(sessionID: string, jobId: string) {
      return request<{ live: boolean; outcome: string }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/jobs/kill`,
        { method: "POST", body: { jobId } },
      )
    },
    /** M13 A30: explicit user-confirmed simulated sharing of selected files. */
    shareDeliverables(sessionID: string, files: Array<{ sessionID?: string; path: string }>) {
      return request<RuntimeDeliverableShareReceipt>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/deliverables/share`,
        { method: "POST", body: { files } },
      )
    },
    subagentTree(sessionID: string) {
      return request<RuntimeSubagentTree>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/subagent-tree`,
      )
    },
    interruptSubagent(sessionID: string, childSessionID: string) {
      return request<{ live: boolean; receipt?: unknown }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/subagent/interrupt`,
        { method: "POST", body: { childSessionID } },
      )
    },
    usage(sessionID: string) {
      return request<{ usage: RuntimeTokenUsage | null }>(
        `/experimental/runtime/session/${encodeURIComponent(sessionID)}/usage`,
      )
    },
    /** M12-0-1: fetch one plan by id so a named plan never falls back to another. */
    agentTask(planId: string, directory?: string) {
      const query = new URLSearchParams()
      if (directory !== undefined && directory.length > 0) query.set("directory", directory)
      const suffix = query.toString().length > 0 ? `?${query.toString()}` : ""
      return request<AgentTaskPlan>(`/agent-tasks/${encodeURIComponent(planId)}${suffix}`)
    },
    agentTasks(sessionIDs: readonly string[], limit = 200, directory?: string) {
      const query = new URLSearchParams({ sessionIDs: sessionIDs.join(","), limit: String(limit) })
      if (directory !== undefined && directory.length > 0) query.set("directory", directory)
      return request<AgentTaskList>(
        `/agent-tasks?${query.toString()}`,
      )
    },
    agentTaskList(limit = 200, directory?: string, acceptance?: string) {
      const query = new URLSearchParams({ limit: String(limit) })
      if (directory !== undefined && directory.length > 0) query.set("directory", directory)
      if (acceptance !== undefined && acceptance.length > 0 && acceptance !== "all") query.set("acceptance", acceptance)
      return request<AgentTaskList>(`/agent-tasks?${query.toString()}`)
    },
    approveTaskStep(
      planId: string,
      stepId: string,
      passed = true,
      detail?: string,
      files?: Record<string, string>,
      directory?: string,
      attempts?: number,
    ) {
      const query = new URLSearchParams()
      if (directory !== undefined && directory.length > 0) query.set("directory", directory)
      const suffix = query.toString().length > 0 ? `?${query.toString()}` : ""
      return request<{ ok: boolean; plan: unknown }>(
        `/agent-tasks/${encodeURIComponent(planId)}/steps/${encodeURIComponent(stepId)}/approve${suffix}`,
        {
          method: "POST",
          body: {
            passed,
            kind: "manual",
            detail: detail ?? (passed ? "Signed off in workbench" : "Rejected in workbench"),
            ...(files === undefined ? {} : { files }),
            ...(attempts === undefined ? {} : { attempts }),
            approver: "local",
          },
        },
      )
    },
    pauseTask(planId: string, directory?: string) {
      return taskAction(planId, "pause", directory)
    },
    cancelTask(planId: string, directory?: string) {
      return taskAction(planId, "cancel", directory)
    },
    disposeTaskStep(
      planId: string,
      stepId: string,
      input: { action: "completed" | "terminated" | "retry"; detail?: string },
      directory?: string,
    ) {
      const query = new URLSearchParams()
      if (directory !== undefined && directory.length > 0) query.set("directory", directory)
      const suffix = query.toString().length > 0 ? `?${query.toString()}` : ""
      return request<{ ok: boolean; plan: unknown }>(
        `/agent-tasks/${encodeURIComponent(planId)}/steps/${encodeURIComponent(stepId)}/dispose${suffix}`,
        { method: "POST", body: input },
      )
    },
    fileContent(path: string, directory?: string) {
      const normalized = path.replaceAll("\\", "/")
      const slash = normalized.lastIndexOf("/")
      const parent = slash === -1 ? "" : normalized.slice(0, slash)
      const name = normalized.slice(slash + 1)
      const directoryQuery = new URLSearchParams()
      if (directory !== undefined && directory.length > 0) directoryQuery.set("directory", directory)
      const suffix = directoryQuery.toString().length > 0 ? `&${directoryQuery.toString()}` : ""
      return request<RuntimeFileNode[]>(
        `/file?path=${encodeURIComponent(parent)}${suffix}`,
      ).then((nodes) => {
        if (!nodes.some((node) => node.name === name && node.type === "file")) {
          throw new Error(`file not found: ${path}`)
        }
        return request<RuntimeFileContent>(
          `/file/content?path=${encodeURIComponent(path)}${suffix}`,
        )
      })
    },
  }
}
