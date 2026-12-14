# 第五轮代码评审

评审分支：`exp/harness-base-switch`\
HEAD：`5a95d6f2e15f3f675a6b367853510edf6a0148bd`\
综合完成度：约 78%。

## 结论

本轮比上轮有实质性进展，新增 15 个提交、49 个文件变更。多 Workspace
Runtime、审批接入、Schedule 迁移、Session
兼容操作、长程任务恢复和幂等提交均有推进。但仍有 P0
问题，不建议宣布最终交付。

## 完成度

  阶段                       权重   完成度           加权得分
  -------------------- ---------- -------- ------------------
  代码审计                     4%     100%               4.00
  DSH 技术验证                 6%      95%               5.70
  Runtime Adapter             10%      92%               9.20
  模型、工具与上下文          12%      82%               9.84
  Session、持久化             12%      80%               9.60
  Compaction、Memory           9%      85%               7.65
  Skill、MCP、安全            10%      78%               7.80
  多 Agent、长程任务          13%      80%              10.40
  Electron、产品接入          14%      65%               9.10
  测试与发布                  10%      45%               4.50
  **总计**               **100%**            **77.79% ≈ 78%**

本评分是评审估算，不是测试通过率。上轮约 69%，本轮提升约 9 个百分点。

## 一、本轮主要进展

1.  每个 Workspace 独立 DSH Runtime、Profile 和 Model / Tool / MCP /
    Agent / Task Bridge。
2.  桌面端默认 DSH，不再要求用户手动设置 `OPENCODE_RUNTIME=dsh`。
3.  DSH Approval 转发到产品 `Permission` 服务，复用原有审批 UI。
4.  Schedule 后台任务通过 `runBackgroundEntry()` 开始使用 DSH。
5.  Session Fork、Portable Export / Share、Revert、消息及 Part
    编辑删除增加适配。
6.  Task Plan 增加 Attempt Fence、崩溃恢复和自动续跑。
7.  修复同一 tool call 被重复映射并可能执行两次的问题。
8.  增加 Prompt Idempotency Key、并发合并和 Receipt 缓存。

## 二、P0 问题

### P0-01：Electron 没有形成 DSH / Node 随包资源闭环

涉及： - `packages/desktop/src/main/runtime-env.ts` -
`packages/desktop/src/main/server.ts` -
`packages/desktop/electron-builder.config.ts` -
`packages/opencode/script/build-node.ts`

`runtime-env.ts` 期望 `resourcesPath/dsh/lib/bin.js` 和
`resourcesPath/node/bin/node`。但 `electron-builder.config.ts` 的
`extraResources` 目前包含 runtime-plugins、skills、native 等，没有看到
DSH 本体和 Node 资源；`build-node.ts` 也只复制插件包。

资源缺失时 `resolveRuntimeEnv()` 返回 disabled；`server.ts` 只在 enabled
时合并运行时环境，并没有显式设置 `OPENCODE_RUNTIME=in-tree`。而
`runtimeMode()` 默认 DSH。因此干净桌面环境可能在首次执行时因 DSH Bin /
Home 缺失而失败。

**修改要求：** - 将 DSH 本体和独立 Node 24 放入固定的 `resourcesPath`
目录。 - 在 `extraResources` 中明确复制。 - 增加构建资源清单校验。 -
缺少资源时明确失败，或显式设置 in-tree 回退；禁止无提示的中间状态。

**验收：** 无额外环境变量时，桌面端可启动
DSH、完成真实模型请求和工具调用。

### P0-02：长程任务 Verification 可被绕过

涉及： - `packages/opencode/src/runtime/task-plan.ts` -
`packages/octo-task-bridge/index.js`

`PlanStepSpec.verify` 是可选字段，但 DSH 工具的 `stepSchema` 没有暴露
`verify`；`octo_plan_complete` 的 `verification`
也不是必填。`TaskPlan.complete()` 只在 `spec.verify === true`
时强制要求验证。

因此模型创建的步骤默认不要求验证，仍可直接把 Plan 标记为 accepted。

**修改要求：** - `stepSchema` 增加
verify，并为关键步骤设置默认强制验证。 - `octo_plan_complete`
对关键步骤要求 verification。 - Plan accepted
必须基于独立验证证据，而不是模型自述。 -
增加模型声称成功、实际测试失败的反例测试。

### P0-03：Schedule 的 Agent / Permission 语义没有完整迁移

