# OctoAgent 首次发消息卡顿专项排查与优化任务书

> 目标：定位并解决 OctoAgent 在 Windows 客户端中首次发消息、切换工作目录、新建会话时出现的长时间等待问题。  
> 原则：先建立可关联、可量化的全链路性能证据，再进行最小必要修复；不得通过跳过配置、Skill、MCP 初始化来掩盖问题或破坏功能。

---

## 1. 背景与现象

用户在 Windows 客户端反馈：新建会话或首次发送消息时存在明显卡顿。已收集到以下日志现象：

### 1.1 配置加载日志

```text
INFO  2026-12-14T12:02:22 +1866ms service=config
path=C:\Users\b30007144\.config\opencode\config.json loading

INFO  2026-12-14T12:03:03 +15358ms service=config
path=C:\Users\b30007144\.config\opencode\octo.json loading
```

两条 `loading` 日志的墙钟时间相差约 41 秒，但必须先确认它们是否属于同一个 Config 加载调用、同一个进程和同一个初始化链路。日志中的 `+1866ms`、`+15358ms` 是相邻日志输出的时间间隔，不是当前文件读取耗时。

代码中 `loadGlobal()` 会按顺序加载多个配置候选文件；`loadFile()` 的 `loading` 日志只标记开始，现有日志没有对应的读取完成、解析完成及总耗时记录。

文件不存在时，`readFileStringSafe()` 对 `NotFound` 返回 `undefined`，`loadFile()` 将空内容转成空配置。因此，不能把“config.json 不存在”直接认定为卡顿根因。需要检查权限、磁盘 I/O、文件系统拦截、配置解析及并发加载等情况。

### 1.2 Skill 与 Command 日志

```text
WARN service=skill name=... duplicate skill name ...
INFO service=skill count=98 init
```

当前用户环境中发现大量同名 Skill，最终加载数量为 98。重复警告本身不等于耗时证据，但 Skill 发现、文件读取、解析、去重、加载过程都需要独立计时。

### 1.3 `/skill/refresh` 与工作目录

```text
INFO service=workspace-routing
method=POST pathname=/skill/refresh search= hasWorkspace=false planRequest:start

INFO service=workspace-routing
fallback=C:\Users\b30007144 result=C:\Users\b30007144 defaultDirectory
```

同一时间用户实际工作目录为 `D:\agent1127`，但刷新请求没有传递 directory，后端回落到了进程默认目录 `C:\Users\b30007144`。

当前刷新逻辑会使 Skill 与 Command 的跨目录缓存失效。需要核查客户端触发刷新请求的时机、频率、调用来源，以及刷新之后首次读取 Skill/Command 时发生的实际重建开销。

注意：`Skill.refresh()` 和 `Command.refresh()` 的主要动作是缓存失效，不等于在 HTTP handler 内同步完成全部 Skill 扫描。真正的重新发现和加载可能发生在后续首次读取缓存时，必须把两个阶段分别计时。

### 1.4 Session List 与 Instance 日志

```text
INFO service=instance-store ... load:cache-hit
INFO service=session-httpapi directory=D:\agent1127 list:enter
INFO service=session-httpapi count=100 list:success
```

当前这次 Session List 查询只看到约 2ms 的日志间隔，暂时没有证据表明该次列表查询慢。但不能据此排除其他 Session API，例如单个 Session、Message、Event 请求。

### 1.5 MCP 日志

```text
INFO service=mcp key=octo-d2c mcp stderr:
[core-online] 正在加载模块: file:///...
[core-online] 模块加载完成，导出键: ...
```

前一组日志显示 Skill 初始化日志后约 18.9 秒才出现这条 MCP stderr 输出。该间隔不是 MCP 启动耗时，也不能证明消息请求等待了 18.9 秒。

`octo-d2c` 仍需保留为待验证项，但当前优先级低于 Config 与 Skill/Command。必须区分：
- 子进程启动耗时；
- MCP initialize 握手耗时；
- tools/list 耗时；
- MCP 完全连接耗时；
- Agent 获取工具时实际等待耗时；
- 当前 Agent 是否真的依赖该 MCP。

此前检查过的代码版本中，MCP 工具获取存在等待 connecting 服务的逻辑（最多约 5 秒）。实施前必须以当前开发分支代码重新核对该逻辑及等待范围，不得直接假定当前版本完全相同。

---

## 2. 本次目标

