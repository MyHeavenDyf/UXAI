import { For, Show, createEffect, createMemo, on, onCleanup, onMount, type Component, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Select } from "@opencode-ai/ui/select"
import { TextField } from "@opencode-ai/ui/text-field"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { useProjectDir } from "@/hooks/use-project-dir"
import { IconMemory1 } from "@/pages/_shell/icons"
import { ensureSuccess } from "./settings-memory-list"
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

const text = "rgba(0, 0, 0, 0.9)"
const textWeak = "rgba(0, 0, 0, 0.6)"
const textDisabled = "#c9c9c9"
const border = "#dfdfdf"
const primary = "#0a59f7"

const TAG_STYLES: Record<string, JSX.CSSProperties> = {
  "scope:personal": { background: "#fde6fc", color: "#b02a8a" },
  "scope:project": { background: "rgba(28, 148, 164, 0.15)", color: "#0e7c8c" },
  "type:user": { background: "rgba(213, 211, 253, 0.6)", color: "#5b4bc4" },
  "type:feedback": { background: "rgba(232, 207, 254, 0.6)", color: "#6b3fd4" },
  "type:project": { background: "rgba(208, 216, 253, 0.5)", color: "#3452c9" },
  "type:reference": { background: "rgba(188, 242, 219, 0.6)", color: "#13876a" },
  "origin:user": { background: "rgba(208, 216, 253, 0.5)", color: "#3452c9" },
  "origin:ai": { background: "rgba(188, 242, 219, 0.6)", color: "#13876a" },
}

const cell = (extra?: JSX.CSSProperties): JSX.CSSProperties => ({
  "font-size": "14px",
  "line-height": "22px",
  color: text,
  "text-align": "left",
  padding: "0 9px",
  "white-space": "nowrap",
  overflow: "hidden",
  "text-overflow": "ellipsis",
  ...extra,
})

const fieldLabel: JSX.CSSProperties = {
  "font-size": "14px",
  "line-height": "22px",
  color: text,
  "margin-bottom": "6px",
}
const selectStyle: JSX.CSSProperties = { width: "100%", "justify-content": "space-between" }
const modalTitle: JSX.CSSProperties = { "font-size": "16px", "line-height": "24px", "font-weight": 600, color: text }
const modalActions: JSX.CSSProperties = {
  display: "flex",
  "justify-content": "flex-end",
  gap: "12px",
  "margin-top": "24px",
}

const MemoryTag = (props: { kind: string; children: JSX.Element }) => (
  <span
    style={{
      display: "inline-flex",
      "align-items": "center",
      height: "24px",
      padding: "0 8px",
      "border-radius": "4px",
      "font-size": "14px",
      "line-height": "20px",
      "white-space": "nowrap",
      ...TAG_STYLES[props.kind],
    }}
  >
    {props.children}
  </span>
)

// 弹窗系统不支持嵌套:编辑、确认、提示都作为记忆对话框内部的浮层
const Modal = (props: { width: number; onClose: () => void; children: JSX.Element }) => (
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
        background: "#fff",
        "border-radius": "20px",
        padding: "16px",
        "box-shadow": "0 16px 48px 0 rgba(0, 0, 0, 0.16)",
      }}
    >
      {props.children}
    </div>
  </div>
)

// SDK 生成的字段类型比界面所需的更宽(数值字面量联合),此处收窄为界面模型
const memoryRow = (row: unknown) => row as MemoryRow
const memoryRows = (rows: unknown) => rows as MemoryRow[]

const errorMessage = (error: unknown, fallback: string) => {
  if (!error || typeof error !== "object") return fallback
  const data = (error as { data?: { message?: unknown } }).data
  const message =
    (error as { message?: unknown }).message ?? (data && typeof data === "object" ? data.message : undefined)
  return typeof message === "string" && message ? message : fallback
}

