# exp/harness-base-switch 分支评审（2026-12-21）

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-21 |
| 分支 | `exp/harness-base-switch`，HEAD `044d262aa`（M11 第三百八十批） |
| 基线 | `origin/dev`，merge-base `aab55d6d88`；ahead 893 / behind 226；826 文件 +185,050 −1,990 |
| 相对上一轮评审（`02bd77c9c`，2026-12-18） | 新增 610 提交 / 549 文件 / +61,251 −2,365（M10 + M11 全部） |
| 方法 | 主代理读账本与未提交改动 + 6 个只读子代理（runtime 后端、工作台 UI、其余 UI、桌面安全/打包、测试与账本、架构）逐文件读码；主代理复验：git 事实、`packages/app` 与 `packages/opencode` `bun typecheck` 均 exit 0 |
| 证据标记 | ✅ = 主代理亲自核验；◻ = 子代理读码给出文件:行号，未逐条复现；▲ = 待实机/待验证 |
| 未提交改动 | 15 文件（+146 −59），见 §5 |

---

## 0. 结论摘要

1. **底座切换与 M10/M11 的工作量是真实且大体可用的**：runtime 全量在真实 DSH 0.3 上可复现全绿（子代理实测 755 pass / 1 skip / 0 fail），desktop 338/0，server in-tree 317/1/5，app 单文件隔离跑基本全绿。上一轮评审列的 15 项问题里 **11 项已实质修复**（推理档位、实验路由守卫、收据终局、`sync.error`、event-bridge Map 泄漏、记忆抽取 single-flight、删除会话不再 `rmSync`、嵌套 `atomic`、`authorizePlanAccess` realpath、transport 上限、审批 always/超时）。
2. **风险重心已经转移**：从"能力缺口"变成"**同一份计划状态有两个写入者，其中一个是模型**"。产品计划默认写 DSH board，但原生 `team_task_*` 工具仍对模型可见，读合并会把 board 的 `completed` 直接当作产品 `succeeded`，**绕过 fence / verification / evidence / 副作用确认**。这是当前唯一一处产品不变量可被模型旁路的路径。
3. **第二个高危面是"证据可自证"**：`kind:"command"` 证据不绑定命令执行器，模型用任意带 `command` 入参且 metadata 带 `exitCode:0` 的工具即可让副作用步骤"验证通过"。
4. **桌面 IPC 仍有成片的漏加校验**：pattern 三兄弟（任意读）、worktree 系列 `srcPath`（任意读/移动）、`git-command` 参数（git `ext::` / `--upload-pack` 命令执行）、`pipeline-request` / `capture-page`（SSRF 读通道）、全进程 `NODE_TLS_REJECT_UNAUTHORIZED=0`。账本写"R-163 残留关闭"与代码现状不符。
5. **账本的"完成度"不可信**：同一份 `m11/README.md` 里 C-1…C-7 同时被标 DONE 与 BLOCKED/WIP；AT-10/AT-11/AT-26 的"达成"与 `AT_CHECKLIST.md` 直接对立；DSH 模式 server 失败数被写少 5 条；两个 fourway 审计脚本只查 token 是否出现，实测 exit 0 却漏掉全部矛盾。
6. **app 全量的 278 fail 是测试污染，不是回归，但它意味着 app 目前没有回归检测能力**：92% 由 5 个文件的全局 `mock.module("@solidjs/router")` 跨文件污染造成，3 个整文件因此完全没加载；这个数字被当"已知基线"冻结了约 150 批，从未按文件归因。
7. **CI 与账本证据基本脱节**：账本核心证据（app `./octoapp` 全量、desktop 全量、DSH 0.3 runtime）CI 一个都不跑；CI 的 app e2e 是 0 用例空壳；CI 的 DSH 门禁还锁在 `0.2.2-rc.5`，与分支目标 0.3 相反。
8. **UI 侧最影响用户的三个缺口**：繁体中文等 15 个 locale 下整个任务中心回退成英文；切换 Agent 后残留上一个 Agent 的预览/UI 检查/签收版本/错误；`/make` 路由下四视图 Workbench 不可达（R-168，受保护文件）。

---

## 1. 有哪些问题

### 1.1 P0（数据丢失 / 越权 / 重复执行 / 静默错误）

