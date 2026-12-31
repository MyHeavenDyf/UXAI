import { Component, Show } from "solid-js"
import { Switch } from "@opencode-ai/ui/switch"
import { useSettings } from "@/context/settings"
import { tracker } from "@/utils/tracker"
import { assistantGreet, assistantUnbind, readAssistantCreateResult, readAssistantPhase } from "@/utils/personal-assistant"
import { getDesktopApi } from "@/pages/make/lib/electron-api"
import { showOctoToast } from "@/pages/make/components/octo-toast"
import pendingImg from "@/pages/make/icons/pending.png"
import readyImg from "@/pages/make/icons/ready.png"
import { SettingsList } from "./settings-list"

/**
 * 设置 → 云同步&推送。
 *
 * 开关开启时下方渲染个人助手连接状态区
 */

// 需求 §7 给定的状态区文案样式
const TITLE_STYLE = {
  "text-align": "center",
  "font-size": "14px",
  "font-weight": 600,
  color: "#191919",
  "line-height": "22px",
  "margin-bottom": "2px",
} as const
const DESC_STYLE = {
  "text-align": "center",
  "font-size": "12px",
  color: "#777777",
  "line-height": "20px",
} as const
const AREA_STYLE = {
  "margin-top": "10px",
  "margin-bottom": "30px",
  "border-radius": "8px",
  padding: "10px 36px",
  background: "rgba(0, 0, 0, 0.03)",
} as const
/** 解绑入口文本（ACTIVATE_PENDING「没找到助手」/ ACTIVE「没有收到消息」同款样式） */
const UNBIND_LINK_STYLE = {
  "text-align": "center",
  color: "#0A59F7",
  "font-size": "12px",
  "margin-top": "4px",
  "margin-bottom": "8px",
  cursor: "pointer",
} as const
/** ACTIVE 态「在WeLink中给我发送消息」按钮：胶囊形（自适应宽 + 66px 全圆角） */
const GREETING_BUTTON_STYLE = {
  color: "white",
  background: "#0A59F7",
  padding: "0 16px",
  "border-radius": "66px",
  "line-height": "32px",
  "text-align": "center",
  "font-size": "12px",
  border: "none",
  cursor: "pointer",
  display: "block",
  margin: "0 auto",
} as const
const SECONDARY_BUTTON_STYLE = {
  color: "#191919",
  background: "rgba(0, 0, 0, 0.05)",
  width: "144px",
  "line-height": "32px",
  "text-align": "center",
  "font-size": "12px",
  border: "none",
  "border-radius": "6px",
  cursor: "pointer",
} as const
const PRIMARY_BUTTON_STYLE = {
  ...SECONDARY_BUTTON_STYLE,
  color: "white",
  background: "#0A59F7",
} as const

