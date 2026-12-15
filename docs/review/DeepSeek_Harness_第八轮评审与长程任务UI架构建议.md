# DeepSeek Harness 第八轮评审与长程任务能力 / UI 架构建议

-   日期：2026-12-15
-   仓库：`MyHeavenDyf/UXAI`
-   分支：`exp/harness-base-switch`
-   最新
    HEAD：[`4f2f39a421955927b92b9ecb98969e46b6ffae50`](https://github.com/MyHeavenDyf/UXAI/commit/4f2f39a421955927b92b9ecb98969e46b6ffae50)
-   上轮 HEAD：`7cf3b8285d414fcee89c6de6482441d4fbae9c87`
-   本轮增量：5 commits，21 个文件，+1,410 / -192 行
-   **核心底座切换完成度：约 95%**
-   **长程任务后端：约 80%；产品 API/UI：约 15%**
-   **评审结论：核心迁移接近完成，但当前不建议直接合入，需先修复本轮
    P1。**

------------------------------------------------------------------------

## 一、结论摘要

本轮新增提交主要完成：

1.  无默认 model 时 `/session` 不再 500，首个 Prompt 可携带 UI
    选中的模型启动 DSH。
2.  过滤 runtime-context / skill-catalog / time-context
    注入消息，避免其显示成用户对话。
3.  打通 `agent/assistant-stream` 到产品事件总线的实时流式输出。
4.  补充模型选择启动路由和双 Provider 切换验证。
5.  增加 Pending Receipt messageId 对账机制。
6.  增加 100～50,000 turns 的恢复性能基准。
7.  Release Checklist 调整为"通过 / 豁免 / 发布前"三态。

进展真实有效，但代码复查发现三个 P1： - Pending Receipt 带 messageId
后可能被错误 TTL 清理。 - 对账只读取最前面的 100,000
条事件，长会话可能误判消息不存在。 - 同一个 Workspace 的 DSH Runtime
只注册启动时的 Provider，多会话并行使用不同 Provider 有问题。

另有 Fork Session 流式 Session ID、验收文档数据残留，以及 D-099
可信证据尚未实现等问题。

**95% 表示核心迁移实现进度，不代表当前版本可以无条件合入或正式发布。**

## 二、本轮提交与测试

### 2.1 提交摘要

  -----------------------------------------------------------------------
  提交                                内容
  ----------------------------------- -----------------------------------
  `4eb9627a`                          无默认 model 时列表降级、首个
                                      Prompt 按请求模型启动

  `4ad5aa29`                          补充无默认 model 的打包实测文档

  `9cec4a0b`                          隐藏 DSH 上下文注入消息

  `977598fe`                          实时流式、模型选择路由、Pending
                                      Receipt 对账

  `4f2f39a4`                          R-56 恢复基准、Receipt
                                      对账补充、D-099
                                      可信证据设计、发布清单整理
  -----------------------------------------------------------------------

### 2.2 最新测试证据

  项目                                                                      结果
  ------------------------------------ -----------------------------------------
  根构建                                                          9/9 successful
  opencode / app / desktop typecheck                                        通过
  Runtime 专项                                        170 pass / 8 skip / 0 fail
  Runtime 断言                                                               653
  历史迁移集成测试                                                        4 pass
  无默认模型启动测试                                                      2 pass
  上下文注入过滤测试                                                      3 pass
  Electron UI E2E                                                          12/12
  8 小时 Soak                                  77,790 turn / 0 失败 / 518 次重启
  分块回归                               3,549 用例 / 132 失败；基线 3,441 / 138

分块回归应表述为"未发现可归因于本分支的确定性新增失败"，不能写成 3,549
个用例全部通过。

本次读取到的 GitHub commit status 和 push workflow runs
均为空。上述证据主要来自分支提交的本地测试报告，不能称为本轮 GitHub CI
全绿。

### 2.3 验收文档残留

`TEST_REPORT.md`： - 顶部表格已更新为 170 pass / 8 skip。 - 汇总段仍保留
165/165。 - 文档状态仍称 8h soak 是唯一未闭环项，但 soak 已完成。 -
日期和 HEAD 仍指向旧验收批次。

`FINAL_ACCEPTANCE.md` 的验收 HEAD 也仍引用旧提交。

应统一更新
`FINAL_ACCEPTANCE.md`、`TEST_REPORT.md`、`RELEASE_CHECKLIST.md`、`RISK_REGISTER.md`、`PROGRESS.md`，并记录最新
HEAD。

------------------------------------------------------------------------

## 三、本轮代码评审问题

### P1-A：Pending Receipt 的 TTL 清理条件错误

涉及： - `packages/opencode/src/runtime/submit-receipt.ts` -
`packages/opencode/src/runtime/adapter.ts` -
`packages/opencode/test/runtime/submit-receipt.test.ts`

`markQueued()` 保存：

``` ts
{ pending: true, messageId: "msg_xxx" }
```

但 `prune()` 排除的是固定 JSON：

``` ts
{ pending: true }
```

两者字符串不相等。因此，带 messageId 的 pending 记录超过 10
分钟后，可能在下一次 `begin()` 调用时被清理。同一个幂等 Key
随后可能再次入队，产生重复执行风险。

**修复要求：** 1. 不要用 JSON 字符串相等判断业务状态。 2. 增加独立的
receipt status，例如 `pending / committed`。 3. TTL 只清理 committed。
4. 所有 pending（包括带 messageId 的 pending）必须 fail-closed。 5. 增加
`begin → markQueued → prune` 后记录仍存在的回归测试。

### P1-B：Pending Receipt 对账只读取前 100,000 条事件

涉及： - `packages/opencode/src/runtime/adapter.ts` -
`packages/opencode/src/runtime/control.ts` -
`packages/octo-runtime/index.js`

当前逻辑：

``` ts
this.control.events(sessionId, 0, 100_000)
```

这是从事件序列起点读取固定数量，不是读取最近的 100,000 条。

本轮恢复基准已证明：

     turns    事件数
  -------- ---------
    10,000    60,003
    25,000   150,003
    50,000   300,003

50,000 turns 时，最新 user/message 很可能已经超出前 100,000
条。此时对账找不到 messageId，又发现 Agent idle，就可能错误判定
retry，导致重复提交。

**修复要求：** 1. 优先利用 `session/state` 的 cursor 读取事件尾部。 2.
或增加按 messageId 查询的控制面接口。 3. 只有能够证明消息不存在，才允许
retry。 4. 读取不完整或状态不确定，必须返回 unknown 并保留 pending。 5.
增加 300,000+ events 长会话对账测试。

### P1-C：单 Workspace 多 Provider 并发切换不可靠

涉及： - `packages/opencode/src/runtime/service.ts` -
`packages/opencode/src/runtime/session-view.ts` -
`packages/octo-model-bridge/index.js`

Runtime 启动时设置：

``` ts
OCTO_MODEL_BRIDGE_PROVIDERS: provider
```

Model Bridge 只注册启动时的 Provider。

模型切换时又通过：

``` ts
listSessions().some(item => item.agentAvailable === true)
```

判断是否可以重启 Runtime。只要 Workspace 中任意会话活跃，就不重启。

场景： - Session A 正在使用 Provider A。 - Session B 选择 Provider B。 -
Session A 仍活跃，因此 Runtime 不重启。 - 当前 DSH Model Bridge 只注册了
Provider A。

因此不能保证 Session B 的请求正确执行。

**建议：** 一个 Workspace 的 DSH Runtime 启动时注册该 Workspace
已配置的全部 Provider；模型请求按 `provider + model + sessionId`
路由。不要为切换单个 Session 的模型而中断同 Workspace 其他活跃会话。

验收必须覆盖：Session A 使用 Provider A、Session B 使用 Provider
B，两者同时运行并验证实际请求落到各自 Provider。

### P2-A：Fork Session 实时流式使用了错误的 Session ID

涉及 `packages/opencode/src/runtime/event-bridge.ts`。

临时消息目前使用 `event.sessionId`。但 Fork 后 DSH Session ID 与产品
Session ID 不一定相同，临时流式消息可能发到错误 Session，直到最终
committed message 才恢复正确。

所有产品事件应统一使用 `mapping.octoSessionID`，包括： -
message.updated - message.part.updated - message.part.delta -
message.removed

增加 Fork Session 实时流式集成测试。

### P2-B：D-099 可信验证证据尚未实现

目前只有设计： - 受信任执行器生成 evidenceId。 - 绑定 stepId / fence /
command / exitCode。 - 高风险步骤强制 evidenceId。 - manual/external
需要人工签收。

不能在验收文档中标记为已完成。

------------------------------------------------------------------------

## 四、长程任务能力应该放在哪里

**建议：DSH 负责 Agent 执行和多 Agent 协作；OctoAgent
负责长程任务的持久化、状态机、恢复、验收和产品 UI。**

不建议把整个任务生命周期放进 DSH 自己的 Session、jobs 或 goal 内部状态。

当前已有的正确基础：

-   `packages/octo-task-bridge`：给 DSH 注册 `octo_plan_*` 工具。
-   `packages/opencode/src/runtime/task-bridge.ts`：DSH 与 Host 的内部
    loopback 桥接。
-   `packages/opencode/src/runtime/task-registry.ts`：持久化任务记录。
-   `packages/opencode/src/runtime/task-plan.ts`：依赖、Claim、Fence、Checkpoint、Milestone、Verification、Resume。
-   `packages/opencode/src/runtime/service.ts`：Runtime
    启动时恢复中断计划并自动继续。

但产品 UI 尚未接入这些任务数据。

### 4.1 职责划分

  ------------------------------------------------------------------------------------------
  模块                    负责内容                                   数据归属
  ----------------------- ------------------------------------------ -----------------------
  DSH Agent               理解目标、任务拆解、工具调用、Subagent     DSH 执行上下文
                          委派                                       

  DSH Task Bridge         将 DSH 的 `octo_plan_*` 工具调用转发给     协议适配
                          Host                                       

  Task Registry           Plan / Step / Checkpoint / Milestone /     OctoAgent SQLite
                          Verification                               

  Task Orchestrator       依赖、Claim、Fence、恢复、重试、取消       OctoAgent

  Task API                面向 UI 提供查询和控制接口                 OctoAgent HTTP API

  Agent Task UI           任务中心、进度、详情、人工确认、恢复入口   OctoAgent App
  ------------------------------------------------------------------------------------------

**DSH 是执行引擎，不是长程任务数据的唯一持有者。**

### 4.2 架构图

``` mermaid
flowchart TB
    U[用户目标]
    UI[Agent Task Center]
    CARD[当前会话 Task Plan Card]
    API[Product Task API + SSE]
    ORCH[Task Orchestrator]
    DB[(Task Registry / SQLite)]
    BRIDGE[DSH Task Bridge]
    PLUGIN[octo-task-bridge Plugin]
    DSH[DSH Agent Runtime]
    SUB[Subagent / Tools / MCP]
    VERIFY[可信验证与人工签收]

    U --> DSH
    DSH --> PLUGIN
    PLUGIN --> BRIDGE
    BRIDGE --> ORCH
    ORCH <--> DB
    DSH --> SUB
    SUB --> DSH
    ORCH --> VERIFY
    UI <--> API
    CARD <--> API
    API <--> ORCH
```

产品 UI 不应直接调用 `task-bridge.ts` 的 loopback 服务。Task Bridge 是
DSH 内部适配通道，UI 应通过 OctoAgent 正式 API 访问任务数据。

------------------------------------------------------------------------

## 五、具体代码目录建议

### 5.1 后端：先复用现有实现，不要推倒重写

当前已有：

``` text
packages/
├── octo-task-bridge/
│   └── index.js
└── opencode/src/runtime/
    ├── task-registry.ts
    ├── task-registry.sql.ts
    ├── task-plan.ts
    ├── task-bridge.ts
    └── service.ts
```

当前阶段保留这些文件，先完成 API 和 UI，不要为了目录整洁进行大规模迁移。

稳定后，如果要支持不同执行后端，可将与 DSH 无关的持久化和状态机抽取到：

``` text
packages/opencode/src/task/
├── task-registry.ts
├── task-registry.sql.ts
├── task-plan.ts
├── task-verification.ts
├── task-events.ts
└── task-query.ts
```

DSH 专属协议适配仍留在：

``` text
packages/opencode/src/runtime/task-bridge.ts
packages/octo-task-bridge/index.js
```

### 5.2 新增产品 API

建议新增：

``` text
packages/opencode/src/server/routes/instance/httpapi/
├── groups/agent-tasks.ts
└── handlers/agent-tasks.ts
```

建议接口：

  ----------------------------------------------------------------------------------------------------------
  方法                    接口                                           用途
  ----------------------- ---------------------------------------------- -----------------------------------
  GET                     `/agent-tasks`                                 任务列表，支持 Workspace / Session
                                                                         / Status 过滤

  GET                     `/agent-tasks/:planId`                         计划、步骤、Checkpoint、Milestone

  GET                     `/agent-tasks/:planId/events`                  任务状态事件

  POST                    `/agent-tasks/:planId/continue`                继续任务

  POST                    `/agent-tasks/:planId/cancel`                  取消任务并中止对应执行

  POST                    `/agent-tasks/:planId/steps/:stepId/force`     确认恢复副作用步骤

  POST                    `/agent-tasks/:planId/steps/:stepId/approve`   人工签收验证结果
  ----------------------------------------------------------------------------------------------------------

约束： 1. 检查 Workspace / Session 归属。 2. 不允许 UI 直接调用
`octo_plan_complete` 或伪造 Fence。 3. Claim / Complete / Fail 仍由 DSH
内部工具链执行。 4. UI 只发起用户级操作。 5. Continue / Cancel
必须有幂等保护。 6. 列表分页，不能每次读取整个 Registry。 7.
状态变化发布 Bus Event，通过 SSE 推送 UI。 8.
已完成和失败记录保留历史，不能使用文件传输任务的 3 秒自动清理。

建议事件： - `agent-task.plan.created` - `agent-task.plan.updated` -
`agent-task.step.updated` - `agent-task.milestone.created` -
`agent-task.attention-required` - `agent-task.plan.completed` -
`agent-task.plan.failed`

### 5.3 前端：独立于现有文件传输 TaskStore

现有：

``` text
packages/app/octoapp/
├── context/task.ts
└── components/task-list/
    ├── task-list.tsx
    ├── task-item.tsx
    └── task-center.css
```

这套代码是文件上传、下载、归档任务： - 状态是
`pending / in_progress / paused / completed / error / cancelled`。 -
使用模块级内存 Store。 - 完成和取消后 3 秒自动删除。 - 进度与
FileService 绑定。 - 没有跨进程任务恢复能力。

**不要把 DSH 长程任务直接塞进现有 `TaskItem` 或 `TaskStore`。**

新增：

``` text
packages/app/octoapp/
├── context/
│   └── agent-task.ts
└── components/
    └── agent-task-center/
        ├── index.ts
        ├── agent-task-center.tsx
        ├── agent-task-list.tsx
        ├── agent-task-item.tsx
        ├── agent-task-detail.tsx
        ├── agent-task-plan-card.tsx
        ├── agent-task-step.tsx
        └── agent-task-center.css
```

------------------------------------------------------------------------

## 六、UI 放置建议：全局任务中心 + 当前会话任务卡片

### 6.1 全局任务中心：Titlebar 右侧

`packages/app/octoapp/components/titlebar-simple.tsx` 目前挂载：

``` tsx
<TaskList />
<AvatarComponent />
```

建议将其升级为统一 Task Center 入口：

-   一个统一入口。
-   两个 Tab：`Agent 任务`、`文件传输`。
-   Agent 任务展示跨会话长程任务。
-   文件传输继续使用原来的 TaskStore。
-   两套 Store、API 和业务状态完全隔离。

示意：

``` text
┌──────────────────────────────┐
│ 任务中心                  ×  │
├──────────────┬───────────────┤
│  Agent 任务  │  文件传输     │
├──────────────┴───────────────┤
│ 正在执行                     │
│ ┌──────────────────────────┐ │
│ │ 迁移 OctoAgent 底座       │ │
│ │ 4 / 8 步完成        50%  │ │
│ │ ██████████░░░░░░         │ │
│ │ 正在执行：Runtime 验证   │ │
│ └──────────────────────────┘ │
│                              │
│ 等待人工确认                 │
│ ┌──────────────────────────┐ │
│ │ 发布外部资源             │ │
│ │ 副作用步骤恢复前需确认   │ │
│ │ [查看详情] [确认继续]    │ │
│ └──────────────────────────┘ │
│                              │
│ 最近完成                     │
└──────────────────────────────┘
```

### 6.2 当前会话：Task Plan Card

全局任务中心解决跨会话查看；当前会话还需要轻量任务卡片。

建议放在公共 Session 对话区域，不要只放在 Insight、Make 或 Studio
某一个模块。

卡片展示： - 任务标题和总体进度。 - 已完成 / 执行中 / 待执行步骤。 -
最近 Milestone。 - 最近失败原因。 - 查看完整任务入口。 - 取消任务入口。

点击后打开右侧详情面板，展示： - 完整步骤 DAG。 - Step
依赖、Agent、状态和尝试次数。 - Checkpoint、Milestone。 - Verification
证据。 - 副作用恢复确认。 - 最近任务事件。

### 6.3 状态与操作

后端 TaskStatus：

``` text
queued
running
succeeded
failed
cancelled
```

计划验收状态：

``` text
pending
accepted
rejected
partial
cancelled
```

还要展示 `resumeBlocked`： - queued +
resumeBlocked：等待人工确认后恢复。 - queued +
blocked：依赖步骤失败，暂不可执行。 - running：执行中。 -
failed：失败。 - accepted：全部步骤成功且验证通过。

**当前没有真正实现 Pause，不要在 UI 展示暂停按钮。**

当前 `TaskPlan.cancel()` 主要修改任务状态，没有自动中止正在执行的 DSH
Agent。提供取消操作前，必须将任务状态变更与对应 Session 中止打通，并处理
Cancel 与 Step Complete 的竞争。

### 6.4 Pending Receipt 状态也要进入 UI

D-098 已实现后端 queued / retry / unknown 判定，但 UI 恢复入口尚未完成。

建议展示： - 提交中。 - 已入队。 - 对账中。 - 状态未知，需要检查。 -
可以安全重试。

unknown 状态不能通过重复点击发送相同任务来绕过幂等保护。

------------------------------------------------------------------------

## 七、实施顺序与验收标准

### 阶段 A：先修复 P1

1.  Receipt 增加独立状态字段，修复 TTL。
2.  对账读取事件尾部，不再固定扫描前 100,000 条。
3.  同一 Workspace 多 Provider 注册和并发执行。
4.  Fork Session 临时消息使用产品 Session ID。
5.  补充故障注入和长会话回归。

验收： - 同一幂等 Key 不会因 TTL 被重新执行。 - 300,000+ 事件下 Receipt
正确对账。 - 双 Provider 的两个 Session 可并行运行。 - Fork Session
实时流式正常。

### 阶段 B：建设 Product Task API

1.  查询 Plan 列表和详情。
2.  支持 Session / Workspace / Status 过滤。
3.  提供任务事件订阅。
4.  Continue / Cancel / Force / Manual Approval 接口。
5.  增加权限、幂等和 Workspace 隔离。
6.  任务列表分页。

验收：UI 不直接访问 DSH loopback；数据来自 Task Registry；Host
重启后任务状态一致。

### 阶段 C：全局 Agent Task Center

1.  新建 `context/agent-task.ts`。
2.  新建 `components/agent-task-center/`。
3.  Titlebar 接入统一任务中心。
4.  Agent 任务和文件传输任务分 Tab。
5.  实现状态分组、进度、历史和错误展示。
6.  订阅 SSE，必要时重新拉取 API。

验收： - 创建任务后全局任务中心出现任务。 - 切换页面、Session
不影响任务列表。 - 重启客户端后仍能看到任务。 -
完成和失败记录不会被自动清理。 - 文件上传、下载、归档无回归。

### 阶段 D：当前会话 Task Plan UI

1.  公共 Session 区域增加 Plan Card。
2.  显示总体进度和最近 Milestone。
3.  右侧面板展示 Step DAG。
4.  展示 Checkpoint、失败原因和验证证据。
5.  副作用恢复必须人工确认。
6.  Pending Receipt / unknown 有明确 UI。

### 阶段 E：端到端验收

必须覆盖： 1. DSH 创建 10+ Step 长程任务。 2. 多 Agent / Subagent 执行。
3. Step 依赖按 DAG 顺序执行。 4. Host 进程被杀后恢复。 5.
客户端关闭后重新打开。 6. 副作用 Step 中断后等待人工确认。 7.
Verification 失败后进入修复。 8. 用户取消时真正中止 DSH 当前执行。 9.
两个 Workspace 同时执行不同长程任务。 10. 文件传输任务中心无回归。

------------------------------------------------------------------------

## 八、最终评审意见

### 8.1 完成度

  --------------------------------------------------------------------------------------------------
  范围                                         完成度 说明
  ---------------------- ---------------------------- ----------------------------------------------
  DSH 核心底座切换                                95% 主链路、打包、模型桥、会话、回滚基本完成

  长程任务持久化后端                              80% Registry、Plan、Checkpoint、Fence、恢复、DSH
                                                      Tools 已有

  长程任务 Product API                         约 15% 内部 Task Bridge 已有，正式 UI API
                                                      和事件订阅待建设

  长程任务 UI                                  约 15% 现有 TaskList 是文件传输 UI，不是 Agent
                                                      长程任务 UI

  长程任务端到端产品化                    约 60%～65% 后端较完整，产品可见性和用户控制能力不足
  --------------------------------------------------------------------------------------------------

### 8.2 是否可以合入

**当前不建议直接合入。**

阻塞项： - P1-A Receipt TTL 清理错误。 - P1-B Receipt 对账只读取前
100,000 条事件。 - P1-C 多 Provider 并发切换。

建议处理： - Fork Session 流式 Session ID。 - D-099 可信验证证据实现。 -
验收文档 HEAD / 测试汇总同步。

### 8.3 最终架构建议

不要推翻已经完成的 DSH Task Bridge 和 TaskPlan。

下一步应该是： 1. 保留 DSH 作为 Agent 执行引擎。 2. 保留 OctoAgent Task
Registry 作为长程任务持久化数据源。 3. 增加正式 Product Task API + SSE。
4. 在 `packages/app/octoapp` 新增独立 Agent Task Center。 5. 在公共
Session 对话区域增加 Task Plan Card。 6. 现有文件传输 TaskStore
继续独立运行。 7. 将高风险 Verification 和 Pending Receipt 恢复状态纳入
UI。

**核心底座切换按 95% 评估；长程任务 UI
作为独立产品化工作包，不要把文件传输 TaskStore 与 DSH TaskPlan
混在一起。**

------------------------------------------------------------------------

## 九、代码参考

### 本轮提交

-   [最新
    HEAD](https://github.com/MyHeavenDyf/UXAI/commit/4f2f39a421955927b92b9ecb98969e46b6ffae50)
-   [上轮
    HEAD](https://github.com/MyHeavenDyf/UXAI/commit/7cf3b8285d414fcee89c6de6482441d4fbae9c87)
-   [本轮 5
    个提交比较](https://github.com/MyHeavenDyf/UXAI/compare/7cf3b8285d414fcee89c6de6482441d4fbae9c87...4f2f39a421955927b92b9ecb98969e46b6ffae50)

### 长程任务后端

-   [Task
    Registry](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-registry.ts)
-   [Task
    Plan](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-plan.ts)
-   [Task
    Bridge](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-bridge.ts)
-   [DSH Task
    Plugin](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/octo-task-bridge/index.js)

### 重点修复代码

-   [Submit
    Receipt](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/submit-receipt.ts)
-   [Runtime
    Adapter](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/adapter.ts)
-   [Runtime
    Service](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/service.ts)
-   [Runtime Session
    View](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/session-view.ts)
-   [Runtime Event
    Bridge](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/event-bridge.ts)

### 现有文件传输 UI（不要直接复用其 Store）

-   [TaskList](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/app/octoapp/components/task-list/task-list.tsx)
-   [TaskStore](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/app/octoapp/context/task.ts)
-   [TitlebarSimple](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/app/octoapp/components/titlebar-simple.tsx)
