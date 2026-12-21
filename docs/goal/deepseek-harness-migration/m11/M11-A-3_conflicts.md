# M11-A-3 冲突解决与不可回退清单（DONE）

- 日期：2026-12-20（第二百零三批）
- 状态：**DONE（第三百七十七批）** — 保护清单已逐项核对；A-3 工作树 39/39 冲突已解决并生成局部 trial merge commit；定向/全量验证通过；A-4/A-5 DONE；A-6 按用户指示暂停；A-7 正式集成未授权（用户指示不合入 dev）。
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
- 当前试合并共有 **39 个冲突文件**；A-3 工作树已解决 39/39（见 §5–§11），已生成本地 trial merge commit `0f9721858`（未推送、未合入 `dev`）。
- 下一步按上述顺序解决冲突并重跑全量；A-7 正式集成仍需用户显式授权。

## 5. 第二百零四批：冲突解决进度（A-3 工作树）

- 工作树：`/tmp/octo-m11-a3`；本地分支：`exp/m11-a3-trial`（`aaf779ad3` + 进行中的 `origin/dev` `876429e37` merge）。
- 当前 merge 状态：**in progress**（`MERGE_HEAD` 存在）；**2/39 冲突已解决并 staged，37 个未解**；未生成合并提交、未推送、未合入 `dev`。
- 已解决：
  - `packages/desktop/src/main/windows.ts`：保留两侧 import 并集（`ipc-file-guard` / `file-access-roots` + `renderer-media`）。
  - `packages/desktop/src/main/ipc.ts`：保留本分支安全加固的 `list-directory`（白名单边界 / 异步 / 结构化截断）与 `authorize-list-root` / `authorize-file-root`；保留 dev 的非冲突改动（如 model-status 的 `networkInterfaces`）；丢弃 dev 的旧版简单 `list-directory` 及其 `readdir`/`tmpdir` import。
- 未运行工作树测试（尚无 node_modules 且 merge 未完成）；主工作树保护相关测试仍为 app 159/0、desktop 46/0。A-3 完成后需在合并结果上重跑全量。
- 下一步：继续按风险顺序处理 SSE/全局状态、应用壳/侧栏、定时任务、Artifact/Session、工具函数与生成物。

## 6. 第二百零五批：SSE/全局状态与壳层冲突解决（12/39）

按 D-TM-1（用户答「拉取 dev 新代码」）与 D-TM-2（CORS 取并集）继续解决；工作树 merge 仍 in progress，未提交、未推送。

- **SSE/服务端（采用 dev 实现，保留本分支 pending 询问重播）**
  - `packages/opencode/src/server/routes/global.ts`：采用 dev 的 `streamEvents(c, subscribe)` + `Last-Event-ID` + `EventReplay` 回放/订阅时序；保留本分支 `emitPendingAsks`/`emitPendingQuestionAsks` 重播（在 dev 的 subscribe 路径中）；移除本分支 `EventBuffer` 使用。
  - `packages/opencode/src/server/routes/instance/httpapi/handlers/global.ts`：整体采用 dev 的 Effect Stream/EventReplay 实现（含 pending 询问重播）。
  - `httpapi/server.ts` 与 `instance/index.ts`：CORS 按 D-TM-2 取并集，保留本分支 9 个 allow 头与 5 个 expose 头（含 dev 的 `x-octo-trace-id`）。
- **SSE/客户端（本分支能力 + dev 新能力）**
  - `context/global-sdk.tsx`：保留本分支 `resume`（onSseEvent/Last-Event-ID）、`alerts` 与 `SubmitReceipts`；采用 dev 的 perf identity、`connected` 信号与 `disposePerfLogger`；清理时同时释放 `SubmitReceipts`。
  - `context/global-sync.tsx`：保留 `directoryTargets`；采用 dev 的 `perfFor` 共享 logger（移除单次 `perf.dispose()`）；queue log 保留本分支 DEV 条件。
  - `context/sync.tsx`：合并 dev 的 `initial` 计数与 `perfClient`/`disposePerfLogger`；保留本分支 `error`/`metaError`、`x-opencode-invalid-messages` 与 `reconnectResync`。
