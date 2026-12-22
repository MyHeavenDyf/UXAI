// 临时调试：捕获所有 AbortController.abort() 调用，定位 UND_ERR_ABORTED 根因
// 移除方法：删除下面这行，并删除 packages/opencode/src/util/debug-abort.ts
import "@/util/debug-abort"

// 进程健康度：event loop lag / CPU / RSS，用于区分「上游慢」与「本地进程停滞」。
import { startEventLoopMonitor } from "@/util/event-loop"
startEventLoopMonitor()

// fetch 飞行记录 + stdio 管道背压 + 进程创建归因。桌面 sidecar 从本入口打包
// (desktop electron.vite.config 的 virtual:opencode-server → node 构建),
// 接在 CLI 入口(src/index.ts)的仪器在这里不生效——2026-12-21 用户日志实证
// fetch/stdio 仪器从未加载。进程创建是建会话路径头号嫌疑:Windows+杀毒的
// 同步 CreateProcess 实测冻结主线程 13-17s(零 CPU),MCP SDK 的 npx spawn
// 不经我们的 spawner,须在 child_process 模块层拦截。
// OPENCODE_INSTRUMENTS=0 总闸:现场二分排查用,关掉全部四个模块级补丁
// (cp/fetch/stdio/fs-global),行为等同 dev 分支;默认全开。
import { instrumentChildProcess } from "@/util/instrumented-child-process"
import { instrumentFetch } from "@/util/instrumented-fetch"
import { instrumentGlobalFs } from "@/util/instrumented-fs-global"
import { instrumentStdio } from "@/util/instrumented-stdio"
if (process.env.OPENCODE_INSTRUMENTS !== "0") {
  instrumentChildProcess()
  instrumentFetch()
  instrumentGlobalFs()
  instrumentStdio()
}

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
