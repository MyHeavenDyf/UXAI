# 试合并冲突清单（exp/harness-base-switch × origin/dev）

> 事实来源：worktree `.tmp/trial-merge`，`git merge --no-commit --no-ff origin/dev` 未提交状态。
> HEAD = `cfc4031d`（DSH 底座分支），MERGE_HEAD = `e0b2600b`（origin/dev），merge-base = `aab55d6d`。
> 本文只做只读分析，未修改任何源码。

---

## 1. 概览

### 1.1 事实

- 冲突文件 **23** 个，`<<<<<<<` 标记 **57** 处（`grep -c '^<<<<<<<'` 实测；任务书中估计约 53）。
- 冲突块在文件内的分布高度不均：3 个文件占了 23/57（`schedule-create-dialog.tsx` 10、`types.gen.ts` 7、`schedule-create-dialog.test.tsx` 6）。
- 2 个文件是 **AA（两侧同时新增）**：`schedule-create-dialog.test.tsx`、`schedule-sidebar-section.test.tsx`，即两侧各自从 base 之外的版本新建了同名测试，不存在共同祖先内容可参照。
- 两侧改动规模（`git diff --stat <base> <side>`，仅统计冲突相关目录）：
  - HEAD 侧：`packages/opencode` 相关 26 文件 +4181/-627；`types.gen.ts` +912。
  - dev 侧：`packages/opencode` 相关 21 文件 +2980/-290；`packages/app` 新增 `model-status*`、`perf-log.ts`(+193)、`long-task.ts`(+35)。
- 两侧都改了同一批"会话/定时任务/产物索引"链路，但改的是**不同能力**：HEAD 主要是 DSH runtime 投影、非法消息隔离、分页头暴露、schedule 的 null 语义；dev 主要是全链路 perf trace、模型状态、模型必选、递归索引上限可配置、fork 标题、附件/结果目的地。

### 1.2 冲突类型分布（统计）

| 类型 | 文件数 | 冲突块 | 说明 |
|---|---|---|---|
| 同一能力的两种实现（需按能力合并） | 5 | 12 | handlers/session.ts、instance/session.ts、schedule/worker.ts、schedule/schedule.ts、perf-log.ts |
| 一侧重构 / 另一侧增量（保留重构并重放增量） | 5 | 9 | global-sdk.tsx、global-sync.tsx、sync.tsx、schedule-content.tsx、schedule-create-dialog.tsx（部分块） |
| 纯文本重叠（格式化 / 注释 / 无语义差异） | 5 | 6 | insight-turn.tsx、make/index.tsx、schedule-create-dialog.tsx 的 2 块、artifact.ts 的注释块、handlers/session.ts 的 import 块 |
| 一侧新增、另一侧未动（可直接取增量侧） | 6 | 15 | config.ts、artifact-shared.ts、artifact.ts(2)、handlers/artifact.ts(2)、global-sdk(3)、long-task(2)、schedule-sidebar-section.test、schedule-create-dialog.test 的 1 块 |
| 生成物 | 1 | 7 | `packages/sdk/js/src/v2/gen/types.gen.ts` |
| 两侧语义互斥的产品策略（需人决策） | — | — | 见 §4.5：模型必选 vs 可清除、perf 遥测默认开关、递归上限默认值 |

> 注：`schedule-create-dialog.tsx` 与 `schedule-create-dialog.test.tsx` 同时含"增量重放"和"策略互斥"两类块，按块而非按文件归类，故上表按块统计与文件数不一一对应。

---

## 2. 冲突表

