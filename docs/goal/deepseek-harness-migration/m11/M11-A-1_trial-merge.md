# M11-A-1 试合并重跑（`origin/dev` → `exp/harness-base-switch`）

- 日期：2026-12-19（第一百五十二批）；2026-12-20 刷新（HEAD `199aecf3d`）
- 授权：沿用 **M10-I-4（仅试合并）**；未解决冲突、未提交、未推送、未合入 `dev`
- 环境：临时 worktree（`/tmp/octo-m11-trial.*`，已 `git merge --abort` 并移除）

## 1. 固定 SHA

| 项 | 值 |
| --- | --- |
| 本分支 HEAD | `199aecf3d`（刷新时；第一百五十二批为 `efc75b205`） |
| `origin/dev` | `876429e37`（fetch 后未变） |
| merge-base | `aab55d6d8` |

## 2. 冲突总量（实测）

- **本次刷新（2026-12-20，HEAD `199aecf3d`）**：**冲突文件 37 个**；**冲突块 134 个**；无二进制冲突记录
- 上一次 M11-A-1（第一百五十二批，HEAD `efc75b205`）：**36 文件 / 133 块**
- 旧报告（M10-I-4，`origin/dev=876429e37`）：**30 文件 / 100 块**
- **`packages/opencode/src/runtime` 冲突：0** ⇒ M11-A 与 M11-B 在 `src/runtime` 仍零重叠
- 本次相对第一百五十二批新增 1 个冲突文件：`packages/opencode/test/server/httpapi-bridge.test.ts`（1 块）；生成物 `bun.lock`（1 块）与 `packages/sdk/js/src/v2/gen/types.gen.ts`（8 块）仍在，按约定重生成、不手工合并。

> 本次刷新只重新运行试合并并计数，未解决冲突、未提交、未推送、未合入 `dev`。以下第 3、4 节保留第一百五十二批的重叠文件核对；本次未重算“两侧重叠文件数”。

## 3. 相对旧清单新增的冲突文件（5 个）

- `packages/app/octoapp/components/agent-sidebar.tsx`
- `packages/app/octoapp/components/schedule-history.tsx`
- `packages/app/octoapp/pages/insight/sidebar.tsx`
- `packages/app/octoapp/pages/make/sidebar.tsx`
- `packages/opencode/test/schedule/worker.test.ts`

旧清单 31 项（任务书口径 30）全部仍在冲突集合中。

## 4. 任务书点名的 7 个新增重叠文件核对

| 文件 | 两侧重叠 | 本次合并冲突 |
| --- | --- | --- |
| `packages/app/octoapp/components/session-context-menu.tsx` | 是 | 否（可干净合并） |
| `packages/app/octoapp/pages/insight/components/conversation-header.tsx` | 是 | 否（可干净合并） |
| `packages/app/octoapp/pages/insight/components/result-viewer/index.tsx` | 否 | 否 |
| `packages/desktop/src/main/ipc.ts` | 是 | 是 |
| `packages/desktop/src/main/windows.ts` | 是 | 是 |
| `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts` | 是 | 是 |
| `packages/opencode/src/server/routes/instance/session.ts` | 是 | 是 |

## 5. 结论与下一步

- 试合并仍为**只读**；正式集成需用户显式授权（当前未授权）。
- 冲突数较旧报告上升（30→36 文件、100→133 块），主要来自 M11-0 新增的 i18n/侧栏/测试改动；`src/runtime` 仍 0 冲突。
- 下一步按 M11-A-2 决策包（D-TM/D-I4/D-I5）与 M11-A-3 顺序处理；生成物（`sdk/types.gen.ts`、`bun.lock`）重生成，不手工合并。

## 6. 2026-12-20 后续快照（HEAD `e3fbb7f76`）

- `git merge-tree --write-tree --name-only origin/dev HEAD` → **39 个冲突文件**；`packages/opencode/src/runtime` 冲突 **0**。
- 本轮未重算冲突块数；当前冲突清单与保护清单见 `M11-A-3_conflicts.md`。
- 仍为只读试合并；未解决冲突、未提交、未推送、未合入 `dev`。
