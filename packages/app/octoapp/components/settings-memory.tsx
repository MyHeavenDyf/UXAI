import { Component, createEffect, createMemo, createSignal, type JSX } from "solid-js"
import { Switch } from "@opencode-ai/ui/switch"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useGlobalSync } from "@/context/global-sync"
import type { Config } from "@opencode-ai/sdk/v2/client"

type MemoryInfo = {
  enabled?: boolean
  model?: string
  budget_tokens?: number
  extraction_interval_seconds?: number
}

const sectionTitle: JSX.CSSProperties = {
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

export const SettingsMemory: Component = () => {
  const language = useLanguage()
  const globalSync = useGlobalSync()

  const memoryInfo = createMemo(() => (globalSync.data.config as Config & { memory?: MemoryInfo }).memory)
  const memoryEnabled = () => memoryInfo()?.enabled !== false

  // 乐观翻转:点击立即生效,失败回滚;服务端数据追上后自动让位
  const [optimistic, setOptimistic] = createSignal<boolean | undefined>()
  createEffect(() => {
    if (optimistic() !== undefined && optimistic() === memoryEnabled()) setOptimistic(undefined)
  })

  const toggleMemory = (checked: boolean) => {
    setOptimistic(checked)
    globalSync.updateConfig({ memory: { ...memoryInfo(), enabled: checked } } as Config).catch((err: unknown) => {
      setOptimistic(undefined)
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    })
  }

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar pb-10 sm:pb-10">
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
              <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)" }}>
                {language.t("settings.memory.enabled.title")}
              </span>
              <span style={{ "font-size": "12px", "line-height": "20px", color: "rgba(0, 0, 0, 0.6)" }}>
                {language.t("settings.memory.enabled.description")}
              </span>
            </div>
            <div data-action="settings-memory-enabled" style={{ display: "flex", "align-items": "center", "flex-shrink": 0 }}>
              <Switch checked={optimistic() ?? memoryEnabled()} onChange={toggleMemory} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