| # | 文件 | 块数 / 行号范围 | 类型 | 风险 | 推荐方向（一句话） |
|---|---|---|---|---|---|
| 1 | `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts` | 4 / 90-95, 131-167, 294-344, 353-371 | 同一能力两种实现 + import 纯文本 | **高** | 保留 HEAD 的 runtime 分支与 `inspectMessages` 包裹，在其之上重放 dev 的 `traceId`/perf 打点（两侧单独取一侧都无法编译，见 §3.1） |
| 2 | `packages/opencode/src/server/routes/instance/session.ts` | 1 / 746-766 | 同一能力两种实现（fork） | **高** | 保留 HEAD 的 `forkRuntimeSession` 早返回分支，把 body 类型放宽为 dev 的 `{ messageID?; title? }`，并明确 runtime fork 是否支持 `title`（见 §3.2） |
| 3 | `packages/opencode/src/server/routes/instance/httpapi/server.ts` | 1 / 109-119 | 两侧各自新增 CORS 头 | **高** | 取并集：`allowedHeaders` 加 `x-octo-trace-id`，`exposedHeaders` 加 `Link`/`X-Next-Cursor`/`X-Opencode-Invalid-Messages`（见 §3.3） |
| 4 | `packages/opencode/src/server/routes/instance/index.ts` | 1 / 75-84 | 同上（Hono 侧 CORS） | **高** | 与 #3 保持完全一致的并集，两个后端必须暴露同一组响应头 |
| 5 | `packages/opencode/src/schedule/worker.ts` | 2 / 186-224, 234-237 | 同一能力两种实现 | **高** | 保留 HEAD 的 `runtimeEnabled()` → `runBackgroundEntry` 主路径；在 legacy 路径上重放 dev 的"建会话前解析默认模型"与 `resolvePromptParts(..., { agent })`（见 §3.4） |
| 6 | `packages/app/octoapp/components/schedule-create-dialog.tsx` | 10 / 10-16, 75-82, 92-106, 111-120, 129-136, 171-179, 184-188, 201-210, 218-221, 231-236 | 增量重放 + 策略互斥 | **高** | 以 dev 的表单能力（附件/目的地/时间校验/创建 toast）为主体，保留 HEAD 的 `model: null` 清除语义与 preset 预填，模型是否必选需人决策（见 §4.5） |
| 7 | `packages/app/octoapp/components/schedule-create-dialog.test.tsx` | 6 / 59-81, 97-100, 111-118, 184-190, 206-216, 224-249（AA） | 两侧同时新增 | **高** | 整文件重写：先定 §4.5 的模型策略，再让断言（`model` 为 null 还是预填值）跟随实现，不要拼接两侧测试 |
| 8 | `packages/opencode/src/server/routes/instance/schedule.ts` | 1 / 208-217 | 一侧语义更完整 | 中 | 取 HEAD 的 `null` 清除 / `undefined` 保留分支（dev 侧会把 `null` 降级成 `undefined`，丢失清除能力） |
| 9 | `packages/opencode/src/schedule/schedule.ts` | 2 / 415-419, 441-454 | 同一能力两种实现 | 中 | 保留 HEAD 的 `scheduleFieldsSent` + `sameSpec` 比较逻辑（避免重发未变更 spec 时重新校验已触发的 once 任务），把 dev 的变量名统一到 HEAD 版本，注意两侧都会声明 `scheduleTouched`，需去重 |
| 10 | `packages/app/octoapp/context/global-sdk.tsx` | 3 / 59-65, 228-231, 309-312 | HEAD 重构 + dev 增量 | 中 | 三块全取 dev（`connected` signal 及其置位），因为 auto-merge 后文件末尾已有 `get connected()`，取 HEAD 会编译失败并打断 dev 的模型状态功能 |
| 11 | `packages/app/octoapp/context/sync.tsx` | 1 / 406-409 | HEAD 增量 / dev 删除 | 中 | 取 HEAD（读取 `x-opencode-invalid-messages`）：合并后 return 语句仍引用 `invalid`，取 dev 会 ReferenceError |
| 12 | `packages/app/octoapp/context/global-sync.tsx` | 2 / 38-42, 215-221 | HEAD 增量 / dev 文本 | 中 | import 块取 HEAD（`directoryTargets` 仅 HEAD 使用，合并后第 463 行仍在调用）；`log` 回调按产品意愿二选一（HEAD 仅 DEV 打印，dev 始终打印） |
| 13 | `packages/app/octoapp/components/schedule-content.tsx` | 2 / 83-87, 143-147 | 增量重放 | 中 | props 取 dev 的 `openTaskDialog(options)`（支持 preset 与 task 两种入口）；history 资源是否保留 HEAD 的"仅打开历史 tab 才拉取"需人决策——dev 的 `runningTaskIds` 依赖常驻拉取（见 §4.5） |
| 14 | `packages/app/octoapp/utils/perf-log.ts` | 2 / 67-79, 85-91 | 同一能力的两种策略 | 中 | 取 HEAD 的 `perfLogEnabled()`（生产默认关）并让 `disabled()` 保持 `!perfLogEnabled()`；`long-task.ts` 的 import 依赖它，取 dev 会编译失败 |
| 15 | `packages/app/octoapp/utils/long-task.ts` | 2 / 8-12, 23-26 | HEAD 增量 / dev 无 | 低 | 取 HEAD（import 与 `perfLogEnabled()` 早返回），与 #14 的选择保持一致 |
| 16 | `packages/opencode/src/config/config.ts` | 1 / 174-182 | dev 新增 | 低 | 取 dev 的 `artifact.recursive_limit`（HEAD 侧为空，两侧都保留了 `recursive_exclude`） |
| 17 | `packages/opencode/src/server/routes/instance/artifact-shared.ts` | 1 / 106-110 | 常量值互斥 | 中 | 取 dev 的 5000 并配合 #16 的可配置项；HEAD 的 500 是硬编码上限，是否作为新默认值需人决策 |
| 18 | `packages/opencode/src/server/routes/instance/artifact.ts` | 3 / 56-59, 95-98, 135-139 | 注释 + dev 增量 | 中 | 注释块取 dev；`recursiveLimit` 相关两块取 dev（`config.artifact?.recursive_limit ?? DEFAULT_MAX_RECURSIVE_FILES`），与 #16/#17 一起改 |
| 19 | `packages/opencode/src/server/routes/instance/httpapi/handlers/artifact.ts` | 2 / 243-246, 269-273 | dev 增量 | 中 | 取 dev 的 `recursiveLimit`，与 #18 保持同一来源，避免两个后端上限不一致 |
| 20 | `packages/app/octoapp/components/schedule-sidebar-section.test.tsx` | 1 / 116-119（AA） | dev 增量 | 低 | 取 dev 的 `connected: true`（与 #10 的 `connected` 契约配套） |
| 21 | `packages/app/octoapp/pages/make/components/insight-turn.tsx` | 1 / 11-15 | 纯文本重叠（import） | 低 | 两行都保留：`assistantMessagesInTurn`/`sortMessagesByTime`（第 658/664 行在用）与 `branchIcon`（第 2166 行在用）缺一即编译失败 |
| 22 | `packages/app/octoapp/pages/make/index.tsx` | 1 / 1646-1650 | 注释 | 低 | 取 HEAD 注释（合并后 `scheduleTask`/`useScheduleSessions` 仍在第 1638-1639、7058、7082 行使用，注释仍成立） |
| 23 | `packages/sdk/js/src/v2/gen/types.gen.ts` | 7 / 42-45, 56-62, 486-512, 1033-1036, 1047-1053, 2188-2194, 3153-3163 | 生成物 | **高** | 不手工合并，服务端冲突全部解决后执行 `./packages/sdk/js/script/build.ts` 重新生成（见 §5） |

