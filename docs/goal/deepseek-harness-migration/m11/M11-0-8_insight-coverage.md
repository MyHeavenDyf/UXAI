# M11-0-8 `/insight` 覆盖面与 C-1 入口一致性

- 日期：2026-12-19（第一百四十七批）；2026-12-20 刷新（第二百四十批）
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

## GUI 走查（第二百四十批）

- 环境：clean G2 app + 真实 DSH 0.3 backend；会话 `ses_d6c3076b3ffeFICRFFkTPVqOmG`；两页均从标题/头部打开 C-1 会话信息。
- `/make`：运行时头部显示 `Session information` 图标按钮（title 为 `Session information (usage / outline / changes)`）；弹窗含 `Usage & timing` / `Outline` / `Changes` 三个页签及 `Export Markdown` / `Export log ZIP`。
- `/insight`：头部显示 `Session information` 文本按钮；同一弹窗、三个页签与导出按钮可达。
- 导出已实际执行：Markdown 生成 `session-<id>.md`（1346 B，含用户消息、助手文本与 subagent 工具调用）；log ZIP 生成 `dsh-session-<id>.zip`（17772 B，含 `session.v4.jsonl` 62039 B）。
- 空态为真实能力提示，不伪造：
  - Usage：`No usage data for this session (the runtime does not serve the sessionStats projection)`
  - Outline：`No outline for this session (the runtime does not serve the turnOutline projection)`
  - Changes：`Changes are currently unavailable`，并说明仅工具改动文件的轮次有变更摘要、无工具轮次无摘要。
- 证据：`evidence/m11-0-8/make-session-insights.png`、`make-outline.png`、`make-changes.png`、`insight-session-insights.png`、`export-check.txt`。

## 测试

- `m11-0-8-coverage.test.ts` → **3 pass / 0 fail**（insight 挂载 Dock/收据、make C-1 入口、空态区分与 DSH 无工具说明、无 session_diff 订阅）。
- `at23-i18n.test.ts` → **5 pass / 0 fail**（新增 `session.insights.changes.dshHint` 等 key 检查）。
- `bun typecheck`（packages/app）→ exit 0。

## 遗留

- GUI 四入口走查（第二百四十批）：`/make` 与 `/insight` 的会话信息入口、三个页签与 Markdown/ZIP 导出均已走查；Usage/Outline 因当前 DSH runtime 不提供 `sessionStats`/`turnOutline` projection 而显示真实空态；Changes 显示不可用与无工具轮次说明。
- `Session.Event.Diff` 实时刷新未接入（明确记录）。
- `sessionStats`/`turnOutline` projection 需 DSH runtime 供给后 C-1 用量/大纲才有数据；当前未伪造。
- C-1 其余空态/无工具 turn 的更细说明可在后续补。
