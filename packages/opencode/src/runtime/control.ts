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

/** A DSH queue mutation the product's queue dock can request (M13). */
export type RuntimeQueueAction =
  | { kind: "remove" }
  | { kind: "steer" }
  /** `content` carries the whole edited item when the caller kept its other blocks. */
  | { kind: "edit"; text: string; content?: unknown[] }

/** One file a `workspace/changes` summary lists (M10-C-1). */
export type WorkspaceChangedFile = {
  path: string
  display: string
  added: number
  deleted: number
  binary?: true
  oversized?: true
}

/** Files one top-level turn changed (M10-C-1). */
export type WorkspaceChangesSummary = {
  turn: number
  cwd: string
  files: WorkspaceChangedFile[]
  total: number
  added: number
  deleted: number
  snapshot?: { before: string; after: string }
}

/** One file's turn-start/turn-end comparison (M10-C-1). */
export type WorkspaceFileDiff =
  | {
      kind: "text"
      path: string
      display: string
      before: boolean
      after: boolean
      hunks: Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }>
      coarse: boolean
    }
  | { kind: "binary"; path: string; display: string }
  | { kind: "oversized"; path: string; display: string }

/**
 * One task of DSH's native task board (M10-C-4 S1).
 *
 * The shape is DSH's `TeamTaskView`; `revision` is the CAS authority every
 * mutation increments, so a consumer that later writes must compare it.
 */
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

/**
 * A CAS conflict on the native task board (M11-B-3, C-4 S2).
 *
 * The product never silently overwrites a task that moved underneath it. It
 * re-reads the authoritative board and hands the current task back with the
 * conflict so the caller can retry with the fresh revision or escalate to an
 * operator.
 */
export class RuntimeTeamTaskConflict extends ControlPlaneError {
  readonly taskId: string
  readonly expectedRevision: number
  readonly current: RuntimeTeamTask | undefined

  constructor(input: {
    message: string
    status: number
    taskId: string
    expectedRevision: number
    current?: RuntimeTeamTask
  }) {
    super(input.message, input.status, "TEAM_TASK_STALE_REVISION")
    this.name = "RuntimeTeamTaskConflict"
    this.taskId = input.taskId
    this.expectedRevision = input.expectedRevision
    this.current = input.current
  }
}

/**
 * The read-only bridge payloads of M10-C-4 S1.
 *
 * `live: false` means the child holds no Agent for the session, so nothing was
 * read: every other field is absent on purpose — an empty task list, a `null`
 * goal or a zero capacity must never be read as data. A live session always
 * carries its fields (a live board with no task is `tasks: []`).
 */
export type RuntimeTeamTasks = {
  live: boolean
  /** Which path answered: the root session's `agentTeam` projection, or the service. */
  source?: "projection" | "service"
  enabled?: boolean
  tasks?: RuntimeTeamTask[]
  /** The first rejected persisted Team record; the board then holds the last valid tasks. */
  failure?: string
}

export type RuntimeGoal = {
  live: boolean
  /** The session's own goal; `null` for a live session without one. */
  goal?: Record<string, unknown> | null
}

export type RuntimeJobs = {
  live: boolean
  jobs?: Array<Record<string, unknown>>
}

export type RuntimeJobRead = {
  live: boolean
  read?: Record<string, unknown>
}

export type RuntimeJobView = {
  live: boolean
  job?: Record<string, unknown>
}

export type RuntimeJobKill = {
  live: boolean
  outcome?: "requested" | "already-finished"
}

export type RuntimeJobStart = {
  live: true
  jobId: string
}

export type RuntimeJobComplete = {
  live: true
  jobId: string
  status: "completed" | "failed"
}

export type RuntimeSubagentTree = {
  live: boolean
  root?: { sessionId: string; isSelf: boolean } | null
  /** `null` when the runtime cannot report a capacity (DSH 0.2.2). */
  capacity?: { running: number; limit: number } | null
}

