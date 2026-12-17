# OctoAgent DSH M8 代码评审与优化任务书（第十三轮）

- 日期：2026-12-17
- 仓库：MyHeavenDyf/UXAI
- 分支：`exp/harness-base-switch`
- 评审 HEAD：`883c27eed88772b5f35471e7cb021cb58779f47c`
- 对比基线：`5a03639b93233a2e51155303598648ca66f6c1d7`（本分支 M6 文档提交；与 `dev` 的 merge-base 为 `aab55d6d88`）
- 结论：核心能力已基本实现，生产可靠性验收尚未闭环。本轮不建议宣称 DONE。
- 决策：§2B 的四项决策点（D-M8-01…04）已由用户于 2026-12-17 确认，按评审建议执行。
- 证据边界：基于上一轮仓库源码、提交差异和仓内测试报告的静态评审；本文不代表重新执行了测试或构建。以下优先级为评审建议，并非已经批准的发布决策。
- 轮次编号：`PROGRESS.md` 把 M7 记为「第十二轮」，本任务书为 M8（第十三轮）。后续文档统一用「M8 / 第十三轮」，不再用「第十二轮」指代本轮。
- **评审范围（重要）**：§2 的 M8-01…M8-08 只覆盖 M7 轮次增量 `5a03639b9..883c27ee`（13 个提交 / 25 个文件 / +2154 −284）。**§2A 是对整条分支（vs `dev`，279 个提交）的补充评审**，其中的问题不在上述 diff 内，但同样是本分支的必修项。执行时不得只按 §2 判定「必修项已闭环」。
- **执行前复核**：评审 HEAD 之后分支已前进到 `3899ef2d4`（`perf(desktop)`），工作区另有未提交改动。本文行号以评审 HEAD 为准，已知漂移示例：`beginAutoContinue` 实际位于 `task-plan.ts:1344–1361`（本文写 1335–1360）。执行前必须以当前 HEAD 复核每条结论，先写复现测试再修复。

## 1. 本轮变更与修复评价

| 模块 | 状态 | 评价 |
|---|---|---|
| M7-1 授权过期 | 已实现核心修复 | 重新授权、过期状态恢复、下一次 fence 绑定 |
| M7-2 Runtime 身份 | 基本实现 | Session 级映射，仍需跨宿主唯一身份与持久化路由 |
| M7-3 Dispatch | 部分闭环 | 状态机、租约、回执已实现，仍有竞态及对账缺口 |
| M7-4 副作用保护 | 部分闭环 | 不确定结果不自动重放，自动次数耗尽后的人工处置需明确 |
| M7-5 后台异常 | 已改善 | 续跑异常捕获及数据库事务，仍需并发故障注入 |
| M7-6 暂停取消 | 部分闭环 | 数据库 fencing 不等价于真实 DSH 停止 |
| M7-7 重试上限 | 已实现 | 5 次上限，需将对账与实际提交分离 |
| M7-8 文档 | 部分闭环 | 仍有跨版本测试、平台与验收状态混用 |
| 产品 UI | 已改善 | 暂停/继续统一按钮，点击即时反馈；多计划和多 Agent 详情不足 |

主要提交：`995c26d9` M7 修复；`bdba1273` 文档；`883c27ee` UI 操作反馈；`ca04cd5e` 模型矩阵；`3dca50c7` 错误与委派验证；`2ebd27a6` 429 分类；`e2c08a26` 长上下文；`81cb525f`、`1e57504f` AT15 评分规则。

## 2. M8 必须修复的问题

优先级定义：P0 = 阻断级（越权 / 重复提交 / 静默终结），必须先于其他项完成并单独签收；P1 = 本轮必修；P2 = 本轮内应处理，可与相邻项合并。

| 优先级 | 条目 |
|---|---|
| P0 | M8-01、M8-02、M8-03、B-01、B-03 |
| P1 | M8-04…M8-08、B-02、B-04…B-08 |
| P2 | B-09、B-10、B-11 |

§2 各条均已在评审 HEAD 上逐条核验（见各条「核验」行），全部成立。

### M8-01 / P0：Dispatch owner fencing 不严格

位置：`packages/opencode/src/runtime/dispatch.ts:88–110,130–145`。

核验：`transition()` 的 owner 条件是 `or(isNull(owner), eq(owner, token))`（dispatch.ts:104-106）；`begin()` 接管分支写 `owner: null`（:151），`dispatching()` 不带 owner（:193-198）——无主窗口确实存在。

`transition()` 在传入 owner 时允许数据库 owner 为 NULL 或等于 token。接管时先重置 pending 并清空 owner，旧执行者的迟到失败可能修改新代次记录。

修改：带 token 的写入严格匹配 owner；将首次初始化和无 owner 操作独立；领取时原子写入 owner、attempt 与租约，避免无主窗口；所有迟到回调按 attempt/token CAS 校验。

验收：并发 A/B 接管，在 B 尚未进入 dispatching 时注入 A 的迟到 fail/settle，均不得改变新记录；增加跨进程 SQLite 并发回归。

### M8-02 / P0：accepted 不应退回普通 failed

位置：`dispatch.ts:200–244`、`service.ts:200–223`。

核验：`fail()` 的 `from` 含 `accepted`（dispatch.ts:231）；service.ts:209-221 在 `accepted` 之后 `commitAutoContinue`/`settle` 抛错会落入 catch 的 `clearAutoContinue` + `Dispatch.fail`；且 :208-209 在 `messageId` 缺失时仍标记 accepted。

DSH 接收请求后，宿主写入 auto-continue marker 或 settle 失败，catch 仍可能调用 `Dispatch.fail()`，将 accepted 变为 failed。若回执后续过期，存在重复提交风险。

修改：accepted 仅允许向 settled 或专门的对账状态收敛；提交失败与提交后持久化失败分离；确认回执必须有可验证 messageId；重启时恢复 accepted 记录而不是再次 enqueue。

验收：在 accepted 后、commitAutoContinue 前及 settle 前分别注入 DB 异常和 SIGKILL，重启后同一 action 只产生一次 DSH enqueue，状态最终收敛。

### M8-03 / P0：unknown 对账与提交次数混用

位置：`dispatch.ts:130–145,260–285`、`service.ts:190–223`、`task-plan.ts:1335–1360`、`adapter.ts:216–340`。

核验：`due()` 含 `unknown`（dispatch.ts:281），`begin()` 对 unknown 递增 attempts（:151）；service.ts:213-218 的 `idempotency/pending` 分支不调用 `clearAutoContinue`，而 `beginAutoContinue` 在 5 分钟 stale 窗口内对 `pending` marker 返回 false（task-plan.ts:1344-1361，`AUTO_CONTINUE_STALE_MS = 5 * 60_000`）→ service.ts:191-193 直接 `settle`。

unknown 被 due 扫描，begin 增加 attempts，可能耗尽五次额度。另有更直接的风险：首次 unknown 保留 pending autoContinue marker，下一次调度在五分钟 stale 窗口内 `beginAutoContinue()` 返回 false，service 随即 settle，可能尚未真正对账便终结 action。

修改：统一 Dispatch 与 plan autoContinue 状态的权威来源；将 reconciliationCount 与 submitAttempts 分离；unknown 不得因 pending marker 直接 settle；只有确认未入队才重发，且使用同一幂等键；对账超时应显式呈现待人工处理，不得静默终止；busy 释放绑定真实 turn，缓存回执不得重复增加 busy。

验收：连续六次以上 unknown 后可正常对账；首次 unknown 后一分钟再次 sweep 不得假 settle；分别验证最终 queued、可安全 retry、长期无法确认三种结果；同一 action 不重复执行。

### M8-04 / P1：暂停/取消与实际 submit 仍存在竞态

位置：`service.ts:156–229`、`task-plan.ts:1003–1035,1200–1220`、`server/routes/instance/agent-tasks.ts`，以及对应 Effect HttpApi handler。

核验：`pause`/`cancel` 只写数据库（task-plan.ts:1003-1015、1199-1215）；cancel 路由 `abortRuntimeSession(...).catch(() => undefined)` 后仍返回 `ok: true`（agent-tasks.ts:243-244），而 pause/continue 返回 `stop-unconfirmed`。

数据库取消并不能阻止已经开始的异步 submit。若 abort 先于 enqueue 完成，模型仍可能在取消之后启动。取消接口忽略 abort 异常并返回成功，与暂停的确认停止语义不一致。

修改：引入 cancelling 中间态；在提交、取消、暂停之间建立 per-plan/session 协调、取消代次与 fencing；真实 turn 停止确认后才终结；考虑所有子 Agent，禁止取消一个计划误停不相关会话；超时保留可重试的未确认状态；Hono 与 Effect 行为一致。

