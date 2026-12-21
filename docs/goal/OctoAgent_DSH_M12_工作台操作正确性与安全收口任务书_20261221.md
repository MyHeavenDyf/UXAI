# OctoAgent DSH M12 任务书：工作台操作正确性、事件完整性、底座不变量与安全收口

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-21 |
| 仓库 / 分支 | `MyHeavenDyf/UXAI` / `exp/harness-base-switch` |
| 起点 HEAD | `044d262aa`（M11 第三百八十批） |
| 输入评审 | ① 本轮主代理评审 `docs/review/exp-harness-base-switch_分支评审_20261221.md`；② GPT 评审 `~/Downloads/OctoAgent_DSH_M11_UI综合评审意见书_044d262aa.md`（下称"GPT 意见书"） |
| 范围 | 工作台 UI 操作正确性、事件完整性与负载、底座不变量（board 双写 / 证据）、桌面 IPC 安全、测试与账本可信度 |
| 不做的事 | M11-D 全阶段（soak/R-94、DMG/签名/Windows、CI 实跑、脱敏副本、真实 provider、最终重签）；M11-A-7 正式集成（不合入 dev、不推送、不打 tag、不发布、不签名）；D-R165-1；四栏布局重排；语音/插件市场 |
| 证据标记 | ✅ 主代理亲自核验（命令/行号可复现）｜◻ 子代理读码给行号，未逐条复现｜▲ 待实机/打包态验证 |
| 纪律 | 先红后绿（先写复现测试再改）；不删测试、不降断言、不把 skip 当通过；未满足 DoD 不得宣称 DONE；账本四向核对随做随清 |

---

## 0. 两份评审的结论摘要

1. **GPT 意见书的 6 项 P1 全部成立**，其中 **P1-03（时间线分页参数在正式入口丢失）是最有价值的新发现**：根因在 `AgentInstancesEntry` 的 `traceFor={(sessionID) => composition.trace(sessionID)}`（`agent-instances-entry.tsx:794`）**丢弃 `fromSeq`/`limit`**，导致"加载更多"与 2s 增量刷新永远重取第 1 页（`fromSeq=0, limit=500`），`appendTimelineEvents` 按 seq 去重后无新增；而入口测试注入的是**带游标**的 mock 并断言 `toHaveBeenCalledWith("ses_a", 7, 500)`（`agent-instances-entry.test.tsx:321-350`）→ **假绿**。✅
2. **本轮主代理评审的 P0 更严重且 GPT 未覆盖**：board 第二写入者可旁路产品不变量、命令证据不绑定执行器、桌面 IPC 成片漏校验（任意读/命令执行/SSRF/全进程关 TLS）、分享预览仍走宽松沙箱、ZIP Slip、任务中心一键丢弃未确认回执、切换会话后"继续加载"永久失效、切换 Agent 后残留旧预览/检查/版本。**这些必须排在 GPT 的 P2/P3 之前。**
3. **GPT 意见书中有 5 处需要修正**（详见 §1.2），其中两处会误导执行：测试基线数字过期（server DSH 实际 312/1/10，不是"各 317/1/5"）、"建议暂缓合入 dev"与用户已裁决的"本轮不合入"重复设闸。
4. **UI 侧真正影响用户的顺序**（合并两份评审）：操作对象正确（计划/步骤/责任人/版本）→ 事件完整（分页/合并/去重）→ 负载与静默失败 → i18n/深色/a11y → 布局增强。

---

## 1. GPT 意见书逐条采纳分析

### 1.1 采纳（12 条）

