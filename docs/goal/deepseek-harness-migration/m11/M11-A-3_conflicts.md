# M11-A-3 冲突解决与不可回退清单（WIP）

- 日期：2026-12-20（第二百零三批）
- 状态：WIP — 保护清单已逐项核对；当前试合并的 39 个冲突文件尚未解决；A-7 正式集成未授权。
- 被测 HEAD：`e3fbb7f76`；`origin/dev`：`876429e37`；merge-base：`aab55d6d8`。
- 只读快照命令：`git merge-tree --write-tree --name-only origin/dev HEAD`（未改工作区、未写索引）。
  - 冲突文件 **39** 个（含生成物 `bun.lock`、`packages/sdk/js/src/v2/gen/types.gen.ts`）。
  - `packages/opencode/src/runtime` 冲突 **0**。
  - 冲突块数本轮未重算；上一轮 A-1（HEAD `199aecf3d`）为 37 文件 / 134 块，仅作参照。
  - 当前冲突文件较 A-1 的 37 个增加 2 个，来自本分支后续 i18n/侧栏改动。

## 1. 当前冲突文件（39）

**生成物（2）**

- `bun.lock`
- `packages/sdk/js/src/v2/gen/types.gen.ts`

**安全/不可回退（2）**

- `packages/desktop/src/main/ipc.ts`
- `packages/desktop/src/main/windows.ts`

**应用壳/侧栏/i18n（5）**

- `packages/app/octoapp/components/agent-sidebar.tsx`
- `packages/app/octoapp/components/project-info.tsx`
- `packages/app/octoapp/components/sidebar-shell.tsx`
- `packages/app/octoapp/pages/insight/sidebar.tsx`
- `packages/app/octoapp/pages/make/sidebar.tsx`

**SSE/全局状态/路由（7）**

- `packages/app/octoapp/context/global-sdk.tsx`
- `packages/app/octoapp/context/global-sync.tsx`
- `packages/app/octoapp/context/sync.tsx`
- `packages/opencode/src/server/routes/global.ts`
- `packages/opencode/src/server/routes/instance/httpapi/handlers/global.ts`
- `packages/opencode/src/server/routes/instance/httpapi/server.ts`
- `packages/opencode/src/server/routes/instance/index.ts`

**Make/Insight 前端（3）**

- `packages/app/octoapp/pages/insight/index.tsx`
- `packages/app/octoapp/pages/make/components/insight-turn.tsx`
- `packages/app/octoapp/pages/make/index.tsx`

**定时任务（10）**

- `packages/app/octoapp/components/schedule-content.tsx`
- `packages/app/octoapp/components/schedule-create-dialog.test.tsx`
- `packages/app/octoapp/components/schedule-create-dialog.tsx`
- `packages/app/octoapp/components/schedule-history.tsx`
- `packages/app/octoapp/components/schedule-sidebar-section.test.tsx`
- `packages/app/octoapp/hooks/use-schedule-sessions.ts`
- `packages/opencode/src/schedule/schedule.ts`
- `packages/opencode/src/schedule/worker.ts`
- `packages/opencode/src/server/routes/instance/schedule.ts`
- `packages/opencode/test/schedule/worker.test.ts`

**Artifact / Session / Server（7）**

- `packages/opencode/src/server/routes/instance/artifact-shared.ts`
- `packages/opencode/src/server/routes/instance/artifact.ts`
- `packages/opencode/src/server/routes/instance/httpapi/handlers/artifact.ts`
- `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts`
- `packages/opencode/src/server/routes/instance/session.ts`
- `packages/opencode/test/server/httpapi-bridge.test.ts`
- `packages/opencode/src/config/config.ts`

**工具函数（3）**

- `packages/app/octoapp/utils/child-session-restore.ts`
- `packages/app/octoapp/utils/long-task.ts`
- `packages/app/octoapp/utils/perf-log.ts`

## 2. 不可回退清单核对