修改（补充）：

- 先修确认原语：`abortAndConfirmSession`（`session-view.ts:938-956`）用 `runtime.wait()` 与 5s 超时竞速，且 `wait()` 无论 resolve 还是 reject 都算「已停止」——它证明的是「等待结束」而不是「turn 已停」。必须改为可验证的停止证据（`turn/end{aborted}` 事件或子 Agent 状态），否则本条验收无法真正达成。
- 统一 Hono 与 Effect 的响应契约：Effect 端 handler 返回的 `reason: "stop-unconfirmed"` 会被成功 schema 编码时丢弃（`httpapi/handlers/agent-tasks.ts:94`、`:121`，已实测），客户端拿不到「停止未确认」信号；cancel 路由也必须与 pause 一致，未确认时不得返回 `ok: true`。
- `resume()` 在 `pausing`/`resuming` 期间必须直接拒绝（见 B-03），不得重排运行中步骤。

验收：在 submit 前、在飞 submit、已接收未回执、子 Agent 执行中分别取消/暂停；确认停止后不得有新工具调用或副作用；停止失败不得显示最终成功；其他会话持续运行。

### M8-05 / P1：副作用步骤自动次数耗尽后的人工处置

位置：`task-plan.ts:900–955,1148–1178`。

核验：`gated = repairable && sideEffect && effectOutcome !== "not-started"`（:933）；次数耗尽即 `failed` 且无 `resumeBlocked`，而 `forceStep` 要求 `resumeBlocked === true` 或 grant 过期（:1155-1157）→ 抛错，无法恢复。

当前 `gated = repairable && sideEffect && effectOutcome !== "not-started"`。当 maxAttempts=1 或次数耗尽，结果不确定的副作用步骤直接进入 failed，无法通过现有 forceStep 恢复。是否允许人工再执行属于产品策略，需要明确，而非直接扩大自动重试权限。

修改：区分自动重试耗尽、外部结果未知、已执行、未执行；提供人工核查、认定已完成、终止或明确授权后重试的路径；重新执行仍需一次性、限时、绑定 fence 的授权。默认禁止盲目重放。

验收：maxAttempts=1/3 最后一次失败且结果未知时，UI 可核查和处置；没有人工授权不得重放；授权过期、重复点击、迟到回执均安全。

### M8-06 / P1：Runtime Instance ID 跨宿主唯一

位置：`runtime-registry.ts:35–55`、`task-plan.ts:1437–1450`。

核验：`rt_${++generations}` 为进程内计数（runtime-registry.ts:43）；`executorAlive` 对本进程不认识的实例回退到记录的 pid（task-plan.ts:1441-1447）；`stopped` 集合只增不减。

当前 `rt_${++generations}` 在进程重启后重复，而任务记录持久化该 ID，可能误把旧执行者认成新执行者。

修改：使用持久化 host UUID + 每进程 runtime UUID（方案见 D-M8-03），保存运行实例身份及必要的 PID/启动时间；兼容历史 rt_N，不能只凭旧 ID/PID 推定存活；清理 stopped registry 的长期增长。

验收：宿主 A/B 同时运行、宿主重启、PID 复用、新旧任务混存时，均不会误认、误回收或错误续跑。

设计前置（开工前必须先定，否则实现会卡住或随意选择）：

- 宿主启动标识按 **D-M8-03** 结论实现：持久化随机 host UUID + 每进程 `crypto.randomUUID()` runtime UUID（`service.ts` 已有 `randomUUID` 用法）。要求：host UUID 存放在 runtime home 下、权限 0600、首次启动生成后复用；多宿主各自生成天然不冲突；不依赖 `kern.bootsessionuuid`（仅 macOS）也不依赖 pid（可复用）。
- 历史 `rt_N` 与本进程不认识的实例**一律视为不可信，只按租约过期回收**；`executorAlive` 删除 pid 回退，pid 仅保留为诊断字段。理由：pid 在多宿主下无意义，在单宿主重启后可能被复用。落成测试。
- 验收中的「不误认、误回收」要用可构造场景表达：同 ID 重启、PID 复用、新旧任务混存各一条用例。

### M8-07 / P1：持久化 Session 路由及自动恢复

位置：`session-map.ts`、`runtime-registry.ts`、`service.ts:156–185,847–920`。

核验：`runtime_session_map` 无 provider/model 列（`session-map.sql.ts`）；`sessionOwners` 为内存 Map（service.ts:124）；唯一 live runtime 兜底（:176-188）；`runtimeForSession` 无绑定时走默认路由（:915-922）。

Session→Runtime 归属主要存在内存 Map。持久化 Session 映射未记录 Provider/Model 路由；宿主重启或 Runtime 被回收后，多 Runtime 工作区无法可靠选择原执行者。当前唯一 live runtime 兜底也不证明其模型路由正确。

修改：持久化期望 Provider/Model、工作区与必要配置版本；恢复时按原路由重建 Runtime，不依赖用户再发消息；缺少路由或凭据时明确阻塞；子 Agent 继承并记录实际执行路由；历史数据采用可解释的兼容策略。

验收：同目录 DeepSeek/GLM 两个会话并行执行，分别 kill DSH、kill host、重启宿主，任务恢复到正确模型、目录、Agent 与权限，不误停另一任务。

迁移与回填（补充）：

- `runtime_session_map` 加列必须走 drizzle 迁移（`packages/opencode` 下 `bun run db generate --name <slug>`），列名用 snake_case；回滚策略与 M1 的可空列一致（回滚即忽略）。
- 历史行 provider/model 为空时按 **D-M8-01**：恢复时**明确阻塞并提示用户重新发起**；不得回退目录默认路由，不得静默用默认模型执行。验收需覆盖「历史会话的计划恢复被阻塞且给出可理解提示」。
- 验收里的「权限」需明确口径：指 DSH 审批预设（profile / approval）、产品 session ruleset，还是两者都要恢复。

### M8-08 / P1：真实进程级可靠性验收

现有 `m7-reliability.test.ts` 主要为真实数据库和构造状态测试，不等于实际 DSH 进程故障测试。

核验：该文件自述使用「真实 plan store / dispatch table / runtime instance registry」，以写入已过期租约与回执代替真实故障，不启动 DSH 进程。

必须覆盖：双 Runtime 崩溃隔离、Dispatch 每个持久化窗口 SIGKILL、submit/cancel 并发、多宿主 sweep、unknown 长期恢复、迟到回执、实际副作用去重、自动续跑无需用户输入继续。

建议补测长工具调用超过 180 秒且无模型 checkpoint 时的 lease 行为，避免仍在执行的任务被错误回收；此项为待验证风险。完整运行真实 DSH + opt-in 测试，并记录确切 HEAD、环境、命令、输出与退出码。

前置条件与方案（补充）：

- 真实 DSH 依赖 `OCTO_DSH_BIN`；未设置时 `test/runtime` 默认 259 pass / 134 skip。必须写明环境前置（DSH 闭包来源、Node 版本、原生模块签名），缺环境时标 BLOCKED，不得把 skip 当通过。
- 「多宿主 sweep」需要两个宿主进程共享同一 SQLite：先确定 DB 路径、WAL 与锁行为，并说明如何起第二个进程；现有测试全部是单进程。
- 「每个持久化窗口 SIGKILL」需要可控子进程与端口方案（脚本化，不依赖人工 kill）。
- 「长工具调用 >180s 且无 checkpoint 的 lease 行为」是探查项，**不作为 M8-D 退出标准**；探查结论写入 `RISK_REGISTER.md` 即可。
- unknown 对账类用例需说明用真实 DSH 还是可控桩：unknown 的语义是「可能已入队」，能否对账取决于 DSH 侧回执。

## 2A. 分支级必修（整分支补充评审，不限于本轮 diff）

以下问题不在 `5a03639b9..883c27ee` 内，但位于本分支已合入的代码中，按严重程度排列。行号以评审 HEAD 为准，执行前需复核。

### B-01 / P0：task bridge 鉴权与执行使用不同的 planId（越权）

位置：`runtime/task-bridge.ts:61`（鉴权）与 `:128/143/153/166/177/183/188`（执行）。

`planId = query.planId ?? body.planId` 用于 `authorizePlanAccess`，而 claim / complete / fail / checkpoint / milestone / resume / cancel 一律用 `String(body.planId)`。`?planId=自己有权限的A` + body `{planId:"B"}` 即可操作他人计划——这是 M1 刚加固过的授权路径上的缺口。

修改：所有路由统一只读一个来源（建议 POST 只用 body、GET 只用 query），鉴权与执行必须使用同一个值；补「query 与 body planId 不一致即拒绝」的回归。