| # | 问题 | 位置 | 说明 |
|---|---|---|---|
| P0-1 | **board 第二写入者可旁路产品不变量** ◻ | `runtime/profile.ts:202-235`（未禁 `tool-agent-team`）、`runtime/plan-board.ts:569-586`（读合并） | 模型可见 `team_task_create/update` 与 9 个 `octo_plan_*`；`statusBoardPlan` 把 board `completed` + overlay `queued/running` 直接合并为 `succeeded`（:576-578），跳过 fence/verification/evidence。`readyBoardPlan`(:610-623) 在合并视图上算依赖 → **执行中的步骤下游已 ready**，可并行/重复执行副作用步骤 |
| P0-2 | **命令证据不绑定执行器，验证可伪造** ◻ | `runtime/event-bridge.ts:442-461, 922-940`、`runtime/evidence.ts:48`、`runtime/task-plan.ts:945-984` | `kind:"command"` 仅由"exit_code 非空"推导；`evidence.command` 取自任意工具入参；`complete` 只比字符串相等、不校验 `evidence.tool`。DSH 若改 bash 渲染（不再追加 `[exit code: N]`），任何非 error 的 bash 结果都算 exit 0 的命令证据 |
| P0-3 | **桌面 IPC：pattern 三兄弟任意文件读** ◻ | `desktop/src/main/ipc.ts:1810-1853` | `get-pattern-file` / `-preview` / `-assets` 直接 `join(patternDir, filename)`，无 `isSafePathSegment`（只有 `get-pattern-index` 被修过）；preload 全暴露 |
| P0-4 | **worktree 系列 `srcPath` 完全未校验** ◻ | `ipc.ts:720-754, 795-817, 823-862, 867-902` | R-166 只收口了"落点"，源路径直接进 `copyFile`/`rename` → 用合法 `baseDir` 把 `~/.ssh/id_rsa` 拷进工作区再读出；`move-pending-upload-to-session` 可把根外文件移走 |
| P0-5 | **`git-command` 参数未校验 → 命令执行** ◻ | `ipc.ts:944-982` | 只白名单子命令名；`remote add x ext::sh -c …` + `pull x`、`--upload-pack=` / `--receive-pack=` 均由 git 自身语义执行命令，且 `execFile` 传的是原始 `args` 而非校验过的 `rest` |
| P0-6 | **全进程关闭 TLS 校验** ◻ | `ipc.ts:46-47` | `ignore-certificate-errors` + `NODE_TLS_REJECT_UNAUTHORIZED=0` 在模块加载即生效，覆盖主进程所有 `net.fetch` 与 sidecar（`server.ts:263-265` 复制 `process.env`）；与仓库自认的代理 MITM 场景叠加 |
| P0-7 | **ZIP 打包路径穿越（Zip Slip）** ◻ | `app/octoapp/components/agent-task-center/agent-instances-entry.tsx:413-422` | `zip.file(path, bytes)` 的 `path` 来自 `step.result.files`（Agent 产出），无规范化；`../../.ssh/authorized_keys` 条目解压后写出目录外 |
| P0-8 | **分享来源的预览仍走宽松沙箱（`shared` 从未接线）** ◻ | `pages/make/components/result-viewer/html-renderer.tsx:1437-1444`、`preview-sandbox.ts:28-61` | `previewSandbox()` 定义了 `shared` 分支（严格沙箱），唯一调用点从不传 `shared` → 分享导入会话的产物拿 `OWN_AI_SANDBOX = allow-same-origin allow-scripts`，可读 `parent.api.awaitInitialization()` 拿 sidecar 凭据。insight 侧同款已用 blob URL + 严格沙箱跑通，说明 make 侧可收紧 |
| P0-9 | **切换会话后"继续加载"永久失效** ◻ | `agent-task-center/session-task-plan.tsx:134, 472, 496, 563-582` | `loadingMore` 只在 `loadMore` 的 `finally` 复位；scope 切换/卸载把它置 `disposed` 且不复位 → 之后 `loadMore` 在 `:472` 直接 return，按钮可点但永远无反应 |
| P0-10 | **项目任务中心可一键丢弃未确认回执** ◻ | `agent-task-center/global-task-center.tsx:346-353` | 会话内组件要求二次确认，任务中心一点即删；`SubmitReceipts.clear` 还不 cancel 对应 reconciler（`context/submit-receipt.ts:115-118, 281-339`），轮询会把已删的行写回 |
| P0-11 | **切换 Agent 后残留上一个 Agent 的预览/检查/版本/错误** ◻ | `agent-instances-entry.tsx:144-158, 355, 453, 465` | 8 个 signal 无任何 `selected()` 变化重置；`currentVersions` 按文件路径累积 → 同名 `index.html` 会用上个 Agent 的摘要判"版本已变化" |

### 1.2 P1（正确性 / 一致性 / 安全面）