| 编号 | GPT 意见 | 判定 | 依据与加强点 |
|---|---|---|---|
| P1-01 | 切换标签页可能丢失计划、交付物责任人可能显示错误 | **采纳（P0 级）** | ✅ `selectedPlanID` 只传给 `AgentDag`（`agent-instances-entry.tsx:627`）；`AgentDag.plan()` 在 `planId` 找不到时**静默**回退到 instance 匹配→session→`plans[0]`（`agent-dag.tsx:36-52`）；`agent-deliverables.tsx:219-231` 同样回退；`agentLabel` 用 `instance.title` 优先于 `step.workerAgent`（:111-118），导出 manifest 用 `workerAgent` → **界面与清单责任人可能不一致**。加强：五视图共享同一选择上下文；匹配失败显示空态而非回退 |
| P1-02 | 批量取消可能包含已隐藏任务、部分成功难识别 | **采纳（P0 级）** | ✅ `runAction` 用 `[...selected()]`（`global-task-center.tsx:156-163`），与 `items()` 无交集；`onPause/onCancel` 用 `Promise.all`（:569-577）→ 首个失败即抛，已成功项无回执；失败时 `selected` 不清空 → **重试会重复提交已成功项**；无确认框；切换项目/范围不清空选择 |
| P1-03 | 单 Agent 时间线正式入口丢失分页参数 | **采纳（P0 级，根因已定位）** | ✅ 见 §0.1。修复必须同时改**测试层级**：从 `AgentInstancesEntry`（正式入口）断言网络参数，否则仍假绿 |
| P1-04 | 合并时间线可能漏掉后续事件与失败来源 | **采纳** | ✅ 合并分支 `props.traceFor?.(session.sessionID)` 单参、`hasMore:false` 固定、`onLoadMore` 传 `undefined`（:178-201, 615-617）；`.catch(() => undefined)` 把失败来源转成空结果，用户无法区分"无事件"与"读取失败" |
| P1-05 | 预览与签收缺少同一版本约束 | **采纳并加强** | ✅ `approve()` 在提交时重算版本（`agent-instances-entry.tsx:346-357`），与用户预览时看到的版本无关；服务端 `TaskPlan.approveStep`（`task-plan.ts:1441-1463`）**完全信任客户端传来的 `files` 版本映射**，既不重算也不校验。**加强**：服务端必须重算文件摘要并与提交版本比对（不一致返回 409），否则"记录了 SHA"只是客户端断言；同时 `passed=true` 且 `detail` 为空会被服务端拒（`verificationHasEvidence`），前端应先校验并保留表单 |
| P1-06 | 工作台非活跃时存在请求放大 | **采纳（根因需修正）** | ✅ `familyUsage` 的 source 依赖 `props.instances?.instances`（:262-284），titlebar 入口每 2s 轮询产生**新对象** → 每轮对每个成员发 `usageFor`（usage + projection）+ `traceFor`；`plans`/`trace`(merge) 的 source 同样读取 `props.instances` → 一并每 2s 重取。**修正**：真正的放大源是"资源 source 依赖每次轮询都换新的对象"与"不区分 tab 可见性"，**先修依赖与可见性，再谈并发上限**；"并发 4"无实测依据，改为先量化再定 |
| P2-01 | DAG 滚动到目标、隐藏无效"显示更多" | **采纳** | ✅ `agent-dag.tsx` 无按索引滚动（`listScroll` 仅来自 `onScroll`，:301）；`largePlan()` 分支下"显示更多"（:522）点击无效果、`visibleEdges()` 与虚拟窗口不一致 |
| P2-02 | 时间线有界渲染、保留阅读锚点 | **采纳** | ✅ 产品事件段一次性渲染全部 checkpoint/attempt/evidence 且每 2s 全量重建（`agent-timeline.tsx:415-439`）；现有 2000 事件测试只断言节点数量 |
| P2-03 | 任务中心行标题/失败数/待验收数做成可操作入口 | **采纳** | 与"从任务中心回到现场"是同一条用户路径；当前只有 checkbox + 文本 |
| P2-04 | 待审批/待处置/暂停/失联/恢复中给出原因、最后更新时间与允许操作 | **采纳** | 与 R-102（needs-operator 无聚合）、E-1 starting/lost/recovering 映射的可见性缺口一致 |
| P2-05 | 拒绝后关联处置记录、退回原因、执行者、轮次与新旧版本 | **采纳** | 与 P1-05 合并实施（版本 + 处置闭环） |
| P2-06 | 费用标注估算口径、区分零值/未知/部分数据 | **采纳并加强** | ✅ `usageCost` 用 `instance.model` 的**当前**目录价算整个会话（`agent-usage.tsx:93-105`），而 Inspector 专门展示中途切模型 → 口径错误；`passRate` 把"部分完成"计入失败分母（:202-226）。加强：按请求/按模型分段计价或显式标注"按当前模型价估算" |
| P2-07 | 统一 M11 状态表、旧结论加历史日期 | **采纳** | ✅ `m11/README.md:361-367`（C-1…C-7 全 DONE）与 `:408-414`（同条目 BLOCKED/WIP）自相矛盾；AT-10/11/26 与 `AT_CHECKLIST.md` 对立 |
| P3-01 | 320px 弹层增加放大/固定详情、窄屏/深色/键盘 | **采纳（受 R-168 约束）** | 需先由 owner 决定：`/make` 右栏挂载（受保护 `pages/make/index.tsx`）或确认 titlebar 弹层为最终形态 |

### 1.2 需修正（5 条）

| 编号 | GPT 表述 | 问题 | 修正后口径 |
|---|---|---|---|
| §6 测试表 | "Server DSH 0.3 与 in-tree 各 317 通过、1 TODO、5 失败" | **数字过期**：实测 DSH 0.3 为 **312/1/10**（5 条 UI fallback 陈旧断言、1 条 board 404 用户豁免、4 条测试隔离问题）；账本同样写错（`m11/README.md:330`、`M11-0-14_rerun.md:159`） | 以实测为准；并把三类失败拆开登记，不混在"已知类别"桶里 |
| §6 测试表 | "App 2160 通过、278 失败、3 错误… 对比 dev 的具体失败用例" | 方向对但未归因：**278 中 257 条（92%）是 5 个文件的全局 `mock.module("@solidjs/router")` 跨文件污染**，9 条是 `--conditions=browser` 依赖，12 条是陈旧 studio 测试，**0 条产品回归** | 不是"基线"，是可一次性修掉的测试基础设施缺陷；修掉前 app 全量**没有回归检测能力** |
| §1 决策摘要 | "建议暂缓合入 dev" | 用户 2026-12-20 已裁决 **M11-A-7 不执行**（不合入、不推送、不打 tag、不发布、不签名）。重复设闸会误导 | 改为"维持本轮不合入（既有裁决）"；本任务书的验收目标是"工作台操作可信 + 底座不变量闭合 + 账本可信"，不是合入 |
| P1-06 | "先以并发 4 为试验值，依据实测调整" | 魔法数字且方向偏：先限并发会掩盖"资源 source 依赖轮询新对象"的根因，并让首屏变慢 | 先修依赖（用稳定 ID / 派生 memo）+ 仅可见 tab 激活 + in-flight 合并 + 已结束实例复用；**再**按实测数据定并发与轮询间隔 |
| P1-01 | "合并时间线的事件源也应与单实例 Inspector 隔离" | 表述含糊：合并模式已用独立 source key（`{merged:true, sessions}`），真问题是缺游标、缺错误态、缺"已同步 n/m" | 归入 P1-04 的实施项（每源游标/错误/最近成功时间 + 同步进度） |

