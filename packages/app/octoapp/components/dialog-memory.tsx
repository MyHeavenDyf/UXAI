import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type Component, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Select } from "@opencode-ai/ui/select"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useProjectDir } from "@/hooks/use-project-dir"
import { ensureSuccess } from "./settings-memory-list"
import { createMemoryToggle, memoryEnabledOf, memoryInfoOf } from "./settings-memory-toggle"
import {
  createMemoryDialog,
  displayTitle,
  emptyForm,
  formOf,
  formatTime,
  matchesQuery,
  type MemoryForm,
  type MemoryRow,
  type MemoryScope,
  type MemoryType,
} from "./memory-dialog-store"

const DESIGN_AGENTS = new Set(["octo_make", "octo_make_plan", "ict_pattern", "octo_design", "octo_code"])
const SCOPES: readonly MemoryScope[] = ["personal", "project"]
const TYPES: readonly MemoryType[] = ["user", "feedback", "project", "reference"]
const TYPE_KEYS = {
  user: "memory.dialog.type.user",
  feedback: "memory.dialog.type.feedback",
  project: "memory.dialog.type.project",
  reference: "memory.dialog.type.reference",
} as const
const COLUMN_KEYS = {
  name: "memory.dialog.column.name",
  session: "memory.dialog.column.session",
  scope: "memory.dialog.column.scope",
  type: "memory.dialog.column.type",
  origin: "memory.dialog.column.origin",
  updated: "memory.dialog.column.updated",
  actions: "memory.dialog.column.actions",
} as const
const COLUMNS: Array<{ key: keyof typeof COLUMN_KEYS; width: string }> = [
  { key: "name", width: "28.6%" },
  { key: "session", width: "19.6%" },
  { key: "scope", width: "9.8%" },
  { key: "type", width: "9.8%" },
  { key: "origin", width: "9.8%" },
  { key: "updated", width: "12.8%" },
  { key: "actions", width: "9.8%" },
]

// 色值与尺寸取自设计稿(记忆对话框);按钮、下拉框沿用设置页签的组件样式
const text = "#191919"
const muted = "#777777"
const disabled = "#c9c9c9"
const line = "#dfdfdf"
const primary = "#0a59f7"
const subtle = "rgba(0, 0, 0, 0.03)"

// Tag 色值取自设计稿(彩色标签浅色背景组件)
const SCOPE_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  personal: { background: "#fde6fc", color: "#9f1c8d" }, // 全局 - 粉红色
  project: { background: "rgba(28, 148, 164, 0.15)", color: "#094c57" }, // 项目 - 青色
}
const TYPE_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  user: { background: "rgba(232, 207, 254, 0.6)", color: "#8a21bc" }, // 条件记忆 - 紫色
  feedback: { background: "rgba(213, 211, 253, 0.6)", color: "#281675" }, // 产物记忆 - 靛蓝色
  project: { background: "#dff4cc", color: "#316614" },
  reference: { background: "#fde2bd", color: "#954304" },
}
const ORIGIN_TAG_STYLES: Record<string, JSX.CSSProperties> = {
  user: { background: "rgba(208, 216, 253, 0.5)", color: "#1f55b5" }, // 用户上传 - 蓝色
  ai: { background: "rgba(188, 242, 219, 0.6)", color: "#036142" }, // AI总结 - 绿色
}

const scopeDisplayLabel = (scope: MemoryScope, t: (k: string) => string) =>
  t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")
const typeDisplayLabel = (type: string, t: (k: string) => string) => {
  const matched = TYPES.find((candidate) => candidate === type)
  return t(matched ? TYPE_KEYS[matched] : "memory.dialog.type.project")
}
const originDisplayLabel = (origin: string, t: (k: string) => string) =>
  t(origin === "user" ? "memory.dialog.origin.user" : "memory.dialog.origin.ai")

// 横幅内「新增记忆」按钮:按设计稿「按钮.s2 / 默认尺寸·默认」(节点 2:57143)——
// 32px 高、胶囊圆角、5px 16px 内边距、最小宽 88px、白字 14/22 字重 400、无边框。
// 不能复用 delete-dialog-btn(4px 圆角、固定 88px 宽,且全是 !important 无法覆盖)
const createButtonStyle: JSX.CSSProperties = {
  "min-width": "88px",
  "max-width": "200px",
  padding: "5px 16px",
  "border-radius": "999px",
  border: "none",
  background: "#0a59f7",
  color: "#ffffff",
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
}
// 弹窗内其他主按钮沿用全局 delete-dialog-btn
const dialogButtonClass = "delete-dialog-btn"
const dialogPrimaryButtonClass = "delete-dialog-btn delete-dialog-btn-primary"