export const SettingsCloudSync: Component = () => {
  const settings = useSettings()
  const phase = readAssistantPhase
  const createResult = readAssistantCreateResult

  const onToggle = (checked: boolean) => {
    settings.general.setCloudSyncPush(checked)
    tracker.interaction({ module: "design", name: "toggle-auto-archive", extend: JSON.stringify({ enabled: checked }) })
  }

  const openPcUrl = () => {
    const url = createResult()?.pcUrl
    if (!url) return
    tracker.interaction({ module: "design", name: "assistant-create-open-link", extend: "{}" })
    const api = getDesktopApi()
    if (typeof api?.openLink === "function") api.openLink(url)
    else window.open(url, "_blank", "noopener")
  }

  const copyPcUrl = async () => {
    const url = createResult()?.pcUrl
    if (!url) return
    tracker.interaction({ module: "design", name: "assistant-create-copy-link", extend: "{}" })
    try {
      await navigator.clipboard.writeText(url)
      showOctoToast({ title: "已复制链接", description: "请粘贴到 PC 浏览器中打开完成创建" })
    } catch {
      showOctoToast({ title: "复制失败，请手动复制", description: url })
    }
  }

  const sendGreeting = () => {
    tracker.interaction({ module: "design", name: "assistant-send-greeting", extend: "{}" })
    assistantGreet()
  }

  /** 解绑入口（ACTIVATE_PENDING「没找到助手」*/
  const requestUnbind = (entry: "not-found" | "no-message") => {
    tracker.interaction({ module: "design", name: "assistant-unbind", extend: JSON.stringify({ entry }) })
    assistantUnbind()
  }

  return (
    <div data-settings-cloud-sync class="flex flex-col" style={{ gap: "12px", "padding-top": "4px" }}>
      {/* 右侧标题：纯文字（无图标），模式同 settings-models 标题行 */}
      <div style={{ display: "flex", "align-items": "center", gap: "8px", padding: "12px 0" }}>
        <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)", "font-weight": "bold" }}>
          云同步&Welink推送
        </span>
      </div>
      <SettingsList>
        <div style={{ display: "flex", "align-items": "center", gap: "12px", padding: "12px 16px", background: "rgba(0, 0, 0, 0.03)", "border-radius": "8px" }}>
          <div style={{ display: "flex", "min-width": 0, flex: 1, "flex-direction": "column", gap: "4px" }}>
            <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)" }}>
              生成原型云端同步并在WeLink内原型推送
            </span>
            <span style={{ "font-size": "12px", "line-height": "20px", color: "rgba(0, 0, 0, 0.6)" }}>
              开启后将生成后的设计原型自动同步云端，并通过Welink个人助手推送云端链接，可在WeLink Octo Agent小助手内查看
            </span>
          </div>
          <div style={{ display: "flex", "align-items": "center", "flex-shrink": 0 }}>
            <div data-action="settings-cloud-sync-push">
              <Switch checked={settings.general.cloudSyncPush()} onChange={onToggle} />
            </div>
          </div>
        </div>
        {/* §7 连接状态区：开关开启时显示，按 phase 三态渲染 */}
        <Show when={settings.general.cloudSyncPush()}>
          <div style={AREA_STYLE}>
            <Show when={phase() === "CREATE_PENDING"}>
              <div style={TITLE_STYLE}>方式一：扫码创建个人助手</div>
              <Show when={createResult()?.qrcodeDataUrl}>
                <div style={{ ...DESC_STYLE, "margin-bottom": "8px" }}>打开 WeLink App 扫描上方二维码完成创建</div>
                <img
                  src={createResult()!.qrcodeDataUrl}
                  alt="扫码创建个人助手"
                  style={{ width: "216px", height: "216px", display: "block", margin: "0 auto 24px" }}
                />
              </Show>
              <div style={TITLE_STYLE}>方式二：打开链接创建个人助手</div>
              <div style={{ ...DESC_STYLE, "margin-bottom": "8px" }}>复制链接发送到PC，在浏览器中打开后创建</div>
              <div style={{ display: "flex", "justify-content": "center" }}>
                <button type="button" style={SECONDARY_BUTTON_STYLE} onClick={openPcUrl}>
                  打开链接
                </button>
                <button type="button" style={{ ...PRIMARY_BUTTON_STYLE, "margin-left": "8px" }} onClick={() => void copyPcUrl()}>
                  复制链接到浏览器
                </button>
              </div>
            </Show>
            <Show when={phase() === "ACTIVATE_PENDING"}>
              <img src={pendingImg} alt="绑定完成" style={{ width: "150px", height: "150px", display: "block", margin: "0 auto 2px" }} />
              <div style={TITLE_STYLE}>绑定完成，请在WeLink中激活会话</div>
              <div style={DESC_STYLE}>请在 WeLink 中打开刚创建的助手发送任意一条消息即可完成激活</div>
              {/* 「没找到助手」：解绑入口（需求 §7 line 388/390-391，同 ACTIVE 的「没有收到消息」行为） */}
              <div role="button" tabindex={0} style={UNBIND_LINK_STYLE} onClick={() => requestUnbind("not-found")}>
                没找到助手
              </div>
            </Show>
            <Show when={phase() === "ACTIVE"}>
              <img src={readyImg} alt="激活成功" style={{ width: "150px", height: "150px", display: "block", margin: "0 auto 2px" }} />
              <div style={TITLE_STYLE}>激活成功</div>
              <div style={{ ...DESC_STYLE, "margin-bottom": "12px" }}>个人助手 Octo Agent 绑定完成，会话已激活</div>
              <button type="button" style={GREETING_BUTTON_STYLE} onClick={sendGreeting}>
                在WeLink中给我发送消息
              </button>
              {/* 「没有收到消息」：解绑入口（需求 §7，ACTIVE 态） */}
              <div role="button" tabindex={0} style={UNBIND_LINK_STYLE} onClick={() => requestUnbind("no-message")}>
                没有收到消息
              </div>
            </Show>
            <Show when={phase() !== "CREATE_PENDING" && phase() !== "ACTIVATE_PENDING" && phase() !== "ACTIVE"}>
              {/* 连接中 / 服务未启动（非桌面等）瞬时态 */}
              <div style={DESC_STYLE}>正在连接个人助手服务…</div>
            </Show>
          </div>
        </Show>
      </SettingsList>
    </div>
  )
}