涉及： - `packages/opencode/src/schedule/worker.ts` -
`packages/opencode/src/runtime/entry.ts` -
`packages/opencode/src/runtime/session-view.ts`

`row.agent` 只记录在产品 Session Mapping，DSH 顶层会话仍使用 Profile
默认 Agent；`row.permission` 的 headless deny 快照没有传递到 DSH。

**修改要求：** - 实现会话级 Agent Preset 选择。 - 将 Schedule Permission
转换为 DSH 安全策略。 - 无法等价时 fail closed。 - 增加不同 Agent、Deny
规则、无人值守执行的真实 E2E。

## 三、P1 问题

### P1-01：Session List / Info 仍使用错误 Workspace

`session-view.ts` 中 `listRuntimeSessionInfos()` 默认使用
`process.cwd()`；`getRuntimeSessionInfo()` 拿到 Mapping 后仍调用无
directory 的列表函数。新建会话已改用 `Instance.directory`，二者不一致。

**影响：** 非启动目录的会话可能不显示；详情、Rename、Revert、Portable
Export / Share 可能返回 undefined。

**修改：** 按 `RuntimeSessionMap.mapping.directory` 读取；Project Scope
使用 Instance Directory；Global Scope 汇总所有 Workspace Runtime。

### P1-02：消息分页仍然读取全量事件

`getRuntimeSessionMessages()` 仍调用
`control.events(sessionId, 0, 100_000)`；`pageRuntimeSessionMessages()`
在全量读取后才排序、切片。

**修改：** 改为真正的事件游标分页，移除 100,000 事件固定上限，并测试
100k 以上历史。

### P1-03：释放一个 Runtime 会取消其他 Workspace 的审批

`AgentRuntime.dispose()` 遍历全局 `Approvals.pending()`
并取消所有请求。释放 Workspace A 可能取消 Workspace B 的待审批操作。

**修改：** Approval 按 Runtime / Workspace 归属，dispose
只取消自身请求。

### P1-04：LRU 可能回收正在执行的 Turn

`RuntimeEntry` 没有 active turn / active request 计数；超过 Runtime
数量上限时会淘汰最久未使用项，不判断是否仍在执行。

**修改：** 活跃任务保护、Graceful Drain；所有 Runtime
都忙时排队或拒绝新启动，不能强制中断。

### P1-05：Attempt Fence 在工具 Schema 中仍可省略

`octo_plan_claim` 返回 Fence，但 Complete / Fail 的 `fence`
非必填；后端仅在传入时检查。

**修改：** Complete / Fail 强制要求 Fence，并考虑将 Claim 状态与 Fence
更新做成原子事务。

### P1-06：Auto Continue 可能因一次提交失败失去重试机会

`service.ts` 先 `markAutoContinued()`，再
`started.submit()`。如果提交失败，计划已经标记，后续重启不会再次提交。

**修改：** 使用 pending / submitted / failed 状态；只有拿到成功 Receipt
后才标记 submitted。

### P1-07：幂等提交只存在进程内

`submit-cache.ts` 使用 Map，TTL 10 分钟。Server 完全重启后缓存丢失。

**修改：** 将 Idempotency Key 与 Receipt 持久化；相同 Key 不同 Payload
应返回冲突。

### P1-08：Agent 顶层选择和 User Question 仍有缺口

Session Mapping 记录 Agent，但 DSH 顶层使用 Profile 默认
preset；`user-question/ask` 仍固定返回 cancelled。

**修改：** 实现会话级 Agent Preset；Question 接入现有
UI，或明确报不支持。

### P1-09：Session CRUD 仍未完整迁移

Session Delete、Archive、Pin、Reorder、Share
Preview、Shell、Init、Summarize、Todo、Children、Diff
等仍有不支持路径。Fork、Portable Share / Export 和 Overlay
适配不代表完整 CRUD 已完成。

**修改：** 建立双后端 API Capability Matrix，并保持 Hono / Effect
行为一致。

### P1-10：当前 HEAD 缺少完整回归证据

-   最新 HEAD 未取得 GitHub Actions Push Runs。
-   最新 HEAD 未取得 Commit Status。
-   `PHASE9_REPORT.md` 仍主要记录旧提交的 111 pass / 8 skip、9/9 build。
-   第四轮采纳分析仍记录旧 HEAD `e6da96091`。
-   最新提交记录的 typecheck / 专项测试不能代替整轮回归。