const cell = (padding: string): JSX.CSSProperties => ({
  border: `1px solid ${line}`,
  "vertical-align": "middle",
  "font-size": "14px",
  "line-height": "22px",
  color: text,
  "text-align": "left",
  padding,
  "white-space": "nowrap",
  overflow: "hidden",
  "text-overflow": "ellipsis",
  background: "#ffffff",
})

const fieldLabel: JSX.CSSProperties = { "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)" }
// 表单字段容器: 标签与下拉框纵向排列,间距 4px(与设计稿选择框区域一致)
const formFieldStyle: JSX.CSSProperties = { display: "flex", "flex-direction": "column", gap: "4px" }
// 表单下拉框触发器: 参考 dialog-project-onboarding 的版本选择器,
// 白底、描边、8px 圆角;高度 48px 取自设计稿
const formSelectStyle: JSX.CSSProperties = {
  width: "100%",
  "min-width": "0",
  "justify-content": "space-between",
  height: "48px",
  "border-radius": "8px",
  "font-size": "14px",
  "line-height": "22px",
  "font-weight": 400,
  border: "1px solid rgba(0, 0, 0, 0.15)",
  background: "#ffffff",
  color: "#191919",
  padding: "9px 12px",
  "box-sizing": "border-box",
  cursor: "pointer",
}
// 与设置页签的 Select 相同的触发器,宽度撑满所在容器
const selectStyle: JSX.CSSProperties = { width: "100%", "min-width": "0", "justify-content": "space-between" }
const cellSelectStyle: JSX.CSSProperties = { width: "100%", "min-width": "0", padding: "0 6px 0 9px" }
const dialogTitle: JSX.CSSProperties = { "font-size": "20px", "line-height": "22px", "font-weight": 600, color: text }
const dialogActions: JSX.CSSProperties = { display: "flex", "justify-content": "flex-end", gap: "8px" }

const MemoryTag = (props: { styles: JSX.CSSProperties; children: JSX.Element }) => (
  <span
    style={{
      display: "inline-flex",
      "align-items": "center",
      height: "20px",
      padding: "0 8px",
      "border-radius": "4px",
      "font-size": "12px",
      "line-height": "20px",
      "white-space": "nowrap",
      ...props.styles,
    }}
  >
    {props.children}
  </span>
)

// 弹窗系统不支持嵌套:编辑、确认、提示都作为记忆对话框内部的浮层
const Modal = (props: {
  width: number
  radius: number
  shadow: string
  padding: string
  onClose: () => void
  children: JSX.Element
}) => (
  <div
    data-memory-modal-overlay
    style={{
      position: "fixed",
      inset: "0",
      "z-index": "60",
      background: "rgba(0, 0, 0, 0.32)",
      display: "flex",
      "align-items": "center",
      "justify-content": "center",
    }}
    onPointerDown={(e) => {
      if (e.target === e.currentTarget) props.onClose()
    }}
  >
    <div
      data-memory-modal
      style={{
        width: `${props.width}px`,
        "max-width": "calc(100vw - 32px)",
        "max-height": "calc(100vh - 32px)",
        overflow: "auto",
        background: "#ffffff",
        "border-radius": `${props.radius}px`,
        padding: props.padding,
        "box-shadow": props.shadow,
        "box-sizing": "border-box",
      }}
    >
      {props.children}
    </div>
  </div>
)

const errorMessage = (error: unknown, fallback: string) => {
  if (!error || typeof error !== "object") return fallback
  const data = (error as { data?: { message?: unknown } }).data
  const message =
    (error as { message?: unknown }).message ?? (data && typeof data === "object" ? data.message : undefined)
  return typeof message === "string" && message ? message : fallback
}

// SDK 生成的字段类型比界面所需的更宽(数值字面量联合),此处收窄为界面模型
const memoryRow = (row: unknown) => row as MemoryRow
const memoryRows = (rows: unknown) => rows as MemoryRow[]

