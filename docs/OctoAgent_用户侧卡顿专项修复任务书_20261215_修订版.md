# OctoAgent 用户侧卡顿专项修复任务书（2026-12-15 修订版）

> 任务类型：性能专项 / 长程开发任务
> 优先级：P0
> 目标平台：Windows 优先，兼顾 macOS
> 依据：用户侧日志 `2026-12-15T015247.log`（1356 行 / 199,685 字节 / 01:52:47–01:54:20）、PR #1261、当前分支 `fix/octoagent-duplicate-requests`
> 本版相对原稿的变更：按日志逐行复核后**推翻 4 条结论、修正 6 组数据、新增 7 项 P0 任务**。原稿保留在 `docs/OctoAgent_用户侧卡顿专项修复任务书_20261215.md`。
> 任务原则：以用户首次发送消息后尽快看到正式 Agent 响应为最终目标；先定位、再修复、再回归，不允许仅通过减少日志或关闭功能掩盖问题。

---

## 0. 修订摘要（先读这一节）

原稿把 44 秒归因于"上游模型接口响应头/首包迟迟未返回"，并把阶段二定为"解除标题生成对主消息的阻塞"。**这两条都与证据不符**：

1. 标题请求的响应头里 `date: Tue, 15 Dec 2026 01:53:35 GMT`、`x-oneapi-request-id=20261215015333...`——上游 01:53:33 收到请求、01:53:35 就写出了响应头；本地却到 01:54:17 才收到（`duration_ms=43933`）。**延迟发生在"上游写响应 → 本地收到"之间，不是上游首包慢。**
2. 标题生成在 `prompt.ts:2060-2067` 是 `Effect.ignore + Effect.forkIn(scope)`，**从未被 await**。原稿阶段二与"标题阻塞 0ms"验收项当前已满足，达成它不能证明任何事。
3. 44 秒内日志**零输出**，且主链路 `resolveTools completed`（L1088）到 `session.processor process`（L1299）同样卡了 47 秒。标题 fiber 与主链路是**同时停住**，不是主链路等标题。
4. `D:\agent1215` 实例在 01:52:49 与 01:53:32 **被创建了两次**，导致 plugin / LSP / format / file.watcher / memory.worker / schedule.worker 全部初始化 3 轮。原稿完全未提及实例抖动。

因此本版的第一优先级不是"解阻塞"，而是**补齐 Prompt 主链路打点 + 进程健康度监控**，先把 47 秒盲区定位出来。

---

## 1. 日志硬事实（可逐行复核）

### 1.1 总量与分布

| 指标 | 实测 |
|---|---|
| 总行数 / 字节 | 1356 / 199,685 |
| 时间跨度 | 01:52:47 → 01:54:20（93s） |
| 级别 | INFO 1174 / WARN 45 / ERROR 44 / 堆栈续行 85 |
| `POST /log` | 67 次 |
| `workspace-routing` + `instance-store` + `instance-context` | 240 + 240 + 160 = **640** |
| `provider` / `default` / `plugin` / `tool.registry` / `skill` / `mcp` / `bus` | 87 / 76 / 45 / 38 / 36 / 36 / 21 |

### 1.2 每秒行数（原稿只提了 01:53:33）

| 时刻 | 行数 | 备注 |
|---|---|---|
| 01:52:51 | 319 | 其中 `provider` 82（含 40 条 ERROR）、路由三件套 168 |
| 01:53:12 | 126 | MCP 连接完成 + SSE 第 1 次重连 |
| 01:53:32 | 96 | 实例重建 + 会话创建 |
| 01:53:33 | 362 | 发消息关键路径（全日志峰值） |
| 01:54:20 | 124 | SSE 重连后的全量 bootstrap 风暴 |

### 1.3 静默窗口（相邻日志行间隔 ≥ 2s）

| 位置 | 间隔 | 前后事件 |
|---|---|---|
| L574 | +5125ms | 01:52:52 → 01:52:57，octo-d2c 子进程 stderr `[core-online] 正在加载模块` |
| L577 | **+14614ms** | 01:52:57 → 01:53:11，3 次 `AbortSignal.timeout` 触发（L577/587/597，堆栈 L604 `Timeout._onTimeout`） |
| L733 | **+20699ms** | 01:53:12 → 01:53:32，其间无任何日志；随后会话创建 |
| L1200 | **+43655ms** | 01:53:33 → 01:54:17，标题请求响应到达 |
| L1231 | +2634ms | 01:54:17 → 01:54:19 |

**93 秒的日志跨度里约 84 秒落在这 5 个静默窗口内。** 这是本次分析最重要的结构性事实：日志不仅"多"，而且在关键时刻"完全没有"。

### 1.4 噪音构成

- **40 条 ERROR `Provider does not exist in model list <name>`**（L267-286、L469-488，01:52:51 两轮各 20 条），占全日志 ERROR 的 91%。
- **4 条 ERROR `MCP error -32601: Method not found failed to get prompts`**：pixso（01:52:51、01:53:33）、octo-d2c 与 octo-mcp（01:53:33）。**其中 3 条落在发消息关键路径上**（L988/989/1104）。
- **17 条 WARN `duplicate skill name`**，重复源包含 `dist`（L1189）、`vendor`（L1190-1192）、`node_modules`（L1196）。
- **8 条 `abort-debug`**，全部 `from_user_code=no`、`top_frames=[]`（见 §2.8）。
- **38 条 `tool.registry` INFO**（L1045-1082），每次 `resolveTools` 逐工具打一条。

---

## 2. 对原稿的证据修正

### 2.1 【推翻】44 秒不是上游首包慢

关键行（L1200）：

```text
status=200 headers={... "date":"Tue, 15 Dec 2026 01:53:35 GMT",
"x-oneapi-request-id":"202612150153335110527728268d9d6wQ0rf2NV", "server":"nginx/1.21.5"} duration_ms=43933
```

- `x-oneapi-request-id` 内嵌时间戳 `20261215015333` → 上游 01:53:33 收到请求。
- `date` 头 = 01:53:35 → 上游（nginx）01:53:35 已写出响应头，**距请求仅 2 秒**。
- 本地 `duration_ms=43933` → 本地 01:54:17 才收到响应头。
- 响应体 `created: 1797299610` = 01:53:30，早于本地发请求的 01:53:33，说明上游时钟比本地慢约 3s；按 +3s 校正 `date` 后，本地仍有约 **39 秒**缺口。
- `chunk_count=1 total_bytes=1265`（L1205）：整个响应一次性到达，不是流式逐 chunk。

