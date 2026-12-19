# M11-0-8 `/insight` 覆盖面与 C-1 入口一致性

- 日期：2026-12-19（第一百四十七批）
- 代码：`packages/app/octoapp/pages/insight/index.tsx`、`pages/make/index.tsx`、`pages/insight/components/session-insights.tsx`、`i18n/{en,zh}.ts`
- 测试：`components/agent-task-center/m11-0-8-coverage.test.ts`、`at23-i18n.test.ts`

## 产品口径确认

- `/insight` 承载 DSH 运行时会话（页面挂 `SDKProvider` + `SyncProvider`，会话列表由 runtime 合并；会话信息入口以 `isRuntimeSession` 判定）。因此按任务书要求挂载 Task Plan Dock 与提交收据。

## 实现

1. `/insight` 挂载 `SessionTaskPlanDock`（sessionIDs = 当前会话，服务端按委派子树展开）与 `SubmitReceiptStatus`（composer 内）。
2. `/make` 增加 C-1「会话信息」入口（运行时会话时显示，复用 `DialogSessionInsights`）。
3. C-1 变更空态：用 `diffEmptyTextKey` 区分 DSH「无法获取变更」与「无变更」；DSH 无工具轮次显示「仅工具改动了文件的轮次才会产生变更摘要」说明。
4. **`Session.Event.Diff` 未接入 C-1**：C-1 目前只在打开/刷新时调用 `session.diff`，不订阅 `session_diff` 事件；按任务书「或明确记录不接」记录，不伪造实时刷新。
5. C-1 入口/弹窗/导出已在 M11-0-7 完成 i18n。

## 测试

- `m11-0-8-coverage.test.ts` → **3 pass / 0 fail**（insight 挂载 Dock/收据、make C-1 入口、空态区分与 DSH 无工具说明、无 session_diff 订阅）。
- `at23-i18n.test.ts` → **5 pass / 0 fail**（新增 `session.insights.changes.dshHint` 等 key 检查）。
- `bun typecheck`（packages/app）→ exit 0。

## 遗留

- GUI 四入口走查（用量/大纲/导出/变更，两页）未执行（AT-27，需重打包/实机）。
- `Session.Event.Diff` 实时刷新未接入（明确记录）。
- C-1 其余空态/无工具 turn 的更细说明可在后续补。