- **应用壳/侧栏/i18n**
  - `components/agent-sidebar.tsx`：保留本分支 schedule error/loading 与 i18n；接入 dev `showMemoryEntry`。
  - `components/project-info.tsx`：采用 dev 的 `Show when={selection()?.product}` 条件；版本文案改用本分支 i18n `sidebar.currentVersion`。
  - `components/sidebar-shell.tsx`：合并 dev `resolveNavItems`/memory 导航项/`showMemoryEntry`；导航标签保留本分支 i18n key；新增 `sidebar.memory` 中英文 key。
- **遗留**：`event-buffer.ts` 已不在生产 SSE 路由中使用（EventReplay 为唯一生产缓冲）；模块与测试暂留，按 D-TM-1 连带/S3 再决定删除或迁移，禁止双写。
- 当前剩余 **27** 个冲突文件；下一步为定时任务、Artifact/Session、工具函数、配置与生成物。

## 7. 第二百零六批：定时任务前端冲突（15/39）

- `components/schedule-content.tsx`：保留本分支 i18n（标题/按钮/toast/模板）、`listError` 与 historyTab 行为；采用 dev 的 `runningTaskIds`、`now` 定时刷新、`openTaskDialog`/`{...options}`、运行中/单次任务已执行的菜单禁用语义、新会话跳转与 `SCHEDULE_CREATED_TOAST_REGION`；新增 `schedule.runNow.onceDone`、`schedule.runNow.running`、`schedule.toast.running`、`schedule.toast.runningDescription` 中英文 key。
- `components/schedule-history.tsx`：保留本分支 i18n 与 `useLanguage`；采用 dev `ScheduleSelect.wrapLongLabels`。
- `hooks/use-schedule-sessions.ts`：按保护清单与 D-6 保留本分支共享索引增强（去抖、单飞、error/loading、refcount、`schedule.*` 事件），不采用 dev 旧版标题前缀兜底。
- 当前剩余 **24** 个冲突文件；下一步为 schedule-create-dialog/sidebar tests、opencode schedule/worker/route、Artifact/Session、工具函数、配置与生成物。

## 8. 第二百零七批：工具函数、perf、配置与递归索引（22/39）

- `utils/long-task.ts`：保留本分支 `perfLogEnabled()` 门控；采用 dev 的 `let observer` + 显式 stop 返回，避免 observer 泄漏。
- `utils/child-session-restore.ts`：保留本分支 M10-D-5 `ChildRestoreStatus` / `createChildRestoreFailures` 段。
- `utils/perf-log.ts`：按 D-I4-1③ 采用 dev API 形状（`createPerfLogger(client, {directory, identity})`、`disposePerfLogger`、`perfConnectionKey`、`perfLogStats`、有界调度器），并保留/补回：
  - `perfLogEnabled()`：默认生产关，`octo-perf-log=1` 开、`0` 关、DEV 构建开；`disabled()` 读取该开关；
  - `PerfLogger.dispose()` 兼容方法与旧 `createPerfLogger(client, string)` 重载，供本分支 M10-D-9 测试与调用方过渡；
  - 两侧 perf 测试需在合并后按 D-I4-1「两侧测试都保住」调整（dev 测试注入开关；本分支 dispose 测试保留）。
- `config/config.ts`：采用 dev `artifact.recursive_limit`（默认 5000）。
- `artifact-shared.ts`：`DEFAULT_MAX_RECURSIVE_FILES = 5000`（按 DECISIONS §C：采用 dev 可配置上限，保留本分支 `truncated`/竞态修复）。
- `artifact.ts`、`httpapi/handlers/artifact.ts`：采用 dev `recursiveLimit = config.artifact?.recursive_limit ?? DEFAULT_MAX_RECURSIVE_FILES`，两后端同源。
- 当前剩余 **17** 个冲突文件：schedule-create-dialog 及其测试、schedule-sidebar-section 测试、Insight/Make 页面/侧栏、opencode schedule/worker/route/test、session 路由与 httpapi bridge 测试、生成物。