**后端编排**
- board 两阶段写非原子、无补偿：仅 `claimBoardStep` 有反向补偿，`complete/fail/cancel/interrupt/resume/dispose` 失败只写 `boardSyncState:"failed"` 并抛出（`plan-board.ts:189-269, 285-456`）；幂等分支不重试 board 写（`task-plan.ts:931-935`）→ overlay 终态、board 永久 `in_progress`，依赖在 board 侧永久阻塞 ◻
- `createBoardPlan` 失败不回收已建 DSH task（`plan-board.ts:99-132`）→ board 孤儿任务 ◻
- `recoverInterruptedBoardPlans` 候选条件是"overlay 有 running 步骤"（:469），overlay `queued` + board `in_progress` 的崩溃态**永不恢复**；board 冷时 `deferred` + 60s sweep 无限重试（:491-494、`service.ts:148-178`），无升级到 needs-operator 的路径 ◻
- 单写守卫只挡 `status`（`task-registry.ts:108`）；`pause/setPhase/forceStep/approveStep/checkpoint/milestone/markWaiting/markBlocked/beginCancel` 均无 `assertLegacyWrite`，且 `force` **没有** board 对应实现，产品路由直接调 `TaskPlan.forceStep`（`server/routes/instance/agent-tasks.ts:383`）→ "确认放行"后 board 状态不变、CAS 失败 ◻
- `stopRuntime` 不清 `leaseTimer`（`service.ts:148-178, 1138-1148`），sweep 会在用户停止后经 `continueRecoveredPlan` → `startRuntime` **重新拉起 DSH 子进程**并自动续跑副作用步骤 ◻
- `accepted` 派发记录被 `bumpRecoveryEpoch` 孤立（`task-plan.ts:1888`、`dispatch.ts:179-185`、`service.ts:256-273`）→ 同一计划重复提交"继续"turn，busy 计数叠加、runtime 不可回收 ◻
- 审批取消竞态 fail-open：`approval.ts:236` 成功路径不检查 `inflight.get(id)?.cancelled`（失败路径才检查）◻
- `task-bridge.ts:105` 仍用 `!==` 比 token 且 `readBody` 无上限（:75-80），`agent-bridge.ts:109`、`mcp-bridge.ts:543` 同样 —— M10-A-7 的加固漏了这三处 ◻
- 控制面 `req.on("close")` 在 `await readBody` 之后注册，Node ≥16 下事件已过 → **abort 永不触发**（子代理本地复现）；应改 `res.on("close")`（`octo-runtime/index.js:1499`）◻
- `TaskPlan.run` 是死代码且自证证据（`task-plan.ts:1587-1655` 用 `tool:"internal-runner", exitCode:0` 写证据后 `requireEvidence` 完成）◻
- 投影刷新失败仍 `markProjectionRead`（`read-model.ts:195-201`）、`setRoute/setAgentPreset` 静默 no-op 致 `route-unknown` 阻塞（`service.ts:293-298`）—— 上一轮已指出，仍在 ◻
- 性能：`TaskPlan.list` 每任务 2 次 resolve + 每计划一次全量 `status`；`task-bridge` 列表对每个任务跑 `authorizePlanAccess`（内含全扫描）；`readTokenUsage` 为一个会话 `listAllSessions()` 全量分页；board 写用 `runtimeForSession`（可能启动新 runtime 且不打 busy 标记，长耗时期间可被 LRU 回收）◻

**桌面 / 打包**
- `pipeline-request`（`ipc.ts:2051-2061`）与 `capture-page`（`ipc.ts:2043-2048` → `page-capture.ts:232-268`）URL 全由渲染进程给、无 `assertRemoteHttpUrl` → SSRF 读通道（R-166 的 URL 策略只覆盖 `download-resource*`）◻
- `write-file`（`ipc.ts:1134-1152`）只做词法子串白名单 + 目标 `lstat`，无 `assertPathUnderRoot`/祖先软链校验 → 经软链逃逸写 ◻
- `open-path` 不带 `app` 时对任意绝对路径 `shell.openPath`（`ipc.ts:609-618`）→ 与 P0-4 串联可执行本地文件 ◻
- `import-shared-session` 的 `directory` 只查绝对路径（`ipc.ts:405-442`）→ 任意目录创建与写入 ◻
- `mcp-config-write`（`ipc.ts:1657-1685`）允许渲染进程写任意 MCP `command` → 与 P0-8 串联即任意命令执行 ◻
- 预览服务器 `/history/**`：`preview-server.ts:59-80` 常驻 `ACAO-Headers: *`、origin 放行任意 `localhost/127.0.0.1/file://app://`、`stat`+`createReadStream` 跟随软链、`decodeURIComponent` 未包 try ◻
- R-159 未关闭：`OWN_AI_SANDBOX` 仍 `allow-same-origin allow-scripts`（`preview-sandbox.ts:28`）◻
- 打包可复现性：`OCTO_DSH_SOURCE` 无内容校验和、`OCTO_DSH_VERSION` 可静默覆盖版本钉子、`stagedAt` 破坏字节级可复现；`verify-packaged-runtime.mjs:26-36` 多 `.app` 时可能校验错包且不校验和；`runtime-env.ts:83-102` bundled Node/DSH 缺失时静默回落（"看起来正常但没跑 DSH"）◻
- `process.ts:143-155` 把 `...options.env` 展开在 `OCTO_RUNTIME_TOKEN` 之后 → 调用方可覆盖 token / `DSH_TELEMETRY_DISABLED` ◻
- `ipc-file-security.test.ts:65-68` 把场景数硬编码为 52，且 52 个场景**完全未覆盖** P0-3/P0-4/P0-5 与上述 P1 —— 这正是"文档说 R-163 已修"与代码现状差距的来源 ◻

