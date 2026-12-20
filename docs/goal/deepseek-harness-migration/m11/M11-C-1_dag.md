# M11-C-1 / M10-F-1 Agent Tree 与 DAG 同源（WIP，计划依赖图首片）

- 日期：2026-12-21（第二百七十批）
- 状态：**WIP** — 节点/边、关键路径、失败影响、Agent 跳转、图形化 SVG 连线、列表窗口虚拟化、增量更新与性能测试已验证；层/泳道/Graph 滚动窗口虚拟化未完成；Task Plan Dock/Card 联动受保护文件约束；C-4 完整布局仍 BLOCKED。
- 代码：`3937d32fb`、`b88f99fc7`（DAG Inspect 联动 Inspector）、`8a4e99371`（关键路径）、`19fcafb4b`（传递失败影响）、`1855a1b57`（分层视图）、`49414bf51`（分层列布局）、`f4aa763c0`（按 Agent 泳道）、`e59a8b96f`（返回 DAG 保留选中步骤）、`60aabbcd2`（阻塞步骤进入失败依赖 Agent）、`3012d4fa5`（大规模 DAG 有界渲染）、`0670b925e`（隐藏窗口外节点边）、`8ce3d1a10`（Graph 视图/SVG 边）、`3a9bac7af`（列表窗口虚拟化）、`2bc7e6021`（增量更新测试）
- 范围：`packages/app/octoapp/components/agent-task-center/{agent-dag,agent-instances-entry}.tsx`、`text.ts`、`i18n/{en,zh}.ts`

## 已完成（首片）

- 增量更新：计划追加新步骤后，列表窗口的滚动偏移与选中步骤保持；新增步骤由响应式资源更新，不重置窗口（`2bc7e6021`）。
- 列表虚拟化：列表视图按 listScroll 只渲染 20 行窗口，滚动位置决定窗口；1000 步计划起始与滚动后均只生成 20 个节点 DOM；层/泳道/Graph 仍按 visibleCount 有界（`3a9bac7af`）。
- Graph 视图：节点按依赖层绝对定位，dependsOn 边用 SVG line 绘制；仍受 visibleCount/visibleEdges 有界约束（`8ce3d1a10`）。
- `AgentDag` 从真实产品计划读取步骤：
  - 节点=步骤（标题、状态、执行者）；
  - 边=`spec.dependsOn`（显示 `from → to`）；
  - 显示依赖、被哪些步骤依赖（影响范围）、blocked、`ownerAlive === false` 的 lost 与 lastError；
  - 每个步骤按真实 `workerSessionID`/`runtimeInstanceID` 匹配 Agent 实例，提供「查看」跳转。
- titlebar 工作台新增 **DAG** tab，与 Inspector/Timeline 并列；点击步骤的查看会选中对应 Agent 实例，并切换到 Inspector tab（C-2 联动首片）。
- 关键路径首片：按真实 `spec.dependsOn` 计算每个步骤的依赖深度与后继高度，最长依赖链上的步骤标记为 critical 并显示路径长度；并行/独立步骤不标记（`8a4e99371`）。
- 失败影响范围首片：failed/blocked/lost 步骤递归计算全部下游步骤，标记 impacted 并显示数量与 id；独立分支不受影响（`19fcafb4b`）。
- 分层视图首片：按真实 dependsOn 的依赖深度把步骤分组为 Layer，默认 Layers 视图按层显示；可切换到 List 视图（`1855a1b57`）。
- 分层列布局：Layers 视图将各层渲染为横向列（flex columns，横向溢出滚动），节点仍保留 critical/impact/blocked/lost/Inspect；List 仍为依赖列表（`49414bf51`）。
- 按 Agent 泳道：Lanes 视图按真实 workerAgent/spec.agent 分组（无执行者落未分配），每泳道为横向列；节点详情能力保留（`f4aa763c0`）。
- 选中项保留：DAG Inspect 同时记录 stepId，切换视图/标签后返回 DAG 仍标记被选中的步骤；Agent 选中项沿用原状态（`e59a8b96f`）。
- 阻塞步骤跳转：blocked 步骤没有 worker 实例时，可 Inspect 其 failed/cancelled 依赖的 Agent；blocked build 因此能进入 failed research 的 Inspector（`60aabbcd2`）。
- 大规模有界渲染首片：默认只渲染前 100 个步骤，Show more 每次增加 100；Layers/Lanes/List 均受控，选中/Inspect 保持；当前渲染窗口之外的边不显示，Show more 后随节点一起出现（`3012d4fa5`、`0670b925e`）。
- 不伪造缺失依赖、执行者或状态；无计划时显示显式空态。