1. 找出首次发消息卡顿发生在哪一个具体阶段，并用服务端耗时证明。
2. 区分 Config 全局加载、项目配置加载、Skill 发现/加载、Command 构建、MCP 启动/工具获取、Session/Message/Event 请求的耗时。
3. 修复不必要的重复初始化、重复扫描、无关 MCP 等待和错误的工作目录上下文。
4. 保留现有配置优先级、Skill 可见性与优先级、MCP 工具可用性、会话数据兼容性。
5. 建立可重复的性能测试与回归验收，确保优化不是以功能缺失为代价。

非目标：
- 不重构整个 Agent Harness。
- 不删除用户配置文件或强制生成空配置文件。
- 不默认禁用 MCP、Skill 或 Command。
- 不通过大范围忽略目录来减少扫描。
- 不将所有初始化工作无条件改成异步并忽略依赖关系。

---

## 3. 必须先完成：统一性能日志规范

### 3.1 日志字段

每个关键阶段至少包含：

```text
[OCTO-PERF]
traceId=<一次用户操作的唯一ID>
requestId=<HTTP请求ID>
pid=<sidecar进程ID>
sessionId=<会话ID或空>
directory=<规范化工作目录>
service=<模块名>
phase=<阶段名>
event=start|complete|error|cache_hit|cache_miss|wait
durationMs=<阶段实际耗时，仅 complete/error>
status=<结果>
```

要求：
- 同一次用户操作的所有阶段使用同一个 `traceId`。
- 跨 HTTP 请求、后台任务、MCP 子进程时，尽可能传播 traceId；无法传播时记录 parentTraceId。
- 每个进程记录 pid，避免把不同进程的日志误认为同一调用链。
- 每个阶段使用单调时钟（如 `performance.now()`）计算 durationMs，不使用日志相邻时间差推算耗时。
- `loading` 只能作为 start 事件，必须有对应 complete/error。
- 不记录 API Key、Token、密码、完整环境变量或敏感配置内容。
- 正常性能打点使用 INFO；异常、超时、降级使用 WARN/ERROR。
- 避免高频循环中输出大量无价值日志；目录扫描可汇总计数和耗时，必要时再输出慢路径明细。

### 3.2 全链路阶段

至少覆盖：

```text
message.submit.start
workspace.resolve.start / complete
instance.resolve.start / complete
config.global.start / complete
config.file.start / complete
config.file.read.complete
config.file.parse.complete
config.project.start / complete
skill.refresh.start / complete
skill.discover.start / complete
skill.load.start / complete
command.refresh.start / complete
command.build.start / complete
mcp.spawn.start / complete
mcp.initialize.start / complete
mcp.tools_list.start / complete
mcp.connect.complete
mcp.tools.wait.start / complete
agent.tools_assemble.start / complete
session.create.start / complete
message.persist.start / complete
provider.request.start / complete
message.submit.complete
```

不适用的阶段可以不输出，但关键阶段不能只有开始日志而没有结束日志。

---

### 3.3 与现有 `[OCTO-PERF]` 规范的对接（评审补充）

当前分支已经存在 PR #1261 引入的性能日志体系，本任务必须复用而不是新建一套：

- 固定前缀沿用：`[OCTO-PERF][HTTP][session]`、`[OCTO-PERF][HTTP][message]`、`[OCTO-PERF][SSE][event]`、`[OCTO-PERF][SSE][dispatch]`、`[OCTO-PERF][DEDUP]`、`[OCTO-PERF][SLOW]`。
- 本任务新增模块统一使用：`[OCTO-PERF][CONFIG]`、`[OCTO-PERF][SKILL]`、`[OCTO-PERF][COMMAND]`、`[OCTO-PERF][MCP]`、`[OCTO-PERF][WORKSPACE]`。
- 阶段字段统一用 `event=<stage>.start|complete|error`，不再单独引入 `phase=`，避免同一日志出现两套格式。
- `traceId` 复用现有 `x-octo-trace-id` header；服务端通过 `PerfTrace` 异步上下文继承到 Config/Skill/MCP 阶段。后台任务无法继承时记录 `parentTraceId`，不要伪造同一 traceId。
- 每条 `[OCTO-PERF]` 日志必须自动带 `pid`；MCP 子进程无法直接写主进程日志时，保留 stderr 并在主进程 lifecycle 日志中关联 `mcp key` 与 `pid`。
- 正常阶段使用 INFO；文件级/目录级明细可汇总为一条，避免 98 个 Skill、10 个 Config 文件逐条刷屏。逐文件/逐 Skill 明细使用 DEBUG 或采样。