export const DialogMemory: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const navigate = useNavigate()
  const projectDir = useProjectDir()
  const [ui, setUi] = createStore<{
    query: string
    sessions: Session[]
    editor?: { row?: MemoryRow; form: MemoryForm }
    confirm?: MemoryRow
    range?: { row: MemoryRow; top: number; left: number }
    notice?: string
  }>({ query: "", sessions: [] })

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
        source: form.source.trim(),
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
  const closeRange = () => setUi("range", undefined)
  const openCreate = () => setUi("editor", { form: emptyForm() })
  const openEdit = (row: MemoryRow) => setUi("editor", { row, form: formOf(row) })
  const askRemove = (row: MemoryRow) => setUi("confirm", row)

  const remove = async (row: MemoryRow) => {
    setUi("confirm", undefined)
    closeRange()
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
    closeRange()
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

  const overlayOpen = () => !!(ui.notice || ui.confirm || ui.editor)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return
    if (overlayOpen()) e.stopPropagation()
    if (ui.notice) return setUi("notice", undefined)
    if (ui.confirm) return setUi("confirm", undefined)
    if (ui.editor) return closeEditor()
    closeRange()
  }
  const onPointerDown = (e: PointerEvent) => {
    const target = e.target
    if (ui.range && !(target instanceof Element && target.closest("[data-memory-range]"))) closeRange()
  }
  onMount(() => {
    window.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("pointerdown", onPointerDown, true)
  })
  onCleanup(() => {
    window.removeEventListener("keydown", onKeyDown, true)
    document.removeEventListener("pointerdown", onPointerDown, true)
  })

  const form = () => ui.editor?.form
  const setForm = <K extends keyof MemoryForm>(key: K, value: MemoryForm[K]) => setUi("editor", "form", key, value)
  const scopeOptions = () => SCOPES.map((id) => ({ id, label: scopeLabel(id) }))
  const typeOptions = () => TYPES.map((id) => ({ id, label: typeLabel(id) }))
  const sessionOptions = () => [
    { id: "", title: t("memory.dialog.noSession") },
    ...ui.sessions.map((session) => ({ id: session.id, title: session.title?.trim() || session.id })),
  ]
  const linkStyle: JSX.CSSProperties = { color: primary, "margin-left": "4px" }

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
      `}</style>
      <div
        data-memory-dialog
        style={{ display: "flex", "flex-direction": "column", width: "100%", height: "100%", "min-height": "0" }}
      >
        <div
          style={{
            height: "64px",
            "flex-shrink": 0,
            display: "flex",
            "align-items": "center",
            gap: "16px",
            padding: "0 24px 0 16px",
            "box-sizing": "border-box",
          }}
        >
          <span style={{ "font-size": "16px", "line-height": "24px", "font-weight": 700, color: text, flex: "1" }}>
            {t("memory.dialog.title")}
          </span>
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              width: "220px",
              height: "32px",
              padding: "0 12px",
              "border-radius": "8px",
              border: `1px solid ${border}`,
              background: "#fff",
              "box-sizing": "border-box",
              "flex-shrink": 0,
            }}
          >
            <Icon name="magnifying-glass" size="small" class="flex-shrink-0" style={{ color: "#aeaeae" }} />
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
              <IconButton icon="circle-x" variant="ghost" size="small" onClick={() => setUi("query", "")} />
            </Show>
          </div>
          <IconButton
            data-action="memory-dialog-close"
            icon="close-small"
            variant="ghost"
            size="small"
            aria-label={t("memory.dialog.close")}
            onClick={() => dialog.close()}
          />
        </div>

        <div style={{ display: "flex", flex: "1", "min-height": "0" }}>
          <aside
            data-memory-nav
            style={{
              width: "240px",
              "flex-shrink": 0,
              padding: "8px 16px",
              "border-right": `1px solid ${border}`,
              "box-sizing": "border-box",
            }}
          >
            <div
              data-action="memory-dialog-tab-categories"
              style={{
                position: "relative",
                display: "flex",
                "align-items": "center",
                gap: "12px",
                height: "40px",
                padding: "0 24px 0 16px",
                "border-radius": "8px",
                background: "rgba(10, 89, 247, 0.08)",
                "font-size": "14px",
                "line-height": "22px",
                color: primary,
              }}
            >
              <IconMemory1 size={16} />
              <span>{t("memory.dialog.tab.categories")}</span>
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
              gap: "20px",
              padding: "20px",
              "box-sizing": "border-box",
            }}
          >
            <div
              style={{
                "flex-shrink": 0,
                display: "flex",
                "align-items": "center",
                "justify-content": "space-between",
                gap: "16px",
                padding: "17px 16px",
                "border-radius": "12px",
                background: "rgba(0, 0, 0, 0.03)",
              }}
            >
              <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": "0" }}>
                <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 500, color: text }}>
                  {t("memory.dialog.card.title")}
                </span>
                <span style={{ "font-size": "12px", "line-height": "20px", color: textWeak }}>
                  {t("memory.dialog.card.description")}
                  <span style={linkStyle}>{t("memory.dialog.card.learnMore")}</span>
                </span>
              </div>
              <Button
                data-action="memory-dialog-create"
                size="small"
                variant="primary"
                icon="plus"
                onClick={openCreate}
                style={{ "border-radius": "999px", height: "32px", padding: "0 16px", "flex-shrink": 0 }}
              >
                {t("memory.dialog.action.create")}
              </Button>
            </div>

            <div
              data-memory-table
              style={{
                flex: "1",
                "min-height": "0",
                overflow: "auto",
                border: `1px solid ${border}`,
                "border-radius": "12px",
              }}
            >
              <table style={{ width: "100%", "border-collapse": "collapse", "table-layout": "fixed" }}>
                <colgroup>
                  <For each={COLUMNS}>{(column) => <col style={{ width: column.width }} />}</For>
                </colgroup>
                <thead>
                  <tr style={{ height: "40px" }}>
                    <For each={COLUMNS}>
                      {(column) => (
                        <th
                          scope="col"
                          style={cell({
                            "font-weight": 500,
                            padding: column.key === "name" ? "0 16px" : "0 9px",
                            "border-bottom": `1px solid ${border}`,
                          })}
                        >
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
                      <tr
                        data-memory-row
                        style={{ height: "48px", cursor: "pointer", "border-top": `1px solid ${border}` }}
                        onClick={() => openEdit(row)}
                      >
                        <td style={cell({ padding: "0 16px" })} title={displayTitle(row)}>
                          {displayTitle(row)}
                        </td>
                        <td style={cell()}>
                          <Show
                            when={row.source_session_id}
                            fallback={<span style={{ color: textDisabled }}>{t("memory.dialog.noSession")}</span>}
                          >
                            <button
                              type="button"
                              data-action="memory-dialog-jump"
                              title={row.source_session_title || row.source_session_id}
                              style={{
                                display: "inline-flex",
                                "align-items": "center",
                                gap: "6px",
                                "max-width": "100%",
                                border: "none",
                                background: "none",
                                padding: "0",
                                cursor: "pointer",
                                color: text,
                                "font-size": "14px",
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
                        <td style={cell()}>
                          <div data-memory-range style={{ display: "inline-block" }}>
                            <button
                              type="button"
                              data-action="memory-dialog-scope"
                              disabled={store.store.busy}
                              style={{ border: "none", background: "none", padding: "0", cursor: "pointer" }}
                              onClick={(e) => {
                                e.stopPropagation()
                                const rect = e.currentTarget.getBoundingClientRect()
                                setUi(
                                  "range",
                                  isSameRow(ui.range?.row, row)
                                    ? undefined
                                    : { row, top: rect.bottom + 4, left: rect.left },
                                )
                              }}
                            >
                              <MemoryTag kind={`scope:${row.scope}`}>{scopeLabel(row.scope)}</MemoryTag>
                            </button>
                          </div>
                        </td>
                        <td style={cell()}>
                          <MemoryTag kind={`type:${row.type}`}>{typeLabel(row.type)}</MemoryTag>
                        </td>
                        <td style={cell()}>
                          <MemoryTag kind={`origin:${row.origin === "user" ? "user" : "ai"}`}>
                            {t(row.origin === "user" ? "memory.dialog.origin.user" : "memory.dialog.origin.ai")}
                          </MemoryTag>
                        </td>
                        <td style={cell()}>{formatTime(row.time_updated)}</td>
                        <td style={cell()}>
                          <IconButton
                            data-action="memory-dialog-remove"
                            icon="trash"
                            variant="ghost"
                            size="small"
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
                <div
                  style={{
                    display: "flex",
                    "justify-content": "center",
                    padding: "48px 16px",
                    color: textWeak,
                    "font-size": "14px",
                  }}
                >
                  {t(ui.query.trim() ? "memory.dialog.emptySearch" : "memory.dialog.empty")}
                </div>
              </Show>
            </div>
          </section>
        </div>
      </div>

      <Show when={ui.range}>
        {(range) => (
          <div
            data-memory-range-menu
            data-memory-range
            style={{
              position: "fixed",
              top: `${range().top}px`,
              left: `${range().left}px`,
              "z-index": "60",
              "min-width": "96px",
              padding: "4px",
              "border-radius": "8px",
              border: `1px solid ${border}`,
              background: "#fff",
              "box-shadow": "0 8px 24px 0 rgba(0, 0, 0, 0.12)",
            }}
          >
            <For each={SCOPES}>
              {(scope) => (
                <button
                  type="button"
                  data-action="memory-dialog-scope-option"
                  style={{
                    display: "flex",
                    "align-items": "center",
                    width: "100%",
                    height: "32px",
                    padding: "0 8px",
                    border: "none",
                    "border-radius": "6px",
                    background: scope === range().row.scope ? "rgba(10, 89, 247, 0.08)" : "transparent",
                    color: scope === range().row.scope ? primary : text,
                    "font-size": "14px",
                    cursor: "pointer",
                  }}
                  onClick={() => void changeScope(range().row, scope)}
                >
                  {scopeLabel(scope)}
                </button>
              )}
            </For>
          </div>
        )}
      </Show>

      <Show when={ui.editor}>
        <Modal width={480} onClose={closeEditor}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <TextField
                data-action="memory-editor-title"
                variant="ghost"
                value={form()?.title}
                onChange={(value) => setForm("title", value)}
                placeholder={t("memory.dialog.editor.titlePlaceholder")}
                style={{ "font-size": "14px", "font-weight": 500, color: text }}
                class="flex-1 min-w-0"
              />
              <IconButton
                data-action="memory-editor-close"
                icon="close-small"
                variant="ghost"
                size="small"
                aria-label={t("memory.dialog.close")}
                onClick={closeEditor}
              />
            </div>
            <TextField
              data-action="memory-editor-content"
              multiline
              value={form()?.content}
              onChange={(value) => setForm("content", value)}
              placeholder={t("memory.dialog.editor.contentPlaceholder")}
              style={{ "min-height": "120px", "max-height": "240px", resize: "vertical", color: text }}
            />
            <div>
              <div style={fieldLabel}>{t("memory.dialog.editor.source")}</div>
              <TextField
                data-action="memory-editor-source"
                value={form()?.source}
                onChange={(value) => setForm("source", value)}
                placeholder={t("memory.dialog.editor.sourcePlaceholder")}
              />
            </div>
            <div>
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
                triggerStyle={selectStyle}
              />
            </div>
            <div>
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
                triggerStyle={selectStyle}
              />
            </div>
            <div>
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
                triggerStyle={selectStyle}
              />
            </div>
            <div style={modalActions}>
              <Show when={ui.editor?.row}>
                <Button
                  data-action="memory-editor-delete"
                  size="small"
                  variant="secondary"
                  onClick={() => askRemove(ui.editor!.row!)}
                >
                  {t("memory.dialog.delete")}
                </Button>
              </Show>
              <Button data-action="memory-editor-cancel" size="small" variant="secondary" onClick={closeEditor}>
                {t("memory.dialog.cancel")}
              </Button>
              <Button
                data-action="memory-editor-save"
                size="small"
                variant="primary"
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
          <Modal width={440} onClose={() => setUi("confirm", undefined)}>
            <div style={modalTitle}>{t("memory.dialog.confirmRemove.title")}</div>
            <div style={{ "font-size": "14px", "line-height": "22px", color: textWeak, "margin-top": "8px" }}>
              {t("memory.dialog.confirmRemove.description")}
            </div>
            <div style={modalActions}>
              <Button
                data-action="memory-confirm-cancel"
                size="small"
                variant="secondary"
                onClick={() => setUi("confirm", undefined)}
              >
                {t("memory.dialog.cancel")}
              </Button>
              <Button
                data-action="memory-confirm-delete"
                size="small"
                variant="primary"
                onClick={() => void remove(row())}
              >
                {t("memory.dialog.delete")}
              </Button>
            </div>
          </Modal>
        )}
      </Show>

      <Show when={ui.notice}>
        <Modal width={360} onClose={() => setUi("notice", undefined)}>
          <div style={modalTitle}>{t("memory.dialog.sessionDeletedTitle")}</div>
          <div style={{ "font-size": "14px", "line-height": "22px", color: textWeak, "margin-top": "8px" }}>
            {ui.notice}
          </div>
          <div style={modalActions}>
            <Button
              data-action="memory-notice-ok"
              size="small"
              variant="primary"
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
