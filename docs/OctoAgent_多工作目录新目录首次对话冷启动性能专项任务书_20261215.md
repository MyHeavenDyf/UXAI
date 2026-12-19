# OctoAgent 多工作目录场景新目录首次对话冷启动性能专项任务书

> 任务类型：P0 性能专项 / 长程开发任务  
> 创建日期：2026-12-15  
> 目标平台：Windows 优先，兼顾 macOS  
> 仓库：`https://github.com/MyHeavenDyf/UXAI`  
> 基线分支：`fix/octoagent-duplicate-requests`  
> 基线提交：`7961337d284e50378475b4d9624309dd329a82ef`  
> 关联 PR：[#1261](https://github.com/MyHeavenDyf/UXAI/pull/1261)  
> 建议专项分支：`perf/multi-directory-first-message-cold-start`

---

## 0. 最终目标

解决 OctoAgent 在**关联多个工作目录、部分目录积累数十个历史会话**后，新关联目录第一次创建对话并发送一条简单消息（例如 `hi`）仍然明显卡顿的问题。

用户实际场景：

1. 用户已经关联了很多工作目录。
2. 部分工作目录中已有数十个历史会话。
3. 用户再关联一个全新的工作目录。
4. 在新目录中创建第一个对话。
5. 只发送 `hi`，没有复杂 Prompt、附件或工具调用，但首次响应仍明显慢。

本专项不以“减少几个 HTTP 请求”作为最终目标，而以**新目录第一条消息尽快进入正式 Agent/模型请求链路**为最终目标。

核心要求：

- 新目录的首次对话不应等待与当前消息无关的历史目录初始化。
- 新目录首次消息的关键路径不能被非必要 Worker、MCP、LSP、历史会话恢复等后台任务阻塞。
- 已有目录的历史会话数量、已关联目录数量增长，不应显著放大新目录首条消息的额外耗时。
- 保留 Plugin、Skill、MCP、配置、权限、会话恢复等现有功能，不允许通过简单禁用功能掩盖性能问题。
- 必须通过可复现的多目录压力测试、端到端打点和用户侧回归验收。

## 1. 最新代码基线与 PR #1261 评审结论

### 1.1 基线确认

本任务基于 PR #1261 当前最新代码，而不是之前评审过的旧提交：

- PR：`fix(make): 统一子会话恢复并去重会话元数据请求`
- Head：`7961337d284e50378475b4d9624309dd329a82ef`
- PR 状态：Open
- 最新检查时包含 10 个 commits、63 个 changed files。
- PR 主要涉及会话恢复、请求去重、性能日志、SSE 事件回放、Provider 降级和 Session 索引等改动。

### 1.2 PR #1261 已有的有效改进

以下能力应保留，不要重复实现或无理由回退：

| 已有改动 | 当前价值 | 本专项要求 |
|---|---|---|
| `session.children` 单次查询统一子会话恢复 | 减少多处全量 `session.list` 重复请求 | 保留并回归验证 |
| Session 元数据唯一加载入口 | 页面 Resource 与 Sync 共用加载入口 | 保留 |
| `createInflightCache` | 合并相同 key 的在途请求 | 保留，确认目录与 Session ID 隔离正确 |
| Session List / Message / Provider 分层性能日志 | 能看到部分服务端耗时 | 扩展到新目录首次消息全链路 |
| `session_project_directory_updated_idx` | 降低同一 Project 下按目录查 Session 的扫描范围 | 保留，验证真实查询计划 |
| SSE EventReplay 与 `Last-Event-ID` | 可续传时减少重连后的全量 bootstrap | 保留，补充多目录重连压力测试 |
| Skill refresh 传递真实 directory | 避免无目录时回落到 sidecar cwd，意外初始化 Home 目录 | 保留 |
| Command refresh 同目录 in-flight 合并 | 避免同目录重复刷新 | 保留 |
| Provider/Models 请求超时与降级 | 降低部分 Provider API 异常对功能的影响 | 保留，确认降级不影响首条消息必要模型信息 |

### 1.3 最新代码仍未解决的关键问题

#### P0：后端 Instance 冷启动仍处于请求关键路径

当前代码路径：

```text
HTTP 请求
  │
  ▼
WorkspaceRoutingMiddleware
  │
  ▼
InstanceContextMiddleware
  │
  ▼
InstanceStore.provide()
  │
  ▼
InstanceStore.load()
  │
  ├─ cache hit：等待已有 Deferred
  │
  └─ cache miss：
       ├─ Project.fromDirectory()
       ├─ 创建 InstanceContext
       ├─ InstanceBootstrap.run()
       └─ 等待 bootstrap 完成
  │
  ▼
正式执行 API Handler
```

代码依据：

- `packages/opencode/src/server/routes/instance/httpapi/middleware/instance-context.ts`
- `packages/opencode/src/project/instance-store.ts`
- `packages/opencode/src/project/bootstrap.ts`

当前 `InstanceStore.load()` 在 cache miss 时启动 `completeLoad()`，并在 `Deferred.await(entry.deferred)` 等待实例完成加载。`boot()` 中会执行 `bootstrap.run`，所以首次请求会等待 Bootstrap 返回。

当前 `InstanceBootstrap.run` 包含：

1. `config.get()`
2. `plugin.init()`
3. 并发执行 `lsp.init()`、`shareNext.init()`、`format.init()`、`file.init()`、`fileWatcher.init()`、`vcs.init()`、`snapshot.init()`、`project.init()`
4. `Instance.restore()` 恢复 Studio 相关 Worker
5. 启动 Memory Worker
6. 启动 Schedule Worker

其中 `Effect.forEach(..., { concurrency: "unbounded" })` 虽然并发执行多个 `init()`，但仍然等待这些 Effect 完成后才继续；不能把“并发初始化”理解为“不阻塞首次请求”。

**当前代码并没有证明上述每项初始化都很慢，但已经确认它们处于 Instance 首次加载的等待链路中。必须逐项测量，再决定哪些应同步、延后或按需初始化。**

##### 补充核实：各 `init()` 的阻塞性并不一致（决定测量优先级）

同样调用 `init()`，实现分两类，直接影响"谁真的在阻塞首条消息"：

| 类型 | 服务 | 行为 |
|---|---|---|
| 自行后台化 | Vcs、File | `init()` 内 `Effect.forkIn(scope)`，调用方不等待 |
| 同步等待状态物化 | LSP、Snapshot、FileWatcher、Format、ShareNext、Project、Plugin | `init()` 内直接 `yield* InstanceState.get(state)`，即等待 `InstanceState.make` 闭包完成 |

因此"并发初始化"确实不等于"不阻塞"，但也**不能假设每个 `init()` 都慢**：真正被等待的是各服务 `InstanceState.make` 闭包里的实际工作，必须逐个测量。

其中 `plugin.init()` 串行排在所有 init 之前，其状态初始化包含 `config.get()`、内部插件加载、`config.waitForDependencies()` 与外部插件加载，是**最可能的单点同步重候选，应作为第一测量对象**。

##### 补充核实：服务端实例常驻无上限

`InstanceStore` 的 `cache` 只在 `reload` / `dispose` / `disposeAll` 时清理，没有 TTL 或数量上限。已关联 N 个目录即最多常驻 N 个实例（含每目录 Memory / Schedule Worker）。这意味着：

- 「不活跃目录不主动初始化」对**服务端**不成立——已加载实例不会自动卸载；
- 目录数增长带来的资源压力（内存、event-loop、Worker 数）是**持续**的，而非只发生在首次 bootstrap，这会影响 H7 的解释。

##### 文档冲突（必须同步修正）

`packages/opencode/AGENTS.md` 现存描述为「`src/project/bootstrap.ts` already wraps every service `init()` in `Effect.forkDetach`, so `init()` is fire-and-forget in production」。**该描述与当前代码不符**（现码为 `Effect.forEach` 等待全部 init）。以现码为准，并要求在本专项内同步修正该说明，否则后续开发者会误判 bootstrap 不阻塞。

#### P0：前端每目录 bootstrap 仍包含较多任务，且多目录可并发放大

代码依据：

- `packages/app/octoapp/context/global-sync/child-store.ts`
- `packages/app/octoapp/context/global-sync/bootstrap.ts`
- `packages/app/octoapp/context/global-sync.tsx`

当前创建目录 Child Store 时会启动 Path、MCP、LSP、Provider 等查询；`bootstrapDirectory()` 还会执行：

- Session List
- Agent List
- Instance Config
- Session Status
- Project Current（必要时）
- Path
- VCS
- Command
- Permission List
- Question List
- Permission / Question 对应 Session warm-up
- MCP
- Provider

`bootstrapDirectory()` 使用 `runAll()` 对任务执行 `Promise.allSettled`，即同一目录的多个任务会同时发起。多个目录同时 bootstrap 时，整体并发量可能随目录数增长。

此外，SSE 在 `server.connected` 且 `resumed=false` 时，会对当前 Child Store 中的目录逐个 `queue.push()`，触发全量补拉。EventReplay 能减少可续传场景的重复 bootstrap，但首次连接、服务端重启、游标失效或缓冲淘汰时仍可能走全量恢复。

**需要确认：新目录首次消息慢，是否与其他目录 bootstrap、SSE 重连补拉同时发生。不能仅凭代码推断一定发生，必须通过 trace、队列和并发日志验证。**

##### 补充核实：SSE 补拉路径已有并发上限，真正的无上限入口在队列之外

现状与原判断不同，需按此调整改造重点：

| 入口 | 现状 | 是否受队列约束 |
|---|---|---|
| SSE `server.connected` / `global.disposed` 触发的全量补拉 | 队列 `take(2)` + `running` 互斥 = 最多 2 个目录并发、串行批次 | 是 |
| `child()` / `peek()` 默认 `bootstrap: true` | 命中 `status === "loading"` 即调用 `onBootstrap` → 直接执行 `bootstrapInstance()`，**不经过队列** | 否 |
| `ensureChild()` 中的 `useQueries` | 创建 Child Store 时立即发起 path / mcp / lsp / provider 四个请求，**即使调用方传 `{ bootstrap: false }` 也照发** | 否 |

结论：

1. 「多目录 bootstrap 并发量随目录数增长」在 SSE 补拉路径上**不成立**（已限制为 2）。
2. 真正的无上限放大来自**队列外入口**：任何组件（权限、通知、会话元数据写回、目录列表等）调用 `child()` 且未显式关闭 bootstrap，都会为该目录触发一次不受调度的完整 bootstrap；`ensureChild` 的四个请求还会为每个新建目录 Store 各发一轮。
3. 因此本专项的调度改造重点是**收敛队列外入口 + 补优先级与取消**，而不是重新实现一个并发上限。

#### P0：最新新增 Session 组合索引是有效改进，但测试覆盖不足

最新 PR 已新增：

```sql
CREATE INDEX `session_project_directory_updated_idx`
ON `session` (`project_id`, `directory`, `time_updated`);
```

并在 `packages/opencode/src/session/session.sql.ts` 中声明。

该索引针对同一 Project 下按 `(project_id, directory)` 查询并按 `time_updated` 排序的场景，能够缓解旧索引仅按 `project_id` 扫描、跨目录记录增长带来的问题。

因此，**本专项不应再把“缺少 project_id + directory 组合索引”列为未修复问题**。

但当前 `packages/opencode/test/session/session-list-perf.test.ts` 主要在单个 directory 下测试 100 / 300 / 500 条根会话，并包含子会话和分类过滤。它没有充分覆盖：

- 一个 Project 下存在 10 / 20 / 30 个不同目录；
- 每个目录分别有数十至数百条会话；
- 查询其中一个刚关联的新目录；
- 多目录并发执行 Session List；
- Git Worktree 共享 Project ID 的场景；
- `path`、`roots`、`archived`、`category`、`workspaceID` 等过滤组合；
- SQLite 是否真正选择了新组合索引。

必须通过 `EXPLAIN QUERY PLAN` 和真实数据规模验证索引效果，不能只凭索引定义认定性能问题已经解决。

#### P1：Session 元数据去重不等于目录级初始化去重

`session-meta.ts` 和 `inflight-cache.ts` 解决的是相同 key 的 Session 元数据请求合并。它不能自动合并或消除：

- 不同目录的 Instance Bootstrap；
- 每目录 MCP / LSP / Provider / Path 查询；
- 多目录 Session List；
- 全局 SSE 重连触发的目录级 bootstrap；
- Project.fromDirectory 的 Git / 文件系统探测；
- 每目录 Worker 的启动。

因此本专项应在现有 Session 元数据去重基础上，继续处理目录初始化调度和服务生命周期。

---

## 2. 根因假设与验证原则

当前需要验证的不是单一根因，而是以下几类可能性。每项必须有耗时证据后才能确定为根因。

| 编号 | 假设 | 可能表现 | 验证方式 |
|---|---|---|---|
| H0 | 关联新目录的动作不会预热 Instance，冷启动成本全部落在首条消息 | 关联目录时无感，首条 `hi` 明显慢；`instance:create` 出现在首条消息请求期间而非关联期间 | 检查目录关联路由是否调用 `InstanceStore.load`（当前 `project` 关联路由无 prewarm）；记录 `instance:create` 与首条消息请求的先后 |
| H1 | 新目录 Instance 冷启动等待完整 Bootstrap | 第一次 API 请求显著慢，第二次请求明显变快 | 对比 cache miss/hit，拆分 Bootstrap 各阶段 |
| H2 | Project.fromDirectory 探测耗时 | 新目录首次请求慢，Git 仓库/Worktree 场景差异明显 | 分别记录 fs.up、git 命令、Project DB upsert 耗时 |
| H3 | 多目录 Bootstrap 并发竞争资源 | 目录越多，新目录首条消息越慢 | 固定新目录，改变历史目录数量并记录并发任务 |
| H4 | SSE 重连导致全目录补拉 | 重连后请求量突然增多，首条消息与补拉重叠 | 记录 resumed、队列长度、每目录 bootstrap 数量 |
| H5 | Session List 查询仍有慢路径 | 服务端 Session 查询耗时随总数据量增长 | SQL query plan、queryMs、mappingMs、目录分布压测 |
| H6 | Skill / Plugin / MCP 初始化或工具解析耗时 | Prompt 到模型请求之间出现长等待 | 分别记录发现、解析、连接、工具列表、resolveTools |
| H7 | Node 事件循环、磁盘 I/O 或进程资源竞争 | 日志出现静默窗口，多个模块同时无输出 | event-loop lag、CPU、内存、GC、磁盘 I/O、子进程状态 |
| H8 | 前端主线程或状态更新开销 | 服务端耗时正常，但用户界面仍卡 | Renderer Long Task、页面渲染、Store 更新耗时 |
| H9 | 服务端实例与前端目录 Store 常驻，资源随目录数持续累积 | 目录数增加后 event-loop lag / 内存 / Worker 数上升，即使没有新 bootstrap | 记录 `cache.size`、每目录 Worker 数、进程内存；统计前端目录 Store 淘汰后重建次数 |

禁止在未采集证据前，直接将问题归因于模型接口、SSE、Session SQL、MCP 或某一个 Worker。

**H0 的特殊性**：若确认关联动作不预热实例，则"把冷启动成本前移到关联目录这一用户可接受等待的动作"是比"在首条消息上压缩初始化"更彻底的方案。该决策必须在阶段一结束前明确，并写入阶段二方案。

---

## 3. 专项改造要求

### 3.1 P0：建立新目录首次消息端到端 Trace

以用户点击新建对话并发送 `hi` 为一次完整操作，生成一个 `traceId`。尽可能贯穿 Renderer、HTTP、Instance、Bootstrap、Prompt、Provider 请求。

当前服务端已有：

- Trace Header：`x-octo-trace-id`
- `PerfTrace`
- `[OCTO-PERF]` 日志前缀
- Session / Message / SSE / Config / Skill / Command / MCP / Workspace / Prompt / Health 等性能分类

本专项优先复用现有规范，不要另起一套无法关联的日志系统。

每个阶段至少输出：

```text
[OCTO-PERF][COLD-START]
traceId=<trace-id>
pid=<process-id>
directory=<normalized-directory>
instanceId=<instance-id>
phase=<phase-name>
event=start|complete|error|cache_hit|cache_miss|wait
durationMs=<duration>
parentPhase=<parent-phase>
trigger=<user-action|bootstrap|sse-reconnect|refresh>
```

必须记录以下阶段：

| 阶段 | 必须记录的内容 |
|---|---|
| UI 操作 | 点击新建对话、发送首条消息的时间 |
| HTTP | session.create、prompt、event、session.list 的请求开始/结束 |
| Workspace Routing | directory 来源、规范化目录、workspace 解析耗时 |
| InstanceStore | cache hit/miss、等待 Deferred 耗时、instanceId |
| Project Discovery | fs.up、Git 命令、项目 ID 读取/生成、DB 查询/upsert |
| Bootstrap | 总耗时和每个子服务 init 耗时 |
| Plugin | 配置加载、插件发现、插件加载、config hook |
| Skill | 扫描、文件读取、Markdown 解析、去重、可用 Skill 构建 |
| MCP | 进程启动、initialize、tools/list、连接完成、工具获取等待 |
| LSP / FileWatcher / VCS / Snapshot | 各自初始化耗时及是否处于首条消息依赖链 |
| Worker | Studio / Memory / Schedule Worker 启动耗时及生命周期 |
| Prompt | Prompt Handler 进入、上下文构建、resolveTools、模型选择 |
| Provider | 请求开始、连接建立、响应头、首 Token、结束 |
| Runtime | event-loop lag、CPU、内存、GC、子进程数量 |

要求：

1. 每个 start 必须有 complete 或 error。
2. 用 `performance.now()` 等单调时钟计算 duration，禁止用相邻日志时间差推断耗时。
3. 日志包含 pid，避免混淆不同 sidecar 进程。
4. 对每个目录记录规范化路径，防止同一目录因大小写、分隔符或路径编码不同被识别为多个实例。
5. 区分服务端处理耗时、客户端等待耗时和模型网络耗时。
6. 对超过 500ms 的阶段输出慢调用日志；阈值可配置。
7. 不记录 API Key、Token、密码、完整敏感配置。
8. 对日志静默窗口增加进程健康度采样，避免出现“等待几十秒但没有任何阶段日志”的盲区。

### 3.2 P0：拆分 Instance Bootstrap 的关键路径

目标：**保留 Instance 初始化的功能正确性，但不让所有非必要服务都成为首条消息的同步前置条件。**

先建立初始化依赖清单：

| 服务 | 当前行为 | 需要验证的问题 | 期望处理方式 |
|---|---|---|---|
| Config | `config.get()` | 首条消息必须使用哪些配置？加载是否可缓存？ | 必要配置同步可用；重复读取去重 |
| Plugin | `plugin.init()` | config hook 是否会修改 Agent、Tool、Provider 配置？ | 保留必要的 Plugin 配置语义；区分必须完成的 hook 与可延迟工作 |
| Agent / Provider | 参与模型和 Agent 解析 | 首条消息是否必须等待完整列表？ | 仅等待实际选择模型所需数据 |
| MCP | 连接及工具列表 | 普通对话是否必须等待所有 MCP？ | 按需等待被选中/被调用的 MCP；不能丢失工具能力 |
| Skill | 发现、解析、可用性计算 | 普通首条消息是否需要全量扫描？ | 缓存与增量更新；按 Agent/任务需要加载内容 |
| LSP | 语言服务初始化 | 普通 `hi` 是否依赖 LSP？ | 非必要时后台初始化，代码任务按需等待 |
| File / FileWatcher | 文件服务与监听 | 哪些能力是首条消息硬依赖？ | 必要能力轻量初始化，其余延迟 |
| VCS | Git 状态 | 普通聊天是否需要完整 Git 状态？ | 延迟到需要仓库上下文的场景 |
| Snapshot | 文件快照 | 是否必须在首条消息前完成？ | 按实际工具依赖决定 |
| Format | 格式化服务 | 普通聊天是否依赖？ | 非必要时按需初始化 |
| ShareNext | 分享服务 | 是否属于首条消息硬依赖？ | 非必要时延迟 |
| Studio Worker | Studio 任务恢复 | 普通 Make 对话是否依赖？ | 只在 Studio 场景恢复或异步恢复 |
| Memory Worker | 记忆事件订阅/处理 | 是否必须每个目录独立启动？ | 评估进程级共享与目录级隔离；先明确数据边界再改 |
| Schedule Worker | 定时任务调度 | 是否必须每个目录启动一个 Worker？ | 评估安装级调度器与目录上下文；避免重复 Worker |

改造要求：

1. 将初始化拆为 `critical`、`background`、`on-demand` 三类。
2. `critical` 只包含保证首条 Agent 请求正确运行所必需的初始化。
3. `background` 在关键路径完成后启动，不能占用首条消息等待时间。
4. `on-demand` 在实际使用相关能力时初始化，并提供明确的 loading / failure 状态。
5. Plugin config hook、权限策略、Agent/Tool 注册等有语义依赖的初始化不能简单跳过；必须通过依赖图确定顺序。
6. 不允许仅将所有任务 `fork` 后忽略错误。必须有状态管理、失败重试、可观测日志和功能降级策略。
7. 同一目录并发请求只能创建一个 Instance Bootstrap；后续请求等待同一个初始化任务。
8. 对 `reload`、`dispose`、配置更新引发的重新初始化增加去重和原因日志，避免同一目录短时间重复创建实例。
9. 明确不同目录的实例隔离边界，以及哪些资源可以安全共享，不能为了性能错误地跨项目共享配置、权限或工具状态。
10. 评估服务端实例常驻无上限的影响：明确是否需要空闲回收策略、回收时正在进行的会话如何处理，以及回收与前端目录 Store 淘汰（`MAX_DIR_STORES` / `DIR_IDLE_TTL_MS`）如何协同，避免"淘汰 → 重建"抖动。
11. 测量优先级：`plugin.init()`（含 `config.waitForDependencies()` 与外部插件加载）→ `Project.init`（Git 探测）→ `Snapshot` / `FileWatcher` / `LSP` 的状态物化 → Memory / Schedule Worker 启动。按此顺序取证，避免平均用力。

验收重点：普通对话发送 `hi` 时，不应等待与普通对话无关的 LSP、VCS、Snapshot、Studio、Memory 或 Schedule 后台工作；但 Plugin/配置/工具等真实必要依赖必须保持正确。

### 3.3 P0：限制多目录初始化并发，避免资源争抢

对目录级初始化建立统一调度机制：

- 新建/当前活跃目录：最高优先级。
- 当前窗口正在使用的目录：高优先级。
- 最近访问目录：普通优先级。
- 后台历史目录补拉：低优先级。
- 不活跃目录：不主动初始化，等待用户访问。

要求：

1. 目录 bootstrap 不能无上限并发。
2. **现状澄清**：SSE 补拉队列已是「最多 2 个目录并发、串行批次」，本专项**不得重复实现该上限**。重点是：把队列外入口（`child()` / `peek()` 默认 bootstrap 触发的 `onBootstrap`、`ensureChild` 中 `useQueries` 发起的 path / mcp / lsp / provider 四个请求）纳入同一调度；并补齐优先级、取消与过期清理。上限数值是否调整由压测决定，不能把 2 或 3 当作最终结论。
3. 同一目录 bootstrap 必须 in-flight 去重。
4. 同一目录 Session List、Command、Provider、MCP、Config 等请求分别确认缓存和 in-flight 去重。
5. 当前活跃目录的首条消息优先，不应排在历史目录全量恢复任务之后。
6. SSE `resumed=false` 的全量恢复应进入低优先级队列，并支持暂停、合并、取消过期任务。
7. 不活跃目录只恢复必要状态；历史会话和消息详情按需加载。
8. 任务被取消或目录被移除时，必须清理 Promise、队列项、订阅和资源句柄，防止悬挂任务。
9. 明确 `child()` / `peek()` 的 bootstrap 默认值语义：要么改为显式 opt-in，要么保证其触发路径受调度与优先级约束；`{ bootstrap: false }` 不得仍然隐式发起目录级请求。
10. 目录 Store 的淘汰与重建必须可观测：记录淘汰原因、重建次数与重建触发的请求量，防止 30 个目录场景下的抖动。

建议在队列日志中记录：

```text
directory
priority
queueWaitMs
activeBootstrapCount
queuedBootstrapCount
trigger
cancelReason
```

### 3.4 P0：验证 Session 组合索引在多目录场景的实际效果

已存在索引：

```sql
(project_id, directory, time_updated)
```

本专项要验证，不要先盲目增加更多索引。

必须覆盖：

1. `project_id = global` 的非 Git 目录场景。
2. 同一个 Git Project 下多个 Worktree / Sandbox 目录。
3. `directory + roots` 查询。
4. `directory + category + roots` 查询。
5. `path` 查询与 `path IS NULL + directory` 回退分支。
6. archived 过滤。
7. workspace 过滤。
8. Session 数量持续增长时的分页查询。

每种查询执行：

```sql
EXPLAIN QUERY PLAN <实际生成的 SQL>;
```

记录：

- 是否使用 `session_project_directory_updated_idx`；
- 是否出现全表扫描；
- 是否出现临时 B-Tree 排序；
- 读取行数、返回行数；
- queryMs、mappingMs、totalMs；
- 索引写入/数据库体积开销。

只有在查询计划和数据证明现有索引仍不足时，才新增索引。新索引必须提供迁移、回滚策略和读写性能对比。

### 3.5 P1：历史会话与子会话按需恢复

在 PR #1261 已完成的 `session.children` 单次查询和 Session 元数据去重基础上继续优化：

- 新目录首屏只加载必要的根会话摘要。
- 不在首条消息关键路径中加载历史消息正文。
- 子会话恢复只对当前需要展示/恢复的父会话执行。
- Permission / Question 只 warm-up 实际存在待处理请求的 Session。
- 历史消息分页，不因一个目录有数十个历史会话就加载所有 Message / Part。
- 缓存清理不能误删 busy Session、正在生成的消息或必要的 optimistic 数据。
- 保留已有排序、分页、恢复、删除和事件一致性语义。

### 3.6 P1：SSE 重连恢复与全目录补拉优化

保留 EventReplay 的正确性设计：

- 事件产生路径记录事件，而不是仅在 SSE 发送路径记录。
- `server.heartbeat` 不写入回放缓冲，也不更新 `Last-Event-ID`。
- 缓冲淘汰或进程重启导致游标失效时，必须明确回退到全量 bootstrap。
- `resumed=true` 才允许跳过全量补拉。

新增要求：

1. 记录每次 SSE 连接的 `resumed`、`replayed`、连接 ID、目录数。
2. 记录一次全量 bootstrap 涉及多少目录、产生多少 HTTP 请求、持续多久。
3. 多目录恢复进入有界队列，不能一次性对所有目录无上限发请求。
4. 目录级状态恢复与历史 Session / Message 加载分离。
5. 当前活动目录的请求优先于后台恢复。
6. 验证 SSE 重连期间正在生成的 Session、Permission、Question、VCS、MCP 状态不丢失。

---

## 4. 性能测试矩阵

### 4.0 「冷启动」定义与测试前置（必须先固定）

以下三种"冷"耗时差异是数量级的，未定义前 P50 / P95 不可比：

| 类型 | 定义 | 触发方式 |
|---|---|---|
| C1 进程冷启动 | sidecar 进程全新启动后，对该目录的第一次请求 | 重启 sidecar 后发首条 `hi` |
| C2 目录冷启动 | 进程已运行、其它目录已加载，该目录第一次被请求 | 不重启进程，关联新目录后发首条 `hi` |
| C3 实例重建 | 该目录实例曾存在，因 `reload` / `dispose` / `disposeAll` 被销毁后再次请求 | 配置更新后立即发首条 `hi` |

- 用户描述的场景默认指 **C2**；C1 / C3 作为对照单独统计，**不得混算**。
- 每组测试必须记录 sidecar pid 与启动时间，并确认"冷"确实成立（存在早于首条消息的 `instance:create` 日志）。
- 基线必须脚本化：固定目录数、会话数、sidecar 启动方式与就绪判定条件，禁止纯手工计时。

### 4.1 多目录 / 多历史会话矩阵

测试数据必须包含“已有目录”和“新关联目录”。新目录不应预先拥有历史会话。

| 场景 | 已有关联目录数 | 每目录历史会话数 | 历史会话总数 | 新目录 |
|---|---:|---:|---:|---|
| A | 1 | 10 | 10 | 1 个空目录 |
| B | 5 | 30 | 150 | 1 个空目录 |
| C | 10 | 50 | 500 | 1 个空目录 |
| D | 20 | 50 | 1,000 | 1 个空目录 |
| E | 30 | 50 | 1,500 | 1 个空目录 |
| F | 20 | 100 | 2,000 | 1 个空目录 |
| G | 30 | 100 | 3,000 | 1 个空目录 |

每组至少执行 10 次，记录 P50 / P95 / 最大值。首次冷启动测试与同目录第二次发送测试分开统计。

### 4.2 Project / Directory 组合矩阵

必须分别覆盖：

| 类型 | 数据关系 | 目的 |
|---|---|---|
| 非 Git 目录 | 多目录可能共享 `project_id=global` | 验证新组合索引是否解决跨目录 Session 扫描 |
| 同一 Git 仓库多个 Worktree | 多个 directory 共享 Project ID | 验证 Worktree 查询与 Project.fromDirectory |
| 不同 Git 仓库 | 不同 Project ID | 验证目录隔离 |
| 嵌套子目录 | directory / path 存在层级关系 | 验证 path 查询与目录回退逻辑 |

### 4.3 首条消息场景

每组执行以下完整流程：

1. 启动客户端并等待基础 UI 可操作。
2. 关联指定数量的历史目录。
3. 确认历史 Session 数据达到测试规模。
4. 关联一个全新目录。
5. 在新目录创建第一个对话。
6. 发送 `hi`。
7. 等待正式模型请求发出。
8. 等待第一个 Token。
9. 等待回复完成。
10. 在同一个新目录再次发送 `hi`，用于对比冷启动与热启动。

分别记录：

- 新目录关联耗时；
- 第一次创建 Session 耗时；
- 第一次 Prompt 请求总耗时；
- InstanceStore 等待耗时；
- Bootstrap 总耗时及各阶段耗时；
- 正式模型请求发出时间；
- Provider 响应头时间；
- 首 Token 时间；
- 完成时间；
- 前端 Renderer 主线程阻塞时间；
- 同时运行的目录初始化任务数量。

### 4.4 并发与恢复场景

补充以下场景：

- 多个目录同时触发 bootstrap。
- 新目录首条消息与 SSE 重连同时发生。
- SSE `resumed=true`。
- SSE `resumed=false`。
- sidecar 重启后首次连接。
- 用户连续切换多个目录。
- 用户在初始化未完成时连续发送两条消息。
- 配置更新触发 `disposeAll` 后立即发送消息。
- Skill refresh / Command refresh 与首条消息同时发生。

### 4.5 Windows 特有场景

目标平台为 Windows 优先，以下必须单独覆盖（对应开发约束中的路径规范化要求）：

- 盘符大小写差异（`D:\Work` 与 `d:\work`）是否被识别为同一目录；
- 反斜杠 / 正斜杠 / 尾部斜杠 / URL 编码差异；
- 超长路径（> 260 字符）；
- 路径含中文、空格与特殊字符；
- UNC / 网络盘目录；
- Windows Defender 实时扫描开启与关闭的耗时差异（仅记录，不作为修复目标）。

---

## 5. 性能验收标准

以下为本专项建议验收目标，需在真实 Windows 客户端上验证。模型服务自身网络和推理时间单独统计，不得混入本地冷启动指标。

| 指标 | 口径（startPhase → endPhase） | 建议目标 |
|---|---|---:|
| 新目录首次 Prompt 的服务端前置耗时 | `http.request.start` → `prompt.handler.enter` | P95 ≤ 1,000ms |
| Handler 进入到正式模型请求发出（不含模型网络） | `prompt.handler.enter` → `provider.request.start` | P95 ≤ 1,000ms |
| 目录数 1 → 30 的额外耗时增量 | 上述同一指标在场景 A 与场景 E 的差值 | P95 增量 ≤ 300ms |
| 同目录并发 Instance load | `InstanceStore.load` 的 cache miss 计数 | 只允许 1 次实际 Bootstrap |
| 首条消息等待 `background` / `on-demand` 类服务 | 该分类服务 `event=wait` 的累计耗时 | 0ms（分类表随 PR 提交） |
| 用户操作触发的队列外目录 bootstrap | 首条消息期间 `trigger=user-action` 且 `directory ≠ 当前目录` 的 bootstrap 次数 | 0 次 |
| SSE 全量补拉 | `trigger=sse-reconnect` 的 bootstrap | 全部经低优先级队列，且不阻塞当前目录请求 |
| Session List 服务端查询 | `session.list` 服务端 queryMs + mappingMs | 1000～3000 条跨目录数据下 P95 ≤ 300ms |
| Session 元数据相同 key 并发请求 | 实际发出的 HTTP 请求数 | 只发出 1 个 |
| SSE 恢复 | `resumed` / `replayed` / 游标有效性 | 正确恢复事件且不因无效游标错误跳过全量补拉 |

说明：

- 所有指标必须标注 startPhase / endPhase，且使用 §3.1 定义的阶段事件名；未定义阶段名的指标不进入验收。
- 「等待非必要后台初始化」以 §3.2 产出的 critical / background / on-demand 分类表为准，避免指标与分类结果循环依赖。
- 「0 次全量 bootstrap」仅约束**用户操作触发的队列外 bootstrap**；SSE 首次连接必然 `resumed=false`，其补拉不计入该指标，但必须经低优先级队列且不阻塞当前目录请求。
- `P95 ≤ 1s` 是本地处理链路目标，不代表模型首 Token 必须在 1 秒内返回。
- **允许收缩范围**：若实测证明新目录首条消息耗时与已关联目录数、历史会话数无关（场景 A 与 E 的差值落在噪声范围内），必须把该结论连同证据写入报告，并据此把改造范围收缩到单目录冷启动；**不得为了满足"目录数增量"指标而做大范围调度改造**。
- 若硬件、磁盘或测试环境导致目标无法达到，必须提供阶段耗时证据、基线和优化后的差值，不得只报告"测试通过"。
- 目标值可以在取得真实基线后调整，但必须明确调整原因并经任务验收方确认。

---

## 6. 必须补充的自动化测试

### 6.1 Instance / Bootstrap

- 同一 directory 的并发 `InstanceStore.load()` 只创建一个 Instance。
- 同一 directory 的并发首次请求共享同一个初始化 Deferred。
- 不同 directory 可以独立初始化，但受并发调度约束。
- 非必要服务未完成时，普通首条消息可以进入 Prompt 主链路。
- Plugin config hook 在需要它的 Handler / Agent / Tool 之前完成。
- 后台初始化失败不会破坏普通对话，但必须有状态、日志和重试。
- `reload` / `dispose` 与正在执行的 load 并发时，不产生重复实例或资源泄漏。
- Memory / Schedule / Studio Worker 的实例范围和停止行为正确。

### 6.2 多目录 Session 查询

- 同一 Project 下创建多个 directory，每个目录插入不同数量 Session。
- 查询新目录只返回新目录的会话，不串目录。
- 根会话、子会话、分类、归档和分页结果正确。
- 对目标 SQL 验证组合索引使用情况。
- 多目录并发 Session List 不出现明显锁等待。
- 不同 Project、相同 Project、多 Worktree 场景均覆盖。

### 6.3 前端 Bootstrap / 请求去重

- 同目录 bootstrap 并发触发只执行一次（**现状已由 `booting` in-flight 去重满足，作为回归项保留**）。
- 不同目录 bootstrap 受并发上限控制（**SSE 补拉路径现状为 2 个目录并发；需覆盖队列外入口**）。
- 活跃目录任务优先于后台目录任务。
- SSE `resumed=false` 的全量恢复进入队列，不造成请求风暴。
- `resumed=true` 不触发不必要的全量 bootstrap。
- Session 元数据、Command、Provider、MCP、Config 的去重 key 正确包含必要的目录维度。
- 强制刷新不能被普通缓存命中吞掉。
- 目录移除或切换后，过期异步结果不能覆盖新状态。
- `child()` / `peek()` 在默认与显式 `bootstrap: false` 两种调用下的实际请求量符合预期（后者不得隐式发起目录级请求）。
- 目录 Store 淘汰后重建不产生重复订阅、悬挂 Promise 或请求风暴。

### 6.4 功能回归

必须覆盖：

- 普通 Make 对话。
- UI/UX Design 对话。
- Studio / Board。
- MCP 工具调用。
- Skill 加载和 Skill refresh。
- Plugin 配置钩子。
- LSP / 代码任务。
- Permission / Question。
- Memory。
- Schedule。
- 多 Worktree。
- 会话恢复、历史消息分页、子会话展示。

---

## 7. 实施阶段与交付物

### 阶段一：基线复现与证据补齐

交付：

- 可重复的多目录压测脚本或自动化测试。
- C1 / C2 / C3 冷启动定义与各类型分开统计的基线。
- 新目录首条 `hi` 的完整 Trace。
- Instance / Project / Bootstrap / Prompt 阶段耗时表。
- 多目录 bootstrap 并发与 SSE 恢复请求量统计。
- 队列外 bootstrap 入口清单（哪些组件调用 `child()` / `peek()` 触发 bootstrap、`ensureChild` 实际发起的请求数）。
- H0 结论：关联新目录是否预热 Instance；H9 结论：服务端实例数与前端目录 Store 淘汰重建次数。
- `plugin.init()` / `Project.init` / `Snapshot` / `FileWatcher` / `LSP` 状态物化与 Memory / Schedule Worker 启动的分项耗时。
- Session SQL 的 `EXPLAIN QUERY PLAN` 结果。
- Windows 与 macOS 至少各一份基线结果。

阶段一完成前，不允许仅凭猜测大规模改造初始化架构。阶段一必须同时给出"是否收缩范围"的判断（见 §5 允许收缩范围条款）。

### 阶段二：修复首条消息关键路径

交付：

- Instance Bootstrap 依赖图。
- critical / background / on-demand 初始化拆分方案。
- 同目录 Instance 初始化去重与生命周期回归。
- 普通 `hi` 不等待非必要后台服务的实现。
- Plugin / Config / Agent / Tool 关键依赖功能回归。
- 冷启动成本是否前移到"关联目录"动作的决策与依据（H0）。
- `packages/opencode/AGENTS.md` 中 `init()` 为 fire-and-forget 的过时描述修正。

### 阶段三：多目录初始化调度

交付：

- 目录级有界并发队列。
- 活跃目录优先级机制。
- SSE 全量恢复与普通用户操作隔离。
- 同目录任务去重、取消和错误恢复。
- 队列外入口（`child()` / `peek()` 默认 bootstrap、`ensureChild` 的四个查询）收敛到同一调度的实现与验证。
- 服务端实例生命周期与前端目录 Store 淘汰的协同策略及淘汰重建观测。
- 多目录并发压力测试结果。

### 阶段四：数据库与会话加载优化

交付：

- 新组合索引在各类查询中的 `EXPLAIN QUERY PLAN` 结果。
- 多目录、同 Project、Worktree 数据集压测。
- Session List、Session Meta、Child Session 请求量和耗时对比。
- 如需新增索引，提供迁移、回滚和写入成本评估。

### 阶段五：完整回归与交付

交付：

- Windows 客户端完整验收记录。
- macOS 关键路径回归记录。
- 所有新增自动化测试结果。
- 优化前后 P50 / P95 / 最大值对比。
- 关键日志样例和故障定位说明。
- 变更文件清单、架构说明和遗留风险。
- 最终 PR 与更新后的任务完成报告。

---

## 8. 开发约束

1. 从最新基线提交 `7961337d284e50378475b4d9624309dd329a82ef` 开始，不要基于旧版 PR 代码继续叠加。
2. 建议创建专项分支 `perf/multi-directory-first-message-cold-start`，避免把本专项与 PR #1261 的既有修复混在一起。
3. 先复现并记录基线，再实施修改。
4. 不允许通过禁用 Plugin、Skill、MCP、Memory、Schedule、LSP 等功能换取表面性能。
5. 不允许通过减少日志、吞掉错误、降低功能覆盖或跳过初始化来伪造性能改善。
6. 不允许只测试 Session List 接口，不测完整的首条消息链路。
7. 不允许只用单目录、少量会话数据作为性能验收。
8. 所有异步后台初始化必须有生命周期、状态、错误处理和取消策略。
9. 所有新增缓存必须明确 key、作用域、失效时机和内存上限。
10. Windows 路径必须覆盖盘符、反斜杠、大小写、URL 编码和路径规范化。
11. 不允许破坏已有会话数据、历史会话、附件、Permission、Question 和 SSE 恢复兼容性。
12. 每阶段完成后自主执行测试、修复失败项并继续推进，不要在中间阶段等待用户回复。

---

## 9. 最终验收清单

- [ ] 能稳定复现用户描述的多目录冷启动问题，并形成基线数据。
- [ ] 已固定 C1 / C2 / C3 冷启动定义，且基线数据按类型分开统计。
- [ ] 已确认关联新目录动作是否预热 Instance（H0），并据此决定冷启动成本是否前移。
- [ ] 能用一个 traceId 串联新建对话、首条消息、Instance、Bootstrap、Prompt 和 Provider 请求。
- [ ] 已定位首次消息的真实耗时阶段，不再依赖相邻日志时间差猜测。
- [ ] Instance 首次加载不再无条件等待所有非必要服务初始化。
- [ ] Plugin / Config / Agent / Tool 等必要依赖顺序正确。
- [ ] 多目录 bootstrap 有界并发，当前活跃目录优先，且队列外入口已收敛到同一调度。
- [ ] SSE 重连全量补拉不会形成无上限请求风暴。
- [ ] 服务端实例常驻与前端目录 Store 淘汰策略已评估，淘汰重建无抖动。
- [ ] 已验证 `session_project_directory_updated_idx` 在多目录真实查询中的执行计划和效果。
- [ ] 已覆盖 1～30 个已有目录、每目录 10～100 个历史会话的测试矩阵。
- [ ] 新目录首条 `hi` 的本地前置耗时达到约定目标，或提供经确认的偏差说明。
- [ ] 若实测证明耗时与目录数无关，已附证据并据此收缩改造范围。
- [ ] Session 元数据、子会话、消息分页、Permission、Question 和事件恢复均通过回归。
- [ ] Plugin、Skill、MCP、LSP、Studio、Memory、Schedule 等功能未被静默禁用。
- [ ] Windows 客户端验收通过，macOS 关键路径回归通过。
- [ ] 已修正 `packages/opencode/AGENTS.md` 中关于 `init()` 为 `forkDetach` / fire-and-forget 的过时描述。
- [ ] 提交完整测试报告、性能对比、日志样例和最终 PR。

---

## 10. 给 Agent 的执行指令

请以本任务书为唯一专项目标，从最新基线提交开始自主推进：

1. 先检查当前分支和工作区，确认代码基线为 `7961337d284e50378475b4d9624309dd329a82ef`。
2. 创建专项分支，复现多目录场景下新目录首条 `hi` 卡顿。
3. 优先补齐全链路 Trace 和阶段耗时，不要先进行猜测性重构。
4. 根据数据确认 Instance Bootstrap、Project Discovery、前端多目录 bootstrap（含队列外入口）、Session 查询、SSE 恢复和 Runtime 资源竞争各自的实际贡献。
5. 按阶段实施最小必要改造，每阶段完成后运行对应测试。
6. 继续执行完整功能回归和多目录压力测试，直到验收清单全部通过。
7. 不要只提交分析报告或伪代码；需要实际修改代码、运行测试、修复问题并形成可合入 PR。
8. 如果某项验收无法完成，必须说明阻塞原因、已验证证据和剩余风险，不得将未验证项标记为完成。
9. 阶段一结束前必须回答两个问题：冷启动成本是否前移到"关联目录"动作（H0）；新目录首条消息耗时是否真的随目录数增长（决定是否收缩范围）。

**最终交付标准：用户已经关联很多目录、部分目录有数十个历史会话时，再关联一个全新目录并发送 `hi`，OctoAgent 仍能快速进入正式 Agent 请求链路；其性能不应随着历史目录和会话数量增加而明显退化。**