### 3.4 客户端性能上报约定（评审补充）

- 客户端禁止为每个 DEBUG 阶段单独 `POST /log`。
- 一次 HTTP 请求只在完成时汇总上报一条（含 totalDurationMs、结果数量、limit、trigger），慢请求再单独 WARN。
- SSE 只上报连接建立、首帧/首业务事件、关闭和慢分发，不上报每个事件。
- 操作级 traceId 在消息提交时生成，并通过 `x-octo-trace-id` 传给服务端；不要为 Config/Skill/MCP 的每个内部阶段单独生成 traceId。

### 3.5 范围收敛与证据门槛（评审补充）

- 阶段 A 只加观测，不做行为修改；阶段 B 只修复“被同一 trace 证明位于首次发消息关键路径”的瓶颈。
- 不在关键路径上的 Config/Skill/MCP 问题记录为后续事项，不纳入本次合入范围。
- MCP“只等待当前 Agent 需要的 MCP”在缺少 agent→MCP 映射时不得贸然实现；先补 `tools.wait.start/complete` 证据和可配置等待上限，再评估按需等待/懒连接。
- Windows 实机不可用时，必须明确标注未验证项和剩余风险，不得用本地模拟数据冒充 Windows 验收。

---

## 4. P0：Config 配置加载性能排查与修复

重点文件：`packages/opencode/src/config/config.ts` 及其文件系统读取实现。

### 4.1 核查内容

1. 重新检查当前分支 `loadGlobal()` 的配置文件加载顺序、缓存和失效机制。
2. 为每一次 `loadFile(filepath)` 记录：
   - 文件是否存在；
   - 文件读取开始和完成时间；
   - 文件读取耗时；
   - JSONC 变量替换耗时；
   - JSONC 解析与 Schema 校验耗时；
   - 插件路径解析耗时；
   - `$schema` 写回耗时（如触发）；
   - 总耗时及错误类型。
3. 为一次 `loadGlobal()` 生成唯一 `configLoadId`，所有候选文件日志必须携带该 ID。
4. 记录 `Config.getGlobal()` 的 cache hit/miss、缓存失效原因和重建耗时。
5. 区分全局配置与项目配置，避免将不同目录、不同请求的日志混为一次加载。
6. 核查 Windows 下文件不存在、权限不足、文件被占用、杀毒软件扫描、网络盘或同步盘等情况。
7. 检查 Config Service 是否被反复创建，或者缓存是否被不必要地 invalidate。
8. 检查首次发送消息是否在关键路径上同步等待了不必要的配置扫描或插件解析。

### 4.2 修复要求

- 文件不存在继续快速降级为空配置，不得因缺少 `config.json` 产生重试循环。
- 保留当前配置优先级和合并行为，不得为了性能跳过 `octo.json` 或其他合法配置来源。
- 对同一 Config Service 的并发首次加载进行 single-flight，避免多个请求同时重复加载相同全局配置。
- 缓存只在确实需要时失效；配置变更后仍必须即时生效。
- 对慢文件读取、解析和插件解析分别优化，不允许仅把整个加载流程放到后台而让调用方读到不完整配置。
- 若发现文件系统访问异常，记录可诊断错误，不要把权限错误误判成文件不存在。

### 4.3 验收

- `config.json` 不存在时，Config 能快速完成降级。
- `octo.json` 存在时，配置内容和优先级与优化前一致。
- 多个并发请求首次访问配置时，不发生重复的全局配置加载。
- 配置修改后，缓存按预期失效并读到新值。
- 每个配置文件均能看到 read/parse/total 耗时。
- 能通过日志明确解释原先两条 loading 日志之间是否确实存在 41 秒的同一调用阻塞。

---

## 5. P0：Skill / Command 初始化和刷新优化

重点文件：
- `packages/opencode/src/skill/index.ts`
- `packages/opencode/src/command/index.ts`
- `packages/opencode/src/server/routes/instance/index.ts`
- Skill/Command 缓存实现及桌面端 Skill 刷新调用方。

### 5.1 `/skill/refresh` 调用治理

1. 搜索所有客户端和主进程中的 `/skill/refresh` 调用入口。
2. 记录每次刷新调用的来源、触发原因、directory、traceId、调用频率。
3. 确认应用启动、新建会话、切换会话、发送消息时是否会无条件触发刷新。
4. 如果用户没有修改 Skill 配置或 Skill 文件，不应仅因新建会话或发消息就重复刷新。
5. 刷新请求必须携带真实工作目录（query 或 `x-opencode-directory` header，遵循项目现有 API 约定），不能静默回落到 `process.cwd()`。
6. 全局 Skill 配置的缓存失效范围仍需正确覆盖所有目录；传递 directory 不应破坏全局配置变更的一致性。

