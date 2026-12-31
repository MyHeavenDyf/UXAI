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
  // Octo D2C MCP（design-to-code，@hui/octo-mcp，华为中央仓 tarball 固定版本）。
  // npx 首次连接需下载安装包，默认 5s 超时不够；安装缓存后重连很快。
  // 绑定给 make 链 agent(octo_make/octo_design/octo_code/octo_make_plan)与 octo_insight
  // (见 agent.ts 各 mcp 字段;未声明 mcp 字段的 agent 一律不可见)。
  "octo-d2c": {
    type: "local",
    command: [
      "npx",
      "-y",
      "https://cmc.centralrepo.rnd.huawei.com/artifactory/product_npm/@hui/octo-mcp/-/@hui/octo-mcp-1.0.12.tgz",
    ],
    environment: {
      NPM_CONFIG_REGISTRY: "https://cmc.centralrepo.rnd.huawei.com/artifactory/api/npm/npm-central-repo/",
      NPM_CONFIG_STRICT_SSL: "false",
    },
    enabled: true,
    timeout: 60000,
  },
}

export const BUILTIN_MCP_KEYS = new Set(Object.keys(BUILTIN_MCP_SERVERS))

// 直传白名单:这些内置 MCP 的工具不进 defer 桶,以真实 API 工具形态(带结构化 schema)
// 进请求。defer 的收益是省 token,代价是 execute_tool 信封弱引导——params 无内嵌
// schema,参数嵌套错位/漏字段会静默变成空参数发给服务端(octo-d2c 的「no such column
// data」事故形态)。octo-d2c 是 design agent 的关键链路且只有 4 个工具(schema 常驻
// ~1K token,与 native opencode/Claude 直传同成本),直传消除同提示词下与 native 的
// 行为分歧。uxr-tool(2026-12-26 加入)是 insight 的关键链路,同理直传——它的 5 个
// 业务工具在非 chip turn 本就由 buildToolGate 按 user.tools=false 关闭(llm.ts
// resolveTools 在 wire 层过滤,直传/defer 同效),常驻 wire 的只有 get_task_result/
// stop_task 等查询类工具,chip turn 单次直调语义不变。后续内置 MCP 若工具数多,
// 保持 defer 并依赖信封守卫即可。
export const BUILTIN_DIRECT_MCP = new Set(["octo-d2c", "uxr-tool"])

export * as BuiltinMCP from "./builtin-mcp"