## 验证

- app typecheck：**exit 0**。
- `agent-dag.test.tsx` + `agent-instances-entry.test.tsx`：**6 pass / 0 fail / 38 expect**；DAG Inspect 切换 Inspector 与文件列表（C-5）合入后，entry+DAG+deliverables 为 **8 pass / 0 fail / 57 expect**；关键路径合入后 DAG 为 **2 pass / 0 fail / 14 expect**；失败影响合入后为 **2 pass / 0 fail / 21 expect**；分层视图合入后为 **2 pass / 0 fail / 27 expect**；分层列合入后为 **2 pass / 0 fail / 28 expect**；Agent 泳道合入后为 **2 pass / 0 fail / 33 expect**；选中步骤保留合入后为 **3 pass / 0 fail / 35 expect**；阻塞步骤 Inspect + 有界渲染合入后为 **5 pass / 0 fail / 40 expect**；边窗口过滤后为 **5 pass / 0 fail / 42 expect**。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1223 expect**。
- app 全量（边窗口过滤）：**2139 pass / 278 fail / 3 errors**（2417 tests / 233 files，10681 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。
- GUI 走查（见 C-7 报告）：真实 DSH 计划会话显示 `research → build`、`build → review` 节点/边；此前 `/agent-tasks` 未带 workspace directory 导致空计划，已由 `2372442f4` 修复（根实例 cwd 传入）。

## GUI 走查

- 真实 DSH 完成计划（titlebar Agents → Inspect → DAG）：3 个节点、3 个依赖层、`Critical path 3 steps`；List 切换后 3 节点/0 层，Layers 可恢复；见 `evidence/m11-c7-gui/walkthrough.txt` §8 与 `m11c-dag-layers.png`。
- 该会话没有失败/阻塞步骤，因此 failure impact 未在 GUI 中触发；失败/阻塞计划另用 blocked plan 验证（见下）。

## 失败/阻塞计划 GUI

- 真实 DSH 计划 `task_mxw9ndj6_85530a28`：research failed、build blocked、review queued；DAG 3 节点/3 层/critical path 3；1 个 blocked、2 个 impacted；research 显示 `Failure impact 2: build, review` 与 lastError，build 显示 `Failure impact 1: review` 与 Blocked；见 `evidence/m11-c7-gui/walkthrough.txt` §10 与 `m11c-blocked-dag*.png`。
- DAG Inspect research 切到 Inspector，显示 failed 1/1、State failed、lastError；随后用 blocked build 完成 AT-09 核心路径（build blocked -> research Agent -> 工具调用/失败尝试 -> 返回保留 build 选中）。

## 尚未完成

- **布局虚拟化**：List 已按 20 行滚动窗口虚拟化并有 1000 步性能测试；Layers（依赖深度列）/Lanes（Agent 泳道）/Graph 仍是 visibleCount/visibleEdges 有界渲染，未做滚动窗口虚拟化。
- **联动**：DAG 步骤可选中对应 Agent 并打开 Inspector；AT-09 核心路径已 GUI 验证；Task Plan Dock/Card 联动仍受外部保护文件约束，AI 不得修改/暂存。
- **四视图**：titlebar 当前为 Agent 拓扑 + Inspector/Timeline/DAG/Deliverables/Usage 五 tab，完整四视图布局属于 M11-C-4 且仍 BLOCKED。
- 性能测试已覆盖 1000 步列表（初始/滚动后均 20 个节点 DOM）；增量更新测试验证追加步骤后滚动偏移与选中步骤保持。C-1 尚未满足全部布局虚拟化与 Dock/Card 联动 DoD，不得宣称 DONE。

## 下一步

1. 做泳道/分层 DAG 与虚拟化，补失败影响范围可视化；
2. 补 DAG 虚拟化、图形化连线与性能测试；
3. 接入 Deliverables 并完成四视图布局。
