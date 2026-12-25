# M12 执行台账

- 任务书：`docs/goal/OctoAgent_DSH_M12_工作台操作正确性与安全收口任务书_20261221.md`
- 分支：`exp/harness-base-switch`　起点 HEAD：`044d262aa`
- 状态取值：`DONE` / `WIP` / `BLOCKED` / `未执行`
- 规则：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本；未执行必须写明原因。

## 本批（2026-12-21）

> 已提交：`3149687ef`（M12 主体）、`6c3bee91f`（重新启用 DSH 标题模型生成）。
> 后续增量修复、测试与执行记录见 `docs/goal/deepseek-harness-migration/m12.1/README.md`。

| 条目 | 状态 | 执行记录 | 测试/证据 |
| --- | --- | --- | --- |
| **M12-1-1** 正式入口透传 trace 分页参数 | DONE | `agent-instances-entry.tsx` 新增 `workbenchReaders(composition)`，`traceFor` 透传 `(sessionID, fromSeq, limit)`，`planFor` 透传 ID 查询；入口使用 readers | `agent-instances-entry.test.tsx` 新增 “M12-1-1 the formal entry forwards timeline cursor parameters and id lookups”，断言 `trace("ses_a", 7, 500)` |
| **M12-0-1** 选择上下文 | DONE（核心） | `AgentDag` / `AgentDeliverables` 新增 `planId`：显式指定时精确匹配、找不到显示 `task.plan.unavailable`（或 loading），不再回退 `plans[0]`/其他 Agent；`AgentDeliverables` 执行者优先 `step.workerAgent`；`AgentInstancesEntryView` 通过 `planFor` 按 ID 拉取计划并合入 `planItems`；DAG / Deliverables / Inspector / Usage 共享 `planItems` 与 `selectedPlanID` | `agent-dag.test.tsx`、`agent-deliverables.test.tsx` 新增显式 planId 不回退测试；原有 196 项 task-center 测试通过 |
| **M12-0-2** 切换对象清理与迟到响应 | DONE（核心） | `selected`/`selectedPlanID` 变化清空 preview / previewVersions / uiChecks / currentVersions / 各类 error；`AgentDeliverables` 签收表单随 instance/plan 变化重置；trace/usage 响应仍按 instance 校验丢弃旧响应 | task-center 套件 196/0（含既有切换测试） |
| **M12-0-3** 批量操作只作用于可见项 | DONE | `global-task-center.tsx`：selection 与 `items()` 求交；操作前确认区列出任务名；`Promise.all` → `Promise.allSettled` 且逐项回执；仅失败项保留选中；切换筛选/范围自动丢弃不可见项 | `global-task-center.test.tsx` 新增隐藏项排除与逐项结果测试；8/8 |
| **M12-0-4** 签收版本约束 | DONE（前端 + 服务端） | 前端：预览记录内容版本，签收时若预览版本与当前不同则阻止并提示 `task.deliverables.signOffStale`；`passed=true` 需 detail，失败保留表单。服务端：新增 `src/runtime/approve-version.ts`，两栈 approve 路由重算 SHA-256 前缀并与 `files` 比对，不一致返回 409；HTTP API 声明 Conflict | `m12-approve-version.test.ts` 4/0；`agent-tasks-stop.test.ts` 新增双栈 409 测试（15/0）；`agent-deliverables.test.tsx` 新增加签收表单测试 |
| **M12-0-5** 未确认回执二次确认 | DONE | 任务中心丢弃回执需二次确认；`SubmitReceipts.clear` 取消对应 reconciler（registry 改 Map，按 session+message 索引）；重置 dispose 路径同步 | `submit-receipt-dispose.m10.test.ts` 新增 “clearing a receipt stops its reconciler”；`global-task-center.test.tsx` 更新为二次确认 |
| **M12-0-6** 分页状态随 scope 复位 | DONE | `loadingMore` / `cappedState` 随 scope/卸载复位；`shown` 改 `Map<planId, revision>`（A→B→A 旧响应不回退）；focus/visibility 仅在可见时刷新 | `session-task-plan.m8.test.tsx` 9/0 |
| **M12-0-7** 交付打包安全 | DONE（核心） | 新增 `deliverable-zip.ts` 的 `safeZipEntry` / `zipEntryPlan`：去绝对路径/盘符/`..`/`.`/反斜杠、重名加序号；`downloadAll` 使用条目计划并设 256MB 上限 | `deliverable-zip.test.ts` 3/0 |
| **M12-1-2** 单 Agent 分页状态 | DONE（核心） | 轮询与 loadMore 共用 cursor；按 selected 丢弃迟到响应；游标不推进时停轮询并显示 `task.timeline.stalled` + 重试；`appendTimelineEvents` 使用 `(agent,seq)` 去重 | 现有 entry 分页/SSE 测试 + 新 preload 下套件 |
| **M12-1-3** 合并模式每源状态 | DONE（核心） | 新增独立合并状态 `mergeSources/mergeEvents/mergeLoading/mergeLoadingMore/mergeError`，不再让合并 trace 污染 Inspector/Usage；每源保留 cursor/hasMore/error/lastSuccessAt；按 `(source,seq)` 去重稳定排序；显示“已同步 n/m 个 Agent”与失败源重试；合并模式可继续加载 | `timeline-events.test.ts` 3/0；entry 新增 merge 失败源与同步计数测试 |
| **M12-1-4** 请求放大治理 | DONE（核心） | plans/usage/familyUsage/trace 改稳定字符串 key（不再依赖每 2s 新对象）；usage/family 仅 Usage tab 可见时激活；titlebar 轮询在隐藏/无 session 时跳过；合并轮询仅在可见且仍有源需要时运行 | entry 测试（usage 点击后按需读取）；全 app 套件观察无新增失败 |
| **M12-1-5** 静默失败可见化 | DONE（工作台 + dock SSE） | 实例列表错误显示 `task.topology.loadError` + 重试；workbench 合并源错误/游标停滞可见；dock watch SSE 失败置 `streamError` 并显示已降级为轮询 | 新增 i18n key；typecheck 0 |
| **M12-2-1** board 第二写入者 | DONE（按 D2 建议 (a)；**M13 由 D-121 收窄**） | `profile.ts` 追加顶层 patch `- id: tool-agent-team / disabled: true`，模型不再见 `team_task_*`；产品 bridge 仍可用 `agent-team` 服务。M13 起该全局禁行被移除：Team 工具由 DSH 按根会话模式动态开关，legacy 引擎通过 `tools.restrict` 掩码隔离 | `profile.test.ts` 断言两种版本 profile 均包含该禁行（M13 已改为断言不包含） |
| **M12-2-2** 命令证据绑定执行器 | DONE（含偏差说明） | `evidence.ts` 增加 `isCommandTool`（当前仅 `bash`）；`TaskPlan.complete` 在 command 判词下要求 `evidence.tool` 为命令执行器；命令比对改空白规范化；`TaskPlan.run` 不再伪造 `internal-runner` 证据（改为受信宿主直调，不要求证据） | `task-plan.test.ts` 新增非命令工具证据被拒测试；40/0 |
| **M12-4-1** app 测试基础设施 | DONE（核心）+ 发现 | 根因不是 `mock.module` 本身：任何测试先导入 `.tsx` 但未注册 Solid 转换，Bun 会用 React JSX 缓存该模块，导致后续 Solid DOM 测试渲染出空树。新增 `packages/app/solid.preload.ts` 全局 Solid JSX 转换；移除 comments/terminal/file-tree 测试中不再需要的全局 mock。**全量 `./octoapp` 从 2161/278/3 改善为 2439/27/1**（剩余 27 为 studio/settings 等陈旧断言，尚未逐个处理） | 全量命令见下；typecheck 0 |
| **M12-4-2** CI 对齐 | WIP | `packages/app/package.json` 新增 `test:octoapp` / `test:octoapp:ci`，给 voice/studio 脚本补 `--preload ./solid.preload.ts`；CI unit job 增加 `test:octoapp:ci`；DSH job 从 `0.2.2-rc.5` 改为 `0.3.0-rc.2`。**未在 CI 实跑**（用户范围内不做 CI 实跑验证）；desktop 测试与 app e2e 空壳未处理 | 尚未实跑 |
| **M12-2-3** board 写补偿/对账 | DONE（核心） | `plan-board.ts` 在 complete/fail/cancel/interrupt/resume/dispose 写 board 前持久化 `boardPending` op，成功后移除；`replayBoardPendingOps` 按当前 revision 幂等重放；`recoverInterruptedBoardPlans` 候选纳入“仅有 pending op”的计划并先重放；`createBoardPlan` 失败时逆序删除已建 DSH 任务 | `m11-b3-plan-board.test.ts` 新增 2 条（失败后恢复重放、孤儿任务清理）；22→23 pass。**未做**：`deferred` 重试上限/升级 needs-operator |
| **M12-2-4** 单写守卫与 force | DONE（核心） | `TaskPlan.forceStep` / `disposeStep` 增加 `assertLegacyWrite`（`pause` 保持放行：pause 路由在 board 分发前调用它，加守卫会破坏 board 暂停）；新增 `forceBoardStep`（先释放 board 任务再在 `withBoardWrite` 下写 grant）；两栈 `force` 路由对 board 计划走 `forceBoardStep` | `m11-b3-plan-board.test.ts` 新增 board 计划只能经 adapter confirm 的测试（含 legacy 调用被拒） |
| **M12-2-5** 停止与续跑语义 | DONE（核心） | `service.ts` 新增 `stoppedWorkspaces` 与 `releaseLeaseSweepIfIdle`：显式 `stopRuntime` 记录停止工作区并取消无 runtime 时的 lease 轮询；`continueRecoveredPlan` 遇到已停止工作区放弃；最后一个 runtime 退出时释放 timer；显式 `startRuntime` 清除停止标记 | typecheck + runtime 套件（in-tree 589 pass / 242 skip / 0 fail）；未做真实 DSH 子进程停止后不再复活的长时验证 |
| **M12-2-6** 审批与桥对齐 | DONE | 审批成功路径检查 `inflight.cancelled`；`task-bridge` / `agent-bridge` / `mcp-bridge` 改用 `tokenMatches` 与共享 `readBody`（16MB 上限）；`octo-runtime` 控制面改 `res.on('close')` 并在 `writableEnded` 时不 abort | 桥与审批 6 个套件 46 pass / 9 skip / 0 fail；`m9-tool-bridge-abort` 仍为 skip（既有环境条件） |
| **M12-2-7** 桌面 IPC 同族校验 | DONE（核心） | `ipc.ts`：删除全局 `ignore-certificate-errors` / `NODE_TLS_REJECT_UNAUTHORIZED=0`；pattern 三个处理器与 `get-skill-content` 加 `isSafePathSegment`；worktree 系列 `srcPath` 过 `trustedWorkspaceRoots`/tmps 根；`git-command` 参数白名单（拒绝 `ext::`、`--upload-pack` 等）并改传校验后的 argv；`pipeline-request`（公网或配置 API host）与 `capture-page`（公网或 51856 预览服务）URL 限制；`write-file` 过 `assertPathUnderRoot`；`open-path`/`import-shared-session` 目标过允许根；`page-capture` 资源抓取做同策略过滤；`preview-server` `/history` realpath 归属 + decode 容错 | `ipc-file-security.test.ts` harness 场景 52→64，**65 pass / 0 fail**（含 M1–M12 新场景）；desktop 全量 **350 pass / 0 fail**（31 files） |
| **M12-2-8** 预览沙箱收口 | DONE（核心） | 新增 `shared-session-marks.ts`，分享/便携导入时标记会话；`html-renderer.iframeSandbox` 传 `shared: isSharedSession(props.sessionId)`；`OWN_AI_SANDBOX` 收紧为 `STRICT_SANDBOX`（D-SEC-4①） | 新增 marks 测试 + preview-sandbox 测试 8 pass / 0 fail（含更新后的严格期望）。**未做**：iframe CSP `default-src 'none'`/`referrerpolicy` 与 `ui-consistency` 超时语义；OWN_AI 严格化未做 GUI 实机回归 |
| **M12-3（部分）** 主题 / a11y / 能力镜像 | WIP | 任务中心与工作台面板硬编码 `#fff` 改主题 token；时间线/交付/用量/Inspector 错误块补 `role="alert"`；工作台 `tablist` 增加 `aria-controls`、面板 `role="tabpanel"`，时间线 `<select>` 补 `aria-label`；`runtime-capability.diffEmptyTextKey` 不再把 DSH 空 diff 标成“不可用”（后端 `session.diff` 已 supported）并更新测试 | `agent-task-center` + `runtime-capability` 定向 **212 pass / 0 fail**；全 app 套件见下 |
| M12-3 其余（15 locale task.* / DAG 定位与长列表 / 任务中心跳转 / 用量口径 / 定时任务可见性） | 未执行 | 台账留待后续批次 | |
| **M12-2 收尾** | 部分 | `mcp-config-write` 仍允许渲染进程直接写 MCP command（D4 未裁决，建议主进程确认）；`html-to-pdf` 内嵌资源未做 URL 限制；`pipeline-request` 配置 host 例外保留 | |
| M12-4-3…4-7 | 未执行 | 台账留待后续批次 | |

