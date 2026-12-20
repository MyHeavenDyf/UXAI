# M11-C-7 工作台验收（BLOCKED：C-4/AT-07 Dock）

- 日期：2026-12-21（第二百七十五批起；第三百一十五批更新 AT-09）
- 状态：**BLOCKED** — 真实 DSH 0.3 GUI 已走查 Inspector/Timeline/DAG/Deliverables/Usage；AT-09/AT-10/AT-11 均已达成；C-5/C-6 已 DONE；剩余 C-4 完整四视图（BLOCKED）、AT-07 Dock `hasDelegation`（BLOCKED）、真实长会话/大规模 GUI 性能与最终 SHA 验收（未执行）。
- 代码：`2372442f4`（workspace directory 修复）、`b4f252058`（tab 内容滚动）；UI 首片见 `fd2bf5ff1`、`c6d4d62fe`、`bdb9a0508`、`f95492077`、`3937d32fb`、`4b766469c`、`079acf850` 等
- 证据：`m11/evidence/m11-c7-gui/walkthrough.txt` 与同目录截图

## 已验证（真实 DSH）

- 4 Agent 家族会话（`ses_d6b4ab2f8ffeuGMu4C327eEzqq`）：
  - titlebar Agent topology 显示 4 个实例并打开；
  - Inspector 显示真实 model/status；
  - Timeline 读取真实 DSH 事件（本会话 42 条，首屏 `loadMore=false`）；
  - 无计划时 DAG/Deliverables 显式空态；
  - Usage 读取真实 `/usage`（tokenUsage projection）与 `sessionStats`。
- 计划会话（`ses_d6b4701e2ffefGRAqG8cZs4TtE`）：
  - 通过 `octo_plan_create` 创建 `AT07 delivery plan`（research → build → review）；
  - Inspector 显示计划与 acceptance；
  - DAG 显示真实节点与依赖边；
  - Deliverables 显示计划步骤；queued 且无 result/verification 的步骤显示「No deliverables」；
  - Usage 显示真实家族用量。
- 项目任务中心（H-2 首片，同上计划会话）：
  - titlebar `Project tasks` 入口显示 `AT07 delivery plan`、`Tasks 1 · Pending acceptance 1`、`Failed steps 0 · Blocked steps 0`；
  - 搜索不存在的标题显示 no-match，搜索 `AT07` 恢复计划；acceptance 筛选与排序控件可见。