### 1.3 不采纳 / 降级（3 条）

| 编号 | GPT 意见 | 判定 | 理由 |
|---|---|---|---|
| §5 AT-R08 | "1 万条事件持续追加…记录点击延迟、最长主线程任务和内存趋势" | **降级为 P2** | 可行但依赖 P2-02（时间线有界渲染）先落地；本轮先做 2000/5000 条的确定性断言（节点有界、无重复、锚点不丢），性能采样作为后续专项 |
| §5 AT-R06 | "4、10、20 个 Agent 各测 60 秒" | **部分采纳** | 方向对；但"关闭后不再新增家族用量请求"必须先修 source 依赖才可测，且应以**请求计数断言**（测试内 stub 计数）替代人工 60 秒观察 |
| §4 P3-01 全部 | 布局增强 | **排期到 M12-3 末尾** | 依赖 R-168 决策；在操作正确性修完前改布局会放大"看得到却操作错"的问题 |

### 1.4 GPT 未覆盖但必须纳入（来自本轮主代理评审）

| 编号 | 问题 | 位置 | 严重度 |
|---|---|---|---|
| N-01 | board 第二写入者（模型可见 `team_task_*`，读合并把 board `completed` 当产品 `succeeded`，绕过 fence/verification/evidence；下游依赖提前 ready） | `profile.ts:202-235`、`plan-board.ts:569-586, 610-623` | **P0** |
| N-02 | 命令证据不绑定执行器（`kind:"command"` 仅由 exit_code 非空推导，`evidence.command` 取自任意工具入参；DSH 改 bash 渲染后无标记即算 exit 0） | `event-bridge.ts:442-461, 922-940`、`evidence.ts:48`、`task-plan.ts:945-984` | **P0** |
| N-03 | 桌面 IPC：`get-pattern-file/-preview/-assets` 任意读；worktree `srcPath` 未校验；`git-command` 参数可经 `ext::`/`--upload-pack` 执行命令；`pipeline-request`/`capture-page` SSRF；`write-file` 无 realpath；`open-path` 任意路径；`import-shared-session` 目录未校验；`mcp-config-write` 任意命令；`/history` 软链跟随 + 宽松 origin；**全进程 `NODE_TLS_REJECT_UNAUTHORIZED=0`** | `desktop/src/main/ipc.ts:46-47, 405-442, 609-618, 720-902, 944-982, 1134-1152, 1657-1685, 1810-1853, 2043-2061`、`preview-server.ts:59-80` | **P0** |
| N-04 | 分享来源预览仍走宽松沙箱（`shared` 分支从未接线）→ 可读 `parent.api` 拿 sidecar 凭据 | `html-renderer.tsx:1437-1444`、`preview-sandbox.ts:28-61` | **P0** |
| N-05 | 交付 ZIP 打包路径穿越（Zip Slip） | `agent-instances-entry.tsx:413-422` | **P0** |
| N-06 | 任务中心一键丢弃未确认回执，且 `clear` 不 cancel reconciler（轮询会写回已删行） | `global-task-center.tsx:346-353`、`submit-receipt.ts:115-118, 281-339` | **P0** |
| N-07 | 切换会话后"继续加载"永久失效（`loadingMore` 不随 scope 复位） | `session-task-plan.tsx:134, 472, 496, 563-582` | **P0** |
| N-08 | 切换 Agent 后残留上一个 Agent 的预览/UI 检查/签收版本/错误（`currentVersions` 按路径累积） | `agent-instances-entry.tsx:144-158, 355, 453, 465` | **P0**（与 P1-01 合并实施） |
| N-09 | board 两阶段写无补偿、恢复候选漏"overlay queued + board in_progress"、`force` 无 board 路径、单写守卫只挡 `status` | `plan-board.ts:99-132, 136-269, 285-456, 464-543`、`task-registry.ts:108`、`agent-tasks.ts:383` | P1 |
| N-10 | `stopRuntime` 不清 lease sweep → sweep 会重新拉起已停止 workspace 的 DSH 子进程并自动续跑 | `service.ts:148-178, 312, 1138-1148` | P1 |
| N-11 | `accepted` 派发记录被 `bumpRecoveryEpoch` 孤立 → 重复提交"继续"turn | `task-plan.ts:1888`、`dispatch.ts:179-185`、`service.ts:256-273` | P1 |
| N-12 | 审批取消竞态 fail-open（成功路径不查 `cancelled`） | `approval.ts:236` | P1 |
| N-13 | `task-bridge.ts:105` / `agent-bridge.ts:109` / `mcp-bridge.ts:543` 仍用 `!==`/`===` 比 token；`task-bridge.readBody` 无上限；控制面 `req.on("close")` 实测永不触发 | 各桥 + `octo-runtime/index.js:1499` | P1 |
| N-14 | 15 个非中英 locale 无 `task.*`（en/zh 各 402 key），`parity.test.ts` 只校验 2 个无关 key | `i18n/*.ts`、`context/language.tsx`、`i18n/parity.test.ts:22-30` | P1 |
| N-15 | 深色模式硬编码 `#fff`；枚举与 UTC 时间直出；错误块缺 `role="alert"`；`tablist` 缺 `tabpanel`/`aria-controls`/方向键 | `global-task-center.tsx:184`、`agent-instances-entry.tsx:507` 等 | P2 |
| N-16 | 定时任务按 surface agent 过滤 → 非 `octo_insight`/`octo_make` 的任务两个入口都不可见；侧栏索引受 `limit(200)`+`innerJoin` 限制 | `schedule-content.tsx:47-53, 321, 331`、`tool/schedule.ts:81`、`use-schedule-sessions.ts:78-84` | P1 |
| N-17 | app 侧能力镜像漂移：后端 `session.diff` 已 `supported`，前端仍显示"不可用"，测试断言的是过期语义 | `utils/runtime-capability.ts:155-163` + 其测试 | P1 |
| N-18 | CI 与账本脱节：CI 不跑 `./octoapp`（只跑 `./src` 328 pass）、不跑 desktop、DSH 门禁锁 `0.2.2-rc.5`、app e2e 是 0 用例空壳、两个 fourway 脚本只查 token（`no_commit` 不计入退出码） | `.github/workflows/test.yml:24-40, 86, 128, 243, 256`、`packages/app/package.json:20` | P1 |
| N-19 | 未提交改动中 `agent-instances-entry` 的 trace/instances mirror 很可能**无效**（`on()` 依赖仍在追踪作用域读 resource → Suspense 仍会 pending），需改 `startTransition` 或 `untrack` | `agent-instances-entry.tsx:206-209, 772-780` | P1 |
| N-20 | 死路径仍无结论：历史会话迁移、MCP OAuth、cwd 切换 | `migrate-session.ts`、`control.mcpAuth*`、`adapter.setWorkingDirectory` | P2 |