## 测试证据（本批）

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| app task-center + receipt | `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts ./octoapp/components/agent-task-center ./octoapp/context/submit-receipt-dispose.m10.test.ts` | 202 pass / 0 fail（28 files） |
| app 全量 `./octoapp` | 同上，路径 `./octoapp`（pinned bun 1.3.13） | **2440 pass / 27 fail / 1 error**（2467 tests / 237 files，97.03s）；相比基线 2161/278/3 大幅收敛（M12-3 部分改动后复跑见台账末尾） |
| opencode M12 + runtime/server 定向 | `bunx --bun bun@1.3.13 test test/runtime/m12-approve-version.test.ts test/runtime/task-plan.test.ts test/runtime/profile.test.ts test/server/agent-tasks-stop.test.ts` | 59 pass / 0 fail |
| app task-center + receipt（第 2 轮后） | 同上 | 202 pass / 0 fail（28 files）；shared-session-marks + preview-sandbox 8 pass / 0 fail |
| runtime in-tree 全量（第 2 轮） | `packages/opencode` `bunx --bun bun@1.3.13 test test/runtime --timeout 600000` | **589 pass / 242 skip / 0 fail**（831 tests / 103 files） |
| desktop 全量（第 2 轮） | `packages/desktop` `bunx --bun bun@1.3.13 test --timeout 300000` | **350 pass / 0 fail**（31 files）；security harness 场景 64，65 pass / 0 fail |
| opencode 定向（第 2 轮） | m12-approve-version / task-plan / profile / m11-b3-plan-board / agent-tasks-stop / approval / bridges | 全部 0 fail（task-plan+profile 40、plan-board 23、bridge/approval 46+9 skip、server 15） |
| typecheck | `packages/app`、`packages/opencode`、`packages/desktop` `bun typecheck` | 均 exit 0 |
| app 全量复跑（第 2 轮，M12-3 部分改动后） | pinned bun 1.3.13，`./octoapp` | **2440 pass / 27 fail / 1 error**（2467 tests / 237 files，96.37s），无新增失败 |

