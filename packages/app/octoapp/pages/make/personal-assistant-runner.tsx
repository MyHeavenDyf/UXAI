import { createEffect, createSignal, onCleanup } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { useSettings } from "@/context/settings"
import { currentAccount, startAssistantService, stopAssistantService } from "@/utils/personal-assistant"
import { isAssetLibraryLoggedIn } from "./utils/asset-upload"
import { getDesktopApi } from "./lib/electron-api"
import { showOctoToast } from "./components/octo-toast"

/**
 * 个人助手服务运行器——headless，挂在 octo.tsx
 * RouterRoot 内（SettingsProvider 之下，与 ChatFollowupQueueRunner 同一常驻模式）。
 *
 * 职责：
 *   - 随「云同步&推送」开关 + 登录态启停 WS 连接（settings 响应式；登录态经
 *     window focus tick 重估——登录发生在 iframe 弹窗，回来时 focus 触发重判）
 *   - MAC 经 desktop IPC getMacAddress 获取；非 Electron / 拿不到 → 不启动
 *     （init 帧 mac 缺省会 INVALID_PARAMS，无意义）
 *   - init 握手 error 帧 → toast 错误 + 关开关 + 停服务（需求方语义）
 *   - 个人助手 message 下行 → 按 ctx.sessionId 直接 prompt 对应 session
 *     （agent octo_make，参照对话框发送方式；对未查看 session 亦有效——
 *     先例 make/index.tsx sendMessage / insight queue-drain 的 scoped client 模式）
 *
 * 模型回复推送（上行 send）不在此处：触发面在 Make 页全局 SSE 的 session.idle
 * （需要 sync store 提取回复文本），见 make/index.tsx pushReplyToAssistant。
 */
export function PersonalAssistantRunner() {
  const settings = useSettings()
  const server = useServer()
  const globalSDK = useGlobalSDK()

  // 登录态（uiplusToken + userInfo.account）非响应式：focus/storage 时 tick 重估
  const [loginTick, setLoginTick] = createSignal(0)
  makeEventListener(window, "focus", () => setLoginTick((v) => v + 1))
  makeEventListener(window, "storage", () => setLoginTick((v) => v + 1))

  const loggedIn = () => loginTick() >= 0 && isAssetLibraryLoggedIn() && !!currentAccount()

  const openWebUrl = (url: string) => {
    const api = getDesktopApi()
    if (typeof api?.openLink === "function") api.openLink(url)
    else window.open(url, "_blank", "noopener")
  }

  const handleInitError = (error: string, msg: string) => {
    showOctoToast({ title: "云同步&推送连接失败", description: msg || error })
    settings.general.setCloudSyncPush(false)
    stopAssistantService()
  }

  const handleAssistantMessage = (text: string, ctx: Record<string, unknown>) => {
    if (!text) return
    const sessionId = typeof ctx.sessionId === "string" ? ctx.sessionId : undefined
    if (!sessionId) {
      console.warn("[assistant] 下行消息缺少 ctx.sessionId，丢弃", { text: text.slice(0, 50) })
      return
    }
    const directory = server.projects.last()
    if (!directory) {
      console.warn("[assistant] 无关联本地文件夹，无法分发下行消息", { sessionId })
      return
    }
    // scoped client 必须带 directory（不带会跑在 home 实例、事件落错 store，见 queue-drain 注释）
    globalSDK
      .createClient({ directory })
      .session.prompt({
        sessionID: sessionId,
        agent: "octo_make",
        parts: [{ type: "text", text }],
      })
      .catch((err: unknown) => console.warn("[assistant] 下行消息发送失败", { sessionId, err }))
  }

  // 异步启停的代际守卫：快速切开关时旧异步（等 MAC）不得启动过时连接
  let generation = 0
  createEffect(() => {
    const enabled = settings.general.cloudSyncPush() && loggedIn()
    const gen = ++generation
    if (!enabled) {
      stopAssistantService()
      return
    }
    void (async () => {
      const mac = (await getDesktopApi()?.getMacAddress?.()) ?? null
      if (gen !== generation) return
      if (!mac) {
        console.info("[assistant] 非 Electron 桌面环境或无法获取网卡 MAC，不启动个人助手服务")
        return
      }
      startAssistantService({
        account: currentAccount(),
        mac,
        openWebUrl,
        onInitError: handleInitError,
        onMessage: handleAssistantMessage,
      })
    })()
  })
  onCleanup(stopAssistantService)

  return null
}
