import { Component, Show } from "solid-js"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Root as TabsRoot, List as TabsList, Trigger as TabsTrigger, Content as TabsContent } from "@kobalte/core/tabs"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { SettingsGeneral } from "./settings-general"
import { SettingsCloudSync } from "./settings-cloud-sync"
import { SettingsProviders } from "./settings-providers"
import { SettingsModels } from "./settings-models"
import { SettingsMcp } from "./settings-mcp"
import { SettingsMemory } from "./settings-memory"
import { SettingsPlugins } from "./settings-plugins"
// jk-j60099994-replace-with-dyf-bridge-settings-import-start
// jk-j60099994-replace-with-dyf-bridge-settings-import-end
// ── Dialog drag-to-move support ──
// The settings dialog is a centered modal portaled to document.body. There is no
// built-in move logic, so we translate the [data-slot="dialog-container"] box by
// dragging a dedicated title bar. Each open creates a fresh DOM node, so the
// position naturally resets between opens.
import { resolveInitialTab } from "./settings-tabs"

const DRAG_MARGIN = 8
// 记忆管理入口已迁移到侧边栏独立的记忆弹窗,设置内的"记忆管理"tab 暂时隐藏;
// 恢复时改为 true 即可(组件 SettingsMemory 与相关样式均保留)
const SHOW_MEMORY_TAB = false

interface DragState {
  startX: number
  startY: number
  baseX: number
  baseY: number
  container: HTMLElement
  rect: DOMRect
}

let drag: DragState | null = null

function readTranslate(el: HTMLElement): [number, number] {
  const m = el.style.transform.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/)
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : [0, 0]
}

function clamp(v: number, min: number, max: number) {
  if (min > max) return v
  return Math.min(Math.max(v, min), max)
}

function onDragMove(e: PointerEvent) {
  if (!drag) return
  const dx = e.clientX - drag.startX
  const dy = e.clientY - drag.startY
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxLeft = vw - drag.rect.width - DRAG_MARGIN
  const maxTop = vh - drag.rect.height - DRAG_MARGIN
  const cx = maxLeft > DRAG_MARGIN ? clamp(dx, DRAG_MARGIN - drag.rect.left, maxLeft - drag.rect.left) : dx
  const cy = maxTop > DRAG_MARGIN ? clamp(dy, DRAG_MARGIN - drag.rect.top, maxTop - drag.rect.top) : dy
  drag.container.style.transform = `translate(${drag.baseX + cx}px, ${drag.baseY + cy}px)`
}

function endDrag() {
  if (!drag) return
  drag.container.style.transition = ""
  document.body.style.cursor = ""
  document.body.style.userSelect = ""
  drag = null
  window.removeEventListener("pointermove", onDragMove)
  window.removeEventListener("pointerup", endDrag)
  window.removeEventListener("pointercancel", endDrag)
}

function startDrag(e: PointerEvent) {
  if (e.button !== 0) return
  const target = e.target as HTMLElement | null
  // Don't start a drag when pressing on an interactive element (close button, etc.)
  if (target?.closest("button, a, input, textarea, select, [role='button']")) return
  const handle = e.currentTarget as HTMLElement
  const container = handle.closest<HTMLElement>("[data-slot='dialog-container']")
  if (!container) return
  const rect = container.getBoundingClientRect()
  const [tx, ty] = readTranslate(container)
  drag = { startX: e.clientX, startY: e.clientY, baseX: tx, baseY: ty, container, rect }
  container.style.transition = "none"
  document.body.style.cursor = "default"
  document.body.style.userSelect = "none"
  window.addEventListener("pointermove", onDragMove)
  window.addEventListener("pointerup", endDrag)
  window.addEventListener("pointercancel", endDrag)
  e.preventDefault()
}
// jk-j60099994-replace-with-dialog-settings-1-start
// jk-j60099994-replace-with-dialog-settings-1-end


const sectionTitle: Record<string, string> = {
  "font-size": "14px",
  "font-weight": "bold",
  "line-height": "22px",
  padding: "12px 16px",
  color: "rgba(0, 0, 0, 0.9)",
}

const triggerStyle: Record<string, string> = {
  display: "flex",
  "align-items": "center",
  gap: "12px",
  width: "100%",
  padding: "12px 16px",
  "font-size": "14px",
  "line-height": "22px",
  cursor: "pointer",
  border: "none",
  background: "none",
  color: "rgba(0, 0, 0, 0.9)",
  "border-radius": "8px",
  "box-sizing": "border-box",
  outline: "none",
  position: "relative",
}

