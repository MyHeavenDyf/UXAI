# M11-C-6 / M10-H 用量统计与全局任务中心（DONE）

- 日期：2026-12-21（第二百七十二批）
- 状态：**DONE（第三百六十三批）** — H-1 用量/耗时/任务统计/模型目录价格 Cost/Reasoning/恢复模型切换追溯、H-2 三层任务中心/搜索筛选排序/批量/历史/统一处置与 AT-11 均已完成。
- 代码：`583871be7`（用量首片）、`e8d3ee8dc`（usage 读取使用 DSH session id）、`079acf850`（按 Goal/Agent 聚合家族用量）、`7ca7e65e2`（任务成功/重试/验收与验证汇总）、`350e00ad5`（项目任务中心首片）、`d1f1dddaa`（Inspector 模型请求/切换追溯）、`7e1b7722d`（项目任务中心 active/history 范围）、`d319815e7`（项目任务中心批量暂停/取消）、`6a970d7c1`（启动/运行/等待耗时拆分）、`52e2a557d`（Inspector 计划恢复/步骤状态证据）、`ee96ea4c4`（provider 上报的 reasoning tokens）、`a45e557e8`（session summary 持久 Goal 读取）、`87d485aa5`（项目任务中心按需 Goal 总览）、`f9d00ae10`（家族 Reasoning 汇总）、`9a4db0da0`（全局 Goal 读取）、`d3428ded1`（session-list projections Goal 读取修复）、`5e8d57dfe`（模型目录价格 Cost）、`6f23ee113`（Agent 层耗时汇总）
- 范围：`packages/app/octoapp/components/agent-task-center/{agent-usage,agent-instances-entry}.tsx`、`utils/runtime-composition.ts`、`text.ts`、`i18n/{en,zh}.ts`

## 已完成（首片）

- `RuntimeComposition.usage()` 读取真实 `/experimental/runtime/session/:id/usage`。
- `AgentUsage` 展示：
  - token：Input（uncached）、Output、Cache read、Cache write；
  - 会话耗时：turns、steps、LLM 时间、工具时间、TTFT（平均值）、decode tokens；
  - Reasoning 与 Cost：DSH `tokenUsage` projection 未提供，显示「未知」，不推算。