**结论：上游 2 秒内就产出了响应，剩下约 39–42 秒发生在"上游写响应 → 本地收到"之间。** 可能来源只有两类：网络链路缓冲（中间代理 / nginx `proxy_buffering`）、本地进程或事件循环停滞。原稿 §2.2 的结论必须删除。

原稿 §2.2 中仍然成立的要求：分别记录标题模型与正式模型的请求开始 / 连接建立 / 响应头 / 首包 / 首 Token / 结束；保留 provider、model、agent、session、requestId；区分 DNS / TCP / TLS / 连接池等待 / 上游 TTFB / 本地排队。**并新增：必须记录上游响应 `date` 头与本地接收时刻的差值**，这是本次唯一能区分"上游慢"与"本地慢"的证据。

### 2.2 【推翻】标题生成没有阻塞主消息

代码（`packages/opencode/src/session/prompt.ts:2060-2069`）：

```ts
step++
if (step === 1)
  yield* title({ session, modelID, providerID, history: msgs })
    .pipe(Effect.ignore, Effect.forkIn(scope))
const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
```

- `Effect.forkIn(scope)` 返回的 Fiber 句柄被丢弃，全文无 `Fiber.join/await`。
- `Effect.ignore` 吞掉失败；`forkIn` 默认 `daemon=true`，父 fiber 结束不会带走它。
- 日志侧佐证：标题 fiber 的 `title model resolved`（L1109）出现在主链路 `resolveTools completed`（L1088）**之后**，说明两者是并发交错，不是串行等待。

**原稿需删除**：§4 阶段二标题"解除标题生成对主消息的阻塞"、§5.2"标题生成对正式 Agent 的额外阻塞 0ms"、DoD 第 1 条"首条消息不再同步等待标题生成"。这些已经满足。

**标题路径的真实问题（全部未修复）**：

| 问题 | 证据 |
|---|---|
| fork 早于 `getModel`，标题请求先发出并与主请求争抢同一 provider 连接池 | `prompt.ts:2060` vs `2069` |
| 无超时 | L1139 `options_timeout_signal_present=false`；`prompt.ts` 全文 0 处 `timeout`/`AbortSignal` |
| 无 sessionId 去重（仅靠 `isDefaultTitle` + 单条 user 守卫） | `prompt.ts:248-255` |
| 写回时不复检标题是否已被用户修改 | 入口 `prompt.ts:249` 校验一次，写回 `prompt.ts:356-361` 不复检 |
| 会话取消不中断标题（daemon fiber 挂在 SessionPrompt layer scope） | `prompt.ts:168-171` → `run-state.ts:100-108` 只中断 runLoop fiber |
| 失败时用主模型重跑一次，放大延迟 | `prompt.ts:335-343` |
| `title_model=[]` 时回退主模型 | L1109 `reason=no_available_title_model`；`provider.ts:1405-1410` |

### 2.3 【新发现】主链路存在 47 秒打点盲区

时间线：

| 行 | 时刻 | 事件 |
|---|---|---|
| L1038 | 01:53:33 | `session.prompt step=0 loop` |
| L1043-1088 | 01:53:33 | `resolveTools` started → `mcp tools assembled` → `tool search enabled` → completed（duration=62） |
| L1179-1199 | 01:53:33 | `sys.skills` 触发的 discover 251.8ms / load 346.2ms / command build 459.6ms |
| — | 01:53:33 → 01:54:20 | **无任何主链路日志** |
| L1299 | 01:54:20 | `session.processor process`（`processor.ts:845` 入口即打点） |
| L1300 | 01:54:20 | `llm ... small=false agent=octo_make` |

主链路在 `prompt.ts:2238 prepareRequest` 之后到 `2280 handle.process` 之间只剩 `MessageDebug.dumpTurn`（`prompt.ts:2249`）——而 `dumpTurn` 已被注释禁用（`message-debug.ts:110-112`），可排除。`insertReminders`（`prompt.ts:2191`）对非 plan agent 在 `prompt.ts:408` 提前 return，无 I/O，可排除。

**因此 47 秒只能落在 `prepareRequest` 尾部这些完全没有打点的调用里**：

- `plugin.trigger("experimental.chat.messages.transform")`（`prompt.ts:917`）
- `config.get()`（`prompt.ts:918`）
- `MemoryStore.system(...)` 跨会话记忆注入（`prompt.ts:923-938`）
- `Effect.all([sys.skills, sys.environment, instruction.system(), MessageV2.toModelMessagesEffect])`（`prompt.ts:939-944`）——其中 `sys.skills` 已知耗时约 1.06s，`instruction.system()` 有 5s 超时（`instruction.ts:99`）可排除 47s
- `MemoryDebug.dumpInject(...)` 落盘（`prompt.ts:973-984`）

**这是本次第一优先级任务**：不补这几处打点，47 秒永远无法定位，任何"优化"都是盲改。

### 2.4 【新发现】实例被重建 2 次，全局资源初始化 3 轮

| 行 | 时刻 | 事件 |
|---|---|---|
| L14-15 | 01:52:49 | `C:\Users\b30007144 load:cache-miss` + `creating instance` |
| L47-48 | 01:52:49 | `D:\agent1215 load:cache-miss` + `creating instance` |
| L385-386 / L412 / L414 | 01:52:51 | home 目录**再次** file.watcher init / memory.worker starting / schedule.worker starting |
| L754-755 | 01:53:32 | `D:\agent1215 load:cache-miss` + `creating instance`（**第二次**） |
| L830-857 | 01:53:33 | plugin 15 条 + lsp + format + file.watcher + memory.worker + schedule.worker **第三轮** |

即 46 秒内发生了 **3 次完整实例初始化**（plugin 加载 3×15 条、`message-bridge.plugin.js` 加载 3 次、`plugin-sdk-seed` 5 次）。日志中**没有任何 dispose / invalidate 打点**，无法判断是谁触发了销毁。

原稿 §3.3 只提"不得因新建多个会话而重复初始化全局资源"，但没有把"实例在 46 秒内重建 2 次"作为独立 P0。

### 2.5 【修正】SSE 指标不可直接采信，且重连风暴已被证实

