# M10-D-8 终端面板：**只读可行性 spike**（未实现）

- 日期：2026-12-18（第三十五批）　执行者：lead
- 目的：把 D12（终端面板是否本轮做）的**技术半**查清，剩下纯产品口径与安全前置供用户裁决。
- 范围：**只读盘点，未改任何代码**。

## 1. 结论一：能力齐备，**不依赖 G3**

DSH **0.2.2**（`.tmp/dsh/node_modules/@deepseek-ai/`）与 **0.3.0-rc.2**（`.tmp/dsh03/dsh/node_modules/@deepseek-ai/`）**都**带终端能力：

| 包 | 0.2.2 | 0.3.0-rc.2 |
| --- | --- | --- |
| `dsh-terminal` / `dsh-terminal-bash` | ✅ | ✅ |
| `dsh-terminal-panel` | ✅ | ✅ |
| `dsh-api-terminal-controller` | ✅ | ✅ |
| `dsh-client-ui-sidebar-terminal` | ✅ | ✅ |
| `dsh-tool-terminal` | ✅ | ✅ |
| `dsh-experimental-terminal-bundle` | ✅ | ✅ |
| `dsh-shell` / `dsh-shell-env` | ✅ | （未逐个核对） |
| `node-pty`（原生依赖） | — | ✅（`.tmp/dsh03/dsh/node_modules/node-pty`） |

⇒ 此前记录的「实测接通可能不依赖 G3」**成立**：终端能力不是 0.3 独有，升级不是它的前置条件。

## 2. 结论二：宿主侧已有完整 PTY 模块与路由

- 模块：`packages/opencode/src/pty/{index,input,pty.bun,pty.node,pty,schema,ticket}.ts`
- 路由：`packages/opencode/src/server/routes/instance/pty.ts`（`PtyRoutes`）——`GET /shells`、创建/列表、
  WebSocket connect；**origin 校验** `isAllowedRequestOrigin`（`:32`）；**ticket 机制**：
  `PtyTicket.issue/consume`（`src/pty/ticket.ts`，scope = `ptyID` + `directory` + `workspaceID`，TTL 60s）。
- ⇒ 宿主侧并非「从零做终端」，而是**已有可复用实现**。

## 3. 两条实现路径（供 D12 裁决）

| 路径 | 优点 | 代价 / 风险 |
| --- | --- | --- |
| **A. 走 DSH 原生**（`dsh-terminal-panel` + `dsh-api-terminal-controller`，与 D2「工作台建在原生」一致） | 与 0.3 的 agentTeams/goals/timeline 同一套原生语义；升级后能力自动跟进 | 需接 DSH 的 terminal controller 与 UI 面板；与宿主现有 ticket/origin 机制如何并存需设计 |
| **B. 复用宿主 `PtyRoutes`** | 已有 ticket + origin 校验，改动最小 | 与 D2 的「向原生收敛」方向相反；0.3 的终端包会被闲置 |

## 4. 结论三（**关键**）：安全前置未满足

终端面板 = **在用户机器上开任意 shell**，其影响面远大于「读会话数据」：

1. 服务端**默认不鉴权**：`AuthMiddleware`（`server/middleware.ts:47-52`）在未设置 `OPENCODE_SERVER_PASSWORD` 时直接 `return next()`；
2. PTY 的 ticket 是 **scope 绑定 + 60s TTL**（好），但**签发端点同样走 `AuthMiddleware`**（`:221-222`）——默认无密码时任何本机 origin 都能签发并连上 shell；
3. R-155 / R-156 仍开放：窗口会话级 `ACAO: *` + `webSecurity: false`（D-SEC-1 待裁决）——若此时开放终端，
   「窗口内任意内容 → 开 shell」的攻击面成立。

⇒ **在「鉴权默认值」与 D-SEC-1 有结论之前，不应开放终端面板**。这是本 spike 最重要的产出。