---

## 2. 阶段与条目

优先级：**P0** = 操作错对象 / 越权 / 重复执行 / 静默错误；**P1** = 本轮必修；**P2** = 本轮应处理；**P3** = 记录排期。

### M12-0 操作正确性（P0，闸门 G1）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| **0-1** 选择上下文集中化 | 工作台维护单一 `{project, sessionID, planId, stepId, attempt/fence, instanceID}`；五视图共享。**明确指定 planId 时必须精确匹配**；未加载则按 ID 获取，仍不可得则显示"该计划不可用"空态，**禁止静默回退**到 `plans[0]`/其他 Agent。责任人显示取 `step.workerAgent ?? attempt.agent`，"查看者"单独展示 | AT-R01 通过；DAG/Deliverables/Inspector/Usage/Timeline 在多计划场景显示同一 planId 与同一责任人 |
| **0-2** 切换对象清理与迟到响应 | `selected()`/`selectedPlanID` 变化时清空 `preview / uiChecks / currentVersions / approveError / downloadError / previewError / uiCheckError / versionError`；`currentVersions` 按 `instanceID+planId` 分桶；所有异步写回带 generation token，丢弃过期响应 | 切换 Agent 后不出现上一个 Agent 的任何残留；慢响应不覆盖新选择 |
| **0-3** 批量操作只作用于可见项 | `runAction` 用 `selected ∩ items()`（或显式列出隐藏项并要求主动纳入）；操作前确认框列出任务名/项目/影响范围；`Promise.all` → `allSettled` 逐项收集，UI 逐项显示成功/失败/不可操作及原因，**仅保留失败项**；切换项目/范围/筛选时清空或隔离选择集 | AT-R02 通过；重试不会重复提交已成功项 |
| **0-4** 签收版本约束 | 预览时记录内容版本（摘要 + 轮次）；签收确认页列出本次文件、已查看状态、变化项、执行轮次；**发现变化即停止确认**并提示重新预览；提交携带预期版本与轮次；**服务端重算文件摘要并比对，不一致返回 409**；`passed=true` 需 `detail` 非空（前端先校验，失败保留表单）；多文件/不可预览文件明确签收范围；读取失败不得静默通过；导出包区分"已签版本"与"实际导出版本" | AT-R05 通过；服务端不再信任客户端断言的版本 |
| **0-5** 未确认回执 | 任务中心丢弃 `needs-operator`/`unknown`/`retry` 回执需二次确认（复用 `submit-receipt-status` 的 `RECEIPT_UNCONFIRMED` 口径）；`SubmitReceipts.clear` 同时 cancel 对应 reconciler（需 `sessionID+messageID → handle` 索引） | 丢弃后不再被轮询写回；两种入口口径一致 |
| **0-6** 分页状态随 scope 复位 | `loadingMore`、`cappedState`、`shown` revision 随 scope/卸载复位；`shown` 改 `Map<planId, revision>`（修单槽覆盖）；`onFocus` 增加 `visibilityState === "visible"` 判断 | 切换会话后"继续加载"可用；A→B→A 不被旧快照覆盖 |
| **0-7** 交付打包安全 | ZIP 入包前规范化路径（去前导 `/`、丢弃 `.`/`..` 段、空段合并、绝对路径降级为相对、冲突加序号），条目数与总字节上限；`URL.revokeObjectURL` 延迟释放；下载/预览/打包加 `AbortSignal` 与超时 | 恶意 `result.files` 不会写出目标目录；缺失文件不产生 0 字节（R-169 已修，保持） |