---

## 3. 高风险项详述

### 3.1 `httpapi/handlers/session.ts`（4 块）— 会话契约，最高风险

**事实（读码结论）**

- 块 1（90-95，import）：HEAD 需要 `runtimeUnsupportedResponse`、`exportRuntimeSession`、`shareRuntimeSession`；dev 需要 `@/util/perf` 的 `elapsedMs/PerfPrefix/PerfTrace/perfDebug/perfInfo/perfWarn/traceIDFrom`。两侧 import 互不重叠，是纯文本重叠。
- 块 2（131-167，`list`）：冲突块**上方**已被 auto-merge 的 dev 代码占用（`traceIDFrom(request.headers)`、`PerfTrace.enter`、`perfDebug(... "request.start")`），而 HEAD 侧第一行就使用 `result`——`result` 在 HEAD 侧由其上方的 `session.list(...)` 定义，而该调用正是 dev 侧块内的内容。**单独取 HEAD 侧 → `result` 未定义，无法编译；单独取 dev 侧 → 丢失 DSH 会话并入列表（`mergeRuntimeSessions`）的能力。**
- 块 3（294-344，`messages` 全量分支）：HEAD 侧包含 runtime 会话历史投影（`readRuntimeMessages` + `Link`/`X-Next-Cursor` 头）与 `inspectMessages` 非法行隔离；dev 侧是 `traceId` 前导 + `session.messages(..., { traceId })` + perf 完成打点，并**直接 `return result`（不过滤非法行）**。
- 块 4（353-371，`messages` 分页分支）：HEAD 侧 `inspectMessages(page.items)` + 无 cursor 时带 `invalidMessagesHeaders` 返回；dev 侧 perf 打点 + `return page.items`。
- 冲突块**下方**的 auto-merge 代码同时使用了 `inspected.valid`、`invalidMessagesHeaders`（HEAD）与 `request`（dev）；`MessageV2.page({ ..., traceId })` 也已带 dev 的 `traceId`。**任一侧单独保留都无法编译。**
- 服务层已就绪：合并后的 `packages/opencode/src/session/session.ts` 中 `list(input?, trace?: { traceId?: string })`、`messages(input, trace?: { traceId?: string })` 均已带 trace 形参（dev 侧改动已 auto-merge）。
- 非法行隔离是 HEAD 独有：`packages/opencode/src/server/routes/instance/message-inspect.ts` 在 dev 树上不存在，base 的 handlers/session.ts 也没有 `inspectMessages`；前端 `sync.tsx`（#11）依赖其响应头。