5 次连接：服务端 `global event connected`（L39/623/758/1234/1238）、`disconnected`（L607/735/1235/1236）。

| attempt | firstFrameMs | lifetimeMs | eventCount | 上报时刻 |
|---|---|---|---|---|
| 1 | 84.1 | 16285.6 | 3 | 01:53:12 |
| 2 | 5693.4 | 20702.8 | 1 | 01:53:32 |
| 3 | 5629.8 | 21121 | 16 | 01:54:20 |
| 4 | 未记录 | 18012.5 | **0** | 01:54:20 |
| 5 | 13147.4 | — | — | 01:54:20 |

**指标自相矛盾**：attempt 4 的 close 与 attempt 5 的 first_frame 都上报于 01:54:20，而服务端对应的 `global event connected` 也在 01:54:20。若 attempt 5 此刻才建连，`firstFrameMs=13147.4` 不可能成立。

原因：这些指标由 renderer 经 `POST /log` fire-and-forget 上报（`packages/app/octoapp/utils/perf-log.ts:40-62`），renderer 卡顿时上报会成批延后。**`firstFrameMs` / `lifetimeMs` 更可能反映 renderer 主线程卡顿，而不是网络延迟。** 原稿 §2.3 的表格必须加这条限定，并要求指标可信化（见 §4 P0-4）。

代码侧已核实的真实缺陷（原稿方向正确，此处补充精确位置）：

- 双层重连：外层固定 250ms 无退避（`global-sdk.tsx:52,268-270`）；SDK 内层 3s→30s 指数退避、无抖动、`sseMaxRetryAttempts` 从未传入 → **无限重试**（`serverSentEvents.gen.ts:96-97,225-232`）。
- 15s 心跳看门狗 abort 后走最快 250ms 路径（`global-sdk.tsx:123-137`）。服务端每 10s 发 heartbeat（`routes/global.ts:42-52`），若 heartbeat 被正常消费，看门狗不应触发。5 次 lifetime 全落在 16–21s → **heartbeat 没被 renderer 消费到**，与主线程卡顿一致。
- 服务端**从不发 SSE `id:`**（`routes/global.ts:70` 只有 `data`；`httpapi/handlers/global.ts:26` 显式 `id: undefined`）→ 客户端 Last-Event-ID 是死代码，断线零补偿。
- `stop()` 不 await `run`（`global-sdk.tsx:278-282`），`started` 是普通布尔，可能出现两个 `while` 循环并存。
- **重连触发全量 bootstrap 已被日志证实**：L1240-L1356（01:54:20）在一次重连后连续发出 `/provider`、`/path`、`/config`、`/project/current`、`/session/status`、`/command`、`/vcs`、`/permission`、`/question`、`/provider`、`/mcp`，与 `global-sync.tsx:403-413` → `bootstrap.ts:283-389`（每 directory 13 请求）完全对应，仅 1.5s 节流窗口（`bootstrap.ts:62-64`）。**这发生在用户发消息后第 47 秒，直接加剧卡顿。**

### 2.6 【修正】MCP 数据与原稿不符

| server | 类型 | 工具数 | 冷启动 |
|---|---|---|---|
| `uxr-tool` | remote（`octo.hdesign.huawei.com`） | 10 | 01:52:50 → 01:52:51 |
| `pixso` | remote（`127.0.0.1:3667`） | **0** | 01:52:50 → 01:52:51 |
| `octo-d2c` | local（npx tarball） | 4 | 01:52:50 → **01:53:12（22s）** |
| `octo-mcp` | local | 4 | 01:52:50 → **01:53:12（22s）** |

- L1083-1084：`connectedCount=4 totalClients=4 waitedMs=0`、`allToolCount=18 filteredToolCount=8`。原稿"4 个 MCP Server 已连接"与"不得禁用 octo-d2c"结论正确。
- **`core-online` 是 octo-d2c 子进程自己的 stderr**（L574-575，模块路径 `Temp/octo-core-cache/core-a80a00c2.js`），**不在本仓库**（全仓 0 命中）。原稿 §2.5-6"继续定位 core-online 模块加载耗时"无法执行，改为"确认来源并纳入 octo-d2c 侧跟进"。
- **`local` 类型 MCP 不进入重连/健康检查链路**：`mcp/reconnect.ts:713-791` 的 `waitForAgentMcpReady` 只处理 `remoteConfigs`，而 `remoteConfigs` 仅在 `type === "remote"` 时写入（`mcp/index.ts:683-686`）。`octo-d2c` / `octo-mcp` 只能靠 `tools()` 的 5s connecting 窗口（`mcp/index.ts:820-881`），超时后 connecting 的 server 被**静默丢弃**（`mcp/index.ts:871-873`），无错误无告警。
- 原稿 §2.5-4 / 阶段六"对同一 MCP 进程做跨会话复用"**已实现**（`mcp/index.ts:627` 用按 directory 的 `InstanceState`），不要重复做。
- `pixso` `toolCount=0` 但 `status=connected`，`octo_design` 绑定 `mcp: ["pixso","octo-d2c"]`（`agent/agent.ts:441`）——需确认是否会误导 Agent。

### 2.7 【修正】Skill / Config / Session 数据

**Skill**（原稿 §2.6 数值有误）：

| 项目 | 日志实测 | 原稿 |
|---|---|---|
| discover | `durationMs=251.8 matches=117 dirs=126` | 251.8ms ✓ |
| load | `durationMs=346.2 count=98` | 384.8ms ✗ |
| command build | `durationMs=459.6 count=158` | 432.3ms ✗ |

- 17 条重复名警告，重复源含 `dist`（L1189）、`vendor`（L1190-1192）、`node_modules`（L1196）→ 证实 `skill/index.ts:199-228` 三处无界 `**/SKILL.md` 会扫进依赖与构建目录。
- 2 次 `POST /skill/refresh`（L879、L889），且 **`search=` 为空 → 未带 `directory`，回落到 home 目录实例**。这与 `global-sync.tsx:499-504` 注释声称"带上真实目录"不符，是明确缺陷。
- 原稿 §2.6"Skill 缓存按 workspace / 全局作用域隔离"**已实现**（`effect/instance-state.ts:42-48` 按 directory 分片；`skill/index.ts:442-450` 因 `skill_config.json` 是全局配置而 `invalidateAll`），不要重复做。真实缺口是**完全没有文件监听**（`file.watcher.updated` 唯一订阅者是 `project/vcs.ts:306`）。