**修改：** 用私有 Bun 二进制完成第五轮分块回归，绑定
SHA、工具链、命令、退出码、JUnit 和日志路径；同步所有进度文档。

## 四、测试证据

仓库历史报告记录： - 根构建：9/9。 - Runtime：111 pass / 8 skip / 0
fail。 - Server：257 用例 / 12 fail，报告称与基线一致。 - 20 分钟
Soak：7,200 turn / 0 失败 / 48 次 Runtime 重启。 - RSS 峰值约 491 MB。 -
Provider Benchmark：5 轮，TTFT P50 约 1,415 ms / P95 约 2,420 ms。 -
真实 Provider Agent 委派通过。 - Electron 主进程冒烟：3/3。

这些是历史证据，不能自动视为当前 HEAD 结果。

新代码的专项测试覆盖 Runtime Env、Approval、Multi
Workspace、Overlay、Task Plan、Submit Cache 等，但仍缺当前 HEAD
完整构建和全量回归。

## 五、用户已确认的验收范围

-   仅 macOS x64；不要求 ARM64 / Windows 构建。
-   不要求正式安装包签名、公证、安装、升级、卸载和回滚验收。
-   不要求更大规模真实负载压力测试。
-   Studio 保留现有执行链，不要求迁移到 DSH。
-   接受 DSH Runtime 体积和已确认的 Compaction 差异。
-   当前分支独立演进，不合并到 `dev`；不允许 force push 或改写历史。

注意：不做正式安装包验收，不等于可以忽略 DSH / Node 的实际资源路径配置。

## 六、下一轮工作包

1.  **P0：桌面 Runtime 资源闭环**------补 DSH /
    Node、资源复制、缺失策略。
2.  **P0：长程任务验收**------Verification 默认强制、Fence
    必填、跨进程恢复与重试。
3.  **P0：后台任务语义**------Schedule Agent 和 Permission 真正映射到
    DSH。
4.  **P1：Workspace 会话路由**------修复 List / Info / Export / Share
    的目录路由。
5.  **P1：Runtime 生命周期**------审批隔离、活跃 Turn 保护、Graceful
    Drain。
6.  **P1：历史性能**------事件级分页，移除 100k 上限。
7.  **P1：幂等与恢复**------Receipt 持久化、Auto Continue 状态机。
8.  **P1：产品兼容**------补齐未迁移 Session API 或形成明确能力矩阵。
9.  **最终验收**------当前 HEAD 构建、分块回归、UI E2E、8 小时稳定性、60
    项 Benchmark 和报告更新。

## 七、最终结论

**本轮综合完成度约 78%，较上一轮提升约 9 个百分点。**

本轮已经完成多 Workspace Runtime、审批接入、Schedule 执行迁移、Session
部分兼容、长程任务恢复和幂等提交等重要工作。

但当前仍存在三个核心阻塞： 1. 桌面默认 DSH 的 DSH / Node
资源交付路径未闭环。 2. 长程任务 Verification 可被绕过。 3. Schedule 的
Agent / Permission 语义未完整迁移。

建议继续在 `exp/harness-base-switch`
上整改，不建议宣布最终交付。关闭全部 P0/P1 并在最新 HEAD
上完成必要回归后，再做最终验收。

## 八、参考代码与文档

-   [HEAD：5a95d6f2](https://github.com/MyHeavenDyf/UXAI/commit/5a95d6f2e15f3f675a6b367853510edf6a0148bd)
-   [本轮与上轮比较](https://github.com/MyHeavenDyf/UXAI/compare/bc4c60a1ccf065862cc299b3a492518c071917c8...5a95d6f2e15f3f675a6b367853510edf6a0148bd)
-   [Runtime
    Service](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/service.ts)
-   [Runtime Session
    View](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/session-view.ts)
-   [Runtime
    Approval](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/approval.ts)
-   [Runtime
    Overlay](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/overlay.ts)
-   [Runtime
    Portable](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/portable.ts)
-   [Task
    Plan](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-plan.ts)
-   [Task Bridge
    Plugin](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/octo-task-bridge/index.js)
-   [Desktop Runtime
    Env](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/src/main/runtime-env.ts)
-   [Electron Builder
    Config](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/electron-builder.config.ts)
-   [Phase 9
    Report](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/PHASE9_REPORT.md)
-   [Risk
    Register](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RISK_REGISTER.md)
-   [Decision
    Log](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/DECISIONS.md)
