import { Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Popover } from "@opencode-ai/ui/popover"
import JSZip from "jszip"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import type { AgentTaskList, AgentTaskPlan } from "@/context/agent-task"
import {
  projectionUnit,
  reasoningTokensFromTrace,
  type RuntimeFileContent,
  type RuntimeTokenUsage,
  type SessionStats,
} from "@/utils/runtime-composition"
import type {
  RuntimeAgentInstance,
  RuntimeAgentInstances,
  RuntimeTrace,
  RuntimeTraceEvent,
} from "@/utils/runtime-composition"
import { AgentInspector } from "./agent-inspector"
import { AgentTimeline, planTimelineEvents } from "./agent-timeline"
import { AgentDag } from "./agent-dag"
import { AgentDeliverables, previewKind, resultFiles, type DeliverableManifest } from "./agent-deliverables"
import { AgentUsage, usageCost, type AgentUsageEntry } from "./agent-usage"
import { AgentTopology, optionalRuntimeComposition } from "./agent-topology"
import { useTaskText } from "./text"
import { checkHtmlDeliverable, renderHtmlChecks, type UiCheckResult } from "./ui-consistency"
import { contentVersion } from "./file-version"
import { zipEntryPlan } from "./deliverable-zip"
import { mergeTraceEvents, sortTraceEvents, traceEventKey } from "./timeline-events"
import { WORKBENCH_INSPECT_STEP_EVENT, type WorkbenchInspectStepDetail } from "./workbench-link"

/** The titlebar is mounted above the per-session SyncProvider. */
function optionalSync() {
  try {
    return useSync()
  } catch {
    return undefined
  }
}

function optionalModels() {
  try {
    return useModels()
  } catch {
    return undefined
  }
}

const DELIVERABLE_ZIP_MAX_BYTES = 256 * 1024 * 1024

/**
 * P0-5: the titlebar entry used to poll `agentInstances` every 2s for as long
 * as it was mounted. One read costs the server a full `listAllSessions()`
 * projection snapshot plus a control-plane round trip per live family member,
 * so an unconditional 2s tick paid that price ~30 times a minute even while
 * nothing was running. Refreshes are now event/state driven (family busy edge,
 * tab becoming visible again) and this slow fallback only exists so a state
 * change that no signal covers is still picked up.
 */
const INSTANCES_FALLBACK_POLL_MS = 15_000

const traceSessionID = (instance: RuntimeAgentInstance) =>
  instance.productSessionID ?? (instance.id.startsWith("dsh:") ? instance.id.slice("dsh:".length) : instance.id)

/** The runtime `/usage` and projection routes resolve the DSH session id. */
const dshSessionID = (instance: RuntimeAgentInstance) =>
  instance.id.startsWith("dsh:") ? instance.id.slice("dsh:".length) : instance.id

export type AgentInstancesEntryViewProps = {
  instances?: RuntimeAgentInstances
  sessionID?: string
  count: number
  label: string
  title: string
  t?: (key: string, params?: Record<string, string | number>) => string
  sessionTitle?: (sessionID: string) => string | undefined
  onOpenSession?: (sessionID: string) => void
  /** Backend trace read for the Inspector; absent in isolated mounts. */
  traceFor?: (sessionID: string, fromSeq?: number, limit?: number) => Promise<RuntimeTrace>
  /** Plan read for the Inspector; absent in isolated mounts. */
  plansFor?: (sessionIDs: string[], directory?: string) => Promise<AgentTaskList>
  /** Explicit plan lookup by id (M12-0-1): an event names a plan that may not be in the family list. */
  planFor?: (planId: string, directory?: string) => Promise<AgentTaskPlan | undefined>
  /** Usage/stats read for the selected agent; absent in isolated mounts. */
  usageFor?: (sessionID: string) => Promise<{ usage: RuntimeTokenUsage | null; stats?: SessionStats }>
  /** Manual sign-off write for a succeeded plan step; absent in isolated mounts. */
  approveFor?: (
    planId: string,
    stepId: string,
    passed: boolean,
    detail: string,
    files?: Record<string, string>,
    directory?: string,
    attempts?: number,
  ) => Promise<void>
  /** Cursor polling interval while the Timeline tab is visible. */
  timelinePollMs?: number
  /** Live SSE trigger for the Timeline; durable trace polling remains the fallback. */
  eventsFor?: (sessionID: string, onEvent: () => void, signal: AbortSignal) => Promise<void>
  /** Download read for result files; absent in isolated mounts. */
  fileFor?: (path: string, directory?: string) => Promise<RuntimeFileContent>
  /** Render the workbench panel inline (right side panel) instead of a titlebar popover. */
  embedded?: boolean
  /** Instance-list read failure, shown instead of looking like "no agents". */
  loadError?: string
  onRetryLoad?: () => void
}

/**
 * The pure titlebar entry. The surrounding component owns the session and
 * runtime hooks; this view renders the trigger and the instance panel. It is
 * exported so the standalone AT-07 entry can be mounted without a live server.
 */