**建议**

- 按能力合并：dev 的 trace 前导 + HEAD 的 runtime 分支 + HEAD 的 `inspectMessages` 包裹 + dev 的 perf 完成打点；`session.get` / `session.messages` 调用带上 `{ traceId }`。
- 逐条核对 `messages` 的三个出口（全量、runtime 投影、分页）都要经过 `inspectMessages` 并带上 `invalidMessagesHeaders`，否则前端 `page.invalid` 静默变空。

### 3.2 `instance/session.ts`（1 块）— fork 契约

**事实**

- HEAD 侧：`async (c) => { ... if (runtimeEnabled() && isRuntimeSession(sessionID)) { forkRuntimeSession(...) → c.header(RUNTIME_HEADER, "dsh"); return c.json(created) } ... }`，body 类型为 `{ messageID?: MessageID }`。
- dev 侧：简化为 `async (c) => jsonRequest(...)`，body 类型为 `{ messageID?: MessageID; title?: string }`。
- dev 在服务层新增了 fork 标题与递归 fork 树：`packages/opencode/src/session/session.ts` 的 `ForkInput` 增加 `title?: Schema.String`（"新会话标题;缺省沿用 (fork #N) 规则"），`fork` 签名改为 `{ sessionID; messageID?; title? }`，内部 `forkTree(...)` 递归 fork 子会话树。这些改动**不在冲突文件内，已 auto-merge 进工作树**。
- HEAD 的 `forkRuntimeSession` 位于 `@/runtime/portable`，其入参只传 `messageID`；`runtime-session-policy.ts` 对 `session.fork` 的能力声明需要与 dev 的 `title` 对齐。

**建议**

