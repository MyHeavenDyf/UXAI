# M11-0-12 M10-D 收尾

- 日期：2026-12-19（第一百四十九批）

## D-6（已实施）

- **worker**：`schedule/worker.ts` 在会话创建后立即写 `schedule_run.session_id`，并发布新事件 `schedule.run.session`（`schedule.ts`）。真实会话创建与 prompt 之间即可查到映射。
- **hook**：`use-schedule-sessions.ts` 去掉 `Scheduled: ` 标题前缀兜底，只认 `history` 映射；订阅 `schedule.*` 仍刷新。
- **UI 状态**：`AgentSidebar` 渲染 hook 的 `error` / `loading`；`/schedule` 页列表失败显式 alert + 重试。
- **旧测试语义（D14）**：`schedule-sidebar-section.test.tsx` 更新为「执行中 run 有 session_id 映射」；任务已删除的 orphan 不再被标题前缀归入定时任务分区（D-6/D-14 口径）。
- **未做**：「在对话中创建」与 dev 修复/产品口径的对照；待 M11-A 集成时确认。

## D-9（已实施）

- `session-task-plan.tsx`：`loadMore` 增加 in-flight 防重（`loadingMore`）。
- `long-task.ts`：`startLongTaskMonitor` 返回 dispose（disconnect + 允许重启），`global-sdk` onCleanup 调用。
- `global-sync.tsx`：会话列表查询的 perf logger 在 `finally` 中 dispose。
- `make/index.tsx`：页面级 `activeReceiptReconcilers` 在 onCleanup 中 cancel/clear。
- `eventStream.*` i18n 已在 M11-0-7 完成。

## D-10 / D-5 / D-2 / D-4

- **D-10**：`read-model.ts` 的 `listProjections` 按 D13 建议**保留**（唯一调用方仍是测试；M10-C-3 会话搜索按 D6 不做）；`octo-runtime` 会话搜索归 C-3（不做）。
- **D-5**：页面级接线自动化测试未新增（M11-0-8 增加源级覆盖测试；页面级 JSX/provider harness 受限）；记录为未执行项。
- **D-2 / D-4**：真实浏览器 400px 目视与读屏走查未执行（GUI/CDP，M11-0-14）。

## 测试

- opencode `test/schedule/worker.test.ts` → **6 pass / 0 fail**（新增「run session 在 prompt 前写入」）。
- app `schedule-sidebar-section.test.tsx` → **2 pass / 0 fail**。
- app D-9 相关（perf-log / global-sdk / session-task-plan.m8 / schedule-sidebar-section）→ **28 pass / 0 fail**。
- app `long-task.test.ts` → **1 pass / 0 fail**。
- `bun typecheck`（app / opencode）→ exit 0。
