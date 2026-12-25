# OctoAgent 新建会话首条消息卡顿专项排查与修复任务书（v2 修订版）

> **任务类型：** 性能问题定位与修复
> **问题范围：** 桌面客户端 Renderer ↔ 本地服务（HTTP/1.1，loopback）
> **核心场景：** 用户新建会话后发送第一条 `hi`，客户端长时间卡顿
> **依据：** 用户提供的 HAR 分析摘要（53 个 XHR/fetch 请求，本地服务地址 `127.0.0.1:37909`）+ 当前分支代码核查
> **执行原则：** 先补齐证据、定位根因，再实施最小必要改造；禁止仅凭 HAR 推测直接进行大范围重构。
> **本版相对 v1 的变更：** 依据当前分支代码核查结果，重写"已核实事实 / 待验证假设"、埋点方案改为复用现有 `[OCTO-PERF]` 体系、阶段顺序按证据强度重排、补充可判定验收门槛，并明确与既有三份任务书的分工。
> **注意：** v1 原文未被归档（该文件此前为未跟踪文件，且已被本次改写覆盖），如需保留 v1 请在评审前从版本历史或提交记录中恢复。

---

## 0. 阅读须知（先读这一节）

### 0.1 与既有任务书的关系

仓库内已有三份高度相关的文档，本任务**必须承接而不是重复**：

| 文档 | 已覆盖内容 | 与本任务的关系 |
| --- | --- | --- |
| `docs/OctoAgent_用户侧卡顿专项修复任务书_20261215_修订版.md` | 用真实日志逐行复核，已**证实** SSE 重连触发全量 bootstrap 风暴、实例抖动、日志系统缺陷清单、Prompt 主链路 47s 打点盲区、客户端去重缺口 | 本任务的"已证实缺陷"来源之一；其 P0-4 / P0-5 / P1-2 与本任务阶段二/三重叠，**以该文档的结论为准，本任务不重新论证** |
| `docs/OctoAgent_首次发消息卡顿专项排查与优化任务书.md` | Config / Skill / Command / MCP 初始化耗时排查；已明确"必须复用 `[OCTO-PERF]`，不得新建一套" | 本任务埋点章节遵循其 §3.3 约定 |
| `docs/OctoAgent_Design会话切换卡顿修复方案.md` 及 `v2` | 会话切换路径的请求削减、消息分页、Tab 水合 | 与本任务共享"减少非必要请求"方向，改动需避免互相回退 |

**分工：** 本任务只聚焦"新建会话 → 首条消息"这一条路径上的 **HTTP 请求调度、服务端请求关键路径、初始化请求重复** 三类问题；Prompt 内部（Config/Skill/MCP/标题生成）归既有文档。

### 0.2 证据基线（实施前必须补齐，否则结论不可复核）

| 项 | 状态 | 要求 |
| --- | --- | --- |
| HAR 原始文件 | **不在仓库内** | 阶段一必须入库或附件化，标注抓取时间、操作系统、客户端版本 |
| 操作系统 | 未知 | HAR 无法区分 macOS / Windows；平台差异（杀软、文件系统）会显著影响结论 |
| 服务端后端类型 | 未知 | 存在 hono / effect-httpapi 双后端，由安装渠道与环境变量决定（`packages/opencode/src/server/backend.ts:13-16`）。**埋点必须加在 HAR 实际走的那条路径上** |
| 基线分支 / commit | 未指定 | 实施前记录 `git rev-parse HEAD` 与分支名；本文所有行号以核查时的工作区为准，**实施前必须复核** |

### 0.3 问题分级定义（全文统一）

- **P0**：位于首条消息关键路径、或会导致请求风暴/数据不一致的缺陷，必须在本次关闭。
- **P1**：显著放大耗时但不在关键路径上的缺陷，本次内修复或给出明确后续计划。
- **P2**：可观测性、体验优化类，允许记录后延后。

---

## 1. 背景与问题描述

用户反馈：新建会话后发送第一条简单消息（例如 `hi`）时，客户端出现明显卡顿，等待时间较长，甚至伴随界面无响应、健康检查失败或事件通道重连。

本次 HAR 抓包包含 53 个请求，均为 Renderer 发起的 XHR/fetch，请求目标为桌面客户端本地服务 `127.0.0.1:37909`，协议为 HTTP/1.1。

### 1.1 HAR 观测现象

| 请求 | 观测耗时 | 初步判断 |
| --- | --- | --- |
| `POST /session` | Wait 约 19.1s | 会话创建请求响应明显过慢 |
| `GET /global/event` | 约 9s 后才开始出流 | SSE 事件通道启动延迟 |
| `POST /log` | Wait 约 7.5～11.9s | 小请求体却长时间等待，需重点排查 |
| 多条 `POST /log` | blocked 最高约 31.8s | 可能存在浏览器连接调度排队 |
| `GET /global/health` | 多次 status 0，约 3s 后取消 | 健康检查可能受到请求排队或超时影响 |
| `GET /command` | 约 86.3KB，重复请求 3 次 | 初始化数据存在重复拉取 |
| `GET /provider` | 约 19.8KB，重复请求 2 次 | 初始化数据可能存在重复拉取 |
| `GET /agent` | 约 739KB | 数据体较大，需评估是否可以按需加载 |

以上是 HAR 中的观测现象，不等同于已经确认的代码根因。必须通过服务端耗时埋点、事件循环监测和对照实验确认。

### 1.2 已核实的代码事实（本次核查结论，可直接作为前提）

下表结论来自当前分支代码通读，**实施前需按 0.2 复核行号**。

