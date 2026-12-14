// 通用能力：内嵌外部网页（iframe）+ postMessage 通信。不含任何业务逻辑，设计系统页等平台网页都用它。
// 协议（和平台网页约定，见《用户信息获取逻辑》）：
//   网页 → 宿主 {type:"onLoad"}                      宿主回 {type:"userInfo", data:<localStorage.userInfo 原样>}
//                                                    和 {type:"uiplusToken", data:<localStorage.uiplusToken>}（网页调平台接口时带上；iframe 跨源读不到宿主的 localStorage）
//   网页 → 宿主 {type:"octo:open-agent-session", …} 用指定 Agent 打开 / 找回会话（交给 onOpenAgentSession）
//   网页 → 宿主 {type:"octo:open-side-link", url}   在新窗口 / 侧边打开链接
//   网页 → 宿主 {type:"octo:workspace", reqId, op:"read"|"stat"|"write"|"remove", key, files?, meta?}
//                                                    读写本机工作区 <配置目录>/workspaces/<workspace>/<key>/，设了 workspaceRoot（如会话工作目录）时是 <workspaceRoot>/<workspace>-<key>/（命名空间和根目录由宿主定，网页不能选）；
//                                                    write 可带 assets（files/ 以外的文件）；op:"serve", entry, args：运行工作区目录里的本机服务脚本（engine/*.mjs），
//                                                    回 {url}（只给设了 workspaceRoot 的内嵌页）。
//                                                    宿主回 {type:"octo:workspace:result", reqId, ok, data?, error?}。没配 workspace 的内嵌页不提供。
//   网页 → 宿主 {type:"octo:result:get", reqId}       要当前结果（结果页外部动作弹出的网页用）；宿主回 {type:"octo:result", reqId, ok, data?:{html,title,type}, error?}
//   网页 → 宿主 {type:"octo:close"}                   关闭承载它的弹窗
// 只接受来自这个 iframe、且源和配置的网址一致的消息。
import { createMemo, onCleanup, onMount, type JSX } from "solid-js"
import type { AgentSessionIntent } from "../utils/agent-session-bridge"