**工作台 UI**
- 单槽 revision 记忆致过期快照覆盖（`session-task-plan.tsx:152-153, 208-231`）：选 A→B→A 时 A 的慢响应直接覆盖 ◻
- SSE 每个事件（含 `ping`/`connected`）都触发整份 plan 重拉，无过滤/去抖/in-flight 合并（`session-task-plan.tsx:376-390`、`context/agent-task.ts:286-342`）◻
- 项目任务中心 `selected` 不随列表变化求交 → 批量暂停/取消可作用于已不可见计划；`Promise.all` 部分失败只显示 `String(error)`（`global-task-center.tsx:113, 156-163, 433-505`）◻
- 汇总基于 `scopedPlans()`、列表基于 `items()` → 筛选后计数与列表矛盾（`global-task-center.tsx:120-126, 302-317`）◻
- 交付/DAG 在匹配不到 Agent 时回退 `plans[0]`，且 `agentLabel` 用 `instance.title` 优先于 `step.workerAgent` → **把别人执行的步骤署名为当前 Agent**（`agent-deliverables.tsx:113-114, 219-231`、`agent-dag.tsx:36-52`）◻
- 时间线重复事件：初始资源与 2s 轮询并发时 `timelineEvents()` 直接拼接不去重，`data-agent-timeline-event={seq}` 键冲突（`agent-instances-entry.tsx:290-309, 472-502`）◻
- 合并 Agent 模式只取首页且 `onLoadMore` 传 `undefined`、无截断提示（`agent-instances-entry.tsx:178-201, 615-617`）◻
- 三处并存的 `/agent-instances` 拉取 + 各自 2s 定时器（titlebar / 侧栏 / 每个 `AgentTopology`），非会话页仍空转（`agent-instances-entry.tsx:756-769`、`agent-topology.tsx:292-298`、`titlebar-simple.tsx:453`）◻
- "在 DAG 中查看"事件不带 sessionID，两个入口同时响应，titlebar 那份在 `selected()===undefined` 时取 `instances[0]` → 可能指向错误会话（`agent-instances-entry.tsx:117-132`、`workbench-link.ts:9-13`）◻
- 交付页签收不校验说明即可"通过"（服务端会拒），失败后还先关掉表单（`agent-deliverables.tsx:648-659`）◻
- 拓扑把全 succeeded/failed/cancelled 的节点显示成"空闲"（`agent-topology.tsx:117-133`）；实例状态会覆盖仍在 running 的步骤（:212-218）◻
- 用量 Cost 用 `instance.model` 的**当前**目录价算整个会话（`agent-usage.tsx:93-105`），而 Inspector 专门展示中途切模型 → 口径错误；`passRate` 把"部分完成"计入失败分母且 UI 未说明（:202-226）◻
- 签收前为算版本摘要**全量下载**所有 `result.files`，无大小/数量上限（`agent-instances-entry.tsx:346-357`）◻

**其余 UI**
- 定时任务按 surface agent 过滤（`components/schedule-content.tsx:47-53, 321, 331`），而 `tool/schedule.ts:81` 用对话里的 agent → 非 `octo_insight`/`octo_make` 的任务在两个入口都不可见、无法删除/停用 ◻
- 侧栏定时会话索引受 `limit(200)` + `innerJoin` 限制（`hooks/use-schedule-sessions.ts:78-84`、`src/schedule/schedule.ts:268-292`），超过 200 次执行后老会话不再被识别；代码注释与实现不符 ◻
- 终端面板接线测试是源码字符串断言（`pages/session/terminal-wiring.test.ts:8-39`），删调用留字符串即可通过 ◻
- `sdk.directory` 为空时终端会留下一个空目录 workspace 缓存并占 LRU 名额（`context/terminal.tsx:390, 437-447`）◻
- app 侧能力镜像已漂移：服务端 `capability.ts:37` 已把 `session.diff` 标 `supported`，`utils/runtime-capability.ts:155-163` 仍断言不可用，测试断言的正是过期语义 ◻
- DSH 判定靠 `slug` 前缀 `dsh-`（`utils/runtime-capability.ts:18, 43-46`），漏判时直接暴露原始 501 ◻
- `queued-model-switch.ts:58-63` 无界 1.5s 轮询 ◻

### 1.3 P2（质量 / 可维护性 / 体验）