## 9. 第二百零八批：Insight/Make 页面与定时任务服务端（29/39）

- `pages/insight/sidebar.tsx`、`pages/make/sidebar.tsx`：保留本分支 `useScheduleSessions` 的 `error`/`loading` 与 `scheduleError`/`scheduleLoading` 透传；保留 i18n 文案。
- `pages/insight/index.tsx`：保留本分支 `notifyMaterializeFailure(r, language.t)`；采用 dev 的 `if (!r.ok || params.id !== sid) return` 与无条件 `bindLocalPath`（早退保证 ok）。
- `pages/make/index.tsx`：保留本分支 M10-D-5 child restore failure 提示/重试与 `createChildRestoreFailures`；接入 dev 模型桥 `rememberSessionModel` 两段 createEffect；子会话 sync 采用 dev 的 `MAKE_INITIAL_MESSAGE_PAGE` 分页；保留本分支 i18n 与错误态。
- `pages/make/components/insight-turn.tsx`：保留本分支 `assistantMessagesInTurn`/`sortMessagesByTime`，并接入 dev `branchIcon`。
- `packages/opencode/src/schedule/schedule.ts`：保留本分支 P1-39 修复（重发未变更 spec 时不重新校验已执行的 `once` 任务/不移动 next run）；`scheduleFieldsSent` 与 `candidate`/`sameSpec` 逻辑保留。
- `packages/opencode/src/schedule/worker.ts`：按 DECISIONS 合并——保留 DSH runtime 主路径与 D-6 `recordSession`；legacy 路径建会话前解析默认模型（dev）；legacy prompt parts 带 `agent` 解析；标题与 `once` 暂停逻辑保留。
- 当前剩余 **10** 个冲突文件：`schedule-create-dialog.tsx` 及测试、`schedule-sidebar-section.test.tsx`、`instance/schedule.ts`、`httpapi/handlers/session.ts`、`instance/session.ts`、`test/schedule/worker.test.ts`、`test/server/httpapi-bridge.test.ts`、`bun.lock`、`sdk/types.gen.ts`。

## 10. 第二百零九批：schedule-create-dialog 与测试（32/39）

- `components/schedule-create-dialog.tsx`：
  - 采用 dev 的附件（`splitTrailingFileAttachments`/`AttachmentIcon`）、结果目的地（`RESULT_DESTINATIONS` 多选）、时间校验、模型 ID 含 `/` 切分、创建成功 toast region；
  - 保留本分支 i18n（标题、表单、按钮、错误、toast、下次执行/暂停提示）；
  - 新增/使用 i18n key：`schedule.form.invalidTime`、`attachments`、`removeAttachment`、`removeDestination`、`selectDestination`、`notConnected`、`targetWelinkShort`；
  - `showScheduleCreatedToast(title)` 改为接收本地化标题。
- `components/schedule-create-dialog.test.tsx`：保留本分支 language/zh 翻译测试桩；接入 dev `sdk.connected`/`logIdentity`、时间校验（24:00 拒绝、9:23 归一）与默认模型注释。
- `components/schedule-sidebar-section.test.tsx`：保留本分支 D-6 断言（仅 history 映射分类、去标题前缀兜底、running 映射、200ms 去抖 400ms 等待）；接入 dev 分页 harness（`pages`/`fetchSessionPage`）与「执行会话占满分页槽位」回归测试。
- 当前剩余 **7** 个冲突文件：`instance/schedule.ts`、`httpapi/handlers/session.ts`、`instance/session.ts`、`test/schedule/worker.test.ts`、`test/server/httpapi-bridge.test.ts`、`bun.lock`、`sdk/types.gen.ts`。

## 11. 第二百一十批：A-3 冲突全部解决 + 本地 trial merge