| 保护项 | 当前分支实现 | 测试/证据 | 当前冲突暴露 |
| --- | --- | --- | --- |
| `preview-sandbox` | `packages/app/octoapp/pages/make/components/result-viewer/preview-sandbox.ts`，被 html-renderer / product-assets 等使用 | `preview-sandbox.test.ts` 在保护集合中 **pass** | 不在冲突文件，但 `html-renderer` 等未冲突 |
| `window-cors` / `webSecurity:true` / 无 `webviewTag` | `packages/desktop/src/main/window-cors.ts`、`windows.ts`（`webSecurity: true`，无 `webviewTag`） | 桌面保护集 5 文件 **46 pass**；桌面全量 **338 pass / 0 fail** | `windows.ts` 冲突（高风险） |
| `list-directory` 授权 | `packages/desktop/src/main/list-directory.ts` + ipc handler | 桌面保护集包含 `list-directory.test.ts` **pass** | `ipc.ts` 冲突（高风险） |
| `ipc-file-guard` / `ipc-path-guards` / `ipc-process-guard` / `workspace-roots` | `packages/desktop/src/main/{ipc-file-guard,ipc-path-guards,ipc-process-guard,workspace-roots}.ts` | 桌面保护集 **46 pass**；含 path/process guard 与 workspace-roots 测试 | `ipc.ts` 冲突（高风险） |
| `opencode-host` | `packages/app/octoapp/utils/opencode-host.ts`、`entry.tsx` | `opencode-host.test.ts` 在保护集合中 **pass** | 不在冲突文件 |
| `message-order` | `packages/app/octoapp/pages/make/utils/message-order.ts` | 测试在保护集合中 **pass** | 不在冲突文件 |
| `session-load-error` | `packages/app/octoapp/context/session-load-error.ts`、`components/session-load-error.tsx` | 两个测试在保护集合中 **pass** | 不在冲突文件 |
| `submit-receipt` | `packages/opencode/src/runtime/submit-receipt.ts`、app `context/submit-receipt.ts`、`components/submit-receipt-status.tsx` | 三个 submit-receipt 测试 + status 测试在保护集合中 **pass** | 不在冲突文件 |
| `agent-task-center` | `packages/app/octoapp/components/agent-task-center/*` | agent-task/agent-topology/task-center/a11y/at23 测试在保护集合中 **pass** | 不在冲突文件 |
| `event-stream` / `reconnect-resync` | `context/event-stream.ts`、`context/reconnect-resync.ts`、`global-sdk.tsx`、`sync.tsx` | `global-sdk.m10.test.ts`、`sync-reconnect.m10.test.ts` 在保护集合中 **pass** | `global-sdk.tsx` / `global-sync.tsx` / `sync.tsx` 与全局路由冲突（高风险） |
| `child-session-restore` 增强 | `packages/app/octoapp/utils/child-session-restore.ts` | 两个 child-session-restore 测试在保护集合中 **pass** | 该文件冲突（add/add，高风险） |
| `use-schedule-sessions` 增强 | `packages/app/octoapp/hooks/use-schedule-sessions.ts` | 测试在保护集合中 **pass** | 该文件冲突（add/add，高风险） |
| `message-part` 节流 | 未定位到名为 `message-part` 的文件；当前分支 `pages/session/message-timeline.tsx` 有 batch/requestAnimationFrame 批处理（约 191/198 行） | 未单独定向；app 全量基线已记录 | 不在冲突文件；需在合并时核对 dev 是否另有独立 `message-part` 节流实现 |
| `local.tsx` 模型 ID `/` 处理 | `packages/app/octoapp/context/local.tsx`（约 170 行 `slash + 1` 切分） | 当前 merge-tree 自动合并干净 | 不在冲突文件；合并后复核 |

> 保护集合：app 保护相关测试 **159 pass / 0 fail**（20 files）；桌面保护相关测试 **46 pass / 0 fail**（5 files）；桌面全量 **338 pass / 0 fail**。app 全量 **2098 pass / 278 fail / 3 errors** 的 fail/errors 为上一轮已知基线（工作区含并发未提交 app 改动）。

## 3. 建议解决顺序（按风险）

1. **安全/不可回退**：`desktop/src/main/ipc.ts`、`windows.ts`；合并后立即跑桌面保护集与 `window-cors` / `list-directory` / IPC guard 测试。
2. **SSE/CORS 与全局状态**：`global-sdk.tsx`、`global-sync.tsx`、`sync.tsx`、全局路由与 HttpApi server；合并后跑 `global-sdk.m10` / `sync-reconnect.m10` / 服务端 global 测试。
3. **应用壳/侧栏/i18n**：agent-sidebar、project-info、sidebar-shell、insight/make sidebar；保留本分支 i18n、侧栏与 `sidebar.*` 键，并接入 dev 新增项。
4. **定时任务**：app schedule 组件/hook 与 opencode schedule/worker/route；保留本分支调度语义与 dev 新功能。
5. **Artifact / Session / Server / 配置**：artifact 路由、session 路由、httpapi bridge、config。
6. **工具函数**：`child-session-restore`、`long-task`、`perf-log`（保留本分支增强；dev 侧新增逻辑需并集）。
7. **生成物**：`bun.lock`（重装）、`sdk/types.gen.ts`（`./packages/sdk/js/script/build.ts` 重新生成），不手工合并。

## 4. 结论

- 保护清单已逐项定位到当前分支实现与测试；保护相关测试当前全绿。
- 当前试合并仍有 **39 个冲突文件** 未解决；本轮未修改任何冲突文件、未生成合并提交。
- 下一步按上述顺序解决冲突并重跑全量；A-7 正式集成仍需用户显式授权。
