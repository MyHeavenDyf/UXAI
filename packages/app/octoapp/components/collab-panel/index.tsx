import { Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { JSX } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import {
  downloadArtifact,
  reasoningTokensFromTrace,
  useRuntimeComposition,
  type RuntimeAgentInstance,
  type RuntimeAgentInstances,
  type RuntimeJob,
  type RuntimeTeamTask,
  type RuntimeTeamTasks,
  type RuntimeTokenUsage,
  type RuntimeTrace,
  type SessionStats,
} from "@/utils/runtime-composition"
import { diffs as normalizeDiffs } from "@/utils/diffs"
import { redactSensitive } from "../native-agent-text"
import { AgentInspector } from "../agent-task-center/agent-inspector"
import { AgentUsage } from "../agent-task-center/agent-usage"
import { DeliverableSection } from "./deliverable-section"
import { baseName, memberLabel, mergeOutputTail } from "./format"
import { JobSection } from "./job-section"
import { MemberSection } from "./member-section"
import { TaskSection, type TaskWriteAction } from "./task-section"
import { showOctoToast } from "@/pages/make/components/octo-toast"
import type { RuntimeCapabilitiesPayload } from "@/utils/runtime-capability-state"
import type {
  FileEntry,
  JobEntry,
  JobOutput,
  JobStopState,
  MemberReference,
  ReadFailures,
  SectionKey,
  Translate,
} from "./types"
import "./native-collab-panel.css"

const REFRESH_DEBOUNCE_MS = 300
/** Floor between two collapsed probes, so a busy turn does not probe on every structural event. */
const PROBE_MIN_INTERVAL_MS = 1_000
/** How long an armed stop button waits for its second click. */
const STOP_CONFIRM_MS = 4_000

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const settle = <T,>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (reason: unknown) => ({ ok: false as const, reason }),
  )

/** What one refresh pass re-reads. An absent session list means "every source". */
type RefreshScope = {
  team: boolean
  members: boolean
  jobs: boolean
  files: boolean
  jobSessions?: string[]
  fileSessions?: string[]
}

const FULL_SCOPE: RefreshScope = { team: true, members: true, jobs: true, files: true }

const mergeScopes = (left: RefreshScope, right: RefreshScope): RefreshScope => {
  const union = (a: string[] | undefined, b: string[] | undefined) =>
    a === undefined || b === undefined ? undefined : [...new Set([...a, ...b])]
  return {
    team: left.team || right.team,
    members: left.members || right.members,
    jobs: left.jobs || right.jobs,
    files: left.files || right.files,
    jobSessions: union(left.jobSessions, right.jobSessions),
    fileSessions: union(left.fileSessions, right.fileSessions),
  }
}

const rawEventType = (data: unknown) => {
  if (typeof data !== "object" || data === null || !("eventType" in data)) return undefined
  const value = (data as { eventType?: unknown }).eventType
  return typeof value === "string" ? value : undefined
}

/**
 * Map one session event to the reads it can actually change. Streaming frames
 * change nothing structural; a board write, a job transition or a file summary
 * only touches its own section, so a busy family stops re-reading every child's
 * jobs and diff on each event. An unrecognised event stays a full read.
 */
const scopeFor = (sessionID: string, event?: string, data?: unknown): RefreshScope | undefined => {
  if (event === "part.delta" || event === "attempt.start") return undefined
  if (event === "attempt.end")
    return { team: false, members: false, jobs: false, files: true, fileSessions: [sessionID] }
  if (event !== "raw") return FULL_SCOPE
  const eventType = rawEventType(data)
  if (eventType?.startsWith("team/")) return { team: true, members: false, jobs: false, files: false }
  if (eventType === "workspace/changes")
    return { team: false, members: false, jobs: false, files: true, fileSessions: [sessionID] }
  if (eventType === "job/registered" || eventType === "job/settled")
    return { team: false, members: false, jobs: true, files: false, jobSessions: [sessionID] }
  return FULL_SCOPE
}

/** The root session first, then every child that maps to a product session. */
const sourcesOf = (sessionID: string, family: RuntimeAgentInstances | undefined) => [
  ...new Set([
    sessionID,
    ...(family?.instances ?? []).map((item) => item.productSessionID).filter((id): id is string => Boolean(id)),
  ]),
]

/** Replace one session's entries, keeping the family's source order. */
const replaceSessionEntries = <T extends { sessionID: string }>(
  existing: T[],
  sessionID: string,
  next: T[],
  sources: string[],
) => {
  const bySession = new Map<string, T[]>()
  for (const entry of existing) {
    const list = bySession.get(entry.sessionID)
    if (list) list.push(entry)
    else bySession.set(entry.sessionID, [entry])
  }
  bySession.set(sessionID, next)
  return sources.flatMap((id) => bySession.get(id) ?? [])
}

const dedupeJobs = (entries: JobEntry[]) => {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    if (seen.has(entry.job.id)) return false
    seen.add(entry.job.id)
    return true
  })
}

const dedupeFiles = (entries: FileEntry[]) => {
  const byFile = new Map<string, FileEntry>()
  for (const entry of entries) if (!byFile.has(entry.file)) byFile.set(entry.file, entry)
  return [...byFile.values()]
}

/**
 * M13: the on-demand collaboration panel. It renders only when the session has
 * collaboration data (shared tasks, child members, background jobs or
 * deliverables). A collapsed panel probes once instead of keeping an event
 * subscription alive; expanding loads the full aggregate and subscribes to the
 * root + child sessions. The task board is read-only; the model owns all board
 * writes through DSH tools.
 */