### 5.2 Skill 阶段打点

分别记录：
- 扫描目录数量；
- 候选 SKILL.md 数量；
- 实际读取文件数量；
- 解析成功/失败数量；
- 最终加载 Skill 数量；
- 重名 Skill 数量；
- 每个来源的扫描耗时；
- Skill 文件读取和解析耗时；
- `Skill.discovery` cache hit/miss；
- `Skill.state` cache hit/miss；
- 首次重建耗时；
- refresh handler 自身耗时。

不要把 `refresh()` 的缓存失效耗时与下一次 `Skill.state` 重建耗时混为一谈。

### 5.3 去重和缓存要求

- 保留现有 Skill 来源优先级与“同名时保留高优先级项”的行为。
- 在不改变结果语义的前提下，避免对同一候选文件重复读取、重复解析。
- 对全局 Skill 配置与目录级 Skill 状态区分缓存边界。
- 对同一目录并发请求进行 single-flight，避免同时触发多次全量扫描。
- Skill 文件或配置变更后必须有可靠失效机制。
- 不得简单过滤 `dist`、`build`、`node_modules` 等所有目录而破坏合法 Skill、Skill 附属资源、文件引用或 `@` 文件补全能力。
- 对重复 Skill 输出汇总统计；必要时提供重复项明细，但不要让大量 WARN 日志本身拖慢启动。

### 5.4 Command 阶段打点

- 记录 `Command.refresh()` 的缓存失效耗时。
- 记录 `Command.state` 首次构建耗时。
- 记录从 Skill 列表构建 slash command 的耗时和数量。
- 确保 Skill 更新后 Command 缓存同步失效。
- 避免每次发消息都无条件重建全部 Command。

### 5.5 验收

- 启动客户端、新建会话、发送消息不会在没有 Skill 变更时无条件触发全量 Skill refresh。
- Skill 刷新后，新 Skill、删除 Skill、禁用 Skill、同名优先级仍正确。
- 不会因缓存优化导致旧 Skill 或旧 slash command 残留。
- 同目录并发请求不会重复扫描和解析同一批 Skill。
- 98 个 Skill 的环境能输出发现、读取、解析、去重和加载各阶段耗时。
- `@` 文件补全、文件搜索和 Skill 附属资源访问不回退。

---

## 6. P1：MCP 启动与工具获取专项（保留 octo-d2c 为待验证项）

重点文件：当前分支 MCP 服务管理、连接状态、工具列表获取及 Agent 工具装配实现。实施前先重新定位当前分支对应代码，不直接照搬旧版本行号或逻辑。

### 6.1 当前判断

`octo-d2c` 仍需排查，但现有日志只证明子进程向 stderr 输出了 core-online 模块加载信息，不能证明：
- MCP 启动用了 18.9 秒；
- 发送消息等待了 18.9 秒；
- `octo-d2c` 是当前 Agent 必须依赖的 MCP；
- MCP 是 Config 两条 loading 日志之间时间差的原因。

因此先补证据，不先禁用该 MCP。

### 6.2 必须增加的 MCP 打点

每个 MCP 独立记录：
- MCP key；
- 启动命令/类型（不得记录敏感参数）；
- spawn 开始、进程创建完成；
- stderr/stdout 首次输出时间；
- initialize 请求开始/完成；
- tools/list 请求开始/完成；
- 连接状态变化；
- 连接总耗时；
- 失败原因、超时次数；
- 当前 Agent 是否需要该 MCP；
- 当前消息获取工具时是否等待该 MCP；
- 等待开始、等待结束、实际 waitMs；
- 等待时 connecting/connected/failed 的 MCP 列表；
- Agent 最终获取到的工具数量。

必须将 `stderr` 输出日志与 MCP lifecycle 日志分开，不能把子进程输出时间当作启动完成时间。

### 6.3 等待策略优化要求

1. 重新检查当前分支是否仍存在“获取工具时等待所有 connecting MCP”的全局等待。
2. 如果存在，评估改为只等待当前 Agent 明确需要的 MCP。
3. 不需要的 MCP 不应阻塞当前消息的工具装配。
4. 需要的 MCP 仍应有明确的连接等待、超时、失败反馈，不能静默遗漏工具。
5. MCP 后台启动与 Agent 首次工具获取应有清晰状态模型。
6. 对工具列表做合理缓存，连接状态变化或配置变更时正确失效。
7. 不得为了降低首条消息耗时而无条件关闭 `octo-d2c` 或所有 MCP。