- **39/39 冲突已解决**；`bun.lock` 重装（`bunx --bun bun@1.3.13 install`，5051 packages），`sdk/types.gen.ts`/`sdk.gen.ts` 由 `packages/sdk/js/script/build.ts` 重新生成（exit 0）。
- 已生成本地 trial merge commit **`0f9721858`**（分支 `exp/m11-a3-trial`，工作树 `/tmp/octo-m11-a3`）；**未推送、未合入 `dev`、未打 tag**。
- 本轮新增解决：`instance/schedule.ts` 保留 `model:null` 清除语义；`httpapi/handlers/session.ts` 合并 dev traceId + 本分支 DSH runtime 投影/`inspectMessages`/非法行头（三个出口均过 `inspectMessages`），fork 传 `title`；`instance/session.ts` 运行时分 fork 传 `title`；`runtime/session-view.ts` `forkRuntimeSession` 支持 `title` 并写 projection title；`worker.test.ts`/`service.integration.test.ts` 补 provider/默认模型测试接线；`httpapi-bridge.test.ts` 保留 board cover 注释；生成物重生成。
- 验证结果（trial merge 后）：
  - **opencode typecheck：exit 0**；
  - **app typecheck：exit 0**；
  - **sdk typecheck：exit 0**；
  - **desktop typecheck：仍失败**（clean worktree 下 desktop 项目引用把 app 源文件按 desktop tsconfig 解析，`@/*` 别名无法解析；主工作区 desktop typecheck 为 exit 0）。已试给 desktop `tsconfig` 补 `@/*` paths：仅剩 `Window.api`/ElectronAPI 与 `fetch.preconnect` 两处 app/desktop 环境类型差异，已回退；确认不是本次合并引入的源码错误，属项目引用/声明消费问题，后续处理；
  - app `schedule-create-dialog.test.tsx` + `schedule-sidebar-section.test.tsx`：**5 pass / 0 fail**（分页回归已按 D-6 改为 history 映射，不再依赖标题前缀）。
- 尚未完成：desktop typecheck 修复、全量测试、perf 测试开关/断言适配（D-I4-1 两侧测试）、`event-buffer`/`global-event-resume` 与 EventReplay 的回归口径、A-4/A-5/A-6；A-7 正式集成仍需授权。

## 12. 第二百一十一批：trial merge 定向验证

- 追加本地提交 `e39a48aeb`（`exp/m11-a3-trial`）：dev perf 测试在 `beforeEach` 注入 `octo-perf-log=1`，D-I4-1「生产默认关 + 两侧测试都保住」落地。
- 定向测试结果（trial merge 后）：
  - app `schedule-create-dialog.test.tsx` + `schedule-sidebar-section.test.tsx`：**5 pass / 0 fail**；
  - opencode `test/schedule/worker.test.ts` + `test/server/httpapi-bridge.test.ts`：**39 pass / 0 fail**；
  - opencode `event-buffer.test.ts` + `global-event-resume.test.ts` + `event-replay.test.ts`：**30 pass / 0 fail**（EventReplay 与 EventBuffer 两套测试均通过，D-TM-1 回归未破坏）；
  - app `perf-log.test.ts` + `perf-log.sdk.test.ts` + `perf-log.m10.test.ts`：**38 pass / 0 fail**；
  - opencode/app/sdk typecheck：exit 0；desktop typecheck 仍失败（见 §11 诊断）。
- 尚未完成：desktop typecheck 项目引用/声明消费问题、全量测试、A-4/A-5/A-6；A-7 正式集成仍需授权。

## 13. 第二百二十批：desktop typecheck 修复

- trial 分支提交 `ae354b187`：`packages/desktop/tsconfig.json` 将 `@opencode-ai/app` 与 `@/*` 映射到 app `.ts-dist` 声明，保留 `references: [{ path: "../app" }]` 保证构建顺序。
- 验证：opencode / app / sdk-js / core / desktop typecheck **全部 exit 0**；clean worktree 不再把 app 源文件纳入 desktop program。
- 该修复只在 trial 分支；A-7 未授权，尚未合入主分支。