**Config**（原稿 §2.7 全部核对无误）：`global.complete durationMs=214`；`opencode.json` 读 182.8ms（5937 字节）/ parse 3.6ms；`octo.json` 读 1.7ms / parse 3.1ms；缺失文件检查 0.3–7.4ms。

> **182.8ms 读一个 6KB 文件** 与 skill discover 251.8ms / 126 目录，共同指向这台 Windows 机器的**文件系统 I/O 异常慢**（杀软 / 网络盘 / 磁盘争用）。这是"本地停滞"假设的独立佐证。

**Session List**（原稿 §2.4 的 1.285s 差值已有解释方向）：服务端 L226-229 `query 2.9ms / mapping 0ms / request.complete 3.5ms`；客户端 L458 `trigger=session-list totalDurationMs=1289.1 resultCount=0 limited=true`。该请求是 `D:\agent1215` 的首个请求，1.28s 落在**进入 handler 之前的实例冷启动**（L47-48 cache-miss + creating instance、配置 214ms、plugin 加载）。缺的是 HTTP 入口到 handler 的分段计时。

**Message**：L1101-1103 服务端 `db 0.6ms / hydrate 0.8ms / total 2.7ms`；客户端 L1105/1124/1178 分别为 188ms / 140ms / 54.9ms。服务端与客户端 traceId 部分可对齐（`19bdc400`、`6a087a75`），部分服务端打点 `traceId=-`（L1039-1040、L1106-1107）→ 原稿 §2.4"统一 traceId"要求成立。

### 2.8 【新发现】abort-debug 分类器在打包产物中完全失效

`packages/opencode/src/util/debug-abort.ts:58-68` 通过匹配 `/packages/opencode/`、`\\packages\\opencode\\`、`@opencode-ai` 等**源码路径**判断 `from_user_code`。线上帧是 `file:///C:/Users/.../app.asar/out/main/chunks/node-DtmrfOJO.js`，一律不匹配 → 8 条 abort 全部 `from_user_code=no`、`top_frames=[]`（L355/507/539/577/587/597/1206/1215）。

后果：每次 abort 都降级为 WARN + **完整调用栈**（85 行堆栈续行），3 次 `AbortSignal.timeout`（L577/587/597，堆栈 L604 `Timeout._onTimeout`）被当成 node-internal 噪音。候选来源：`plugin/model-headers.ts:218`（`AbortSignal.timeout(timeoutMs)`，该文件在 `767ff376c` 中被改动）。

原稿只在 §2.5-6 顺带提了"AbortController TimeoutError"，未发现这个全局 patch（`src/index.ts:3`、`src/node.ts:3`、`tui/worker.ts:3` 无条件 import，仅 `OPENCODE_ABORT_DEBUG=0` 可关）。

---

## 3. 根因假设排序

| 编号 | 假设 | 支持证据 | 反证 / 待验证 |
|---|---|---|---|
| **H1** | **本地进程或机器级停滞**（最强） | 44s 零日志；上游 01:53:35 已写响应头而本地 01:54:17 才收到；主链路与标题 fiber 同时停住；renderer SSE 首帧 5.6–13.1s、attempt 4 18s 零事件；6KB 文件读 182.8ms；46s 内 3 次实例初始化 | 需 event loop lag / CPU / 磁盘打点确认 |
| **H2** | 主链路与标题 fiber 争抢同一本地资源（连接池 / provider `InstanceState` / `ScopedCache` Deferred） | 主链路在标题响应到达后 2–3s 恢复；`getTitleModel` 触发 `applyRemoteCatalog` 会 `models.clear()` / `sdk.clear()`（`provider.ts:1969-1970`），与主链路 `getLanguage` 缓存共享可变状态 | 当前打点无法证明；`provider.ts` 无 Semaphore/Mutex |
| **H3** | 上游或中间代理缓冲 | 单 chunk 1265B 一次性到达；`server: nginx/1.21.5` | 无法解释本地主链路同时停住，至多是叠加因素 |

**H1 的诱因候选**（均已在日志中观测到）：3 次实例初始化 + 3 轮 plugin 加载；2 个 local MCP 的 npx 安装与 `core-online` 模块加载（14s）；skill 扫描 126 目录且含 `node_modules` / `dist` / `vendor`；40 条 provider ERROR；67 次 `/log`；renderer 逐事件 `POST /log` + Electron 主进程 electron-log `sync: true` 同步写盘（`desktop/src/main/logging.ts:13-16` 未关闭 `sync`）。

---

## 4. 实施阶段（修订）

### P0-1 补齐 Prompt 主链路打点，消除 47 秒盲区（第一优先）

在 `prompt.ts` 为以下每一处加 `start / complete / error`（带 `sessionID` + 统一 `traceId`）：

- `getModel`（2069）、`agents.get`（2181）、`insertReminders`（2191）、`sessions.updateMessage`（2208）、`processor.create`（2209）、`summary.summarize` fork（2217）
- `prepareRequest` 内部：`plugin.trigger`（917）、`config.get`（918）、`MemoryStore.system`（923-938）、`sys.skills` / `sys.environment` / `instruction.system` / `toModelMessagesEffect`（939-944，逐个计时）、`MemoryDebug.dumpInject`（973）
- `handle.process`（2280）到 `llm.stream` 首 Token、首个 assistant 内容事件

**验收**：一次发送动作的相邻两条阶段日志间隔不得超过 2s；任一阶段超过 1s 必须能在日志中直接定位到函数名。

### P0-2 进程健康度与事件循环监控

- 服务端（sidecar / node-http-server）记录 event loop lag（`monitorEventLoopDelay` 或等价实现）、CPU、RSS、活跃 fiber 数、句柄数，采样间隔 ≤ 1s，异常阈值告警。
- 记录所有同步/大文件 I/O 耗时：`config` 读文件、`skill` 扫描、`Glob.scan`、SQLite 迁移。
- Renderer 记录主线程 long task（`PerformanceObserver` longtask）与帧间隔。
- Electron 主进程记录同步写盘耗时。

**验收**：本次 44 秒窗口能被 event loop lag 或 long task 曲线解释或排除；能给出"进程停滞 vs 上游慢"的判定结论。

