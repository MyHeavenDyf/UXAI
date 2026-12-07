import { Component, For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useProjectDir } from "@/hooks/use-project-dir"
import { getRelativeTime } from "@/utils/time"
import { SettingsList } from "./settings-list"
import { createMemoryToggle, memoryEnabledOf, memoryInfoOf } from "./settings-memory-toggle"
import { createMemoryList, type MemoryEntry } from "./settings-memory-list"

const sectionTitle: JSX.CSSProperties = {
  display: "flex",
  "align-items": "center",
  gap: "12px",
  "font-size": "14px",
  "line-height": "22px",
  color: "rgba(0, 0, 0, 0.9)",
  "font-weight": "bold",
  padding: "12px 0",
}

const rowStyle: JSX.CSSProperties = {
  display: "flex",
  "align-items": "center",
  gap: "12px",
  padding: "12px 16px",
  background: "rgba(0, 0, 0, 0.03)",
  "border-radius": "8px",
}

const entryTitle: JSX.CSSProperties = {
  "font-size": "14px",
  "line-height": "22px",
  color: "rgba(0, 0, 0, 0.9)",
}

const entryDescription: JSX.CSSProperties = {
  "font-size": "12px",
  "line-height": "20px",
  color: "rgba(0, 0, 0, 0.6)",
}

const entryMeta: JSX.CSSProperties = {
  ...entryDescription,
  "flex-shrink": 0,
  "white-space": "nowrap",
}

const entrySummary = (entry: MemoryEntry) => entry.summary || entry.content.slice(0, 80)

const entryMatches = (entry: MemoryEntry, query: string) => {
  if (!query) return true
  const q = query.toLowerCase()
  return (
    entry.topic.toLowerCase().includes(q) ||
    entry.summary.toLowerCase().includes(q) ||
    entry.content.toLowerCase().includes(q)
  )
}