验收：`repro-authz` 增加用例——持 A 的会话对 B 的 planId 发起 claim/complete/resume/cancel（query 与 body 各组合一次）全部 403；合法路径不受影响。

### B-02 / P1：重命名会清空子会话父链，授权链断裂

位置：`runtime/session-map.ts:59-66`（冲突分支 `parent_dsh_session_id: input.parentDSHSessionID ?? null`）、`runtime/session-view.ts:1133`（rename 不传 parent）。

子会话改名后 `parent_dsh_session_id` 被置空，`task-plan.ts` 的 `ancestry()` 授权链断裂，合法子代理被拒。

修改：冲突分支仅在 `input.parentDSHSessionID !== undefined` 时更新该列。

验收：子会话 → rename → 子代理仍可 claim 父计划委派的步骤；父链为空的会话仍被拒。

### B-03 / P0：`resume()` 在 pausing/resuming 期间重排运行中步骤

位置：`runtime/task-plan.ts:1037-1048`（resume）与 `:443-460`（`requeueRunning` 只判 `status === "running"`，不看 fence / 租约）。

产品路由有 `stop-unconfirmed` 守卫，但模型侧 `POST /runtime/task/plan/resume`（`task-bridge.ts:181`）没有：模型在暂停未确认时调用 resume，运行中步骤被重新排队，非副作用步骤重复执行。这与 R-82 的修复意图直接矛盾。

修改：`pausing`/`resuming` 期间 resume 直接拒绝；`requeueRunning` 按 fence / 租约复核（产品端 resume 走同一函数，同样要改）；模型侧 resume 按 **D-M8-04** 下线，落地范围见 §2B。

验收：模型侧 resume 恒被拒绝（含 owner 会话）；产品端 resume 在暂停未确认时被拒、确认后正常；并发 claim 下不重复排队。

### B-04 / P1：删除会话不清理 dispatch / evidence / receipt

位置：`runtime/session-view.ts:1433-1468`。

只删 `runtime_task`；残留 `runtime_dispatch` 行仍被 `service.ts:146` 的 `Dispatch.due()` 取出，`requirePlan` 抛错 → 每 60s 一条 warn 且行永不终结。另有死代码 `const runtime = await runtimeForSession(...)` + `void runtime`（为删除而拉起 DSH 进程）。

修改：按 plan / session 清理 dispatch、evidence、receipt 等四张表；去掉无用 runtime 变量。

验收：删除会话后 sweep 不再产生 warn；同 runtime 的其它会话不受影响。

### B-05 / P1：bridge 进程健壮性（丢数据 / 挂死 / 崩溃）

位置：`runtime/mcp-bridge.ts:167-197`（`readLine`）、`:406`；`runtime/model-bridge.ts:180,326-329,359-361`；`runtime/agent-bridge.ts:66`；`runtime/tool-bridge.ts:134`；`runtime/task-bridge.ts:52`。

- `readLine` 摘掉 `data` 监听后 socket 仍处于 flowing 模式，`await decide()` / spawn 期间客户端已写出的字节（如 MCP `initialize`）在 `pipe` 前丢失 → relay 挂到超时。
- `res.once("drain")` 在已销毁的 response 上永不 resolve，客户端断开后 `run()` 不 settle；`close()` 无 `closeAllConnections()`，一条打开的 NDJSON 流可让关闭永久挂起。
- 五个 bridge 都在鉴权前 `new URL(req.url, "http://" + req.headers.host)`，异常请求（`Host: [`、路径含 `%`）会在 `createServer` 回调内抛出并崩掉宿主；`listen` 未挂 `error` 监听（端口占用即崩）。

修改：`readLine` cleanup 里 `socket.pause()`；drain 与 close / abort 竞速并先判 `res.destroyed`；URL / 解码异常返回 400；`listen` 挂 `error`；`close()` 记录 AbortController 并 `closeAllConnections()`。

验收：MCP stdio relay 在握手期间连续写入不丢字节；客户端断开后 run 在 1s 内 settle；畸形 Host / 路径返回 400 且进程存活；端口占用不崩宿主。

### B-06 / P1：`listSessions()` 被当成全量列表

位置：`runtime/adapter.ts:199,325`、`runtime/read-model.ts:331`、`runtime/session-resolve.ts:28`、`runtime/session-view.ts:304,1025`（同文件 `:430` 已有带 cursor 的调用）。

不传也不跟随 cursor：`ensureLive` 找不到就跳过 resume，`sessionActive` 误报 false → `reconcilePendingReceipt` 可能重发已入队的 turn（重复执行）。

修改：统一一个跟随 cursor 的分页 list，或改用单会话查询。

验收：超过一页的会话列表下 resume 与回执对账行为正确；不产生重复提交。

### B-07 / P1：打包与发布流水线

位置：`packages/desktop/scripts/stage-runtime-resources.ts:133,149`、`src/main/runtime-env.ts:38`、`electron-builder.config.ts:64-68`、`.github/workflows/publish.yml`。

- Windows 包内 node 被拷成 `node/bin/node`（无 `.exe`），`process.ts:102` 直接 spawn → ENOENT。
- afterPack 只校验 arch、manifest 无 platform；在 x64 宿主上暂存后 `--win` / `--linux` 会把 Mach-O node 打进 Windows 包且校验通过；`publish.yml` 矩阵里的 `windows-2025 --arm64`、`ubuntu-2404 aarch64` 目标会恒定失败。

修改：三处按 `process.platform` 命名；manifest 记录 platform 并在 afterPack / verify 一起比对；矩阵按目标架构暂存或条件跳过。Windows 完整验收仍按既有决策不在本轮范围，但不得产出必然损坏的包。

### B-08 / P1：CI 在缺少 DSH 时静默报绿

位置：`.github/workflows/test.yml:216`。

`OCTO_DSH_BIN` 为空时套件按 `process.env.OCTO_DSH_BIN ? describe : describe.skip` 整体跳过，正是该处注释要防的「绿灯未测」。

修改：加一步非空断言，为空即 fail；或在 job 内显式校验 skip 数量。

### B-09 / P2：历史读取仍全量扫描（R-55）

位置：`runtime/memory.ts:740`、`runtime/session-view.ts:1147`（`control.events(id, 0, 100_000)`；同文件 `:549` 已有分页实现 `collectRuntimeEvents`）。

修改：两处改用分页扫描；补 10 万事件以上会话的测试。

### B-10 / P2：事件发布非串行

位置：`runtime/event-bridge.ts:24-35`。

`publish()` 是 fire-and-forget 且每次 await 实例加载，同会话多次 publish 可乱序，delta 先到会被 reducer 丢弃 → 流式文本丢失。

修改：按 sessionID 串行化发布队列；publish 失败只记日志。

### B-11 / P2：评审 HEAD 之后新增提交（`3899ef2d4`）中的问题

- `packages/desktop/scripts/predev.ts:43`：`resources/icons` 是所有渠道共享产物（`copy-icons.ts:8` 固定 dest），切换 `OCTO_CHANNEL` 后 `icons/<channel>` 比产物旧 → 跳过拷贝，dev:beta / prod 带 dev 图标。修：写 `.channel` 标记文件，或把渠道纳入 staleness 判断。
- `packages/desktop/electron.vite.config.ts:192`：`optimizeDeps.include: ["vditor"]` 无效——renderer root 为 `packages/desktop/src/renderer`，vditor 只装在 `packages/app/node_modules`，Vite 只会 warn，首次点「编辑」仍触发整页 reload。修：删除，或改为 `"@opencode-ai/app>vditor"`。
- `packages/desktop/src/main/ipc.ts:1073`：`list-directory` 仍接受 renderer 任意路径（可递归列 `~/.ssh`），新增的 `node_modules` 静默跳过是行为变更（归档调用方可能漏文件），且无深度 / 条数上限。修：限制允许根目录、把跳过做成参数、加上限。
- `packages/app/octoapp/pages/make/components/result-viewer/design-plan-renderer.tsx`：懒加载期间 `vditorInstance` 仍为 undefined，双击「编辑」会创建两个实例并泄漏第一个。修：用 in-flight promise 去重。

前端「操作员动作被后台刷新作废导致 busy 卡死」已由 UX-07 覆盖，不在本节重复。

## 2B. 决策点（已由用户确认，2026-12-17）

以下四项原为待决策点，用户已确认按评审建议执行。执行 Agent 直接按「结论」实现，不再提问；若实现中发现结论不可行（例如平台限制），必须回到本文提出**新的**决策点并停下相关项，不得静默改口径。

