import type { ControlPlaneHandshake } from "./process"

export class ControlPlaneError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = "ControlPlaneError"
    this.status = status
    this.code = code
  }
}

export type ControlFrame = { event: string; data: unknown }

/** Upper bound for one control-plane round trip. */
const CONTROL_REQUEST_TIMEOUT_MS = 30_000

/** Loopback HTTP client for the `@octo-agent-ai/dsh-runtime-plugin` control plane. */
export class ControlPlane {
  constructor(private readonly handshake: ControlPlaneHandshake) {}

  private headers(extra?: Record<string, string>) {
    return {
      authorization: `Bearer ${this.handshake.token}`,
      "content-type": "application/json",
      ...extra,
    }
  }

  async request<T = unknown>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
    // A hung control plane must not hang the caller forever (ninth review P1-05).
    const response = await fetch(this.handshake.url + route, {
      method,
      headers: this.headers(),
      signal: AbortSignal.timeout(CONTROL_REQUEST_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    const parsed = text.length > 0 ? (JSON.parse(text) as unknown) : null
    if (!response.ok) {
      const error = (parsed as { error?: { message?: string; code?: string } } | null)?.error
      throw new ControlPlaneError(error?.message ?? `control-plane ${method} ${route} failed`, response.status, error?.code)
    }
    return parsed as T
  }

  health() {
    return this.request<{ ok: boolean; pid: number; node: string; uptimeMs: number }>("GET", "/health")
  }

  listSessions(cursor?: string) {
    return this.request<{ items: unknown[] }>("GET", `/session/list${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)
  }

  cancel(sessionId: string) {
    return this.request<{ accepted: true }>("POST", "/session/cancel", { sessionId })
  }

  fork(sessionId: string, atSeq?: number) {
    return this.request<{ sessionId: string }>("POST", "/session/fork", { sessionId, ...(atSeq === undefined ? {} : { atSeq }) })
  }

  rename(sessionId: string, title: string) {
    return this.request("POST", "/session/rename", { sessionId, title })
  }

  selectModel(sessionId: string, provider: string, model: string, reasoningEffort?: string) {
    return this.request("POST", "/session/select-model", { sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
  }

  modelCatalog() {
    return this.request("GET", "/session/model-catalog")
  }

  state(sessionId: string) {
    return this.request<{ cursor: number; active: boolean; running: boolean; queue: unknown[]; pendingInput: unknown[] }>(
      "GET",
      `/session/state?sessionId=${encodeURIComponent(sessionId)}`,
    )
  }

  events(sessionId: string, fromSeq = 0, limit = 500) {
    return this.request<{ events: unknown[]; eventState: unknown }>(
      "GET",
      `/session/events?sessionId=${encodeURIComponent(sessionId)}&fromSeq=${fromSeq}&limit=${limit}`,
    )
  }

  persistence() {
    return this.request<{ sessions: unknown[] }>("GET", "/session/persistence")
  }

  /** OctoAgent agent catalog (delegation targets) exposed to the runtime. */
  agents() {
    return this.request<{ agents: Array<Record<string, unknown>> }>("GET", "/agents")
  }

  /** Tool names visible to the DSH model; with a preset, that preset's scope. */
  tools(agentPreset?: string) {
    return this.request<{ tools: Array<{ name: string }> }>(
      "GET",
      agentPreset === undefined ? "/tools" : `/tools?agentPreset=${encodeURIComponent(agentPreset)}`,
    )
  }

  /** Multi-agent surfaces mounted by the running composition (phase 7). */
  capabilities() {
    return this.request<Record<string, boolean>>("GET", "/capabilities")
  }

  /** Durable task registry and plan orchestrator (phase 7). */
  tasks(status?: string) {
    return this.request<{ tasks: unknown[] }>("GET", `/tasks/list${status ? `?status=${encodeURIComponent(status)}` : ""}`)
  }

  planCreate(input: { title: string; sessionID?: string; steps: unknown[] }) {
    return this.request<{ planId: string; acceptance: string }>("POST", "/tasks/plan/create", input)
  }

  planStatus(planId: string) {
    return this.request<{ planId: string; acceptance: string; steps: unknown[] }>(
      "GET",
      `/tasks/plan/status?planId=${encodeURIComponent(planId)}`,
    )
  }

  planClaim(planId: string, stepId: string, force = false) {
    return this.request<{ ok: boolean; reason?: string; fence?: number }>("POST", "/tasks/plan/claim", {
      planId,
      stepId,
      force,
    })
  }

  planComplete(
    planId: string,
    stepId: string,
    input: {
      result?: Record<string, unknown>
      verification?: { passed: boolean; detail?: string }
      /** Fence returned by `planClaim` (required once the step is claimed). */
      fence?: number
    },
  ) {
    return this.request("POST", "/tasks/plan/complete", { planId, stepId, ...input })
  }

  planFail(planId: string, stepId: string, error: string, fence?: number) {
    return this.request("POST", "/tasks/plan/fail", {
      planId,
      stepId,
      error,
      ...(fence === undefined ? {} : { fence }),
    })
  }

  planCheckpoint(planId: string, stepId: string, data: unknown) {
    return this.request("POST", "/tasks/plan/checkpoint", { planId, stepId, data })
  }

  planMilestone(planId: string, name: string, data?: Record<string, unknown>) {
    return this.request("POST", "/tasks/plan/milestone", { planId, name, ...(data ? { data } : {}) })
  }

  planResume(planId: string) {
    return this.request<{ requeued: string[]; blocked: string[] }>("POST", "/tasks/plan/resume", { planId })
  }

  planCancel(planId: string) {
    return this.request("POST", "/tasks/plan/cancel", { planId })
  }

  /**
   * Drift between the profile's delegation allowlist and the live OctoAgent
   * agent catalog (phase 7.14 / R-44): `missing` agents need a runtime restart.
   */
  agentPresetDrift() {
    return this.request<{ allowlist: string[]; catalog: string[]; missing: string[]; stale: string[] } | null>(
      "GET",
      "/agents/presets/drift",
    )
  }

  /** DSH agent presets registered from OctoAgent's agent catalog (phase 7). */
  agentPresets() {
    return this.request<{ presets: Array<{ id: string; broken?: string }> }>("GET", "/agents/presets")
  }

  /** Admit one base64 file into DSH's durable attachment store. */
  admitAttachment(input: { data: string; name?: string }) {
    return this.request<{ attachment: { attachmentId: string; name: string; bytes: number } }>(
      "POST",
      "/attachments/admit",
      input,
    )
  }

  /** Fork a DSH session at an optional sequence (P0-03). */
  sessionFork(input: { sessionId: string; atSeq?: number }) {
    return this.request<{ sessionId?: string } & Record<string, unknown>>("POST", "/session/fork", input)
  }

  /** Rename a DSH session (P0-03: the only natively supported update field). */
  sessionRename(sessionId: string, title: string) {
    return this.request("POST", "/session/rename", { sessionId, title })
  }

  /** Select the routed model for one DSH session (P0-04). */
  sessionSelectModel(input: { sessionId: string; provider: string; model: string; reasoningEffort?: string }) {
    return this.request("POST", "/session/select-model", input)
  }

  /** Durable attachments referenced by a DSH session's event log. */
  sessionAttachments(sessionID: string) {
    return this.request<{
      attachments: Array<{ kind: string; attachmentId: string; name?: string; mediaType?: string; bytes: number; hostPath: string }>
    }>("GET", `/session/attachments?sessionId=${encodeURIComponent(sessionID)}`)
  }

  /** DSH MCP manager view (configured + registered servers and their status). */
  mcpServers() {
    return this.request<{ servers: unknown[] }>("GET", "/mcp/servers")
  }

  mcpAuthState(name: string) {
    return this.request("GET", `/mcp/auth/state?name=${encodeURIComponent(name)}`)
  }

  mcpAuthStart(name: string) {
    return this.request<{ authorizationUrl: string; oauthState: string }>("POST", "/mcp/auth/start", { name })
  }

  mcpAuthFinish(name: string, code: string) {
    return this.request("POST", "/mcp/auth/finish", { name, code })
  }

  /** Import an exported OctoAgent session into the DSH event log (phase 4). */
  migrate(session: unknown, messages: unknown[]) {
    return this.request<{ sessionId: string; events: number; turns: number }>("POST", "/migrate/session", { session, messages })
  }

  /**
   * Subscribe to the live control-plane stream (`agent/assistant-stream` frames).
   * The SDK wire protocol carries committed events only, so live token deltas
   * come from here (risk R-42).
   */
  async *stream(signal?: AbortSignal, sessionId?: string): AsyncGenerator<ControlFrame> {
    const response = await fetch(
      this.handshake.url + "/stream" + (sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""),
      { headers: { authorization: `Bearer ${this.handshake.token}` }, signal },
    )
    if (!response.ok || !response.body) throw new ControlPlaneError(`control-plane stream failed`, response.status)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const release = () => {
      // Free the connection when the consumer stops early; a bare `return`
      // leaves the body locked until GC (ninth review P1-05).
      void reader.cancel().catch(() => {})
    }
    signal?.addEventListener("abort", release, { once: true })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf("\n\n")
        while (index >= 0) {
          const raw = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          index = buffer.indexOf("\n\n")
          if (raw.startsWith(":")) continue
          const eventLine = raw.split("\n").find((line) => line.startsWith("event: "))
          const dataLine = raw.split("\n").find((line) => line.startsWith("data: "))
          if (!eventLine || !dataLine) continue
          try {
            yield { event: eventLine.slice("event: ".length), data: JSON.parse(dataLine.slice("data: ".length)) }
          } catch {
            // One malformed frame must not tear down the live token stream.
            continue
          }
        }
      }
    } finally {
      signal?.removeEventListener("abort", release)
      release()
    }
  }
}