| 事项 | 代码事实 | 位置 |
| --- | --- | --- |
| 服务端双后端 | hono（stable）与 effect-httpapi（dev/beta/local 或 env）两套实现并存，路由与埋点覆盖不同 | `server/backend.ts:13-16` |
| Keep-Alive | 服务端**未配置任何** keepAlive / requestTimeout / headersTimeout / idleTimeout，走 Node 默认值；HAR 中的 `Keep-Alive: timeout=5` 与 Node 默认 `keepAliveTimeout=5s` 一致 | `server/adapter.node.ts:10` |
| `/global/health` | **纯静态返回** `{healthy:true, version}`，不查 DB、不查文件；真实开销仅中间件（2 条 INFO 日志 + gzip） | `server/routes/global.ts:114-116` |
| `/log` 服务端 | **已有**有界异步队列 + `drain` 背压 + 20MB 轮转 + 目录 200MB 上限 + 256 logger 上限 + 满时丢弃低优先级并计数；`LoggerMiddleware` 对 `/log` 显式跳过 | `packages/core/src/util/log.ts:21-30,102-169`；`server/middleware.ts:64-65` |
| `/log` 渲染端 | 唯一调用方为性能上报器：2s / 50 条 / 500 队列批量，但**按 traceId 分组后 `Promise.all` 并发发出（最坏 50 并发）**，无超时、无重试、失败静默；每个 SDK client 一个 batcher（典型 ≥3 个） | `packages/app/octoapp/utils/perf-log.ts:42-171` |
| SSE 服务端 | **已发送 SSE `id:` 并支持 `Last-Event-ID` 回放**（`EventReplay`），10s 心跳，心跳不带 id | `server/routes/global.ts:28-92`；`server/event-replay.ts` |
| SSE 客户端 | 外层重连循环每次重连都重新调用 `global.event()`，而 SDK 的 `lastEventId` 是**每次调用的闭包变量** → 跨重连必丢 → 服务端 `resumed` 恒为 `false` → 每次重连触发全局 `bootstrap.refetch()` + 所有目录 `bootstrapDirectory` + 所有已跟踪会话 `force` 重拉 | `context/global-sdk.tsx:197`；`packages/sdk/js/src/v2/gen/core/serverSentEvents.gen.ts:91`；`context/global-sync.tsx:418-445`；`context/sync.tsx:577-586` |
| 新建会话触发点 | make / insight 的"新建会话"按钮**只做路由跳转**，`POST /session` 发生在**首条消息提交时**；make 创建后不写入 sync store，导航后会额外发 `GET /session/:id` + `GET /session/:id/message`（insight 已 seed，无此额外请求） | `components/agent-sidebar.tsx:1192`；`pages/make/index.tsx:5326,796-812`；`pages/insight/index.tsx:1470-1483` |
| `POST /session` 关键路径 | 中间件链 → `InstanceMiddleware` → `InstanceStore.load`（**冷启动含 git 子进程 + config + plugin + project**）→ zod 校验 → ID 分配 → **同步 SQLite `BEGIN IMMEDIATE` 事务** → **同步 `GlobalBus.emit` 扇出到所有 SSE 订阅者** → `cfg.get()` → JSON + gzip。**不读 Provider、不读历史消息** | `server/routes/instance/middleware.ts:7-32`；`project/instance-store.ts:142-194`；`project/bootstrap.ts:86-88`；`sync/index.ts:154-170`；`bus/global.ts:17-25`；`share/session.ts:39-46` |
| `GET /command` | 每目录 bootstrap **裸调、无缓存**（`retry` ×3）；且 `Command.Info.template` 是 getter，`JSON.stringify` 会触发它 → **每个 skill 命令起一次 ripgrep、每个 MCP 命令一次 `getPrompt`** | `context/global-sync/bootstrap.ts:338`；`command/index.ts:89-160`；`skill/index.ts:412-419` |
| `GET /provider` | 全局 + 每目录两个 scope，`staleTime` 仅 1s；服务端每次请求**最多等待 300ms** 远程目录刷新窗口，且每次执行一条无守卫的 `console.log` 诊断 | `context/global-sync/bootstrap.ts:212-229,392`；`provider/provider.ts:2016-2027`；`server/routes/instance/provider.ts:44-57` |
| `GET /agent` | `ensureQueryData`（仅缓存为空时拉取）、无 `staleTime`、无 observer，5 分钟 GC 后重新拉取；响应在渲染端主线程 `text() + JSON.parse` | `context/global-sync/bootstrap.ts:231-235,294-297`；`packages/sdk/js/src/v2/gen/client/client.gen.ts:168-172` |
| 渲染端并发 | **无任何并发限制 / 优先级 / keepalive 配置**；每目录 bootstrap 并发 ≥8 个无缓存请求，刷新队列 2 目录并发，另有 N 个 warm `GET /session/:id`、侧边栏 3 个列表（其一 `limit: 9999`）、1 条常驻 SSE、最多 50 并发 `POST /log` | `context/global-sync/bootstrap.ts:292-403`；`context/global-sync/queue.ts:118`；`pages/make/sidebar.tsx:42-52` |
| 埋点现状 | **已有** `[OCTO-PERF]` 14 个前缀、`x-octo-trace-id`（AsyncLocalStorage）、event loop lag/CPU/RSS 监控（1s 采样）、渲染端 long task 观察器与批量上报 | `util/perf.ts`；`util/event-loop.ts`（`src/node.ts:6-7` 启动）；`octoapp/utils/perf-log.ts`；`octoapp/utils/long-task.ts` |
| 埋点缺口 | traceId 仅在 **2 个 HttpApi handler 内手动 enter**，**无统一中间件** → Hono 路由全部 `traceId="-"`；`POST /session`（两条后端路径）、`/log`、`/global/*`、Hono 的 `/command` `/agent` `/provider` **均无打点** | `httpapi/handlers/session.ts:78-80,211-213` |
| 存储层 | `node:sqlite` `DatabaseSync` **单连接全同步**，`BEGIN IMMEDIATE` 立即取写锁，`busy_timeout=5000`；事务内 effect 在提交后同步执行 | `storage/db.node.ts:1-9`；`storage/db.ts:105-110,171-189` |
| 运行时 | 桌面 sidecar 为 Electron utilityProcess（Node），非 Bun；Bun 仅用于 CLI/构建 | `packages/desktop/src/main/server.ts:101-108`；`packages/opencode/package.json:25-44` |

---

## 2. 问题判断与待验证假设

### 2.1 假设排序（按当前证据强度）

