// 进程健康度：event loop lag / CPU / RSS，用于区分「上游慢」与「本地进程停滞」。
import { startEventLoopMonitor } from "@/util/event-loop"
import { DesignTrace } from "./session/design-trace"
DesignTrace.emit({ stage: "backend.ready" })
startEventLoopMonitor()

// 本地 provider 直连兜底：追加 NO_PROXY 让 Node 跳过华为内网域名
import { setupBypassProxyForLocalProviders } from "@/util/network"
setupBypassProxyForLocalProviders()

export { Config } from "@/config/config"
export { Server } from "./server/server"
export { bootstrap } from "./cli/bootstrap"
export * as Log from "@opencode-ai/core/util/log"
export { Database } from "@/storage/db"
export { JsonMigration } from "@/storage/json-migration"
export { BuiltinMCP } from "@/config/builtin-mcp"