- 完成计划（`ses_d6b2fa3a5ffefrVwXQDczozNAJ`，mock provider 驱动 create/claim/complete，步骤 verify:false）：计划 acceptance accepted、3/3 succeeded；Deliverables 显示 accepted 与 dist/research.md、dist/build.md、dist/review.md；Usage Tasks 显示 Plans 1、Succeeded 3、Acceptance 1/1、100%、Verified 0/0；无 verification verdict/人工签收验证。
- 环境：app `:4444`、backend `:4096`、真实 DSH 0.3、AT-07 mock provider `:9999`（只提供 model 响应）、Chrome CDP `:9222`；未触碰受保护的外部 app 文件。
- 走查发现 469px 高窗口下 Usage Tasks 在折叠区外；`b4f252058` 将 tab 内容放入 50vh 滚动容器（Inspector 取消内层 max-height）；复测 scrollHeight 613/clientHeight 235，Tasks 可达。
- 人工签收 GUI（同一完成计划会话）：初始 3 个签收按钮；点击 Research 后 POST approve 成功，Research 显示 `Acceptance passed · manual`、`Signed off in workbench`、`Signed by local-operator:blue-zone-mac`，按钮数 3→2，无错误。
- 签收表单 GUI（同会话）：Build 填写 `build sign-off note` 后 Confirm -> passed/manual，按钮 2→1；Review 填写 `review rejected` 后 Reject -> failed/manual，按钮 1→0，无错误。
- 阻塞计划 DAG/Inspector GUI：research failed 1/1、build blocked、review queued；DAG 显示 Failure impact 2: build, review / Failure impact 1: review、Blocked、lastError；Inspect 切到 Inspector 显示 phase/autoContinue/state/lastError 与真实 turns/tools；AT-09 有失败路径证据。
- AT-09 核心路径 GUI（第三百一十五批）：DAG 的 blocked build 可 Inspect 其失败依赖 research 的 Agent；Inspector 显示 Research failed、Attempts 1/1、State failed、lastError、2 个真实 turn 与 `octo_plan_create`/`octo_plan_claim`/`octo_plan_fail` 工具调用；返回 DAG（List）后 build 仍带选中标记。见 §14 与 `m11c-at09-{blocked-inspector,inspector,selected-list}.png`。
- HTML/图片预览 GUI（预览计划 task_mxwa0pvc_5c9a6ae8）：2 个预览按钮；HTML iframe srcdoc、图片 PNG data URL 均为真实文件内容，无错误。
- 结果文件下载缺失保护 GUI（同会话）：存在文件下载 31 字节；删除后显示 `file not found` 错误且无 0 字节下载；见 §11。
- 结果文件下载 GUI（同会话）：Deliverables 3 个下载按钮；缺失文件首次下载 0 字节无错误；写入真实 31 字节文件后下载得到 31 字节；登记 R-169。
- 静态 UI 检查首片（第三百一十六批）：Deliverables 可对 HTML 交付运行静态检查并按设计/功能/交互分类展示通过/未通过；当前仅单元/组件测试，未做 GUI 走查，也不是自动设计系统验收。
- 分层 DAG 与 Usage GUI（同会话）：DAG 3 节点/3 层/critical path 3，List 切换正常；Usage Startup 1 ms，Run/Wait/Total Unknown（无 stats/finishedAt，不编造）；Timeline 53 事件、0 时间戳产品事件；未触发失败/阻塞步骤（AT-09 仍未完成）。
- 项目任务中心批量操作 GUI：选中 AT07 delivery plan 点 Pause -> 选中归零、无错误、服务端 phase=paused；选中 AT07 completed plan 点 Cancel -> 选中归零、无错误、服务端 acceptance=cancelled、phase=cancelled。

## 走查发现并修复

- `/agent-tasks` 按 workspace `directory` 过滤；titlebar 之前只传 `sessionIDs`，非 server cwd 的工作区会得到空计划，导致 DAG/Deliverables 误显空态。
- 修复 `2372442f4`：从根 Agent 实例的 `cwd` 取 workspace directory，作为 `directory` query 传给 `/agent-tasks`；入口测试断言该参数。
- 修复后重新走查，计划节点、依赖边与 Deliverables 步骤出现。

## 尚未验证

- **AT-09 的 C-4 面**：关闭后保留滚动位置与过滤条件、完整四视图布局；AT-09 核心路径已由 blocked build -> failed dependency Agent -> tool calls/failure -> 返回保留选中项验证。
- **AT-10**：已达成（C-5 DONE）；见 C-5 报告与 AT_CHECKLIST。
- **AT-11**：已达成（C-6 DONE）；跨项目选择器点击、重启持久化、全局 Goal 2 instances 与真实 token/费用/耗时 GUI 已验。
- **AT-07**：Dock `hasDelegation` 受保护文件约束仍 BLOCKED；本轮未重做 AT-07 重启路径。
- **性能**：DAG 1000 步列表虚拟化/增量窗口测试已通过；Timeline 2000 事件合成长 trace 测试通过（`d687d8924`）；真实长会话与大规模节点 GUI/性能仍未执行。
- **C-4**：左侧导航/中间对话/右侧 Agent/DAG/Timeline/Deliverables 完整四视图仍 BLOCKED（受保护 `/make` 路由未挂载，R-168）。
- 最终 SHA 重打包与最终 SHA GUI 全路径仍未执行（M11-0-14）。

## 结论

- **M11-C-7 标记 BLOCKED**：AT-09/AT-10/AT-11 已达成，C-5/C-6 已 DONE；剩余 C-4 完整四视图（BLOCKED）、AT-07 Dock `hasDelegation`（BLOCKED）、真实长会话/大规模 GUI 性能与最终 SHA 验收未执行。
- 不宣称 M11-C 整体 DONE；C-1 仍需层/泳道/Graph 虚拟化与 Task Plan Dock/Card 联动，C-4 仍 BLOCKED。