### M12-1 事件完整性与负载（P0/P1，闸门 G1）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| **1-1** 正式入口透传分页参数 | `AgentInstancesEntry` 的 `traceFor` 改为 `(sessionID, fromSeq, limit) => composition.trace(sessionID, fromSeq, limit)`；**测试改为从正式入口断言网络参数**（不再只在 View 层注入带游标的 mock） | AT-R03 通过；`GET /trace?fromSeq=…&limit=…` 在真实入口可观测到游标推进 |
| **1-2** 单 Agent 分页状态统一 | 手动"加载更多"与 2s 增量刷新共用同一 `{nextFromSeq, hasMore}`；按 `sessionID + 请求代次` 丢弃旧响应；切换 Agent / 合并模式时重置；**无游标进展时停止自动续取并提供重试**；`trace` 资源 refetch 不得清空已加载的 `extraEvents` | 2020 条事件完整且不重；切换会话无串入 |
| **1-3** 合并模式每源状态 | 按实例保存 `{cursor, hasMore, error, lastSuccessAt}`；按 **(source, seq)** 去重（跨源 seq 可能相同），时间相同时顺序稳定；显示"已同步 n/m 个 Agent"，失败来源单独重试；仅当所有来源读完才显示"已加载全部"；提供"加载更多"；若后端只支持正向游标，明确显示当前加载范围 | AT-R04 通过；断开时显示缺失来源，恢复后按来源核对总数 |
| **1-4** 请求放大治理 | 资源 source 不得依赖每次轮询都换新的 `props.instances` 对象（改用稳定 ID + 派生 memo）；`familyUsage` / `usage` / `trace`(merge) / `plans` **仅在对应 tab 可见且工作台打开时激活**；已结束实例复用结果；相同在途请求合并；关闭工作台时释放订阅并取消/忽略过期请求；titlebar 保留轻量状态更新；SSE 正常时降低轮询、断流后恢复兜底。**并发与轮询间隔以实测数据定，不预设魔法数字** | AT-R06（改为请求计数断言）；关闭后不再新增家族用量请求；切回无重复订阅 |
| **1-5** 静默失败可见化 | dock SSE 订阅错误、实例列表 `.catch(() => undefined)`、拓扑吞错、合并来源失败全部接入可见错误态 + 重试；SSE 断开时提示"已降级为轮询" | 任一实时通道失败时用户可见且可重试 |

