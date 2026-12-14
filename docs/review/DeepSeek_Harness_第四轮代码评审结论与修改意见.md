# OctoAgent DeepSeek Harness 底座切换第四轮代码评审结论与修改意见

> 评审日期：2026-12-14  
> 仓库：[MyHeavenDyf/UXAI](https://github.com/MyHeavenDyf/UXAI)  
> 分支：`exp/harness-base-switch`  
> 本轮锁定 HEAD：[`bc4c60a1ccf065862cc299b3a492518c071917c8`](https://github.com/MyHeavenDyf/UXAI/commit/bc4c60a1ccf065862cc299b3a492518c071917c8)  
> 上一轮基线：`9e450ec3afca178f0a03f220a567f6f727167482`  
> 第四轮源码审查基准：`97105babefd6a1ee0d463b29a701300e0f060b51`  
> 综合完成度：**69.2%（评审估算）**  
> 结论：**继续在实验分支演进，暂缓正式发布。**

## 1. 评审范围和约束

依据《OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书》、DECISIONS、PROGRESS、PHASE9_REPORT、RELEASE_CHECKLIST、RISK_REGISTER 和第三轮评审整改记录，对第四轮源码审查结论进行更新。

已确认的产品决策保持不变：

- 当前分支独立演进，不要求合入 `dev` 或 `main`；不 force push，不改写历史。
- DSH 为默认 Agent Runtime；旧 Agent Loop 仅允许作为显式兼容/回滚路径，不能成为新会话的隐式执行路径。
- 本阶段只要求 macOS x64 正式交付，不把 ARM64 或 Windows 打包列为本阶段阻塞项。
- 已接受 DSH 运行时体积和已记录的压缩策略差异；不重新要求自研 CompactionEngine，但压缩可用性与任务质量仍需验收。
- Studio/Design 保持既有产品体验，尽量降低改造影响；不以重写 UI 作为迁移前提。
- 未经明确确认，不进行 tag 或正式发布。

### 1.1 最新提交核查

`9e450ec3` → `97105bab`：36 个提交、92 个变更文件，主要涉及默认 Runtime、事件桥、会话投影、任务恢复、Benchmark、附件、定时任务和测试。

`97105bab` → `bc4c60a1`：新增 2 个提交，只修改以下 4 个文档，无业务源码修改：

- `docs/goal/deepseek-harness-migration/DECISIONS.md`
- `docs/goal/deepseek-harness-migration/PHASE9_REPORT.md`
- `docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md`
- `docs/goal/deepseek-harness-migration/RISK_REGISTER.md`

[最新增量对比](https://github.com/MyHeavenDyf/UXAI/compare/97105babefd6a1ee0d463b29a701300e0f060b51...bc4c60a1ccf065862cc299b3a492518c071917c8)

最新文档明确：阶段 9 第四轮分块回归（phase9d）因 Bun 共享临时安装损坏而整轮作废，登记 R-49；第五轮（phase9e）改用独立 Bun 1.3.13 二进制，尚未记录完整结果。因此第四轮无效回归不能作为质量通过证据。这里的“第四轮代码评审”与仓库的“第四轮分块回归”是两个不同概念。

## 2. 完成度评估

采用十阶段加权法：阶段权重反映对最终交付的相对重要性，阶段完成度综合代码实现、功能覆盖、测试证据与产品验收情况。已实现但未完成产品闭环的能力不得按 100% 计分。此为独立评审估算，不是官方里程碑统计，也不是测试通过率。

| 阶段 | 权重 | 评审完成度 | 加权得分 | 主要依据及剩余工作 |
|---|---:|---:|---:|---|
| 0 代码审计与基线 | 4% | 100% | 4.00 | 任务书、架构、基线、风险清单齐备 |
| 1 技术验证 | 6% | 95% | 5.70 | DSH 独立进程、控制面与 Profile 已验证；正式随包验证未闭环 |
| 2 Runtime Adapter | 10% | 85% | 8.50 | 提交、取消、恢复、控制面已具备；统一执行入口、事件和审批适配仍不完整 |
| 3 模型、工具与上下文 | 12% | 75% | 9.00 | 模型桥、工具桥已运行；完整 Prompt 参数、项目上下文、专业工具兼容仍缺 |
| 4 会话、持久化与迁移 | 12% | 65% | 7.80 | 映射、迁移、增量投影已具备；CRUD、分享、消息分页、删除及回滚演练未闭环 |
| 5 Context、Compaction、Memory | 9% | 85% | 7.65 | DSH 原生压缩、Memory idle 触发、Token Meter 已接入；压缩质量和长历史资源消耗仍需验收 |
| 6 Skill、MCP、插件及安全 | 10% | 65% | 6.50 | Skill 根映射、MCP/OAuth 和插件桥已具备；审批 UI、项目隔离、敏感数据治理仍缺 |
| 7 多 Agent 与长程任务 | 13% | 75% | 9.75 | 真实模型委派记录、任务计划、Checkpoint、跨进程恢复测试；自动续跑全链和独立验收仍缺 |
| 8 Electron、Chat、Studio 产品接入 | 14% | 45% | 6.30 | 标准会话部分路由已接入；干净安装、参数透传、完整会话操作、专业工作流、定时任务未闭环 |
| 9 测试、性能、稳定性与发布 | 10% | 40% | 4.00 | 有历史测试和构建报告；最新回归证据缺失，正式安装包、UI E2E、全量 Benchmark、长稳未完成 |
| **合计** | **100%** | — | **69.20** | **约 70%，不是可发布比例** |

计算公式：`Σ(阶段权重 × 阶段完成度) = 69.20%`。

补充视角（不重复计入总分）：核心 Runtime 技术实现约 85%（阶段 2 的代理指标）；产品层适配约 45%（阶段 8）；长程任务约 75%（阶段 7）；发布验收约 40%（阶段 9）。阶段 0–8 加权归一后的工程完成度约 72.4%，不代表产品验收通过率。

**风险判断：剩余约 31% 并非简单收尾，主要集中于用户执行链、权限与数据安全、产品兼容和发布验证。不能据此推算剩余工期。**

## 3. 上一轮整改复核

| 整改项 | 结论 | 备注 |
|---|---|---|
| DSH 默认 Runtime | 部分完成 | 服务端已翻转默认值，Electron 默认配置仍矛盾 |
| Benchmark 脚本 | 基本完成 | 实际 Session ID、非零退出码、场景拆分及正常退出清理已改进；初始化失败清理和新旧底座对比仍需验证 |
| Read Model | 部分完成 | 投影增量刷新、单飞、有界并发已落地；消息历史仍全量回放 |
| Session Resume | 基本完成 | 控制面判定及会话级串行锁已落地；真实产品异常链路仍需验收 |
| 长程任务恢复 | 部分完成 | 已有跨 OS 进程 SIGKILL 恢复测试；模型自主完成 Goal 尚未充分验证 |
| 非图片附件 | 部分完成 | Durable file ref 已接入；产品展示、重启、分享、删除需要 E2E |
| 事件桥 | 部分完成 | Commit 后消息事件和 Delta 回放；非真正实时流式，存在重复文本风险 |
| 真实 Provider 委派 | 基本完成 | 仓库报告记录子会话创建、23 presets、0 broken；动态选择仍受静态 allowlist 限制 |
| Electron 冒烟 | 部分完成 | 开发环境独立 Node 验证，正式随包模式尚未通过 |
| Studio 历史同步 | 部分完成 | 每目录 30 秒节流；真实 Studio/Design 工作流未验收 |
| 文档与质量证据 | 部分完成 | 已记录无效回归和重跑方案，最新完整结果仍缺 |

## 4. P0：必须在正式发布前关闭的问题

下列优先级为评审建议；P0 代表默认底座无法可靠工作、核心产品能力缺失、权限或数据安全风险。代码链接固定到本轮 HEAD，便于复核。

### P0-01 Electron 默认 DSH 与服务端配置不一致

- 证据：[runtime-env.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/desktop/src/main/runtime-env.ts#L38-L81)、[server.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/desktop/src/main/server.ts#L334-L348)、`runtime-env.test.ts`、`runtime/mode.test.ts`。
- 现象：服务端 `runtimeMode()` 默认 dsh，桌面端仍要求显式 `OPENCODE_RUNTIME=dsh` 才注入配置，Provider/Model 仍依赖环境变量。干净环境可能进入 DSH 分支却缺少必需配置。
- 修改：统一运行时模式解析；正式包自动定位 Node/DSH、插件资源与隔离数据目录；从 OctoAgent 配置选择模型；初始化失败显示明确诊断，不静默退回旧 Loop。
- 验收：在无开发环境变量、无系统 Node/DSH 的 macOS x64 干净环境安装启动，使用有效模型账号创建对话，确认执行后端为 DSH；显式旧模式仍可回滚。

### P0-02 Workspace / Session Runtime Context 隔离

- 证据：[service.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/runtime/service.ts#L120-L176)、`runtime/session-view.ts`、[tool-bridge.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/runtime/tool-bridge.ts#L81-L110)、`model-bridge.ts`、`mcp-bridge.ts`。
- 现象：Runtime 初始化和多个 Bridge 固定使用 `process.cwd()` 或启动目录；创建会话的标准路由未传入当前实例目录。存在项目上下文串用风险。
- 修改：建立可信的 SessionRuntimeContext（runtime 类型、Octo/DSH Session ID、Workspace、directory、agent、model、权限等）；按会话路由模型、工具、MCP、Skill、Memory、子 Agent 与事件。禁止仅凭客户端任意目录参数授权访问。根据 DSH 实际契约决定按 Workspace 隔离进程或安全的会话级上下文。
- 验收：双 Workspace 并发运行，各自文件、Skill、MCP、模型配置、Memory 和事件不串用；跨项目 ID 访问被拒绝；子 Agent 与后台任务继承正确上下文。

### P0-03 Session 生命周期与旧数据兼容

- 证据：`runtime/session-view.ts`、`runtime/session-map.ts`、[Hono session routes](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/server/routes/instance/session.ts#L430-L520)、[Effect session handlers](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L280-L420)。
- 现象：DSH 新会话为映射记录且首条 prompt 时惰性创建；更新、删除、Fork、分享、Command、Shell、Revert、单消息读取/修改等仍调用旧服务或旧库。新建空会话能否在刷新后正确显示也需验证。
- 修改：提供统一 Session Facade，按会话实际 backend 分派；明确 DSH 原生操作、兼容层、历史迁移策略及不可等价能力。保留旧存储作为兼容层不等于允许旧 Agent Loop 承担新会话执行。
- 验收：双 HTTP 栈契约一致；新建空会话、重命名、置顶、归档、删除、Fork、分享/导出、命令、撤销等产品能力正常；历史旧会话迁移后可继续对话。确实不可等价的功能须产品确认替代方案，不得静默失败。

### P0-04 完整 Prompt 参数及专业 Agent 语义

- 证据：[session-view.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/runtime/session-view.ts#L385-L410)、`session/prompt.ts` 的 `PromptInput`、`runtime/profile.ts`、`runtime/service.ts`。
- 现象：标准路由仅传 `parts`，原有 model、agent、messageID、variant、noReply、tools、format、system、extra 等参数没有完整适配；映射表保存 Agent 不等于 DSH 实际选中该 Agent。
- 修改：定义完整 RuntimePromptInput 与映射契约，确保模型/推理等级/Agent/工具和技能开关实际生效；保护系统提示与权限边界；对不可支持的字段给出明确反馈。
- 验收：真实模型切换、Agent persona、Reasoning 开关、工具启停、Skill 激活、结构化输出、附件/多模态、消息 ID 和重试一致性均有测试；日志可追溯实际执行配置。

### P0-05 禁止 DSH 异步发送静默回退

- 证据：[Hono prompt_async](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/server/routes/instance/session.ts#L1190-L1240)、[Effect promptAsync](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L450-L478)。
- 现象：DSH submit 抛错时 catch 后返回 undefined，继而调用旧 Prompt Service；可能形成虚假 204、会话找不到或重复执行风险。与 D-062 不静默回退原则冲突。
- 修改：区分 not-runtime、accepted、failed/unknown-receipt；DSH 会话失败不能回退；引入幂等提交 ID 与明确错误状态，异常时查询实际入队结果。
- 验收：模拟不可用、超时、入队后连接中断、重复提交，确保同一请求不进入旧 Loop，不出现重复执行和虚假成功。

### P0-06 权限、用户交互与工具审批闭环

- 证据：[adapter.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/runtime/adapter.ts#L63-L85)、`tool-bridge.ts:99-110`、`SECURITY_REVIEW.md`。
- 现象：`approval/request` 与 `user-question/ask` 直接取消；ToolBridge 的 `ctx.ask` 为无操作。前者为拒绝式降级，并不等于已发现权限绕过；后者是否存在授权放大仍需针对实际工具验证。
- 修改：统一审批事件、用户响应、请求 ID、会话归属、取消及超时；拒绝默认放权；桥接工具保留权限规则的真实语义；定时任务和无人值守任务不得绕过审批。
- 验收：允许/拒绝/永久授权/取消/超时/重启/跨 Workspace 隔离均覆盖；高风险工具没有授权不得执行；用户提问能正确显示并恢复任务。

### P0-07 DSH 数据删除、敏感数据与迁移回滚

- 证据：Session DELETE 仍调用旧 Service；[SECURITY_REVIEW.md](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/docs/goal/deepseek-harness-migration/SECURITY_REVIEW.md) 明列删除权和事件日志脱敏未决项。
- 修改：统一会话删除与数据保留策略，清理 Event Log、映射、投影、任务引用、Studio 媒体和附件引用；共享附件按引用关系处理；明确本地与已分享/导出副本的删除边界；敏感凭据与日志脱敏；迁移和回滚保全 DSH 新产生的会话数据。
- 验收：删除后重启不复现会话；数据不可通过原列表/查询继续访问；共享附件不误删；故障中断可恢复清理；迁移回滚演练不丢历史与新增数据；脱敏测试通过。

### P0-08 所有 Agent 执行入口统一（含定时任务、专业工作流）

- 证据：[schedule/worker.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/schedule/worker.ts#L155-L205)、`project/bootstrap.ts`、`runtime/tool-bridge.ts`、`tool/schedule.ts`、Studio/Design/Insight 产品入口。
- 现象：Schedule Worker 直接 `sessions.create` + `prompts.prompt`，仍走旧 Agent Loop；定时任务工具注册在旧 ToolRegistry，DSH 默认桥接白名单没有 schedule 工具。简单放开白名单还会遭遇旧 Session 查询和权限问题。Studio/Design 已有历史适配，但尚无完整真实任务证明执行链覆盖。
- 修改：统一 Runtime Execution Facade；所有新 Chat、Studio、Design、Insight、Schedule、后台任务与子 Agent 通过 DSH；审计直接调用 SessionPrompt 的入口。Schedule 独立会话绑定可信上下文、模型、Agent、权限和持久运行标记；对话创建/删除定时任务走真实审批。
- 验收：表单与对话两种定时任务创建方式均可执行；定时任务、Studio 生图/视频、Design 生成/迭代、Insight 任务及子 Agent 均有实际 backend 追踪；默认模式无未批准的旧 Agent Loop 路径。

### P0-09 Goal 自主恢复及独立验收

- 证据：[task-plan.ts](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/packages/opencode/src/runtime/task-plan.ts#L259-L273)、`service.ts:206-230`、`task-recovery.test.ts`、`verify-task-recovery.ts`、`service.integration.test.ts`。
- 现象：`verification` 可选，所有 step succeeded 即可 accepted；模型自行声明成功与独立验收未严格区分。恢复逻辑主要扫描 running 步骤，只有 pending 步骤的未完成计划、恢复提交失败及重复恢复需要覆盖。已有跨进程测试证明状态恢复基础，并非完整长程 Goal 自动完成证明。
- 修改：持久化验收标准与可核验结果，区分 execution_succeeded / verification_passed / accepted；对有验收标准的步骤强制校验；实现恢复所有可继续计划、去重和重试；使用租约/所有者及 attempt fencing，副作用步骤需核对外部状态及真实授权后才可续跑。
- 验收：独立进程 SIGKILL 后，无需用户反复发送继续，自动恢复安全步骤并持续执行到验收通过；伪造成功、测试失败、缺失证据时不能 accepted；已完成副作用不重复执行；需要确认的副作用停在可见等待态。

## 5. P1：体验、性能与可靠性

| 编号 | 问题与证据 | 修改要求与验收 |
|---|---|---|
| P1-01 | `runtime/event-bridge.ts` 先发完整 Part，再回放 Delta；`global-sync/event-reducer.ts` 按后缀去重后追加，存在重复文本风险；只监听 committed，并非实时 | 接入真正实时事件；为 Part 建立稳定身份、序号、去重与完成状态；完成快照与增量不得双算；UI reducer 与 renderer 测试验证正常、断线、重复事件、工具状态及重启 |
| P1-02 | `httpapi/handlers/session.ts` 优先取全量数组，分页分支实际不可达；`session-view.ts` 每次读取前 100000 个事件再分页，Prompt 完成也全量读取 | 修复双栈分页一致性，持久化消息投影和游标，按本轮 receipt 获取结果；超长会话不截断，分页复杂度和内存开销受控 |
| P1-03 | `schedule/cron.ts` 月份跳转保留时分，可能错过指定月份首日触发；400 天搜索上限错误拒绝部分合法闰年 Cron | 重置月份跳转时分；采用正确且有界的 Cron 算法或成熟库；明确 IANA 时区及 DST、跨年、闰年策略；增加边界测试。例如 3 月末 20:00 后的 `0 9 1 4 *` 应匹配 4 月 1 日 09:00，现实现可能跳过本年该次触发，而不是返回 4 月 2 日 |
| P1-04 | `schedule/schedule.ts:213-232` 历史 innerJoin 任务表；删除任务后虽保留 run 行但无法查询；`worker.ts` stale 回收也依赖任务表 | Run 持久化 directory、任务名称快照、超时和运行时信息；删除任务后仍能查询历史，崩溃的孤儿运行可回收；迁移需保留已有 run 数据（不得无条件 DROP 有数据的表） |
| P1-05 | `schedule/worker.ts` claim 事务重新读取状态，但未重新验证 fresh.next_run_at 是否仍到期；多 Worker 持有旧 due 快照时可能重复领取 | 事务内检查最新 due 条件、occurrence 唯一键与租约，定义暂停/删除/立即执行竞态；明确 App 运行时未打开 Workspace 的调度策略，验证两进程竞争、睡眠唤醒和重启 |
| P1-06 | `profile.ts` 与 Agent preset allowlist 为静态快照；新增 Agent 只能检测漂移 | 支持安全动态更新，或提供经产品确认的可见重启机制，不中断在途任务；新增/编辑/删除 Agent 后验证可选项与实际 persona 一致 |
| P1-07 | Studio 媒体同步仅覆盖有限范围图片，非图片附件可能退化为文本占位；真实视频、资产库与无限画布 E2E 缺失 | 附件不可用时明确报错或可见降级；保留图片、视频、文档及产物元数据，防止同名覆盖；验证生成、保存、预览、恢复、分享链路与性能 |
| P1-08 | Bridge token 使用 Math.random；部分 Benchmark/委派脚本临时凭据清理边界需复核；安全审查仍存在未完成项 | 使用密码学安全随机数，最小权限与凭据清理覆盖初始化失败；补遥测、供应链、日志脱敏与导出测试，完成安全复评 |
| P1-09 | 正式 macOS x64 安装包未验收；开发环境 Electron 冒烟不能替代真实安装 | 随包 Node/DSH/插件资源、签名/公证、安装、升级、卸载、回滚均通过；签名凭据缺失时如实阻塞，不伪造通过 |
| P1-10 | 第四轮回归作废、第五轮结果未见；UI E2E、60 项 Benchmark、8h 长稳和真实负载仍缺 | 固定工具链、独立缓存与工作目录；最新代码重跑回归；完成发布矩阵和性能对比；不得把旧底座测试通过认作 DSH 产品验证 |
| P1-11 | 任务书、进度、风险与验收文档混用历史状态与当前状态 | 为每次测试标注 commit、日期、环境、场景、原始日志、退出码和有效性；保留历史，不用旧结论覆盖最新风险；明确不同 Benchmark 场景的统计口径 |

说明：正式安装包、真实产品流式输出及关键验收项虽归入 P1 工作包，仍是正式发布的必过门槛；不能因编号为 P1 而放行。

## 6. 质量证据复核

以下是仓库报告中的历史记录，非本次评审独立执行结果：

| 项目 | 已有记录 | 本轮评审判断 |
|---|---|---|
| Runtime 专项 | 111 pass / 8 skip / 0 fail，420 断言 | 有价值，但需核对 skip 和实际运行后端，并在最终 HEAD 复验 |
| Server 专项 | 257 用例 / 12 fail；报告称 dev 同口径 16 fail | 有既有失败基线，不能直接等同全部通过；区分基线失败和新增失败 |
| 根构建 | 9/9 | 历史构建成功，不是正式安装包验收 |
| 第三轮分块回归 | 141 → 141 次失败；新增项单独复跑通过 | 可参考；需保留同口径报告和不稳定项证据 |
| 第四轮分块回归 | R-49：共享 Bun 缓存损坏，整轮作废 | 不计为通过或代码回归证据 |
| 第五轮分块回归 | 改用私有 Bun 二进制 | 最新完整结果未见，不计完成 |
| 20 分钟 soak | 7200 turn / 0 失败 / 48 次重启 | stub provider 测试记录，不代替真实负载 8h 长稳 |
| 真实 provider | text 场景 5 轮，TTFT p50 1415ms / p95 2420ms；toolMs null | 小样本基线，无法推导完整产品性能 |
| 修复后 tool Benchmark | 2 次工具调用，toolMs p50 2022ms | 与 text 场景不是同一次测量，应分别标注，不视为矛盾 |
| 真实 Provider 委派 | 报告记录子会话创建、23 presets / 0 broken | 已有正向证据；仍需明确实际选中 preset、真实任务产出和验证结果 |
| Electron 冒烟 | 开发模式 3/3；随包模式报资源缺失 | 正式安装包、UI E2E 未通过验收 |
| 8h soak | 最新文档提及曾同时运行 | 无完整结果，不计为完成 |
| 最新提交 CI | 上一源码审查基准未取得 Push Runs / Commit Status | 最新 HEAD 的 CI 尚未独立核实，不能宣称绿色 |

参考：[PHASE9_REPORT.md](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/docs/goal/deepseek-harness-migration/PHASE9_REPORT.md)、[RELEASE_CHECKLIST.md](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md)、[RISK_REGISTER.md](https://github.com/MyHeavenDyf/UXAI/blob/bc4c60a1ccf065862cc299b3a492518c071917c8/docs/goal/deepseek-harness-migration/RISK_REGISTER.md)。

## 7. 下一轮长程整改计划

以最终交付为 Goal：**在 macOS x64 干净环境下，DSH 作为 OctoAgent 默认 Agent Runtime，完整承接现有产品功能、权限和数据生命周期，且通过真实用户链路与质量门禁。**

| 工作包 | 优先处理内容 | 退出条件 |
|---|---|---|
| WP-A 统一运行时入口 | P0-01、02、05 | 默认启动、可信 Workspace、显式 backend 路由和失败语义通过 |
| WP-B Chat / Session 完整链路 | P0-03、04；P1-01、02 | 新建到推理、实时消息、历史、分享及常用会话操作通过 |
| WP-C 安全与数据 | P0-06、07；P1-08 | 审批、权限、删除、脱敏、迁移/回滚通过 |
| WP-D 专业工作流 | P0-08；P1-03 至 07 | Studio、Design、Insight、定时任务、附件、多 Agent 全链路可追溯 DSH |
| WP-E Goal 可靠执行 | P0-09 | 跨进程自主续跑、独立验收、失败修复和副作用安全通过 |
| WP-F 发布验收 | P1-09 至 11 | 最新 HEAD 全量有效证据、正式包、Benchmark、长稳、风险签署齐备 |

WP-A 是架构前置；WP-B/C 可在统一契约明确后并行；WP-D/E 依赖前述上下文与权限语义；WP-F 必须对最终候选提交执行。测试、文档和故障修复贯穿所有工作包，而不是只在最后阶段开展。

### 7.1 执行规则

- 自主维护任务清单、依赖、Checkpoint、验收条件和失败修复记录；不以提交代码作为任务结束标志。
- 每个问题记录：编号、复现步骤、代码路径、修复提交、正反测试、实际运行 backend、结果与遗留风险。
- 新增测试先覆盖缺陷，再修复；禁止通过关闭校验、删除测试、缩小覆盖范围等方式伪造完成。
- 已知环境阻塞需隔离并记录，不影响可独立推进的其他任务；不得将未执行测试标记通过。
- 每次有效测试锁定 commit 与工具链，使用独立 Bun 二进制及隔离缓存；报告保留可复查原始结果。
- 对于 DSH 不具备原生能力的功能，优先 Adapter/产品层补齐；确需改变用户可见语义时记录并获得产品确认。
- 不引入新会话静默回退；不改写历史；按已有分支策略持续演进。

## 8. 下一轮验收清单（未勾选表示需独立复验）

### 8.1 默认 Runtime 与产品链路

- [ ] 干净 macOS x64 安装环境无需手工配置 DSH/Node 环境变量即可启动并对话。
- [ ] 双 Workspace 并发隔离，模型、工具、MCP、Skill、Memory、子 Agent 上下文正确。
- [ ] 完整 Prompt 参数生效，真实模型及 Agent 可切换，执行 backend 可追溯。
- [ ] Chat 同步/异步、实时流式、取消、错误恢复及幂等提交通过。
- [ ] Session CRUD、Fork、分享/导出、历史分页及旧会话迁移通过。
- [ ] Studio/Design/Insight/无限画布、资产库、附件、多模态、语音输入真实工作流验收通过。
- [ ] 定时任务表单/对话创建、审批、触发、暂停、删除、历史、异常恢复通过。
- [ ] 默认 DSH 模式下所有新 Agent 执行入口不调用旧 Loop（显式兼容路径除外）。

### 8.2 安全及长程任务

- [ ] 审批/UI 用户问题、允许/拒绝/超时/重启等分支测试通过。
- [ ] 敏感数据脱敏、凭据安全、遥测、供应链、安全删除通过复评。
- [ ] 异常退出、附件引用、历史与新增数据回滚演练通过。
- [ ] 长程 Goal 自动恢复到最终验收通过，未验证任务不能 accepted。
- [ ] 副作用步骤不盲目重放；并发领取与多进程恢复无重复执行。

### 8.3 质量与正式交付

- [ ] 第五轮及后续最终候选提交回归有效，基线对比可复现，无新增未处置失败。
- [ ] DSH 默认模式专项和真实 provider 测试通过，skip 有说明及处置。
- [ ] Renderer / Electron UI E2E 完成，覆盖产品真实使用链路。
- [ ] 任务书 60 项 Benchmark 与新旧底座对比达到约定门槛（含压缩质量）。
- [ ] 真实负载、故障注入和 8 小时稳定性测试通过。
- [ ] macOS x64 正式包签名、公证、安装、升级、卸载、回滚验收通过。
- [ ] P0/P1 缺陷关闭，或按产品决策明确处理；不可接受的安全问题不得豁免。
- [ ] 发布、迁移、风险与测试报告与候选提交一致，产品负责人正式签署。

## 9. 最终评审结论

- 当前综合完成度：**69.2%**；核心技术验证已取得实质进展，但尚未完成完整产品迁移。
- 当前版本：适合继续开发联调及受控技术验证，不宜作为正式可交付版本。
- 下一轮首要目标：关闭 P0-01 至 P0-09，避免继续扩展功能导致两套 Agent Loop 长期并存。
- 发布条件：最终候选提交上所有必过门槛通过、有效证据齐备、产品授权明确。

**评审边界：** 本文基于 GitHub 指定提交的源码、增量对比、任务书与仓库测试报告进行静态评审，没有独立运行完整构建、真实模型、Electron UI 或安装包测试；部分问题为代码路径推导的可复现风险，需通过所列测试验证。权重、阶段百分比、工作包及优先级为评审建议，不是用户已经确认的官方指标。最新两次提交仅修改文档，因此此前源码发现仍适用于本轮 HEAD。本次没有修改仓库代码，也没有推送或发布。