- 15 个非中英 locale 无 `task.*`（en/zh 各 402 key，其余 15 个为 0），`i18n/parity.test.ts:22-30` 只校验 2 个无关 key ◻
- 大量原始枚举与 UTC `toISOString()` 直接上屏（`agent-inspector.tsx`、`agent-timeline.tsx:34-38`、`agent-deliverables.tsx:524,573`）；`session-task-plan.tsx:876` 的 `title` 显示 `blocked · signoff` 内部标识；`task-plan-card.tsx:698` 硬编码 "DAG" ◻
- 错误块缺 `role="alert"`（时间线/用量/交付/Inspector 都没有，dock 有）；`role="tablist"` 无 `tabpanel`/`aria-controls`/方向键；关闭预览后焦点丢失；多处 `<select>` 无 `aria-label` ◻
- `global-task-center.tsx:184`、`agent-instances-entry.tsx:507` 硬编码 `background:"#fff"` → 深色模式破功 ◻
- 虚拟列表：`task-plan-card.tsx:612-662` spacer 未计 `gap:2px`（500 步约 1000px 漂移）、行高只量一次、viewport 无 `ResizeObserver`；`agent-dag.tsx:33, 303-317` 写死 `listRowHeight=84` 而节点内容变高 → 行重叠；`:515-524` 大计划分支下"显示更多"是死控件且 `visibleEdges()` 与虚拟化窗口不一致 ◻
- 性能：`agent-dag.tsx:83-124` `criticalPath` O(n²)、失败节点渲染重复调 `impact()`；`agent-timeline.tsx:415-439` 产品事件段无分页/虚拟化且每 2s 全量重建；`agent-inspector.tsx:280-429` 全量渲染 checkpoints/toolCalls/messages；选中变化时对每个实例同时拉 usage + 完整 trace 只为算 reasoning tokens ◻
- 组件体积与重复：`session-task-plan.tsx` 1136 行、`task-plan-card.tsx` 1066 行、`agent-instances-entry.tsx` 834 行，样式全内联，`statusKey/acceptanceKey/chip/button` 在 3–4 个文件重复；`agent-dag.tsx:189` 用本地化字符串当 Map key ◻
- "源码文本断言"型测试：`m11-0-8-coverage.test.ts` 全文 `toContain`、`terminal-wiring.test.ts`、`preview-sandbox.test.ts:52-56`（未断言 `shared` 被传）→ 重构假失败、行为回归假通过 ◻
- 后端风格：`as never` / `as unknown as`（`task-plan.ts:38`、`plan-tools.ts:141-143`、`tool-bridge.ts:302`、`model-bridge.ts:309`）、空 `catch {}`（`octo-runtime/index.js:377-379,430-432`、`read-model.ts:262`、`session-resolve.ts:56-59`）、死代码（`control.ts:257-259` `rename` 无调用方、`control.ts:253-263` 与 `569-581` 两套同路由方法）◻
- 启动快照残留：`octo-model-bridge/index.js:52-66` 目录只取一次（新增 provider 需重启）、`octo-agent-presets/index.js:65-68` 新增 agent 需重启、`tool-bridge.ts:180-181` provider/model 桥启动期固定 ◻
- 其余：`session-share-preview.tsx:196,213` 仍硬编码中文；`grouped-sidebar.tsx:110-111` 编辑分组弹窗用 `createGroup` 文案；`submit-receipt.ts:315-343` pending 占位永不过期、`:230` `JSON.parse` 无保护；`transport.ts:184-208` `request` 无默认超时；`octo-runtime` `pendingDispatchJobs` 进程内 Map（子进程重启后 `JOB_NOT_FOUND`）、SSE `broadcast` 无背压 ◻

---

## 2. 还有哪些要做的

### 2.1 必须先做（阻断"可长期维护"）

1. **堵住 board 第二写入者**（P0-1）。二选一并写进 ADR：(a) profile 里 `disabled` 掉 `tool-agent-team`，产品成为唯一写入者；(b) 保留原生工具，但读合并**禁止**把 board `completed` 直接映射成产品 `succeeded` —— 必须回查 overlay 的 verification/evidence/fence，缺失则置 `awaiting_disposition` 进统一处置中心。
2. **命令证据绑定执行器**（P0-2）：`Evidence.record` 落 `tool`，`complete` 强制 `tool` 属命令执行器白名单；"无 `[exit code: N]` 标记"从"视为 0"改为 `unknown`（只能落 `kind:"tool"`，永不支撑 command 判词）。
3. **board 写路径可补偿/可对账**：持久化 outbox（overlay 先写 `pendingBoardOp`，成功后清）+ 幂等分支检查 `boardSyncState !== "linked"` 时重放；`createBoardPlan` 失败回收已建 task；把"overlay 终态 + board 未收敛"纳入恢复候选；`deferred` 增加上限并升级 needs-operator。
4. **桌面 IPC 补齐同族校验**（P0-3/4/5 + P1 SSRF 面）：pattern 三兄弟与 `get-skill-content` 加 `isSafePathSegment`；worktree `srcPath` 过 `assertPathUnderRoot`；`git-command` 逐项白名单 `rest[1..]` 并显式拒 `--upload-pack`/`--receive-pack`/`ext::`，`execFile` 改传 `rest`；`pipeline-request` / `capture-page` 过 `assertRemoteHttpUrl`；`write-file` 改 `assertPathUnderRoot`；`open-path` 目标过根校验；`import-shared-session` 的 `directory` 走工作区根校验；`mcp-config-write` 加主进程确认；`/history` 做 realpath 归属 + origin 收敛；删除全进程 TLS 校验关闭（或改为按 host+指纹定向放行）。同步给 `ipc-file-security` harness 补对应场景（当前 52 个场景一个都没覆盖）。
5. **预览沙箱收口**（P0-8）：`iframeSandbox()` 接上"会话来源 = 分享"信号并断言 `shared` 生效；按 D-SEC-4-2 把 `OWN_AI_SANDBOX` 换成严格值（bridge 已全部走 postMessage）。
6. **工作台 P0 三连**（P0-9/10/11）：`loadingMore` 随 scope 复位；任务中心丢弃未确认回执需二次确认且 `clear` 时 cancel reconciler；`selected()` 变化时清空 preview/uiChecks/currentVersions/各 error。
7. **CI 与账本对齐**：让 CI 真正跑 `./octoapp`（或至少 `agent-task-center`）、desktop 测试与 DSH **0.3** runtime；把 `test.yml:243/256` 的 `0.2.2-rc.5` 改成 0.3（或双跑）；补一条"意外 skip 即失败"的本地护栏（账本命令写法不统一时 runtime 会静默 skip 27%）。