| 编号 | 假设 | 支持证据 | 待验证 |
| --- | --- | --- | --- |
| **H1（最强）** | **渲染端请求调度导致连接池排队**：Chromium 对同一 origin 的 HTTP/1.1 连接数有上限（通常 6），而渲染端无并发限制，bootstrap 风暴 + 常驻 SSE + 批量 `/log` 会占满连接 | HAR 中 blocked 最高 31.8s；`/log` 这类微秒级 handler 却出现 7.5～11.9s Wait；health 3s 超时取消；渲染端确认无 limiter | 需要每请求的"排队开始 / 实际发出"时间差、并发连接数曲线 |
| **H2** | **`POST /session` 的 19.1s 主要不在 handler 内，而在 handler 之前**：首条消息是该目录的早期请求之一，`InstanceStore.load` 冷启动（git 子进程 + config + plugin + project） | 已有 `[OCTO-PERF][COLD-START]` 打点显示冷启动 >500ms 会告警；修订版已定位同类现象（Session List 服务端 3.5ms vs 客户端 1289ms） | 需要 HTTP 入口 → 中间件 → 实例就绪 → handler 的分段计时 |
| **H3** | **同步 DB 事务 + 同步事件扇出造成事件循环尖峰**，连带拖慢 SSE 心跳与 health | `DatabaseSync` 全同步、`BEGIN IMMEDIATE`、`GlobalBus.emit` 同步扇出到所有订阅者、`EventReplay.record` 每次 `JSON.parse` + 2 次 `Buffer.byteLength` | 需要 event loop lag 曲线与事务耗时（监控已存在，只需关联 traceId） |
| **H4** | **渲染端主线程开销**：739KB `/agent` 解析、生产环境 `console.*` 全量 `JSON.stringify` 并转发主进程写文件（含完整 prompt 文本）、`limit: 9999` 列表 reconcile | long task 观察器已存在；代码确认 console 序列化与转发链路 | 需要 long task 与请求耗时的时序对齐 |
| **H5** | **重复初始化请求的单次代价被低估**：`/command` 的 getter 副作用（ripgrep / MCP `getPrompt`）与 `/provider` 的 300ms 窗口，使"重复 3 次"的代价远大于传输体积 | 见 1.2 代码事实 | 需要 `/command` `/provider` 的服务端分段计时（尤其序列化阶段） |
| **H6** | **SSE 重连风暴放大卡顿**（缺陷已由修订版证实，本任务只量化其贡献） | 修订版 §2.5；本任务 1.2 确认 `resumed` 恒为 false | 需要重连次数与重连后请求数的时序关联 |

### 2.2 必须避免的错误归因

| 观测现象 | 不能直接得出的结论 | 需要补充的证据 |
| --- | --- | --- |
| `/session` Wait 约 19.1s | 不能直接认定为同步初始化耗时 19.1s | HTTP 入口、实例就绪、handler 各阶段时间 |
| `/log` Wait 约 7.5～11.9s | **不能认定为服务端日志写入慢**（服务端已是异步有界队列，handler 为微秒级） | 客户端排队时间 vs 服务端 handler 时间 |
| blocked 时间很长 | 不能仅凭 blocked 认定连接池耗尽 | 浏览器连接调度、连接数量、请求实际开始时间 |
| health status 0 | 不代表服务端健康检查逻辑失败（服务端为静态返回） | 区分客户端 3s 超时取消、连接排队与服务端错误 |
| SSE 断开后请求增多 | 不能直接认定为 SSE 重连触发全量初始化 | **本项已由修订版证实**（`resumed` 恒为 false），无需重复论证，只需量化 |
| `Keep-Alive: timeout=5` | 不代表 5 秒连接回收就是主要瓶颈 | 连接复用率、建连耗时及服务端连接策略 |
| `/command` 重复 3 次 | 不能只归因于"缺少缓存" | 需同时确认序列化阶段的 getter 副作用开销 |

特别注意：

- HAR 的 **Wait/TTFB** 是等待服务器响应首字节的时间，可能包含连接排队、服务端排队、事件循环调度、锁等待及业务处理时间，不能简单等同于某段业务代码的执行时间。
- HAR 的 **Blocked** 可能包含浏览器连接调度、连接建立等等待，必须结合连接时序和服务端日志判断。
- `status 0` 常见于请求被取消、超时或连接未正常完成，不能直接作为服务端接口失败的证据。

---

## 3. 总体目标

### 3.1 用户体验目标

1. 新建会话后发送第一条简单消息，不应被无关的日志、SSE、历史数据或配置加载长时间阻塞。
2. 会话创建与首条消息发送路径应保持轻量、可预测。
3. 关联目录数量、历史会话数量增加时，不应导致新目录中的第一个会话明显变慢。
4. 日志上报、健康检查和 SSE 重连不得挤占核心业务请求资源。
5. SSE 断开重连后，只补齐必要状态，不应无条件触发全量初始化。
6. 多会话并发创建时，不应出现请求排队雪崩或 Renderer 长时间无响应。

### 3.2 技术目标

- 明确 `/session`、`/log`、`/global/event`、`/global/health` 的实际耗时构成，**尤其是 handler 之前的部分**。
- 识别本地服务事件循环阻塞、I/O 等待、锁竞争和请求队列积压。
- 建立 Renderer 请求并发、去重、超时和取消策略。
- 降低初始化接口重复请求和大数据加载成本。
- 建立可复现、可对比的性能测试与验收基线。

### 3.3 非目标

本任务不以以下事项作为默认改造目标：

- 不因 HAR 出现 HTTP/1.1 就直接整体升级 HTTP/2（loopback 场景收益有限，真实瓶颈在客户端调度）。
- 不在没有证据时拆分本地服务端口或重构服务进程。
- 不将所有接口简单改成异步后就视为完成。
- 不以隐藏错误、无限延长超时或关闭健康检查的方式掩盖问题。
- 不重复实现已具备的能力：服务端日志有界队列、SSE `id:` 与 `Last-Event-ID` 回放、Config/Skill/Command 的按目录 `InstanceState` 缓存、event loop 监控。
- 不在本任务中顺带重构与新建会话首条消息无关的业务模块（Prompt 内部、MCP、标题生成归既有文档）。

---

## 4. 代码定位（已核查，实施前复核行号）

### 4.1 本地服务端