### M12-2 底座不变量与安全（P0/P1，闸门 G2）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| **2-1** board 第二写入者 | 二选一并写 ADR：(a) profile `disabled` 掉 `tool-agent-team`，产品成为唯一写入者；(b) 保留原生工具，但读合并**禁止**把 board `completed` 直接映射成产品 `succeeded`，必须回查 overlay 的 verification/evidence/fence，缺失则置 `awaiting_disposition` 进统一处置中心；`ready/claim` 一律以 overlay 为准 | 模型用 `team_task_update` 无法让未验证步骤变 succeeded；执行中步骤的下游不会提前 ready |
| **2-2** 命令证据绑定执行器 | `Evidence.record` 落 `tool`；`complete` 强制 `evidence.tool` 属命令执行器白名单（当前仅 `bash`）；"无结构化退出码"从"视为 0"改为 `unknown`（只能落 `kind:"tool"`，永不支撑 command 判词）；命令比对用规范化形式而非 `trim()` 相等 | 任意工具伪造 `command` + `exitCode:0` 无法通过副作用步骤验证；DSH 改 bash 渲染不影响判词 |
| **2-3** board 写可补偿/可对账 | 持久化 outbox（overlay 先写 `pendingBoardOp{action, expectedRevision}`，成功后清）；幂等分支检查 `boardSyncState !== "linked"` 时重放；`createBoardPlan` 失败回收已建 task；恢复候选纳入"overlay 终态/queued + board 未收敛"；`deferred` 增加上限并升级 needs-operator；`boardSyncState:"failed"/"diverged"` 有 UI 与 sweep 消费方 | 崩溃/失败后不出现永久漂移；孤儿 task 可回收 |
| **2-4** 单写守卫与 force | 守卫从"是否改 `status`"扩到"是否改 board 权威字段（status/resumeBlocked/forceGrant/attempts）"；实现 `forceBoardStep`（board `release`/`reopen` + overlay grant 同一事务语义）；`pause/setPhase/approveStep/checkpoint/milestone/markWaiting/markBlocked/beginCancel` 补守卫或 board 对应实现 | board 计划上任何权威字段只有一个写入者 |
| **2-5** 停止与续跑语义 | `stopRuntime`/`stopRuntimeEntry` 清 `leaseTimer`（最后一个 runtime 移除时）并记录"显式停止"，`continueRecoveredPlan` 不得复活已停止 workspace；`recoverInterruptedPlans` 在 `bumpRecoveryEpoch` 前先 reconcile 未终态 `accepted`（或 `begin` 在存在更新 accepted 时拒绝开新代） | 停止后不再 spawn DSH 子进程；同一计划不重复提交"继续"turn |
| **2-6** 审批与桥对齐 | 审批成功路径也检查 `inflight.get(id)?.cancelled`；`task-bridge`/`agent-bridge`/`mcp-bridge` token 改 `timingSafeEqual` + body 上限（抽公共模块）；控制面 abort 改 `res.on("close")`（已本地复现 `req.on("close")` 永不触发） | 取消后不放行；宿主 30s 超时后子进程 handler 被取消 |
| **2-7** 桌面 IPC 同族校验 | `get-pattern-file/-preview/-assets` 与 `get-skill-content` 加 `isSafePathSegment`；worktree 4 个处理器 `srcPath` 过 `assertPathUnderRoot`（`move-pending-upload-to-session` 额外要求落在 `<baseDir>/.octo/tmps/`）；`git-command` 逐项白名单 `rest[1..]`、显式拒 `--upload-pack`/`--receive-pack`/`--exec`/`ext::`/`fd::`/管道开头 URL，且 `execFile` 传校验后的 `rest`；`pipeline-request`/`capture-page` 过 `assertRemoteHttpUrl`（含回环/内网/`file:`）；`write-file` 改 `assertPathUnderRoot` + 祖先软链校验；`open-path` 目标过根校验或限扩展名；`import-shared-session` 的 `directory` 走工作区根校验或主进程对话框；`mcp-config-write` 加主进程确认或 command 白名单；`/history` realpath 归属 + origin 收敛到 `oc://renderer` + `decodeURIComponent` 包 try；**删除 `ignore-certificate-errors` 与 `NODE_TLS_REJECT_UNAUTHORIZED=0`**（确需自签证书改为按 host+指纹定向放行）。**同步给 `ipc-file-security` harness 补对应场景**（当前 52 个场景一个都没覆盖） | 每条先红后绿；harness 场景数改为"≥ 关键场景名单"断言；R-163/R-166 口径与代码一致 |
| **2-8** 预览沙箱收口 | `iframeSandbox()` 接上"会话来源 = 分享"信号并**行为断言** `shared` 生效（不再用源码字符串断言）；按 D-SEC-4-2 把 `OWN_AI_SANDBOX` 换为严格值（bridge 已全部走 postMessage）；预览 iframe 加 CSP `default-src 'none'; img-src data:` + `referrerpolicy="no-referrer"`；`ui-consistency` 渲染检查超时返回"未完成"而非失败 | 分享导入与 AI 产物均无法访问 `parent.api`；PDF/第三方嵌入功能回归已实机确认 |

### M12-3 UI 体验补齐（P1/P2，闸门 G3）

| 条目 | 内容 |
|---|---|
| **3-1** i18n | 为 15 个 locale 补 `task.*`（至少 dock/card/回执/任务中心高频 key，其余显式回退 en）；`parity.test.ts` 扩展为"`taskTextFallback` 全部 key 在每个 locale 存在或显式回退"；清理 `session-share-preview.tsx:196,213` 等残余硬编码中文 |
| **3-2** 主题/本地化/a11y | 去掉硬编码 `#fff`，改用主题 token；状态/验收枚举与时间统一本地化（`toLocaleString` 口径统一，UTC 直出改为本地）；错误块加 `role="alert"`；`tablist` 补 `tabpanel`/`aria-controls`/方向键；关闭预览返回焦点；`<select>` 关联 label；窄屏/125% 缩放下可找到全部标签与签收按钮 |
| **3-3** DAG 与长列表 | DAG 按目标索引滚动虚拟窗口并高亮，切计划时校正偏移；提供"定位运行中/下一个失败/返回所选步骤"；大计划分支隐藏无效"显示更多"并统一边/节点可见性；列表 spacer 计入 `gap`、行高用 `ResizeObserver`、viewport 用 `ResizeObserver`；`listRowHeight` 改为量测或节点定高 + `line-clamp`；`criticalPath`/`impact` 去 O(n²)/O(n³) |
| **3-4** 时间线有界渲染 | 产品事件段分页/虚拟化，保留阅读锚点；筛选/追加/回放避免全量重建；Inspector 的 checkpoints/toolCalls/messages 分页 |
| **3-5** 任务中心可操作入口 | 行标题进入原会话并定位计划；失败数/待处置数/待验收数点击直达对应步骤列表；返回保留筛选与滚动；`agentTaskList(200)` 硬上限显示截断提示；打开后自动刷新或提供显式刷新 + 错误重试 |
| **3-6** 等待与处置可见性 | 待审批/待处置/暂停/失联/恢复中各自给出原因、最后更新时间与允许操作；等待状态可跳到阻塞步骤/待审批项/子 Agent；切回父 Agent 恢复原位置；拒绝后显示去向与复验入口（与 0-4 合并） |
| **3-7** 用量口径 | Cost 按请求/按模型分段或显式标注"按当前模型价估算"；区分真实零值/未知/部分数据；汇总缺成员时标"不完整"；`passRate` 分母在标签写明；家族/耗时/任务三段受 `loading`/`error` 门控 |
| **3-8** 定时任务可见性 | 列表不过滤或提供"全部"开关（创建时按 surface 选 agent）；侧栏索引改服务端按 session 反查 task，或标注"仅最近 200 次执行" |
| **3-9** 能力镜像 | 修 `runtime-capability.ts:155-163`（`session.diff` 已 supported）并更新其测试；DSH 判定增加 501 → 隐藏入口的运行时降级兜底 |
| **3-10** 弹层增强（依赖 D1） | 320px 弹层支持放大/固定详情；`/make` 右栏挂载需 owner 解锁受保护文件（R-168） |