### 2.2 接着做（正确性 / 收敛）

8. 修 5 个 `mock.module("@solidjs/router")` 污染源（`context/comments.test.ts:8`、`context/terminal.test.ts:11`、`hooks/use-tab-model.test.ts:50`、`components/prompt-input/submit.test.ts:61`、`components/file-tree.test.ts:8`）→ 一次性回收 257 条失败；再修 `settings-memory-list.test.ts` 的 `--conditions=browser` 依赖（9 条）与 4 个陈旧 studio 测试（12 条）。
9. 单写守卫从"是否改 status"扩到"是否改 board 权威字段"，并给 `forceStep` 实现 `forceBoardStep`；其余 pause/cancel/checkpoint/milestone/markWaiting/markBlocked 补 `assertLegacyWrite` 或 board 对应实现。
10. `stopRuntime` 清 `leaseTimer` + 记录"显式停止"避免 sweep 复活；`recoverInterruptedPlans` 在 `bumpRecoveryEpoch` 前先 reconcile 未终态 `accepted`。
11. 审批成功路径也检查 `cancelled`（`approval.ts:236`）；`task-bridge` / `agent-bridge` / `mcp-bridge` token 改 `timingSafeEqual` + body 上限；控制面 abort 改 `res.on("close")`。
12. 更新或删除 5 条断言旧 Cloudflare 代理行为的 `httpapi-ui.test.ts`（7 个月陈旧，R-132），并给 web UI 认证通过路径补有效覆盖；把 DSH 模式下 4 条测试隔离失败与 1 条用户豁免的 board 404 从"已知类别"桶里拆出来。
13. 消除工具面双份：`octo_plan_*` 明确降级为"薄包装 + 产品语义"，工具 description 声明与 `team_task_*` 的分工；`octo_plan_checkpoint/milestone/cancel`（只写 overlay）与 board 的关系写进同一份映射表（现在散在 `plan-tools.ts` 与 `task-bridge.ts`）。
14. 接 DSH 原生以删自建：`session-query-sqlite`（base 里被 `path: ':memory:'` + `openAt: never` 关闭）+ `ControlPlane.search()` + UI 入口（一次解决"会话搜索不可达"）；`session-projection(-cache)` 替 `read-model.ts` 计数/水位；`goal-round-driver` / `session-checkpoint-policy` / `dsh-schedule` / `dsh-deliverable-file-references` 评估替代；把只读控制面路由迁到已在用的 Typert/Connection（`octo-runtime:450-456` 已证明可行），给 `/stream` 加 `id` + `Last-Event-ID` 回放。
15. 上一轮未修的"最后一公里"给结论：历史会话迁移（`migrate-session.ts`/`migrate-batch.ts`/`POST /migrate/session` 仍只有测试调用）、`control.mcpAuth*`、`adapter.setWorkingDirectory/getWorkingDirectory` —— 接入口或删。
16. 打包：DSH 源与 node 二进制记录 sha256；版本钉子改为需显式 `--allow-version-drift`；打包态禁用静默回落；补一次**打包态** GUI 冒烟（当前所有 DSH 证据都来自 `.tmp/dsh03` 开发态）。
17. 双栈策略：把 0.2.2 从"支持"降级为"仅回归基线"（文档与发版声明只认 0.3），0.3 首个 stable 后再物理删除 `isDsh03` 与插件内能力探测。
18. 账本整改：把 `m11/README.md:361-367` 与 `:408-414`、`m11/AT_CHECKLIST.md`、`m10/DOD_STATUS.md:15`、`m10/REMAINING_WORK.md:43,98`、`RISK_REGISTER.md:264,267` 的状态位对齐；修正 DSH 模式 server 数字（317/1/5 → 实测 312/1/10）；统一 app 全量数字（现存 8 个版本）；给两个 fourway 脚本加"状态一致性"检查并把 `no_commit` 计入退出码；TEST_REPORT 指向已过期的 §37。

### 2.3 明确不在本轮范围（用户已裁决）

M11-D 整阶段（soak/R-94、DMG/签名/Windows、CI 实跑、脱敏副本、真实 provider、最终重签）、M11-A-7 正式集成（不合入 dev、不推送、不打 tag、不发布、不签名）、D-R165-1（DSH board FK）。R-94（DSH 内存 ×2.45，release blocker）与 R-56 soak DOWNGRADE 仍然开放，但按用户范围不处理 —— 需注意 `FINAL_ACCEPTANCE.md` / `TEST_REPORT.md` 仍写"满足"，与 R-94 的 release blocker 口径冲突。

---

## 3. UI 上还有哪些欠缺 & 待完善

按用户可感知程度排序：