### P0-3 标题生成时序与生命周期（不是"解阻塞"）

1. 把 fork 时点移到正式 Agent 请求已发出之后（当前 fork 早于 `getModel`）。
2. 加超时（建议 10s）与 `title_model` 缺失时的低优先级回退策略；**不得同步等待主模型**。
3. 按 `sessionId` 去重。
4. 写回前复检标题仍为默认值且未被用户修改（`prompt.ts:356-361`）。
5. 会话取消 / 删除 / 切换时中断标题 fiber（当前是 layer scope 的 daemon fiber，不受会话约束）。
6. 标题失败 / 超时 / 取消只影响标题。
7. 标题更新不得改变会话排序（当前 `setTitle` 只 patch `title` 列，已满足，需回归）。
8. 复核 `getTitleModel` 触发的 `applyRemoteCatalog`（`provider.ts:1969-1970` 清空 `models` / `sdk`）与主链路 `getLanguage` 缓存的竞态。

**验收**：Mock 标题模型延迟 45s，正式 Agent 请求发出时刻相对基线增量 ≤ 200ms，主链路首个 assistant 事件相对基线增量 ≤ 500ms；标题后台完成后正确更新；失败 / 超时 / 取消不影响正式对话；快速连发、重复请求、会话删除无重复标题任务与状态污染。

### P0-4 SSE 生命周期、重连风暴与指标可信化

1. 统一为单一重连循环：有上限的指数退避 + 抖动 + 最大重试（当前外层 250ms 固定 + SDK 内层无限重试）。
2. `stop()` 必须 await `run` 结束，保证同一逻辑订阅只有一个有效连接。
3. 服务端补发 SSE `id:`，客户端启用 Last-Event-ID 与断线补偿（当前服务端 `id: undefined`，客户端是死代码）。
4. 心跳只保活，不得触发全量刷新；确认 10s heartbeat 与 15s 看门狗的配合。
5. 重连不得触发全量 bootstrap：为 `server.connected` 补增量补偿，替代 `bootstrap.ts:283-389` 的 13 请求 + 每会话 force 重拉；`bootstrap.ts:289-290` 的 per-directory `sdk.config.get()` 绕过 react-query，必须纳入去重。
6. **指标可信化**：SSE 打点必须带客户端单调时钟、上报时刻、上报延迟（`reportedAt - occurredAt`），并能与服务端 `global event connected/disconnected` 对齐；`firstFrameMs` / `lifetimeMs` 必须注明测量基准。

**验收**：单个逻辑订阅始终一个连接；断网恢复自动重连且无无限快速重连；断线期间重要事件可恢复不重复；重连后请求数不高于必要业务请求数；首帧 / 断开原因 / 重连次数 / 上报延迟可直接定位。

### P0-5 日志系统治理

已核实的缺陷（`packages/core/src/util/log.ts`）：

- WriteStream 无 `drain` / 背压处理、无队列上限、无 rotation、无 `.on("error")`；`write()` 返回的 Promise 从不 await（138/143/148/153）→ 潜在 unhandledRejection。
- logger Map 永不淘汰，且 `/log` 路由用**客户端传入的 `service` 字符串**创建 logger → 内存无界。
- 启动即 `fs.truncate`（`log.ts:70`）；清理仅按文件个数保留 10 个（`log.ts:19,82-96`），`dev.log` 永不清理。
- `perf-log.ts:40-62` 每条事件一次 `POST /log`，12 处调用点，含 SSE flush 循环内。
- `desktop/src/main/logging.ts:13-16` 只改 `maxSize`，**未把 electron-log 的 `sync` 设为 false** → 主进程每条 renderer console 一次 `fs.writeFileSync` + `statSync`（`windows.ts:263-268`）。
- `desktop/src/main/logging.ts:22-31` 的 `tail()` 同步整读 + split（当前无调用方，属死代码，需删除或改造）。
- `bus/index.ts:98` 每条 bus 事件一条 INFO `publishing`。
- 路由三件套每请求固定 8 条 INFO（`workspace-routing.ts:63-76,159-182`；`instance-context.ts:18-27,33-45`；`instance-store.ts:105-133`）。
- 40 条 `Provider does not exist in model list` ERROR、38 条 `tool.registry` INFO、4 条 MCP `-32601` ERROR、17 条重复 skill WARN。

任务：

1. `debug-abort.ts`：默认关闭；修复 `classifyStack` 使其能识别 asar 产物路径；无论如何不得写完整调用栈（改为 top N 帧 + 采样）。
2. 高频正常路径日志降级到 DEBUG 或采样；同一请求阶段日志聚合为一条摘要，异常与慢请求保留完整阶段。
3. 写入异步、有界、正确处理背压；队列有上限，满时优先丢弃低优先级重复日志并计数，**不得阻塞业务主链路**。
4. 性能日志批量上报或本地聚合，禁止逐条 HTTP。
5. 文件滚动 + 总空间硬上限（建议单文件 20MB、保留 5 个，可配置但必须有硬上限）。
6. 日志读取只读尾部所需字节，禁止同步整读后 `split`。
7. 日志写入 / 清理 / 归档不得运行在 UI 主线程或 Prompt 关键路径。
8. 日志系统异常不得导致业务请求失败。
9. 保留 ERROR / WARN 与关键性能摘要。

**验收**：高频压力下队列长度有硬上限；背压不阻塞消息处理；单文件与总目录占用有上限；尾部读取耗时与文件大小解耦；`/log` 请求数相对基线下降 ≥ 80%；`Provider does not exist` / MCP `-32601` / 重复 skill 告警各自合并为一条汇总。

### P0-6 消除实例抖动

1. 为 instance `create / dispose / invalidate` 增加打点（含触发来源）。
2. 定位 `D:\agent1215` 在 46 秒内被创建 2 次的触发方（客户端重连 bootstrap、`global.disposed`、`markInstanceForDisposal`、`/skill/refresh` 未带 directory 等）。
3. 保证同一 workspace 连续操作期间实例不重建；全局资源（plugin、LSP、format、file.watcher、memory.worker、schedule.worker）不重复初始化。
4. `/skill/refresh` 必须携带 `directory`（当前 `search=` 为空，回落 home 实例），并合并同一时间窗口内的重复请求。

**验收**：连续创建 / 切换 20 个会话期间，实例创建次数 = 1；plugin / worker 初始化次数 = 1；`/skill/refresh` 无重复且带正确 directory。