- 保留 HEAD 的 runtime 早返回分支，body 类型改为 dev 的联合类型；**必须确认 DSH runtime fork 是否接受 `title`**——若不接受，需要显式降级（忽略或 `runtimeUnsupportedResponse`），不能静默丢弃。

### 3.3 CORS：`httpapi/server.ts` + `instance/index.ts`（各 1 块）

**事实**

- HEAD 侧把 `exposedHeaders` 扩为 `["Content-Length", "X-Request-Id", "Link", "X-Next-Cursor", "X-Opencode-Invalid-Messages"]`，注释写明"middleware 会覆盖 handler 的 `Access-Control-Expose-Headers`，因此分页与非法行头必须在这里暴露"，并要求与 Hono 侧 `routes/instance/index.ts` 保持一致。
- dev 侧把 `allowedHeaders` 增加 `x-octo-trace-id`（前端 `perf-log.ts` 的 `PERF_TRACE_HEADER` 与服务端 `util/perf.ts` 的 `TRACE_HEADER` 都是这个值，合并后工作树中确实在用），`exposedHeaders` 保持 `["Content-Length", "X-Request-Id"]`。
- dev 的分页响应里**自行设置了** `"Access-Control-Expose-Headers": "Link, X-Next-Cursor"`（handlers/session.ts 第 260 行附近），即 dev 依赖 handler 级暴露；HEAD 断言 middleware 会覆盖它——**两者结论相反，需实测确认**。

**建议**

- 两个文件取同一并集（`x-octo-trace-id` + 三个 expose 头），并在合并后实测一次跨域分页请求，确认 `Link`/`X-Next-Cursor`/`X-Opencode-Invalid-Messages` 浏览器可读。

### 3.4 `schedule/worker.ts`（2 块）— 定时任务执行与数据正确性

**事实**

- HEAD 侧（块 1）：`resolvePromptParts(row.prompt)` 后，若 `runtimeEnabled()` 走 `runBackgroundEntry({ directory, title, parts, agent?, permission?, model?, timeoutMs })`，直接拿 `created.sessionID` 返回；否则落 legacy `services.sessions.create(...)`。
- dev 侧（块 1）：在建会话**之前**先 `row.model ?? services.provider.defaultModel()` 解析模型，注释说明这是为了堵住"桌面打包环境无用户 config / 无 model.json → 会话已建、消息为空"的空白会话问题。
- HEAD 侧（块 2）：无 `resolvePromptParts` 的第二次调用；dev 侧（块 2）在 `sessions.create` 之后调用 `resolvePromptParts(row.prompt, { agent: row.agent })`。
- `packages/opencode/src/runtime/entry.ts` 中 `runBackgroundEntry` 的 `model` 是可选的（`model === undefined` 时不注入 provider/model，由 model bridge 自行决定）。
- 合并后的 `schedule/schedule.ts` 中 `model` 为 `optionalOmitUndefined(Schema.NullOr(Model))`，`update` 里 `input.model === undefined ? (row.model ?? undefined) : (input.model ?? undefined)`，即 null 清除语义在服务层已存在。

**建议**

- 保留 HEAD 的 runtime 分支（DSH 底座契约，不能退回 legacy 建会话）；在 legacy 分支重放 dev 的默认模型前置解析与带 `agent` 的 `resolvePromptParts`。
- 需要人决策：dev 的"模型必选"策略是否要延伸到 runtime 路径——若 DSH 在 `model` 缺省时仍会产出空会话，则要在 `runBackgroundEntry` 之前做同样的前置解析并让 run 直接失败。

---

## 4. 中风险项要点（事实）