function MemoryClearDialog(props: { onClear: () => Promise<void>; onClose: () => void }) {
  const language = useLanguage()
  const dialog = useDialog()
  const [clearing, setClearing] = createSignal(false)

  const handleClear = async () => {
    setClearing(true)
    try {
      await props.onClear()
      props.onClose()
    } finally {
      setClearing(false)
    }
  }

  return (
    <Dialog title={language.t("settings.memory.clear.title")} fit class="delete-dialog">
      <div class="flex flex-col gap-4">
        <span class="text-14-regular text-text-strong">
          {language.t("settings.memory.clear.description")}
        </span>
        <div class="flex justify-end gap-2">
          <Button variant="ghost" size="large" class="delete-dialog-btn" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="large"
            class="delete-dialog-btn delete-dialog-btn-primary"
            disabled={clearing()}
            onClick={handleClear}
          >
            {language.t("settings.memory.clear.confirm")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export const SettingsMemory: Component = () => {
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const projectDir = useProjectDir()
  const dialog = useDialog()

  const [query, setQuery] = createSignal("")

  const memoryInfo = createMemo(() => memoryInfoOf(globalSync.data.config))
  const memoryEnabled = () => memoryEnabledOf(memoryInfo())

  const toggle = createMemoryToggle({
    configReady: () => globalSync.configReady,
    updateConfig: globalSync.updateConfig,
    refreshConfig: globalSync.refreshConfig,
    syncFailed: () => language.t("settings.memory.syncFailed"),
    onError: showError,
  })

  function showError(message: string) {
    showToast({
      variant: "error",
      title: language.t("common.requestFailed"),
      description: message,
    })
  }

  const client = () => {
    const dir = projectDir()
    if (!dir) return undefined
    return globalSDK.createClient({ directory: dir, throwOnError: true })
  }

  const list = createMemoryList({
    load: async () => {
      const api = client()
      if (!api) return []
      const result = await api.memory.list()
      return (result.data ?? []) as MemoryEntry[]
    },
    remove: async (topic) => {
      const api = client()
      if (!api) throw new Error(language.t("settings.memory.list.noProject"))
      await api.memory.remove({ topic })
    },
    clearAll: async () => {
      const api = client()
      if (!api) throw new Error(language.t("settings.memory.list.noProject"))
      await api.memory.clear()
    },
    onError: showError,
  })

  // on() 限定依赖为 projectDir:refresh 内部读 store.loading 会被追踪导致重载循环
  createEffect(
    on(
      () => projectDir(),
      (dir) => {
        if (!dir) return
        void list.refresh()
      },
    ),
  )

  const filtered = createMemo(() => {
    const q = query().trim()
    return list.store.entries.filter((entry) => entryMatches(entry, q))
  })

  const entryDate = (entry: MemoryEntry) => {
    if (typeof entry.time_updated !== "number" || !Number.isFinite(entry.time_updated) || entry.time_updated <= 0)
      return undefined
    return getRelativeTime(new Date(entry.time_updated).toISOString(), language.t)
  }

  const confirmClear = () => {
    dialog.show(
      () => (
        <MemoryClearDialog
          onClear={async () => {
            if (await list.clearAll()) showToast({ variant: "success", title: language.t("settings.memory.action.cleared") })
          }}
          onClose={() => dialog.close()}
        />
      ),
      () => dialog.close(),
    )
  }

  const removeEntry = async (entry: MemoryEntry) => {
    if (await list.remove(entry.topic)) showToast({ variant: "success", title: language.t("settings.memory.action.removed") })
  }

  return (
    <div data-settings-memory class="flex flex-col h-full min-h-0 overflow-y-auto pb-10 sm:pb-10">
      <div class="sticky top-0 z-10" style="background: linear-gradient(to bottom, #fff calc(100% - 12px), transparent);">
        <div style={sectionTitle}>{language.t("settings.memory.title")}</div>
        <div style={{ "font-size": "12px", "line-height": "20px", color: "rgba(0, 0, 0, 0.6)", "padding-bottom": "12px" }}>
          {language.t("settings.memory.description")}
        </div>
      </div>

      <div class="flex flex-col gap-8 w-full">
        <div class="flex flex-col gap-1">
          <div style={sectionTitle}>{language.t("settings.memory.section.settings")}</div>
          <div style={rowStyle}>
            <div style={{ display: "flex", "min-width": 0, flex: 1, "flex-direction": "column", gap: "4px" }}>
              <span style={entryTitle}>{language.t("settings.memory.enabled.title")}</span>
              <span style={entryDescription}>{language.t("settings.memory.enabled.description")}</span>
            </div>
            <div data-action="settings-memory-enabled" style={{ display: "flex", "align-items": "center", "flex-shrink": 0 }}>
              <Switch
                checked={toggle.optimistic() ?? memoryEnabled()}
                disabled={toggle.pending() || !globalSync.configReady}
                onChange={toggle.toggle}
                aria-label={language.t("settings.memory.enabled.title")}
              />
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <div
            style={{
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "12px",
              padding: "12px 0",
            }}
          >
            <div style={{ ...sectionTitle, padding: 0, "flex-shrink": 0 }}>
              {language.t("settings.memory.section.saved")} ({list.store.entries.length})
            </div>
            <div
              style={{
                display: "flex",
                "align-items": "center",
                gap: "8px",
                padding: "6px 12px",
                background: "rgba(0, 0, 0, 0.03)",
                "border-radius": "8px",
                width: "220px",
                "flex-shrink": 0,
              }}
            >
              <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
              <TextField
                data-action="settings-memory-search"
                variant="ghost"
                type="text"
                value={query()}
                onChange={setQuery}
                placeholder={language.t("settings.memory.list.search.placeholder")}
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
                class="flex-1 min-w-0"
              />
              <Show when={query()}>
                <IconButton icon="circle-x" variant="ghost" onClick={() => setQuery("")} />
              </Show>
            </div>
          </div>

          <Show
            when={filtered().length > 0}
            fallback={
              <div class="flex flex-col items-center justify-center py-12 text-center">
                <span class="text-14-regular text-text-weak">{language.t("settings.memory.list.empty")}</span>
                <Show when={query().trim()}>
                  <span class="text-14-regular text-text-strong mt-1">&quot;{query().trim()}&quot;</span>
                </Show>
              </div>
            }
          >
            <SettingsList>
              <For each={filtered()}>
                {(entry) => (
                  <div style={rowStyle}>
                    <div style={{ display: "flex", "min-width": 0, flex: 1, "flex-direction": "column", gap: "4px" }}>
                      <span style={entryTitle}>{entry.topic}</span>
                      <span style={entryDescription}>{entrySummary(entry)}</span>
                    </div>
                    <Show when={entryDate(entry)}>
                      {(date) => <span style={entryMeta}>{date()}</span>}
                    </Show>
                    <div data-action="settings-memory-remove" style={{ display: "flex", "align-items": "center", "flex-shrink": 0 }}>
                      <IconButton
                        icon="trash"
                        variant="ghost"
                        disabled={list.store.removing.includes(entry.topic) || list.store.clearing}
                        onClick={() => void removeEntry(entry)}
                        aria-label={language.t("settings.memory.action.remove")}
                      />
                    </div>
                  </div>
                )}
              </For>
            </SettingsList>
          </Show>

          <div class="flex items-center">
            <button
              data-action="settings-memory-clear"
              type="button"
              class="flex items-center gap-2 text-14-regular text-text-danger-base disabled:opacity-50"
              disabled={list.store.clearing || list.store.entries.length === 0}
              onClick={confirmClear}
            >
              <Icon name="trash" class="flex-shrink-0" />
              {language.t("settings.memory.clear.title")}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