| 关注点 | 实际位置 | 现状 |
| --- | --- | --- |
| HTTP Server / 监听 | `server/server.ts`、`server/adapter.node.ts`、`server/httpapi-server.node.ts` | 无 keep-alive / timeout 配置（Node 默认） |
| 后端选择 | `server/backend.ts:13-16` | 双后端，**必须先确认 HAR 走的是哪条** |
| `POST /session` | Hono：`server/routes/instance/session.ts:361-386`；HttpApi：`httpapi/groups/session.ts:295-305` + `httpapi/handlers/session.ts:278-296` | **两条路径均无埋点** |
| 实例加载 / 冷启动 | `server/routes/instance/middleware.ts:7-32` → `project/instance-store.ts:142-194` → `project/bootstrap.ts:86-88` | 已有 `[OCTO-PERF][COLD-START]` 打点 |
| 事件发布 / 扇出 | `sync/index.ts:131-171,270-339`；`bus/index.ts:95-122`；`bus/global.ts:14-28`；`server/event-replay.ts:93-111` | 同步扇出，无打点 |
| `POST /log` | `server/routes/control/index.ts:108-159`；HttpApi `httpapi/handlers/control.ts:26-30` | 服务端已异步有界；无打点 |
| `GET /global/event` | `server/routes/global.ts:28-92,118-166`；HttpApi `httpapi/handlers/global.ts:59-125` | 已支持 `id:` / 回放；无打点（实例级 `/event` 有打点） |
| `GET /global/health` | `server/routes/global.ts:97-117` | 静态返回，无需排查服务端逻辑 |
| `GET /command` `/agent` `/provider` | `server/routes/instance/index.ts:439-484`；`server/routes/instance/provider.ts:13-64` | 服务层有缓存，**序列化阶段有副作用 / 额外等待** |
| 存储层 | `storage/db.node.ts`、`storage/db.ts:100-189` | 全同步单连接 |

### 4.2 Renderer 前端

> 注意：实际挂载的渲染端是 `packages/app/octoapp/**`（`packages/app/index.html:21`），`packages/app/src/**` 是未挂载的上游副本，**不要在 `src/` 下改**。

| 关注点 | 实际位置 |
| --- | --- |
| 首条消息 → `POST /session` | `pages/make/index.tsx:5244-5458`（make）；`pages/insight/index.tsx:1470-1498,2132`（insight）；`pages/pattern/index.tsx:681` |
| 新建会话按钮（仅导航） | `components/agent-sidebar.tsx:1192` |
| 目录 bootstrap（并发请求源） | `context/global-sync/bootstrap.ts:146-155,292-403`；`context/global-sync/child-store.ts:179-186`；`context/global-sync/queue.ts:118` |
| SSE 订阅 / 重连 | `context/global-sdk.tsx:141-380`；SDK `packages/sdk/js/src/v2/gen/core/serverSentEvents.gen.ts:91-232` |
| 重连后的全量补拉 | `context/global-sync.tsx:418-445`；`context/sync.tsx:577-586`；`context/model-status.tsx:120-136` |
| health 轮询 | `context/server.tsx:13,159-178`；`utils/server-health.ts:14-99`（10s / 3s 超时 / 2 次重试 / 750ms 缓存 / 无失败退避） |
| 性能日志上报 | `utils/perf-log.ts`（唯一 `/log` 调用方） |
| 请求封装 | `utils/server.ts:21-56`（每请求重建 `Request`、读 3 次 localStorage）；SDK `v2/client.ts` |
| 主线程重活 | JSON 解析 `client.gen.ts:168-172`；console 序列化 `pages/insight/lib/console-serialize.ts` + `packages/desktop/src/main/windows.ts:267-270`；侧边栏 `limit: 9999` |

### 4.3 运行时与数据层

- 桌面 sidecar 为 Node（Electron utilityProcess），`--max-old-space-size=2048`。
- SQLite：`node:sqlite` `DatabaseSync` 单连接、同步、`BEGIN IMMEDIATE`、`busy_timeout=5000`、WAL。
- 日志：单 `WriteStream` + 有界队列 + 轮转（见 1.2），**已治理，无需在本任务重做**。
- 关联目录 / 会话数量与初始化耗时的关系：需在阶段一采集（当前无证据）。

---

## 5. 性能埋点（复用现有体系，只补缺口）

### 5.1 强制约束

- **必须复用** `packages/opencode/src/util/perf.ts` 的 `PerfPrefix` 与 `x-octo-trace-id`，**禁止新增 `[SESSION_PERF]` / `[LOG_PERF]` 之类的新前缀体系**（与 `docs/OctoAgent_首次发消息卡顿专项排查与优化任务书.md` §3.3 一致）。
- 现有前缀已覆盖：`[OCTO-PERF][HTTP][session|message]`、`[SSE][event|dispatch]`、`[DEDUP]`、`[SLOW]`、`[CONFIG]`、`[SKILL]`、`[COMMAND]`、`[MCP]`、`[WORKSPACE]`、`[PROMPT]`、`[HEALTH]`、`[COLD-START]`。本任务如需新维度，只能在此列表上**扩展前缀项**，并同步更新 `PerfPrefix`。
- 阶段字段沿用 `event=<stage>.start|complete|error`；耗时用 `elapsedMs()`（单调时钟）；每条日志自动带 `pid` 与 `traceId`。
- event loop lag / CPU / RSS 监控**已存在**（`util/event-loop.ts`，1s 采样，p99 ≥ 100ms 打 WARN），**不要重复实现**，只需保证能与 traceId 关联。
- 不得为了记录耗时在日志路径中增加大量同步日志输出；不得记录消息正文、Token、密钥或完整隐私路径。

### 5.2 通用请求埋点（新增统一中间件）

当前 traceId 只在 2 个 HttpApi handler 内手动 `PerfTrace.enter`，Hono 路由全部 `traceId="-"`。**本任务必须新增统一入口中间件**（两条后端路径都要覆盖），至少记录：