export function NativeCollabPanel(props: {
  sessionID: string
  /** `child` opens a descendant; `parent` returns to the parent session. */
  onOpenSession?: (sessionID: string, kind: "child" | "parent") => void
  onOpenFile?: (file: string) => void
  /** Insert a stable member reference into the parent composer. */
  onReferenceMember?: (member: MemberReference) => void
  /** C11: insert a ready-made re-dispatch instruction for a failed member. */
  onRedeliverMember?: (member: MemberReference) => void
}): JSX.Element {
  const sdk = useSDK()
  const composition = useRuntimeComposition(sdk)
  const sync = useSync()
  const language = useLanguage()
  const t = language.t as Translate
  const runtime = createMemo(() => (sync.session.get(props.sessionID)?.slug ?? "").startsWith("dsh-"))
  const status = createMemo(() => sync.data.session_status[props.sessionID]?.type ?? "idle")
  const [state, setState] = createStore({
    expanded: false,
    hasData: false,
    team: undefined as RuntimeTeamTasks | undefined,
    agents: undefined as RuntimeAgentInstances | undefined,
    jobs: [] as JobEntry[],
    files: [] as FileEntry[],
    error: undefined as string | undefined,
    outputs: {} as Record<string, JobOutput>,
    stopping: undefined as string | undefined,
    stopResults: {} as Record<string, JobStopState>,
    confirmStop: undefined as string | undefined,
    readFailures: {} as ReadFailures,
    fileError: undefined as string | undefined,
    interrupting: undefined as string | undefined,
    confirmInterrupt: undefined as string | undefined,
    inspected: undefined as RuntimeAgentInstance | undefined,
    inspectedTrace: undefined as RuntimeTrace | undefined,
    inspectedUsage: undefined as { usage: RuntimeTokenUsage | null; stats?: SessionStats } | undefined,
    inspecting: false,
    inspectError: undefined as string | undefined,
    shareQueue: undefined as FileEntry[] | undefined,
    sharing: false,
    shareReceipt: undefined as { count: number; files: string[] } | undefined,
    /** The member whose overflow menu is open. */
    openMenu: undefined as string | undefined,
    showAll: {} as Partial<Record<SectionKey, boolean>>,
  })
  const subscribed = new Set<string>()
  let rootRef: HTMLDivElement | undefined
  let refreshing = false
  let queued: RefreshScope | undefined
  let refreshEpoch = 0
  let probeEpoch = 0
  let subscriptionController: AbortController | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let pendingScope: RefreshScope | undefined
  let lastProbeAt = 0
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let stopConfirmTimer: ReturnType<typeof setTimeout> | undefined
  let inspectEpoch = 0

  const scheduleRefresh = (sessionID: string, event?: string, data?: unknown) => {
    const scope = scopeFor(sessionID, event, data)
    if (scope === undefined) return
    pendingScope = pendingScope === undefined ? scope : mergeScopes(pendingScope, scope)
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      const next = pendingScope
      pendingScope = undefined
      if (next !== undefined) void refresh(next)
    }, REFRESH_DEBOUNCE_MS)
  }

  const listen = (sessionID: string) => {
    const controller = subscriptionController
    if (!controller || controller.signal.aborted || subscribed.has(sessionID)) return
    subscribed.add(sessionID)
    void composition
      .events(sessionID, (event, data) => scheduleRefresh(sessionID, event, data), controller.signal)
      .catch(() => {})
  }

  // A store merges an object onto an object instead of replacing it, so an
  // update that must drop a key (`loading`, a cleared failure) either replaces
  // the whole entry or goes through `reconcile`.
  const patchOutput = (jobId: string, patch: (current: JobOutput) => JobOutput) =>
    setState("outputs", (value) => {
      const current = value[jobId]
      if (current === undefined) return value
      return { ...value, [jobId]: patch(current) }
    })

  const setStopResult = (jobId: string, result: JobStopState) =>
    setState("stopResults", (value) => ({ ...value, [jobId]: result }))

  // A27: keep an already-open job output growing. DSH emits only job
  // registered/settled session events, so a read-once output would freeze;
  // resume from the returned offset while the output stays open.
  let refreshingOutputs = false
  const refreshOutputs = async () => {
    if (refreshingOutputs) return
    refreshingOutputs = true
    try {
      for (const [jobId, item] of Object.entries(state.outputs)) {
        if (item.loading || item.next === undefined) continue
        const entry = state.jobs.find((candidate) => candidate.job.id === jobId)
        if (entry === undefined) continue
        try {
          const result = await composition.jobRead(entry.sessionID, entry.job.id, item.next)
          if (result.live === false) {
            const reason = t("native.panel.waitingConnection")
            patchOutput(jobId, (current) => (current.error === reason ? current : { ...current, error: reason }))
            continue
          }
          const text = redactSensitive(result.read?.text ?? "")
          const next = result.read?.next
          patchOutput(jobId, (current) => {
            const merged = mergeOutputTail(current.text, current.omitted ?? 0, text)
            if (
              merged.text === current.text &&
              merged.omitted === (current.omitted ?? 0) &&
              next === current.next &&
              current.error === undefined
            ) {
              return current
            }
            return { ...current, ...merged, next, error: undefined }
          })
        } catch (cause) {
          const reason = message(cause)
          patchOutput(jobId, (current) => (current.error === reason ? current : { ...current, error: reason }))
        }
      }
    } finally {
      refreshingOutputs = false
    }
  }

  const updateVisibility = (failures: ReadFailures) => {
    const members = (state.agents?.instances ?? []).filter((item) => item.id !== state.agents?.rootID)
    setState(
      "hasData",
      (state.team?.tasks?.length ?? 0) > 0 ||
        members.length > 0 ||
        state.jobs.length > 0 ||
        state.files.length > 0 ||
        state.team?.failure !== undefined ||
        failures.team !== undefined ||
        failures.jobs !== undefined ||
        failures.files !== undefined,
    )
  }

  /**
   * A collapsed panel only needs to know whether it has anything to show.
   * This is a one-shot read, not an event subscription: the root's shared
   * tasks and child members are enough to decide in most cases; only when
   * those are empty do we read the root's jobs and changed files.
   */
  const probe = async () => {
    const requestedSession = props.sessionID
    if (!runtime() || !requestedSession || state.expanded) return
    lastProbeAt = Date.now()
    const ticket = ++probeEpoch
    const current = () => ticket === probeEpoch && props.sessionID === requestedSession && runtime()
    try {
      const [teamResult, agentResult] = await Promise.allSettled([
        composition.teamTasks(requestedSession),
        composition.agentInstances(requestedSession),
      ])
      if (!current()) return
      let failed = false
      if (teamResult.status === "fulfilled") setState("team", reconcile(teamResult.value))
      else failed = true
      const family = agentResult.status === "fulfilled" ? agentResult.value : undefined
      if (family) setState("agents", reconcile(family))
      else failed = true
      const tasks = teamResult.status === "fulfilled" ? teamResult.value.tasks ?? [] : []
      const members = (family?.instances ?? []).filter((item) => item.id !== family?.rootID)
      if (tasks.length > 0 || members.length > 0) {
        setState("hasData", true)
        return
      }
      const jobsResult = await composition.jobs(requestedSession).catch(() => {
        failed = true
        return undefined
      })
      if (!current()) return
      if (jobsResult?.live !== false) {
        const entries = (jobsResult?.jobs ?? []).map((job) => ({ job, sessionID: requestedSession }))
        setState("jobs", entries)
        if (entries.length > 0) {
          setState("hasData", true)
          return
        }
      }
      const diff = await sdk.client.session
        .diff({ sessionID: requestedSession, directory: sdk.directory })
        .catch(() => {
          failed = true
          return undefined
        })
      if (!current()) return
      const entries: FileEntry[] = normalizeDiffs(diff?.data).map((item) => ({
        file: item.file,
        source: requestedSession,
        sessionID: requestedSession,
        ...(item.status === undefined ? {} : { status: item.status }),
      }))
      setState("files", entries)
      if (entries.length > 0) {
        setState("hasData", true)
        return
      }
      if (!failed) setState("hasData", false)
    } catch {
      // A transient read failure keeps the last visibility decision. Expanding
      // the panel performs the full read and reports the failure there.
    }
  }

  const readJobs = async (sessionIDs: string[]) => {
    const results = await Promise.all(sessionIDs.map((id) => settle(composition.jobs(id))))
    const failure = results.find((result) => !result.ok)
    if (failure && !failure.ok) return { ok: false as const, reason: message(failure.reason) }
    const entries: JobEntry[] = []
    results.forEach((result, index) => {
      if (!result.ok || result.value.live === false) return
      const sessionID = sessionIDs[index]
      if (sessionID === undefined) return
      for (const job of result.value.jobs ?? []) entries.push({ job, sessionID })
    })
    return { ok: true as const, entries }
  }

  const readFiles = async (sessionIDs: string[], children: RuntimeAgentInstance[]) => {
    const results = await Promise.all(
      sessionIDs.map((id) => settle(sdk.client.session.diff({ sessionID: id, directory: sdk.directory }))),
    )
    const failure = results.find((result) => !result.ok)
    if (failure && !failure.ok) return { ok: false as const, reason: message(failure.reason) }
    const entries: FileEntry[] = []
    results.forEach((result, index) => {
      if (!result.ok) return
      const sourceSession = sessionIDs[index]
      if (sourceSession === undefined) return
      const owner = children.find((item) => item.productSessionID === sourceSession)
      const source = owner?.title ?? owner?.agent ?? owner?.preset ?? sourceSession
      for (const diff of normalizeDiffs(result.value.data)) {
        entries.push({
          file: diff.file,
          source,
          sessionID: sourceSession,
          ...(diff.status === undefined ? {} : { status: diff.status }),
        })
      }
    })
    return { ok: true as const, entries }
  }

  /**
   * Re-read the sections `scope` names. A partial scope keeps the other
   * sections' last aggregate and their last read failure, so a board write does
   * not silently drop a jobs failure the next full read would clear.
   */
  const refresh = async (scope: RefreshScope = FULL_SCOPE) => {
    const requestedSession = props.sessionID
    if (!runtime() || !state.expanded) return
    if (refreshing) {
      queued = queued === undefined ? scope : mergeScopes(queued, scope)
      return
    }
    const epoch = refreshEpoch
    const stale = () => epoch !== refreshEpoch || props.sessionID !== requestedSession
    refreshing = true
    try {
      const failures: ReadFailures = { ...state.readFailures }
      let family = state.agents
      if (scope.team) {
        const result = await settle(composition.teamTasks(requestedSession))
        if (stale()) return
        if (result.ok) {
          setState("team", reconcile(result.value))
          delete failures.team
        } else failures.team = message(result.reason)
      }
      let familyFailed = false
      if (scope.members) {
        const result = await settle(composition.agentInstances(requestedSession))
        if (stale()) return
        if (result.ok) {
          family = result.value
          setState("agents", reconcile(result.value))
        } else {
          // Without the family we cannot tell which child sessions should be
          // read. Keep the previous aggregate instead of presenting a root-only
          // list as if the children and their jobs had disappeared.
          familyFailed = true
          failures.jobs = message(result.reason)
          failures.files = message(result.reason)
        }
      }
      const children = family?.instances ?? []
      const sources = sourcesOf(requestedSession, family)
      if (scope.jobs && !familyFailed) {
        const partial = scope.jobSessions !== undefined
        const targets =
          scope.jobSessions === undefined ? sources : scope.jobSessions.filter((id) => sources.includes(id))
        if (targets.length > 0) {
          const result = await readJobs(targets)
          if (stale()) return
          if (!result.ok) failures.jobs = result.reason
          else {
            let merged = partial ? state.jobs : []
            for (const id of targets) {
              merged = replaceSessionEntries(
                merged,
                id,
                result.entries.filter((entry) => entry.sessionID === id),
                sources,
              )
            }
            setState("jobs", dedupeJobs(merged))
            delete failures.jobs
          }
        }
      }
      if (scope.files && !familyFailed) {
        const partial = scope.fileSessions !== undefined
        const targets =
          scope.fileSessions === undefined ? sources : scope.fileSessions.filter((id) => sources.includes(id))
        if (targets.length > 0) {
          const result = await readFiles(targets, children)
          if (stale()) return
          if (!result.ok) failures.files = result.reason
          else {
            let merged = partial ? state.files : []
            for (const id of targets) {
              merged = replaceSessionEntries(
                merged,
                id,
                result.entries.filter((entry) => entry.sessionID === id),
                sources,
              )
            }
            setState("files", dedupeFiles(merged))
            delete failures.files
          }
        }
      }
      // New team members can appear after the panel opened; subscribe to
      // them so their later events keep this aggregate current.
      if (scope.members && !familyFailed) {
        for (const item of children) {
          if (item.productSessionID) listen(item.productSessionID)
        }
      }
      void refreshOutputs()
      setState("readFailures", { team: failures.team, jobs: failures.jobs, files: failures.files })
      setState("error", failures.team ?? failures.jobs ?? failures.files)
      updateVisibility(failures)
    } catch (cause) {
      if (props.sessionID === requestedSession) {
        setState("readFailures", { team: message(cause), jobs: undefined, files: undefined })
        setState("error", message(cause))
        setState("hasData", true)
      }
    } finally {
      refreshing = false
      // A session switch or effect rerun during an in-flight refresh leaves
      // the new generation with no data unless the stale pass hands off once.
      const switched = props.sessionID !== requestedSession || epoch !== refreshEpoch
      const next = switched ? undefined : queued
      queued = undefined
      if (switched) void refresh()
      else if (next !== undefined) void refresh(next)
    }
  }

  const clearTimers = () => {
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
    }
    pendingScope = undefined
    if (probeTimer !== undefined) {
      clearTimeout(probeTimer)
      probeTimer = undefined
    }
    if (stopConfirmTimer !== undefined) {
      clearTimeout(stopConfirmTimer)
      stopConfirmTimer = undefined
    }
  }

  // A session switch resets the aggregate and the visibility decision. While
  // collapsed the panel only probes for data; expanding loads the full
  // aggregate and keeps a subscription alive until collapse or switch.
  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([id, onRuntime]) => {
        refreshEpoch += 1
        probeEpoch += 1
        queued = undefined
        subscriptionController?.abort()
        subscriptionController = undefined
        subscribed.clear()
        clearTimers()
        setState({
          team: undefined,
          agents: undefined,
          jobs: [],
          files: [],
          outputs: {},
          fileError: undefined,
          error: undefined,
          stopping: undefined,
          stopResults: {},
          confirmStop: undefined,
          readFailures: {},
          interrupting: undefined,
          confirmInterrupt: undefined,
          shareQueue: undefined,
          sharing: false,
          shareReceipt: undefined,
          openMenu: undefined,
          showAll: {},
          inspected: undefined,
          inspectedTrace: undefined,
          inspectedUsage: undefined,
          inspecting: false,
          inspectError: undefined,
          hasData: false,
        })
        if (!id || !onRuntime || state.expanded) return
        void probe()
      },
    ),
  )

  createEffect(
    on(
      () => [props.sessionID, state.expanded, runtime()] as const,
      ([id, open, onRuntime]) => {
        refreshEpoch += 1
        queued = undefined
        subscriptionController?.abort()
        subscriptionController = undefined
        subscribed.clear()
        if (!id || !open || !onRuntime) return
        subscriptionController = new AbortController()
        listen(id)
        void refresh()
        onCleanup(() => {
          refreshEpoch += 1
          subscriptionController?.abort()
          subscriptionController = undefined
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
          pendingScope = undefined
        })
      },
    ),
  )

  // A status change is the cheap cue that a turn may have created tasks,
  // members, jobs or files. While a turn is running it can also create them
  // without changing status, so keep one root-session structural listener
  // while collapsed and busy. It only probes structure (never diffs or logs),
  // and is aborted as soon as the panel expands or the turn ends.
  createEffect(
    on(
      () => status(),
      () => {
        if (!props.sessionID || !runtime() || state.expanded) return
        void probe()
      },
      { defer: true },
    ),
  )

  let collapsedController: AbortController | undefined
  createEffect(
    on(
      () => [props.sessionID, state.expanded, runtime(), status()] as const,
      ([id, open, onRuntime, sessionStatus]) => {
        collapsedController?.abort()
        collapsedController = undefined
        if (probeTimer !== undefined) {
          clearTimeout(probeTimer)
          probeTimer = undefined
        }
        if (!id || open || !onRuntime || sessionStatus !== "busy") return
        const controller = new AbortController()
        collapsedController = controller
        const scheduleProbe = (event?: string) => {
          if (event === "part.delta" || event === "attempt.start" || event === "attempt.end") return
          if (probeTimer !== undefined) return
          // A trailing probe keeps a member created right after the last one
          // discoverable; the floor only spaces probes apart.
          const wait = Math.max(0, PROBE_MIN_INTERVAL_MS - (Date.now() - lastProbeAt))
          probeTimer = setTimeout(() => {
            probeTimer = undefined
            void probe()
          }, wait)
        }
        void composition.events(id, scheduleProbe, controller.signal).catch(() => {})
        onCleanup(() => {
          controller.abort()
          if (collapsedController === controller) collapsedController = undefined
          if (probeTimer !== undefined) {
            clearTimeout(probeTimer)
            probeTimer = undefined
          }
        })
      },
    ),
  )

  // An open overflow menu closes on an outside press or Escape.
  createEffect(() => {
    if (state.openMenu === undefined) return
    const close = (event: Event) => {
      const target = event.target
      if (target instanceof Node && rootRef?.contains(target)) return
      setState("openMenu", undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setState("openMenu", undefined)
    }
    document.addEventListener("pointerdown", close)
    document.addEventListener("keydown", escape)
    onCleanup(() => {
      document.removeEventListener("pointerdown", close)
      document.removeEventListener("keydown", escape)
    })
  })

  const outputPolling = createMemo(() => {
    if (!state.expanded) return false
    const open = Object.keys(state.outputs)
    if (open.length === 0) return false
    const byID = new Map(state.jobs.map((entry) => [entry.job.id, entry]))
    return open.some((id) => {
      const item = state.outputs[id]
      const entry = byID.get(id)
      if (item === undefined || entry === undefined) return false
      // A settled job is read once by refresh(); polling must stop instead of
      // re-reading the same final offset forever.
      return entry.job.status === "running" || entry.job.status === "stopping"
    })
  })
  createEffect(() => {
    if (!outputPolling()) return
    const timer = setInterval(() => void refreshOutputs(), 1000)
    onCleanup(() => clearInterval(timer))
  })

  const childMembers = createMemo(() =>
    (state.agents?.instances ?? []).filter((item) => item.id !== state.agents?.rootID),
  )
  const sessionTitle = (instance: RuntimeAgentInstance) =>
    instance.productSessionID ? sync.session.get(instance.productSessionID)?.title : undefined
  const titleOf = (instance: RuntimeAgentInstance) => memberLabel(instance, sessionTitle(instance))
  const memberPath = (instance: RuntimeAgentInstance) => {
    const family = state.agents?.instances ?? []
    const parts: string[] = []
    const seen = new Set<string>()
    let current: RuntimeAgentInstance | undefined = instance
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      parts.unshift(titleOf(current))
      const parent: string | undefined = current.parentDSHSessionID
      current = parent ? family.find((item) => item.id === `dsh:${parent}`) : undefined
    }
    return parts.join("/")
  }
  const running = createMemo(() => childMembers().filter((item) => item.running === true).length)

  // C10: board writes. Every mutation carries the revision the row was read
  // at; a stale revision is answered with a conflict and a re-read, never with
  // an overwrite. A failed write keeps the row the user was looking at.
  const [busyTaskId, setBusyTaskId] = createSignal<string | undefined>()
  const [creatingTask, setCreatingTask] = createSignal(false)
  const boardWritable = createMemo(
    () => runtime() && state.team?.live === true && state.team?.enabled !== false && props.sessionID !== undefined,
  )
  const staleConflict = (error: unknown) =>
    (error as { status?: number; code?: string } | undefined)?.status === 409 ||
    (error as { code?: string } | undefined)?.code === "team-task/stale-revision"

  const writeTask = async (
    task: RuntimeTeamTask,
    input: {
      action: TaskWriteAction | "edit" | "set_dependencies" | "reassign"
      subject?: string
      description?: string
      blockedBy?: string[]
      owner?: string
    },
  ) => {
    const sessionID = props.sessionID
    if (!sessionID || busyTaskId() !== undefined) return
    setBusyTaskId(task.id)
    try {
      await composition.teamTaskUpdate(sessionID, { taskId: task.id, expectedRevision: task.revision, ...input })
      await refresh({ team: true, members: true, jobs: false, files: false })
    } catch (error) {
      if (staleConflict(error)) {
        showOctoToast({ title: t("native.team.conflict"), description: t("native.team.conflictHint"), variant: "warn" })
        await refresh({ team: true, members: true, jobs: false, files: false })
      } else {
        showOctoToast({ title: t("native.team.writeFailed"), description: message(error), variant: "error" })
      }
    } finally {
      setBusyTaskId(undefined)
    }
  }

  const mutateTask = (task: RuntimeTeamTask, action: TaskWriteAction) => void writeTask(task, { action })

  const createTask = async (input: { subject: string; description: string }) => {
    const sessionID = props.sessionID
    if (!sessionID || creatingTask()) return
    setCreatingTask(true)
    try {
      await composition.teamTaskCreate(sessionID, input)
      await refresh({ team: true, members: false, jobs: false, files: false })
    } catch (error) {
      showOctoToast({ title: t("native.team.writeFailed"), description: message(error), variant: "error" })
    } finally {
      setCreatingTask(false)
    }
  }

  // C01: a section is hidden only on positive evidence that the product does
  // not open the capability. A pending, failed or unknown read keeps today's
  // behaviour — a transient failure must never hide a working surface, and an
  // un-upgraded host that declares nothing is not evidence either.
  const [capabilities, setCapabilities] = createSignal<RuntimeCapabilitiesPayload>()
  let capabilityEpoch = 0
  createEffect(() => {
    const sessionID = props.sessionID
    if (typeof composition.capabilities !== "function") return
    const epoch = ++capabilityEpoch
    void composition
      .capabilities()
      .then((payload) => {
        if (epoch === capabilityEpoch && sessionID === props.sessionID) setCapabilities(payload)
      })
      .catch(() => {})
  })
  const provenNotOpen = (key: "agentTeams" | "jobs") => {
    const payload = capabilities()
    if (!payload || payload.exposedDeclared !== true) return false
    return payload.exposed?.[key] !== true
  }

  const tasks = createMemo(() => state.team?.tasks ?? [])
  const taskCount = createMemo(() => tasks().length)
  const jobCount = createMemo(() => state.jobs.length)
  const currentInstance = createMemo(() =>
    (state.agents?.instances ?? []).find((item) => item.id === state.agents?.requestedID),
  )
  const parentSession = createMemo(() => {
    const parent = currentInstance()?.parentDSHSessionID
    if (!parent) return undefined
    return (state.agents?.instances ?? []).find((item) => item.id === `dsh:${parent}`)?.productSessionID
  })
  const unfinishedTasks = createMemo(
    () => tasks().filter((task) => task.status === "pending" || task.status === "in_progress").length,
  )
  const toggleSection = (key: SectionKey) => setState("showAll", key, (value) => value !== true)

  const toggleOutput = async (entry: JobEntry) => {
    const current = state.outputs[entry.job.id]
    if (current && !current.loading) {
      const { [entry.job.id]: _closed, ...rest } = state.outputs
      setState("outputs", reconcile(rest))
      return
    }
    setState("outputs", entry.job.id, { text: "", loading: true })
    try {
      const result = await composition.jobRead(entry.sessionID, entry.job.id, 0)
      if (result.live === false) throw new Error(t("native.panel.waitingConnection"))
      const merged = mergeOutputTail("", 0, redactSensitive(result.read?.text ?? ""))
      patchOutput(entry.job.id, () => ({ ...merged, next: result.read?.next }))
    } catch (cause) {
      patchOutput(entry.job.id, () => ({ text: "", error: message(cause) }))
    }
  }

  type JobWait =
    | { kind: "finished"; job: RuntimeJob }
    | { kind: "timeout" }
    | { kind: "read-failed"; reason: string }
    | { kind: "unknown"; reason: string }

  const waitForJob = async (entry: JobEntry): Promise<JobWait> => {
    for (let attempt = 0; attempt < 12; attempt++) {
      let result
      try {
        result = await composition.jobs(entry.sessionID)
      } catch (cause) {
        return { kind: "read-failed", reason: message(cause) }
      }
      if (result.live === false) {
        return { kind: "unknown", reason: t("native.panel.waitingConnection") }
      }
      const job = result.jobs?.find((item) => item.id === entry.job.id)
      if (!job) return { kind: "unknown", reason: t("native.jobs.none") }
      if (job.status === "completed" || job.status === "failed" || job.status === "killed") {
        return { kind: "finished", job }
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return { kind: "timeout" }
  }

  const stopText = (result: JobStopState) => {
    if (result.status === "requested") return t("native.jobs.stopRequested")
    if (result.status === "confirmed") return t("native.jobs.stopConfirmed")
    if (result.status === "natural") return t("native.jobs.stopNatural")
    if (result.status === "error") {
      return t("native.jobs.stopError", { reason: result.reason ?? "" })
    }
    return t("native.jobs.stopUnknown")
  }

  const outputText = (jobId: string) => {
    const item = state.outputs[jobId]
    if (item === undefined) return ""
    if (item.loading) return t("native.panel.waitingConnection")
    if (item.error !== undefined) return item.error
    const prefix =
      item.omitted === undefined
        ? ""
        : `${t("native.jobs.outputOmitted", { count: item.omitted })}\n`
    return prefix + item.text
  }

  const stopJob = async (entry: JobEntry) => {
    setState("stopping", entry.job.id)
    setState("error", undefined)
    setStopResult(entry.job.id, { status: "requested" })
    try {
      const outcome = await composition.jobKill(entry.sessionID, entry.job.id)
      if (outcome.outcome === "already-finished") {
        setStopResult(entry.job.id, { status: "natural" })
      } else if (outcome.outcome === "requested") {
        const wait = await waitForJob(entry)
        if (wait.kind === "finished") {
          setStopResult(entry.job.id, { status: wait.job.status === "killed" ? "confirmed" : "natural" })
        } else if (wait.kind === "timeout") {
          setStopResult(entry.job.id, { status: "unknown" })
        } else if (wait.kind === "read-failed") {
          setStopResult(entry.job.id, { status: "error", reason: wait.reason })
        } else {
          setStopResult(entry.job.id, { status: "unknown" })
        }
      } else {
        setStopResult(entry.job.id, {
          status: "error",
          reason: `unexpected job stop outcome: ${outcome.outcome}`,
        })
      }
      await refresh()
    } catch (cause) {
      setStopResult(entry.job.id, { status: "error", reason: message(cause) })
      setState("error", message(cause))
    } finally {
      setState("stopping", undefined)
    }
  }

  /** Stopping a job is destructive: the first click arms the button, the second one stops. */
  const requestStop = (entry: JobEntry) => {
    if (state.stopping !== undefined) return
    if (state.confirmStop !== entry.job.id) {
      setState("confirmStop", entry.job.id)
      if (stopConfirmTimer !== undefined) clearTimeout(stopConfirmTimer)
      stopConfirmTimer = setTimeout(() => {
        stopConfirmTimer = undefined
        setState("confirmStop", undefined)
      }, STOP_CONFIRM_MS)
      return
    }
    if (stopConfirmTimer !== undefined) {
      clearTimeout(stopConfirmTimer)
      stopConfirmTimer = undefined
    }
    setState("confirmStop", undefined)
    void stopJob(entry)
  }

  const checkFile = async (file: string) => {
    const result = await sdk.client.file.read({ path: file, directory: sdk.directory })
    if (!result.data) throw new Error("empty file")
    return result.data
  }

  const previewFile = async (file: string) => {
    setState("fileError", undefined)
    try {
      await checkFile(file)
      props.onOpenFile?.(file)
    } catch {
      setState("fileError", t("native.deliverables.missing"))
    }
  }

  const exportFile = async (file: string) => {
    setState("fileError", undefined)
    try {
      const data = await checkFile(file)
      const name = baseName(file)
      if (data.type === "binary") {
        const binary = atob(data.content)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        downloadArtifact(name, new Blob([bytes]))
        return
      }
      downloadArtifact(name, new Blob([data.content], { type: "text/plain;charset=utf-8" }))
    } catch {
      setState("fileError", t("native.deliverables.missing"))
    }
  }

  const openShare = (entry: FileEntry) => {
    setState("fileError", undefined)
    setState("shareReceipt", undefined)
    setState("shareQueue", [entry])
  }

  const cancelShare = () => {
    if (state.sharing) return
    setState("fileError", undefined)
    setState("shareQueue", undefined)
  }

  const confirmShare = async () => {
    const selected = state.shareQueue
    if (selected === undefined || selected.length === 0 || state.sharing) return
    setState("sharing", true)
    setState("fileError", undefined)
    try {
      // Re-check access at confirmation time, not only when the list was
      // rendered. A missing or removed deliverable sends nothing.
      for (const entry of selected) {
        const current = state.files.find((file) => file.file === entry.file && file.sessionID === entry.sessionID)
        if (current === undefined) throw new Error(t("native.deliverables.missing"))
        await checkFile(current.file)
      }
      const receipt = await composition.shareDeliverables(
        props.sessionID,
        selected.map((entry) => ({ sessionID: entry.sessionID, path: entry.file })),
      )
      setState("shareReceipt", { count: receipt.count, files: receipt.files.map((file) => file.path) })
      setState("shareQueue", undefined)
    } catch (cause) {
      setState("fileError", message(cause))
    } finally {
      setState("sharing", false)
    }
  }

  const interrupt = async (instance: RuntimeAgentInstance) => {
    const target = instance.productSessionID ?? instance.id
    setState("interrupting", instance.id)
    setState("error", undefined)
    try {
      await composition.interruptSubagent(props.sessionID, target)
      await refresh()
    } catch (cause) {
      setState("error", message(cause))
    } finally {
      setState("interrupting", undefined)
    }
  }

  const inspectMember = async (instance: RuntimeAgentInstance) => {
    const ticket = ++inspectEpoch
    setState("inspected", reconcile(instance))
    setState("inspectedTrace", undefined)
    setState("inspectedUsage", undefined)
    setState("inspectError", undefined)
    setState("inspecting", true)
    try {
      const traceID =
        instance.productSessionID ?? (instance.id.startsWith("dsh:") ? instance.id.slice(4) : instance.id)
      const usageID = instance.id.startsWith("dsh:") ? instance.id.slice(4) : instance.id
      const [trace, usage] = await Promise.all([composition.trace(traceID), composition.usage(usageID)])
      if (ticket !== inspectEpoch) return
      setState("inspectedTrace", reconcile(trace))
      setState("inspectedUsage", reconcile({ usage: usage.usage }))
    } catch (cause) {
      if (ticket === inspectEpoch) setState("inspectError", message(cause))
    } finally {
      if (ticket === inspectEpoch) setState("inspecting", false)
    }
  }

  const closeInspector = () => {
    inspectEpoch += 1
    setState("inspected", undefined)
    setState("inspectedTrace", undefined)
    setState("inspectedUsage", undefined)
    setState("inspectError", undefined)
  }

  const teamVisible = createMemo(
    () =>
      taskCount() > 0 ||
      state.team?.failure !== undefined ||
      state.team?.live === false ||
      state.team?.enabled === false,
  )

  return (
    <Show when={runtime() && state.hasData}>
      <div class="octo-collab" data-native-collab-panel ref={rootRef}>
        <div class="octo-collab-header">
          <button
            type="button"
            class="octo-collab-toggle"
            data-native-collab-toggle
            aria-expanded={state.expanded}
            title={t("native.collab.hint")}
            onClick={() => setState("expanded", (value) => !value)}
          >
            <span>{t("native.collab.title")}</span>
            <span class="octo-collab-chevron" data-expanded={state.expanded ? "true" : "false"} aria-hidden="true">
              <Icon name="chevron-down" size="small" />
            </span>
          </button>
          <Show when={running() > 0}>
            <span class="octo-collab-count" data-native-collab-running>
              {t("native.collab.running", { count: running() })}
            </span>
          </Show>
          <Show when={taskCount() > 0}>
            <span class="octo-collab-count" data-native-collab-tasks>
              {t("native.collab.tasks", { count: taskCount() })}
            </span>
          </Show>
          <Show when={jobCount() > 0}>
            <span class="octo-collab-count" data-native-collab-jobs>
              {t("native.collab.jobs", { count: jobCount() })}
            </span>
          </Show>
          <Show when={state.files.length > 0}>
            <span class="octo-collab-count" data-native-collab-deliverables>
              {t("native.collab.deliverables", { count: state.files.length })}
            </span>
          </Show>
          <span class="octo-collab-spacer" />
          <Show when={state.expanded}>
            <button
              type="button"
              class="octo-collab-icon-button"
              data-native-collab-refresh
              aria-label={t("native.panel.refresh")}
              title={t("native.panel.refresh")}
              onClick={() => void refresh()}
            >
              <Icon name="refresh" size="small" />
            </button>
          </Show>
          <Show when={parentSession()}>
            {(parent) => (
              <button
                type="button"
                class="octo-collab-button"
                data-native-collab-back
                onClick={() => props.onOpenSession?.(parent(), "parent")}
              >
                {t("native.team.back")}
              </button>
            )}
          </Show>
        </div>

        <Show when={state.expanded}>
          <div class="octo-collab-body">
            <Show when={state.error}>
              <div class="octo-collab-alert" role="alert">
                {state.error}
              </div>
            </Show>

            <Show when={teamVisible() && !provenNotOpen("agentTeams")}>
              <TaskSection
                tasks={tasks()}
                closed={state.team?.enabled === false}
                failure={state.team?.failure}
                waiting={state.team?.live === false}
                expanded={state.showAll.team === true}
                onToggle={() => toggleSection("team")}
                // C09: a task must lead to its executor. The member's own
                // `currentTask` is the reliable link; `ownerId` is the fallback
                // because its shape differs between DSH versions.
                ownerOf={(task) =>
                  childMembers().find(
                    (item) =>
                      item.currentTask?.id === task.id || (task.ownerId !== undefined && item.id === task.ownerId),
                  )
                }
                onOpenOwner={(instance) => props.onOpenSession?.(instance.productSessionID!, "child")}
                writable={boardWritable()}
                busyTaskId={busyTaskId()}
                onAction={(task, action) => mutateTask(task, action)}
                onCreate={(input) => void createTask(input)}
                onEdit={(task, input) => void writeTask(task, { action: "edit", ...input })}
                onDependencies={(task, blockedBy) => void writeTask(task, { action: "set_dependencies", blockedBy })}
                // C10: DSH resolves the owner through the subagent tree and
                // refuses anything that is not a continuable descendant, so a
                // wrong pick is an error, never a silent mis-assignment.
                assignees={childMembers().map((item) => ({ id: item.id.replace(/^dsh:/, ""), label: titleOf(item) }))}
                onReassign={(task, owner) =>
                  void writeTask(task, { action: "reassign", ...(owner === undefined ? {} : { owner }) })
                }
                creating={creatingTask()}
                t={t}
              />
            </Show>

            <Show when={childMembers().length > 0 && !provenNotOpen("agentTeams")}>
              <MemberSection
                members={childMembers()}
                expanded={state.showAll.members === true}
                onToggle={() => toggleSection("members")}
                titleOf={titleOf}
                openMenu={state.openMenu}
                onToggleMenu={(id) => setState("openMenu", (value) => (value === id ? undefined : id))}
                onOpen={(instance) => props.onOpenSession?.(instance.productSessionID!, "child")}
                onInspect={(instance) => {
                  setState("openMenu", undefined)
                  void inspectMember(instance)
                }}
                onReference={
                  props.onReferenceMember
                    ? (instance) => {
                        setState("openMenu", undefined)
                        props.onReferenceMember?.({
                          sessionID: instance.productSessionID!,
                          name: titleOf(instance),
                          path: memberPath(instance),
                        })
                      }
                    : undefined
                }
                onRedeliver={
                  props.onRedeliverMember
                    ? (instance) => {
                        setState("openMenu", undefined)
                        props.onRedeliverMember?.({
                          sessionID: instance.productSessionID!,
                          name: titleOf(instance),
                          path: memberPath(instance),
                        })
                      }
                    : undefined
                }
                confirmInterrupt={state.confirmInterrupt}
                interrupting={state.interrupting}
                onRequestInterrupt={(instance) => {
                  setState("openMenu", undefined)
                  setState("confirmInterrupt", instance.id)
                }}
                onConfirmInterrupt={(instance) => {
                  setState("confirmInterrupt", undefined)
                  void interrupt(instance)
                }}
                onCancelInterrupt={() => setState("confirmInterrupt", undefined)}
                t={t}
              />
            </Show>

            <Show when={state.jobs.length > 0 && !provenNotOpen("jobs")}>
              <JobSection
                jobs={state.jobs}
                expanded={state.showAll.jobs === true}
                onToggle={() => toggleSection("jobs")}
                outputs={state.outputs}
                stopResults={state.stopResults}
                stopping={state.stopping}
                confirmStop={state.confirmStop}
                onToggleOutput={(entry) => void toggleOutput(entry)}
                onStop={requestStop}
                stopText={stopText}
                outputText={outputText}
                t={t}
              />
            </Show>

            <Show when={state.files.length > 0}>
              <DeliverableSection
                files={state.files}
                unfinished={unfinishedTasks()}
                expanded={state.showAll.deliverables === true}
                onToggle={() => toggleSection("deliverables")}
                sharing={state.sharing}
                shareQueue={state.shareQueue}
                shareReceipt={state.shareReceipt}
                fileError={state.fileError}
                onPreview={(file) => void previewFile(file)}
                onExport={(file) => void exportFile(file)}
                onShare={openShare}
                onCancelShare={cancelShare}
                onConfirmShare={() => void confirmShare()}
                t={t}
              />
            </Show>

            <Show when={state.inspected}>
              {(instance) => (
                <div class="octo-collab-inspector" data-native-member-inspector>
                  <AgentInspector
                    instance={instance()}
                    trace={state.inspectedTrace}
                    requestedModel={
                      (instance().productSessionID
                        ? sync.session.get(instance().productSessionID!)?.model
                        : undefined) ?? sync.session.get(props.sessionID)?.model
                    }
                    loading={state.inspecting}
                    error={state.inspectError}
                    onClose={closeInspector}
                  />
                  <AgentUsage
                    usage={state.inspectedUsage?.usage}
                    stats={state.inspectedUsage?.stats}
                    reasoningTokens={state.inspectedTrace ? reasoningTokensFromTrace(state.inspectedTrace) : undefined}
                    loading={state.inspecting}
                    error={state.inspectError}
                    t={language.t}
                  />
                </div>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