## 5. 建议与状态

- D12 的技术半已澄清：**不依赖 G3**，且宿主已有可复用实现；剩下是**产品口径**（本轮是否做、走 A 还是 B）与**安全前置**（鉴权默认值、D-SEC-1）。
- **本轮不实现**（无授权、无安全前置）。
- 未验证：DSH 终端包的实际行为（未启动）；两条路径的 UI 成本未评估。

---

## 6. 追加（第三十六批）：桌面端的 per-launch 随机密码**没有生效**（R-157）

上一节写「服务端默认不鉴权」时只看了 `AuthMiddleware`；本轮追查桌面端启动链，发现**桌面端其实生成了随机密码，但没有任何环节把它接到鉴权上**：

| 步骤 | 事实（实读） |
| --- | --- |
| ① 主进程生成密码 | `desktop/src/main/index.ts:398` `const password = randomUUID()`；`:400` `sidecarSpawnConfig = { hostname, port, password }`（`hostname = "127.0.0.1"`，`:396`） |
| ② 传给 sidecar | `desktop/src/main/server.ts:91-94` `spawnLocalServer(hostname, port, password, …)`；`:182` `postMessage({ type: "start", hostname, port, password, … })`；`:205` 健康检查用 `checkHealth(url, password)`（Basic `opencode:<password>`） |
| ③ sidecar 设环境变量 | `desktop/src/main/sidecar.ts:69` `prepareSidecarEnv(command.password, …)` → `:116-122` 设的是 **`OCTO_SERVER_USERNAME` / `OCTO_SERVER_PASSWORD`**（全仓**无任何消费方**） |
| ④ sidecar 启动服务 | `sidecar.ts:95-101` `Server.listen({ port, hostname, username: "opencode", password: command.password, cors: ["oc://renderer"] })` |
| ⑤ 服务端忽略 password | `opencode/src/server/server.ts:51-56` `ListenOptions = CorsOptions & { port, hostname, mdns?, mdnsDomain? }` —— **没有 username/password**；`middleware.ts:47-52` `AuthMiddleware` **只读 `Flag.OPENCODE_SERVER_PASSWORD`**（= env `OPENCODE_SERVER_PASSWORD`，`core/src/flag/flag.ts:57`） |

⇒ **桌面端本地服务实际不鉴权**（仅回环绑定）。渲染进程侧其实**具备**发 Basic 的能力（`app/octoapp/utils/agent-task-client.ts:30-34` 在 `server.password` 存在时加 `Authorization: Basic …`；`context/server.tsx:73` 有 `password?: string`），主进程也把 `{ url, username: "opencode", password }` 传给了 `FastuiExport` / `SkillRefresh`（`index.ts:468-469`）——**缺的只是把密码接到服务端**。

**影响**：
1. 同机任意进程可直接调用本地服务（含 PTY ticket 签发 → shell）；
2. R-150 修复后浏览器**不能读**跨域响应，但**无鉴权 + 无 CSRF 防护**意味着恶意网站仍可**发送**简单请求触发状态变更（CSRF 型）；
3. R-155 / R-156（窗口会话级 `ACAO: *` + `webSecurity: false`）叠加后，**窗口内任意内容可完全驱动本地服务**；
4. 终端面板（D12）在修好这一点之前**不应开放**。

**最小修复方向（未实施）**：在 `prepareSidecarEnv` 里同时设置服务端真正读取的
`OPENCODE_SERVER_USERNAME: "opencode"` / `OPENCODE_SERVER_PASSWORD: password`
（`prepareSidecarEnv` 在 `await import("virtual:opencode-server")` **之前**执行 → `Flag` 能读到）。
**但需先验证**：开启鉴权后，渲染进程所有取数路径（SSE `/event`、SDK、insight、任务中心等）是否都带 Basic——
本环境**无 GUI 无法端到端回归**，故**本轮只登记**（R-157 / D-SEC-2）。