### P0-7 Child Session 加载状态竞态

已核实（`packages/app/octoapp/pages/make/index.tsx`、`utils/child-session-restore.ts`）：

- `loadedChildSessions` 是组件级裸 `Set`，三个入口**全部先 `add` 后 `await`**：`index.tsx:1441`、`index.tsx:1462`、`child-session-restore.ts:138`。
- `syncChildSessionOnce` 对 in-flight 的 id 直接返回 `Promise.resolve(true)`（`index.tsx:1461`）——**伪成功**，被 `await` 于 `index.tsx:4849` / `4880` 直接放行 Plan / Pattern 创建流程。
- 并发加载不共享 Promise（仅 restorer 层按 `directory\nsid` 共享，`child-session-restore.ts:151-159`）。
- 失败清理已满足（`index.tsx:1454`、`1466`、`child-session-restore.ts:100`、`156`）。
- 附加风险：restorer 因会话切换删除标记时（`child-session-restore.ts:95/108`），可能删掉另一入口认为"自己持有"的标记。

任务：加载成功后再标记；同一子会话并发加载复用同一 Promise；失败清理 in-flight 允许重试；三个入口统一为单一 in-flight Map；补 `syncChildSessionOnce` / `ensureChildSession` 的 in-flight 行为测试（当前无覆盖）。

**验收**：子会话首次加载、并发加载、失败后重试均通过；Plan / Pattern 消息恢复正确；连续创建 / 切换 20 个会话无空白、错乱、串会话。

### P1-1 全链路 traceId 与 HTTP 入口分段

- HTTP 最外层记录 `request.received`；分段记录 workspace 路由、Instance 获取 / 初始化、认证 / 中间件、Handler、DB、映射 / Hydrate、响应写出、客户端接收。
- 同一请求贯穿同一个 `requestId / traceId`；消除服务端 `traceId=-` 的打点（`session.ts` message 打点等）。
- 客户端 fetch 总耗时与服务端 Handler 总耗时同时记录。
- 已知方向：Session List 的 1.285s 差值应落在进入 Handler 之前的实例冷启动，需用分段计时证实。
- Handler 已很快时（Session 3.5ms / Message 0.9–2.7ms），**不得在缺乏证据时修改 SQL 或减少查询字段**。

### P1-2 客户端请求去重

- `bootstrap.ts:289-290` per-directory `sdk.config.get()` 绕过 react-query，纳入去重。
- `global-sync.tsx:484-497` `refreshCommands` 对所有 directory 并发 `command.list()`，纳入去重。
- 多个会话并发创建时合并 / 缓存 / 去抖。
- 确认 `health` 请求取消是正常轮询替换还是反复创建；保证取消旧请求不取消新请求或共享初始化任务。

### P2 MCP / Skill / Config

**MCP**：
- 连接过程拆分打点：进程启动、模块加载、握手、工具发现、工具装配。
- **local 类型 MCP 纳入健康检查与重连**（当前 `waitForAgentMcpReady` 只覆盖 remote）；`tools()` 5s 窗口超时后 connecting 的 server 被静默丢弃（`mcp/index.ts:871-873`），必须改为明确告知 Agent 可用工具集合。
- 非当前 Agent 必需的 MCP 不阻塞首屏与普通消息；必需 MCP 提供明确初始化状态、超时与可恢复策略。
- 保持 `octo-d2c` 功能，**不得通过禁用 MCP 规避问题**。
- `pixso` `toolCount=0` 但 `status=connected`，需确认对 `octo_design` 的影响。
- `core-online` 属 octo-d2c 子进程内部模块，不在本仓库，改为向 MCP 侧跟进。
- 4 条 `MCP error -32601 failed to get prompts` 降级为 DEBUG（3 条在发消息关键路径）。

**Skill / Command**：
- 三处无界 `**/SKILL.md`（`skill/index.ts:199-228`）会扫进 `dist` / `vendor` / `node_modules`；优化扫描范围但**不得破坏优先级规则**。
- 重复名保留现有优先级，输出一次汇总告警。
- 统计扫描目录数、候选数、有效数、重复数、过滤数、加载耗时。
- **不得全局过滤 `dist` / `build`**：`@` 文件引用依赖 `artifact-shared.ts:89-108` 的既有刻意设计（默认只排除依赖 / 缓存目录），显式路径与工具检索行为必须回归。
- 增加文件监听（当前无），只在文件实际变化时重新发现。

**Config**：
- 保留缺失配置文件的兼容行为，不为消除日志强制创建空文件。
- 服务端去重已实现（`config.ts:562-574` `cachedInvalidateWithTTL` + per-instance `ScopedCache`），**不要重复做**。
- `Config.invalidate()` 只清全局缓存，per-instance 需 dispose 才清（`config.ts:917-919`）——需评估是否导致配置热更新不生效。
- 不得改变配置优先级、覆盖规则与热更新语义。

---

## 5. 自动化测试与验收标准

### 5.1 核心场景

| 编号 | 场景 | 验收标准 |
|---|---|---|
| T01 | 新建空会话后发送第一条消息 | 正式 Agent 请求发出时刻不受标题影响 |
| T02 | 标题模型延迟 45s | 正式 Agent 请求发出增量 ≤ 200ms，首个 assistant 事件增量 ≤ 500ms，标题后台完成 |
| T03 | 标题模型超时 / 失败 | 主对话不失败、不挂起 |
| T04 | 连续新建 20 个会话 | 实例创建 1 次、plugin / worker 初始化 1 次、无请求风暴 |
| T05 | 连续切换 20 个会话 | 消息、状态、事件不串会话 |
| T06 | 断网后恢复 SSE | 自动恢复，无无限重连，无事件丢失 / 重复 |
| T07 | 4 个 MCP 冷启动 | 阶段数据可见；非必要 MCP 不阻塞普通消息 |
| T08 | octo-d2c 延迟启动 | Agent 不发生无提示的长时间等待；工具集合明确 |
| T09 | 98 个 Skill 加载 | 不重复扫描，不破坏优先级 |
| T10 | 大日志压力测试 | 写入队列有界，消息链路不受明显影响 |
| T11 | 清空日志 + 重启 / 仅重启 | 分别验证文件体积 / 读取 / 重启状态重置的影响 |
| T12 | 长时间运行并持续产生日志 | 滚动、清理正常，磁盘占用有上限 |
| T13 | 缺少 `config.json` | 正常启动、创建会话、发送消息 |
| T14 | 子会话恢复 | 并发、失败重试、历史恢复均正确 |
| T15 | `@` 引用文件 | 普通目录及 `dist` / `build` 显式文件引用不回归 |
| T16 | Prompt 全链路打点 | 任一相邻阶段日志间隔 ≤ 2s；无打点缺失 |