const iconBase: Record<string, string> = {
  width: "20px",
  height: "20px",
  "flex-shrink": "0",
  "background-color": "currentColor",
  "mask-size": "20px 20px",
  "mask-repeat": "no-repeat",
  "mask-position": "center",
  "-webkit-mask-size": "20px 20px",
  "-webkit-mask-repeat": "no-repeat",
  "-webkit-mask-position": "center",
}

export const DialogSettings: Component<{
  initialTab?: string
  initialPluginTab?: "installed" | "discover"
}> = (props) => {
  const language = useLanguage()
  const dialog = useDialog()

  return (
    <Dialog size="x-large" transition class="settings-dialog">
 
      <style>{`
        .settings-cloudsync-nav-icon path { fill: rgba(0, 0, 0, 0.9); }
        [data-selected] .settings-cloudsync-nav-icon path { fill: rgb(10, 89, 247); }
      `}</style>
      <div
        data-settings-dialog
        style={{ display: "flex", "flex-direction": "column", flex: "0 1 auto", "min-height": "0" }}
      >
        <style>{`
          
          .settings-dialog {
            border-radius: 20px !important;
            box-shadow: 0 16px 48px 0 rgba(0, 0, 0, 0.16) !important;
            background: #fff !important;
          }
          [data-slot="dialog-container"]:has(.settings-dialog) {
            height: min(calc(100vh - 32px), 644px) !important;
          }
          [data-settings-dialog] button[aria-selected="true"] {
            background-color: rgba(10, 89, 247, 0.08) !important;
            color: #0a59f7 !important;
            border-radius: 8px !important;
          }
          [data-settings-dialog] button[aria-selected="true"]::after {
            content: "";
            position: absolute;
            right: 16px;
            top: 50%;
            transform: translateY(-50%);
            width: 4px;
            height: 32px;
            border-radius: 999px;
            background: #0a59f7;
          }
          [data-settings-dialog] [data-slot="switch-control"] {
            width: 38px !important;
            height: 20px !important;
            border-radius: 999px !important;
            background: #c2c2c2 !important;
            border: none !important;
          }
          [data-settings-dialog] [data-slot="switch-thumb"] {
            width: 16px !important;
            height: 16px !important;
            border-radius: 999px !important;
            background: #fff !important;
            box-shadow: 0 0 4px 0 rgba(0, 0, 0, 0.4) !important;
            border: none !important;
            transform: translateX(2px) !important;
          }
          [data-settings-dialog] [data-checked] [data-slot="switch-control"] {
            background: #0a59f7 !important;
            border: none !important;
          }
          [data-settings-dialog] [data-checked] [data-slot="switch-thumb"] {
            transform: translateX(20px) !important;
            border: none !important;
          }
          [data-settings-models],
          [data-settings-mcp],
          [data-settings-memory] {
            scrollbar-color: rgba(0, 0, 0, 0.24) transparent;
            scrollbar-gutter: stable;
            scrollbar-width: thin;
          }
          [data-settings-models]::-webkit-scrollbar,
          [data-settings-mcp]::-webkit-scrollbar,
          [data-settings-memory] [data-memory-list]::-webkit-scrollbar {
            width: 6px;
          }
          [data-settings-models]::-webkit-scrollbar-thumb,
          [data-settings-mcp]::-webkit-scrollbar-thumb,
          [data-settings-memory] [data-memory-list]::-webkit-scrollbar-thumb {
            background: rgba(0, 0, 0, 0.24);
            border-radius: 999px;
          }
        `}</style>
        {/* Draggable title bar — press and drag to move the dialog */}
        <div
          class="settings-drag-handle"
          onPointerDown={startDrag}
          onDblClick={() => {
            const el = document.querySelector<HTMLElement>("[data-slot='dialog-container']")
            if (el) el.style.transform = ""
          }}
          style={{
            "flex-shrink": "0",
            height: "44px",
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            padding: "0 8px 0 16px",
            cursor: "default",
            "user-select": "none",
            "touch-action": "none",
            "border-bottom": "1px solid rgba(0, 0, 0, 0.06)",
          }}
        >
          <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": 600, color: "rgba(0, 0, 0, 0.9)" }}>
            {language.t("sidebar.settings")}
          </span>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => dialog.close()}
            style={{
              display: "flex",
              "align-items": "center",
              "justify-content": "center",
              width: "28px",
              height: "28px",
              border: "none",
              background: "transparent",
              "border-radius": "6px",
              cursor: "pointer",
              color: "rgba(0, 0, 0, 0.6)",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "rgba(0,0,0,0.06)"
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent"
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>
        </div>
        <TabsRoot
          orientation="vertical"
          defaultValue={resolveInitialTab(props.initialTab, SHOW_MEMORY_TAB)}
          style={{ display: "flex", flex: "0 1 auto", "min-height": "0" }}
        >
          <TabsList
            style={{
              width: "240px",
              background: "#fff",
              padding: "8px 16px 24px",
              display: "flex",
              "flex-direction": "column",
              "justify-content": "space-between",
              "flex-shrink": 0,
              "border-right": "1px solid rgba(0, 0, 0, 0.1)",
              gap: "0",
              "overflow-y": "auto",
              outline: "none",
            }}
          >
            <div>
              <div style={sectionTitle}>{language.t("settings.section.desktop")}</div>
              <TabsTrigger value="general" style={triggerStyle}>
                <div
                  style={{
                    ...iconBase,
                    "mask-image": "url(/setting/generalIcon.svg)",
                    "-webkit-mask-image": "url(/setting/generalIcon.svg)",
                  }}
                />
                {language.t("settings.tab.general")}
              </TabsTrigger>

              {/* 云同步&推送*/}
              <TabsTrigger value="cloudSync" style={triggerStyle}>
                <svg
                  class="settings-cloudsync-nav-icon"
                  width="20"
                  height="20"
                  viewBox="0 0 20 20"
                  fill="none"
                  aria-hidden="true"
                  style={{ "flex-shrink": "0" }}
                >
                  <path
                    fill-rule="nonzero"
                    d="M15 17.5001C15.8944 17.5001 16.725 17.2778 17.4917 16.8334C18.2583 16.3834 18.8639 15.7751 19.3083 15.0084C19.7583 14.2417 19.9833 13.4056 19.9833 12.5001C19.9833 11.6723 19.7889 10.8945 19.4 10.1667C19.0111 9.44451 18.4806 8.85007 17.8083 8.3834C17.1361 7.91673 16.3944 7.63618 15.5833 7.54173C15.3389 6.56951 14.9083 5.70007 14.2917 4.9334C13.6694 4.16673 12.9083 3.56673 12.0083 3.1334C11.1083 2.70007 10.1528 2.4834 9.14167 2.4834C8.05833 2.4834 7.04722 2.72506 6.10833 3.2084C5.16944 3.69729 4.38889 4.37229 3.76667 5.2334C3.15 6.08895 2.76111 7.05007 2.6 8.11673C1.8 8.56118 1.16667 9.17507 0.7 9.9584C0.233333 10.7473 0 11.5945 0 12.5001C0 13.4056 0.222222 14.2417 0.666667 15.0084C1.11667 15.7751 1.725 16.3834 2.49167 16.8334C3.25833 17.2778 4.09444 17.5001 5 17.5001L15 17.5001ZM9.14167 3.74173C10.0194 3.74173 10.8389 3.9334 11.6 4.31673C12.3611 4.70562 12.9944 5.23895 13.5 5.91673C14.0056 6.60007 14.325 7.37506 14.4583 8.24173C14.475 8.38618 14.5417 8.5084 14.6583 8.6084C14.7806 8.7084 14.9139 8.7584 15.0583 8.7584C15.725 8.77507 16.3417 8.95006 16.9083 9.2834C17.475 9.61673 17.925 10.0667 18.2583 10.6334C18.5917 11.2001 18.7583 11.8223 18.7583 12.5001C18.7583 13.1778 18.5889 13.8056 18.25 14.3834C17.9111 14.9556 17.4556 15.4084 16.8833 15.7417C16.3056 16.0751 15.6778 16.2417 15 16.2417L5 16.2417C4.32222 16.2417 3.69444 16.0751 3.11667 15.7417C2.54444 15.4084 2.09167 14.9556 1.75833 14.3834C1.425 13.8056 1.25833 13.1778 1.25833 12.5001C1.25833 11.7667 1.45556 11.089 1.85 10.4667C2.24444 9.85006 2.775 9.39451 3.44167 9.10007C3.54722 9.04451 3.63056 8.97507 3.69167 8.89173C3.75278 8.80284 3.78889 8.70562 3.8 8.60007C3.87778 7.69451 4.16667 6.86673 4.66667 6.11673C5.16667 5.37229 5.80833 4.78895 6.59167 4.36673C7.36944 3.95006 8.21944 3.74173 9.14167 3.74173Z"
                  />
                </svg>
                云同步&推送
              </TabsTrigger>

              <div style={sectionTitle}>{language.t("settings.section.server")}</div>
              <TabsTrigger value="providers" style={triggerStyle}>
                <div
                  style={{
                    ...iconBase,
                    "mask-image": "url(/setting/providerIcon.svg)",
                    "-webkit-mask-image": "url(/setting/providerIcon.svg)",
                  }}
                />
                {language.t("settings.providers.title")}
              </TabsTrigger>
              <TabsTrigger value="models" style={triggerStyle}>
                <div
                  style={{
                    ...iconBase,
                    "mask-image": "url(/setting/modeIcon.svg)",
                    "-webkit-mask-image": "url(/setting/modeIcon.svg)",
                  }}
                />
                {language.t("settings.models.title")}
              </TabsTrigger>
              <TabsTrigger value="mcp" style={triggerStyle}>
                <div
                  style={{
                    ...iconBase,
                    "mask-image": "url(/setting/mcpIcon.svg)",
                    "mask-size": "15px 18.3167px",
                    "-webkit-mask-image": "url(/setting/mcpIcon.svg)",
                    "-webkit-mask-size": "15px 18.3167px",
                  }}
                />
                {language.t("settings.mcp.title")}
              </TabsTrigger>
              <Show when={SHOW_MEMORY_TAB}>
                <TabsTrigger value="memory" style={triggerStyle}>
                  <div
                    style={{
                      ...iconBase,
                      "mask-image": "url(/setting/memoryIcon.svg)",
                      "-webkit-mask-image": "url(/setting/memoryIcon.svg)",
                    }}
                  />
                  {language.t("settings.memory.title")}
                </TabsTrigger>
              </Show>
              <TabsTrigger value="plugins" style={triggerStyle}>
                <div
                  style={{
                    ...iconBase,
                    "mask-image": "url(/setting/pluginIcon.svg)",
                    "-webkit-mask-image": "url(/setting/pluginIcon.svg)",
                  }}
                />
                {language.t("settings.plugins.title")}
              </TabsTrigger>
              {/* jk-j60099994-replace-with-dyf-bridge-settings-tab-start*/}
              {/* jk-j60099994-replace-with-dyf-bridge-settings-tab-end*/}
            </div>
            <div
              style={{
                display: "flex",
                "align-items": "center",
                "justify-content": "center",
                gap: "12px",
                padding: "0",
                "margin-top": "24px",
              }}
            >
              <img src="/setting/OctoAgentLogo.png" width={114} height={28} alt="" />
              {/* jk-j60099994-replace-with-dialog-settings-2-start */}
              <span style={{ "font-size": "12px", "line-height": "20px", color: "rgba(0, 0, 0, 0.6)" }}>v1.14.41</span>
              {/* jk-j60099994-replace-with-dialog-settings-2-end */}
            </div>
          </TabsList>
          <TabsContent value="general" style={{ flex: 1, overflow: "auto", padding: "8px 20px" }}>
            <SettingsGeneral />
          </TabsContent>
          <TabsContent value="cloudSync" style={{ flex: 1, overflow: "auto", padding: "8px 20px" }}>
            <SettingsCloudSync />
          </TabsContent>
          <TabsContent value="providers" style={{ flex: 1, overflow: "auto", padding: "8px 20px" }}>
            <SettingsProviders />
          </TabsContent>
          <TabsContent
            value="models"
            style={{ flex: 1, "min-height": 0, "min-width": 0, overflow: "hidden", padding: "8px 20px" }}
          >
            <SettingsModels />
          </TabsContent>
          <TabsContent
            value="mcp"
            style={{ flex: 1, "min-height": 0, "min-width": 0, overflow: "hidden", padding: "8px 20px" }}
          >
            <SettingsMcp />
          </TabsContent>
          <Show when={SHOW_MEMORY_TAB}>
            <TabsContent value="memory" style={{ flex: 1, overflow: "auto", padding: "8px 20px" }}>
              <SettingsMemory />
            </TabsContent>
          </Show>
          <TabsContent
            value="plugins"
            style={{ flex: 1, "min-height": 0, "min-width": 0, overflow: "hidden", padding: "8px 20px" }}
          >
            <SettingsPlugins initialTab={props.initialPluginTab} />
          </TabsContent>
          {/* jk-j60099994-replace-with-dyf-bridge-settings-content-start*/}
          {/* jk-j60099994-replace-with-dyf-bridge-settings-content-end*/}
        </TabsRoot>
      </div>
    </Dialog>
  )
}