export const DialogMemory: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const navigate = useNavigate()
  const projectDir = useProjectDir()
  const [ui, setUi] = createStore<{
    query: string
    sessions: Session[]
    editor?: { row?: MemoryRow; form: MemoryForm }
    confirm?: MemoryRow
    notice?: string
  }>({ query: "", sessions: [] })

  // Tab 状态:"overview"=记忆全景, "categories"=记忆类目
  const [activeTab, setActiveTab] = createSignal<"overview" | "categories">("categories")

  // 记忆全景的「自动记忆」开关:与设置-记忆管理完全同一套(读取 memory.enabled,
  // 乐观翻转 + 并发锁 + 保存后校验),两处入口操作的是同一份配置
  const memoryEnabled = () => memoryEnabledOf(memoryInfoOf(globalSync.data.config))
  const memoryToggle = createMemoryToggle({
    configReady: () => globalSync.configReady,
    updateConfig: globalSync.updateConfig,
    refreshConfig: globalSync.refreshConfig,
    syncFailed: () => language.t("settings.memory.syncFailed"),
    onError: (message) =>
      showToast({ variant: "error", title: language.t("common.requestFailed"), description: message }),
  })

  const t = (key: Parameters<typeof language.t>[0]) => language.t(key)
  const client = (directory: string) => globalSDK.createClient({ directory })

  const store = createMemoryDialog({
    directory: projectDir,
    load: async (directory) => memoryRows((await client(directory).memory.list({ scope: "all" })).data),
    remove: async (directory, row) => {
      ensureSuccess(
        (await client(directory).memory.remove({ topic: row.topic, scope: row.scope })).data,
        t("memory.dialog.removeFailed"),
      )
    },
    save: async (directory, form, current) => {
      const sdk = client(directory)
      const body = {
        title: form.title.trim(),
        content: form.content.trim(),
        type: form.type,
        // 表单不再提供来源:编辑时原样保留已存的值,新增的记忆没有来源
        source: current?.source ?? "",
        session_id: form.sessionId,
      }
      const result = current
        ? await sdk.memory.update({ ...body, topic: current.topic, query_scope: current.scope, body_scope: form.scope })
        : await sdk.memory.create({ ...body, scope: form.scope })
      if (!result.data) throw new Error(errorMessage(result.error, t("memory.dialog.saveFailed")))
      return memoryRow(result.data)
    },
    onError: (message) => showToast({ variant: "error", title: t("common.requestFailed"), description: message }),
  })

  const isSameRow = (a?: MemoryRow, b?: MemoryRow) => !!a && !!b && a.topic === b.topic && a.scope === b.scope
  const scopeLabel = (scope: MemoryScope) =>
    t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")
  const typeLabel = (type: string) => {
    const matched = TYPES.find((candidate) => candidate === type)
    return t(matched ? TYPE_KEYS[matched] : "memory.dialog.type.project")
  }
  const filtered = createMemo(() => store.store.rows.filter((row) => matchesQuery(row, ui.query)))

  const closeEditor = () => setUi("editor", undefined)
  const openCreate = () => setUi("editor", { form: emptyForm() })
  const openEdit = (row: MemoryRow) => setUi("editor", { row, form: formOf(row) })
  const askRemove = (row: MemoryRow) => setUi("confirm", row)

  const remove = async (row: MemoryRow) => {
    setUi("confirm", undefined)
    if (!(await store.remove(row))) return
    if (isSameRow(ui.editor?.row, row)) closeEditor()
    showToast({ variant: "success", title: t("memory.dialog.removed") })
  }

  const submit = async () => {
    const editor = ui.editor
    if (!editor) return
    if (!editor.form.title.trim() || !editor.form.content.trim()) {
      showToast({
        variant: "error",
        title: t(
          editor.form.title.trim() ? "memory.dialog.editor.contentRequired" : "memory.dialog.editor.titleRequired",
        ),
      })
      return
    }
    if (await store.save(editor.form, editor.row)) {
      closeEditor()
      showToast({ variant: "success", title: t("memory.dialog.saved") })
    }
  }

  const changeScope = async (row: MemoryRow, scope: MemoryScope) => {
    if (scope !== row.scope && (await store.save({ ...formOf(row), scope }, row))) {
      showToast({ variant: "success", title: t("memory.dialog.saved") })
    }
  }

  const jump = async (row: MemoryRow) => {
    const sessionID = row.source_session_id
    const directory = projectDir()
    if (!sessionID || !directory) return
    const result = await client(directory).session.get({ sessionID, directory })
    const session = result.data
    if (!session) return setUi("notice", t("memory.dialog.sessionDeleted"))
    dialog.close()
    navigate(`${DESIGN_AGENTS.has(session.agent ?? "") ? "/make" : "/insight"}/${sessionID}`)
  }

  createEffect(on(projectDir, () => void store.refresh()))

  createEffect(
    on(
      () => ui.editor !== undefined,
      async (open) => {
        const directory = projectDir()
        if (!open || ui.sessions.length > 0 || !directory) return
        const result = await client(directory).session.list({ directory, roots: true, limit: 100 })
        setUi("sessions", result.data ?? [])
      },
    ),
  )

  // 自动提取时标题可能还没生成:没有标题快照的来源会话按当前标题补齐
  createEffect(
    on(
      () => store.store.rows.filter((row) => row.source_session_id && !row.source_session_title).length,
      async () => {
        const directory = projectDir()
        for (const row of store.store.rows) {
          if (!row.source_session_id || row.source_session_title || !directory) continue
          const result = await client(directory).session.get({ sessionID: row.source_session_id, directory })
          const title = result.data?.title
          if (title) store.setSessionTitle(row, title)
        }
      },
    ),
  )

  // 浮层打开时 Esc 只关闭最上层浮层(捕获阶段拦截,避免同时关闭外层对话框)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return
    if (ui.notice || ui.confirm || ui.editor) e.stopPropagation()
    if (ui.notice) return setUi("notice", undefined)
    if (ui.confirm) return setUi("confirm", undefined)
    if (ui.editor) closeEditor()
  }
  onMount(() => window.addEventListener("keydown", onKeyDown, true))
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))

  const form = () => ui.editor?.form
  const setForm = <K extends keyof MemoryForm>(key: K, value: MemoryForm[K]) => setUi("editor", "form", key, value)
  const scopeOptions = () => SCOPES.map((id) => ({ id, label: scopeLabel(id) }))
  const typeOptions = () => TYPES.map((id) => ({ id, label: typeLabel(id) }))
  const sessionOptions = () => [
    { id: "", title: t("memory.dialog.noSession") },
    ...ui.sessions.map((session) => ({ id: session.id, title: session.title?.trim() || session.id })),
  ]
  const originKey = (row: MemoryRow) =>
    row.origin === "user" ? "memory.dialog.origin.user" : "memory.dialog.origin.ai"

  return (
    <Dialog size="x-large" transition class="memory-dialog" style={{ height: "100%" }}>
      <style>{`
        [data-slot="dialog-container"]:has(.memory-dialog) {
          width: min(calc(100vw - 32px), 1400px) !important;
          height: min(calc(100vh - 32px), 800px) !important;
        }
        .memory-dialog {
          border-radius: 20px !important;
          background: #fff !important;
          box-shadow: 0 16px 48px 0 rgba(0, 0, 0, 0.16) !important;
        }
        .memory-dialog input::placeholder,
        .memory-dialog textarea::placeholder {
          color: #aeaeae;
        }
        /* 记忆全景的自动记忆开关:几何与配色与设置弹窗内的开关完全一致
           (规则仅限本弹窗的 .memory-overview-switch,不影响其他开关) */
        .memory-dialog .memory-overview-switch [data-slot="switch-control"] {
          width: 38px !important;
          height: 20px !important;
          border-radius: 999px !important;
          background: #c2c2c2 !important;
          border: none !important;
        }
        .memory-dialog .memory-overview-switch [data-slot="switch-thumb"] {
          width: 16px !important;
          height: 16px !important;
          border-radius: 999px !important;
          background: #fff !important;
          box-shadow: 0 0 4px 0 rgba(0, 0, 0, 0.4) !important;
          border: none !important;
          transform: translateX(2px) !important;
        }
        .memory-dialog .memory-overview-switch [data-checked] [data-slot="switch-control"] {
          background: #0a59f7 !important;
          border: none !important;
        }
        .memory-dialog .memory-overview-switch [data-checked] [data-slot="switch-thumb"] {
          transform: translateX(20px) !important;
          border: none !important;
        }
      `}</style>
      <div
        data-memory-dialog
        style={{ display: "flex", "flex-direction": "column", width: "100%", height: "100%", "min-height": "0" }}
      >
        <div
          data-memory-titlebar
          style={{
            height: "64px",
            "flex-shrink": 0,
            display: "flex",
            "align-items": "center",
            gap: "16px",
            padding: "16px",
            "border-bottom": `1px solid ${line}`,
            "box-sizing": "border-box",
          }}
        >
          <span style={{ "font-size": "16px", "line-height": "24px", "font-weight": 700, color: text, flex: "1" }}>
            {t("memory.dialog.title")}
          </span>
          <div style={{ display: "flex", "align-items": "center", gap: "24px", "flex-shrink": 0 }}>
            {/* 与设置页签的搜索框同一套(见 settings-memory.tsx) */}
            <div
              style={{
                display: "flex",
                "align-items": "center",
                gap: "10px",
                padding: "9px 16px 9px 9px",
                background: "#ffffff",
                border: `1px solid ${line}`,
                "border-radius": "999px",
                width: "220px",
                "flex-shrink": 0,
                "box-sizing": "border-box",
              }}
            >
              <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
              <TextField
                data-action="memory-dialog-search"
                variant="ghost"
                type="text"
                value={ui.query}
                onChange={(value) => setUi("query", value)}
                placeholder={t("memory.dialog.search.placeholder")}
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
                class="flex-1 min-w-0"
              />
              <Show when={ui.query}>
                <IconButton icon="circle-x" variant="ghost" onClick={() => setUi("query", "")} />
              </Show>
            </div>
            <IconButton
              data-action="memory-dialog-close"
              icon="close-small"
              variant="ghost"
              size="small"
              style={{ color: text, "margin-right": "-2px" }}
              aria-label={t("memory.dialog.close")}
              onClick={() => dialog.close()}
            />
          </div>
        </div>

        <div style={{ display: "flex", flex: "1", "min-height": "0" }}>
          <aside
            data-memory-nav
            style={{
              width: "240px",
              "flex-shrink": 0,
              padding: "8px 16px 16px",
              "border-right": `1px solid ${line}`,
              "box-sizing": "border-box",
            }}
          >
            {/* 记忆全景 tab */}
            <div
              data-action="memory-dialog-tab-overview"
              onClick={() => setActiveTab("overview")}
              style={{
                display: "flex",
                "align-items": "center",
                gap: "8px",
                height: "40px",
                padding: "8px 16px",
                "border-radius": "8px",
                background: activeTab() === "overview" ? "rgba(10, 89, 247, 0.08)" : "transparent",
                "font-size": "14px",
                "line-height": "22px",
                color: activeTab() === "overview" ? primary : "rgba(0, 0, 0, 0.6)",
                cursor: "pointer",
                "box-sizing": "border-box",
                "margin-bottom": "4px",
              }}
            >
              <img src="/memory-overview.svg" width={16} height={16} alt="" />
              <span>{t("memory.dialog.tab.overview")}</span>
            </div>
            {/* 记忆类目 tab */}
            <div
              data-action="memory-dialog-tab-categories"
              onClick={() => setActiveTab("categories")}
              style={{
                position: "relative",
                display: "flex",
                "align-items": "center",
                gap: "8px",
                height: "40px",
                padding: "8px 16px",
                "border-radius": "8px",
                background: activeTab() === "categories" ? "rgba(10, 89, 247, 0.08)" : "transparent",
                "font-size": "14px",
                "line-height": "22px",
                color: activeTab() === "categories" ? primary : "rgba(0, 0, 0, 0.6)",
                cursor: "pointer",
                "box-sizing": "border-box",
              }}
            >
              <img src="/memory-categories.svg" width={16} height={16} alt="" />
              <span>{t("memory.dialog.tab.categories")}</span>
              <Show when={activeTab() === "categories"}>
                <span
                  style={{
                    position: "absolute",
                    right: "8px",
                    top: "8px",
                    width: "4px",
                    height: "24px",
                    "border-radius": "999px",
                    background: primary,
                  }}
                />
              </Show>
            </div>
          </aside>

          <section
            data-memory-content
            style={{
              flex: "1",
              "min-width": "0",
              "min-height": "0",
              display: "flex",
              "flex-direction": "column",
              gap: "24px",
              padding: "24px",
              "box-sizing": "border-box",
            }}
          >
            <Show when={activeTab() === "overview"}>
              {/* 记忆全景内容 */}
              <div style={{ "flex-shrink": 0, display: "flex", "flex-direction": "column", gap: "12px" }}>
                <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 700, color: text }}>
                  {t("memory.dialog.tab.overview")}
                </span>
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "12px",
                    padding: "16px",
                    "border-radius": "12px",
                    background: subtle,
                  }}
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": "0" }}>
                    <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 500, color: text }}>
                      {t("memory.dialog.overview.card.title")}
                    </span>
                    <span style={{ "font-size": "12px", "line-height": "20px", color: muted }}>
                      {t("memory.dialog.overview.card.description")}
                    </span>
                  </div>
                  {/* 开关与设置-记忆管理同一套:读取真实配置,乐观翻转,pending/配置未就绪时禁用 */}
                  <div
                    data-action="memory-dialog-overview-toggle"
                    class="memory-overview-switch"
                    style={{ display: "flex", "align-items": "center", "flex-shrink": 0 }}
                  >
                    <Switch
                      checked={memoryToggle.optimistic() ?? memoryEnabled()}
                      disabled={memoryToggle.pending() || !globalSync.configReady}
                      onChange={memoryToggle.toggle}
                      aria-label={t("memory.dialog.overview.card.title")}
                    />
                  </div>
                </div>
              </div>
            </Show>

            <Show when={activeTab() === "categories"}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "24px", flex: "1", "min-height": "0" }}>
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "12px",
                    padding: "16px",
                    "border-radius": "12px",
                    background: subtle,
                    "flex-shrink": 0,
                  }}
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": "0" }}>
                    <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 500, color: text }}>
                      {t("memory.dialog.card.title")}
                    </span>
                    <span style={{ "font-size": "12px", "line-height": "20px", color: muted }}>
                      {t("memory.dialog.card.description")}
                      {t("memory.dialog.card.learnMore")}
                    </span>
                  </div>
                  <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-shrink": 0 }}>
                    <Button
                      data-action="memory-dialog-create"
                      size="large"
                      variant="primary"
                      style={createButtonStyle}
                      onClick={openCreate}
                    >
                      {t("memory.dialog.action.create")}
                    </Button>
                  </div>
                </div>

                <div data-memory-table style={{ flex: "1", "min-height": "0", overflow: "auto", "border-radius": "12px" }}>
              <table style={{ width: "100%", "border-collapse": "collapse", "table-layout": "fixed" }}>
                <colgroup>
                  <For each={COLUMNS}>{(column) => <col style={{ width: column.width }} />}</For>
                </colgroup>
                <thead>
                  <tr>
                    <For each={COLUMNS}>
                      {(column, index) => (
                        <th
                          scope="col"
                          style={{
                            position: "relative",
                            height: "48px",
                            padding: "9px 16px 9px 9px",
                            background: "#ffffff",
                            "border-bottom": `1px solid ${line}`,
                            "text-align": "left",
                            "font-size": "14px",
                            "line-height": "22px",
                            // 设计稿:作用范围、操作两列表头加粗,其余常规
                            "font-weight": column.key === "scope" || column.key === "actions" ? 500 : 400,
                            color: text,
                            ...(index() === 0 ? { "padding-left": "16px" } : {}),
                          }}
                        >
                          <Show when={index() > 0}>
                            <span
                              aria-hidden="true"
                              style={{
                                position: "absolute",
                                left: "0",
                                top: "14px",
                                width: "1px",
                                height: "12px",
                                "border-radius": "999px",
                                background: "#c9c9c9",
                              }}
                            />
                          </Show>
                          <span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
                            {t(COLUMN_KEYS[column.key])}
                            <Show when={column.key === "scope"}>
                              <Icon name="pencil-line" size="small" style={{ color: "#777777" }} />
                            </Show>
                          </span>
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={filtered()}>
                    {(row) => (
                      <tr data-memory-row style={{ height: "48px", cursor: "pointer" }} onClick={() => openEdit(row)}>
                        <td style={cell("9px 16px")} title={displayTitle(row)}>
                          {displayTitle(row)}
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <Show
                            when={row.source_session_id}
                            fallback={<span style={{ color: disabled }}>{t("memory.dialog.noSession")}</span>}
                          >
                            <button
                              type="button"
                              data-action="memory-dialog-jump"
                              title={row.source_session_title || row.source_session_id}
                              style={{
                                display: "inline-flex",
                                "align-items": "center",
                                gap: "4px",
                                "max-width": "100%",
                                border: "none",
                                background: "none",
                                padding: "0",
                                cursor: "pointer",
                                color: text,
                                "font-size": "14px",
                                "line-height": "22px",
                              }}
                              onClick={(e) => {
                                e.stopPropagation()
                                void jump(row)
                              }}
                            >
                              <span
                                style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}
                              >
                                {row.source_session_title || row.source_session_id}
                              </span>
                              <Icon name="square-arrow-top-right" size="small" class="flex-shrink-0" />
                            </button>
                          </Show>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={SCOPE_TAG_STYLES[row.scope] ?? SCOPE_TAG_STYLES.project}>
                            {scopeDisplayLabel(row.scope, t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={TYPE_TAG_STYLES[row.type] ?? TYPE_TAG_STYLES.project}>
                            {typeDisplayLabel(row.type, t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <MemoryTag styles={ORIGIN_TAG_STYLES[(row.origin ?? "ai") === "user" ? "user" : "ai"]}>
                            {originDisplayLabel(row.origin ?? "ai", t)}
                          </MemoryTag>
                        </td>
                        <td style={cell("9px 16px 9px 9px")}>{formatTime(row.time_updated)}</td>
                        <td style={cell("9px 16px 9px 9px")}>
                          <IconButton
                            data-action="memory-dialog-remove"
                            icon="trash"
                            variant="ghost"
                            disabled={store.store.busy || store.store.loading}
                            aria-label={t("memory.dialog.remove")}
                            onClick={(e) => {
                              e.stopPropagation()
                              askRemove(row)
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <Show when={!store.store.loading && filtered().length === 0}>
                {/* 与设置页签的空态同一套(见 settings-memory.tsx) */}
                <div class="flex flex-col items-center justify-center py-12 text-center">
                  <span class="text-14-regular text-text-weak">
                    {t(ui.query.trim() ? "memory.dialog.emptySearch" : "memory.dialog.empty")}
                  </span>
                </div>
              </Show>
            </div>
              </div>
            </Show>
          </section>
        </div>
      </div>

      <Show when={ui.editor}>
        <Modal width={480} radius={12} shadow="0 4px 16px 0 rgba(0, 0, 0, 0.08)" padding="16px" onClose={closeEditor}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            {/* 标题行: 与设计稿一致 — 粗体标题 + 关闭图标,两端对齐 */}
            <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between" }}>
              <TextField
                data-action="memory-editor-title"
                variant="ghost"
                value={form()?.title}
                onChange={(value) => setForm("title", value)}
                placeholder={t("memory.dialog.editor.titlePlaceholder")}
                class="flex-1 min-w-0"
                style={{ "font-size": "14px", "line-height": "22px", "font-weight": 700, color: text }}
              />
              <IconButton
                data-action="memory-editor-close"
                icon="close-small"
                variant="ghost"
                size="small"
                style={{ color: "rgba(0, 0, 0, 0.6)", "flex-shrink": 0 }}
                aria-label={t("memory.dialog.close")}
                onClick={closeEditor}
              />
            </div>
            {/* 内容区: 白色背景 + 描边 + 8px 圆角,参考 dialog-project-onboarding 选择框样式 */}
            <TextField
              data-action="memory-editor-content"
              multiline
              value={form()?.content}
              onChange={(value) => setForm("content", value)}
              placeholder={t("memory.dialog.editor.contentPlaceholder")}
              style={{
                height: "160px",
                "min-height": "160px",
                resize: "vertical",
                color: text,
                background: "#ffffff",
                border: "1px solid rgba(0, 0, 0, 0.15)",
                "border-radius": "8px",
              }}
            />
            {/* 下拉字段: 去掉 triggerVariant="settings"(selector 图标),改用默认 chevron-down;
                样式对齐设计稿选择框 — 白底、描边、8px 圆角、48px 高 */}
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.type")}</div>
              <Select
                data-action="memory-editor-type"
                options={typeOptions()}
                current={typeOptions().find((option) => option.id === form()?.type)}
                value={(option) => option.id}
                label={(option) => option.label}
                onSelect={(option) => {
                  if (option) setForm("type", option.id)
                }}
                variant="secondary"
                size="small"
                triggerStyle={formSelectStyle}
              />
            </div>
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.scope")}</div>
              <Select
                data-action="memory-editor-scope"
                options={scopeOptions()}
                current={scopeOptions().find((option) => option.id === form()?.scope)}
                value={(option) => option.id}
                label={(option) => option.label}
                onSelect={(option) => {
                  if (option) setForm("scope", option.id)
                }}
                variant="secondary"
                size="small"
                triggerStyle={formSelectStyle}
              />
            </div>
            <div style={formFieldStyle}>
              <div style={fieldLabel}>{t("memory.dialog.editor.session")}</div>
              <Select
                data-action="memory-editor-session"
                options={sessionOptions()}
                current={sessionOptions().find((option) => option.id === form()?.sessionId)}
                value={(option) => option.id}
                label={(option) => option.title}
                onSelect={(option) => setForm("sessionId", option?.id ?? "")}
                variant="secondary"
                size="small"
                triggerStyle={formSelectStyle}
              />
            </div>
            {/* 底部按钮: 删除(红底次要) / 取消(灰底次要) / 保存(蓝色主按钮), pill 形 */}
            <div style={dialogActions}>
              <Show when={ui.editor?.row}>
                <Button
                  data-action="memory-editor-delete"
                  size="large"
                  variant="ghost"
                  class={dialogButtonClass}
                  onClick={() => askRemove(ui.editor!.row!)}
                >
                  {t("memory.dialog.delete")}
                </Button>
              </Show>
              <Button
                data-action="memory-editor-cancel"
                size="large"
                variant="ghost"
                class={dialogButtonClass}
                onClick={closeEditor}
              >
                {t("memory.dialog.cancel")}
              </Button>
              <Button
                data-action="memory-editor-save"
                size="large"
                variant="primary"
                class={dialogPrimaryButtonClass}
                disabled={store.store.busy}
                onClick={() => void submit()}
              >
                {t("memory.dialog.save")}
              </Button>
            </div>
          </div>
        </Modal>
      </Show>

      <Show when={ui.confirm}>
        {(row) => (
          <Modal
            width={436}
            radius={20}
            shadow="0 16px 48px 0 rgba(0, 0, 0, 0.16)"
            padding="24px 32px"
            onClose={() => setUi("confirm", undefined)}
          >
            <div data-memory-confirm-title style={{ ...dialogTitle, "margin-bottom": "8px" }}>
              {t("memory.dialog.confirmRemove.title")}
            </div>
            <div style={{ "font-size": "14px", "line-height": "22px", color: text, "margin-bottom": "16px" }}>
              {t("memory.dialog.confirmRemove.description")}
            </div>
            <div style={dialogActions}>
              <Button
                data-action="memory-confirm-cancel"
                size="large"
                variant="ghost"
                class={dialogButtonClass}
                onClick={() => setUi("confirm", undefined)}
              >
                {t("memory.dialog.cancel")}
              </Button>
              <Button
                data-action="memory-confirm-delete"
                size="large"
                variant="primary"
                class={dialogPrimaryButtonClass}
                onClick={() => void remove(row())}
              >
                {t("memory.dialog.delete")}
              </Button>
            </div>
          </Modal>
        )}
      </Show>

      <Show when={ui.notice}>
        <Modal
          width={436}
          radius={20}
          shadow="0 16px 48px 0 rgba(0, 0, 0, 0.16)"
          padding="24px 32px"
          onClose={() => setUi("notice", undefined)}
        >
          <div data-memory-notice-title style={{ ...dialogTitle, "margin-bottom": "8px" }}>
            {t("memory.dialog.sessionDeletedTitle")}
          </div>
          <div style={{ "font-size": "14px", "line-height": "22px", color: text, "margin-bottom": "16px" }}>
            {ui.notice}
          </div>
          <div style={dialogActions}>
            <Button
              data-action="memory-notice-ok"
              size="large"
              variant="primary"
              class={dialogPrimaryButtonClass}
              onClick={() => setUi("notice", undefined)}
            >
              {t("memory.dialog.ok")}
            </Button>
          </div>
        </Modal>
      </Show>
    </Dialog>
  )
}