### 5.2 性能门槛（修订）

| 指标 | 建议目标 | 说明 |
|---|---|---|
| Prompt 相邻阶段日志间隔 | ≤ 2s | **新增**，用于保证不再出现 47s 盲区 |
| 事件循环 lag（发消息期间） | P99 ≤ 100ms | **新增** |
| Renderer long task | P99 ≤ 200ms | **新增** |
| 本地 Session / Message Handler | P95 < 50ms | 不含上游模型 |
| Session List 端到端 | 热缓存 P95 < 500ms | 冷启动需单独标注 |
| Prompt 本地准备到正式模型请求发出 | P95 < 500ms | 不含必要外部依赖 |
| 标题生成对正式 Agent 的额外延迟 | 请求发出增量 ≤ 200ms | **改写**：原稿"阻塞 0ms"已满足，无诊断价值 |
| 本地 SSE 首帧 | P95 < 1s | 需同时记录上报延迟 |
| SSE 重连恢复 | 网络恢复后 < 3s | 受网络环境影响需单独标注 |
| 实例创建次数（20 会话连续操作） | 1 | **新增** |
| Skill / Command 初始化 | 不高于基线且无重复刷新 | |
| 日志队列 | 有界、不持续增长 | |
| 日志文件 | 单文件与总目录均有硬上限 | |
| `POST /log` 请求数 | 相对基线下降 ≥ 80% | **新增** |

外部模型 API 的 TTFB 单独统计，不计入本地 Handler 指标；但必须保证标题请求的上游延迟不传导到正式 Agent，且必须记录上游响应 `date` 头与本地接收时刻的差值。

### 5.3 对照实验（修订）

原稿的 C 组"清空文件但不重启"与用户现象不符：`log.ts:70` 在 `init` 时即 `fs.truncate`，用户"清空日志后不卡"极可能包含**重启**。原稿自己也提到"清空后重启 / 状态重置"的可能，却把 C 组限定为不重启。

| 实验 | 设置 | 目的 |
|---|---|---|
| A | 当前日志配置 | 基线 |
| B | 关闭新增高频性能日志（需先加开关） | 判断新增日志格式化 / 上报开销 |
| C | 清空日志文件 + 重启 | 复现用户真实场景 |
| D | 仅重启，不清空 | 分离"重启状态重置"与"文件体积" |
| E | 保持日志开启，限制文件大小 | 判断滚动是否有效 |
| F | INFO 降级到 WARN，保留错误日志 | 判断普通日志频率影响 |
| G | `OPENCODE_ABORT_DEBUG=0` | **新增**：量化 debug-abort 全局 patch 开销 |
| H | 关闭 renderer perf-log 上报 | **新增**：量化逐事件 `POST /log` 开销 |

每组至少重复 5 次，记录冷启动、热启动、首次消息、后续消息、切换会话的 P50 / P90 / P95，并**同时记录 event loop lag、CPU、内存、磁盘写入**。实验时不得同时改变模型、MCP、网络等其他变量。

### 5.4 性能对比报告

每次验收必须记录：测试机器 / OS / 客户端版本 / Commit、工作目录 / 会话数 / Skill 数 / MCP 配置、Provider / Model、冷热启动、每组 ≥5 次、P50 / P90 / P95、日志开关对照、SSE 连接与重连次数、Prompt 到正式 Agent 启动与首 Token 的耗时、CPU / 内存 / 磁盘写入 / 日志文件大小与增长量、**event loop lag 曲线**。

禁止只提交"感觉变快了"或单次测试截图。

---

## 6. 代码实施约束

1. 先从当前分支 `fix/octoagent-duplicate-requests`（领先 `origin/dev` 11 个提交，`767ff376c` 提及 PR1261）确认实际实现，**不允许根据日志猜测文件位置后直接大面积重构**。
2. 修改前梳理 Prompt、标题生成、Session、SSE、Logger、Instance、MCP、Skill 的调用链。
3. 每个 P0 先构造可复现测试，再修复。
4. 不得通过禁用 MCP、关闭 Event、关闭日志、跳过历史消息加载等方式规避问题。
5. 日志降噪不能丢失关键异常与性能诊断信息。
6. 异步后台任务必须具备去重、失败清理、超时、取消与状态一致性保护。
7. 不得引入新的全局锁或串行队列，使不同会话互相阻塞。
8. 不得破坏配置优先级、Skill 优先级、文件 `@` 引用、会话历史、Plan / Pattern 子会话。
9. 每个阶段完成后执行对应测试；发现回归立即修复。
10. 性能监控必须低开销、可采样、可关闭，且不能影响业务主链路；**不要只增加更多日志来证明性能问题**。
11. **不得重复实现已具备的能力**：MCP 跨会话复用、Skill 按 directory 分片、Config 服务端并发去重、标题 fork 不阻塞、`dumpTurn` 已禁用。

---

## 7. 最终交付物

1. 完整代码修改及清晰的 Commit。
2. Prompt 全链路打点（含 `prepareRequest` 内部各调用）与 event loop / long task 监控。
3. 标题生成时序与生命周期修复及自动化测试。
4. SSE 生命周期、重连、Last-Event-ID 与指标可信化修复及测试。
5. 日志系统治理（含 `debug-abort`、bus、provider ERROR、tool.registry）及 A–H 实验结果。
6. 实例抖动定位与修复，含 dispose 打点。
7. HTTP / Prompt / Provider 全链路 Trace。
8. MCP / Skill / Config 优化及回归结果。
9. Child Session 与多会话恢复回归测试。
10. Windows 实际运行测试报告；关键路径在 macOS 做基本兼容验证。
11. 修改文件清单、核心设计说明、已知限制和剩余风险。
12. 最终性能对比报告，明确哪些问题已解决、哪些仍受外部服务影响。

## 8. 完成定义（DoD）