1. **繁体中文与其余 14 个语言下，整个任务中心是英文**（`task.*` 402 key 只在 en/zh；`language.tsx` 的 merge 回退 en，`text.ts` 的中文兜底永不生效）。
2. **切换 Agent 后仍看到上一个 Agent 的预览 / UI 检查结果 / 签收版本 / 错误条**（P0-11）。
3. **切换会话后"继续加载"永久失效**（P0-9）。
4. **未确认回执在项目任务中心可一键丢弃**（P0-10）。
5. **批量暂停/取消可能作用于已不可见的计划**，部分失败无逐条反馈；筛选后汇总数字与列表条数矛盾（P1）。
6. **交付 / DAG 标签页在匹配不到时展示别的 Agent 的计划**，并把别人执行的步骤署名为当前 Agent（P1）。
7. **`/make` 路由下四视图 Workbench 不可达**（R-168，受保护 `pages/make/index.tsx`；当前只有 titlebar 五 tab 弹层作为替代挂载）。
8. **大计划滚动漂移**：>60 步列表 spacer 未计 gap、底部滚不到；>500 步 DAG 行重叠；大计划下"显示更多"是死控件。
9. **计划卡"已运行 X"/"租约已过期"在两次快照之间不刷新**（渲染时 `Date.now()`，无 tick）→ 看起来像卡死。
10. **项目任务中心打开后不自动刷新**、超 200 条无截断提示、错误态无重试按钮。
11. **合并 Agent 时间线只显示首页**、无"加载更多"、无截断说明；筛选后无"无匹配结果"态（切 Agent 后旧筛选值可能已不存在）。
12. **所有实时通道失败静默**：dock SSE 订阅错误 `() => undefined`、实例列表 `.catch(() => undefined)`、拓扑吞错 —— 用户只看到"不更新"，无"已降级为轮询"提示。
13. **tab 滚动位置不按实例区分**（切 Agent 后沿用旧位置）；关闭预览后焦点丢失；`role="tablist"` 缺 `tabpanel`/`aria-controls`/方向键。
14. **预览 iframe 可对外发请求**（建议加 CSP `default-src 'none'; img-src data:` + `referrerpolicy="no-referrer"`）；下载/预览/打包无 `AbortSignal`、无超时、无大小上限，`URL.revokeObjectURL` 立即调用在部分浏览器会中断下载。
15. **枚举值（pending/accepted/running…）与 UTC 时间戳直接上屏**，未本地化；时间格式 dock 用 `toLocaleString()`、工作台用 `toISOString()` 不统一。
16. **深色模式下任务中心与工作台面板仍是白底**（硬编码 `#fff`）。
17. **分享预览仍可能落回宽松沙箱**（P0-8）；`product-assets.tsx:36` 外部产品页只给 `allow-scripts`（无 forms/cookie）需确认是否功能回归；PDF 在严格沙箱 iframe 内的渲染需实机确认。
18. **定时任务在两个入口都可能看不见**（非 surface agent 创建的任务）；侧栏只识别最近 200 次执行。
19. **终端面板**：`sdk.directory` 为空时的空 workspace 缓存；接线测试只做源码字符串断言；Ctrl+Backquote 在 headless 未验证、桌面菜单与真实快捷键待复验。
20. **错误态/空态仍缺口**：产物面板最新请求若永挂则 Loading 永久；`agent-tasks` 列表硬上限 200 不提示；DSH 无 projection 时 Usage/Outline 显示空态（已做）但 `session.diff` 的 app 镜像仍显示"不可用"（与后端已 supported 冲突）。

---

## 4. 测试与账本可信度（实测）

| 套件 | 实测 | 账本口径 | 结论 |
|---|---|---|---|
| `packages/opencode` `test/runtime`（DSH 0.3） | **755 pass / 1 skip / 0 fail**（756 tests / 102 files，741s） | 749/9/0 | 可信；差异来自 `OCTO_MODEL_MATRIX_TEST=1`。⚠️ 若按 `M11-0-14_rerun.md:139` 只设 `OPENCODE_RUNTIME_DSH_BIN`，会跑成 595/223 skip/1 fail —— 27% 静默 skip |
| `test/server` in-tree | **317 / 1 todo / 5 fail** | 317/1/5 | 一致；5 条为 UI fallback 陈旧断言（R-132） |
| `test/server` DSH 0.3 | **312 / 1 todo / 10 fail** | README:330 与 rerun.md:159 写"317/1/5"（**少报 5 条**） | 5 条 UI fallback 陈旧、1 条 board 404（用户豁免 D-R165-1）、4 条测试隔离问题（单跑 4/0） |
| `packages/desktop` | **338 / 0** | 338/0 | 一致；但 **CI 无 desktop 测试脚本** |
| `packages/app` `./octoapp` 全量 | **2161 / 278 fail / 3 errors**（2439 tests / 234 files） | 2095–2160 / 278 / 3（8 个版本并存） | 278 恒定 3 天/150 批：**污染 257（92%）、条件依赖 9、真实陈旧 12、0 条产品回归**；3 个整文件因 `Export named 'useLocation' not found` 完全未加载 |
| `packages/app` + `packages/opencode` typecheck | **exit 0 / exit 0**（主代理实测） | exit 0 | 一致 |