| 字段 | 含义 |
| --- | --- |
| `traceId` | 一次"新建会话 → 首条消息"流程的关联 ID（复用 `x-octo-trace-id`） |
| `requestId` | 单次请求唯一 ID（当前 `X-Request-Id` 只在 CORS exposeHeaders 中声明，无人设置） |
| `method` / `path` | HTTP 方法与路径 |
| `request.received` | 服务端收到请求（含进入中间件链） |
| `instance.ready` | 实例就绪（复用现有 `[COLD-START]`，本任务只需关联 traceId） |
| `handler.start` / `handler.complete` | 业务处理起止 |
| `response.complete` | 响应写出完成 |
| `queueWaitMs` | 入口到 handler 的等待（中间件 + 实例加载） |
| `handlerMs` | Handler 处理耗时 |
| `ioMs` | 文件、数据库等 I/O 耗时，如适用 |
| `status` / `error` | 响应状态与错误摘要 |

要求：能区分**排队 / 实例冷启动 / 业务处理 / I/O** 四段，而不是只有总耗时。

### 5.3 `POST /session` 专项埋点

按 1.2 的真实调用链分段，**删除 v1 中不存在的步骤（Provider 读取、历史数据读取）**：

1. `request.received`（中间件链入口）
2. `instance.load.start` / `instance.ready`（复用 `[COLD-START]`，含 git 子进程、config、plugin、project 分段）
3. `validate.complete`（zod / Schema 解码）
4. `id.allocate.complete`（`crypto.randomBytes` + slug）
5. `db.transaction.complete`（同步 `BEGIN IMMEDIATE`：SELECT seq + INSERT session + category upsert）
6. `event.publish.complete`（`EventReplay.record` + 同步 `GlobalBus.emit` 扇出，**记录订阅者数量**）
7. `config.get.complete`（`SessionShare.create` 中的 `cfg.get()`）
8. `response.complete`（JSON 序列化 + gzip）

目标：回答 19.1s 究竟落在哪一段，是否存在等待其他任务完成的情况。

### 5.4 `/log` 专项埋点

服务端 handler 为微秒级，**重点是区分"服务端慢"与"客户端排队"**：

- 服务端：`request.received` / `handler.complete`（含 `Log.create`、入队、队列长度、是否触发丢弃）。
- 客户端（渲染端，`utils/perf-log.ts`）：每个批量上报记录 `enqueuedAt`、`flushStartedAt`、`requestSentAt`、`responseAt`，以及**本批并发请求数**。
- 队列与丢弃统计复用 `Log.stats()`，不新增同步日志。

### 5.5 SSE 专项埋点

服务端已支持 `id:` 与回放，**不要重复实现**。需要补：

- 服务端 `/global/event`（当前无打点，实例级 `/event` 已有）：连接建立、`server.connected`（含 `resumed` / `replayed`）、首个业务事件、心跳、断开原因。
- 客户端：现有 `connect.first_frame` / `connect.close` 等指标**必须带 `occurredAt` 与 `reportDelayMs`**（避免把上报延迟误读为网络延迟），并与服务端连接事件对齐。
- 记录每次重连后触发的**补拉请求数量**（用于验证 H6）。

### 5.6 Renderer 专项埋点

- 首条消息提交 → `POST /session` 发出 → 响应收到 → `POST /session/:id/prompt` 发出 → 首个模型流式响应 → UI 可交互。
- **每个请求的"进入队列 / 实际发出 / 响应到达"三个时间点**（H1 的直接证据）。
- 初始化请求的开始、结束与去重命中情况（复用 `[DEDUP]`）。
- 主线程 long task（已有 `utils/long-task.ts`，阈值 200ms），需与请求时序对齐。

---

## 6. 分阶段实施计划

> 顺序原则：先观测 → 再修**已证实且低风险**的缺陷 → 最后做结构性改造。**阶段一未完成前，不得修改 SQL、Skill 扫描范围、MCP 等待策略等"优化"。**

### 阶段一：建立基线与复现（只加观测，不改行为）

任务：

1. 补齐 0.2 的证据基线：HAR 入库、操作系统、后端类型、分支与 commit。
2. 梳理"首条消息提交 → `POST /session` → prompt"的端到端调用链（注意：新建会话按钮不触发 `POST /session`）。
3. 实现 5.2 的统一入口中间件（两条后端路径），消除 `traceId="-"`。
4. 补 5.3 / 5.4 / 5.5 / 5.6 的缺口埋点（复用现有前缀）。
5. 复现 HAR 中 `/session`、`/log`、SSE、health 的异常耗时。
6. 关联已有 event loop lag / CPU / RSS 与 long task 数据到 traceId。
7. 形成基线报告：耗时 Top 10 + 每请求排队/处理/I-O 分段。

交付物：《新建会话性能调用链》《埋点说明（复用 `[OCTO-PERF]`）》《复现与基线报告》

验收标准：

- 能通过一个 `traceId` 关联一次首条消息的关键请求，且服务端不再出现 `traceId="-"`。
- `/session` 总耗时可拆解到 5.3 的各子步骤，**并能明确区分 handler 之前与 handler 之内**。
- `/log` 能区分客户端排队与服务端处理。
- 能确认 HAR 中的 blocked / Wait 与服务端时间线是否对应（给出结论，而非推测）。
- 至少完成 3 次可重复测试，保留原始 HAR 与日志。

### 阶段二：修复请求调度与日志上报并发（P0，对应 H1）

**目标：** 非核心请求不得挤占核心业务请求的连接资源。

任务：

1. 为渲染端请求按优先级分类：
   - P0：首条消息发送、Session 创建、必要状态提交。
   - P1：当前会话必要数据、事件同步。
   - P2：配置、命令、Provider 等可缓存数据。
   - P3：性能日志上报、非关键统计、后台任务。
2. **`/log` 上报并发限制为 1～2**（当前按 traceId 分组 `Promise.all`，最坏 50 并发），并加超时；失败不重试或有限退避。
3. 性能日志在 UI 繁忙 / 首条消息进行中时降级或延后上报。
4. 为 bootstrap 的非关键请求（P2/P3）让路：首条消息进行中时延后或限流。
5. 检查请求取消逻辑，避免取消旧请求时误取消当前会话必要请求。
6. 评估是否需要隔离 SSE 与普通 API 的连接资源——**仅在阶段一证据确认连接竞争后实施**。