| 编号 | 决策 | 结论 | 依据 / 备注 |
|---|---|---|---|
| D-M8-01 | M8-07 持久化路由后，历史会话（provider/model 为空）的长程任务如何处理 | **明确阻塞并提示用户重新发起**；不回退目录默认路由，不静默用默认模型执行 | 安全优先：用错模型执行带副作用的步骤比阻塞更危险 |
| D-M8-02 | M8-E 是否纳入本轮 | **只纳入 UX-01、UX-02、UX-07**；UX-03/04/05/06 与 AT15 移出本轮，另行排期 | 本轮聚焦可靠性与操作正确性。AT15 属质量比较、与可靠性无直接关系，一并移出；§5 的 AT15 规则建议保留备查 |
| D-M8-03 | M8-06 的宿主启动标识方案 | **持久化随机 host UUID + 每进程 `randomUUID()` runtime UUID** | 原建议仅为「开工前确定」，此项由评审补充推荐并经用户确认。不依赖 `kern.bootsessionuuid`（仅 macOS）也不依赖 pid（可复用），跨平台一致 |
| D-M8-04 | 模型侧 `octo_plan_resume` 是否保留（B-03） | **不保留：仅产品端可 resume** | 彻底消除「暂停未确认时模型重排步骤」的路径，优于在模型侧加状态判断 |

D-M8-04 的落地范围（已核验）：`runtime/plan-tools.ts:242`（`OctoPlanResumeTool`）、`src/tool/registry.ts:273,315`、`runtime/task-bridge.ts:181`（`POST /runtime/task/plan/resume`）三处一并下线——工具 schema 移除、bridge 路由返回 403 或移除。受影响测试：`test/runtime/repro-session.test.ts:215,229`（原期望 owner resume 200，改为「模型侧一律拒绝」）、`test/runtime/m1-authz.test.ts:184,203`（保持拒绝）、`test/runtime/service.integration.test.ts:922`（工具清单）。按 DoD「不删测试、不降低断言」：改为断言新契约（模型侧 resume 恒拒绝 + 产品端 resume 正常），不得删除覆盖。模型侧 `octo_plan_cancel` 保留（终态操作），但同样受 M8-04 的 cancelling 中间态约束。

## 3. 产品能力未完成项（建议 M8 第二阶段）

范围说明（按 **D-M8-02**）：本轮 M8-E **只做 UX-01、UX-02、UX-07**；UX-03/04/05/06 与 AT15 移出本轮、另行排期，作为遗留项记入 `PROGRESS.md` / `RELEASE_CHECKLIST.md`。M8-E 仍排在 M8-D 之后。

| 编号 | 功能 | 当前缺口 | 验收标准 | 本轮范围 |
|---|---|---|---|---|
| UX-01 | 多 Plan 管理 | `session-task-plan.tsx` 仅选择一个未完成计划 | 同一 Session Family 多计划可查看、切换，操作只作用目标计划 | **纳入** |
| UX-02 | Agent 拓扑 | 已有执行 Agent 字段，缺完整父子树 | 显示主/子 Agent、运行状态及所属步骤，跳转真实子会话 | **纳入** |
| UX-03 | DAG 可视化 | 有依赖与阻塞信息，缺图形展示 | 显示并行、依赖、失败阻塞，不改变现有对话布局 | 移出，另行排期 |
| UX-04 | 执行详情 | 子 Agent 过程、工具日志与证据入口不足 | 支持展开查看实际工具、日志、错误、checkpoint 与 evidence | 移出，另行排期 |
| UX-05 | 消耗统计 | 缺完整 Agent 级耗时、Token、Cost 汇总 | 基于真实记录统计，未知值标未知，不伪造计量 | 移出，另行排期 |
| UX-06 | Goal 交付视图 | 已有 acceptance，交付物与证据关联不足 | 展示交付物路径、验收项、未通过原因与人工签收 | 移出，另行排期 |
| UX-07 | 操作体验 | 已有暂停/继续合并按钮 | pending 与服务端状态一致；SSE 刷新不得让 busy 卡死；失败可重试；支持主题和窄屏 | **纳入** |

UI 原则：复用 OctoAgent 现有对话、输入框上方任务 Dock、标题栏任务中心和子会话机制，不另建独立聊天产品，不破坏 dev 原有交互。以上为建议扩展，不代表原任务书全部强制要求。

## 4. DSH 兼容能力缺口

仓内能力记录尚包含 `session.unshare`、`session.sharePreview`、`session.init`、`session.summarize`、`session.shell` 未支持，以及 `session.diff` 空结果覆盖。另有旧附件/图片、旧分享包迁移与真实用户数据库演练的遗留事项。

补充（已核验）：`runtime/session-view.ts:1059-1107` 的 `RUNTIME_UNSUPPORTED_OPERATIONS` 是无人引用的死导出，且与 `RUNTIME_SUPPORTED_OPERATIONS` 直接矛盾——后者仍宣称 `session.share` 等操作「支持」，而 `runtime-session-policy.ts` 对 `/share` 实际返回 501，客户端拿到的 `supported` 字段不可信。两份清单需按实际能力重写并加测试。

先逐项核对 Hono、Effect、SDK、UI 实际调用和 capability matrix，区分原生支持、兼容层、明确禁用及延期；对业务必需操作补齐，对明确不支持的入口提供可理解的反馈，不静默成功。历史迁移验收应验证会话、消息、附件数量与内容，保留原始数据和可回滚能力。Studio 按已有决策保持 in-tree，不扩大迁移范围。

## 5. 当前测试证据与缺口

以下数字来自仓内报告，未由本次评审独立重跑。

| 项目 | 记录结果 | 本轮验收要求 |
|---|---|---|
| 真实 Provider 模型矩阵 | 2 Provider / 42 模型；基础 40/42，工具 42/42 | 对两个基础轮偏差保留失败分类；补严格断言和非零退出码 |
| Reasoning | 1 个声明支持的模型有 reasoning 分片 | 验证开关 on/off 及实际模型参数 |
| 401 / 错误模型 | 永久错误不进入等待 | 保留真实路径验证 |
| 429 | 本地 HTTP stub 经完整 DSH turn 进入等待 | 验证恢复后继续执行，而非只检查等待状态 |
| 子 Agent 委派 | 真实模型原生 task + wait_agent，1 个关联子会话 | 补指定 preset、并发子 Agent 和可信证据验证 |
| 长上下文 | 108,202 字符完整存储，首尾标记正确 | 补真正触发压缩、恢复后上下文正确性 |
| Runtime M7 | 259 pass / 134 skip / 0 fail（55 文件） | 真实 DSH 环境重跑，不能把此前 332 pass 当本轮结果 |
| App 任务中心 | 14 pass / 0 fail | 补真实 renderer 多计划及操作竞态 E2E |
| Typecheck | opencode + app 通过 | 最新 HEAD 重跑 |
| 根构建 | 5/9，报告归因沙箱权限 | 在有写权限的环境复跑 `bun turbo build --continue`，判定为 9/9；SDK 生成物用归一化比较（R-43：生成顺序不稳定，逐字节 `git diff --exit-code` 会随机失败）；不能把历史 9/9 当本轮结果 |
| CI `dsh-runtime` job | 改为始终运行（`RELEASE_CHECKLIST.md` §12.2） | `OCTO_DSH_BIN` 为空必须 fail 而不是 skip（B-08） |
| macOS arm64 unsigned 包 | .app 1.7 GB、ZIP 489 MB；随包资源检查通过 | 最新 GUI 启动及长程任务实际操作；旧 DMG 不得代替最新产物 |
| AT15 | 已定义评分规则，实际 A/B 尚未见完整证据 | 按 D-M8-02 移出本轮，另行排期；下方规则建议保留备查（执行时仍需 in-tree 基线的同模型同输入与凭据） |

AT15 优化建议：现有规则偏文件存在、关键词及标签检查，只能证明基本结构。对于 UI/UX Agent，应增加设计规范遵从率、功能完整性、真实浏览器交互、页面状态、视觉一致性与产物可用性。新增评分维度应在测试前固定，两个底座按同规则重跑，避免按结果修改标准。

## 6. 明确延期事项与发布范围

按仓内 2026-12-17 决策，本轮不合入 dev、不灰度、不签名公证、不重新开启 R-92/R-93 优化，不将 Windows 或其他平台完整发布验收强行纳入本轮。

| 遗留项 | 记录 |
|---|---|
| R-92 恢复内存 | 50k turns RSS 582 MB，相比 480 MB 预算超约 21%；恢复 1.09s 达标 |
| R-93 本地开销 | prompt p95 179ms vs dev 3ms；冷启动增加约 2.7s（相关 A/B 口径） |
| 8h soak | 最新 M7 未重跑，发布前按策略重新验证 |
| DMG | 最新未产出；旧 DMG 不含本轮改动 |
| GUI 冒烟 | 最新打包未执行 |
| Windows/签名/灰度/合入 | 既有范围外或未授权，不得擅自执行 |