- [ ] Prompt 主链路每一阶段都有 start / complete，相邻阶段日志间隔 ≤ 2s。
- [ ] 44 秒窗口已归因到具体阶段或明确排除本地原因（附 event loop lag 数据）。
- [ ] 上游响应 `date` 头与本地接收时刻的差值已纳入常规打点。
- [ ] 标题生成 fork 时点晚于正式 Agent 请求发出；标题慢 / 超时 / 失败不影响正式 Agent。
- [ ] 标题按 sessionId 去重，写回前复检默认值，会话取消可中断。
- [ ] SSE 无重复连接、无无限重连、断线事件可恢复；服务端已发 `id:`。
- [ ] SSE 客户端指标含上报延迟，可与服务端连接事件对齐。
- [ ] 重连不再触发全量 bootstrap。
- [ ] 日志写入 / 读取 / 上报有界且不阻塞业务；`/log` 请求数下降 ≥ 80%。
- [ ] `debug-abort` 默认关闭且分类器可识别 asar 产物路径。
- [ ] 已用 A–H 对照实验验证"清空日志后不卡"的现象。
- [ ] Session / Message 端到端耗时差异已定位（预期落在实例冷启动）。
- [ ] 同一 workspace 连续操作期间实例不重建，全局资源不重复初始化。
- [ ] `/skill/refresh` 带正确 directory 且无重复。
- [ ] local MCP 纳入健康检查与重连；工具不可用时明确告知 Agent。
- [ ] Skill / Command 不重复刷新，`@` 文件引用无回归。
- [ ] 缺少 `config.json` 不影响正常使用；配置优先级与热更新回归通过。
- [ ] Child Session 加载失败后可重试，Plan / Pattern 恢复正常。
- [ ] 连续新建 / 切换多个会话无明显卡顿、空白或串会话。
- [ ] Windows 自动化测试及真实客户端验收通过。
- [ ] 所有 P0 关闭，剩余问题有明确风险说明。

---

## 9. 执行顺序

1. 确认分支 `fix/octoagent-duplicate-requests` 的实际实现与工作区状态。
2. **先做 P0-1 + P0-2**：补齐 Prompt 主链路打点与 event loop / long task 监控，复现 44 秒窗口并归因。**在归因前不要动标题生成、SQL、Skill 等任何"优化"。**
3. 同步做 P0-5 的低风险部分：关闭 `debug-abort`、降级 40 条 provider ERROR 与 4 条 MCP `-32601`、合并 17 条重复 skill 告警。
4. P0-6 定位实例抖动；P0-4 修 SSE 重连与重连风暴。
5. P0-3 标题时序与生命周期；P0-7 子会话竞态。
6. P1 全链路 traceId、HTTP 入口分段、客户端请求去重。
7. P2 MCP / Skill / Config。
8. Windows 完整测试与真实客户端验收；失败则继续定位、修改、重测。
9. 提交代码、测试结果、性能对比报告与剩余风险。

**不要在阶段之间等待用户回复"继续"。不要把未验证的推断写成已解决。最终以自动化测试和用户侧实测通过作为交付标准。**

---

## 10. 日志定位索引（修订）

日志文件：`2026-12-15T015247.log`（**当前不在仓库内，需先入库或附件化，否则本索引不可复核**）。

| 行号 | 重点内容 |
|---|---|
| 1 | server backend = `effect-httpapi`（`reason=env`） |
| 5-82 | 全局 Config 加载 214ms；`opencode.json` 读 182.8ms |
| 14-15 / 47-48 | 两个实例首次创建 |
| 17-18 / 36-37 | `config.json` / `octo.json` 缺失检查 4.1ms / 2.6ms |
| 39 | 第 1 次 SSE 连接 |
| 106-122 / 332-370 / 830-846 | plugin 加载 3 轮（各 15 条） |
| 175-183 / 382-414 / 849-857 | lsp / format / file.watcher / memory.worker / schedule.worker 3 轮初始化 |
| 184-196 | 4 个 MCP server 开始连接 |
| 226-229 / 458 | Session List 服务端 3.5ms vs 客户端 1289.1ms |
| 230-231 / 624 / 628 / 759-760 / 878 / 1233-1239 | SSE 5 次连接生命周期 |
| 267-286 / 469-488 | 40 条 provider ERROR |
| 457 / 988-989 / 1104 | 4 条 MCP `-32601` ERROR |
| 536 / 560 | octo-d2c / octo-mcp 子进程 TLS 警告 |
| 574-575 | `core-online` 模块加载（octo-d2c 子进程 stderr） |
| 577 / 587 / 597 | 3 次 `AbortSignal.timeout`（堆栈 L598-606） |
| 607 / 623 / 735 / 758 / 1234-1238 | SSE 连接 / 断开 |
| 608-627 | octo-mcp / octo-d2c 连接完成（22s 冷启动） |
| 733 | +20699ms 静默窗口结束 |
| 744 | 会话创建 |
| 754-755 | `D:\agent1215` 实例**第二次**创建 |
| 879 / 889 | 2 次 `POST /skill/refresh`（**未带 directory**） |
| 1038 | `session.prompt step=0 loop` |
| 1043-1088 | `resolveTools`（62ms）、38 条 tool.registry、8 个 MCP 工具 |
| 1101-1103 / 1105 / 1124 / 1159-1161 / 1178 | Message 服务端 vs 客户端耗时 |
| 1109 | `title_model=[] reason=no_available_title_model` |
| 1113-1114 | 标题模型选择与 `agent=title small=true` |
| 1138-1150 | 标题请求发出；`options_timeout_signal_present=false`；bypass dispatcher |
| 1179-1199 | Skill discover 251.8ms / load 346.2ms / command 459.6ms；17 条重复告警 |
| 1200-1205 | **标题响应：上游 `date` 01:53:35 vs 本地 01:54:17** |
| 1206-1225 | abort-debug seq 7/8（完整堆栈） |
| 1226 | `session.updated`（标题写回） |
| 1240-1356 | 重连后的全量 bootstrap 风暴 |
| 1299-1300 | `session.processor process` + `agent=octo_make` |

> 注意：日志只能证明事件的时间顺序与耗时。除本节已明确推翻的两条外，其余推断仍需结合代码调用链与延迟注入测试确认。特别是 44 秒窗口，在 P0-1 / P0-2 完成前**不得**写成"上游慢"或"标题阻塞"。