### M12-4 工程、测试与账本（P1，闸门 G3）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| **4-1** app 测试基础设施 | 修 5 个全局 `mock.module("@solidjs/router")` 污染源（`context/comments.test.ts:8`、`context/terminal.test.ts:11`、`hooks/use-tab-model.test.ts:50`、`components/prompt-input/submit.test.ts:61`、`components/file-tree.test.ts:8`）；修 `settings-memory-list.test.ts` 的 `--conditions=browser` 依赖；更新 4 个陈旧 studio 测试 | app 全量 fail 从 278 降到个位数，3 个整文件恢复加载；按文件归因表入账 |
| **4-2** CI 对齐 | CI 跑 `./octoapp`（或至少 `agent-task-center` 全量）+ desktop 测试 + DSH **0.3** runtime；`test.yml:243,256` 从 `0.2.2-rc.5` 改为 0.3（或双跑）；app e2e 空壳处理（删除 job 或补真实用例）；本地命令统一 `OCTO_DSH_BIN` 写法并加"意外 skip 即失败"护栏 | 账本核心证据与 CI 一致；0.3 有门禁 |
| **4-3** 陈旧断言 | 更新或删除 5 条断言旧 Cloudflare 代理行为的 `httpapi-ui.test.ts`（R-132），并给 web UI 认证通过路径补有效覆盖；DSH 模式 4 条测试隔离失败与 board 404（D-R165-1 豁免）分开登记 | server DSH 失败数按真实构成入账 |
| **4-4** 账本整改 | 对齐 `m11/README.md:361-367` 与 `:408-414`、`m11/AT_CHECKLIST.md`、`m10/DOD_STATUS.md:15`、`m10/REMAINING_WORK.md:43,98`、`RISK_REGISTER.md:264,267`；更正 DSH server 数字；统一 app 全量数字；`TEST_REPORT` 指向最新章节；fourway 脚本加"状态一致性"检查并把 `no_commit` 计入退出码 | 四向审计能发现状态矛盾（先写一条故意矛盾验证脚本变红） |
| **4-5** 未提交改动收口 | 15 个未提交文件：A1–A11、A13 可合入（补 insight-file-api 鉴权测试；统一 `html-renderer` 的 `sdkUrl ?? ""` 空值处理）；**A12（trace/instances mirror）需改为 `startTransition(() => resource.refetch())` 或 `untrack` 并运行时验证**，同时确认 resource 出错时 ErrorBoundary 行为；`setServerAuth` 在切换服务器/登出时重设或清空；channel 映射改显式白名单 + 单测 | 工作区干净；mirror 改动有运行时证据 |
| **4-6** 死路径结论 | 历史会话迁移、MCP OAuth、`adapter.setWorkingDirectory/getWorkingDirectory`：接入口或删除并同步账本 | 无"只有测试调用"的生产路径 |
| **4-7** 打包可复现 | DSH 源与 node 二进制记录 sha256；版本钉子覆盖需显式 `--allow-version-drift`；打包态禁用静默回落；`verify-packaged-runtime` 校验显式 `--app` + manifest 哈希。**打包态 GUI 冒烟按用户范围不做，登记为开放项** | 打包脚本可复现且可校验 |

---

## 3. 闸门

| 闸门 | 定义 |
|---|---|
| **G1（操作可信）** | M12-0、M12-1 全部 P0 完成；AT-R01…R06 通过或有真实证据排除风险 |
| **G2（底座不变量）** | M12-2 全部 P0/P1 完成；board 单写者 + 证据绑定执行器 + 桌面 IPC 同族校验 + 预览沙箱收口 |
| **G3（可长期维护）** | M12-3 P1 完成、M12-4 全部完成；app 全量归因、CI 与账本一致、账本无状态矛盾 |
| 不设"可合入/可发布"闸门 | 用户已裁决本轮不合入、不发布；M11-D 不执行 |

## 4. 建议执行顺序

1. **第一梯队（并行）**：M12-0-1/0-2/0-3（操作对象）+ M12-1-1（分页透传，含正式入口测试）+ M12-2-1/2-2（底座不变量，先写复现测试）。
2. **第二梯队**：M12-0-4/0-5/0-6/0-7 + M12-1-2/1-3/1-4/1-5 + M12-2-3/2-4。
3. **第三梯队**：M12-2-5…2-8（停止语义、桥对齐、桌面 IPC、沙箱）+ M12-4-1（测试污染，修完才有回归能力）。
4. **第四梯队**：M12-3（i18n/主题/a11y/长列表/任务中心入口/用量口径）+ M12-4-2…4-7。
5. **全程**：M12-4-4 账本随做随清。

## 5. 验收用例

沿用 GPT 意见书 AT-R01…AT-R10（AT-R06 改为请求计数断言；AT-R08 降级为 2000/5000 条确定性断言），并补充：

