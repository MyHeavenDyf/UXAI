# M11-C-4 / M10-F-4 四视图布局（WIP，session 右侧工作台首片）

- 日期：2026-12-21（第二百九十五批）
- 状态：**WIP / 完整布局 BLOCKED（受保护文件）** — titlebar 工作台五 tab 已落地；session 右侧 Workbench tab 已实现为组件级首片，但当前 `/make` 路由由受保护的 `pages/make/index.tsx` 渲染，不挂载 `SessionSidePanel`，因此该 tab 在当前产品路由不可达；完整四视图布局与 AT-09 未完成。
- 代码：`01837dd9c`（session 右侧 Workbench tab / embedded workbench）、`3ce48a169`（workbench 滚动保留）
- 范围：`packages/app/octoapp/pages/session/{session-side-panel,helpers}.tsx`、`packages/app/octoapp/components/agent-task-center/agent-instances-entry.tsx`、`text.ts`、`i18n/{en,zh}.ts`

## 已完成（首片）

- `octoapp/pages/session/session-side-panel.tsx`（legacy 共享 session 侧栏）新增 **Workbench** 固定特殊 tab（不是文件 tab）；显示在 Context/Review/文件 tab 旁。
- Workbench tab 内联渲染完整的 `AgentInstancesEntry`：
  - 不再需要先点 titlebar 的 Agent topology 触发器；
  - 直接显示 Agent 拓扑，选中实例后显示 Inspector/Timeline/DAG/Deliverables/Usage；
  - 没有 Agent 的会话显示空态 `当前会话没有 Agent`。
- `AgentInstancesEntry` 新增 `embedded` 模式：跳过 titlebar Popover/trigger，直接渲染 panel；保留 titlebar 默认行为。
- `createSessionTabs` 新增可选 `workbench` accessor：Workbench 不计入文件 tab、不能被当作文件激活，但可作为 special active tab；旧调用方不传该选项时行为不变。
- titlebar 原有五 tab 工作台仍保留。
- 组件级状态保留：titlebar/embedded workbench 按 tab 记忆并恢复滚动位置，关闭/切换 tab/DAG inspect 过渡都保留；选中 Agent、tab、计划步骤仍保留（`3ce48a169`）。

## 当前路由可达性与阻塞

- **Workbench tab 仅挂在 legacy `SessionSidePanel`**；当前产品 `/make/:id?` 路由使用受保护的 `packages/app/octoapp/pages/make/index.tsx`，其右栏是 `ResultViewer` + `VersionPanel`，没有挂载 `SessionSidePanel`；`src/pages/session.tsx` 也未被当前路由使用。
- CDP 走查 `/make/ses_d6b2fa3a5ffefrVwXQDczozNAJ`（1400×900，review panel layout 已打开）：页面没有 Workbench tab，`[data-agent-instances-panel]` 为 false；确认该组件级首片在当前 `/make` 产品路由不可达。
- 因 `pages/make/index.tsx` 属于外部并发修改的保护文件，按用户范围约束不编辑/不暂存；因此 **C-4 完整四视图布局阻塞于该保护文件**。已登记风险 **R-168**。

## 验证

- app typecheck：**exit 0**。
- `helpers.test.ts` + `agent-instances-entry.test.tsx`：组件级测试；entry 现为 **9 pass / 0 fail / 62 expect**（含合并时间线、滚动保留）。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1171 expect**。
- app 全量（滚动保留）：**2144 pass / 278 fail / 3 errors**（2422 tests / 234 files，10757 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。

## 尚未完成

- **完整四视图（BLOCKED）**：需要把工作台接到实际 `/make` 右栏；但 `pages/make/index.tsx` 为受保护文件，当前不能改。左侧导航/会话、中间对话、右侧详情四视图布局未做。
- **GUI 走查**：已确认真实 `/make` 会话中没有 Workbench tab（不可达）；未能在 UI 中走查 Workbench/embedded/空态。
- **状态保留**：选中 Agent/tab/计划步骤与按 tab 的滚动位置已在组件测试中验证；真实 `/make` 页的完整布局不可达，无法做完整 GUI 走查；AT-09 完整路径（阻塞步骤→对应 Agent→工具调用/失败尝试→返回保留选中项）仍未在完整布局执行。
- titlebar 五 tab 与 C-4 任务书要求的四视图仍有差距；不得宣称 C-4 DONE。

## 下一步

1. 请 owner 解锁/授权修改 `pages/make/index.tsx` 后，把 Workbench 接到 `/make` 右栏，或确认替代挂载点；
2. 将右侧详情扩展为完整四视图（左侧导航/中间对话/右侧详情），保持轻 Dock；
3. 补 AT-09 返回保留选中项路径。
