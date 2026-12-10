// jk-j60099994-replace-with-60062650-octoapp-pages-design-system-1-start
// 设计系统页：内嵌设计系统平台的独立网页（12-09 解耦方案 v3）。Octo 里没有设计系统专属逻辑，
// 只用通用的内嵌页容器（身份握手、打开 Agent 会话、本机工作区 design-system：管理员的设计系统草稿放在本机）。网址由构建变量 VITE_OCTO_DESIGN_SYSTEM_URL 配置，没配置时显示「暂无数据」。
import { Show, type JSX } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { EmbeddedPage } from "../../components/embedded-page"
import { requestAgentSession } from "../../utils/agent-session-bridge"

export default function DesignSystemPage(): JSX.Element {
  const navigate = useNavigate()
  const url = import.meta.env.VITE_OCTO_DESIGN_SYSTEM_URL
  return (
    <Show
      when={url}
      fallback={
        <div class="h-full w-full flex items-center justify-center" style={{ background: "var(--octo-surface-page, #ffffff)" }}>
          <span class="text-sm" style={{ color: "var(--octo-text-primary, #191919)" }}>暂无数据</span>
        </div>
      }
    >
      <EmbeddedPage
        url={url!}
        title="设计系统"
        workspace="design-system"
        onOpenAgentSession={(intent) => {
          requestAgentSession(intent)
          navigate("/make")
        }}
      />
    </Show>
  )
}
// jk-j60099994-replace-with-60062650-octoapp-pages-design-system-1-end
