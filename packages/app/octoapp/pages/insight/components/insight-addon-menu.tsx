import { createEffect, createMemo, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@opencode-ai/ui/icon"
import { AddonMenu, type AddonMenuSlot, type MenuSelection } from "@/pages/make/components/addon-menu"
import { assetFileId, type AssetFile } from "@/pages/make/components/addon-menu/asset-library"
import { showToast } from "@opencode-ai/ui/toast"
import { tracker } from "@/utils/tracker"
import { beginInsightOperation, trackInsight } from "../utils/interaction-tracking"
import type { InsightEditorRef } from "./prosemirror-editor"
import type { MentionSelection, MentionSkill } from "./mention-popover"
import type { McpSelection } from "../store/mcp-trigger"
import { getDesktopApi } from "../lib/electron-api"
import { importProductAsset, type ImportedAsset } from "../utils/product-asset-import"
import { McpToolMenu } from "./mcp-tool-menu"
import { PluginToolMenu } from "@/components/plugin-tool-menu"
import type { PluginToolSelection } from "@/utils/plugin-tool-intent"
import "./insight-addon-menu.css"
import { useLanguage } from "@/context/language"

type Pending = { selection: Extract<MenuSelection, { type: "file" }>; file?: AssetFile; error?: string; busy?: boolean }

/** 由父组件按项目/会话/产品 key 挂载，异步任务永远属于本输入实例。 */
export function InsightAddonMenu(props: {
  directory: string
  sessionId?: string
  productId?: number
  editor: () => InsightEditorRef | undefined
  skills: { platform: MentionSkill[]; custom: MentionSkill[] }
  skillsLoading: boolean
  loadSkills: () => void
  selections: MentionSelection[]
  maxAttachments: boolean
  closeWhen?: boolean
  onOpen?: () => void
  onAttachment: () => void
  onPending: (pending: boolean) => void
  mcpSelection: McpSelection | null
  onMcpSelect: (selection: McpSelection) => void
  onMcpClear: () => void
  onOpenPlugins?: (tab?: "installed" | "discover") => void
  onWorkflowIntent?: () => void
  /** C02: false while the session does not mount the DSH workflow tool. */
  workflowAvailable?: boolean
  pluginToolSelection: PluginToolSelection | null
  onPluginToolSelect: (selection: PluginToolSelection) => void
  onPluginToolClear: () => void
}) {
  const language = useLanguage()
  const [state, setState] = createStore<{ pending: Record<string, Pending> }>({ pending: {} })
  const results = new Map<string, ImportedAsset>()
  const tasks = new Map<string, AbortController>()
  const lifetime = new AbortController()
  createEffect(() => props.onPending(Object.keys(state.pending).length > 0))
  onCleanup(() => {
    lifetime.abort()
    tasks.forEach(task => task.abort())
    props.onPending(false)
  })
  const selections = createMemo(() => [...props.selections, ...Object.values(state.pending).map(item => item.selection)])
  const deselect = (selection: MenuSelection) => {
    if (selection.type === "product-asset") return
    if (selection.type === "skill") return props.editor()?.removeMention(selection)
    const id = selection.id ?? selection.path
    if (state.pending[id]) trackInsight("addon-import-remove", { sessionId: props.sessionId, busy: state.pending[id].busy === true })
    tasks.get(id)?.abort()
    setState("pending", id, undefined!)
    props.selections.filter(item => item.type === "file" && (item.id === id || item.path === selection.path))
      .forEach(item => props.editor()?.removeMention(item))
  }
  const finish = (id: string) => {
    const result = results.get(id)
    if (lifetime.signal.aborted || !state.pending[id] || !result) return
    props.editor()?.insertMentions([{ type: "file", ...result.reference, id }])
    setState("pending", id, undefined!)
    // 与 design 一样只更新引用；刷新文件 resource 会触发页面外层 Suspense 闪屏。
  }
  const download = async (file: AssetFile, _progress: (pct: number) => void, signal?: AbortSignal) => {
    const id = assetFileId(file)
    if (!state.pending[id]) return ""
    const task = new AbortController()
    const finishImport = beginInsightOperation("addon-import", { sessionId: props.sessionId })
    const cancelled = () => finishImport("cancelled")
    task.signal.addEventListener("abort", cancelled, { once: true })
    tasks.set(id, task)
    const abort = () => task.abort()
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted || lifetime.signal.aborted) task.abort()
    setState("pending", id, { file, busy: true, error: undefined })
    try {
      const result = results.get(id) ?? await importProductAsset(file, {
        directory: props.directory, sessionId: props.sessionId,
        baseUrl: import.meta.env.VITE_OCTO_BASE_URL || "", api: getDesktopApi() ?? {}, signal: task.signal,
      })
      task.signal.throwIfAborted()
      if (!state.pending[id] || lifetime.signal.aborted || tasks.get(id) !== task) {
        finishImport("cancelled")
        return ""
      }
      results.set(id, result)
      finishImport("success", { count: 1 })
      return result.root
    } catch (error) {
      finishImport(task.signal.aborted ? "cancelled" : "failure", { reason: "import" })
      if (state.pending[id] && !task.signal.aborted && tasks.get(id) === task) setState("pending", id, "error", error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      task.signal.removeEventListener("abort", cancelled)
      signal?.removeEventListener("abort", abort)
      if (tasks.get(id) === task) {
        tasks.delete(id)
        if (state.pending[id]) setState("pending", id, "busy", false)
      }
    }
  }
  const retry = async (id: string) => {
    const item = state.pending[id]
    if (!item?.file || item.busy) return
    trackInsight("addon-import-retry", { sessionId: props.sessionId })
    await download(item.file, () => {}).then(() => finish(id)).catch(() => {})
  }
  return <>
    <AddonMenu
      closeWhen={props.closeWhen} onOpen={props.onOpen}
      items={["skills", "assetLibrary", ...(props.workflowAvailable ? ["workflow"] : []), "plugins", "addAttachment", "insightMcp"]}
      strictAssetLibraryMessages
      cancelOnDispose skillsLoading={props.skillsLoading}
      skillConfig={{ panel: { octo_make: props.skills.platform, common: props.skills.custom } }}
      onSkillsOpen={props.loadSkills} selections={selections()}
      onSelect={selection => {
        if (selection.type === "skill") props.editor()?.insertMentions([selection])
      }}
      onDeselect={deselect}
      onAssetSelect={selection => {
        if (selection.type !== "file") return
        results.delete(selection.path)
        setState("pending", selection.path, { selection: { ...selection, id: selection.path } })
      }}
      onAssetDeselect={deselect} productId={props.productId}
      productTabDisabledReason={!props.productId ? "请先选择关联产品的项目" : !getDesktopApi()?.writeFileBuffer || !getDesktopApi()?.movePendingUploadToSession ? "请在桌面端导入产品资产" : undefined}
      onDownloadProductAsset={download} onUpdateMentionPath={finish}
      onAssetDownloadError={() => showToast({ title: "部分资产未导入", description: "成功项已保留，请重试或移除未完成项。" })}
      onAddAttachment={props.onAttachment} maxAttachments={props.maxAttachments} trackerModule="insight"
      slots={[
        ...(props.workflowAvailable
          ? ([
              {
                key: "workflow",
                render: ctx => (
                  <button
                    type="button"
                    class="addon-menu-item"
                    onClick={() => {
                      ctx.closeMenu()
                      props.onWorkflowIntent?.()
                    }}
                  >
                    <span class="addon-menu-item-icon"><Icon name="fork" size="small" /></span>
                    <span class="addon-menu-item-text">{language.t("prompt.workflow.menu")}</span>
                  </button>
                ),
              },
            ] as AddonMenuSlot[])
          : []),
        {
          key: "plugins",
          render: ctx => (
            <PluginToolMenu
              sessionId={props.sessionId}
              selection={props.pluginToolSelection}
              active={ctx.active()}
              onToggle={() => ctx.togglePanel()}
              onSelect={props.onPluginToolSelect}
              onClear={props.onPluginToolClear}
              onOpenPlugins={props.onOpenPlugins}
              onClose={() => ctx.closeMenu()}
            />
          ),
        },
        {
          key: "insightMcp",
          render: ctx => <McpToolMenu active={ctx.active()} onToggle={ctx.togglePanel} selection={props.mcpSelection}
            onOpen={() => tracker.interaction({ module: "insight", name: "mcp-chip-open" })}
            onSelect={selection => { ctx.closeMenu(); props.onMcpSelect(selection) }}
            onClear={() => { ctx.closeMenu(); props.onMcpClear(); props.editor()?.focus() }} />,
        },
      ]}
    />
    <Show when={Object.keys(state.pending).length > 0}>
      <div class="insight-addon-pending" role="status">
        <For each={Object.keys(state.pending)}>{id =>
          <Show when={state.pending[id]}>{item => <div>
            <span>{item().selection.filename}：{item().error ?? (item().busy ? "导入中…" : "等待导入")}</span>
            <Show when={item().file && !item().busy}><button type="button" onClick={() => void retry(id)}>重试</button></Show>
            <button type="button" onClick={() => deselect(item().selection)}>移除</button>
          </div>}</Show>
        }</For>
      </div>
    </Show>
  </>
}