/** 会话右侧预览页：只收 http(s) 网址 */
function previewOf(v: unknown): { url: string; title: string; pinned?: boolean; workspace?: string } | undefined {
  const p = v as { url?: unknown; title?: unknown; pinned?: unknown; workspace?: unknown } | undefined
  if (!p || typeof p.url !== "string" || !/^https?:\/\//.test(p.url)) return undefined
  const ws = typeof p.workspace === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(p.workspace) ? p.workspace : undefined
  return { url: p.url, title: typeof p.title === "string" ? p.title : "预览", ...(p.pinned === true ? { pinned: true } : {}), ...(ws ? { workspace: ws } : {}) }
}

export type EmbeddedPageProps = {
  url: string
  title: string
  onOpenAgentSession?: (intent: AgentSessionIntent) => void
  onOpenSideLink?: (url: string, title?: string) => void
  /** 允许这个网页使用的本机工作区命名空间（如 design-system）；不设则网页不能读写本机文件 */
  workspace?: string
  /** 工作区根目录（绝对路径，如会话工作目录）：设了就读写 <根目录>/<workspace>-<键>/，否则 <配置目录>/workspaces/<workspace>/<键>/ */
  workspaceRoot?: string
  /** 结果页外部动作：网页要当前结果时调用 */
  onRequestResult?: () => Promise<{ html: string; title: string; type: string }>
  /** 网页要求关闭（弹窗里用） */
  onClose?: () => void
  class?: string
}

type WorkspaceApi = { workspace?: (req: { op: string; ns: string; key: string; files?: Record<string, string>; meta?: unknown; assets?: Record<string, string>; root?: string; entry?: string; args?: string[] }) => Promise<unknown> }

const readUserInfo = () => {
  try {
    return JSON.parse(localStorage.getItem("userInfo") ?? "null") as unknown
  } catch {
    return null
  }
}

export function EmbeddedPage(props: EmbeddedPageProps): JSX.Element {
  let frame: HTMLIFrameElement | undefined
  const origin = createMemo(() => {
    try {
      return new URL(props.url, location.href).origin
    } catch {
      return ""
    }
  })
  /** 把当前身份推给网页（网页握手时、宿主登录态变化时） */
  const pushIdentity = () => {
    const win = frame?.contentWindow
    const user = readUserInfo()
    if (!win || !user) return
    win.postMessage({ type: "userInfo", data: user }, origin() || "*")
    const token = localStorage.getItem("uiplusToken")
    if (token) win.postMessage({ type: "uiplusToken", data: token }, origin() || "*")
  }

  onMount(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frame || event.source !== frame.contentWindow) return
      if (origin() && event.origin !== origin()) return
      let data = event.data as Record<string, unknown> | string
      if (typeof data === "string") {
        try {
          data = JSON.parse(data) as Record<string, unknown>
        } catch {
          return
        }
      }
      if (!data || typeof data !== "object") return
      if (data.type === "onLoad") return pushIdentity()
      if (data.type === "octo:close") return props.onClose?.()
      if (data.type === "octo:result:get") {
        const win = frame.contentWindow
        const reqId = data.reqId
        const reply = (msg: Record<string, unknown>) => win?.postMessage({ type: "octo:result", reqId, ...msg }, origin() || "*")
        if (!props.onRequestResult) return reply({ ok: false, error: "这里没有可用的结果" })
        props
          .onRequestResult()
          .then((result) => reply({ ok: true, data: result }))
          .catch((err: unknown) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) }))
        return
      }
      if (data.type === "octo:workspace") {
        const win = frame.contentWindow
        const reqId = data.reqId
        const reply = (msg: Record<string, unknown>) => win?.postMessage({ type: "octo:workspace:result", reqId, ...msg }, origin() || "*")
        const api = (window as unknown as { api?: WorkspaceApi }).api
        if (!props.workspace || !api?.workspace) return reply({ ok: false, error: "这里不支持本机工作区" })
        const op = String(data.op ?? "")
        if (!["read", "stat", "write", "remove", "serve"].includes(op) || typeof data.key !== "string") return reply({ ok: false, error: "请求不合法" })
        // serve（运行工作区目录里的本机服务）只给会话工作目录里的工作区
        if (op === "serve" && !props.workspaceRoot) return reply({ ok: false, error: "这里不能运行本机服务" })
        api
          .workspace({
            op,
            ns: props.workspace,
            key: data.key,
            ...(props.workspaceRoot ? { root: props.workspaceRoot } : {}),
            files: op === "write" && data.files && typeof data.files === "object" ? (data.files as Record<string, string>) : undefined,
            meta: op === "write" ? data.meta : undefined,
            assets: op === "write" && data.assets && typeof data.assets === "object" ? (data.assets as Record<string, string>) : undefined,
            entry: op === "serve" && typeof data.entry === "string" ? data.entry : undefined,
            args: op === "serve" && Array.isArray(data.args) ? data.args.filter((a): a is string => typeof a === "string") : undefined,
          })
          .then((result) => reply({ ok: true, data: result ?? null }))
          .catch((err: unknown) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) }))
        return
      }
      if (data.type === "octo:open-agent-session" && typeof data.agent === "string" && typeof data.key === "string") {
        props.onOpenAgentSession?.({
          agent: data.agent,
          key: data.key,
          title: typeof data.title === "string" ? data.title : data.key,
          skill: typeof data.skill === "string" ? data.skill : undefined,
          prompt: typeof data.prompt === "string" ? data.prompt : undefined,
          preview: previewOf(data.preview),
          lockedSkill: typeof data.lockedSkill === "string" ? data.lockedSkill : undefined,
          metadata: data.metadata && typeof data.metadata === "object" ? Object.fromEntries(Object.entries(data.metadata as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string> : undefined,
          deleteNotice: typeof data.deleteNotice === "string" ? data.deleteNotice.slice(0, 500) : undefined,
        })
        return
      }
      if (data.type === "octo:open-side-link" && typeof data.url === "string" && /^https?:\/\//.test(data.url)) {
        if (props.onOpenSideLink) props.onOpenSideLink(data.url, typeof data.title === "string" ? data.title : undefined)
        else window.open(data.url, "_blank", "noopener")
      }
    }
    // 宿主里换了登录（别的标签页 / 登录弹窗写了 localStorage）：主动推新身份
    const onStorage = (event: StorageEvent) => {
      if (event.key === "userInfo" || event.key === "uiplusToken") pushIdentity()
    }
    window.addEventListener("message", onMessage)
    window.addEventListener("storage", onStorage)
    onCleanup(() => {
      window.removeEventListener("message", onMessage)
      window.removeEventListener("storage", onStorage)
    })
  })

  return (
    <iframe
      ref={(el) => (frame = el)}
      src={props.url}
      title={props.title}
      class={props.class ?? "h-full w-full"}
      style={{ border: "none", background: "var(--octo-surface-page, #ffffff)" }}
    />
  )
}
