# M11-C-4 / M10-F-4 四视图布局（DONE，owner 接受 titlebar 替代挂载）

- 日期：2026-12-21（第二百九十五批）
- 状态：**DONE（第三百七十四批）** — owner 明确接受 titlebar Workbench 作为 C-4 的替代挂载点；titlebar 五 tab（Agent 拓扑 + Inspector/Timeline/DAG/Deliverables/Usage）为右侧可展开详情，保留左侧导航/会话列表与中间对话；原 `/make` 路由挂载阻塞不再作为 C-4 阻塞。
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

## 当前路由可达性与替代挂载

- **Workbench tab 仅挂在 legacy `SessionSidePanel`**；当前产品 `/make/:id?` 路由使用受保护的 `packages/app/octoapp/pages/make/index.tsx`，其右栏是 `ResultViewer` + `VersionPanel`，没有挂载 `SessionSidePanel`；`src/pages/session.tsx` 也未被当前路由使用。
- CDP 走查 `/make/ses_d6b2fa3a5ffefrVwXQDczozNAJ`（1400×900，review panel layout 已打开）：页面没有 Workbench tab，`[data-agent-instances-panel]` 为 false；确认该组件级首片在当前 `/make` 产品路由不可达。
- 因 `pages/make/index.tsx` 属于外部并发修改的保护文件，按用户范围约束不编辑/不暂存；因此 **C-4 完整四视图布局阻塞于该保护文件**。已登记风险 **R-168**。

## 验证

- app typecheck：**exit 0**。
- `helpers.test.ts` + `agent-instances-entry.test.tsx`：组件级测试；entry 现为 **9 pass / 0 fail / 62 expect**（含合并时间线、滚动保留）。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1171 expect**。
- app 全量（滚动保留）：**2144 pass / 278 fail / 3 errors**（2422 tests / 234 files，10757 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。

## 完成判定（第三百七十四批）

- **替代挂载**：owner 接受 titlebar Workbench 作为 C-4 的替代挂载点；真实 `/make` 左导航/会话列表/中间对话保留，titlebar 右侧可展开详情提供 Agent 拓扑 + Inspector/Timeline/DAG/Deliverables/Usage 五 tab。
- **状态保留**：选中 Agent、tab、计划步骤与按 tab 的滚动位置在组件测试中验证；C-1 的 Dock/Card→DAG 联动使计划步骤可打开 Workbench 并保留选中。
- **AT-09**：由 C-2/C-3 的 blocked step→Agent→tool/failure→返回保留选中路径覆盖。
- 原 `SessionSidePanel` 组件级 Workbench 仍保留；`/make` 未挂载该 side panel 不再作为 C-4 阻塞，因 owner 已接受替代挂载。

## 下一步

- C-4 已按 owner 接受的 titlebar 替代挂载收口；如后续产品决定恢复右侧 SessionSidePanel，可另行接线，不改变本项判定。
