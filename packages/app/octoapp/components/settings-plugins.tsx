import { Button } from "@opencode-ai/ui/button"
import { Switch } from "@opencode-ai/ui/switch"
import { Markdown } from "@opencode-ai/ui/markdown"
import { showToast } from "@opencode-ai/ui/toast"
import { formatPublishDate, isPrereleaseVersion, pluginInstallFailure } from "@/utils/plugin-install-failure"
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  Suspense,
  untrack,
  type Component,
} from "solid-js"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useProjectDir } from "@/hooks/use-project-dir"
import {
  localizedText,
  useRuntimeComposition,
  type RuntimeMarketDetail,
  type RuntimeMarketEntry,
  type RuntimeMarketIndex,
  type RuntimeMarketSearchResult,
  type RuntimeMarketVersion,
  type RuntimePluginBundle,
  type RuntimePluginChangeResult,
  type RuntimePluginInfo,
  type RuntimePluginInspection,
  type RuntimePluginInstallLog,
  type RuntimePluginInstallState,
  type RuntimePluginUpdateResult,
  type RuntimePluginVersionList,
} from "@/utils/runtime-composition"
import { SettingsList } from "./settings-list"
import { PluginConfigPanel } from "./plugin-config-panel"
import { clearPluginInstallIntent, pluginInstallIntent } from "@/utils/plugin-install-intent"
import {
  getPluginInstallState,
  setPluginInstallState,
  updatePluginInstallState,
  type PluginInstallPhase,
  type PluginInstallState,
} from "@/utils/plugin-install-state"
import {
  isPluginInspectionCurrent,
  pluginInspectionIdentity,
  type PluginInspectionSource,
} from "@/utils/plugin-inspection"

/**
 * Octo's own runtime rows are required for the product to work. The native
 * plugin manager can toggle any row it can address, so the product layer keeps
 * these read-only while leaving third-party rows and ordinary DSH rows alone.
 */
const REQUIRED_MODULES = new Set([
  "@octo-agent-ai/dsh-runtime-plugin",
  "@octo-agent-ai/dsh-model-bridge-plugin",
  "@octo-agent-ai/dsh-tool-bridge-plugin",
  "@octo-agent-ai/dsh-mcp-bridge-plugin",
  "@octo-agent-ai/dsh-agent-presets-plugin",
  "@octo-agent-ai/dsh-agent-persona-plugin",
  "@octo-agent-ai/dsh-agent-tools-plugin",
  "@deepseek-ai/dsh-api-session-controller",
  "@deepseek-ai/dsh-api-workspace-controller",
  "@deepseek-ai/dsh-session-stats",
  "@deepseek-ai/dsh-session-turn-outline",
  "@deepseek-ai/dsh-session-log-export",
  "@deepseek-ai/dsh-workspace-changes",
  "@deepseek-ai/dsh-api-settings-controller",
  "@deepseek-ai/dsh-plugin-market/tools",
])
const REQUIRED_ENTRY_SUFFIXES = new Set([
  "preset-octo-passthrough",
  "agent-preset-registry",
  "tool-plugin-market",
  "settings-controller",
])

function isRequiredPlugin(plugin: RuntimePluginInfo) {
  if (REQUIRED_MODULES.has(plugin.moduleName)) return true
  const suffix = plugin.entryId.split(":").at(-1) ?? plugin.entryId
  return REQUIRED_ENTRY_SUFFIXES.has(suffix)
}