- titlebar 工作台新增 **Usage** tab，与 Inspector/Timeline/DAG/Deliverables 并列；读取选中 Agent 会话的 usage 与 `sessionStats` projection。
- 加载/错误/空态不伪造用量。
- 家族用量聚合：读取同一 Agent 家族每个实例的 usage/stats，按 Goal 与 Agent 分组汇总 token（input/output/cache read/cache write）与耗时（turns/steps/LLM/tool/TTFT/decode）；任一成员缺少 usage 或 stats 时，对应合计显示「未知」，不把已知值当成完整总量。
- 任务/验收汇总：从真实计划统计 succeeded/failed、步骤重试（attempts 超过首次的部分）、计划 acceptance（accepted/decided）、步骤验证通过率（passed/verified）；无决定时显示「未知」，不推算。
- 完成计划 GUI 走查（C-7 报告）：Usage Tasks 显示 Plans 1、Succeeded 3、Failed 0、Retries 0、Acceptance 1/1、100%、Verified 0/0；工作台 tab 内容滚动修复后可在 469px 窗口访问。
- H-2 项目任务中心首片：titlebar 入口读取项目全部真实计划；支持标题/计划 ID 搜索、acceptance 筛选、最新/失败最多/待处理优先排序；汇总任务数、待验收、失败步骤、阻塞步骤；计划行显示 acceptance 与真实状态计数；加载/错误/空态显式。
- H-2 GUI 走查（C-7 报告）：titlebar Project tasks 入口显示真实计划、汇总与状态计数；搜索无匹配时隐藏计划并显示 no-match，搜索 AT07 恢复显示。
- 模型切换追溯首片：Inspector 按真实 `request/header` 事件列出 provider/model 请求序列并标记相邻切换（`d1f1dddaa`）。
- 耗时拆首片：startup = 实例 startedAt → 首 trace 事件；run = sessionStats LLM+工具耗时；wait = 实例墙钟 - startup - run；缺少任一输入显示未知；Usage tab 展示 startup/run/wait/total（`6a970d7c1`）。
- 恢复/重试证据首片：Inspector 计划段显示 phase、recoveryEpoch、autoContinue、waiting、blocked；步骤显示真实 state、resumeBlocked、effectOutcome（`52e2a557d`）。
- Reasoning 首片：从真实 per-assistant trace attempt usage 汇总 `reasoningTokens`；provider 未上报时保持 Unknown，不估算；当前选中 Agent 的 Usage 显示真实值（`ee96ea4c4`）。
- 家族 Reasoning：family usage 为每个实例读取 trace，汇总真实 reasoning；任一成员缺少 reasoning 时该 Goal/Agent 汇总的 Reasoning 显示 Unknown（`f9d00ae10`）。
- Goal 数据前置：AgentInstanceFacts 先读取 session summary 的持久 goal（objective/phase），缺失仍为空；live projection 仍可覆盖（`a45e557e8`）。
- Goal 总览首片：项目任务中心提供 Goals 开关，按需读取当前项目的 Agent Instance goals（最多 20 个计划 session family，按 instance id 去重），按 objective/phase 聚合，缺失为空并显示 loading/error/empty；覆盖当前项目范围（`87d485aa5`）。
- 全局 Goal 读取：新增 Hono/Effect HttpApi 双栈 `/experimental/runtime/goals`，从已映射 DSH session 的持久 goal 一次性返回；项目任务中心 Goals 改用该全局集合，移除 20 个计划 session 上限并改标签为 Global goals/Global Goal overview（`9a4db0da0`）。
- Goal 读取修复：真实 DSH 的 goal 位于 `summary.projections.values.goal`（外层 `goal`），并不在 summary 顶层；AgentInstanceFacts 与 live enrichment 均按真实形状读取并兼容旧形状（`d3428ded1`）。
- 项目任务中心 active/history 范围：all/active/history 按真实 acceptance 与 cancelled phase 过滤；汇总随范围变化；与搜索/acceptance 筛选/排序组合使用。
- 项目任务中心批量操作首片：计划勾选 + 已选计数；Pause/Cancel 调用真实 POST `/agent-tasks/:planId/pause|cancel`（带 workspace directory）；执行中禁用，成功后清空选择并刷新，失败显示错误。
- 批量操作 GUI 走查（C-7 报告）：选中 AT07 delivery plan 点 Pause，选中计数归零、无错误，服务端 phase=paused；选中 AT07 completed plan 点 Cancel，选中计数归零、无错误，服务端 acceptance=cancelled、phase=cancelled。

## 验证

- app typecheck：**exit 0**。
- `agent-usage.test.tsx` + `agent-instances-entry.test.tsx`：**9 pass / 0 fail / 76 expect**；Inspector 恢复字段合入后 inspector+entry 为 **6 pass / 0 fail / 75 expect**；Reasoning 合入后 runtime-composition+usage 为 **12 pass / 0 fail / 56 expect**；家族 Reasoning 合入后 agent-usage 为 **6 pass / 0 fail / 39 expect**；Goal summary 合入后 opencode typecheck 0、agent-instance **14 pass / 0 fail / 66 expect**；Goal overview 合入后 global-task-center 为 **5 pass / 0 fail / 30 expect**；全局 Goal 合入后 opencode typecheck 0、runtime gate **2 pass / 0 fail / 15 skip**；projection Goal 修复后 agent-instance **15 pass / 0 fail / 67 expect**。
- `global-task-center.test.tsx`：**4 pass / 0 fail / 25 expect**。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1255 expect**。
- 真实 DSH `/usage` 路由测试（两栈）：0.3 **1 pass / 0 fail / 10 expect**、0.2.2 **1 pass / 0 fail / 10 expect**；完整 gate **15 pass / 0 fail**（205 expect）。
- app 全量（家族 Reasoning）：**2132 pass / 278 fail / 3 errors**（2410 tests / 232 files，10583 expect；已知 278 fail/3 errors 不变，新增 2 条用量测试通过；主工作树含外部并发 app 改动）。

## GUI 走查

- 真实 DSH 完成计划（titlebar Usage）：Input/Output/Cache 0、Reasoning/Cost Unknown、Goal Unknown；Timing Startup 1 ms，Run/Wait/Total Unknown（该会话没有 sessionStats/finishedAt，未编造）；见 `evidence/m11-c7-gui/walkthrough.txt` §8 与 `m11c-usage-timing.png`。

## GUI 失败/阻塞

- 真实 DSH 阻塞计划：Inspector 显示计划 phase running、autoContinue submitted、步骤 failed 1/1 与 lastError；恢复字段在真实失败路径可见；见 `evidence/m11-c7-gui/walkthrough.txt` §10。