验收标准（可判定）：

- 性能日志上报并发数 ≤ 2（可通过埋点断言）。
- 首条消息进行中时，`POST /log` 的排队时间中位数相对基线下降 ≥ 80%。
- 关键请求（P0）不因 P2/P3 请求出现排队（排队时间 ≤ 基线的 20%）。
- 日志上报失败不影响业务请求。

### 阶段三：修复已证实的缺陷（P0/P1）

**目标：** 修复 1.2 中已由代码确认的问题，不依赖新证据。

任务：

1. **SSE 续传（P0）**：修复跨外层重连丢失 `Last-Event-ID` 的问题（SDK 每次调用新建闭包 / 外层循环重新调用 `global.event()`），使 `resumed=true` 生效；服务端能力已具备，**不要重复实现服务端 `id:`**。
2. **重连不全量补拉（P0）**：仅在 `resumed=false`（首次连接 / 服务端重启 / 缓冲轮转）时回退全量；增量路径下不得触发 `bootstrap.refetch()` + 全目录 `bootstrapDirectory` + 全会话 `force` 重拉。
3. **`/command` 去重与缓存（P1）**：纳入统一去重/缓存（当前每目录 bootstrap 裸调），明确失效条件（配置变更、Skill 变更、目录切换）。
4. **`/command` 序列化副作用（P1）**：评估 `template` getter 在 `JSON.stringify` 时触发 ripgrep / MCP `getPrompt` 的开销，避免列表接口产生副作用（需保持命令语义不变）。
5. **`/provider` 额外等待与噪音（P1）**：评估 300ms 远程刷新窗口是否可后台化；移除或降级每次请求的 `console.log` 诊断。
6. **渲染端 console 噪音（P1）**：生产环境热路径的 `console.*`（含完整 prompt 文本、完整 provider 列表、完整 models API 载荷）降级或采样，避免主线程序列化 + 主进程写盘。
7. **health 失败退避与滞回（P2）**：区分超时 / 取消 / 连接排队 / 服务端错误；持续失败时退避，避免 UI 频繁切换健康状态。

验收标准（可判定）：

- SSE 重连在缓冲有效时 `resumed=true`，且重连后请求数 ≤ 必要业务请求数（给出具体上限）。
- 无无限快速重连；断线期间事件不丢失、不重复。
- 重复初始化请求数量相对基线下降 ≥ 80%（`/command` 尤其）。
- `/command` 列表接口不再产生 ripgrep / MCP 副作用调用（或其开销有明确上限与证据）。
- health 失败原因可区分。

### 阶段四：服务端关键路径（P0/P1，对应 H2/H3）

**目标：** 基于阶段一证据，消除经确认的服务端长时间阻塞。

任务：

1. 依据阶段一结果确定真正的长耗时步骤（**优先验证实例冷启动假设 H2**）。
2. 评估将可延迟的初始化工作从 Session 创建关键路径拆出（`bootstrap.ts` 已区分 critical / background，需确认首条消息路径实际等待了什么）。
3. 评估同步 SQLite 事务范围、`BEGIN IMMEDIATE` 锁竞争与慢查询；**在证据不足时不得修改 SQL 或减少查询字段**。
4. 评估同步 `GlobalBus.emit` 扇出与 `EventReplay.record` 的开销（订阅者数量、每事件 `JSON.parse` + `Buffer.byteLength`）。
5. 避免在请求 Handler 中执行大规模同步计算或大对象序列化。
6. 缩小共享临界区；不得引入新的全局锁或串行队列使不同会话互相阻塞。
7. 保证异步化后 Session 状态、事件顺序和错误处理正确。

设计原则：

- Session 创建接口只等待创建会话所必需的操作。
- 非关键初始化可后台执行，但必须有明确状态、失败处理和重试边界。
- 不能让前端误以为初始化已完成，而后端关键数据实际尚未就绪。
- 不能通过无条件并行化破坏数据库事务、事件顺序或状态一致性。

验收标准：

- 已定位的阻塞点有明确修复记录和前后对比数据。
- 服务端不存在由本次改造引入的未处理 Promise、资源泄漏或任务丢失。
- Session 创建关键路径耗时显著下降（给出相对基线的比值门槛）。
- 事件循环延迟不再随单次 Session 创建出现明显尖峰（p99 ≤ 100ms，与现有监控阈值一致）。
- 并发创建会话时，状态和数据一致性正确。

### 阶段五：初始化数据按需加载与缓存（P1）

重点对象：

| 接口/数据 | HAR 观测 | 代码现状 | 优化方向 |
| --- | --- | --- | --- |
| `/command` | 约 86.3KB，重复 3 次 | 每目录 bootstrap 裸调、无缓存；序列化有副作用 | 去重、缓存、变更后失效、消除副作用 |
| `/provider` | 约 19.8KB，重复 2 次 | 两个 scope、`staleTime` 1s、服务端 300ms 窗口 | 缓存稳定配置、按需刷新、后台化远程刷新 |
| `/agent` | 约 739KB | `ensureQueryData`、无 staleTime、5min GC | 字段裁剪 / 拆分 / 延迟加载 / 压缩 |
| 其他初始化接口 | 多个接口重复出现 | 每目录 ≥8 个无缓存请求 + N 个 warm | 梳理触发者与依赖，区分首屏必需与非必需 |

任务：

1. 梳理初始化接口依赖图，区分首屏必需和非必需数据。
2. 对稳定数据采用会话级或应用级缓存，明确失效条件（配置变更、Provider 更新、工作目录切换）。
3. 对大数据接口评估字段裁剪、分页、延迟加载和压缩。
4. 避免同一时间多个组件重复请求相同资源。
5. 避免在 Renderer 主线程同步执行大规模数据转换。
6. 缓存不得跨用户、工作目录或权限边界错误复用。

验收标准：

- 新建会话关键路径不再等待非必要的大数据接口。
- 重复初始化请求数量显著下降（相对基线 ≥ 80%）。
- 缓存失效和目录切换行为正确。
- 大数据加载不会造成明显 UI 卡顿（long task P99 有明确门槛）。
- 不出现因缓存导致的配置、模型或权限状态错误。

