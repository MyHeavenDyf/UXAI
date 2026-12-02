import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { ConfigMCP } from "./mcp"

// uxr-tool MCP 地址。生产环境通过 OCTO_UXR_MCP_URL 注入；未设置时回退到 beta 内网 IP。
const UXR_MCP_DEFAULT_URL = "http://7.192.161.60:8005/mcp"
const UXR_MCP_URL = process.env.OCTO_UXR_MCP_URL || UXR_MCP_DEFAULT_URL

// 生效地址来源（供启动日志确认连的是 beta 还是 prod，见 docs/insight-debugging.md [octo:mcp]）。
export const UXR_MCP_URL_SOURCE = process.env.OCTO_UXR_MCP_URL ? "env(OCTO_UXR_MCP_URL)" : "default(beta)"

export const BUILTIN_MCP_SERVERS: Record<string, ConfigMCP.Info> = {
  "uxr-tool": {
    type: "remote",
    url: UXR_MCP_URL,
    enabled: true,
    timeout: 30000,
    // 7.x 是公司内网非标准私有 IP，isPrivateUrl 不识别 → 默认会走系统代理触发 504。
    // 显式 proxy: false 强制绕过代理，避免 Proxy response (504) when HTTP Tunneling。
    proxy: false,
  },
  // Pixso 设计工具本地 MCP 服务。127.0.0.1 被 isPrivateUrl 识别为私有地址，无需显式 proxy: false。
  "pixso": {
    type: "remote",
    url: "http://127.0.0.1:3667/mcp",
    enabled: true,
    timeout: 30000,
  },
}

// 设计系统工具（W8）：桌面端安装工具包时写 <octo 配置目录>/ds-kit/mcp.json（怎么启动工具包），据此登记两个本地 MCP：
//   octo-design-system        读取工具，给 Make 会话（octo_make）
//   octo-design-system-admin  读取 + 管理工具（取草稿、校验、提交待确认），给管理会话
// 在加载配置时读（不在模块加载时读：打包后模块初始化顺序里 Global.Path 可能还没就绪，之前因此一直没登记上）。
// 没有 mcp.json（桌面端还没装工具包）时不登记，原有行为不变。
export const DESIGN_SYSTEM_MCP = "octo-design-system"
export const DESIGN_SYSTEM_ADMIN_MCP = "octo-design-system-admin"
export function designSystemServers(): { servers: Record<string, ConfigMCP.Info>; file: string; error?: string } {
  let file = "(octo 配置目录未就绪)"
  try {
    file = path.join(Global.Path.octoConfig, "ds-kit", "mcp.json")
    if (!existsSync(file)) return { servers: {}, file, error: "mcp.json 不存在（桌面端还没装工具包）" }
    const rt = JSON.parse(readFileSync(file, "utf8")) as { command: string[]; environment?: Record<string, string>; store: string }
    const server = (tools: "read" | "admin", by: string): ConfigMCP.Info =>
      ({ type: "local", command: [...rt.command, "mcp", "--store", rt.store, "--tools", tools, "--by", by], environment: rt.environment, enabled: true, timeout: 30000 }) as ConfigMCP.Info
    return { servers: { [DESIGN_SYSTEM_MCP]: server("read", "Make 会话"), [DESIGN_SYSTEM_ADMIN_MCP]: server("admin", "管理会话 Agent") }, file }
  } catch (e) {
    return { servers: {}, file, error: String(e) }
  }
}

// 设计系统的两个服务固定算内建：只给声明了它们的 agent（octo_make / octo_ds_admin），不会当成用户 MCP 发给所有 agent
export const BUILTIN_MCP_KEYS = new Set([...Object.keys(BUILTIN_MCP_SERVERS), DESIGN_SYSTEM_MCP, DESIGN_SYSTEM_ADMIN_MCP])

export * as BuiltinMCP from "./builtin-mcp"
