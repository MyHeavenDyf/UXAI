# D-SEC-2 前置证据：渲染进程取数路径是否已带 Basic 认证（只读盘点）

- 日期：2026-12-18（第三十七批）　执行者：lead
- 目的：R-157 的最小修复（把桌面端 per-launch 密码接到服务端）最大的顾虑是「开启鉴权后应用取数全被打成 401」。
  本轮**只读**盘点渲染进程侧是否已经具备带 Basic 的能力，以判断回归面大小。
- 范围：**未改任何代码**；未启动 GUI；未做端到端验证。

## 1. 结论

**渲染进程侧的认证链路已经完整**——桌面端把密码交给渲染进程、渲染进程把它放进连接、SDK 与任务客户端在有密码时自动加
`Authorization: Basic …`。因此「开启鉴权」的回归面**比预想小得多**，风险主要落在少数需要 GUI 才能确认的路径上。

## 2. 证据（全部实读）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 主进程把 `{ url, username: "opencode", password }` 交给渲染进程（`serverReady.resolve`） | `desktop/src/main/index.ts:470-474`；preload 类型 `preload/types.ts:8-13` `ServerReadyData`；消费 `renderer/index.tsx:307` |
| 2 | 渲染进程**确实把密码放进连接** | `desktop/src/renderer/index.tsx:317-330`：`ServerConnection.Sidecar.http = { url, username: data.username ?? undefined, password: data.password ?? undefined }` |
| 3 | SDK 客户端在有密码时**自动加 Basic** | `app/octoapp/utils/server.ts:27-32`（`if (!server.password) return; Authorization: Basic …`）+ `:46-51`（并入 `createOpencodeClient({ headers })`） |
| 4 | 任务中心客户端同样处理 | `app/octoapp/utils/agent-task-client.ts:30-34` |
| 5 | 主进程侧调用已带凭据 | `index.ts:468-469` `FastuiExport` / `SkillRefresh` 收到 `{ url, username, password }`；`server.ts:205` 健康检查用 Basic `opencode:<password>` |
| 6 | app 内**未见**绕过 SDK 的裸 `fetch` 到本地服务（取样 grep：`fetch(` 命中均为 `.refetch()` / `input.fetch()` 抽象） | `packages/app/octoapp/**` |
| 7 | `platform.fetch` 只是 SDK 的 fetcher（认证由 SDK 的 `headers` 注入） | `desktop/src/renderer/index.tsx:237` `fetch: (input, init) => fetch(input, init)` |

## 3. 仍需在 GUI 环境确认的清单（第 1、2 项已核实，**残留 1 项**）

1. ~~SDK 的 SSE 客户端是否使用 client 的 `headers`~~ → **已核实（第四十六批）**：`sdk/js/src/v2/gen/client/client.gen.ts:39` 对所有请求 `mergeHeaders(_config.headers, options.headers)`；`:239-242` SSE 分支把 `opts.headers` 传给 `createSseClient`；`core/serverSentEvents.gen.ts:105-111` 用它构造 `Headers` 并追加 `Last-Event-ID` ⇒ **SSE 携带 Basic**；
2. **主进程侧除健康检查外**是否还有对 sidecar 的 HTTP 调用未带 Basic → **已核实（第五十二批）**：`skill-refresh.ts:33-35`、`fastui-export.ts:71-73` 均在有密码时发 `authorization: Basic` ✅；健康检查 `server.ts:205,236-246` ✅；`fastui-prepare.ts` / `fastui-devserver.ts` **不访问 sidecar**（自起 dev server）✅；`ipc.ts:301` 的渲染侧 fetch 代理透传渲染进程 headers ✅。**第五十三批已排除**：`download-resource` 的**唯一**渲染侧调用方是 `pages/insight/components/result-viewer/action-bar.tsx:167-173`——`destPath` 来自 `api.saveFilePicker`（原生保存对话框）、`url` 为 `tab.uri`（**远端资源**）→ **不指向 sidecar，不受服务端鉴权影响**；`result-materialize` 在 `preload/index.ts` 未找到暴露（可能不可达或走通用通道），同样是远端资源下载 → 不影响。（这两个处理器本身缺路径/URL 校验的问题另见 R-163 / D-SEC-6）；
3. `AuthMiddleware` 的两条设计内旁路不受影响：`isPublicUIPath`（精确集合 + 仅 GET）、PTY connect 带 ticket；
4. **内嵌/第三方页面**（insight 预览、原型预览内脚本）是否有直接取数——这些内容本来就不该带凭据，开启鉴权反而是**收敛**；
5. loopback 控制面（DSH 插件自带 token，走进程内/自有端口）应不受服务端 Basic 影响——未实机确认。

## 4. 对 D-SEC-2 的影响

- 选项①（`prepareSidecarEnv` 同时设 `OPENCODE_SERVER_USERNAME` / `OPENCODE_SERVER_PASSWORD`）的**可行性已充分确认**：
  渲染进程（SDK / SSE / 任务客户端）与主进程（健康检查 / skill-refresh / fastui-export / fetch 代理）**全部已具备带 Basic 的能力**；
  剩余需 GUI 确认的**只有 1 项**：内嵌/第三方页面是否有直接取数（开启鉴权对此是**收敛**而非破坏）。
- 仍**必须**在有 GUI 的环境做一次全路径冒烟（会话列表、消息发送、SSE 事件、任务中心、上传/分享、PTY ticket），
  **本环境无法替代**。
- **本轮未改代码**；R-157 保持开放。