### 阶段六：回归测试与性能验收

测试场景：

1. 全新工作目录，新建会话并发送 `hi`。
2. 已关联多个工作目录，在新目录中新建第一个会话。
3. 单个目录存在几十个历史会话时，新建会话并发送 `hi`。
4. 连续新建多个会话并分别发送首条消息。
5. 多会话并发创建。
6. 日志高频产生时新建会话。
7. SSE 主动断开后恢复（缓冲有效 / 缓冲失效两种情况）。
8. 服务端短暂繁忙或 health 超时。
9. `/command`、`/provider`、`/agent` 缓存命中和失效。
10. 服务端重启、日志写入失败、数据库繁忙等异常场景。

性能指标与门槛（**绝对毫秒值在阶段一基线后确定，此处给出可判定的相对/结构性门槛**）：

| 指标 | 采集方式 | 验收要求 |
| --- | --- | --- |
| 新建会话接口耗时 | Renderer + 服务端埋点 | P50/P95 相对基线下降，无异常长尾 |
| handler 之前的等待 | 服务端分段埋点 | 可解释；冷启动场景单独标注 |
| 点击新建到 UI 可交互 | Renderer 性能埋点 | 不被非必要初始化阻塞 |
| 首条消息提交到请求发出 | Renderer 埋点 | 无无关请求排队 |
| 首条消息到首个模型响应 | 端到端时间 | 与模型服务耗时分开统计 |
| `/log` 排队时间 | 客户端 + 服务端埋点 | 相对基线下降 ≥ 80%；不再出现秒级异常等待 |
| 性能日志上报并发 | 客户端埋点 | ≤ 2 |
| Event Loop Delay | 现有监控 | p99 ≤ 100ms，无与会话创建对应的长时间尖峰 |
| Renderer 长任务 | 现有 long task 观察器 | 无本次改造引入的明显长任务（给出 P99 门槛） |
| 初始化重复请求 | 请求 trace 统计 | 相对基线下降 ≥ 80% |
| SSE 重连后的同步请求数 | SSE 埋点 | 缓冲有效时仅增量恢复；给出请求数上限 |
| 实例创建次数 | `[COLD-START]` 埋点 | 同一 workspace 连续操作期间 = 1 |

最终验收必须同时提供 P50、P95、最大值和原始测试记录。

---

## 7. 根因隔离实验

在阶段一期间执行。每次实验只改变一个变量，保证结论可解释。**优先复用现有开关，不要新造。**

| 实验 | 操作 | 主要验证问题 |
| --- | --- | --- |
| A：关闭性能日志上报 | `localStorage["octo-perf-log"] = "0"` | 日志上报链路是否放大卡顿（H1） |
| B：限制 `/log` 并发 | 临时将上报并发改为 1 | 排队是否来自日志上报 |
| C：暂停 SSE | 测试环境暂停 SSE 订阅，保留必要业务 API | SSE 是否造成连接资源竞争 |
| D：最小化初始化 | 仅保留 Session 创建与首条消息必需请求 | `/session` 自身是否慢（H2） |
| E：降低 Renderer 并发 | 临时限制普通请求并发，优先保证核心请求 | 请求调度是否导致排队 |
| F：事件循环对照 | 使用现有 `util/event-loop.ts` 数据，关联 traceId | 是否存在主线程阻塞（H3） |
| G：隔离日志写入 | 测试开关将日志写入替换为内存队列 | 文件 I/O 是否为瓶颈（服务端已有队列，预期影响有限） |
| H：关闭事件循环监控 | `OPENCODE_EVENT_LOOP_MONITOR=0` | 监控自身开销 |

实验要求：

- 记录每组实验的代码版本、机器环境、操作系统、后端类型、目录数量、历史会话数量和测试步骤。
- 每组至少重复 3 次，尽可能保持环境一致。
- 不允许在生产用户环境中通过永久关闭日志、SSE 或健康检查来验证。
- 实验结束恢复所有临时开关。
- 将实验结果、原始 HAR 和日志纳入交付材料。

---

## 8. 自动化测试要求

### 8.1 服务端单元测试

- 统一入口中间件正确注入 `traceId` / `requestId`，且两条后端路径行为一致。
- Session 创建关键步骤的埋点字段齐全（**用注入时钟断言字段，不做易抖动的耗时断言**）。
- Session 创建失败时状态和资源清理正确。
- `/log` 在高负载下不阻塞业务请求（现有有界队列行为回归）。
- SSE `Last-Event-ID` 有效时返回 `resumed=true` 且回放不重复；缓冲失效时安全回退。
- Health 超时、取消和服务端错误能够区分（客户端侧）。

### 8.2 Renderer 集成测试

- 新建会话只触发预期数量的关键请求。
- 多组件同时请求同一初始化资源时能够去重。
- 性能日志上报并发受控（≤ 2）。
- SSE 断开不会引起无限重连；缓冲有效时不会触发全量刷新风暴。
- 切换工作目录后缓存正确失效。
- 旧请求取消不会影响新会话。

### 8.3 端到端测试

至少覆盖：

- 新目录 + 首条 `hi`。
- 大量历史会话目录 + 首条 `hi`。
- 连续新建多个会话。
- 日志高负载 + 新建会话。
- SSE 断连恢复（缓冲有效 / 失效）+ 新建会话。
- 服务端繁忙 + 首条消息发送。

测试应验证功能正确性和性能指标，不能仅以接口返回 200 作为通过标准。

---

## 9. 风险与约束