function redactLog(text: string) {
  return text
    .replace(/(authorization:\s*)(\S+)/gi, "$1[redacted]")
    .replace(/(_authToken=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(\/\/[^:\s]+:)[^@\s]+@/g, "$1[redacted]@")
    .replace(/((?:token|password|secret)[^:=\s]*\s*[:=]\s*)[^\s"']+/gi, "$1[redacted]")
}

function defaultMarketVersion(entry: RuntimeMarketEntry) {
  return (
    entry.versions.find((version) => version.version === entry.defaultVersion) ??
    entry.versions.find((version) => version.compatibility.compatible) ??
    entry.versions[0]
  )
}

function compatibleMarketVersion(entry: RuntimeMarketEntry) {
  return (
    entry.versions.find((version) => version.version === entry.defaultVersion && version.compatibility.compatible) ??
    entry.versions.find((version) => version.compatibility.compatible)
  )
}

/** The registries DSH's plugin manager asks, in order. */
type RuntimeRegistries = { registry: string | null; fallbackRegistries: string[]; resolved: string | null }

/** The install source the user chose last time: `auto`, `pnpm`, `custom`, or a registry URL. */
const REGISTRY_CHOICE_KEY = "octo.plugins.registry"
function readRegistryChoice(): string {
  try {
    return localStorage.getItem(REGISTRY_CHOICE_KEY) ?? "auto"
  } catch {
    return "auto"
  }
}
function saveRegistryChoice(choice: string) {
  try {
    localStorage.setItem(REGISTRY_CHOICE_KEY, choice)
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this page only.
  }
}

const smallButton =
  "rounded-[4px]! border-0! bg-[#F3F3F3]! font-normal! text-[#191919]! shadow-none! hover:bg-[#E8E8E8]!"
const card = "flex flex-col gap-2 rounded-lg bg-[rgba(0,0,0,0.03)] px-4 py-3"

/**
 * The app root wraps everything in one `<Suspense>` whose fallback is the
 * full-window Splash (octo.tsx). A resource created during render registers
 * with the nearest boundary even when only its `.latest` value is read, so
 * without a boundary of its own this panel sent the whole window — the session
 * behind the settings dialog included — back to the Splash whenever it loaded
 * its lists. This local boundary keeps that loading state inside the panel.
 */
export const SettingsPlugins: Component<{ initialTab?: "installed" | "discover" }> = (props) => {
  const language = useLanguage()
  return (
    <Suspense
      fallback={
        <div data-plugins-loading class="py-6 text-center text-12-regular text-text-weak">
          {language.t("common.loading.ellipsis")}
        </div>
      }
    >
      <PluginSettings initialTab={props.initialTab} />
    </Suspense>
  )
}

const PluginSettings: Component<{ initialTab?: "installed" | "discover" }> = (props) => {
  const language = useLanguage()
  const platform = usePlatform()
  const projectDir = useProjectDir()
  const runtime = useRuntimeComposition()

  const [tab, setTab] = createSignal<"installed" | "discover">(props.initialTab ?? "installed")
  const [busy, setBusy] = createSignal<string | undefined>()
  const [restartRequired, setRestartRequired] = createSignal(false)
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())
  /** The plugin row whose configuration panel is open; one at a time. */
  const [configEntry, setConfigEntry] = createSignal<string | undefined>()
  const toggleConfig = (entryId: string) => setConfigEntry((current) => (current === entryId ? undefined : entryId))
  const [pendingRemove, setPendingRemove] = createSignal<string | undefined>()
  const [pendingUpdate, setPendingUpdate] = createSignal<{
    bundle: RuntimePluginBundle
    versions: RuntimePluginVersionList
  }>()

  const [installRequestId, setInstallRequestId] = createSignal<string | undefined>()
  const [installPhase, setInstallPhase] = createSignal<PluginInstallPhase>("idle")
  const [installLogs, setInstallLogs] = createSignal("")
  const [installResult, setInstallResult] = createSignal<RuntimePluginChangeResult | undefined>()
  const [installError, setInstallError] = createSignal<string | undefined>()
  const [installPending, setInstallPending] = createSignal(false)

  const [manualOpen, setManualOpen] = createSignal(false)
  const [manualSpec, setManualSpec] = createSignal("")
  const [manualRegistry, setManualRegistry] = createSignal("")
  const [manualSource, setManualSource] = createSignal<PluginInspectionSource>("manual")

  createEffect(() => {
    const intent = pluginInstallIntent()
    if (!intent) return
    setManualOpen(true)
    setManualSpec(intent.spec)
    // A market result names the registry to ask; keep it as the typed source.
    setManualRegistry(intent.registry ?? "")
    setRegistryChoice(intent.registry ? "custom" : readRegistryChoice())
    setManualSource("conversation")
    clearPluginInstallIntent()
    void inspectSpec(intent.spec, intent.registry ?? null, "conversation")
  })
  const [inspection, setInspection] = createSignal<{
    spec: string
    registry?: string | null
    source: PluginInspectionSource
    directory: string
    identity: string
    result: RuntimePluginInspection
  }>()
  const [inspectPending, setInspectPending] = createSignal(false)

  let inspectGeneration = 0
  const invalidateInspection = () => {
    inspectGeneration += 1
    setInspection(undefined)
    setInspectPending(false)
  }

  const [selectedIndex, setSelectedIndex] = createSignal<RuntimeMarketIndex | undefined>()
  const [newIndex, setNewIndex] = createSignal("")
  const [searchText, setSearchText] = createSignal("")
  const [searchResult, setSearchResult] = createSignal<RuntimeMarketSearchResult | undefined>()
  const [searching, setSearching] = createSignal(false)
  const [selectedEntry, setSelectedEntry] = createSignal<RuntimeMarketEntry | undefined>()
  const [detail, setDetail] = createSignal<RuntimeMarketDetail | undefined>()
  const [detailPending, setDetailPending] = createSignal(false)

  // Discover filters (DSH's search takes them all at once).
  const [marketCategory, setMarketCategory] = createSignal<string | undefined>()
  const [marketLabels, setMarketLabels] = createSignal<string[]>([])
  const [marketSort, setMarketSort] = createSignal<"relevance" | "index" | "published-desc" | "published-asc" | string>("relevance")
  /** The spec and options of the last install, so a failure can be retried with one change. */
  const [lastInstall, setLastInstall] = createSignal<{ spec: string; options: Record<string, unknown> }>()
  /** Where installs start: the fastest public registry, pnpm's own, a mirror, or a typed address. */
  const [registryChoice, setRegistryChoice] = createSignal(readRegistryChoice())
  const [probe, setProbe] = createSignal<{ registry: string | null } | undefined>()

  const [bundles, { refetch: refetchBundles }] = createResource(
    () => projectDir(),
    async (directory) => {
      if (!directory) return { bundles: [] as RuntimePluginBundle[] }
      return (await runtime.plugins("list-bundles", {}, directory)) as { bundles: RuntimePluginBundle[] }
    },
  )
  const [plugins, { refetch: refetchPlugins }] = createResource(
    () => projectDir(),
    async (directory) => {
      if (!directory) return { plugins: [] as RuntimePluginInfo[] }
      return (await runtime.plugins("list-plugins", {}, directory)) as { plugins: RuntimePluginInfo[] }
    },
  )
  const [indexes, { refetch: refetchIndexes }] = createResource(
    () => projectDir(),
    async (directory) => {
      if (!directory) return { indexes: [] as RuntimeMarketIndex[] }
      return (await runtime.plugins("market-list-indexes", {}, directory)) as { indexes: RuntimeMarketIndex[] }
    },
  )
  const [registries] = createResource(
    () => projectDir(),
    async (directory) => (await runtime.plugins("registries", {}, directory)) as { registries: RuntimeRegistries },
  )
  // The public registry probe only matters until the user picks a source themselves.
  createEffect(() => {
    if (registryChoice() !== "auto" || probe() || !projectDir()) return
    void runtime
      .plugins("registries-probe", {}, projectDir())
      .then((result) => setProbe(result as { registry: string | null }))
      .catch(() => setProbe({ registry: null }))
  })
  // Never read a resource accessor in JSX: the app-wide <Suspense> boundary
  // (octo.tsx's Splash) tracks it and, with no boundary of its own in the
  // settings dialog, blanks the whole window — the session behind the dialog
  // flashed white whenever this panel mounted or switched tabs. `.latest` holds
  // the last loaded value without suspending (undefined until the first load).
  const registryList = () => registries.latest?.registries
  const mirrorRegistry = () => registryList()?.fallbackRegistries.find((url) => url.includes("npmmirror"))
  const registryHost = (url: string) => {
    try {
      return new URL(url).host
    } catch {
      return url
    }
  }
  const selectedRegistry = () => {
    const choice = registryChoice()
    if (choice === "auto") return probe()?.registry ?? undefined
    if (choice === "pnpm") return undefined
    if (choice === "custom") return manualRegistry().trim() || undefined
    return choice
  }

  const bundleList = createMemo(() => bundles.latest?.bundles ?? [])
  const pluginList = createMemo(() => plugins.latest?.plugins ?? [])
  const indexList = createMemo(() => indexes.latest?.indexes ?? [])
  const pluginByEntryId = createMemo(() => new Map(pluginList().map((plugin) => [plugin.entryId, plugin])))
  const requiredPlugins = createMemo(() => pluginList().filter(isRequiredPlugin))
  const coveredEntryIds = createMemo(() => {
    const ids = new Set<string>()
    for (const bundle of bundleList()) {
      for (const row of bundle.rows) {
        if (row.entryId) ids.add(row.entryId)
      }
    }
    return ids
  })
  const otherPlugins = createMemo(() =>
    pluginList().filter((plugin) => !coveredEntryIds().has(plugin.entryId) && !isRequiredPlugin(plugin)),
  )
  const detailMarkdown = createMemo(() => {
    const current = detail()
    return current?.status === "found" ? current.markdown : undefined
  })
  const acceptedInspection = createMemo(() => {
    const current = inspection()
    if (!current || current.result.status !== "accepted") return undefined
    return current.result
  })
  const inspectionRefusal = createMemo(() => {
    const current = inspection()
    if (!current || current.result.status !== "refused") return ""
    return `${current.result.problem}: ${current.result.reason}`
  })
  const listedVersions = createMemo(() => {
    const current = pendingUpdate()
    if (!current || current.versions.status !== "listed") return undefined
    return current.versions
  })
  const versionsRefusal = createMemo(() => {
    const current = pendingUpdate()
    if (!current || current.versions.status !== "refused") return ""
    return current.versions.reason
  })

  const refreshAll = async () => {
    await Promise.all([refetchBundles(), refetchPlugins(), refetchIndexes()])
  }

  const showFailure = (error: unknown) => {
    showToast({
      variant: "error",
      icon: "circle-x",
      title: language.t("settings.plugins.toast.failed.title"),
      description: redactLog(error instanceof Error ? error.message : String(error)),
    })
  }

  const showChangeResult = (result: RuntimePluginChangeResult | undefined) => {
    if (!result) return
    if (result.application === "restart-required") setRestartRequired(true)
    if (result.error) {
      showToast({
        variant: "error",
        icon: "circle-x",
        title: language.t("settings.plugins.toast.failed.title"),
        description: `${result.error.code}${result.error.diagnostic ? `: ${result.error.diagnostic}` : ""}`,
      })
      return
    }
    if (result.application === "cancelled") {
      showToast({ title: language.t("settings.plugins.toast.cancelled.title") })
      return
    }
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t("settings.plugins.toast.saved.title"),
    })
  }

  const toggleBundle = async (bundle: RuntimePluginBundle) => {
    if (busy()) return
    setBusy(`bundle:${bundle.name}`)
    try {
      const result = (await runtime.plugins(
        "set-bundle-enabled",
        { name: bundle.name, enabled: !bundle.enabled },
        projectDir(),
      )) as RuntimePluginChangeResult
      showChangeResult(result)
      await refreshAll()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const togglePlugin = async (plugin: RuntimePluginInfo) => {
    if (busy() || isRequiredPlugin(plugin) || plugin.readOnlyReason) return
    setBusy(`plugin:${plugin.entryId}`)
    try {
      const result = (await runtime.plugins(
        "set-plugin-enabled",
        { id: plugin.entryId, enabled: !plugin.enabled },
        projectDir(),
      )) as RuntimePluginChangeResult
      showChangeResult(result)
      await refreshAll()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const removeBundle = async (bundle: RuntimePluginBundle) => {
    setPendingRemove(undefined)
    setBusy(`remove:${bundle.name}`)
    try {
      const result = (await runtime.plugins("remove", { name: bundle.name }, projectDir())) as RuntimePluginChangeResult
      showChangeResult(result)
      await refreshAll()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const checkUpdate = async (bundle: RuntimePluginBundle) => {
    if (busy()) return
    if (bundle.update !== "registry") {
      showToast({ title: language.t("settings.plugins.versions.gitNote") })
      return
    }
    setBusy(`versions:${bundle.name}`)
    try {
      const versions = (await runtime.plugins(
        "list-versions",
        { name: bundle.name },
        projectDir(),
      )) as RuntimePluginVersionList
      setPendingUpdate({ bundle, versions })
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const updateBundle = async (bundle: RuntimePluginBundle, version: string) => {
    setPendingUpdate(undefined)
    setBusy(`update:${bundle.name}`)
    try {
      const result = (await runtime.plugins(
        "update",
        { name: bundle.name, version },
        projectDir(),
      )) as RuntimePluginUpdateResult
      showChangeResult(result.result)
      if (result.restore) showChangeResult(result.restore)
      await refreshAll()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const startInstall = async (
    spec: string,
    options: { registry?: string | null; expected?: { name: string; version: string }; approvedBuilds?: string[] } = {},
  ) => {
    if (installPending()) return
    const directory = projectDir()
    if (!directory) return
    setLastInstall({ spec, options })
    const requestId =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `install-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const initialState: PluginInstallState = {
      directory,
      requestId,
      spec,
      ...(options.registry === undefined ? {} : { registry: options.registry }),
      ...(options.expected === undefined ? {} : { expected: options.expected }),
      phase: "installing",
      pending: true,
      logs: "",
    }
    setPluginInstallState(directory, initialState)
    setInstallRequestId(requestId)
    setInstallPhase("installing")
    setInstallLogs("")
    setInstallResult(undefined)
    setInstallError(undefined)
    setInstallPending(true)
    invalidateInspection()
    try {
      const result = (await runtime.plugins(
        "install",
        { spec, requestId, enabled: true, ...options },
        directory,
      )) as RuntimePluginChangeResult
      const error = result.error
        ? `${result.error.code}${result.error.diagnostic ? `: ${redactLog(result.error.diagnostic)}` : ""}`
        : undefined
      const phase = result.application === "failed" ? "error" : "done"
      setInstallResult(result)
      setInstallPhase(phase)
      updatePluginInstallState(directory, {
        phase,
        pending: false,
        result,
        ...(error === undefined ? {} : { error }),
      })
      if (result.application === "restart-required") setRestartRequired(true)
      if (error) setInstallError(error)
      if (result.application !== "failed" && result.application !== "cancelled") {
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("settings.plugins.toast.installed.title"),
        })
      }
      await refreshAll()
    } catch (error) {
      const message = redactLog(error instanceof Error ? error.message : String(error))
      setInstallError(message)
      // The install call may have lost its response. Ask the native manager
      // whether the request is still active before declaring a failure.
      await recoverInstall({ ...initialState, error: message }, true)
      showFailure(error)
    } finally {
      setInstallPending(false)
    }
  }

  const cancelInstall = async () => {
    const requestId = installRequestId()
    const directory = projectDir()
    if (!requestId || !installPending() || !directory) return
    setInstallPhase("cancelling")
    updatePluginInstallState(directory, { phase: "cancelling" })
    try {
      const result = (await runtime.plugins("cancel-install", { requestId }, directory)) as {
        status: "cancelled" | "too-late" | "not-running"
      }
      if (result.status === "too-late") {
        setInstallPhase("applying")
        updatePluginInstallState(directory, { phase: "applying" })
        showToast({ title: language.t("settings.plugins.toast.cancelTooLate.title") })
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const applyInstallState = (state: PluginInstallState) => {
    setInstallRequestId(state.requestId)
    setInstallPhase(state.phase)
    setInstallLogs(state.logs)
    setInstallResult(state.result)
    setInstallError(state.error)
    setInstallPending(state.pending)
    if (state.result?.application === "restart-required") setRestartRequired(true)
  }

  const installTarget = () => {
    const directory = projectDir()
    return directory ? getPluginInstallState(directory) : undefined
  }

  const recoverInstall = async (state: PluginInstallState, force = false) => {
    applyInstallState(state)
    if (!state.pending && !force) return
    const directory = state.directory
    try {
      const result = (await runtime.plugins(
        "wait-install",
        { requestId: state.requestId },
        directory,
      )) as RuntimePluginChangeResult | null
      if (result) {
        const error = result.error
          ? `${result.error.code}${result.error.diagnostic ? `: ${redactLog(result.error.diagnostic)}` : ""}`
          : undefined
        const phase = result.application === "failed" ? "error" : "done"
        setInstallResult(result)
        setInstallPhase(phase)
        setInstallPending(false)
        updatePluginInstallState(directory, {
          phase,
          pending: false,
          result,
          ...(error === undefined ? {} : { error }),
        })
        if (result.application === "restart-required") setRestartRequired(true)
        if (error) setInstallError(error)
        await refreshAll()
        return
      }
      // Completed results are not retained. Re-read the profile instead of
      // inferring success or cancellation.
      setInstallPhase("unknown")
      setInstallPending(false)
      updatePluginInstallState(directory, { phase: "unknown", pending: false })
      await refreshAll()
    } catch (error) {
      setInstallPhase("unknown")
      setInstallPending(false)
      updatePluginInstallState(directory, { phase: "unknown", pending: false })
      showFailure(error)
    }
  }

  createEffect(
    on(
      () => projectDir(),
      (directory) => {
        if (!directory) return
        const state = getPluginInstallState(directory)
        if (!state) return
        void recoverInstall(state)
      },
    ),
  )

  const inspectSpec = async (
    spec: string,
    registry?: string | null,
    source: PluginInspectionSource = "manual",
    sourceRef?: string,
  ) => {
    const trimmed = spec.trim()
    const directory = projectDir()
    if (!trimmed || !directory) {
      invalidateInspection()
      return
    }
    const current = ++inspectGeneration
    const identity = pluginInspectionIdentity({ directory, source, spec: trimmed, registry, sourceRef })
    setInspectPending(true)
    setInspection(undefined)
    try {
      const result = (await runtime.plugins(
        "inspect",
        { spec: trimmed, ...(registry === undefined ? {} : { registry }) },
        directory,
      )) as RuntimePluginInspection
      if (current !== inspectGeneration) return
      setInspection({ spec: trimmed, registry, source, directory, identity, result })
    } catch (error) {
      if (current !== inspectGeneration) return
      showFailure(error)
    } finally {
      if (current === inspectGeneration) setInspectPending(false)
    }
  }

  const currentInspectionIdentity = (source: PluginInspectionSource) => {
    const directory = projectDir()
    if (!directory) return undefined
    if (source === "market") {
      const index = selectedIndex()
      const entry = selectedEntry()
      const version = entry ? compatibleMarketVersion(entry) : undefined
      if (!index || !entry || !version) return undefined
      return pluginInspectionIdentity({
        directory,
        source,
        spec: version.install.spec,
        registry: version.install.registry ?? null,
        sourceRef: `${index.url}\n${entry.name}\n${version.version}`,
      })
    }
    return pluginInspectionIdentity({
      directory,
      source: manualSource(),
      spec: manualSpec(),
      registry: selectedRegistry() ?? null,
    })
  }

  const confirmInspection = () => {
    if (installPending() || inspectPending()) return
    const current = inspection()
    if (!current || current.result.status !== "accepted") return
    if (current.result.bundle === false) return
    const now = currentInspectionIdentity(current.source)
    if (!isPluginInspectionCurrent(current.identity, now)) {
      invalidateInspection()
      return
    }
    const expected =
      current.result.name && current.result.version
        ? { name: current.result.name, version: current.result.version }
        : undefined
    void startInstall(current.spec, { registry: current.result.registry, expected })
  }

  const chooseLocalPlugin = async () => {
    const result = await platform.openDirectoryPickerDialog?.({
      title: language.t("settings.plugins.manual.choose"),
      multiple: false,
    })
    if (typeof result === "string" && result) {
      setManualSpec(result)
      setManualSource("local")
      invalidateInspection()
    }
  }

  /** DSH's sort vocabulary: text ranks by relevance, otherwise the index order, unless the user chose one. */
  const marketSortQuery = () => {
    const sort = marketSort()
    if (sort === "published-desc" || sort === "published-asc") return { kind: "published", direction: sort === "published-desc" ? "desc" : "asc" }
    if (sort === "index" || sort === "relevance") return { kind: sort }
    // A declared sort key: `key:<id>:<direction>`.
    const [, id, direction] = sort.split(":")
    return { kind: "key", id, direction: direction === "asc" ? "asc" : "desc" }
  }

  let searchGeneration = 0
  const runSearch = async (index = selectedIndex(), mode: "first" | "next" | "refresh" = "first") => {
    if (!index) return
    invalidateInspection()
    const current = ++searchGeneration
    const previous = untrack(() => searchResult())
    // A later page continues the document the earlier pages read; anything else starts over.
    const earlier = previous && previous.url === index.url && mode !== "first" ? previous : undefined
    const offset = earlier?.nextOffset ?? 0
    setSearching(true)
    try {
      const result = (await runtime.plugins(
        "market-search",
        {
          url: index.url,
          query: {
            ...(searchText().trim() ? { text: searchText().trim() } : {}),
            ...(marketCategory() ? { category: marketCategory() } : {}),
            ...(marketLabels().length > 0 ? { labels: marketLabels() } : {}),
            sort: marketSortQuery(),
            offset,
            limit: 50,
            ...(mode === "refresh" ? { refresh: true } : {}),
            ...(earlier ? { fetchedAt: earlier.fetchedAt } : {}),
          },
        },
        projectDir(),
      )) as RuntimeMarketSearchResult
      if (current !== searchGeneration) return
      setSearchResult(
        earlier
          ? { ...result, entries: [...earlier.entries, ...result.entries.filter((entry) => !earlier.entries.some((seen) => seen.name === entry.name))] }
          : result,
      )
    } catch (error) {
      if (current !== searchGeneration) return
      showFailure(error)
    } finally {
      if (current === searchGeneration) setSearching(false)
    }
  }

  /** DSH's Discover tab searches 250 ms after the last keystroke. */
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  const queueSearch = () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void runSearch(), 250)
  }
  onCleanup(() => clearTimeout(searchTimer))

  const marketMetadata = () => searchResult()?.metadata
  const marketSortOptions = createMemo(() => {
    const keys = Object.entries(marketMetadata()?.sortKeys ?? {})
    return [
      { value: "relevance", label: language.t("settings.plugins.discover.sort.relevance") },
      { value: "index", label: language.t("settings.plugins.discover.sort.index") },
      { value: "published-desc", label: language.t("settings.plugins.discover.sort.published") },
      ...keys.map(([id, declaration]) => ({
        value: `key:${id}:${declaration.order}`,
        label: `${localizedText(declaration.title, language.locale()) ?? id} (${declaration.order === "asc" ? "↑" : "↓"})`,
      })),
    ]
  })

  let detailGeneration = 0
  const selectEntry = async (entry: RuntimeMarketEntry) => {
    const current = ++detailGeneration
    setSelectedEntry(entry)
    setDetail(undefined)
    invalidateInspection()
    const index = selectedIndex()
    const version = defaultMarketVersion(entry)
    if (!index || !version) return
    setDetailPending(true)
    try {
      const result = (await runtime.plugins(
        "market-detail",
        { url: index.url, name: entry.name, version: version.version, language: language.locale() },
        projectDir(),
      )) as RuntimeMarketDetail
      if (current !== detailGeneration) return
      setDetail(result)
    } catch (error) {
      if (current !== detailGeneration) return
      showFailure(error)
    } finally {
      if (current === detailGeneration) setDetailPending(false)
    }
  }

  /** Pre-check one market version; the confirmation that follows installs exactly this spec. */
  const installMarketEntry = (entry: RuntimeMarketEntry, chosen?: RuntimeMarketVersion) => {
    const version = chosen ?? compatibleMarketVersion(entry)
    if (!version || !version.compatibility.compatible) return
    const index = selectedIndex()
    const sourceRef = index ? `${index.url}\n${entry.name}\n${version.version}` : undefined
    void inspectSpec(version.install.spec, version.install.registry ?? null, "market", sourceRef)
  }

  const addIndex = async () => {
    const url = newIndex().trim()
    if (!url) return
    setBusy("index:add")
    try {
      const current = indexList().map((index) => index.url)
      if (!current.includes(url)) {
        await runtime.plugins("market-set-indexes", { urls: [...current, url] }, projectDir())
      }
      setNewIndex("")
      await refetchIndexes()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  const removeIndex = async (url: string) => {
    setBusy(`index:${url}`)
    try {
      await runtime.plugins(
        "market-set-indexes",
        { urls: indexList().filter((index) => index.url !== url).map((index) => index.url) },
        projectDir(),
      )
      if (selectedIndex()?.url === url) setSelectedIndex(undefined)
      await refetchIndexes()
    } catch (error) {
      showFailure(error)
    } finally {
      setBusy(undefined)
    }
  }

  let controller: AbortController | undefined
  createEffect(() => {
    const directory = projectDir()
    controller?.abort()
    if (!directory) return
    const current = new AbortController()
    controller = current
    void runtime
      .pluginEvents(
        (event, data) => {
          if (event === "plugin-manager/changed") {
            void refetchBundles()
            void refetchPlugins()
            void refetchIndexes()
          }
          if (event === "plugin-manager/install-log") {
            const log = data as RuntimePluginInstallLog
            if (log && log.requestId === installRequestId()) {
              const currentState = getPluginInstallState(directory)
              const nextLogs = ((currentState?.logs ?? "") + redactLog(log.text)).slice(-50_000)
              setInstallLogs(nextLogs)
              if (currentState?.requestId === log.requestId) {
                updatePluginInstallState(directory, { logs: nextLogs })
              }
            }
          }
          if (event === "plugin-manager/install-state") {
            const state = data as RuntimePluginInstallState
            if (state && state.requestId === installRequestId()) {
              setInstallPhase(state.phase)
              updatePluginInstallState(directory, { phase: state.phase })
            }
          }
        },
        current.signal,
        directory,
      )
      .catch(() => {})
  })
  onCleanup(() => controller?.abort())

  createEffect(() => {
    const list = indexList()
    const current = selectedIndex()
    if (list.length === 0) {
      setSelectedIndex(undefined)
      return
    }
    if (!current || !list.some((index) => index.url === current.url)) setSelectedIndex(list[0])
  })

  let previousProjectDir: string | undefined
  createEffect(() => {
    const directory = projectDir()
    if (previousProjectDir !== undefined && previousProjectDir !== directory) invalidateInspection()
    previousProjectDir = directory
  })

  let previousIndexUrl: string | undefined
  createEffect(() => {
    const url = selectedIndex()?.url
    if (previousIndexUrl !== undefined && previousIndexUrl !== url) invalidateInspection()
    previousIndexUrl = url
  })

  // Only a change of index starts a search here; `runSearch` itself reads the
  // previous page, which must not re-trigger this effect when it stores a result.
  createEffect(
    on(
      () => selectedIndex(),
      (index) => {
        if (index) void runSearch(index)
      },
    ),
  )

  const phaseText = (phase: RuntimePluginInfo["fiberPhase"]) => {
    switch (phase) {
      case "active":
        return language.t("settings.plugins.phase.active")
      case "failed":
        return language.t("settings.plugins.phase.failed")
      case "loading":
        return language.t("settings.plugins.phase.loading")
      case "pending":
        return language.t("settings.plugins.phase.pending")
      case "unloading":
        return language.t("settings.plugins.phase.unloading")
      default:
        return language.t("settings.plugins.phase.notLoaded")
    }
  }

  const installPhaseText = () => {
    switch (installPhase()) {
      case "installing":
        return language.t("settings.plugins.install.installing")
      case "cancelling":
        return language.t("settings.plugins.install.cancelling")
      case "applying":
        return language.t("settings.plugins.install.applying")
      case "done":
        return language.t("settings.plugins.install.done")
      case "error":
        return language.t("settings.plugins.install.failed")
      case "unknown":
        return language.t("settings.plugins.install.unknown")
      default:
        return language.t("settings.plugins.install.idle")
    }
  }

  return (
    <div data-settings-plugins class="flex h-full min-h-0 flex-col">
      <div class="flex items-center justify-between gap-2 py-3">
        <div class="flex items-center gap-2">
          <button
            type="button"
            class={`rounded-[4px] px-3 py-1 text-13-medium ${
              tab() === "installed" ? "bg-[#191919] text-white" : "bg-[#F3F3F3] text-[#191919]"
            }`}
            onClick={() => setTab("installed")}
          >
            {language.t("settings.plugins.tab.installed")}
          </button>
          <button
            type="button"
            class={`rounded-[4px] px-3 py-1 text-13-medium ${
              tab() === "discover" ? "bg-[#191919] text-white" : "bg-[#F3F3F3] text-[#191919]"
            }`}
            onClick={() => setTab("discover")}
          >
            {language.t("settings.plugins.tab.discover")}
          </button>
        </div>
        <Button
          size="large"
          variant="secondary"
          icon="plus-small"
          class={smallButton}
          disabled={!projectDir()}
          onClick={() => {
            setTab("installed")
            setManualOpen(true)
          }}
        >
          {language.t("settings.plugins.add")}
        </Button>
      </div>

      <div class="pb-2 text-12-regular text-text-weak">{language.t("settings.plugins.notice")}</div>
      <Show when={projectDir()}>
        <div class="pb-2 text-11-regular text-text-weaker">
          {language.t("settings.plugins.workspace")}: {projectDir()}
        </div>
      </Show>
      <Show when={restartRequired()}>
        <div class="mb-2 rounded-[4px] bg-[#FFF4E5] px-3 py-2 text-12-regular text-[#8A5A00]">
          {language.t("settings.plugins.restart")}
        </div>
      </Show>

      <Show when={installRequestId()}>
        <div class="mb-3 flex flex-col gap-2 rounded-lg border border-[rgba(0,0,0,0.08)] px-4 py-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-13-medium text-text-strong">{installPhaseText()}</span>
            <Show when={installPhase() === "installing"}>
              <Button size="small" variant="secondary" class={smallButton} onClick={() => void cancelInstall()}>
                {language.t("settings.plugins.install.cancel")}
              </Button>
            </Show>
            <Show when={installPhase() === "unknown"}>
              <Button
                size="small"
                variant="secondary"
                class={smallButton}
                onClick={() => {
                  const state = installTarget()
                  if (state) void recoverInstall(state, true)
                }}
              >
                {language.t("settings.plugins.install.recheck")}
              </Button>
            </Show>
          </div>
          <Show when={installError()}>
            <div class="text-12-regular text-[#C62828]">{installError()}</div>
          </Show>
          <Show when={installResult()?.application === "failed" && installResult()}>
            {(result) => {
              const failure = () =>
                pluginInstallFailure(result(), lastInstall()?.spec ?? result().target ?? "", mirrorRegistry())
              return (
                <div data-plugin-install-failure class="flex flex-col gap-2 rounded-[4px] bg-[rgba(200,40,40,0.06)] p-2">
                  <div class="text-12-medium text-[#C62828]">
                    {language.t(failure().reason as Parameters<typeof language.t>[0])}
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <Show when={failure().retry && lastInstall()}>
                      <Button
                        size="small"
                        variant="secondary"
                        class={smallButton}
                        disabled={installPending()}
                        onClick={() => {
                          const last = lastInstall()!
                          void startInstall(last.spec, last.options)
                        }}
                      >
                        {language.t("settings.plugins.install.failure.retry")}
                      </Button>
                    </Show>
                    <Show when={failure().useMirror && lastInstall()}>
                      <Button
                        size="small"
                        variant="secondary"
                        class={smallButton}
                        disabled={installPending()}
                        onClick={() => {
                          const last = lastInstall()!
                          void startInstall(last.spec, { ...last.options, registry: mirrorRegistry() })
                        }}
                      >
                        {language.t("settings.plugins.install.failure.useMirror")}
                      </Button>
                    </Show>
                    <Show when={failure().changeRegistry}>
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={installPending()}
                        onClick={() => {
                          setTab("installed")
                          setManualOpen(true)
                        }}
                      >
                        {language.t("settings.plugins.install.failure.changeRegistry")}
                      </Button>
                    </Show>
                    <Show when={failure().approveBuilds.length > 0 && lastInstall()}>
                      <Button
                        size="small"
                        variant="secondary"
                        class={smallButton}
                        disabled={installPending()}
                        onClick={() => {
                          const last = lastInstall()!
                          void startInstall(last.spec, { ...last.options, approvedBuilds: failure().approveBuilds })
                        }}
                      >
                        {language.t("settings.plugins.install.failure.approveBuilds")}
                      </Button>
                      <span class="text-10-regular text-text-weaker">{failure().approveBuilds.join(", ")}</span>
                    </Show>
                  </div>
                </div>
              )
            }}
          </Show>
          <Show when={installLogs()}>
            <pre class="max-h-[180px] overflow-auto whitespace-pre-wrap break-all rounded-[4px] bg-[rgba(0,0,0,0.04)] p-2 text-11-regular text-text-weak">
              {installLogs()}
            </pre>
          </Show>
          <Show when={installResult()}>
            {(result) => (
              <div class="text-12-regular text-text-weak">
                {result().bundle ? `${result().bundle}${result().version ? `@${result().version}` : ""}` : result().target}
                {result().application === "restart-required" ? ` · ${language.t("settings.plugins.restart")}` : ""}
              </div>
            )}
          </Show>
          <Show when={installPhase() === "unknown" && installTarget()}>
            {(state) => (
              <div class="text-12-regular text-text-weak">
                {state().spec}
                {state().expected ? ` → ${state().expected!.name}@${state().expected!.version}` : ""}
              </div>
            )}
          </Show>
          <div class="text-11-regular text-text-weaker">
            {language.t("settings.plugins.install.restartNote")}
          </div>
        </div>
      </Show>

      <Show when={manualOpen()}>
        <div class="mb-3 flex flex-col gap-2 rounded-lg border border-[rgba(0,0,0,0.08)] px-4 py-3">
          <div class="flex items-center justify-between">
            <span class="text-13-medium text-text-strong">{language.t("settings.plugins.manual.title")}</span>
            <Button size="small" variant="ghost" onClick={() => setManualOpen(false)}>
              {language.t("common.cancel")}
            </Button>
          </div>
          <div class="flex items-center gap-2">
            <input
              class="min-w-0 flex-1 rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"
              placeholder={language.t("settings.plugins.manual.placeholder")}
              value={manualSpec()}
              onInput={(event) => {
                setManualSpec(event.currentTarget.value)
                setManualSource("manual")
                invalidateInspection()
              }}
            />
            <Button
              size="small"
              variant="secondary"
              class={smallButton}
              disabled={!platform.openDirectoryPickerDialog}
              onClick={() => void chooseLocalPlugin()}
            >
              {language.t("settings.plugins.manual.choose")}
            </Button>
          </div>
          <select
            data-plugin-registry
            class="rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"
            value={registryChoice()}
            onChange={(event) => {
              setRegistryChoice(event.currentTarget.value)
              saveRegistryChoice(event.currentTarget.value)
              setManualSource("manual")
              invalidateInspection()
            }}
          >
            <option value="auto">
              {language.t("settings.plugins.registry.auto")}
              {probe()
                ? ` (${
                    probe()!.registry
                      ? registryHost(probe()!.registry!) === "registry.npmmirror.com"
                        ? language.t("settings.plugins.registry.mirror")
                        : language.t("settings.plugins.registry.npm")
                      : language.t("settings.plugins.registry.unreachable")
                  })`
                : ""}
            </option>
            <Show when={registryList()?.resolved}>
              <option value="pnpm">
                {language.t("settings.plugins.registry.pnpm")}: {registryHost(registryList()!.resolved!)}
              </option>
            </Show>
            <For each={registryList()?.fallbackRegistries ?? []}>
              {(url) => (
                <option value={url}>
                  {url.includes("npmmirror")
                    ? language.t("settings.plugins.registry.mirror")
                    : registryHost(url)}
                </option>
              )}
            </For>
            <option value="custom">{language.t("settings.plugins.registry.custom")}</option>
          </select>
          <Show when={registryChoice() === "custom"}>
            <input
              data-plugin-registry-custom
              class="rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"
              placeholder={language.t("settings.plugins.manual.registry")}
              value={manualRegistry()}
              onInput={(event) => {
                setManualRegistry(event.currentTarget.value)
                setManualSource("manual")
                invalidateInspection()
              }}
            />
          </Show>
          <div class="flex items-center gap-2">
            <Button
              size="small"
              variant="secondary"
              class={smallButton}
              disabled={!manualSpec().trim() || inspectPending()}
              onClick={() => void inspectSpec(manualSpec(), selectedRegistry() ?? null, manualSource())}
            >
              {language.t("settings.plugins.manual.inspect")}
            </Button>
            <span class="text-11-regular text-text-weaker">{language.t("settings.plugins.manual.trust")}</span>
          </div>
        </div>
      </Show>

      <Show when={inspection()}>
        {(current) => (
          <div class="mb-3 flex flex-col gap-2 rounded-lg border border-[rgba(0,0,0,0.08)] px-4 py-3">
            <Show
              when={acceptedInspection()}
              fallback={<div class="text-12-regular text-[#C62828]">{inspectionRefusal()}</div>}
            >
              {(accepted) => (
                <div class="flex flex-col gap-1 text-12-regular text-text-weak">
                    <div class="text-13-medium text-text-strong">
                      {accepted().name ?? current().spec}
                      {accepted().version ? `@${accepted().version}` : ""}
                    </div>
                    <div>
                      {language.t("settings.plugins.inspect.kind")}: {accepted().kind}
                      {accepted().host ? ` · ${accepted().host}` : ""}
                      {accepted().registry ? ` · ${accepted().registry}` : ""}
                    </div>
                    <Show when={accepted().bundle === false}>
                      <div class="text-[#C62828]">{language.t("settings.plugins.inspect.notBundle")}</div>
                    </Show>
                    <Show when={accepted().bundle === null}>
                      <div>{language.t("settings.plugins.inspect.unknown")}</div>
                    </Show>
                    <div class="flex items-center gap-2 pt-1">
                      <Button
                        size="small"
                        variant="primary"
                        disabled={accepted().bundle === false || installPending() || inspectPending()}
                        onClick={confirmInspection}
                      >
                        {language.t("settings.plugins.inspect.confirm")}
                      </Button>
                      <Button size="small" variant="ghost" onClick={invalidateInspection}>
                        {language.t("common.cancel")}
                      </Button>
                    </div>
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>

      <div class="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pb-10">
        <Show when={bundles.error || plugins.error || indexes.error}>
          <div class="py-4 text-13-regular text-[#C62828]">
            {language.t("settings.plugins.error")}:{" "}
            {String(
              (bundles.error ?? plugins.error ?? indexes.error) instanceof Error
                ? ((bundles.error ?? plugins.error ?? indexes.error) as Error).message
                : (bundles.error ?? plugins.error ?? indexes.error),
            )}
          </div>
        </Show>

        <Show when={tab() === "installed"}>
          <SettingsList>
            <Show
              when={bundleList().length > 0}
              fallback={
                <div class="py-4 text-14-regular text-text-weak">
                  {bundles.loading || plugins.loading ? language.t("common.loading.ellipsis") : language.t("settings.plugins.empty")}
                </div>
              }
            >
              <For each={bundleList()}>
                {(bundle) => {
                  const title = () => localizedText(bundle.meta?.title, language.locale()) ?? bundle.name
                  const description =
                    localizedText(bundle.meta?.description, language.locale()) ?? bundle.description ?? ""
                  const isBusy = () => busy()?.endsWith(bundle.name) === true
                  return (
                    <div class={card}>
                      <div class="flex items-start justify-between gap-3">
                        <div class="flex min-w-0 flex-col gap-1">
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="text-14-medium text-text-strong">{title()}</span>
                            <Show when={bundle.official}>
                              <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak">
                                {language.t("settings.plugins.official")}
                              </span>
                            </Show>
                            <Show when={bundle.readOnlyReason}>
                              <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak">
                                {language.t("settings.plugins.readonly")}
                              </span>
                            </Show>
                            <Show when={bundle.error}>
                              <span class="text-10-regular text-[#C62828]">
                                {bundle.error!.code}
                                {bundle.error!.diagnostic ? `: ${bundle.error!.diagnostic}` : ""}
                              </span>
                            </Show>
                            <Show when={isBusy()}>
                              <span class="text-10-regular text-text-weaker">
                                {language.t("common.loading.ellipsis")}
                              </span>
                            </Show>
                          </div>
                          <div class="flex flex-wrap items-center gap-2 text-11-regular text-text-weak">
                            <span>{bundle.name}</span>
                            <Show when={bundle.version}>
                              <span>· {bundle.version}</span>
                            </Show>
                            <span>
                              · {bundle.enabled ? language.t("settings.plugins.enabled") : language.t("settings.plugins.disabled")}
                            </span>
                          </div>
                          <Show when={description}>
                            <div class="text-12-regular text-text-weak">{description}</div>
                          </Show>
                        </div>
                        <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
                          <Switch
                            checked={bundle.enabled}
                            disabled={!!bundle.readOnlyReason || !!busy()}
                            onChange={() => void toggleBundle(bundle)}
                            hideLabel
                          >
                            {title()}
                          </Switch>
                          <Show when={bundle.update}>
                            <Button
                              size="small"
                              variant="secondary"
                              class={smallButton}
                              disabled={!!busy()}
                              onClick={() => void checkUpdate(bundle)}
                            >
                              {language.t("settings.plugins.update")}
                            </Button>
                          </Show>
                          <Show when={bundle.removable && !bundle.readOnlyReason}>
                            <Button
                              size="small"
                              variant="secondary"
                              class={smallButton}
                              disabled={!!busy()}
                              onClick={() => setPendingRemove(bundle.name)}
                            >
                              {language.t("settings.plugins.remove")}
                            </Button>
                          </Show>
                          <Button
                            size="small"
                            variant="ghost"
                            onClick={() =>
                              setExpanded((current) => {
                                const next = new Set(current)
                                if (next.has(bundle.name)) next.delete(bundle.name)
                                else next.add(bundle.name)
                                return next
                              })
                            }
                          >
                            {language.t("settings.plugins.rows")}
                          </Button>
                        </div>
                      </div>

                      <Show when={pendingRemove() === bundle.name}>
                        <div class="flex items-center justify-between gap-2 rounded-[4px] bg-[#FFF4E5] px-3 py-2 text-12-regular">
                          <span>
                            {language.t("settings.plugins.remove.confirm", { name: bundle.name })}
                          </span>
                          <div class="flex items-center gap-2">
                            <Button size="small" variant="ghost" onClick={() => setPendingRemove(undefined)}>
                              {language.t("common.cancel")}
                            </Button>
                            <Button size="small" variant="primary" onClick={() => void removeBundle(bundle)}>
                              {language.t("settings.plugins.remove.action")}
                            </Button>
                          </div>
                        </div>
                      </Show>

                      <Show when={pendingUpdate()}>
                        {(current) => (
                          <Show when={current().bundle.name === bundle.name}>
                            <div class="rounded-[4px] bg-[rgba(0,0,0,0.04)] p-3">
                              <Show
                                when={listedVersions()}
                                fallback={<div class="text-12-regular text-text-weak">{versionsRefusal()}</div>}
                              >
                                {(listed) => (
                                  <div class="flex flex-col gap-2">
                                      <div class="text-12-medium text-text-strong">
                                        {language.t("settings.plugins.versions.title")}
                                      </div>
                                      <Show
                                        when={listed().versions.length > 0}
                                        fallback={
                                          <div class="text-12-regular text-text-weak">
                                            {language.t("settings.plugins.versions.empty")}
                                          </div>
                                        }
                                      >
                                        <For each={listed().versions}>
                                          {(version) => (
                                            <div class="flex flex-wrap items-center justify-between gap-2">
                                              <div class="flex flex-wrap items-center gap-2 text-12-regular">
                                                <span>{version.version}</span>
                                                <Show when={version.tags.length > 0}>
                                                  <span class="text-10-regular text-text-weaker">{version.tags.join(" · ")}</span>
                                                </Show>
                                                <Show when={version.prerelease}>
                                                  <span
                                                    data-version-prerelease
                                                    class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak"
                                                  >
                                                    {language.t("settings.plugins.discover.prerelease")}
                                                  </span>
                                                </Show>
                                                <Show when={version.deprecated}>
                                                  <span
                                                    data-version-deprecated
                                                    class="rounded-[3px] bg-[rgba(200,40,40,0.08)] px-1.5 py-0.5 text-10-regular text-[#C62828]"
                                                    title={version.deprecated}
                                                  >
                                                    {language.t("settings.plugins.versions.deprecated")}
                                                  </span>
                                                </Show>
                                                <Show when={version.publishedAt}>
                                                  <span class="text-10-regular text-text-weaker">
                                                    {language.t("settings.plugins.discover.published")} {formatPublishDate(Date.parse(version.publishedAt!) / 1000, language.locale())}
                                                  </span>
                                                </Show>
                                                <Show when={version.incompatible}>
                                                  <span class="text-[#C62828]">
                                                    {language.t("settings.plugins.discover.incompatible")}
                                                  </span>
                                                </Show>
                                              </div>
                                              <Button
                                                size="small"
                                                variant="secondary"
                                                class={smallButton}
                                                disabled={!!version.incompatible || !!version.deprecated || !!busy()}
                                                onClick={() => void updateBundle(bundle, version.version)}
                                              >
                                                {language.t("settings.plugins.versions.update")}
                                              </Button>
                                            </div>
                                          )}
                                        </For>
                                      </Show>
                                      <Button
                                        size="small"
                                        variant="ghost"
                                        onClick={() => setPendingUpdate(undefined)}
                                      >
                                        {language.t("common.cancel")}
                                      </Button>
                                  </div>
                                )}
                              </Show>
                            </div>
                          </Show>
                        )}
                      </Show>

                      <Show when={expanded().has(bundle.name)}>
                        <div class="flex flex-col gap-1 border-t border-[rgba(0,0,0,0.08)] pt-2">
                          <div
                            data-plugin-usage
                            class="flex flex-col gap-1 rounded-[4px] bg-[rgba(0,0,0,0.03)] p-2 text-11-regular text-text-weak"
                          >
                            <div class="text-12-medium text-text-strong">
                              {language.t("settings.plugins.usage.title")}
                            </div>
                            <div>{language.t("settings.plugins.usage.command")}</div>
                            <div>{language.t("settings.plugins.usage.tool")}</div>
                            <div>{language.t("settings.plugins.usage.config")}</div>
                            <div>{language.t("settings.plugins.usage.none")}</div>
                          </div>
                          <Show
                            when={bundle.rows.length > 0}
                            fallback={
                              <div class="text-11-regular text-text-weaker">
                                {language.t("settings.plugins.noRows")}
                              </div>
                            }
                          >
                            <For each={bundle.rows}>
                              {(row) => {
                                const live = () => (row.entryId ? pluginByEntryId().get(row.entryId) : undefined)
                                return (
                                  <div class="flex flex-col gap-2">
                                    <div class="flex items-center justify-between gap-2 rounded-[4px] px-2 py-1 hover:bg-[rgba(0,0,0,0.03)]">
                                    <div class="flex min-w-0 flex-col">
                                      <span class="truncate text-12-regular text-text-strong">
                                        {localizedText(row.meta?.title, language.locale()) ?? row.rowId}
                                      </span>
                                      <span class="truncate text-10-regular text-text-weaker">{row.moduleName}</span>
                                      <Show when={live()?.diagnostic}>
                                        <span data-plugin-row-diagnostic class="text-10-regular text-[#C62828]">
                                          {live()!.diagnostic}
                                        </span>
                                      </Show>
                                    </div>
                                    <Show when={live()}>
                                      {(plugin) => (
                                        <div class="flex shrink-0 items-center gap-2">
                                          <span class="text-10-regular text-text-weaker">{phaseText(plugin().fiberPhase)}</span>
                                          <Show when={!isRequiredPlugin(plugin()) && !plugin().readOnlyReason && plugin().entryId}>
                                            <Button size="small" variant="ghost" onClick={() => toggleConfig(plugin().entryId)}>
                                              {language.t("settings.plugins.config.action")}
                                            </Button>
                                          </Show>
                                          <Switch
                                            checked={plugin().enabled}
                                            disabled={
                                              isRequiredPlugin(plugin()) ||
                                              !!plugin().readOnlyReason ||
                                              !!busy()
                                            }
                                            onChange={() => void togglePlugin(plugin())}
                                            hideLabel
                                          >
                                            {row.rowId}
                                          </Switch>
                                        </div>
                                      )}
                                    </Show>
                                  </div>
                                  <Show when={live()?.entryId && configEntry() === live()!.entryId}>
                                    <PluginConfigPanel entryId={live()!.entryId} formNs={live()!.patchId} directory={projectDir()} runtime={runtime} />
                                  </Show>
                                  </div>
                                )
                              }}
                            </For>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </Show>

            <Show when={requiredPlugins().length > 0}>
              <div class="pt-2 text-12-medium text-text-weak">{language.t("settings.plugins.required.title")}</div>
              <For each={requiredPlugins()}>
                {(plugin) => (
                  <div class="flex items-center justify-between gap-3 rounded-lg bg-[rgba(0,0,0,0.03)] px-4 py-2">
                    <div class="flex min-w-0 flex-col">
                      <div class="flex items-center gap-2">
                        <span class="truncate text-13-regular text-text-strong">
                          {localizedText(plugin.meta?.title, language.locale()) ?? plugin.moduleName}
                        </span>
                        <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak">
                          {language.t("settings.plugins.required")}
                        </span>
                      </div>
                      <span class="truncate text-10-regular text-text-weaker">{plugin.moduleName}</span>
                    </div>
                    <div class="flex shrink-0 items-center gap-2">
                      <span class="text-10-regular text-text-weaker">{phaseText(plugin.fiberPhase)}</span>
                      <Switch checked={plugin.enabled} disabled hideLabel>
                        {plugin.entryId}
                      </Switch>
                    </div>
                  </div>
                )}
              </For>
            </Show>

            <Show when={otherPlugins().length > 0}>
              <div class="pt-2 text-12-medium text-text-weak">{language.t("settings.plugins.other")}</div>
              <For each={otherPlugins()}>
                {(plugin) => (
                  <div class="flex flex-col gap-2">
                    <div class="flex items-center justify-between gap-3 rounded-lg bg-[rgba(0,0,0,0.03)] px-4 py-2">
                      <div class="flex min-w-0 flex-col">
                        <span class="truncate text-13-regular text-text-strong">
                          {localizedText(plugin.meta?.title, language.locale()) ?? plugin.moduleName}
                        </span>
                        <span class="truncate text-10-regular text-text-weaker">{plugin.moduleName}</span>
                      </div>
                      <div class="flex shrink-0 items-center gap-2">
                        <span class="text-10-regular text-text-weaker">{phaseText(plugin.fiberPhase)}</span>
                        <Show when={!plugin.readOnlyReason && plugin.entryId}>
                          <Button size="small" variant="ghost" onClick={() => toggleConfig(plugin.entryId)}>
                            {language.t("settings.plugins.config.action")}
                          </Button>
                        </Show>
                        <Switch
                          checked={plugin.enabled}
                          disabled={!!plugin.readOnlyReason || !!busy()}
                          onChange={() => void togglePlugin(plugin)}
                          hideLabel
                        >
                          {plugin.entryId}
                        </Switch>
                      </div>
                    </div>
                    <Show when={plugin.entryId && configEntry() === plugin.entryId}>
                      <PluginConfigPanel entryId={plugin.entryId} formNs={plugin.patchId} directory={projectDir()} runtime={runtime} />
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </SettingsList>
        </Show>

        <Show when={tab() === "discover"}>
          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-2 rounded-lg bg-[rgba(0,0,0,0.03)] px-4 py-3">
              <div class="flex items-center justify-between gap-2">
                <span class="text-13-medium text-text-strong">
                  {language.t("settings.plugins.discover.sources")}
                </span>
                <Button
                  size="small"
                  variant="secondary"
                  class={smallButton}
                  disabled={!selectedIndex() || searching()}
                  onClick={() => void runSearch(selectedIndex(), "refresh")}
                >
                  {language.t("settings.plugins.refresh")}
                </Button>
              </div>
              <Show
                when={indexList().length > 0}
                fallback={
                  <Show
                    when={indexes.loading}
                    fallback={
                      <div class="flex items-center gap-2 text-12-regular text-text-weak">
                        <span>
                          {indexes.error
                            ? language.t("settings.plugins.error")
                            : language.t("settings.plugins.discover.empty")}
                        </span>
                        <Show when={indexes.error}>
                          <Button
                            size="small"
                            variant="secondary"
                            class={smallButton}
                            onClick={() => void refetchIndexes()}
                          >
                            {language.t("settings.plugins.retry")}
                          </Button>
                        </Show>
                      </div>
                    }
                  >
                    <div class="text-12-regular text-text-weak">
                      {language.t("settings.plugins.discover.loading")}
                    </div>
                  </Show>
                }
              >
                <For each={indexList()}>
                  {(index) => (
                    <div
                      data-market-index={index.url}
                      class={`flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2 py-1 ${
                        selectedIndex()?.url === index.url ? "bg-[rgba(0,0,0,0.08)]" : ""
                      }`}
                      onClick={() => {
                        // The first index is selected on its own; clicking the
                        // current one again re-reads it instead of clearing the list.
                        const changed = selectedIndex()?.url !== index.url
                        setSelectedIndex(index)
                        invalidateInspection()
                        setSelectedEntry(undefined)
                        setDetail(undefined)
                        // Category and label ids belong to one index.
                        setMarketCategory(undefined)
                        setMarketLabels([])
                        if (changed) setSearchResult(undefined)
                        else void runSearch(index)
                      }}
                    >
                      <div class="flex min-w-0 flex-col">
                        <span class="truncate text-12-regular text-text-strong">
                          {localizedText(index.title, language.locale()) ?? index.url}
                        </span>
                        <span class="truncate text-10-regular text-text-weaker">{index.url}</span>
                        <Show when={index.error}>
                          <span class="truncate text-10-regular text-[#C62828]">{index.error}</span>
                        </Show>
                      </div>
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={!!busy()}
                        onClick={(event: MouseEvent) => {
                          event.stopPropagation()
                          void removeIndex(index.url)
                        }}
                      >
                        {language.t("settings.plugins.discover.removeIndex")}
                      </Button>
                    </div>
                  )}
                </For>
              </Show>
              <div class="flex items-center gap-2">
                <input
                  class="min-w-0 flex-1 rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"
                  placeholder={language.t("settings.plugins.discover.indexPlaceholder")}
                  value={newIndex()}
                  onInput={(event) => setNewIndex(event.currentTarget.value)}
                />
                <Button
                  size="small"
                  variant="secondary"
                  class={smallButton}
                  disabled={!newIndex().trim() || !!busy()}
                  onClick={() => void addIndex()}
                >
                  {language.t("settings.plugins.discover.addIndex")}
                </Button>
              </div>
            </div>

            <div class="flex items-center gap-2">
              <input
                data-market-search
                class="min-w-0 flex-1 rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"
                placeholder={language.t("settings.plugins.discover.searchPlaceholder")}
                value={searchText()}
                onInput={(event) => {
                  setSearchText(event.currentTarget.value)
                  setSelectedEntry(undefined)
                  setDetail(undefined)
                  invalidateInspection()
                  queueSearch()
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void runSearch()
                }}
              />
              <select
                data-market-sort
                class="rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-12-regular"
                value={marketSort()}
                onChange={(event) => {
                  // Re-creating the option list re-applies the value; only a real choice searches.
                  if (event.currentTarget.value === marketSort()) return
                  setMarketSort(event.currentTarget.value)
                  void runSearch()
                }}
              >
                <For each={marketSortOptions()}>
                  {(option) => <option value={option.value}>{option.label}</option>}
                </For>
              </select>
              <Button
                size="small"
                variant="secondary"
                class={smallButton}
                disabled={!selectedIndex() || searching()}
                onClick={() => void runSearch()}
              >
                {language.t("settings.plugins.discover.search")}
              </Button>
            </div>
            <Show when={Object.keys(marketMetadata()?.categories ?? {}).length > 0}>
              <div data-market-categories class="flex flex-wrap items-center gap-1 text-11-regular">
                <button
                  type="button"
                  class={`rounded-[4px] px-2 py-0.5 ${marketCategory() === undefined ? "bg-[#191919] text-white" : "bg-[#F3F3F3] text-[#191919]"}`}
                  onClick={() => {
                    setMarketCategory(undefined)
                    void runSearch()
                  }}
                >
                  {language.t("settings.plugins.discover.category.all")}
                </button>
                <For each={Object.entries(marketMetadata()!.categories)}>
                  {([id, declaration]) => (
                    <button
                      type="button"
                      class={`rounded-[4px] px-2 py-0.5 ${marketCategory() === id ? "bg-[#191919] text-white" : "bg-[#F3F3F3] text-[#191919]"}`}
                      onClick={() => {
                        setMarketCategory(marketCategory() === id ? undefined : id)
                        void runSearch()
                      }}
                    >
                      {localizedText(declaration.title, language.locale()) ?? id}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show when={Object.keys(marketMetadata()?.labels ?? {}).length > 0}>
              <div data-market-labels class="flex flex-wrap items-center gap-1 text-11-regular">
                <span class="text-text-weaker">{language.t("settings.plugins.discover.labels")}</span>
                <For each={Object.entries(marketMetadata()!.labels)}>
                  {([id, declaration]) => (
                    <button
                      type="button"
                      class={`rounded-[4px] px-2 py-0.5 ${marketLabels().includes(id) ? "bg-[#191919] text-white" : "bg-[#F3F3F3] text-[#191919]"}`}
                      onClick={() => {
                        setMarketLabels((current) => (current.includes(id) ? current.filter((label) => label !== id) : [...current, id]))
                        void runSearch()
                      }}
                    >
                      {localizedText(declaration.title, language.locale()) ?? id}
                    </button>
                  )}
                </For>
              </div>
            </Show>

            <Show when={searchResult()}>
              {(result) => (
                <div class="flex flex-col gap-2">
                  <div class="text-11-regular text-text-weak">
                    {language.t("settings.plugins.discover.total", { count: result().total })}
                  </div>
                  <Show
                    when={result().entries.length > 0}
                    fallback={
                      <div class="py-2 text-13-regular text-text-weak">
                        {language.t("settings.plugins.discover.noResults")}
                      </div>
                    }
                  >
                    <For each={result().entries}>
                      {(entry) => {
                        const version = () => defaultMarketVersion(entry)
                        return (
                          <div
                            data-market-entry={entry.name}
                            class={`flex cursor-pointer flex-col gap-1 rounded-lg bg-[rgba(0,0,0,0.03)] px-4 py-3 ${
                              selectedEntry()?.name === entry.name ? "ring-1 ring-[rgba(0,0,0,0.15)]" : ""
                            }`}
                            onClick={() => void selectEntry(entry)}
                          >
                            <div class="flex flex-wrap items-center gap-2">
                              <span class="text-13-medium text-text-strong">
                                {localizedText(entry.title, language.locale()) ?? entry.name}
                              </span>
                              <Show when={version()}>
                                <span class="text-11-regular text-text-weak">@{version()!.version}</span>
                              </Show>
                              <Show when={entry.installation.status !== "not-installed"}>
                                <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak">
                                  {entry.installation.status === "installed"
                                    ? language.t("settings.plugins.discover.installed")
                                    : entry.installation.status === "update-available"
                                      ? language.t("settings.plugins.discover.updateAvailable")
                                      : entry.installation.status === "provided"
                                        ? language.t("settings.plugins.discover.provided")
                                        : entry.installation.status}
                                </span>
                              </Show>
                            </div>
                            <div class="text-12-regular text-text-weak">
                              {localizedText(entry.description, language.locale()) ?? ""}
                            </div>
                            <div class="flex flex-wrap items-center gap-2 text-11-regular text-text-weaker">
                              <span>{entry.name}</span>
                              <Show when={entry.author}>
                                <span>· {language.t("settings.plugins.discover.author")}: {entry.author}</span>
                              </Show>
                              <Show when={entry.installation.installedVersion}>
                                <span>· {entry.installation.installedVersion}</span>
                              </Show>
                              <Show when={formatPublishDate(version()?.publishTimestamp, language.locale())}>
                                <span>· {language.t("settings.plugins.discover.published")}: {formatPublishDate(version()!.publishTimestamp, language.locale())}</span>
                              </Show>
                            </div>
                            <Show when={(entry.metadata?.labels ?? []).length > 0}>
                              <div class="flex flex-wrap items-center gap-1">
                                <For each={entry.metadata!.labels}>
                                  {(label) => (
                                    <span
                                      data-market-label={label}
                                      class="cursor-pointer rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak"
                                      onClick={(event: MouseEvent) => {
                                        event.stopPropagation()
                                        if (!marketLabels().includes(label)) {
                                          setMarketLabels((current) => [...current, label])
                                          void runSearch()
                                        }
                                      }}
                                    >
                                      {localizedText(marketMetadata()?.labels[label]?.title, language.locale()) ?? label}
                                    </span>
                                  )}
                                </For>
                              </div>
                            </Show>
                            <Show when={isPrereleaseVersion(version()?.version ?? "")}>
                              <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular text-text-weak">
                                {language.t("settings.plugins.discover.prerelease")}
                              </span>
                            </Show>
                          </div>
                        )
                      }}
                    </For>
                    <Show when={result().nextOffset !== null}>
                      <div>
                        <Button
                          size="small"
                          variant="secondary"
                          class={smallButton}
                          disabled={searching()}
                          onClick={() => void runSearch(selectedIndex(), "next")}
                        >
                          {language.t("settings.plugins.discover.showMore")}
                        </Button>
                      </div>
                    </Show>
                  </Show>
                </div>
              )}
            </Show>

            <Show when={selectedEntry()}>
              {(entry) => (
                <div class="flex flex-col gap-2 rounded-lg border border-[rgba(0,0,0,0.08)] px-4 py-3">
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex min-w-0 flex-col gap-1">
                      <span class="text-14-medium text-text-strong">
                        {localizedText(entry().title, language.locale()) ?? entry().name}
                      </span>
                      <span class="text-11-regular text-text-weak">{entry().name}</span>
                      <Show when={entry().author}>
                        <span class="text-12-regular text-text-weak">
                          {language.t("settings.plugins.discover.author")}: {entry().author}
                        </span>
                      </Show>
                      <Show when={entry().description}>
                        <span class="text-12-regular text-text-weak">
                          {localizedText(entry().description, language.locale())}
                        </span>
                      </Show>
                      <div class="flex flex-wrap items-center gap-2 text-11-regular text-text-weaker">
                        <Show when={entry().homepage}>
                          <a class="underline" href={entry().homepage} target="_blank" rel="noreferrer">
                            {language.t("settings.plugins.discover.homepage")}
                          </a>
                        </Show>
                        <Show when={entry().repository}>
                          <a class="underline" href={entry().repository!.url} target="_blank" rel="noreferrer">
                            {language.t("settings.plugins.discover.repository")}
                          </a>
                        </Show>
                      </div>
                    </div>
                    <div class="flex shrink-0 flex-col items-end gap-2">
                      <Show when={entry().installation.status === "installed"}>
                        <span class="text-11-regular text-text-weak">
                          {language.t("settings.plugins.discover.installed")}
                          {entry().installation.installedVersion ? ` ${entry().installation.installedVersion}` : ""}
                        </span>
                      </Show>
                      <Show
                        when={compatibleMarketVersion(entry())}
                        fallback={
                          <span class="text-11-regular text-[#C62828]">
                            {language.t("settings.plugins.discover.noCompatible")}
                          </span>
                        }
                      >
                        <Button
                          size="small"
                          variant="primary"
                          disabled={inspectPending() || installPending()}
                          onClick={() => installMarketEntry(entry())}
                        >
                          {language.t("settings.plugins.install")}
                        </Button>
                      </Show>
                    </div>
                  </div>
                  <div class="flex flex-col gap-1">
                    <div class="text-12-medium text-text-strong">{language.t("settings.plugins.discover.versions")}</div>
                    <div class="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
                      <For each={[...entry().versions].sort((a, b) => (b.publishTimestamp ?? 0) - (a.publishTimestamp ?? 0))}>
                        {(version) => {
                          const installed = version.version === entry().installation.installedVersion
                          const installable =
                            version.compatibility.compatible &&
                            !installed &&
                            entry().installation.status !== "provided" &&
                            entry().installation.status !== "different-version"
                          return (
                            <div
                              data-market-version={version.version}
                              class="flex flex-wrap items-center gap-2 py-0.5 text-11-regular text-text-weak"
                            >
                              <span class={version.version === entry().defaultVersion ? "text-12-medium text-text-strong" : ""}>
                                {version.version}
                              </span>
                              <span class={version.compatibility.compatible ? "" : "text-[#C62828]"}>
                                {version.compatibility.compatible
                                  ? language.t("settings.plugins.discover.compatible")
                                  : version.compatibility.exempted
                                    ? language.t("settings.plugins.discover.exempted")
                                    : language.t("settings.plugins.discover.incompatible")}
                              </span>
                              <Show when={version.version === entry().defaultVersion}>
                                <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular">
                                  {language.t("settings.plugins.discover.default")}
                                </span>
                              </Show>
                              <Show when={isPrereleaseVersion(version.version)}>
                                <span data-market-prerelease class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular">
                                  {language.t("settings.plugins.discover.prerelease")}
                                </span>
                              </Show>
                              <Show when={installed}>
                                <span class="rounded-[3px] bg-[rgba(0,0,0,0.06)] px-1.5 py-0.5 text-10-regular">
                                  {language.t("settings.plugins.discover.installed")}
                                </span>
                              </Show>
                              <Show when={formatPublishDate(version.publishTimestamp, language.locale())}>
                                <span class="text-10-regular text-text-weaker">
                                  {language.t("settings.plugins.discover.published")} {formatPublishDate(version.publishTimestamp, language.locale())}
                                </span>
                              </Show>
                              <Show when={installable && version.version !== compatibleMarketVersion(entry())?.version}>
                                <Button size="small" variant="ghost" onClick={() => installMarketEntry(entry(), version)}>
                                  {language.t("settings.plugins.install")}
                                </Button>
                              </Show>
                            </div>
                          )
                        }}
                      </For>
                    </div>
                  </div>
                  <Show when={detailPending()}>
                    <div class="text-11-regular text-text-weaker">
                      {language.t("settings.plugins.discover.loadingDetail")}
                    </div>
                  </Show>
                  <Show when={detailMarkdown()}>
                    <div data-market-detail class="markdown max-h-[320px] overflow-y-auto rounded-[4px] bg-[rgba(0,0,0,0.04)] p-3 text-12-regular text-text-weak">
                      <Markdown text={detailMarkdown()!} cacheKey={`plugin-detail:${entry().name}`} />
                    </div>
                  </Show>
                  <Show when={!detailPending() && detail()?.status === "none"}>
                    <div class="text-11-regular text-text-weaker">
                      {language.t("settings.plugins.discover.noDetail")}
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