**伪证据 / 覆盖空洞**
- app `./octoapp` 全量不在 CI（`package.json:20` 的 `test:ci` 只跑 `./src`，328 pass）；M11-C 的全部 app 测试无 CI 覆盖。
- app e2e 空壳（`e2e/todo.spec.ts` 只有 `test.fixme()`），CI 用两个 runner 跑 0 个真实用例；所有"GUI 走查"都是人工 CDP。
- CI DSH 门禁锁 `0.2.2-rc.5`（`test.yml:243,256`），与分支目标 0.3 相反；R-128 记"两个 workflow 未实际运行验证"。
- 两个 fourway 脚本只查 token 是否出现，实测 exit 0 却漏掉全部状态矛盾；`m10-fourway-check.py` 的 `no_commit`（14 项未启动）不计入退出码。
- `test.failing` 50 处集中在 5 个 `repro-*.test.ts`（recovery 16 / authz 12 / permission 9 / evidence 7 / session 6）—— 50 个被钉住的缺陷至今未修，但全部计入绿色。
- board 的 231 条 app 用例全用 fetch stub，因此 DSH 模式真实 board 404 无法被 app 侧发现。
- 未发现恒真断言或恒 exit 0 脚本（`verify-packaged-runtime.mjs`、`electron-runtime-smoke.cjs` 的 ok 由多条件与门构成）。

---

## 5. 未提交改动（15 文件）评审

| 文件 | 结论 |
|---|---|
| `context/global-sdk.tsx:51` `setServerAuth(currentServer.http)` | 可合入。`serverAuthHeaders` 做 origin 全等比较才发 `Authorization`，不会把密码泄漏到其它 origin。P2：`setServerAuth` 只在 Provider init 调一次，切换服务器/登出不清空 → 模块级 `activeServer` 残留旧凭据 |
| `dialog-share-session.tsx`、`shared-session-handler.tsx`、`insight/utils/html-comments.ts`、`insight/utils/insight-file-api.ts`(7 处)、`make/utils/artifact-file-api.ts`(8 处 + `requestHeaders`)、`make/utils/tab-persistence.ts`、`result-viewer/text-renderer.tsx` | 可合入，方向正确：补齐裸 fetch 的 Basic 鉴权（这是 D-SEC-2/R-157 端到端鉴权的前置）。insight-file-api 缺同类测试；`html-renderer.tsx` 混用 `props.sdkUrl` 与 `props.sdkUrl ?? ""`（空串时 `URL.canParse` 为 false → 实际不带鉴权头），建议统一 |
| `make/utils/artifact-file-api.test.ts`（新增鉴权用例） | 可合入。真实 `Bun.serve` 校验 header；注意它改模块级全局，同文件其它用例需顺序执行 |
| `studio/studio-permission-store.ts` + test | 可合入，本次质量最好的一处：`notifyStudioLoginSuccess()` 先 `clearStudioPermissionCache()` 再通知，旧请求因 `pending !== request` 不再写状态 |
| `agent-task-center/agent-instances-entry.tsx`（trace/instances mirror） | **需修改或运行时验证**：意图是避免 2s 轮询 refetch 让 app 级 Suspense 闪屏，但 `createEffect(on(trace, …))` 里的 `on()` 依赖仍在追踪作用域读取，`solid.cjs` 的 `read()` 在带 SuspenseContext 的 owner 内仍会 increment 计数 → 闪屏未必消除。建议 `startTransition(() => resource.refetch())` 或 `createEffect(() => { resource.state; setMirror(untrack(resource)) })`；另 resource 出错时 `read()` 的 throw 从 render 移到 effect，错误传播路径变了，需确认 ErrorBoundary 行为 |
| `tool/internel_image_generate.ts`、`internel_style_template.ts`（channel 映射） | 可合入但建议补测试与白名单：桌面端未配置 channel 被 `electron.vite.config.ts:20-24` 归一为 `"dev"`，改动后 `dev` 从本地 mock 落到 **beta**（与注释一致，`IMAGE_*_URL` 逐端点覆盖仍在）。风险：**任何未识别 channel（`staging`/拼错）现在静默打到 beta 测试环境**，建议显式白名单（`dev|beta` → beta，其它 → prod 或报错）+ 一条映射单测 |
| `result-viewer/html-renderer.tsx`（12 处鉴权头） | 可合入；如上建议统一 `sdkUrl` 空值处理 |

---

## 6. 附：核验方式

- 分支/差异：`git log origin/dev..HEAD`、`git diff --shortstat origin/dev...HEAD`、`git diff --shortstat 02bd77c9c..HEAD`、`git status --short`。
- 类型检查（主代理实测）：`packages/app` `bun typecheck` exit 0；`packages/opencode` `bun typecheck` exit 0。
- 测试（子代理实测，命令见 §4 与 `m11/README.md` 测试证据表）。
- 代码结论均附 `文件:行号`，由各子代理逐文件读码给出；标 ◻ 者未由主代理逐条复现，标 ▲ 者需实机/打包态验证。