| 用例 | 操作与数据 | 通过条件 |
|---|---|---|
| AT-S01 | 模型用 `team_task_update` 把未验证步骤置 completed；或产品 `complete` 后 board 写失败 | 未验证步骤不会变 succeeded；失败后 board 可对账/重放，不出现永久漂移 |
| AT-S02 | 步骤内调用非 bash 工具，入参带 `command:"npm test"`、metadata `exitCode:0`，再 `octo_plan_complete` 声明 command 证据 | 被拒绝；`unknown` 退出码不能支撑 command 判词 |
| AT-S03 | 渲染进程调用 `getPatternFile("x","../../../../.ssh/id_rsa")`、`copyFileToWorktree(baseDir, "~/.ssh/id_rsa")`、`gitCommand(["remote","add","x","ext::sh -c 'touch /tmp/pwn'"])`、`pipelineRequest("http://127.0.0.1:PORT/session")` | 全部拒绝且无副作用；harness 有对应场景 |
| AT-S04 | 导入分享会话并打开其 HTML 产物，尝试 `parent.api.awaitInitialization()` | 沙箱为严格值，脚本无法访问父页面 API |
| AT-S05 | Agent 产出 `result.files` 含 `../../evil` 与 `/etc/cron.d/x`，点"下载全部 ZIP" | ZIP 条目名被规范化，解压不写出目标目录 |
| AT-S06 | 任务中心对 `needs-operator` 回执点"放弃" | 需二次确认；确认后 reconciler 停止，行不被写回 |
| AT-S07 | 会话 A 点"继续加载"后立即切到会话 B | B 的"继续加载"可用；A 的迟到响应不覆盖 B |
| AT-S08 | 预览 V1 → 后台写 V2 → 签收；以及客户端伪造 `files` 版本映射 | 两次都被拒绝（409 或前端阻止）；服务端以重算摘要为准 |
| AT-S09 | app 全量 + CI 口径 | fail 数与按文件归因表一致；`agent-task-center` 与 desktop 在 CI 有覆盖；DSH 0.3 有门禁 |
| AT-S10 | 故意在账本制造一处状态矛盾 | fourway 脚本变红 |

## 6. 决策点

| 编号 | 决策 | 建议 | 阻塞 |
|---|---|---|---|
| **D1** | `/make` 右栏是否挂载四视图（受保护 `pages/make/index.tsx`，R-168） | 请 owner 解锁该文件或确认 titlebar 弹层为最终形态（后者则 3-10 只做弹层放大/固定） | M12-3-10、C-4 状态位 |
| **D2** | board 第二写入者路线 | 倾向 (a) 禁用 `tool-agent-team`（产品唯一写入者）；若需保留原生工具则必须走 (b) 并接受 UI 复杂度 | M12-2-1 |
| **D3** | 桌面 TLS 校验是否可恢复 | 建议恢复（按 host+指纹定向放行）；若内网自签证书是硬需求，需给出白名单方案 | M12-2-7 |
| **D4** | `mcp-config-write` 是否允许渲染进程直接写 | 建议改主进程确认；否则与 2-8 沙箱收口叠加仍有命令执行链 | M12-2-7 |
| **D5** | 0.2.2 双栈是否降级为"仅回归基线" | 建议降级（文档与发版声明只认 0.3），0.3 stable 后再删代码分支 | M12-4-2 |
| **D6** | 死路径（历史迁移 / MCP OAuth / cwd 切换）接入口还是删除 | 逐条给结论；不建议再挂"只有测试调用"的生产代码 | M12-4-6 |
| **D7** | 打包态 GUI 冒烟是否补做 | 用户已排除最终打包/发布；建议登记为开放项，不做 | M12-4-7 |

## 7. 附录：关键核验记录

- 分支事实：`git log origin/dev..HEAD`（893）、`git diff --shortstat origin/dev...HEAD`（826 文件 +185,050 −1,990）、`git diff --shortstat 02bd77c9c..HEAD`（549 文件 +61,251 −2,365）、`git status --short`（15 文件）。
- 类型检查（主代理实测）：`packages/app` `bun typecheck` exit 0；`packages/opencode` `bun typecheck` exit 0。
- 测试（子代理实测）：runtime DSH 0.3 **755/1/0**；server in-tree **317/1/5**、DSH 0.3 **312/1/10**；desktop **338/0**；app `./octoapp` **2161/278/3**（污染 257 / 条件依赖 9 / 陈旧 12 / 产品回归 0）。
- P1-03 复现链：`agent-instances-entry.tsx:794`（丢参）→ `runtime-composition.ts:330-333`（默认 0/500）→ `agent-instances-entry.tsx:306-309`（按 seq 去重）→ `agent-instances-entry.test.tsx:321-350`（注入带游标 mock，断言 `("ses_a", 7, 500)`，故假绿）。
- P1-02 复现链：`global-task-center.tsx:156-163`（`[...selected()]`）→ `:569-577`（`Promise.all`）→ `:433-461`（无确认框、失败不清选择）。
- P1-05 复现链：`agent-instances-entry.tsx:346-357`（提交时重算）→ `agent-tasks.ts:388-418`（`files` 直接入库）→ `task-plan.ts:1441-1463`（`approveStep` 只查 `status==="succeeded"` 与 `verificationHasEvidence`，不校验文件版本）。