## 偏差与说明

1. **M12-2-2 的“无结构化退出码视为 unknown”未采用**：DSH 0.3 的 bash 仍只在非零退出时渲染 `[exit code: N]`，干净退出无标记；若按任务书把“无标记”改为 unknown，所有正常成功的 bash 无法支撑 command 判词且会破坏既有有用路径。本批改为“证据必须来自命令执行器 `bash` + `exitCode` 有效”，并保留清洁退出判 0。风险（DSH 未来改变渲染）记入后续复核；`readExitCode` 的渲染依赖仍在。
2. **D2 按建议 (a) 落地**（禁用 `tool-agent-team`）。如需保留原生 team 工具，应改走 (b)：合并视图禁止把 board `completed` 直接映射为 `succeeded`。
3. **M12-4-1 根因修正**：GPT/前一轮评审归因为 `mock.module` 污染，实测主因是 JSX 转换缓存；`mock.module` 仍需清理（submit.test 仍保留部分 mock），但不是 278 失败的唯一来源。剩余 27 条与 9 条条件依赖/陈旧 studio 测试请下一批逐个处理。
4. **后续状态**：本批已提交为 `3149687ef`、`6c3bee91f`（未 push，延续用户"不推送、不合入"的裁决）；M12.1 的增量修复见 m12.1 台账。

## 建议下一批

1. M12-2-5 / 2-6（停止语义、审批与桥鉴权）——小改动、高收益。
2. M12-2-3 / 2-4（board 写 outbox/补偿、force board 路径与单写守卫扩展）。
3. M12-2-7 / 2-8（桌面 IPC 同族校验、预览沙箱 `shared` 接线与 `OWN_AI_SANDBOX` 收紧）——安全面仍开放。
4. 剩余 27 条 app 失败按文件归因修复（studio/settings 等），并处理 `submit.test.ts` 的 router SDK mock。