## GUI 重启持久化走查

- 后端停止/重启前后，`/agent-tasks?directory=/tmp/octo-at07/workspace` 均返回 6 个计划，计划 ID/标题/acceptance/phase 完全一致（diff exit 0）。
- 重启后 GUI Project tasks 仍显示 6 个任务，pending acceptance 3、failed 1、blocked steps 1，列表与计数不变。
- 见 `evidence/m11-c7-gui/walkthrough.txt` §13、`m11c-restart-after.png` 与 `m11c-restart-tasks-{before,after}.txt`。
- 跨项目切换与全局 Goal 总览仍未验证；AT-11 仍不完整。

## GUI 全局 Goal 走查

- 用 mock-model 的真实 DSH `create_goal` 创建 `Verify global Goal overview`（phase blocked/round-limit）；修复 `summary.projections.values.goal` 读取后，`/experimental/runtime/goals` 返回该 mapped goal。
- GUI Project tasks -> Global goals 显示 `Global Goal overview` 与真实行 `Verify global Goal overview · blocked · 1 instances`；无 error/empty。
- 见 `evidence/m11-c7-gui/walkthrough.txt` §16 与 `m11c-global-goals.png`。
- 跨项目切换、完整 AT-11 重启路径仍未验证。
- 费用：优先使用 model catalog 的 input/output/cache 价格（含 >200k 档）计算 selected 与按 Goal/Agent 汇总的 Cost；缺 model/价格时保持 Unknown，任一成员缺失则汇总 Unknown（`5e8d57dfe`）。这是模型目录价格口径，不是 provider 实际账单折扣。
- 项目作用域：将持久选择切到 workspace-b 后，Project Task Center 只显示该 workspace 的 1 个计划（`AT07 preview plan`），不显示 workspace-A 的 6 个计划；全局 Goal 2 instances 另见 walkthrough §18（第三百五十二批，无代码）。
- 待处置聚合首片：Project Task Center 汇总 await_disposition 步骤数（与 failed/blocked 并列）；同步 submit-receipt 的 needs-operator 现也聚合显示，并可在 Task Center 直接重试（复用同 idempotency）或放弃（`3ecc929fc`、`8dee7e46f`、`01768612e`）；计划侧副作用处置动作仍在 plan card/dock 内部。
- 跨工作区全局 Goal 数据（第三百二十七批）：DSH home 中两个 workspace 的 Goal 均被 `/experimental/runtime/goals` 返回；GUI Global Goal overview 显示 `Verify global Goal overview · blocked · 2 instances`，当前项目任务列表仍只显示当前 workspace 的 6 个任务。见 `m11c-global-goals-cross-project.png` 与 walkthrough §18。

## 完成判定（第三百六十三批）

- **H-1 用量与耗时**：真实 DSH token usage（Input/Output/Cached/Reasoning）、模型目录价格 Cost、启动/运行/等待耗时、TTFT/LLM/工具耗时、任务成功/失败/重试、验收通过与步骤验证通过率、按 Goal 与 Agent 双层汇总、缺失 usage/耗时/价格显示 Unknown、模型请求/切换追溯、恢复/状态证据均已实现；Attempt 历史与模型切换可追溯。Cost 为模型目录价格口径，未验证 provider 实际账单折扣（真实 provider/AT-24 按用户范围不做）。
- **H-2 全局任务中心**：当前会话 Dock、当前项目 Task Center、全局 Goal 总览三层已实现；搜索/acceptance 筛选/排序/active-history、失败与待验收/阻塞聚合、needs-operator 与 awaiting_disposition 统一处置、批量 Pause/Cancel、重复点击互斥均已实现；当前项目任务按 directory 作用域读取。
- **AT-11**：达成。GUI 证据：真实会话 token 70103/1176/54784/0、Reasoning 632、Cost $0.000000、Goal/Agent 家族与耗时（walkthrough §24）；项目选择器实际打开 Local folder 列表选中 workspace 并 Confirm 后 Task Center 显示 7 个任务（§25）；workspace-b 只显示 1 个任务（§23）；后端重启前后计划一致（§13）；跨工作区 Global Goal 2 instances（§18）。未知值不伪造，缺失时不显示猜测值。
- 四视图完整布局仍属 M11-C-4（BLOCKED）；C-6 本身没有未完成 DoD。
- 模型目录 Cost 的真实 provider 账单折扣、真实 provider/AT-24 不在本次范围；不宣称 provider 实际计费验证。