1. **异步化风险：** 可能改变 Session 创建、事件发布和数据持久化顺序，必须明确状态机与一致性边界。
2. **日志丢失风险：** 渲染端性能日志降级/限流可能丢诊断数据；服务端内存队列在进程退出时可能丢失未落盘日志，必须区分普通诊断日志与不可丢失日志。
3. **缓存风险：** 配置、Provider、Agent 数据可能在切换目录或修改设置后过期，必须定义失效机制。
4. **SSE 恢复风险：** 增量同步依赖 `Last-Event-ID` 与服务端缓冲；缓冲轮转 / 服务端重启时必须安全回退全量同步。
5. **并发控制风险：** 限制并发不能导致核心请求被低优先级任务长期阻塞，应采用明确的优先级和公平调度策略。
6. **监控开销风险：** 性能埋点本身必须轻量，禁止高频同步写日志；不得"用更多日志证明性能问题"。
7. **双后端风险：** 埋点与修复必须覆盖 HAR 实际使用的后端；另一条路径至少不能回退。
8. **兼容性风险：** 改造需兼容 macOS、Windows 桌面客户端和现有本地服务调用方式。
9. **与既有任务冲突风险：** 本任务的请求削减、缓存、SSE 改动可能与 Design 会话切换方案、用户侧卡顿修订版冲突，改动前需核对。

---

## 10. 最终交付清单

- [ ] 证据基线补齐：HAR 入库、操作系统、后端类型、分支与 commit。
- [ ] 新建会话到首条消息的完整调用链文档。
- [ ] HAR 请求时序与服务端日志关联分析。
- [ ] 统一入口中间件与缺口埋点（复用 `[OCTO-PERF]`，无 `traceId="-"`）。
- [ ] Event Loop Delay 与关键资源监控结果（复用现有监控，关联 traceId）。
- [ ] 根因分析报告，明确**已证实 / 已排除 / 仍待验证**的问题。
- [ ] 请求调度与性能日志上报并发改造代码。
- [ ] SSE 续传与重连补拉修复代码。
- [ ] `/command` / `/provider` / `/agent` 去重、缓存或按需加载优化代码。
- [ ] 服务端关键路径阻塞点修复代码（如有）。
- [ ] 单元测试、集成测试和端到端测试。
- [ ] 修复前后性能对比报告（P50/P95/最大值）。
- [ ] macOS、Windows 回归验证结果（不可验证项必须明确标注）。
- [ ] 变更文件清单、风险说明和回滚方案。

---

## 11. 执行要求与完成定义

### 执行要求

1. 从当前目标分支实际代码出发，先定位实现并**复核本文行号**，不得凭空假设模块路径。
2. 先完成阶段一埋点和基线，基于证据确定根因；阶段一未完成前不得做结构性"优化"。
3. 不得重复实现已具备的能力（见 3.3 非目标）。
4. 每次修改聚焦一个主要问题，提交前运行对应测试。
5. 不得为了性能优化破坏会话数据、消息顺序、事件一致性和日志可观测性。
6. 如果证据推翻当前假设，应更新任务方案，不得为了符合本文而强行修改。
7. 每个阶段完成后更新任务进度、测试结果、剩余问题和下一步计划。
8. 不得只提交代码而缺少复现、验证和性能对比材料。

### 完成定义（Definition of Done）

只有同时满足以下条件，任务才可标记完成：

- HAR 中 `/session`、`/log`、SSE、health 的异常耗时来源已明确解释，且区分了**客户端排队 / 服务端处理 / handler 之前**。
- 主要根因已通过埋点和对照实验确认，不再依赖推测。
- 新建会话和首条消息关键路径不受非必要日志及初始化任务阻塞。
- 性能日志上报并发 ≤ 2，且不阻塞首条消息请求。
- SSE 断连恢复在缓冲有效时不触发全量初始化；服务端 `id:` 与回放能力未被重复实现。
- 重复初始化请求相对基线下降 ≥ 80%，缓存失效与目录切换行为正确。
- 多目录、多历史会话和连续新建会话场景通过回归测试。
- 性能指标有修复前后可复核的数据，且无明显功能回退。
- 所有 P0 问题关闭；P1 问题关闭或给出明确影响、规避方式和后续计划；P2 可记录延后。
- 不可验证项（如缺少某平台实机）必须明确标注，不得用模拟数据冒充验收。

---

## 附录 A：日志检索关键字（复用现有体系）

```text
[OCTO-PERF][HTTP][session]
[OCTO-PERF][HTTP][message]
[OCTO-PERF][SSE][event]
[OCTO-PERF][SSE][dispatch]
[OCTO-PERF][COLD-START]
[OCTO-PERF][DEDUP]
[OCTO-PERF][SLOW]
[OCTO-PERF][HEALTH]
traceId=
requestId=
queueWaitMs=
handlerMs=
ioMs=
eventLoopDelay=
```

## 附录 B：建议的最终性能报告格式

| 场景 | 指标 | 修复前 P50/P95/Max | 修复后 P50/P95/Max | 变化 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 新目录首个会话 | 新建会话耗时 | 待采集 | 待采集 | 待计算 | 待验证 |
| 新目录首个会话 | handler 之前的等待 | 待采集 | 待采集 | 待计算 | 待验证 |
| 大量历史会话 | 新建会话耗时 | 待采集 | 待采集 | 待计算 | 待验证 |
| 首条 `hi` | 提交到请求发出 | 待采集 | 待采集 | 待计算 | 待验证 |
| 日志高负载 | `/log` 排队时间 / TTFB | 待采集 | 待采集 | 待计算 | 待验证 |
| SSE 重连 | 恢复耗时 / 请求数 | 待采集 | 待采集 | 待计算 | 待验证 |
| 多会话并发 | 创建耗时及失败率 | 待采集 | 待采集 | 待计算 | 待验证 |

## 附录 C：与既有任务书的分工映射

| 本任务阶段 | 关联既有文档条目 | 说明 |
| --- | --- | --- |
| 阶段二（请求调度 / 日志上报） | 修订版 P0-5（日志治理）、P1-2（客户端去重） | 服务端日志队列已完成，本任务聚焦渲染端并发 |
| 阶段三（SSE 续传 / 重连补拉） | 修订版 P0-4 | 缺陷已证实，本任务负责落地与量化 |
| 阶段三（`/command` `/provider` `/agent`） | 首次发消息任务书 §5（Skill/Command） | 避免与 Skill 扫描范围优化冲突 |
| 阶段四（服务端关键路径） | 修订版 P0-1（Prompt 打点）、P0-6（实例抖动） | Prompt 内部不在本任务范围 |
| 阶段五（按需加载与缓存） | Design 会话切换方案 v2 | 请求削减方向一致，改动需互相核对 |