### 6.4 验收

- `octo-d2c` 启动、initialize、tools/list 各阶段有独立耗时。
- 不需要 `octo-d2c` 的 Agent 不会因为它连接慢而等待。
- 需要 `octo-d2c` 的 Agent 在连接成功后能正常获得全部工具。
- MCP 连接失败或超时有明确日志和用户可诊断状态。
- 对比优化前后，能证明 MCP 是否贡献了首次发消息等待时间。

---

## 7. P1：Session / Message / Event 慢请求专项

此前用户反馈以下接口存在慢请求：
- `message`
- `session?directory=...`
- `event`

本次日志中 Session List 查询 100 条耗时很短，但不能代表 Session Detail、Message、Event 都正常。

### 7.1 必须采集

对每个 HTTP 请求记录：
- method、pathname、directory；
- requestId、traceId、sessionId；
- handler enter；
- 数据库查询开始/结束及耗时；
- 数据反序列化/转换耗时；
- 文件或附件读取耗时；
- 响应序列化耗时；
- 总耗时、响应字节数、状态码；
- 是否发生重试、取消、超时；
- 是否等待 Config、Skill、MCP 或其他依赖。

### 7.2 优化要求

- 区分 Session List 与 Session Detail，不用列表耗时代表所有 Session API。
- 检查 Message limit=800 等大范围历史消息读取是否产生不必要的数据读取、反序列化和响应负担。当前 `MessageV2.hydrate` 已使用 `inArray` 批量读取 Part，不应继续假设存在逐条 Part N+1；重点排查响应体大小、映射和序列化。
- 检查 Event 长连接、重连、重复订阅及取消请求是否存在异常。Event 存活时间不能作为接口慢的依据，必须分别统计连接建立、首帧、事件分发和处理耗时。
- 对同一会话重复请求、重复拉取历史消息、重复读取附件做去重或缓存评估。
- 不得改变消息顺序、分页语义、历史会话兼容性。

### 7.3 验收

- 能分别得到 Session List、Session Detail、Message、Event 的服务端耗时。
- 对慢请求能定位数据库、文件 I/O、序列化或依赖等待的具体阶段。
- 不因性能优化丢失消息、事件或附件。

---

## 8. P2：Instance 与 Workspace 上下文治理

当前日志中 `instance-store load:cache-hit` 表现正常，但 `/skill/refresh` 回落到了 Home 目录。

要求：
1. 统一工作目录解析规则：query、header、workspace context、默认目录的优先级必须明确。
2. 所有需要工作目录的请求均记录 rawDirectory、decodedDirectory、resolvedDirectory 和来源。
3. 只有确实没有工作目录时才允许使用默认目录，并明确标记 fallback reason。
4. 避免同一个用户操作在项目目录与 Home 目录间无意切换上下文。
5. 检查 Instance 缓存 key 的规范化规则，避免路径大小写、分隔符和符号链接导致错误缓存命中或重复实例。
6. 不改变合法多工作区、多项目和 worktree 行为。

验收：`/skill/refresh`、Session、Message、Config 等请求均能关联到正确 directory；无意 fallback 可被测试捕获。

---

## 9. 推荐实施顺序

### 阶段 A：只加观测，不改行为

1. 建立 traceId/requestId/pid/directory 关联。
2. 补 Config 文件读取、解析、全局加载耗时。
3. 补 Skill refresh、discover、load、Command build 耗时。
4. 补 MCP spawn、initialize、tools/list、wait 耗时。
5. 补 Session、Message、Event handler 阶段耗时。
6. 在同一台 Windows 测试机上复现并导出完整日志。

阶段 A 交付：一份明确的性能瀑布图/阶段耗时表，解释 41 秒与 18.9 秒时间间隔分别对应什么调用、是否阻塞用户消息。

### 阶段 B：修复有证据的瓶颈

按实测结果依次处理：
1. Config 重复加载、文件 I/O 或解析瓶颈；
2. Skill 无变更仍刷新、重复扫描或重复解析；
3. Command 无必要重建；
4. 无关 MCP 阻塞当前 Agent；
5. Session/Message/Event 的具体慢查询或重复请求；
6. Workspace directory 错误 fallback。

每项修复都必须附带对应的前后耗时对比和回归测试。