文档需要明确区分历史 x64 环境和本次 arm64 环境、历史测试与当前 SHA，以及已实现、已测试、已延期和验收未通过。`PROGRESS.md`、`TEST_MATRIX.md`、`FINAL_ACCEPTANCE.md`、`RELEASE_CHECKLIST.md`、`RISK_REGISTER.md` 应同步更新。

## 7. 长程开发执行顺序

| 阶段 | 工作内容 | 退出标准 |
|---|---|---|
| M8-0 | P0 先行：B-01（越权）、B-03（resume 重排）、M8-01～03（Dispatch/Receipt 权威状态） | 越权与重复提交 / 静默终结路径都有复现测试并全部翻转；同一 action 不重复提交；P0 单独签收 |
| M8-A | B-02、B-04～B-06、B-10：授权链、删除清理、bridge 健壮性、列表分页、事件串行 | 对应回归通过；无 unhandled rejection、无宿主崩溃 / 挂死 |
| M8-B | M8-04～05，停止确认原语与副作用人工处置 | 真实停止确认；副作用默认安全；其他会话无影响 |
| M8-C | M8-06～07，身份与路由持久化（D-M8-03 / D-M8-01 已定） | 双 Runtime、跨宿主重启恢复通过；迁移可回滚 |
| M8-D | M8-08 + B-07/B-08/B-09：故障注入、完整回归、打包与 CI 门禁 | 真实 DSH 测试有最新 SHA 证据；CI 不再静默 skip；不产出必然损坏的平台包；所有阻塞问题闭环 |
| M8-E（收窄） | UX-01、UX-02、UX-07（UX-03/04/05/06 与 AT15 另行排期，见 D-M8-02） | 真实 renderer E2E：多计划切换、主/子 Agent 拓扑、操作竞态下 busy 不卡死 |
| M8-F | 兼容矩阵、文档、当前范围内打包验证 | 状态一致、可复现、明确遗留，不自动发布 |

## 8. 最终完成定义（DoD）

- [ ] 所有必修项（§2 与 §2A）有代码修复或可复查反证，并附回归测试。
- [ ] P0 项（B-01、B-03、M8-01～03）单独签收：越权用例全红转绿；暂停未确认时 resume 被拒。
- [ ] 同一 action 不重复提交；迟到回执不污染新 attempt；unknown 不静默丢失——对应 `test/runtime/m7-reliability.test.ts` 与新增的 unknown / 迟到回执用例全部通过。
- [ ] 暂停/取消以真实停止为准，未确认时不返回最终成功。
- [ ] 多 Runtime、多 Agent 跨重启恢复正确路由，不重复执行已完成副作用。
- [ ] 在真实 DSH 环境运行完整 Runtime 套件及故障注入，记录 pass/fail/skip、命令、退出码和 SHA。
- [ ] App 测试及当前范围内的 GUI E2E、类型检查和构建结果可复现；CI 在缺少 DSH 时 fail 而非 skip。
- [ ] 多 Plan 切换、Agent 拓扑与操作体验（UX-01/02/07）按实际执行态呈现并有真实 UI E2E；UX-03…06 与 AT15 不在本轮，已作为遗留项写入文档。
- [ ] 文档一致，未完成或环境阻塞项明确标注，不用历史通过证据替代最新结果。
- [ ] §2B 的四项决策按结论实现；实现中若出现新的决策点，已先向用户提出并取得答复，未静默改口径。
- [ ] 不删除测试、不降低断言、不擅自改变已确定的发布范围；未授权不合入、不推送、不灰度、不签名发布。

## 9. 给开发 Agent 的执行提示词

> 以当前 exp/harness-base-switch 分支为基线，按照本任务书推进 M8 长程开发。任务范围是 §2（M7 轮次增量）与 §2A（整分支补充）两部分，**不得只按 §2 判定必修项已闭环**；本文行号以评审 HEAD `883c27ee` 为准，分支已前进到 `3899ef2d4`，开工前先以当前 HEAD 复核每条结论并先写复现测试。按 P0 → P1 → P2 推进：先完成 M8-0（B-01 越权、B-03 resume 重排、M8-01～03 的 Dispatch/Receipt 权威状态）并单独签收，再做 M8-A…M8-D。§2B 的四项决策（D-M8-01…04）已由用户确认，直接按结论实现；若实现中发现结论不可行，提出新决策点并停止相关项，不得静默改口径。M8-E 本轮只做 UX-01、UX-02、UX-07；UX-03/04/05/06 与 AT15 移出本轮，记为遗留。自主决定阶段内执行顺序，持续开发、测试、修复并记录证据；不要把单元测试通过当成真实运行验收，不要降低标准，不要把 skip 当通过。遇到环境或凭据阻塞，标记 BLOCKED 并继续其他可执行事项。严格遵守既有不合入、不推送、不灰度、不签名和 R-92/R-93 暂缓优化的决策。最终输出逐项完成情况（§2 与 §2A 分开列）、实际测试命令及结果、最新 SHA、遗留风险和下一步建议，不得在未满足 DoD 时宣称 DONE。

## 10. 源码与材料索引

以下链接固定到评审 SHA，便于复查：

