import { Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Popover } from "@opencode-ai/ui/popover"
import JSZip from "jszip"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import type { AgentTaskList } from "@/context/agent-task"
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
  ) => Promise<void>
  /** Cursor polling interval while the Timeline tab is visible. */
  timelinePollMs?: number
  /** Live SSE trigger for the Timeline; durable trace polling remains the fallback. */
  eventsFor?: (sessionID: string, onEvent: () => void, signal: AbortSignal) => Promise<void>
  /** Download read for result files; absent in isolated mounts. */
  fileFor?: (path: string, directory?: string) => Promise<RuntimeFileContent>
  /** Render the workbench panel inline (right side panel) instead of a titlebar popover. */
  embedded?: boolean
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
  const workspaceDirectory = () =>
    props.instances?.instances.find((candidate) => candidate.delegationDepth === 0)?.cwd ??
    props.instances?.instances[0]?.cwd
  const models = optionalModels()
  const modelCost = (instance: RuntimeAgentInstance) =>
    instance.provider === undefined || instance.model === undefined
      ? undefined
      : models?.find({ providerID: instance.provider, modelID: instance.model })?.cost
  const [trace, traceResource] = createResource(
    () => {
      if (mergeAgents()) {
        const list = props.instances?.instances ?? []
        if (props.traceFor === undefined || list.length === 0) return undefined
        return { merged: true as const, sessions: list.map((instance) => ({ instanceID: instance.id, sessionID: traceSessionID(instance) })) }
      }
      const instance = selected()
      if (instance === undefined || props.traceFor === undefined) return undefined
      return { merged: false as const, instanceID: instance.id, sessionID: traceSessionID(instance) }
    },
    async (source) => {
      if (source.merged) {
        const pages = await Promise.all(
          source.sessions.map(async (session) => ({
            session,
            page: await props.traceFor?.(session.sessionID).catch(() => undefined),
          })),
        )
        const events = pages
          .flatMap(({ session, page }) =>
            (page?.events ?? []).map((event) => ({ ...event, agentID: session.instanceID })),
          )
          .sort((left, right) => (left.time ?? 0) - (right.time ?? 0) || (left.seq ?? 0) - (right.seq ?? 0))
        return {
          sessionID: "family",
          dshSessionID: "family",
          fromSeq: 0,
          limit: 0,
          events,
          messages: [],
          trace: { turns: [], toolCalls: [] },
          nextFromSeq: 0,
          hasMore: false,
        } satisfies RuntimeTrace
      }
      return props.traceFor?.(source.sessionID)
    },
  )
  createEffect(() => {
    if (!shown() || tab() !== "timeline" || !mergeAgents()) return
    const timer = setInterval(() => void traceResource.refetch(), props.timelinePollMs ?? 2000)
    onCleanup(() => clearInterval(timer))
  })
  createEffect(() => {
    if (!shown() || tab() !== "timeline" || !mergeAgents() || props.eventsFor === undefined) return
    const list = props.instances?.instances ?? []
    if (list.length === 0) return
    const controllers = list.map(() => new AbortController())
    let inFlight = false
    const refresh = () => {
      if (inFlight) return
      inFlight = true
      void Promise.resolve(traceResource.refetch()).finally(() => {
        inFlight = false
      })
    }
    list.forEach((instance, index) => {
      void props.eventsFor?.(traceSessionID(instance), refresh, controllers[index]!.signal).catch(() => undefined)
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
  const [plans, plansResource] = createResource(
    () => {
      const instance = selected()
      if (instance === undefined || props.plansFor === undefined) return undefined
      const sessionIDs = [props.sessionID, instance.productSessionID].filter(
        (sessionID): sessionID is string => sessionID !== undefined,
      )
      return sessionIDs.length === 0
        ? undefined
        : { instanceID: instance.id, sessionIDs, directory: workspaceDirectory() }
    },
    async (source) => props.plansFor?.(source.sessionIDs, source.directory),
  )
  const [usage] = createResource(
    () => {
      const instance = selected()
      if (instance === undefined || props.usageFor === undefined) return undefined
      return { instanceID: instance.id, sessionID: dshSessionID(instance) }
    },
    async (source) => props.usageFor?.(source.sessionID),
  )
  const [familyUsage] = createResource(
    () => {
      const list = props.instances?.instances
      if (list === undefined || props.usageFor === undefined || selected() === undefined) return undefined
      return list.map((instance) => ({ instanceID: instance.id, sessionID: dshSessionID(instance) }))
    },
    async (source) => {
      const list = props.instances?.instances ?? []
      const entries: Array<AgentUsageEntry | undefined> = await Promise.all(
        source.map(async (item): Promise<AgentUsageEntry | undefined> => {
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
  createEffect(() => {
    const page = trace()
    setExtraEvents([])
    setTimelineNext(page?.nextFromSeq ?? 0)
    setTimelineHasMore(page?.hasMore ?? false)
    setTimelineError(undefined)
  })
  const timelineEvents = () => [...(trace()?.events ?? []), ...extraEvents()]
  const appendTimelineEvents = (incoming: RuntimeTraceEvent[]) => {
    setExtraEvents((previous) => {
      const seen = new Set<number>()
      for (const event of [...(trace()?.events ?? []), ...previous]) {
        if (event.seq !== undefined) seen.add(event.seq)
      }
      return [
        ...previous,
        ...incoming.filter((event) => event.seq === undefined || !seen.has(event.seq)),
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
    try {
      const page = await props.traceFor(traceSessionID(instance), timelineNext(), 500)
      appendTimelineEvents(page.events)
      setTimelineNext(page.nextFromSeq)
      setTimelineHasMore(page.hasMore)
    } catch (error) {
      setTimelineError(String(error))
    } finally {
      setTimelineLoading(false)
    }
  }
  const versionsOf = async (files: string[]) => {
    const fileFor = props.fileFor
    if (fileFor === undefined || files.length === 0) return undefined
    return Object.fromEntries(
      await Promise.all(
        files.map(async (path) => {
          const content = await fileFor(path, workspaceDirectory())
          return [path, await contentVersion(content.content, content.encoding)] as const
        }),
      ),
    )
  }
  const approve = async (planId: string, stepId: string, passed: boolean, detail: string) => {
    if (props.approveFor === undefined) return
    setApproving(stepId)
    setApproveError(undefined)
    try {
      const plan = plans()?.items.find((candidate) => candidate.planId === planId)
      const step = plan?.steps.find((candidate) => candidate.stepId === stepId)
      const files = step === undefined ? [] : resultFiles(step.result)
      const versions = await versionsOf(files)
      if (versions !== undefined) setCurrentVersions((previous) => ({ ...previous, ...versions }))
      await props.approveFor(planId, stepId, passed, detail, versions, workspaceDirectory())
      await plansResource.refetch()
    } catch (error) {
      setApproveError(String(error))
    } finally {
      setApproving(undefined)
    }
  }
  const download = async (path: string) => {
    if (props.fileFor === undefined) return
    setDownloading(path)
    setDownloadError(undefined)
    try {
      const file = await props.fileFor(path, workspaceDirectory())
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
      setDownloadError(String(error))
    } finally {
      setDownloading(undefined)
    }
  }
  const previewFile = async (path: string) => {
    if (props.fileFor === undefined) return
    setPreviewing(path)
    setPreviewError(undefined)
    try {
      const file = await props.fileFor(path, workspaceDirectory())
      const kind = previewKind(path)
      if (kind === undefined) return
      setPreview({
        path,
        kind,
        content: file.content,
        ...(file.encoding === undefined ? {} : { encoding: file.encoding }),
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
      })
    } catch (error) {
      setPreviewError(String(error))
    } finally {
      setPreviewing(undefined)
    }
  }
  const downloadAll = async (files: string[], title: string, manifest?: DeliverableManifest) => {
    if (props.fileFor === undefined || files.length === 0) return
    setDownloadingAll(true)
    setDownloadError(undefined)
    try {
      const zip = new JSZip()
      for (const path of files) {
        const file = await props.fileFor(path, workspaceDirectory())
        const bytes =
          file.type === "binary" || file.encoding === "base64"
            ? Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0))
            : new TextEncoder().encode(file.content)
        zip.file(path, bytes)
      }
      if (manifest !== undefined) zip.file("manifest.json", JSON.stringify(manifest, null, 2))
      const blob = await zip.generateAsync({ type: "blob" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `${title.replace(/[^a-zA-Z0-9._-]+/g, "-") || "deliverables"}.zip`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setDownloadError(String(error))
    } finally {
      setDownloadingAll(false)
    }
  }
  const checkUi = async (files: string[]) => {
    const fileFor = props.fileFor
    const htmlFiles = files.filter((file) => previewKind(file) === "html")
    if (fileFor === undefined || htmlFiles.length === 0) return
    setCheckingUi(true)
    setUiCheckError(undefined)
    try {
      const results = await Promise.all(
        htmlFiles.map(async (path) => {
          const content = (await fileFor(path, workspaceDirectory())).content
          const [staticResult, renderResult] = await Promise.all([
            Promise.resolve(checkHtmlDeliverable(path, content)),
            renderHtmlChecks(path, content),
          ])
          return { path, checks: [...staticResult.checks, ...renderResult.checks] }
        }),
      )
      setUiChecks(results)
    } catch (error) {
      setUiCheckError(String(error))
    } finally {
      setCheckingUi(false)
    }
  }
  const checkVersions = async (files: string[]) => {
    setCheckingVersions(true)
    setVersionError(undefined)
    try {
      const versions = await versionsOf(files)
      if (versions !== undefined) setCurrentVersions((previous) => ({ ...previous, ...versions }))
    } catch (error) {
      setVersionError(String(error))
    } finally {
      setCheckingVersions(false)
    }
  }
  createEffect(() => {
    const instance = selected()
    const traceFor = props.traceFor
    if (!shown() || tab() !== "timeline" || mergeAgents() || instance === undefined || traceFor === undefined) return
    const sessionID = traceSessionID(instance)
    let inFlight = false
    const refresh = () => {
      if (inFlight || timelineLoading() || !shown() || tab() !== "timeline" || selected()?.id !== instance.id) return
      inFlight = true
      void traceFor(sessionID, timelineNext(), 500)
        .then((page) => {
          if (selected()?.id !== instance.id) return
          appendTimelineEvents(page.events)
          setTimelineNext(page.nextFromSeq)
          setTimelineHasMore(page.hasMore)
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }
    const controller = new AbortController()
    if (props.eventsFor !== undefined) {
      void props.eventsFor(sessionID, refresh, controller.signal).catch(() => undefined)
    }
    const timer = setInterval(refresh, props.timelinePollMs ?? 2000)
    onCleanup(() => {
      controller.abort()
      clearInterval(timer)
    })
  })
  const panel = () => (
    <div
      data-agent-instances-panel
          style={{
            background: "#fff",
            "border-radius": "12px",
            "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
            padding: "8px 10px",
          }}
        >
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
                <div data-agent-inspector-tabs role="tablist" style={{ "margin-top": "8px", display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    role="tab"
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
                    aria-selected={tab() === "usage"}
                    data-agent-inspector-tab="usage"
                    onClick={() => selectTab("usage")}
                    style={{ "font-size": "11px", cursor: "pointer" }}
                  >
                    {t("task.tabs.usage")}
                  </button>
                </div>
                <div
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
                    trace={trace()}
                    plans={plans()?.items}
                    loading={trace.loading}
                    error={trace.error === undefined ? undefined : String(trace.error)}
                    t={props.t}
                    onClose={() => setSelected(undefined)}
                  />
                </Show>
                <Show when={tab() === "timeline"}>
                  <AgentTimeline
                    trace={trace()}
                    events={timelineEvents()}
                    planEvents={planTimelineEvents(plans()?.items ?? [], props.instances?.instances ?? [])}
                    instances={props.instances?.instances}
                    selectedInstanceID={selected()?.id}
                    onSelectInstance={(next) => {
                      setSelected(next)
                      setShown(true)
                    }}
                    mergeAgents={mergeAgents()}
                    onToggleMergeAgents={() => setMergeAgents((previous) => !previous)}
                    hasMore={mergeAgents() ? false : timelineHasMore()}
                    loadingMore={timelineLoading()}
                    onLoadMore={props.traceFor === undefined || mergeAgents() ? undefined : loadMore}
                    loadMoreError={timelineError()}
                    loading={trace.loading}
                    error={trace.error === undefined ? undefined : String(trace.error)}
                    t={props.t}
                  />
                </Show>
                <Show when={tab() === "dag"}>
                  <AgentDag
                    plans={plans()?.items}
                    planId={selectedPlanID()}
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
                    plans={plans()?.items}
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
                    plans={plans()?.items}
                    startedAt={instance().startedAt}
                    finishedAt={instance().running === true ? undefined : instance().finishedAt}
                    firstEventAt={trace()?.events[0]?.time}
                    reasoningTokens={reasoningTokensFromTrace(trace())}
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
  } = {},
) {
  const params = props.sessionID === undefined ? useParams() : undefined
  const navigate = props.onOpenSession === undefined ? useNavigate() : undefined
  const language = props.language ?? (useLanguage() as { t: (key: string, params?: Record<string, string | number>) => string })
  const sync = optionalSync()
  const composition = props.instances === undefined ? optionalRuntimeComposition() : undefined
  const sessionID = () => {
    if (props.sessionID !== undefined) return props.sessionID
    const id = params?.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  }
  const [tick, setTick] = createSignal(0)
  if (props.instances === undefined && composition !== undefined) {
    const timer = setInterval(() => setTick((value) => value + 1), 2000)
    onCleanup(() => clearInterval(timer))
  }
  const [instances] = createResource(
    () => {
      if (props.instances !== undefined || composition === undefined) return undefined
      const id = sessionID()
      if (id === undefined) return undefined
      return { id, tick: tick() }
    },
    async (source) => composition?.agentInstances(source.id).catch(() => undefined),
  )
  const runtime = () => props.instances ?? instances()
  const count = createMemo(() => runtime()?.instances.length ?? 0)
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
      traceFor={composition === undefined ? undefined : (sessionID) => composition.trace(sessionID)}
      eventsFor={
        composition === undefined
          ? undefined
          : (sessionID, onEvent, signal) => composition.events(sessionID, onEvent, signal)
      }
      plansFor={
        composition === undefined
          ? undefined
          : (sessionIDs, directory) => composition.agentTasks(sessionIDs, 200, directory)
      }
      usageFor={
        composition === undefined
          ? undefined
          : async (sessionID) => {
              const [usage, projection] = await Promise.all([
                composition.usage(sessionID),
                composition.projection(sessionID, "sessionStats").catch(() => undefined),
              ])
              return {
                usage: usage.usage,
                stats:
                  projection === undefined
                    ? undefined
                    : projectionUnit<SessionStats>(projection, "sessionStats"),
              }
            }
      }
      approveFor={
        composition === undefined
          ? undefined
          : (planId, stepId, passed, detail, files, directory) =>
              composition.approveTaskStep(planId, stepId, passed, detail, files, directory).then(() => undefined)
      }
      fileFor={
        composition === undefined
          ? undefined
          : (path, directory) => composition.fileContent(path, directory)
      }
    />
  )
}