1. `global-sdk.tsx`：HEAD 重写了重连循环（指数退避 + 全抖动 + generation 守卫 + 心跳 watchdog + `perf`/`startLongTaskMonitor`），dev 新增 `connected` signal 与 `get connected()`（第 400 行，auto-merge 保留）。dev 的 `context/model-status.tsx` 第 52/122 行直接读 `globalSDK.connected`。→ 三个冲突块必须取 dev。
2. `global-sync.tsx`：`directoryTargets` 仅 HEAD 侧存在并被第 463 行调用（dev 侧 grep 无此符号）；`log` 回调两侧只是 DEV 门禁差异。
3. `sync.tsx`：合并后 return 仍写 `invalid: invalid ? ... : []`（HEAD），且 `loadMessages` 中有 `page.invalid.length > 0` 的告警分支；dev 侧已完全移除该概念。
4. `schedule/schedule.ts`：HEAD 用 `sameSpec` 判断"客户端重发了未变更的 spec"从而不重新校验已触发的 `once` 任务；dev 用"是否发送了任一 schedule 字段"的布尔判断。两侧都会声明 `scheduleTouched`，需去重。
5. `instance/schedule.ts`（Hono）：HEAD `...(model === undefined ? {} : { model: model === null ? null : decode(model) })`；dev `...(model ? { model: decode(model) } : { model: model ?? undefined })`——dev 把 `null` 变成 `undefined`（= 保留原值），**丢失清除语义**；而 zod validator 仍是 `ModelSchema.nullable().optional()`（"null clears it"），合并后 validator 与实现会自相矛盾。
6. 产物递归索引：dev 把上限做成 `artifact.recursive_limit`（默认 `DEFAULT_MAX_RECURSIVE_FILES` = 5000）并新增 `truncated` 字段说明；HEAD 把常量降为 500 且直接作为 `limit` 传入。涉及 4 个文件（config / artifact-shared / artifact / handlers/artifact），必须一起改，否则两个后端上限不一致。

### 4.5 必须由人决策的取舍点

| # | 取舍点 | 两侧立场 | 影响 |
|---|---|---|---|
| A | 定时任务模型是否必选 | dev：必选，无模型时拦截提交并提示"请选择模型"，预填最近使用的可见模型；HEAD：可空，编辑时 `model: null` 清除覆盖，新建时不发该字段 | 影响 dialog、test、worker、Hono/HttpApi schedule 路由、types.gen 五处；且与 DSH 底座下"空模型是否产生空会话"直接相关 |
| B | perf 遥测生产环境默认值 | HEAD：`perfLogEnabled()` 生产默认关（`octo-perf-log=1` 才开），`long-task` 随之不启动；dev：`disabled()` 仅在 `=0` 时关闭，即默认全量上报 | 生产日志量 / 隐私 / 性能；`long-task.ts` 的 import 依赖 HEAD 版本，选 dev 会编译失败 |
| C | 递归文件索引默认上限 | HEAD：500（硬编码）；dev：5000 + `recursive_limit` 可配置 | 大仓库 `@` 文件搜索的可用性与响应体积 |
| D | schedule 历史是否常驻拉取 | HEAD：仅打开"执行历史"tab 时拉取；dev：常驻拉取，并据此计算 `runningTaskIds`（把"立即运行"置灰，避免命中服务端"任务正在执行中"守卫） | 保留 HEAD 的懒加载会让 dev 的运行中置灰失效，二次点击会报错 |
| E | DSH runtime fork 是否支持 `title` | dev 新增 fork 标题（服务层已 auto-merge）；HEAD 的 `forkRuntimeSession` 只传 `messageID` | 静默丢弃会让"在新对话中继续"的自定义标题在 DSH 会话上失效 |

---

## 5. 生成物处理说明（`packages/sdk/js/src/v2/gen/types.gen.ts`）

**事实**