### 阶段 C：回归与稳定性验证

- 连续冷启动测试；
- 热启动测试；
- 首次新建会话并发送消息；
- 同一工作目录连续新建多个会话；
- 在不同工作目录之间切换；
- Config 文件存在/不存在/非法 JSON/权限异常；
- Skill 98 个、存在大量重复名称；
- Skill 增删改、启用禁用、刷新；
- Agent 不需要 MCP、需要 MCP、MCP 慢启动、MCP 启动失败；
- Session 有 0、100、800 条消息；
- Event 正常连接、重连、取消；
- `@` 文件补全及文件搜索回归。

---

## 10. 性能验收指标

先记录当前基线，再设置目标。不得编造优化前数据。

每组场景至少重复 10 次，分别统计冷启动和热启动的 P50、P90、最大值。

| 指标 | 验收要求 |
|---|---|
| Config 全局加载 | 有独立总耗时和文件级耗时；同一服务并发首次加载不重复执行 |
| Config 文件缺失 | 快速降级，无重试循环 |
| Skill refresh handler | 缓存失效耗时独立可见 |
| Skill 首次重建 | 发现、读取、解析、去重、加载耗时独立可见 |
| Command 构建 | 首次构建与刷新耗时独立可见 |
| MCP | spawn、initialize、tools/list、wait 分开统计 |
| 不相关 MCP | 不得阻塞不依赖该 MCP 的 Agent |
| Session/Message/Event | 每个 API 有服务端总耗时及阶段耗时 |
| Workspace | 无意 fallback 到 Home 目录 |
| 功能正确性 | 配置、Skill、Command、MCP 工具、消息和附件行为无回退 |

性能目标建议在阶段 A 获取基线后确定。所有性能结论必须以实测 P50/P90 和日志 trace 为依据。

---

## 11. 代码修改约束

1. 先检查当前分支和最新提交，确认代码位置与现有实现，不按历史行号盲改。
2. 尽量做最小范围、可回滚的修改。
3. 不删除现有配置兼容逻辑。
4. 不降低 Skill 发现范围，不粗暴忽略 `dist/build` 等目录。
5. 不改变 Skill 同名优先级和 Agent 可见性规则。
6. 不以关闭 MCP、跳过工具初始化、缩短超时导致工具静默缺失的方式换取表面性能。
7. 缓存必须有明确失效策略和并发测试。
8. 日志必须可关联且能证明实际耗时，不使用相邻日志间隔冒充阶段耗时。
9. 每个阶段修改后运行相关单测、集成测试和 Windows 场景测试。
10. 如果发现新问题，先确认与本次卡顿链路的关系，再决定是否纳入本次修复，避免无边界重构。

---

## 12. 最终交付物

Agent 完成后必须提交：

1. **根因分析报告**：逐项说明 Config、Skill、Command、MCP、Session/Message/Event 是否构成阻塞，以及证据。
2. **性能时间线**：一次首次发消息从 UI 到服务端、依赖初始化、Provider 请求完成的完整 trace。
3. **代码修改清单**：文件、函数、修改原因、行为变化。
4. **性能对比数据**：冷启动/热启动，P50/P90/最大耗时，优化前后对比。
5. **测试报告**：单测、集成测试、Windows 实机测试及回归结果。
6. **风险与遗留问题**：未解决问题、影响范围、后续建议。
7. **日志样例**：至少提供一次成功和一次异常/慢请求的完整关联日志。

---

## 13. 给 Agent 的执行指令

请以当前分支最新代码为准，自主完成本任务，不要只输出分析方案。

第一步先检查当前代码中 Config、Skill、Command、MCP、Session/Message/Event 的真实调用链，确认历史评审中的结论是否仍适用于当前分支。

优先完成阶段 A 的全链路打点，并在 Windows 环境复现。确认真实瓶颈后再实施阶段 B 的最小修复。最后完成阶段 C 的回归测试和性能对比。

不要把 `+15358ms`、`+18919ms` 这样的全局日志间隔当成单个函数耗时；必须通过同一 trace、同一进程、同一阶段的 start/complete 事件测量耗时。

不要因为 `octo-d2c` 出现较晚的 stderr 输出就直接禁用 MCP；也不要因为 `config.json` 不存在就跳过全局配置加载。必须证明哪个阶段实际阻塞了首次发消息，再修复对应代码。

**最终验收标准：首次发消息的关键路径可观测、耗时可解释、无无关依赖阻塞、功能完整且性能有可重复的实测改善。**
