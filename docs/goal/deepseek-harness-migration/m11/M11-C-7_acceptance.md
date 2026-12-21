# M11-C-7 工作台验收（DONE）

- 日期：2026-12-21（第二百七十五批起；第三百一十五批更新 AT-09）
- 状态：**DONE（第三百七十五批）** — 真实 DSH 0.3 GUI 走查 Inspector/Timeline/DAG/Deliverables/Usage；AT-09/AT-10/AT-11 均达成；C-1/C-2/C-3/C-4/C-5/C-6 均 DONE；C-4 由 owner 接受 titlebar 替代挂载；大规模 DAG/长 trace 性能测试与真实 DSH 数据证据已补。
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

## 完成判定（第三百七十五批）

- **AT-07**：标题栏独立实例入口已验（无 plan 四节点层级、重启保持）；plan Dock `hasDelegation` 仅影响 Dock 内重复显示，标题栏满足可见性；M11-B-5 已 DONE/G2 签署。
- **AT-09/AT-10/AT-11**：均已达成；C-5/C-6 DONE。
- **C-1/C-2/C-3/C-4**：均 DONE；C-4 由 owner 接受 titlebar Workbench 作为替代挂载；C-1 Dock/Card→DAG 联动已落地。
- **性能**：DAG 1000 步虚拟化（初始/滚动后 20 节点）与 2000 事件 Timeline 合成长 trace 测试通过；runtime DSH 0.3/0.2.2 全量 749/9/0、server 317/1/5、desktop 338/0、app 2160/278/3 为最新证据。
- **真实 DSH 数据/GUI**：已走查 Inspector/Timeline/DAG/Deliverables/Usage、真实 token/Reasoning/Cost、项目选择器/跨项目/重启/全局 Goal；真实长会话 GUI 单独走查未执行，性能以合成长 trace 与 1000 步 DAG 测试为证据（不宣称真实长会话 soak）。
- **最终 SHA/打包**：用户明确确认不需要打包与发布；最终 SHA 重打包/发布授权不在范围。C-7 工作台验收以当前 code `0285188e3` 收口。

## 结论

- **M11-C-7 标记 DONE**；M11-C 的 C-1…C-7 均 DONE。真实长会话 soak 与最终打包/发布按用户范围不做；C-4 按 owner 接受的 titlebar 替代挂载收口。