- 7 个冲突块全部是"事件联合类型 / 类型定义"的增删，两侧差异**不是**简单的一增一减：
  - 块 1/4（42-45、1033-1036）：dev 新增 `EventProviderUpdated`；HEAD 侧为空。服务端 `packages/opencode/src/provider/provider.ts` 中 `provider.updated` 事件仍然存在（`BusEvent.define("provider.updated", ...)`）。
  - 块 2/5（56-62、1047-1053）：dev 侧列出 `EventMcpToolsChanged` / `EventMcpBrowserOpenFailed` / `EventCommandExecuted` / `EventProjectUpdated`；HEAD 侧为空——但 HEAD 文件第 22、874、2801 行**同样存在** `EventMcpToolsChanged`，只是位置不同（联合类型顺序差异）。
  - 块 3（486-512）：dev 侧新增 `export type Project = {...}`；HEAD 文件第 260 行已有 `Project`。合并后工作树中 `Project` 出现两次（371 与 488 行），**手工取 dev 侧会制造重复定义**。
  - 块 6（2188-2194，`ScheduleUpdatePayload`）：HEAD `agent?: string | null; model?: ScheduleModel | null`；dev `agent?: string; model?: ScheduleModel`。这与 §4.5-A 的模型策略直接绑定。
  - 块 7（3153-3163）：dev 新增 `EventProviderUpdated` 类型体。
- 生成方式（`packages/sdk/js/script/build.ts`）：默认从 Effect HttpApi 契约导出 spec（`bun dev generate`），也可用 `OCTO_SDK_OPENAPI=hono` 走 legacy Hono spec；随后 `@hey-api/openapi-ts` 以 `clean: true` 重新生成 `src/v2/gen`。
- AGENTS.md 明确：重新生成 JS SDK 用 `./packages/sdk/js/script/build.ts`。

**建议**

- 不要手工合并任何一块；先解决全部服务端冲突（尤其 `httpapi/groups/*`、`handlers/session.ts`、schedule 路由的 null 语义），再整体重新生成。
- 生成前先确定 §4.5-A：若保留"null 清除模型覆盖"，则重新生成的 `ScheduleUpdatePayload` 必须带 `| null`，否则前端 `as never` 强转的写法会失去类型依据。
- 生成后跑一次 `bun typecheck`（在 `packages/sdk/js`、`packages/opencode`、`packages/app` 各自目录），确认 `EventProviderUpdated` 等事件是否仍在契约中。

---

## 6. 建议解决顺序

1. **先定策略**（§4.5 的 A/B/C/D/E），否则第 2、6、7 步会反复返工。
2. **服务端会话契约**：`handlers/session.ts`（4 块）→ `instance/session.ts`（fork）→ `httpapi/server.ts` + `instance/index.ts`（CORS 并集）。这四个文件互相引用（`runtime-session-policy`、`message-inspect`、`RUNTIME_HEADER`、暴露头），必须一起改完再类型检查。
3. **服务端 schedule 链路**：`schedule/schedule.ts`（`sameSpec`）→ `instance/schedule.ts`（null 语义）→ `schedule/worker.ts`（runtime 分支 + 默认模型前置解析）。
4. **产物索引**：`config.ts` → `artifact-shared.ts` → `artifact.ts` → `httpapi/handlers/artifact.ts`（同一 `recursive_limit` 来源）。
5. **前端上下文**：`perf-log.ts` → `long-task.ts` → `global-sdk.tsx`（`connected`）→ `global-sync.tsx` → `sync.tsx`（非法行头）。
6. **前端定时任务 UI**：`schedule-create-dialog.tsx` → `schedule-create-dialog.test.tsx`（整文件重写）→ `schedule-content.tsx` → `schedule-sidebar-section.test.tsx`。
7. **纯文本块**：`insight-turn.tsx`、`make/index.tsx`（可与任一步并行，风险最低）。
8. **生成物**：服务端全部落地后执行 `./packages/sdk/js/script/build.ts` 重新生成 `types.gen.ts`，然后 `bun typecheck` + 相关包测试（`bunx --bun bun@1.3.13 test`，在包目录内运行）。
9. 合并完成后逐项回归：DSH 会话列表并入、DSH 会话历史分页、非法消息隔离头、跨域分页头、定时任务创建/编辑/立即运行、模型状态指示、`@` 文件搜索截断提示。