- [本轮差异](https://github.com/MyHeavenDyf/UXAI/compare/5a03639b93233a2e51155303598648ca66f6c1d7...883c27eed88772b5f35471e7cb021cb58779f47c)
- [整分支差异（§2A 的依据）](https://github.com/MyHeavenDyf/UXAI/compare/aab55d6d88e9ed2ba8537ca394c9fbf941b05c84...3899ef2d4d9e605e4d1c2e69bb413ca5e13221dd)（merge-base `aab55d6d8` → 当前 HEAD `3899ef2d4`，279 个提交）
- [packages/opencode/src/runtime/dispatch.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/dispatch.ts)
- [packages/opencode/src/runtime/service.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/service.ts)
- [packages/opencode/src/runtime/task-plan.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/task-plan.ts)
- [packages/opencode/src/runtime/runtime-registry.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/runtime-registry.ts)
- [packages/opencode/src/runtime/session-map.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/session-map.ts)
- [packages/opencode/src/runtime/adapter.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/adapter.ts)
- [packages/opencode/src/runtime/submit-receipt.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/submit-receipt.ts)
- [packages/opencode/src/runtime/task-bridge.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/task-bridge.ts)
- [packages/opencode/src/runtime/session-view.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/session-view.ts)
- [packages/opencode/src/runtime/mcp-bridge.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/mcp-bridge.ts)
- [packages/opencode/src/runtime/model-bridge.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/model-bridge.ts)
- [packages/opencode/src/runtime/event-bridge.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/event-bridge.ts)
- [packages/opencode/src/runtime/memory.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/runtime/memory.ts)
- [packages/opencode/src/server/routes/instance/agent-tasks.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/src/server/routes/instance/agent-tasks.ts)
- [packages/desktop/scripts/stage-runtime-resources.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/desktop/scripts/stage-runtime-resources.ts)
- [packages/desktop/src/main/runtime-env.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/desktop/src/main/runtime-env.ts)
- [.github/workflows/test.yml](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/.github/workflows/test.yml)
- [评审 HEAD 之后的新增提交 3899ef2d4](https://github.com/MyHeavenDyf/UXAI/commit/3899ef2d4d9e605e4d1c2e69bb413ca5e13221dd)（B-11 涉及 `packages/desktop/scripts/predev.ts`、`electron.vite.config.ts`、`src/main/ipc.ts`、`packages/app/octoapp/pages/make/components/result-viewer/design-plan-renderer.tsx`）
- [packages/opencode/test/runtime/m7-reliability.test.ts](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/opencode/test/runtime/m7-reliability.test.ts)
- [packages/app/octoapp/components/agent-task-center/session-task-plan.tsx](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/app/octoapp/components/agent-task-center/session-task-plan.tsx)
- [packages/app/octoapp/components/agent-task-center/task-plan-card.tsx](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/packages/app/octoapp/components/agent-task-center/task-plan-card.tsx)
- [docs/goal/deepseek-harness-migration/M7_RELIABILITY_TASKBOOK.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/M7_RELIABILITY_TASKBOOK.md)
- [docs/goal/deepseek-harness-migration/TEST_MATRIX.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/TEST_MATRIX.md)
- [docs/goal/deepseek-harness-migration/PROGRESS.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/PROGRESS.md)
- [docs/goal/deepseek-harness-migration/RISK_REGISTER.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/RISK_REGISTER.md)
- [docs/goal/deepseek-harness-migration/FINAL_ACCEPTANCE.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/FINAL_ACCEPTANCE.md)
- [docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md](https://github.com/MyHeavenDyf/UXAI/blob/883c27eed88772b5f35471e7cb021cb58779f47c/docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md)

## 11. 执行记录

### M8-0（P0）— 2026-12-17

基线：`87804189a`（改动在工作区，未提交、未推送）。按「先写复现测试、确认红、再修复」执行。

| 条目 | 结果 | 修复要点 |
|---|---|---|
| B-01 越权 | 已修复 | `task-bridge.ts`：POST 只读 body、GET 只读 query 的 planId/sessionId，两者不一致即 403；鉴权与执行使用同一个值 |
| B-03 resume 重排 | 已修复 | `TaskPlan.resume` 在 `pausing`/`resuming` 且仍有运行中步骤时拒绝（产品路由在确认停止后传 `stopConfirmed`）；恢复判定移入同一事务并按 fence 复核；模型侧 resume 下线（`plan-tools` / `tool/registry` / `task-bridge` 403 / `octo-task-bridge` 插件） |
| M8-01 fencing | 已修复 | `Dispatch.begin` 在同一事务内原子写入 owner 与租约；带 token 的写入严格匹配 owner（不再接受 NULL）；无 token 的状态迁移直接抛错；`due()` 不再返回持租约的 pending 记录 |
| M8-02 accepted | 已修复 | `fail()` 不再接受 `accepted`；`accepted()` 需要可验证 messageId；service 把「提交失败」与「提交后持久化失败」分开，后者不再回退 failed、不清 marker；adapter 对无 messageId 的回执保留占位符并按未决处理 |
| M8-03 unknown | 已修复 | 新增 `reconciliations` 列与迁移 `20261217143000_runtime_dispatch_reconciliations`；unknown 重入只计对账次数、不消耗提交次数；新增显式 `needs-operator` 状态（对账 12 次或提交次数用尽）；`beginAutoContinue` 返回 `opened` / `submitted` / `in-flight`，`in-flight` 不再假 settle；缓存/对账回执标记 `reused`，不重复占用 busy |

测试（`packages/opencode`）：

- `bunx --bun bun@1.3.13 test test/runtime` → **282 pass / 134 skip / 0 fail**（56 文件，skip 来自未设置 `OCTO_DSH_BIN`）；M8-0 之前为 259 pass / 134 skip / 0 fail。
- `bun typecheck` → 通过。
- 新增 `test/runtime/m8-reliability.test.ts`（19 例）；`repro-authz.test.ts` 新增 4 例（B-01 修复前 3 红）；`m7-reliability` / `repro-recovery` / `task-plan` / `repro-session` / `service.integration` 按新契约更新断言，未删除任何覆盖。

本阶段未覆盖（列入 M8-D 的进程级故障注入）：service 层「accepted 之后 `commitAutoContinue` / `settle` 抛错」的端到端注入；adapter 无 messageId 回执的真实 DSH 路径；`needs-operator` 在产品侧的呈现。

### M8-A — 2026-12-17

基线：M8-0 完成后的工作区（未提交、未推送）。同样按「先红后绿」执行。

| 条目 | 结果 | 修复要点 |
|---|---|---|
| B-02 父链 | 已修复 | `session-map.upsert` 冲突分支只在调用方给出时替换 `agent` / `title` / `parent_dsh_session_id`；rename 不再清空子会话父链 |
| B-04 删除清理 | 已修复 | 新增 `Dispatch.removePlan`、`Evidence.remove`、`SubmitReceiptStore.clearSession`；`deleteRuntimeSession` 按会话的计划清理 dispatch / evidence / receipt，并删掉为删除而拉起 runtime 的死代码 |
| B-05 bridge 健壮性 | 已修复 | 五个 bridge：畸形 Host / 请求目标与无法解码的代理名返回 400（不再在回调内抛）；`listen` 挂 `error`（端口占用 → start reject，不崩宿主）；`close()` 先 abort 在途请求再 `closeAllConnections()`；`readLine` cleanup 里 `socket.pause()`（握手期间不丢字节）；`writeChunk` 以 drain / close / error 竞速并在响应已销毁时直接返回 |
| B-06 列表分页 | 已修复 | `ControlPlane.listAllSessions()` 跟随 cursor 读到底（重复 cursor 即停）；`adapter.ensureLive` / 回执对账 / `readTokenUsage` / `ensureSessionMapping` / 会话列表与 `sessionActive` 六个调用点全部改用 |
| B-10 事件串行 | 已修复 | `event-bridge` 新增按 directory 串行的发布队列（`enqueuePublish`），`publish` 与 `publishStatus` 同队；失败只记日志；队列排空后清理条目 |

测试（`packages/opencode`）：

- `bunx --bun bun@1.3.13 test test/runtime` → **313 pass / 134 skip / 0 fail**（58 文件）；M8-A 之前为 282 pass / 134 skip / 0 fail。
- `bun typecheck` → 通过。
- 新增 `test/runtime/m8-b05-bridges.test.ts`（21 例）、`test/runtime/m8-b10-event-order.test.ts`（4 例）；`m8-reliability.test.ts` 增加 B-02 / B-04 / B-06 共 6 例；`read-model.test.ts` 的 token-meter 用例改为驱动真实 `ControlPlane`（原用例只 stub 了 `listSessions`，会绕过新的分页实现）。

需要知悉的偏差：

- B-05 的「`close()` 挂起」在 bun 1.3.13 的 test runner 下无法做成红（runner 下 `server.close()` 会立即 resolve）；该行为用独立 `bun run` 脚本验证（修复前 model-bridge 挂起 >1500ms，修复后 1ms），测试中的 close 用例是回归护栏。
- B-05 的 400 在鉴权之前返回（畸形请求不会被路由，也不会放行）；未授权请求仍为 401，既有回归用例与新用例都断言了这一点。
- B-10 的串行化键是 directory 而非 sessionID（`publish` 只拿到 directory）：顺序保证更强，代价是同一 workspace 内不同会话的发布也会排队。
- B-05 为可测性新增了具名导出 `readLine`（mcp-bridge）与 `writeChunk`（mcp-bridge / model-bridge），未导出其他内部状态。

补充（2026-12-17，M8-B 期间）：B-05 的「等待 drain 的响应被销毁后必须 settle」用例改为确定性的响应替身（`write()` 恒返回 false，`destroy()` 发 `close`），因为真实 socket 何时报告写缓冲已满在 Bun 下不确定，原用例在并行负载下约 2/5 概率误报；另保留一条真实响应的 settle 冒烟用例。修复前实现（只监听 `drain`）在该替身下永不 settle。

### M8-B — 2026-12-17

基线：M8-A 完成后的工作区（未提交、未推送）。同样按「先红后绿」执行。

| 条目 | 结果 | 修复要点 |
|---|---|---|
| M8-04 停止确认原语 | 已修复 | 新增导出 `confirmSessionsIdle`：以 runtime 自己的 `state`（`running=false` 且队列为空）为唯一停止证据，探测失败即「未确认」；`abortAndConfirmSession` 覆盖整个会话族（属主 + 委派子会话），在超时内最多三轮「abort → 确认」，以捕获 abort 之后才落地的在飞 enqueue |
| M8-04 cancelling 中间态 | 已修复 | 新增 `TaskPlan.beginCancel`（相位 `cancelling`、取消 dispatch、拒绝新领取、保持既有 attempt 原状）与终态 `TaskPlan.cancel`（相位 `cancelled`）；`pausing` / `resuming` / `cancelling` 期间 `claim` 与 `ready` 一律拒绝；`resume` 拒绝 cancelling 的计划；service 在 enqueue 前复查相位，停止中的计划不再提交 |
| M8-04 路由契约 | 已修复 | Hono 与 Effect 的 cancel 都改为「beginCancel → 确认停止 → 终态」，未确认返回 `{ ok: false, reason: "stop-unconfirmed" }`（此前 cancel 无条件返回 `ok: true`）；两端响应 schema 增加 `reason?: string`（Effect 端此前在编码时丢弃）；SDK 已重新生成（`reason` 与 `agent-task.dispose`） |
| M8-05 副作用人工处置 | 已修复 | `fail()` 对副作用且结果未知的步骤一律 gated；次数耗尽时进入 `failed` + `needsDisposition`（`state: awaiting_disposition`），`forceStep` 明确拒绝；新增 `TaskPlan.disposeStep`（`completed` 认定已完成 / `terminated` 终止 / `retry` 授权重试）与两端路由 `POST /agent-tasks/:planId/steps/:stepId/dispose`，操作者身份取本机操作者；`retry` 复用一次性、限时、绑定 fence 的授权，重复处置与过期授权均安全 |

测试（`packages/opencode`）：

- `bunx --bun bun@1.3.13 test test/runtime` → **334 pass / 134 skip / 0 fail**（58 文件）；M8-A 之后为 313 pass。
- `bun typecheck`（opencode 与 app）→ 通过。
- `bunx --bun bun@1.3.13 test test/server` → 277 pass / 11 fail（49 文件）；**11 个失败全部属于 HEAD 基线失败集合**（HEAD 为 262 pass / 13 fail），无新增失败。
- 新增 `test/server/agent-tasks-stop.test.ts`（13 例，Hono 与 Effect 两端）；`m8-reliability.test.ts` 增加 M8-04（5）、M8-05（7）与停止确认原语（5）共 17 例；`httpapi-agent-tasks.test.ts` 按新的 cancel 契约更新（映射会话无 runtime 可确认停止 → 不再终态；无会话映射的计划 → 直接终态）。

本阶段未覆盖 / 遗留：

- 真实 DSH 下的停止确认（`state` 轮询）与子 Agent 停止没有端到端证据（无 `OCTO_DSH_BIN`）→ M8-D 的进程级故障注入。
- cancel 返回 `ok: false` 时前端暂无专门展示（计划快照会带 `phase: cancelling`）；操作体验属 UX-07。
- M8-05 的处置入口目前只有 API；UI 核查/处置入口属已移出本轮的 UX-04/UX-06，需在遗留项中登记。

### M8-C — 2026-12-17

基线：M8-B 完成后的工作区（未提交、未推送）。按 D-M8-01 / D-M8-03 的结论实现，同样「先红后绿」。

| 条目 | 结果 | 修复要点 |
|---|---|---|
| M8-06 实例身份 | 已修复 | `RuntimeInstances.register` 改为 `rt_<hostID>_<randomUUID()>`（不再用进程内计数器）；host 身份由 `readOrCreateHostID(dshHome)` 持久化在 `<dshHome>/octo-host-id`（0600，首次生成后复用，多宿主各自生成）；`stopped` 集合上限 512（更早的 id 变为「未知」）；`executorAlive` 改为 `executorState`（`alive` / `gone` / `unknown`）：本进程停掉的或子进程已死的实例为 `gone`，本进程不认识的实例与只有 pid 的历史行为 `unknown`——pid 可能被复用，不再作为存活证据，只按租约回收；`PlanStep.executorAlive` 仅在可知时给出 |
| M8-07 持久化路由 | 已修复 | `runtime_session_map` 增加 `provider` / `model`（迁移 `20261217160000_runtime_session_map_route`，可空，回滚即忽略）；`RuntimeSessionMap.setRoute`；路由在每次绑定（`bindRuntimeSession`）时记录，委派子会话由 `ensureSessionMapping` 继承服务它的 runtime 的路由；`continueRecoveredPlan`（已导出）无内存绑定时按持久化路由用 `runtimeForPrompt` 重建 runtime；无记录路由时 `TaskPlan.markBlocked(planId, "route-unknown")` 并结算本次调度（D-M8-01：不回退默认路由、不静默执行）；路由已知但 runtime 起不来时保持 `Dispatch.fail` 退避重试；`PlanStatus.blocked` 新增，成功领取步骤或开启新的 auto-continue 时清除；「目录内唯一 live runtime」的猜测式兜底已移除 |

**契约变化（需要知悉）**：一个执行者对本进程「未知」的 attempt（另一宿主、宿主重启后、或只有 pid 的历史行）不再因 pid 死亡被立即回收，而是等租约到期（180s）才回收；本进程内已知实例的崩溃/回收仍然即时恢复。相应更新：`task-plan.test.ts` 的 P0-05 用例、`repro-recovery.test.ts` 的夹具自检与 B04/B08 用例（改为租约到期）、`script/verify-task-recovery.ts`（recover 阶段先断言「租约未到期不回收」，再让租约到期后验证跨进程恢复）。

测试（`packages/opencode`）：

- `bunx --bun bun@1.3.13 test test/runtime` → **344 pass / 134 skip / 0 fail**（58 文件）；M8-B 之后为 334 pass。
- `bunx --bun bun@1.3.13 test test/server` → 277 pass / 11 fail，失败集合与 M8-B 之后一致（全部属于 HEAD 基线），无新增失败。
- `bun typecheck` → 通过。`m8-reliability.test.ts` 增加 M8-06（6 例）与 M8-07（4 例）。

本阶段未覆盖 / 遗留：

- 真实 DSH 的 kill DSH / kill host / 重启宿主矩阵与双 provider 并行恢复（无 `OCTO_DSH_BIN`）→ M8-D。
- `PlanStatus.blocked` 暂无 UI 展示（UX-07）。
- 恢复时的「权限」靠重建同一 profile 与产品侧 session 规则继承，映射本身不持久化审批预设；若后续需要按会话持久化审批预设，需另加列。

### M8-D（进行中）— 2026-12-17

基线：M8-C 完成后的工作区（未提交、未推送）。本阶段分两部分：可在本机完成的 B-07 / B-08 / B-09，以及需要真实 DSH 的 M8-08。

| 条目 | 结果 | 修复要点 |
|---|---|---|
| B-09 历史分页 | 已修复 | 新增 `src/runtime/event-log.ts`（`readSessionEvents` / `collectRuntimeEvents` / `HISTORY_PAGE`），`session-view` 改为复用并继续导出；`messageSeq`（fork 边界）与 `memory.extractForRuntimeSession` 不再单次读 100,000 事件，后者同时把 workspace 目录传给 `toWithParts` |
| B-08 CI 静默报绿 | 已修复 | `test.yml` 的 `dsh-runtime` job 不再用表达式读 `env.DSH_BIN`（那是运行时变量，表达式里恒为空，套件会整体 skip 后报绿）；改为在 `run` 里解析 `OCTO_DSH_SOURCE` / `$DSH_BIN`，为空或文件不存在即 `exit 1` |
| B-07 打包 | 已修复 | 暂存脚本按被拷贝 node 自己的 `platform` / `arch` 写 manifest（不再用宿主架构），Windows 落 `node.exe`；`runtime-env` 按平台找 `node.exe`、校验 manifest 字段类型、拒绝为其它平台暂存的 runtime；`afterPack` 与 `verify-runtime-resources` 同时比对 `platform` 与 `arch`；`publish.yml` 移除两个无法在 x64 宿主上诚实暂存的跨架构目标（`--win --arm64`、`aarch64 linux`），并修正「闭包不在 npm 上」的错误注释 |
| M8-08 真实 DSH 回归 | **已执行** | 本机 `.tmp/dsh`（`@deepseek-ai/dsh@0.2.2-rc.5`）+ `.tmp/node24`（Node 24.22.3，arm64）可用；`OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` |

真实 DSH 下的发现与修复：

- `routes.test.ts` 的「disabled runtime」用例依赖环境里 `OPENCODE_RUNTIME` 恰好未设置，而 DSH 门禁 job 恰恰设置了它 → 改为用例内显式 `in-tree` 并恢复（原用例在该 job 下必然失败）。
- `phase-e.integration.test.ts` 的「kill DSH mid-plan」用例用「死 pid」模拟宿主崩溃，M8-06 之后 pid 不再是证据 → 改为租约到期。
- `repro-session.test.ts` 的 B07「迁移模型不停掉另一会话的进程」此前标 `test.failing`，在真实 DSH 下连续通过（HEAD 上同样通过）→ 已翻转为 `test`。

测试（本阶段当前结果）：

- `packages/opencode`：`bun typecheck` 通过；`test/runtime`（无 DSH）0 fail / 134 skip；`test/server` 277 pass / 11 fail（与 HEAD 基线一致，无新增）。
- `packages/desktop`：217 pass / 0 fail（21 文件，新增 3 例 `runtime-env` 平台用例）；`bun typecheck` 通过。
- `packages/app`：`bun typecheck` 通过。
- 真实 DSH：`test/runtime` 首次运行 427 pass / 8 skip / 4 fail（其中 3 个为 HEAD 即存在的环境性失败，1 个为 M8-06 契约变化，已修）；修复后的复跑结果见本节末尾的补充行。

M8-08 多进程故障注入（2026-12-17 追加）：新增 `script/verify-dispatch-crash.ts` 与 `test/runtime/m8-dispatch-crash.test.ts`（7 例，`OCTO_DSH_BIN` 门控），全部通过：

- **Dispatch 六个持久化窗口的 SIGKILL**：真实宿主进程在「领取后 / `dispatching` 后 / auto-continue marker 后 / enqueue 之后 `accepted` 之前 / `accepted` 之后 marker 提交之前 / marker 之后 `settle` 之前」自杀；第二个进程运行真实的 `continueRecoveredPlan`，断言该计划的续跑提示**恰好入队一次**（按 `agent/inbox/spliced` / `user/message` / 队列中的去重 prompt id 计数）且 dispatch 记录收敛（`settled` 或 `accepted`）。
- **多宿主 sweep**：宿主 A 持有两个 attempt（一个租约存活、一个租约已过期）并保持存活；宿主 B（独立进程、同一 SQLite）只回收过期的那个，存活 attempt 保持 `running`，并按持久化路由续跑丢失的计划（一次入队）。
- 夹具要点：子进程异步 spawn（桩 provider 要服务子进程的 turn）；crash 阶段重放序列，提示词用导出的 `autoContinuePrompt`（否则同一幂等键的 payload 不同会被判为冲突）；租约与 marker 用「写入已过期」代替等待；turn 等待有上限。
- 观察：提示词先以 `agent/inbox/spliced`（自带 id）进入日志，turn 物化后才成为 `user/message`；宿主被杀时 turn 以 `turn/end{aborted, disposed}` 结束。

M8-08 仍未覆盖：

- 提交落在 `SubmitReceiptStore.begin` 与 `commit` 之间（回执为占位符、记录进入 `unknown`）的真实崩溃——需要 adapter 内的注入点；该状态机由 M8-03 单测覆盖。
- 真实 DSH 下的 submit / cancel 竞态专项用例（已确认/未确认两条路径由既有 B02 与 phase-e cancel 用例覆盖）。
- 工具级副作用去重：计划层门控与宿主证据是现有机制，工具重放风险 R-10 仍开放。
- 长工具调用 >180s 无 checkpoint 的租约探查（任务书已明确它不是退出标准）。

补充（真实 DSH 复跑，2026-12-17）：`test/runtime` → **432 pass / 8 skip / 0 fail**（58 文件，440 用例，175s；故障注入用例加入前的数字）。8 个 skip 为未开启的 provider 兼容性矩阵（需真实 provider 凭据）。HEAD 基线（同一环境）为 343 pass / 8 skip / 3 fail。加入故障注入后的最终数字见下一行。

最终（M8-F 之后，同日）：`test/runtime`（真实 DSH + `OCTO_TOOL_BRIDGE_TEST=1`）→ **444 pass / 8 skip / 0 fail**（60 文件，452 用例，233s）；无 DSH 环境 → 350 pass / 143 skip / 0 fail；`bun typecheck`（opencode / desktop / app）通过。

### M8-E — 2026-12-17

基线：M8-D 完成后的工作区（未提交、未推送）。范围按 D-M8-02：只做 UX-01、UX-02、UX-07。

| 条目 | 结果 | 实现要点 |
|---|---|---|
| UX-01 多 Plan 管理 | 已实现 | `useSessionPlan` 返回 `{ plan, plans, selectedId, select, busy, pending, error, retry, run }`；多计划时显示切换控件（标题 + 进度 + 进行中/已结束），切换后重新拉取并把 watch 切到该计划；操作只作用选中计划；显式选择或动作会 pin 住选择，后台 re-list 不会抢走 |
| UX-02 Agent 拓扑 | 已实现 | 新增 `agent-topology.tsx`（`buildAgentTopology` + `AgentTopology`）：节点 = 计划属主 / 执行会话 / 执行 Agent，带运行状态与所属步骤；只有会话存储认识的会话才是链接（点击 `navigate('/make/<sessionID>')`，无路由上下文时不渲染假链接）；已接入 Dock 展开区 |
| UX-07 操作体验 | 已实现 | 后台读取与操作员动作使用两套令牌：后台刷新不会作废进行中的动作，`busy`/`pending` 在 `finally` 无条件复位；读取与动作失败都落到错误条并可重试（动作重试复用同一幂等键）；`cancelling` / `blocked` / `awaiting_disposition` 展示，`ok: false`（停止未确认）显示过渡态并抑制终态 chip；颜色改用 `--octo-*` 主题变量；窄屏用组件内 `<style>` + `@media (max-width: 560px)`；`watchAgentTask` 改为指数退避 + 抖动 |
| 类型 | 已更新 | `context/agent-task.ts`：`phase` 增加 `cancelling` / `cancelled`、新增 `blocked`、步骤 `state` 增加 `awaiting_disposition`；`plan-runtime.ts` 去掉重复声明，改为类型别名 |

测试（`packages/app`）：

- `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center` → **26 pass / 0 fail**（5 个文件；既有 18 条全绿，新增 `agent-topology.test.tsx` 3 条与 `session-task-plan.m8.test.tsx` 8 条）。
- `bun typecheck`（app 与 opencode）→ 通过。
- 新增用例覆盖：后台刷新在动作在途时落地而 busy 不卡死（做过变异验证）、多计划切换与「操作只打到选中计划」、列表失败与重试且无 unhandled rejection、拓扑渲染与真实会话跳转、`cancelling` / `blocked` 展示、动作 `ok: false` 不显示成功终态、动作失败重试。

需要知悉的偏差：

- 切换控件**默认折叠**（「切换计划（N）」按钮）：既有 B11 复现用例断言 Dock 文本不得含旧计划标题，而常显列表会列出全部计划标题；该测试文件按约定未改。
- `agent-task.ts` 的 `planOf()` 仍丢弃 `ok` / `reason`，界面按 `phase` 判定未确认状态（服务端 `ok: false` 必然带 `pausing` / `resuming` / `cancelling`）。
- `busy` 仍是单一全局动作：动作在途时切换计划不清 busy（避免并发动作与 `finally` 竞态），`pending` 文案按计划过滤。
- 额外两处小改动：每 20s 重新 list 一次会话族（让其它 runtime 新建的计划出现在切换列表）；Card 增加 `awaiting_disposition` 的「等待处置」chip（仅展示，处置动作属已移出的 UX-04/06）。
- 未做：UX-03/04/05/06（按 D-M8-02 移出本轮），因此 M8-05 的人工处置目前仍只有 API。

### M8-F — 2026-12-17

基线：M8-E 完成后的工作区（未提交、未推送）。

| 条目 | 结果 | 要点 |
|---|---|---|
| 兼容矩阵（§4） | 已完成 | `capability.ts` 成为单一事实源：`session.share` 由 `native` 改为 `unsupported`（该路由实际返回 501），`session.export` 由 `native` 改为 `overlay`（经投影的 portable 导出），新增 `session.command`（已知命令转成 prompt，未知命令 501）；501 应答里的 `supported` 列表改为由矩阵派生；矛盾的 `RUNTIME_UNSUPPORTED_OPERATIONS` 死导出删除；新增 `test/runtime/capability.test.ts`（5 例：策略拒绝的路由必须在矩阵中为 unsupported 且不在 supported 列表、矩阵不得声称未提供的操作为已提供、supported 恰为矩阵减去 unsupported、handler 级拒绝与矩阵一致、已提供的路由不被策略拒绝） |
| 文档同步（§6） | 已完成 | `PROGRESS.md`（新增「第十三轮 M8」并修正过期的「未完成事项」与 M3-8 重复行）、`TEST_MATRIX.md` §28（本轮命令与结果、与 HEAD 基线对比）、`RISK_REGISTER.md`（R-55 关闭；新增 R-101…R-105）、`RELEASE_CHECKLIST.md` §13、`FINAL_ACCEPTANCE.md` §8 |
| 范围内打包验证 | 已完成（DMG 除外） | 修正暂存脚本的「已是最新」判定（缺 `platform` 的旧 manifest 必须重排）；重新暂存后 manifest 为 `platform: darwin, arch: arm64`；`bun run prebuild`（47 个迁移，含 M8 两个）→ `bun run build` → `bun run package:dev` 产出 `.app` 与 `octo-desktop-mac-arm64.zip`（493 MB）；`verify-packaged-runtime` → `PACKAGED_RUNTIME {… "ok":true}`；`app.asar` 含 M8 逻辑。DMG 步骤在本环境失败（dmg-builder 创建 `/Applications` 符号链接时报 `OSError: [Errno 28] No space left on device`），与 M7 记录的环境限制一致；旧 DMG 不含本轮改动 |

未做 / 遗留：

- GUI 启动冒烟与长程任务实操（本轮只验证随包运行时闭包与产物内容）；8h soak 重跑；签名与公证；Windows / x64（范围外）。
- R-101…R-105（工具级副作用重放、`needs-operator` / `blocked` / 处置入口无 UI、占位符回执窗口未注入、未知执行者按租约回收、客户端契约残留）。
- 结论：**不发布**——改动未提交、未推送、未合入 dev，未获授权。