export function AgentInstancesEntryView(props: AgentInstancesEntryViewProps) {
  const [shown, setShown] = createSignal(props.embedded ?? false)
  const [selected, setSelected] = createSignal<RuntimeAgentInstance>()
  const [selectedStep, setSelectedStep] = createSignal<string>()
  const [selectedPlanID, setSelectedPlanID] = createSignal<string>()
  const [tab, setTab] = createSignal<"inspector" | "timeline" | "dag" | "deliverables" | "usage">("inspector")
  const [mergeAgents, setMergeAgents] = createSignal(false)
  const [scrollByTab, setScrollByTab] = createSignal<Record<string, number>>({})
  let workbenchBody: HTMLDivElement | undefined
  const rememberScroll = (key = tab()) => {
    if (workbenchBody === undefined) return
    setScrollByTab((previous) => ({ ...previous, [key]: workbenchBody?.scrollTop ?? 0 }))
  }
  const selectTab = (next: "inspector" | "timeline" | "dag" | "deliverables" | "usage") => {
    rememberScroll()
    setTab(next)
  }
  const changeShown = (next: boolean) => {
    if (!next) rememberScroll()
    setShown(next)
  }
  onMount(() => {
    const openStep = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchInspectStepDetail>).detail
      if (detail === null || typeof detail !== "object" || typeof detail.stepId !== "string") return
      setSelectedStep(detail.stepId)
      setSelectedPlanID(detail.planId)
      if (selected() === undefined) {
        const target = props.instances?.instances[0]
        if (target !== undefined) setSelected(target)
      }
      selectTab("dag")
      setShown(true)
    }
    window.addEventListener(WORKBENCH_INSPECT_STEP_EVENT, openStep)
    onCleanup(() => window.removeEventListener(WORKBENCH_INSPECT_STEP_EVENT, openStep))
  })
  const t = useTaskText(props.t)
  const [extraEvents, setExtraEvents] = createSignal<RuntimeTraceEvent[]>([])
  const [timelineNext, setTimelineNext] = createSignal(0)
  const [timelineHasMore, setTimelineHasMore] = createSignal(false)
  const [timelineLoading, setTimelineLoading] = createSignal(false)
  const [timelineError, setTimelineError] = createSignal<string>()
  const [timelineStalled, setTimelineStalled] = createSignal(false)
  const [timelineRetry, setTimelineRetry] = createSignal(0)
  const [previewVersions, setPreviewVersions] = createSignal<Record<string, string>>({})
  const [approving, setApproving] = createSignal<string>()
  const [approveError, setApproveError] = createSignal<string>()
  const [downloading, setDownloading] = createSignal<string>()
  const [downloadError, setDownloadError] = createSignal<string>()
  const [downloadingAll, setDownloadingAll] = createSignal(false)
  const [preview, setPreview] = createSignal<{
    path: string
    kind: "html" | "image"
    content: string
    encoding?: "base64"
    mimeType?: string
  }>()
  const [previewing, setPreviewing] = createSignal<string>()
  const [previewError, setPreviewError] = createSignal<string>()
  const [uiChecks, setUiChecks] = createSignal<UiCheckResult[]>()
  const [checkingUi, setCheckingUi] = createSignal(false)
  const [uiCheckError, setUiCheckError] = createSignal<string>()
  const [currentVersions, setCurrentVersions] = createSignal<Record<string, string>>()
  const [checkingVersions, setCheckingVersions] = createSignal(false)
  const [versionError, setVersionError] = createSignal<string>()
  // M12.1-0-5: every asynchronous write-back is bound to the object the
  // operator was looking at and to its own request sequence.
  let objectGeneration = 0
  let previewSeq = 0
  let uiCheckSeq = 0
  let versionsSeq = 0
  let downloadSeq = 0
  let downloadAllSeq = 0
  let approveSeq = 0
  // M12-0-2: switching the inspected agent must not leave the previous agent's
  // preview, UI checks, sign-off versions or errors on screen.
  const clearObjectState = () => {
    objectGeneration += 1
    previewSeq += 1
    uiCheckSeq += 1
    versionsSeq += 1
    downloadSeq += 1
    downloadAllSeq += 1
    approveSeq += 1
    setPreview(undefined)
    setPreviewVersions({})
    setPreviewError(undefined)
    setUiChecks(undefined)
    setUiCheckError(undefined)
    setCurrentVersions(undefined)
    setVersionError(undefined)
    setApproveError(undefined)
    setDownloadError(undefined)
    setTimelineError(undefined)
    setTimelineStalled(false)
  }
  createEffect(
    on(
      () => [selected()?.id, selectedPlanID()] as const,
      (next, previous) => {
        if (previous === undefined || (next[0] === previous[0] && next[1] === previous[1])) return
        clearObjectState()
      },
    ),
  )
  // M12.1-1-3: the per-agent timeline cursor belongs to the previous agent;
  // reset it immediately instead of waiting for the new trace snapshot.
  createEffect(
    on(
      () => selected()?.id,
      (next, previous) => {
        if (previous === undefined || next === previous) return
        setExtraEvents([])
        setTimelineNext(0)
        setTimelineHasMore(false)
        setTimelineStalled(false)
        setTimelineError(undefined)
      },
    ),
  )
  const workspaceDirectory = () =>
    props.instances?.instances.find((candidate) => candidate.delegationDepth === 0)?.cwd ??
    props.instances?.instances[0]?.cwd
  const models = optionalModels()
  const modelCost = (instance: RuntimeAgentInstance) =>
    instance.provider === undefined || instance.model === undefined
      ? undefined
      : models?.find({ providerID: instance.provider, modelID: instance.model })?.cost
  // M12-1-4: resources key off stable strings, not the per-poll
  // `props.instances` object. The titlebar polls every 2s; a fresh object used
  // to re-trigger plans / usage / family reads even when nothing changed.
  const plansKey = createMemo(() => {
    const instance = selected()
    if (instance === undefined || props.plansFor === undefined) return undefined
    const sessionIDs = [props.sessionID, instance.productSessionID].filter(
      (sessionID): sessionID is string => sessionID !== undefined,
    )
    if (sessionIDs.length === 0) return undefined
    return JSON.stringify([instance.id, sessionIDs, workspaceDirectory() ?? null])
  })
  const [plans, plansResource] = createResource(plansKey, async (key) => {
    const [, sessionIDs, directory] = JSON.parse(key) as [string, string[], string | null]
    return props.plansFor?.(sessionIDs, directory ?? undefined)
  })
  // M12-0-1: an explicitly requested plan is fetched by id when the family list
  // does not carry it — and is never silently replaced by another plan.
  const explicitPlanKey = createMemo(() => {
    const planId = selectedPlanID()
    if (planId === undefined || props.planFor === undefined) return undefined
    // M12.1-0-1: only a plan missing from the family list is fetched by id;
    // once the list carries it, the id lookup is not repeated on every poll.
    const listed = plans()?.items
    if (props.plansFor !== undefined && listed === undefined) return undefined
    if (listed?.some((item) => item.planId === planId) === true) return undefined
    return JSON.stringify([planId, workspaceDirectory() ?? null])
  })
  const [explicitPlan, explicitPlanResource] = createResource(explicitPlanKey, async (key) => {
    const [planId, directory] = JSON.parse(key) as [string, string | null]
    return props.planFor?.(planId, directory ?? undefined).catch(() => undefined)
  })
  const planItems = createMemo(() => {
    const items = plans()?.items ?? []
    const extra = explicitPlan()
    if (extra === undefined || items.some((item) => item.planId === extra.planId)) return items
    return [...items, extra]
  })
  const planLoading = () => plans.loading || explicitPlan.loading
  // The selected agent's own trace; the merged family timeline is separate
  // state so Inspector/Usage can never be fed another agent's events (P1-01).
  const traceKey = createMemo(() => {
    const instance = selected()
    if (instance === undefined || props.traceFor === undefined) return undefined
    return JSON.stringify([instance.id, traceSessionID(instance)])
  })
  const [trace, traceResource] = createResource(traceKey, async (key) => {
    const [, sessionID] = JSON.parse(key) as [string, string]
    return props.traceFor?.(sessionID)
  })
  // The workbench polls; mirror the resource so a refetch never re-suspends
  // the app-wide Suspense boundary and flashes the window.
  const [traceMirror, setTraceMirror] = createSignal<RuntimeTrace>()
  // M12-4-5 / A12: read the resource untracked so its refetch does not
  // re-suspend the app-wide <Suspense> boundary on every poll.
  createEffect(() => {
    trace.state
    setTraceMirror(untrack(trace))
  })
  const [usage] = createResource(
    createMemo(() => {
      if (!shown() || tab() !== "usage") return undefined
      const instance = selected()
      if (instance === undefined || props.usageFor === undefined) return undefined
      return JSON.stringify([instance.id, dshSessionID(instance)])
    }),
    async (key) => {
      const [, sessionID] = JSON.parse(key) as [string, string]
      return props.usageFor?.(sessionID)
    },
  )
  const [familyUsage] = createResource(
    createMemo(() => {
      if (!shown() || tab() !== "usage" || selected() === undefined || props.usageFor === undefined) return undefined
      return (props.instances?.instances ?? [])
        .map((instance) => `${instance.id}\u0000${dshSessionID(instance)}`)
        .join("\u0001")
    }),
    async (key) => {
      const pairs = key.split("\u0001").map((part) => {
        const [instanceID, sessionID] = part.split("\u0000")
        return { instanceID: instanceID ?? "", sessionID: sessionID ?? "" }
      })
      const list = props.instances?.instances ?? []
      const entries: Array<AgentUsageEntry | undefined> = await Promise.all(
        pairs.map(async (item): Promise<AgentUsageEntry | undefined> => {
          const instance = list.find((candidate) => candidate.id === item.instanceID)
          if (instance === undefined) return undefined
          const result = await props.usageFor?.(item.sessionID).catch(() => undefined)
          const trace = await props.traceFor?.(item.sessionID).catch(() => undefined)
          const reasoningTokens = reasoningTokensFromTrace(trace)
          const cost = usageCost(result?.usage, modelCost(instance))
          return {
            instance,
            usage: result?.usage ?? null,
            stats: result?.stats,
            ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
            ...(cost === undefined ? {} : { cost }),
          }
        }),
      )
      return entries.filter((entry): entry is AgentUsageEntry => entry !== undefined)
    },
  )

  // Per-source merged family timeline (M12-1-3): every source keeps its own
  // cursor, hasMore, error and last successful read. A failed source shows up
  // instead of looking like "no events".
  type MergeSourceState = {
    instanceID: string
    sessionID: string
    nextFromSeq: number
    hasMore: boolean
    error?: string
    lastSuccessAt?: number
  }
  const [mergeSources, setMergeSources] = createSignal<MergeSourceState[]>([])
  const [mergeEvents, setMergeEvents] = createSignal<RuntimeTraceEvent[]>([])
  const [mergeLoading, setMergeLoading] = createSignal(false)
  const [mergeLoadingMore, setMergeLoadingMore] = createSignal(false)
  const [mergeError, setMergeError] = createSignal<string>()
  let mergeGeneration = 0
  const mergeKey = createMemo(() => {
    if (!mergeAgents() || !shown() || tab() !== "timeline" || props.traceFor === undefined) return undefined
    const list = props.instances?.instances ?? []
    if (list.length === 0) return undefined
    return list.map((instance) => `${instance.id}\u0000${traceSessionID(instance)}`).join("\u0001")
  })
  const mergeTargets = (key: string) =>
    key.split("\u0001").map((part) => {
      const [instanceID, sessionID] = part.split("\u0000")
      return { instanceID: instanceID ?? "", sessionID: sessionID ?? "" }
    })
  let mergeInFlight = false
  const mergeQueued = new Set<string>()
  /**
   * M12.1-1-2: "more history" (`hasMore`) and "new events arrived" are two
   * different questions. An incremental read always starts at each source's
   * cursor, so a source that caught up with the log still sees later events;
   * notifications that arrive while a read is in flight are coalesced and
   * replayed once after it completes.
   */
  const mergeRefresh = async (
    mode: "first" | "incremental",
    only?: ReadonlySet<string>,
    options: { silent?: boolean } = {},
  ) => {
    const key = mergeKey()
    const target = props.traceFor
    if (key === undefined || target === undefined) return
    if (mergeInFlight) {
      if (mode === "incremental") {
        if (only !== undefined) for (const instanceID of only) mergeQueued.add(instanceID)
        else for (const source of mergeSources()) mergeQueued.add(source.instanceID)
      }
      return
    }
    const generation = mergeGeneration
    const allSources: MergeSourceState[] =
      mode === "first" || mergeSources().length === 0
        ? mergeTargets(key).map((item) => ({ ...item, nextFromSeq: 0, hasMore: true }))
        : mergeSources()
    const sources =
      mode === "first" || only === undefined
        ? allSources
        : allSources.filter((source) => only.has(source.instanceID))
    if (sources.length === 0) return
    if (mode === "first") {
      setMergeEvents([])
      setMergeError(undefined)
      if (options.silent !== true) setMergeLoading(true)
      setMergeSources(allSources)
    } else if (options.silent !== true) {
      setMergeLoadingMore(true)
    }
    mergeInFlight = true
    const results = await Promise.all(
      sources.map(async (source) => {
        try {
          const page =
            mode === "first"
              ? await target(source.sessionID)
              : await target(source.sessionID, source.nextFromSeq, 500)
          return {
            source: {
              ...source,
              nextFromSeq: page.nextFromSeq,
              hasMore: page.hasMore,
              error: undefined,
              lastSuccessAt: Date.now(),
            },
            events: page.events.map((event) => ({ ...event, agentID: source.instanceID })),
          }
        } catch (error) {
          return {
            source: { ...source, error: error instanceof Error ? error.message : String(error) },
            events: [] as RuntimeTraceEvent[],
          }
        }
      }),
    )
    mergeInFlight = false
    if (generation !== mergeGeneration || key !== mergeKey()) {
      mergeQueued.clear()
      return
    }
    const touched = new Map(results.map((result) => [result.source.instanceID, result.source]))
    const nextSources = allSources.map((source) => touched.get(source.instanceID) ?? source)
    setMergeSources(nextSources)
    setMergeEvents((previous) =>
      sortTraceEvents(
        mergeTraceEvents([...(mode === "first" ? [] : previous), ...results.flatMap((result) => result.events)]),
      ),
    )
    setMergeError(
      nextSources.length > 0 && nextSources.every((source) => source.error !== undefined)
        ? nextSources[0]!.error
        : undefined,
    )
    if (options.silent !== true) {
      setMergeLoading(false)
      setMergeLoadingMore(false)
    }
    if (mergeQueued.size > 0) {
      const next = new Set(mergeQueued)
      mergeQueued.clear()
      void mergeRefresh("incremental", next, { silent: true })
    }
  }
  createEffect(
    on(mergeKey, (key) => {
      mergeGeneration += 1
      mergeInFlight = false
      mergeQueued.clear()
      setMergeSources([])
      setMergeEvents([])
      setMergeError(undefined)
      setMergeLoading(false)
      setMergeLoadingMore(false)
      if (key === undefined) return
      void mergeRefresh("first")
    }),
  )
  const retryMergeSource = (instanceID: string) => {
    void mergeRefresh("incremental", new Set([instanceID]), { silent: true })
  }
  const loadMoreMerge = () => {
    if (mergeLoading() || mergeLoadingMore()) return
    const more = new Set(
      mergeSources()
        .filter((source) => source.hasMore || source.error !== undefined)
        .map((source) => source.instanceID),
    )
    if (more.size === 0) return
    void mergeRefresh("incremental", more)
  }
  // Fallback polling only while the panel is visible; SSE triggers a
  // per-source incremental read instead of reloading the whole family.
  createEffect(() => {
    if (!shown() || tab() !== "timeline" || !mergeAgents()) return
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      void mergeRefresh("incremental", undefined, { silent: true })
    }, props.timelinePollMs ?? 2000)
    onCleanup(() => clearInterval(timer))
  })
  createEffect(() => {
    const key = mergeKey()
    if (key === undefined || props.eventsFor === undefined || !mergeAgents()) return
    const controllers = mergeTargets(key).map(() => new AbortController())
    mergeTargets(key).forEach((target, index) => {
      const refresh = () => {
        void mergeRefresh("incremental", new Set([target.instanceID]), { silent: true })
      }
      void props
        .eventsFor?.(target.sessionID, refresh, controllers[index]!.signal)
        .catch(() => undefined)
    })
    onCleanup(() => controllers.forEach((controller) => controller.abort()))
  })

  createEffect(() => {
    const currentTab = tab()
    if (!shown()) return
    queueMicrotask(() => {
      if (workbenchBody === undefined) return
      workbenchBody.scrollTop = scrollByTab()[currentTab] ?? 0
    })
  })
  createEffect(() => {
    const page = trace()
    setExtraEvents([])
    setTimelineNext(page?.nextFromSeq ?? 0)
    setTimelineHasMore(page?.hasMore ?? false)
    setTimelineError(undefined)
    setTimelineStalled(false)
  })
  const timelineEvents = () =>
    mergeAgents()
      ? mergeEvents()
      : mergeTraceEvents([...(traceMirror()?.events ?? []), ...extraEvents()])
  const appendTimelineEvents = (incoming: RuntimeTraceEvent[]) => {
    setExtraEvents((previous) => {
      const seen = new Set<string>()
      for (const event of [...(traceMirror()?.events ?? []), ...previous]) {
        const key = traceEventKey(event)
        if (key !== undefined) seen.add(key)
      }
      return [
        ...previous,
        ...incoming.filter((event) => {
          const key = traceEventKey(event)
          return key === undefined || !seen.has(key)
        }),
      ]
    })
  }
  const loadMore = async () => {
    const instance = selected()
    if (
      mergeAgents() ||
      instance === undefined ||
      props.traceFor === undefined ||
      timelineLoading() ||
      !timelineHasMore()
    ) {
      return
    }
    setTimelineLoading(true)
    setTimelineError(undefined)
    setTimelineStalled(false)
    try {
      const page = await props.traceFor(traceSessionID(instance), timelineNext(), 500)
      if (selected()?.id !== instance.id) return
      appendTimelineEvents(page.events)
      setTimelineNext(page.nextFromSeq)
      setTimelineHasMore(page.hasMore)
      setTimelineRetry((value) => value + 1)
    } catch (error) {
      setTimelineError(String(error))
    } finally {
      setTimelineLoading(false)
    }
  }
  const versionsOf = async (files: string[], directory = workspaceDirectory()) => {
    const fileFor = props.fileFor
    if (fileFor === undefined || files.length === 0) return undefined
    return Object.fromEntries(
      await Promise.all(
        files.map(async (path) => {
          const content = await fileFor(path, directory)
          return [path, await contentVersion(content.content, content.encoding)] as const
        }),
      ),
    )
  }
  const approve = async (planId: string, stepId: string, passed: boolean, detail: string) => {
    if (props.approveFor === undefined) return false
    const generation = objectGeneration
    const seq = ++approveSeq
    const directory = workspaceDirectory()
    setApproving(stepId)
    setApproveError(undefined)
    try {
      // M12.1-0-1: the plan displayed in the panel and the plan being signed
      // off come from the same source (`planItems`, not the family list alone).
      const plan = planItems().find((candidate) => candidate.planId === planId)
      const step = plan?.steps.find((candidate) => candidate.stepId === stepId)
      if (plan === undefined || step === undefined) {
        if (generation === objectGeneration && seq === approveSeq) setApproveError(t("task.plan.unavailable"))
        return false
      }
      const files = resultFiles(step.result)
      const versions = await versionsOf(files, directory)
      if (files.length > 0 && versions === undefined) {
        if (generation === objectGeneration && seq === approveSeq) {
          setApproveError(t("task.deliverables.signOffFilesUnavailable"))
        }
        return false
      }
      if (generation !== objectGeneration || seq !== approveSeq) return false
      // M12-0-4: signing off a file the operator previewed at an older version
      // would commit V2 while the screen showed V1. Stop and ask for a fresh
      // preview; the server re-checks the same digest at commit time.
      const previewed = previewVersions()
      const stale = Object.keys(previewed).filter(
        (path) => versions?.[path] !== undefined && versions[path] !== previewed[path],
      )
      if (stale.length > 0) {
        setApproveError(t("task.deliverables.signOffStale"))
        return false
      }
      if (versions !== undefined) setCurrentVersions((previous) => ({ ...(previous ?? {}), ...versions }))
      await props.approveFor(planId, stepId, passed, detail, versions, directory, step.attempts)
      if (generation !== objectGeneration || seq !== approveSeq) return false
      await Promise.all([
        plansResource.refetch(),
        explicitPlanKey() === undefined ? Promise.resolve(undefined) : explicitPlanResource.refetch(),
      ])
      return true
    } catch (error) {
      if (generation === objectGeneration && seq === approveSeq) setApproveError(String(error))
      return false
    } finally {
      if (seq === approveSeq) setApproving(undefined)
    }
  }
  const download = async (path: string) => {
    if (props.fileFor === undefined) return
    const generation = objectGeneration
    const seq = ++downloadSeq
    const directory = workspaceDirectory()
    setDownloading(path)
    setDownloadError(undefined)
    try {
      const file = await props.fileFor(path, directory)
      if (generation !== objectGeneration || seq !== downloadSeq) return
      const bytes =
        file.type === "binary" || file.encoding === "base64"
          ? Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0))
          : new TextEncoder().encode(file.content)
      const blob = new Blob([bytes], { type: file.mimeType ?? "application/octet-stream" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = path.split("/").pop() ?? "download"
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      if (generation === objectGeneration && seq === downloadSeq) setDownloadError(String(error))
    } finally {
      if (seq === downloadSeq) setDownloading(undefined)
    }
  }
  const previewFile = async (path: string) => {
    if (props.fileFor === undefined) return
    const generation = objectGeneration
    const seq = ++previewSeq
    const directory = workspaceDirectory()
    setPreviewing(path)
    setPreviewError(undefined)
    try {
      const file = await props.fileFor(path, directory)
      if (generation !== objectGeneration || seq !== previewSeq) return
      const kind = previewKind(path)
      if (kind === undefined) return
      const version = await contentVersion(file.content, file.encoding)
      if (generation !== objectGeneration || seq !== previewSeq) return
      setPreviewVersions((previous) => ({ ...previous, [path]: version }))
      setPreview({
        path,
        kind,
        content: file.content,
        ...(file.encoding === undefined ? {} : { encoding: file.encoding }),
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
      })
    } catch (error) {
      if (generation === objectGeneration && seq === previewSeq) setPreviewError(String(error))
    } finally {
      if (seq === previewSeq) setPreviewing(undefined)
    }
  }
  const downloadAll = async (files: string[], title: string, manifest?: DeliverableManifest) => {
    if (props.fileFor === undefined || files.length === 0) return
    const generation = objectGeneration
    const seq = ++downloadAllSeq
    const directory = workspaceDirectory()
    setDownloadingAll(true)
    setDownloadError(undefined)
    try {
      const zip = new JSZip()
      let total = 0
      const entries = zipEntryPlan(files, manifest === undefined ? [] : ["manifest.json"])
      for (const entry of entries) {
        const file = await props.fileFor(entry.file, directory)
        if (generation !== objectGeneration || seq !== downloadAllSeq) return
        const bytes =
          file.type === "binary" || file.encoding === "base64"
            ? Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0))
            : new TextEncoder().encode(file.content)
        total += bytes.byteLength
        if (total > DELIVERABLE_ZIP_MAX_BYTES) throw new Error("deliverables exceed the ZIP size limit")
        zip.file(entry.entry, bytes)
      }
      if (manifest !== undefined) {
        // Record the source path → archive entry mapping so both the generated
        // manifest and a renamed source `manifest.json` can be verified.
        const documented = {
          ...manifest,
          archive: entries.map(({ file, entry }) => ({ path: file, entry })),
        }
        zip.file("manifest.json", JSON.stringify(documented, null, 2))
      }
      const blob = await zip.generateAsync({ type: "blob" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `${title.replace(/[^a-zA-Z0-9._-]+/g, "-") || "deliverables"}.zip`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      if (generation === objectGeneration && seq === downloadAllSeq) setDownloadError(String(error))
    } finally {
      if (seq === downloadAllSeq) setDownloadingAll(false)
    }
  }
  const checkUi = async (files: string[]) => {
    const fileFor = props.fileFor
    const htmlFiles = files.filter((file) => previewKind(file) === "html")
    if (fileFor === undefined || htmlFiles.length === 0) return
    const generation = objectGeneration
    const seq = ++uiCheckSeq
    const directory = workspaceDirectory()
    setCheckingUi(true)
    setUiCheckError(undefined)
    try {
      const results = await Promise.all(
        htmlFiles.map(async (path) => {
          const content = (await fileFor(path, directory)).content
          const [staticResult, renderResult] = await Promise.all([
            Promise.resolve(checkHtmlDeliverable(path, content)),
            renderHtmlChecks(path, content),
          ])
          return { path, checks: [...staticResult.checks, ...renderResult.checks] }
        }),
      )
      if (generation !== objectGeneration || seq !== uiCheckSeq) return
      setUiChecks(results)
    } catch (error) {
      if (generation === objectGeneration && seq === uiCheckSeq) setUiCheckError(String(error))
    } finally {
      if (seq === uiCheckSeq) setCheckingUi(false)
    }
  }
  const checkVersions = async (files: string[]) => {
    const generation = objectGeneration
    const seq = ++versionsSeq
    const directory = workspaceDirectory()
    setCheckingVersions(true)
    setVersionError(undefined)
    try {
      const versions = await versionsOf(files, directory)
      if (generation !== objectGeneration || seq !== versionsSeq) return
      if (versions !== undefined) setCurrentVersions((previous) => ({ ...previous, ...versions }))
    } catch (error) {
      if (generation === objectGeneration && seq === versionsSeq) setVersionError(String(error))
    } finally {
      if (seq === versionsSeq) setCheckingVersions(false)
    }
  }
  createEffect(() => {
    const instance = selected()
    const traceFor = props.traceFor
    if (!shown() || tab() !== "timeline" || mergeAgents() || instance === undefined || traceFor === undefined) return
    const sessionID = traceSessionID(instance)
    const retryTick = timelineRetry()
    setTimelineStalled(false)
    let inFlight = false
    let stalled = false
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    }
    const refresh = () => {
      if (inFlight || stalled || timelineLoading() || !shown() || tab() !== "timeline") return
      if (selected()?.id !== instance.id || retryTick !== timelineRetry()) return
      inFlight = true
      const cursor = timelineNext()
      void traceFor(sessionID, cursor, 500)
        .then((page) => {
          if (selected()?.id !== instance.id) return
          // M12.1-1-1: an idle cursor is not a stall. Only a source that still
          // claims more history (`hasMore`) while its cursor refuses to move
          // would re-read the same page forever; stop and let the operator retry.
          if (page.hasMore === true && page.nextFromSeq === cursor) {
            appendTimelineEvents(page.events)
            setTimelineNext(page.nextFromSeq)
            setTimelineHasMore(page.hasMore)
            stalled = true
            setTimelineStalled(true)
            stop()
            return
          }
          setTimelineStalled(false)
          appendTimelineEvents(page.events)
          setTimelineNext(page.nextFromSeq)
          setTimelineHasMore(page.hasMore)
        })
        .catch((error) => {
          if (selected()?.id !== instance.id) return
          setTimelineError(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          inFlight = false
        })
    }
    const controller = new AbortController()
    if (props.eventsFor !== undefined) {
      void props
        .eventsFor(sessionID, refresh, controller.signal)
        .catch((error) => {
          if (selected()?.id === instance.id) setTimelineError(error instanceof Error ? error.message : String(error))
        })
    }
    timer = setInterval(refresh, props.timelinePollMs ?? 2000)
    onCleanup(() => {
      controller.abort()
      stop()
    })
  })
  const panel = () => (
    <div
      data-agent-instances-panel
          style={{
            background: "var(--octo-surface-page, #fff)",
            "border-radius": "12px",
            "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
            padding: "8px 10px",
          }}
        >
          <Show when={props.loadError}>
            <div
              data-agent-instances-error
              role="alert"
              style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
            >
              {t("task.topology.loadError", { reason: props.loadError ?? "" })}
              <Show when={props.onRetryLoad !== undefined}>
                <button
                  type="button"
                  data-agent-instances-retry
                  onClick={() => props.onRetryLoad?.()}
                  style={{ "font-size": "11px", cursor: "pointer", "margin-left": "4px" }}
                >
                  {t("task.timeline.retry")}
                </button>
              </Show>
            </div>
          </Show>
          <AgentTopology
            sessionID={props.sessionID}
            instances={props.instances}
            t={props.t}
            sessionTitle={props.sessionTitle}
            onOpenSession={props.onOpenSession}
            onInspect={
              props.traceFor === undefined
                ? undefined
                : (instance) => {
                    setSelected(instance)
                    setShown(true)
                  }
            }
          />
          <Show when={selected()}>
            {(instance) => (
              <>
                <div
                  data-agent-inspector-tabs
                  role="tablist"
                  aria-label={t("task.topology.title")}
                  style={{ "margin-top": "8px", display: "flex", gap: "8px" }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-controls="agent-workbench-panel"
                    aria-selected={tab() === "inspector"}
                    data-agent-inspector-tab="inspector"
                    onClick={() => selectTab("inspector")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.inspector")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-controls="agent-workbench-panel"
                    aria-selected={tab() === "timeline"}
                    data-agent-inspector-tab="timeline"
                    onClick={() => selectTab("timeline")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.timeline")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-controls="agent-workbench-panel"
                    aria-selected={tab() === "dag"}
                    data-agent-inspector-tab="dag"
                    onClick={() => selectTab("dag")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.dag")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-controls="agent-workbench-panel"
                    aria-selected={tab() === "deliverables"}
                    data-agent-inspector-tab="deliverables"
                    onClick={() => selectTab("deliverables")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.deliverables")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-controls="agent-workbench-panel"
                    aria-selected={tab() === "usage"}
                    data-agent-inspector-tab="usage"
                    onClick={() => selectTab("usage")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.usage")}
                  </button>
                </div>
                <div
                  id="agent-workbench-panel"
                  role="tabpanel"
                  data-agent-workbench-body
                  ref={(element) => {
                    workbenchBody = element
                  }}
                  onScroll={() => rememberScroll()}
                  style={{ "max-height": "50vh", overflow: "auto", "margin-top": "4px" }}
                >
                <Show when={tab() === "inspector"}>
                  <AgentInspector
                    instance={instance()}
                    trace={traceMirror()}
                    plans={planItems()}
                    planId={selectedPlanID()}
                    stepId={selectedStep()}
                    loading={trace.loading}
                    error={trace.error === undefined ? undefined : String(trace.error)}
                    t={props.t}
                    onClose={() => setSelected(undefined)}
                  />
                </Show>
                <Show when={tab() === "timeline"}>
                  <AgentTimeline
                    trace={traceMirror()}
                    events={timelineEvents()}
                    planEvents={planTimelineEvents(planItems() ?? [], props.instances?.instances ?? [])}
                    instances={props.instances?.instances}
                    selectedInstanceID={selected()?.id}
                    onSelectInstance={(next) => {
                      // M12.1-0-4: an active instance switch leaves the plan
                      // context the operator was inspecting.
                      if (next.id !== selected()?.id) {
                        setSelectedPlanID(undefined)
                        setSelectedStep(undefined)
                      }
                      setSelected(next)
                      setShown(true)
                    }}
                    mergeAgents={mergeAgents()}
                    onToggleMergeAgents={() => setMergeAgents((previous) => !previous)}
                    hasMore={mergeAgents() ? mergeSources().some((source) => source.hasMore) : timelineHasMore()}
                    loadingMore={mergeAgents() ? mergeLoadingMore() : timelineLoading()}
                    onLoadMore={
                      props.traceFor === undefined ? undefined : mergeAgents() ? loadMoreMerge : loadMore
                    }
                    loadMoreError={mergeAgents() ? mergeError() : timelineError()}
                    loading={mergeAgents() ? mergeLoading() : trace.loading}
                    error={
                      mergeAgents()
                        ? mergeError()
                        : trace.error === undefined
                          ? undefined
                          : String(trace.error)
                    }
                    stalled={mergeAgents() ? false : timelineStalled()}
                    onRetry={() => setTimelineRetry((value) => value + 1)}
                    mergeSources={
                      mergeAgents()
                        ? mergeSources().map((source) => {
                            const instance = props.instances?.instances.find(
                              (candidate) => candidate.id === source.instanceID,
                            )
                            return {
                              instanceID: source.instanceID,
                              label: instance?.title ?? instance?.agent ?? source.instanceID,
                              ...(source.error === undefined ? {} : { error: source.error }),
                              ...(source.lastSuccessAt === undefined ? {} : { lastSuccessAt: source.lastSuccessAt }),
                            }
                          })
                        : undefined
                    }
                    onRetrySource={retryMergeSource}
                    t={props.t}
                  />
                </Show>
                <Show when={tab() === "dag"}>
                  <AgentDag
                    plans={planItems()}
                    planId={selectedPlanID()}
                    planLoading={planLoading()}
                    instance={instance()}
                    instances={props.instances?.instances}
                    selectedStep={selectedStep()}
                    t={props.t}
                    onInspect={(next, stepId) => {
                      setSelected(next)
                      setSelectedStep(stepId)
                      selectTab("inspector")
                    }}
                  />
                </Show>
                <Show when={tab() === "deliverables"}>
                  <AgentDeliverables
                    plans={planItems()}
                    planId={selectedPlanID()}
                    planLoading={planLoading()}
                    instance={instance()}
                    approving={approving()}
                    approveError={approveError()}
                    onApprove={props.approveFor === undefined ? undefined : approve}
                    downloading={downloading()}
                    downloadError={downloadError()}
                    onDownload={props.fileFor === undefined ? undefined : download}
                    downloadingAll={downloadingAll()}
                    onDownloadAll={props.fileFor === undefined ? undefined : downloadAll}
                    uiChecks={uiChecks()}
                    checkingUi={checkingUi()}
                    uiCheckError={uiCheckError()}
                    onCheckUi={props.fileFor === undefined ? undefined : checkUi}
                    currentVersions={currentVersions()}
                    checkingVersions={checkingVersions()}
                    versionError={versionError()}
                    onCheckVersions={props.fileFor === undefined ? undefined : checkVersions}
                    preview={preview()}
                    previewing={previewing()}
                    previewError={previewError()}
                    onPreview={props.fileFor === undefined ? undefined : previewFile}
                    onClosePreview={() => setPreview(undefined)}
                    t={props.t}
                  />
                </Show>
                <Show when={tab() === "usage"}>
                  <AgentUsage
                    usage={usage()?.usage}
                    stats={usage()?.stats}
                    family={familyUsage()}
                    plans={planItems()}
                    planId={selectedPlanID()}
                    startedAt={instance().startedAt}
                    finishedAt={instance().running === true ? undefined : instance().finishedAt}
                    firstEventAt={traceMirror()?.events[0]?.time}
                    reasoningTokens={reasoningTokensFromTrace(traceMirror())}
                    cost={selected() === undefined ? undefined : usageCost(usage()?.usage, modelCost(selected()!))}
                    loading={usage.loading}
                    error={usage.error === undefined ? undefined : String(usage.error)}
                    t={props.t}
                  />
                </Show>
                </div>
              </>
            )}
          </Show>
    </div>
  )
  return (
    <Show
      when={props.count > 0}
      fallback={
        <Show when={props.embedded}>
          <div data-agent-workbench-empty style={{ padding: "12px", "font-size": "11px" }}>
            {t("task.topology.empty")}
          </div>
        </Show>
      }
    >
      <Show when={!props.embedded} fallback={panel()}>
        <Popover
          open={shown()}
          onOpenChange={changeShown}
          triggerAs="button"
          triggerProps={{
            type: "button",
            "aria-label": props.title,
            class:
              "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
            style: { height: "32px", padding: "0 8px", cursor: "pointer", "font-size": "12px", gap: "4px" },
          }}
          trigger={
            <span data-agent-instances-entry style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
              <span>{props.label}</span>
              <span style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{props.count}</span>
            </span>
          }
          class="[&_[data-slot=popover-body]]:p-0 w-[320px] max-w-[calc(100vw-40px)] rounded-xl"
          gutter={4}
          placement="bottom-end"
        >
          {panel()}
        </Popover>
      </Show>
    </Show>
  )
}

type RuntimeComposition = NonNullable<ReturnType<typeof optionalRuntimeComposition>>

/**
 * M12-1-1: the titlebar entry forwards every reader to the view. The old
 * `(sessionID) => composition.trace(sessionID)` dropped `fromSeq`/`limit`, so
 * "load more" and the 2s poll reread page one forever.
 */
export function workbenchReaders(composition: RuntimeComposition) {
  return {
    traceFor: (sessionID: string, fromSeq?: number, limit?: number) =>
      composition.trace(sessionID, fromSeq, limit),
    eventsFor: (sessionID: string, onEvent: () => void, signal: AbortSignal) =>
      composition.events(sessionID, onEvent, signal),
    plansFor: (sessionIDs: string[], directory?: string) => composition.agentTasks(sessionIDs, 200, directory),
    planFor: (planId: string, directory?: string) =>
      composition.agentTask(planId, directory).catch(() => undefined),
    usageFor: async (sessionID: string) => {
      const [usage, projection] = await Promise.all([
        composition.usage(sessionID),
        composition.projection(sessionID, "sessionStats").catch(() => undefined),
      ])
      return {
        usage: usage.usage,
        stats: projection === undefined ? undefined : projectionUnit<SessionStats>(projection, "sessionStats"),
      }
    },
    approveFor: (
      planId: string,
      stepId: string,
      passed: boolean,
      detail: string,
      files?: Record<string, string>,
      directory?: string,
      attempts?: number,
    ) =>
      composition
        .approveTaskStep(planId, stepId, passed, detail, files, directory, attempts)
        .then(() => undefined),
    fileFor: (path: string, directory?: string) => composition.fileContent(path, directory),
  }
}

/**
 * AT-07 standalone entry: the task Dock only opens the topology when a product
 * plan has a delegated step. A real subagent family can exist without a plan,
 * so the titlebar exposes the same instance tree independently of the Dock.
 * It is hidden when the runtime has no agent instances for the session.
 */
export function AgentInstancesEntry(
  props: {
    sessionID?: string
    instances?: RuntimeAgentInstances
    /** Test/isolated mounts can supply the surrounding titlebar contexts. */
    language?: { t: (key: string, params?: Record<string, string | number>) => string }
    onOpenSession?: (sessionID: string) => void
    /** Render the workbench inline instead of as a titlebar popover. */
    embedded?: boolean
    /** Override the slow fallback poll of the live instance read (tests). */
    instancesPollMs?: number
  } = {},
) {
  const params = props.sessionID === undefined ? useParams() : undefined
  const navigate = props.onOpenSession === undefined ? useNavigate() : undefined
  const language = props.language ?? (useLanguage() as { t: (key: string, params?: Record<string, string | number>) => string })
  const sync = optionalSync()
  const composition = props.instances === undefined ? optionalRuntimeComposition() : undefined
  const readers = composition === undefined ? undefined : workbenchReaders(composition)
  const [instancesError, setInstancesError] = createSignal<string>()
  const sessionID = () => {
    if (props.sessionID !== undefined) return props.sessionID
    const id = params?.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  }
  const [tick, setTick] = createSignal(0)
  if (props.instances === undefined && composition !== undefined) {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      if (sessionID() === undefined) return
      setTick((value) => value + 1)
    }, props.instancesPollMs ?? INSTANCES_FALLBACK_POLL_MS)
    // A hidden tab skipped the poll above, so refresh once when it comes back
    // instead of showing a tree that is up to one interval stale.
    const refreshWhenVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      if (sessionID() === undefined) return
      setTick((value) => value + 1)
    }
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", refreshWhenVisible)
    onCleanup(() => {
      clearInterval(timer)
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", refreshWhenVisible)
    })
  }
  const [instances] = createResource(
    () => {
      if (props.instances !== undefined || composition === undefined) return undefined
      const id = sessionID()
      if (id === undefined) return undefined
      return { id, tick: tick() }
    },
    async (source) => {
      try {
        const value = await composition?.agentInstances(source.id)
        setInstancesError(undefined)
        return value
      } catch (error) {
        setInstancesError(error instanceof Error ? error.message : String(error))
        return undefined
      }
    },
  )
  // The entry refetches on a busy edge / fallback tick. Reading a resource
  // accessor directly in JSX re-suspends the app-wide <Suspense> boundary on
  // every refetch, which flashes the whole window. Mirror the value into a
  // plain signal and read that in render instead.
  const [instancesMirror, setInstancesMirror] = createSignal<RuntimeAgentInstances>()
  createEffect(() => {
    instances.state
    setInstancesMirror(untrack(instances))
  })
  const runtime = () => props.instances ?? instancesMirror()
  const count = createMemo(() => runtime()?.instances.length ?? 0)
  /**
   * Whether anything in the family may be doing work. The global
   * `session_status` map is kept current by the app-wide event stream, so an
   * idle↔busy edge of the session or of any known family member is the signal
   * that the instance tree may have changed. `undefined` means the titlebar is
   * mounted without a SyncProvider and only the fallback poll applies.
   */
  const familyBusy = createMemo(() => {
    const statuses = sync?.data.session_status
    if (statuses === undefined) return undefined
    const ids = new Set<string>()
    const current = sessionID()
    if (current !== undefined) ids.add(current)
    for (const instance of instancesMirror()?.instances ?? []) {
      if (instance.productSessionID !== undefined) ids.add(instance.productSessionID)
    }
    for (const id of ids) {
      const type = statuses[id]?.type
      if (type !== undefined && type !== "idle") return true
    }
    return false
  })
  // Edge-triggered refresh: a transition (not the first read) is when the
  // instance tree can have changed, so one immediate read replaces the ticks
  // the old 2s timer used to spend on idle sessions.
  createEffect(
    on(familyBusy, (busy, previous) => {
      if (props.instances !== undefined || composition === undefined) return
      if (previous === undefined || busy === previous) return
      setTick((value) => value + 1)
    }),
  )
  const sessionTitle = (id: string) => {
    const info = sync?.session.get(id)
    return info ? (info.title ?? id) : undefined
  }
  return (
    <AgentInstancesEntryView
      instances={runtime()}
      sessionID={sessionID()}
      count={count()}
      embedded={props.embedded}
      label={language.t("task.topology.entry")}
      title={language.t("task.topology.title")}
      t={language.t}
      sessionTitle={sessionTitle}
      onOpenSession={props.onOpenSession ?? ((id) => navigate?.(`/make/${id}`))}
      traceFor={readers?.traceFor}
      eventsFor={readers?.eventsFor}
      plansFor={readers?.plansFor}
      planFor={readers?.planFor}
      usageFor={readers?.usageFor}
      approveFor={readers?.approveFor}
      fileFor={readers?.fileFor}
      loadError={instancesError()}
      onRetryLoad={() => setTick((value) => value + 1)}
    />
  )
}