/**
 * `GET /capabilities` payload of the control-plane plugin (M10-C-6).
 *
 * The eight booleans are service probes and are unchanged; `exposed` and
 * `exposedDeclared` are appended. An un-upgraded plugin answers without the
 * two appended fields, so a consumer that must tolerate one has to treat
 * `exposed` as possibly absent at runtime even though a shipped pair always
 * carries it.
 */
export type RuntimeCapabilities = {
  subagents: boolean
  agentTeams: boolean
  jobs: boolean
  agentPresets: boolean
  mcpManager: boolean
  compaction: boolean
  toolResultPruner: boolean
  tokenMeter: boolean
  /** Product-open dimension, keyed like the probes above. */
  exposed: Record<string, boolean>
  /** False when the host declared no product-open capability at all. */
  exposedDeclared: boolean
}

/** Profile-scoped DSH plugin manager and plugin market operations. */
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
    return this.request<{ items: unknown[]; cursor?: string; nextCursor?: string }>(
      "GET",
      `/session/list${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    )
  }

  /**
   * Every session of the runtime, following the list cursor to its end
   * (M8 B-06). One page is not the whole list: a session that sits on a later
   * page must not look "not live" to a resume, to a receipt reconciliation or
   * to the product session list.
   */
  async listAllSessions(cursor?: string) {
    const items: unknown[] = []
    const seen = new Set<string>()
    let next = cursor
    for (;;) {
      const page = await this.listSessions(next)
      items.push(...(page.items ?? []))
      const following = page.cursor ?? page.nextCursor
      if (typeof following !== "string" || following.length === 0 || seen.has(following)) return items
      seen.add(following)
      next = following
    }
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

  /** One queued item of a session, as DSH reports it. */
  state(sessionId: string) {
    return this.request<{
      cursor: number
      active: boolean
      running: boolean
      queue: Array<{ id: string }> | null
      pendingInput: unknown[]
    }>("GET", `/session/state?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /**
   * Drop one still-pending queued item (M9-02).
   *
   * DSH's `session/cancel` keeps the inbox, so a prompt that was queued when the
   * operator stopped the session would still run. Removing the items is what
   * makes a confirmed stop mean "nothing of this session runs any more".
   */
  updateQueue(sessionId: string, itemId: string) {
    return this.request<{ accepted: true }>("POST", "/session/update-queue", {
      sessionId,
      itemId,
      action: { kind: "remove" },
    })
  }

  /**
   * DSH's queue dock actions. Edit carries plain replacement text; DSH turns
   * it into a text block, replacing the whole content. The app disables edit
   * for queue items with attachments so that native edit cannot drop them.
   */
  queueAction(sessionId: string, itemId: string, action: RuntimeQueueAction) {
    return this.request<{ accepted: true }>("POST", "/session/queue-action", {
      sessionId,
      itemId,
      action:
        action.kind === "edit"
          ? { kind: "edit", content: action.content ?? [{ type: "text", text: action.text }] }
          : { kind: action.kind },
    })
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

  /**
   * Whole current values of the session-projection units this composition
   * registered (M10-C-1). `live: false` means the session has no in-memory log
   * in the child, so nothing was folded — not that the units are empty.
   */
  projection(sessionId: string, unit?: string) {
    const query = unit === undefined ? "" : `&unit=${encodeURIComponent(unit)}`
    return this.request<{
      live: boolean
      units: string[]
      values: Record<string, unknown>
      asOfSeq: number
      meta?: Record<string, unknown>
    }>("GET", `/session/projection?sessionId=${encodeURIComponent(sessionId)}${query}`)
  }

  /** Per-turn workspace change summaries announced by `workspace/changes` events (M10-C-1). */
  workspaceChanges(sessionId: string) {
    return this.request<{
      available: boolean
      live: boolean
      changes: Array<{ seq: number; turn: number; messageID?: string; summary: WorkspaceChangesSummary | null }>
    }>("GET", `/session/workspace-changes?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /** One listed file's turn-start/turn-end comparison (M10-C-1). */
  workspaceDiff(sessionId: string, seq: number, index: number) {
    return this.request<{ diff: WorkspaceFileDiff | null }>(
      "GET",
      `/session/workspace-diff?sessionId=${encodeURIComponent(sessionId)}&seq=${seq}&index=${index}`,
    )
  }

  /** The session log export `dsh-session-log-export` serves (M10-C-1). */
  logExport(sessionId: string, format: "zip" | "markdown") {
    return this.request<{ format: string; markdown?: string; filename?: string; bytes?: number; base64?: string }>(
      "GET",
      `/session/log-export?sessionId=${encodeURIComponent(sessionId)}&format=${format}`,
    )
  }

  /** Which composition-gap plugins the child really activated (M10-C-1 probe). */
  composition() {
    return this.request<{
      sessionProjections: boolean
      workspaceChanges: boolean
      connection: boolean
      logExport: "mounted" | "not-mounted"
      settingsController: boolean
    }>("GET", "/session/composition")
  }

  /**
   * DSH's native task board for one session (M10-C-4 S1, read-only).
   *
   * The board lives in the Team Lead (root) session, so a child session's read
   * answers from its root. `live: false` means the child holds no Agent for the
   * session — nothing was read, and no empty board is fabricated.
   */
  teamTasks(sessionId: string) {
    return this.request<RuntimeTeamTasks>("GET", `/session/team-tasks?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /** Create one task on DSH's native task board (M11-B-3, C-4 S2). */
  createTeamTask(
    sessionId: string,
    input: { subject: string; description: string; blockedBy?: string[]; writeScopes?: string[] },
  ) {
    return this.request<{ live: true; task: RuntimeTeamTask }>("POST", "/session/team-tasks", {
      sessionId,
      ...input,
    })
  }

  /** CAS-mutate one task on DSH's native task board (M11-B-3, C-4 S2). */
  async updateTeamTask(
    sessionId: string,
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
    try {
      return await this.request<{ live: true; task: RuntimeTeamTask }>("POST", "/session/team-tasks/update", {
        sessionId,
        ...input,
      })
    } catch (error) {
      if (!(error instanceof ControlPlaneError) || error.code !== "TEAM_TASK_STALE_REVISION") throw error
      // Re-read the authoritative board: the caller gets the task that moved,
      // not the stale snapshot it tried to write.
      const board = await this.teamTasks(sessionId).catch(() => undefined)
      const current = board?.tasks?.find((task) => task.id === input.taskId)
      throw new RuntimeTeamTaskConflict({
        message: error.message,
        status: error.status,
        taskId: input.taskId,
        expectedRevision: input.expectedRevision,
        ...(current === undefined ? {} : { current }),
      })
    }
  }

  /** Enable/disable Agent Teams for a root session (M11-B-3, C-4 S2). */
  setTeamTasksEnabled(sessionId: string, enabled: boolean, firstTurn = false) {
    return this.request<{ live: boolean; enabled: boolean; pending?: boolean }>("POST", "/session/team-tasks/enabled", {
      ...(firstTurn && { firstTurn }),
      sessionId,
      enabled,
    })
  }

  /** Native goal mutation (M11-B-3, C-4 S2); the service owns the revision/phase. */
  goalAction(
    sessionId: string,
    input: {
      action: "create" | "edit" | "pause" | "resume" | "complete" | "block" | "clear"
      ref?: { id: string; revision: number }
      objective?: string
      maxGoalRounds?: number
      reason?: { code: string; message: string }
    },
  ) {
    return this.request<{ live: true; goal?: Record<string, unknown>; ref?: { id: string; revision: number } }>(
      "POST",
      "/session/goal",
      { sessionId, ...input },
    )
  }

  /** The session's own goal (M10-C-4 S1, read-only); `null` for a live session without one. */
  goal(sessionId: string) {
    return this.request<RuntimeGoal>("GET", `/session/goal?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /** The process-local background jobs of one session (M10-C-4 S1, read-only). */
  jobs(sessionId: string) {
    return this.request<RuntimeJobs>("GET", `/session/jobs?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /** Retained output of one background job (M11-B-3). */
  jobRead(sessionId: string, jobId: string, from = 0) {
    return this.request<RuntimeJobRead>(
      "GET",
      `/session/jobs/read?sessionId=${encodeURIComponent(sessionId)}&jobId=${encodeURIComponent(jobId)}&from=${from}`,
    )
  }

  /** One background job projection (M10-C-4 S1). */
  job(sessionId: string, jobId: string) {
    return this.request<RuntimeJobView>(
      "GET",
      `/session/jobs/get?sessionId=${encodeURIComponent(sessionId)}&jobId=${encodeURIComponent(jobId)}`,
    )
  }

  /** Wait for one background job to settle or time out (M11-B-3). */
  waitJob(sessionId: string, jobId: string, timeoutMs = 10_000) {
    return this.request<RuntimeJobView>(
      "GET",
      `/session/jobs/wait?sessionId=${encodeURIComponent(sessionId)}&jobId=${encodeURIComponent(jobId)}&timeoutMs=${timeoutMs}`,
    )
  }

  /** Stop one background job on a human's behalf (M11-B-3). */
  killJob(sessionId: string, jobId: string) {
    return this.request<RuntimeJobKill>("POST", "/session/jobs/kill", { sessionId, jobId })
  }

  /** Start the native job that represents a dispatch action (M11-B-3, C-4 S2). */
  startJob(
    sessionId: string,
    input: { kind?: string; label?: string; prompt?: string; requestId?: string } = {},
  ) {
    return this.request<RuntimeJobStart>("POST", "/session/jobs/start", { sessionId, ...input })
  }

  /** Settle a host-owned dispatch job (M11-B-3, C-4 S2). */
  completeJob(
    sessionId: string,
    jobId: string,
    input: { status?: "completed" | "failed"; detail?: string; result?: string } = {},
  ) {
    return this.request<RuntimeJobComplete>("POST", "/session/jobs/complete", { sessionId, jobId, ...input })
  }

  /** M13: stop one descendant's current turn (DSH interruptByUser). */
  subagentInterrupt(childSessionId: string) {
    return this.request<{ live: boolean; receipt?: unknown }>("POST", "/session/subagent/interrupt", {
      sessionId: childSessionId,
      childSessionId,
    })
  }

  /** M13: the tools one live Agent can see after its engine mask. */
  sessionTools(sessionId: string) {
    return this.request<{ live: boolean; tools?: string[] }>(
      "GET",
      `/session/tools?sessionId=${encodeURIComponent(sessionId)}`,
    )
  }

  /** M15 T2.2: the slash commands one live Agent can invoke. */
  sessionCommands(sessionId: string) {
    return this.request<{
      live: boolean
      mounted?: boolean
      commands?: Array<{
        name: string
        description: string
        input?: { hint?: string; attachments?: unknown }
        definitionId?: string
      }>
    }>("GET", `/session/commands?sessionId=${encodeURIComponent(sessionId)}`)
  }

  /** M13: execute one DSH slash command in the UI command plane. */
  command(sessionId: string, line: string) {
    return this.request<{ live: boolean; execution: unknown }>("POST", "/session/command", { sessionId, line })
  }

  /**
   * M14 T1: set the model-facing workspace context for one session. The DSH
   * plugin exposes it as a dynamic prompt context; it never becomes part of the
   * command text (`/goal` objectives, `/plan` messages, control commands).
   */
  setContext(sessionId: string, text: string) {
    return this.request<{ accepted: true }>("POST", "/session/context", { sessionId, text })
  }

  /** Per-request context for one slash command; clear it with an empty string. */
  setTurnContext(sessionId: string, text: string) {
    return this.request<{ accepted: true }>("POST", "/session/turn-context", { sessionId, text })
  }

  /** Flush a live session's log after a command the SDK ran outside this route. */
  flush(sessionId: string) {
    return this.request<{ live: boolean }>("POST", "/session/flush", { sessionId })
  }

  /** The root of the session's subagent tree and the tree's capacity (M10-C-4 S1, read-only). */
  subagentTree(sessionId: string) {
    return this.request<RuntimeSubagentTree>("GET", `/session/subagent-tree?sessionId=${encodeURIComponent(sessionId)}`)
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

  /**
   * Multi-agent surfaces mounted by the running composition (phase 7).
   *
   * M10-C-6: the eight boolean fields are **probes** — "the composition
   * mounted this service" — and keep that meaning for every existing consumer.
   * `exposed` is the appended product-open dimension: a surface is exposed
   * only when the host declared that the product opened it and the service is
   * mounted. `exposedDeclared` is false when the host declared nothing, so
   * "not opened" is distinguishable from "never declared". UI and ledgers
   * read `exposed`, never the probe.
   */
  capabilities() {
    return this.request<RuntimeCapabilities>("GET", "/capabilities")
  }

  /**
   * Call one of the profile-scoped plugin manager or market operations. The
   * control plane owns the DSH service and its native argument validation;
   * this method only maps the product operation to that same instance.
   */
  plugin(operation: RuntimePluginOperation, args: Record<string, unknown> = {}) {
    switch (operation) {
      case "list-bundles":
        return this.request("GET", "/plugins/bundles")
      case "list-plugins":
        return this.request("GET", "/plugins/plugins")
      case "inspect":
        return this.request("POST", "/plugins/inspect", { spec: args.spec, registry: args.registry })
      case "list-versions": {
        const query = new URLSearchParams({ name: String(args.name ?? "") })
        if (args.registry !== undefined) query.set("registry", String(args.registry))
        return this.request("GET", `/plugins/versions?${query.toString()}`)
      }
      case "install":
        return this.request("POST", "/plugins/install", args)
      case "cancel-install":
        return this.request("POST", "/plugins/cancel-install", { requestId: args.requestId })
      case "wait-install":
        return this.request(
          "GET",
          `/plugins/wait-install?requestId=${encodeURIComponent(String(args.requestId ?? ""))}`,
        )
      case "set-plugin-enabled":
        return this.request("POST", "/plugins/plugin-enabled", { id: args.id, enabled: args.enabled })
      case "set-bundle-enabled":
        return this.request("POST", "/plugins/bundle-enabled", { name: args.name, enabled: args.enabled })
      case "update":
        return this.request("POST", "/plugins/update", args)
      case "remove":
        return this.request("POST", "/plugins/remove", { name: args.name })
      case "market-list-indexes":
        return this.request("GET", "/plugins/market/indexes")
      case "market-set-indexes":
        return this.request("POST", "/plugins/market/indexes", { urls: args.urls })
      case "market-search":
        return this.request("POST", "/plugins/market/search", { url: args.url, query: args.query })
      case "market-detail":
        return this.request("POST", "/plugins/market/detail", args)
      case "config-forms":
        return this.request("GET", "/plugins/config/forms")
      case "config-form-update":
        return this.request("POST", "/plugins/config/form", {
          ns: args.ns,
          patch: args.patch,
          ...(args.revision === undefined ? {} : { revision: args.revision }),
        })
      case "config-raw": {
        const query = new URLSearchParams({ entryId: String(args.entryId ?? "") })
        return this.request("GET", `/plugins/config/raw?${query.toString()}`)
      }
      case "config-raw-update":
        return this.request("POST", "/plugins/config/raw", { entryId: args.entryId, config: args.config })
      case "registries":
        return this.request("GET", "/plugins/registries")
      case "registries-probe":
        return this.request("GET", "/plugins/registries/probe")
    }
  }

  // `GET /tasks/list` has had no control-plane route since D-114: the model side
  // holds no task-bridge credentials any more (the host drives plans through
  // `TaskPlan` / the product API and the model uses the hosted `octo_plan_*`
  // tools), so the plugin answers `404 unknown control-plane route` for it. The
  // `tasks()` client method could therefore only ever throw a `ControlPlaneError`
  // with status 404, and it had no caller at all — a method that can only fail
  // must not look like a product entry, so it is gone rather than deprecated.


  /**
   * Drift between the profile's delegation allowlist and the live OctoAgent
   * agent catalog (phase 7.14 / R-44): `missing` agents need a runtime restart.
   *
   * Read-only: it answers `null` when the presets plugin is not mounted. The
   * host exposes it at `GET /experimental/runtime/preset-drift` (M10-C-3 /
   * R-147), which only observes a live runtime and never starts one.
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
