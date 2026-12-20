# M11-C-4 / M10-F-4 四视图布局（WIP，session 右侧工作台首片）

- 日期：2026-12-21（第二百九十五批）
- 状态：**WIP** — titlebar 工作台五 tab 与 session 右侧 Workbench tab 首片已落地；完整四视图布局（左侧导航/会话、中间对话、右侧详情）与 AT-09 未完成。
- 代码：`01837dd9c`（session 右侧 Workbench tab / embedded workbench）
- 范围：`packages/app/octoapp/pages/session/{session-side-panel,helpers}.tsx`、`packages/app/octoapp/components/agent-task-center/agent-instances-entry.tsx`、`text.ts`、`i18n/{en,zh}.ts`

## 已完成（首片）

- session 右侧面板新增 **Workbench** 固定特殊 tab（不是文件 tab）；始终显示在 Context/Review/文件 tab 旁。
- Workbench tab 内联渲染完整的 `AgentInstancesEntry`：
  - 不再需要先点 titlebar 的 Agent topology 触发器；
  - 直接显示 Agent 拓扑，选中实例后显示 Inspector/Timeline/DAG/Deliverables/Usage；
  - 没有 Agent 的会话显示空态 `当前会话没有 Agent`。
- `AgentInstancesEntry` 新增 `embedded` 模式：跳过 titlebar Popover/trigger，直接渲染 panel；保留 titlebar 默认行为。
- `createSessionTabs` 新增可选 `workbench` accessor：Workbench 不计入文件 tab、不能被当作文件激活，但可作为 special active tab；旧调用方不传该选项时行为不变。
- titlebar 原有五 tab 工作台仍保留。

## 验证

- app typecheck：**exit 0**。
- `helpers.test.ts` + `agent-instances-entry.test.tsx`：**18 pass / 0 fail / 77 expect**（含 Workbench special tab 与 embedded 测试）。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1171 expect**。
- app 全量：**2125 pass / 278 fail / 3 errors**（2403 tests / 232 files，10464 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。

## 尚未完成

- **完整四视图**：当前只是把工作台放进现有 session 侧栏；左侧导航/会话、中间对话气泡端、右侧详情四视图布局未做，侧栏仍需由 review/file panel 打开。
- **GUI 走查**：Workbench tab、embedded 面板、空态尚未在真实 DSH 会话中走查。
- **状态保留**：选中 Agent/tab 在侧栏切 tab 间保留尚未走查；AT-09 完整路径（阻塞步骤→对应 Agent→工具调用/失败尝试→返回保留选中项）未执行。
- titlebar 五 tab 与 C-4 任务书要求的四视图仍有差距；不得宣称 C-4 DONE。

## 下一步

1. 对 session 右侧 Workbench tab 做真实 DSH GUI 走查；
2. 将右侧详情扩展为完整四视图（左侧导航/中间对话/右侧详情），保持轻 Dock；
3. 补 AT-09 返回保留选中项路径。
