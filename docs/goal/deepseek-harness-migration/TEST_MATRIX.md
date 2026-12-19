# TEST_MATRIX — 第十一轮生产交付测试矩阵

> 建立时间：2026-12-16（北京时间）
> 依据：`docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` §5 / M0
> 环境与版本：见 `BASELINE.md`（macOS 26.5 arm64；DSH `@deepseek-ai/dsh@0.2.2-rc.5`；Node v24.22.3）

## 关键结论索引（2026-12-17，**历史口径**）

>
> **⚠️ 索引口径更新（2026-12-18，M10-J-6）**：下表是 2026-12-17（第十一轮/M8）口径，**已不是当前口径**。
> **当前口径以本文件最新一节为准**（M10 各批见 **§30–§36**，最新数字在 **§35**），
> 并由 `scripts/m10-fourway-check.py` 与 `PROGRESS.md` 的「当前测试口径」**自动比对**（漂移即非 0 退出）。
> **本节不再硬编码数字**（2026-12-18 自查发现此处曾停留在 607/9/0，与 §35 的 636/9/0 漂移，已改为指向最新节）。
> AT 达成情况见 `m10/AT_CHECKLIST.md`。
> 下方表格保留为历史记录，其 §18 门禁数字（332 pass）等**不得**再作为当前结论引用。

| 主题 | 结论 | 章节 |
|---|---|---|
| 门禁 | `test/runtime`（真实 DSH + opt-in）**332 pass / 0 fail**；仓库级 typecheck 12/12 | §18 |
| AT 覆盖 | 达成 17 / 部分 2（AT06 8h soak、AT17 Windows 范围外）/ 未做 1（AT15 需场景与评分）；**真实模型矩阵已跑（42 模型，工具 42/42）** | §13 / §24 |
| dev 同口径 A/B | 本分支 in-tree 与 `origin/dev@e0b2600b4` 持平（1–2 ms vs 2 ms）；DSH prompt p95 179 ms vs 3 ms | §21 |
| 开销归属 | 控制面往返 1–5 ms；产品 prompt 路径 62 ms ≈ 原始 turn 73 ms；宿主侧仅 4–9 ms | §22 / §23 |
| 恢复包线 | 50k resume 1.09 s（达标）；RSS 582 MB（超基线 21% → **R-92**） | §12 |
| 内存 | 长生命周期 8000 turn：553→574 MB，净增 ~0.3%/千 turn，**无泄漏** | §19 |
| 列表性能 | 全局 2166 ms → ~30 ms；项目级 2577 ms → 2–5 ms | §11 / §17.2 |
| soak | 60 分钟：43,053 turn / 0 失败 / 287 次重启 / 峰值 808 MB；8 小时进行中 | §14 / §18.1 |
| 产物 | `.app` 1.8 GB + zip 493 MB + DMG 962 MB，含全部修复并复验；退出无残留 | §11 |
| 评审 | 三轮独立评审：必修 6 + 建议 20 全部修复 | §18 |
| 回滚 | 本机三进程演练通过（回滚不清理数据、切回即恢复） | `GRAY_RELEASE_ROLLBACK.md` |
| Release blocker | **R-92**（恢复内存）、**R-93**（本地请求开销）——待产品决策 | `RISK_REGISTER.md` |

## 0. 约定

### 0.1 复现测试的写法（`test.failing`）

M0 为 B01–B18 编写**复现测试**：每个测试断言「修复后应有的正确行为」，在当前代码上**必然失败**，因此用 `test.failing(...)` 包裹。

- `test.failing` 通过 = 缺陷**仍然存在**（复现成立）。
- 缺陷修复后，`test.failing` 会**转红**，此时把 `test.failing` 改为 `test` 即成为回归测试。
- 每个复现测试上一行都有注释 `// B0X 复现：缺陷修复后把 test.failing 改为 test`。
- 为防止「前置条件坏了被 `test.failing` 静默吞掉」，关键夹具在 `test.failing` 之外校验（`beforeAll`/`beforeEach` 断言 + 对照组普通 `test`）。

### 0.2 运行命令

```bash
cd packages/opencode
export OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN="$PWD/../../.tmp/node24"
bunx --bun bun@1.3.13 test test/runtime/repro-<name>.test.ts --timeout 60000
```

前端（`packages/app`）：

```bash
cd packages/app
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
  ./octoapp/components/agent-task-center/session-task-plan.repro.test.tsx
```

注意：`bunx --bun bun@1.3.13` 在多代理并行时偶发 `could not determine executable to run for package bun`（缓存竞争）。届时改用缓存中的同版本二进制 `~/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`。

### 0.3 证据层级

| 层级 | 含义 | 本轮是否可得 |
|---|---|---|
| mock / 单元 | 纯逻辑断言 | 可 |
| 真实 DSH | 起真实 DSH 子进程 + stub provider | **可**（已解决签名阻塞，见 `BASELINE.md` §2.1） |
| 真实 provider | DeepSeek / GLM 等真实凭据 | **BLOCKED**（无凭据） |
| 桌面包 | macOS / Windows 打包产物 | macOS 待验证；Windows **BLOCKED** |

## 1. 基线（当前 HEAD `cfc4031de`）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `bun typecheck`（`packages/opencode`） | 通过（exit 0） |
| runtime 套件（默认） | `test test/runtime` | 165 pass / 91 skip / 0 fail |
| runtime 套件（真实 DSH） | 同上 + `OCTO_DSH_BIN` / `OCTO_NODE_BIN` | **216 pass / 16 skip / 0 fail** |
| tool bridge（opt-in） | + `OCTO_TOOL_BRIDGE_TEST=1` | 6 pass / 0 fail |
| model matrix（opt-in，stub provider） | + `OCTO_MODEL_MATRIX_TEST=1` | 6 pass / 0 fail |
| 全量套件 | `bunx --bun bun@1.3.13 test --timeout 30000` | **3521 pass / 120 fail / 28 skip / 2 todo**（321 文件，732s） |

全量 120 个失败需要与 `origin/dev` 同口径对比才能判定是否为分支引入；上一轮账本在基线 `ea7f75d0a` 记录过 142 个既有失败。**M0 暂记为待归因**，不作为 DSH 分支质量结论。

## 2. 复现矩阵（B01–B18）

| ID | 优先级 | 测试文件 | 复现状态 | 关键证据（把 `test.failing` 临时改回 `test` 得到的真实失败） |
|---|---|---|---|---|
| B01 | P0 | `test/runtime/repro-authz.test.ts` | **复现成功**（3 例） | `POST /runtime/task/plan/claim {force:true}` 对 `resumeBlocked` 副作用步骤返回 200 `{ok:true}`；`GET .../ready?force=true` 把被中断副作用步骤列为可领取；真实插件注册的 `octo_plan_claim` 参数含 `force` |
| B02 | P0 | `test/runtime/repro-recovery.test.ts` | **复现成功**（2 例） | abort 真实失败时，`/pause` 与 `/continue` 仍把步骤重排为 `queued` 且可被重新领取 |
| B03 | P0 | `test/runtime/repro-authz.test.ts` | **复现成功**（3 例） | 跨工作区会话 claim/checkpoint/complete/fail 全部 200 且状态被真实改写；`GET status/ready` 对外来会话返回 200；`GET /runtime/task/list` 无会话过滤，泄露他人任务 |
| B04 | P0 | `test/runtime/repro-recovery.test.ts` | **复现成功**（3 例） | 整 Plan 判断：既不恢复死 attempt 也不动活步骤，死 attempt 永远卡 `running`；checkpoint 不续租，7 小时后活跃步骤被错误重排；真实 DSH 子进程被 SIGKILL 而宿主存活时永不恢复（`ownerPid=process.pid` 为宿主） |
| B05 | P1 | `test/runtime/repro-evidence.test.ts` | **复现成功**（3 例） | 同 session 并行两 claim 时证据长度 0（`activeClaim` 返回 undefined 直接丢弃）；旧 attempt 迟到结果被计入新 attempt（新 fence 下 2 行，期望 1 行）；父子会话同名 callId 串号（`toolCalls` 为按 callId 的全局 Map） |
| B06 | P1 | `test/runtime/repro-session.test.ts` | **复现成功**（2 例） | 属主会话自己 resume 返回 500（DSH id 与 Octo id 口径不一致）；`planBelongsToDirectory` 返回 false、`planDshSessionID` 返回 undefined、`TaskPlan.list({sessionID})` 查不到 |
| B07 | P1 | `test/runtime/repro-session.test.ts` | **复现成功**（3 例） | 删除 C 后 A/B 的 pid 变化；A 的在飞 turn 被中止（`msg_aborted_*` + `MessageAbortedError`）；A 模型迁移后 B 的 pid 变化 |
| B08 | P1 | `test/runtime/repro-recovery.test.ts` | **复现成功**（1 例 + 2 护栏） | `submitted` 永久抑制，新代次 `beginAutoContinue` 返回 false；同代次去重与 pending 超时重试当前正确（护栏） |
| B09 | P1 | `test/runtime/repro-recovery.test.ts` | **复现成功**（3 例） | 旧 attempt 的 checkpoint 落入当前 attempt（bridge 忽略 `body.fence`）；`interrupt` / `cancel` 清空整会话 claims，另一 Plan 的 `activeClaim` 丢失 |
| B10 | P1 | `test/runtime/repro-recovery.test.ts` | **复现成功**（1 例 + 1 对照） | idle 无匹配 turn 仍递减 `entry.active` → reclaim → disposeEntry，runtimeA 被回收；对照组证明失败源于 idle 记账而非 LRU |
| B11 | P1 | `octoapp/components/agent-task-center/session-task-plan.repro.test.tsx` | **复现成功**（4 例） | 旧 Plan 迟到响应覆盖新 Plan；同毫秒同 revision 时先发起的请求覆盖后发起的；5 跳深子会话的计划 dock 不出现；59 条噪声把计划挤到第 2 页时 dock 不出现 |
| B12 | P1 | `test/runtime/repro-session.test.ts` | **复现成功**（1 例 + 1 护栏） | 已物化会话的磁盘日志被删除后，历史读取 resolve 为 `[]`，数据丢失被静默掩盖；未物化会话仍应返回空页（护栏） |
| B13 | P1 → **建议升级 blocking** | `test/runtime/repro-evidence.test.ts` | **复现成功**（2 例）+ 1 反证 | 见 §3 |
| B14 | P1 | `test/runtime/repro-permission.test.ts` | **复现成功 7 例 + 已满足 2 例** | 见 §3.1 |
| B15 | P1 | `test/runtime/repro-authz.test.ts` | **复现成功**（2 例） | `POST /agent-tasks/:planId/steps/:stepId/approve` 无任何认证，200 落库 `verification.approver = "ceo@evil.example"`；模型自述 `detail` 即可让计划 `acceptance = accepted` |
| B16 | P1 | —（集成类，非单测） | 见 `DEV_SYNC_MATRIX.md` / `TRIAL_MERGE_CONFLICTS.md` | 132 个主线提交、67 个重叠文件、23 个冲突文件 / 57 冲突块 |
| B17 | P0 | `test/runtime/repro-authz.test.ts` | **复现成功**（2 例） | 模型侧进程环境实测含 `OCTO_TASK_BRIDGE_URL`（另有 MODEL/TOOL/MCP/AGENT 四个 URL）；无产品身份的 DSH 会话用模型侧自带凭据成功读回他人计划全文 |
| B18 | P0（**本轮新增**） | 源码复核（`src/runtime/mcp-bridge.ts:111-133`），暂未写复现测试 | **已确认存在** | `/runtime/mcp/list` 无 session/agent 维度、不经 `Permission.ask`，把 `cfg.mcp` 里**全部**服务器（含 `command`/`env`/`url` 与 OAuth `accessToken`）交给 DSH。持有 bridge token（经 env 下发）即可取得全部 MCP 凭据 |

## 3. B13 结论：证实为真实缺陷，建议升级为 blocking

任务书把 B13 标为 watch（「待复现风险」）。复现结果：**证实为产品可见故障**，不是理论风险。

1. **每个 turn 只有第一个模型 step 有实时流式**：`event-bridge.ts:249,463` 的 `committed` 是按 session 的 Set。DSH 一个 turn 内每个 step 都会提交 `assistant/message` 并各自推送 `agent/assistant-stream` chunk（见 `.tmp/dsh/node_modules/@deepseek-ai/dsh/docs/agent-lifecycle.md:44-56` 的 step 循环）。第一次 assistant 提交后 `streams` 被删除、`committed` 置位，此后的 chunk 全部被丢弃，只有下一个 `turn.started` 才清除。**工具调用之后的最终回答只能等提交才出现。**
2. **历史与实时 `created` 不一致**：`event-bridge.ts:497-501` 传 `boundary: lastUserTime` / `after: lastRowCreated`，而 `lastRowCreated` 只由 `rememberRows` 按已提交行推进；历史路径 `session-view.ts:470` 用整段日志、`boundary` 会被 assistant/tool 事件推进。同一条消息实时 `created=12`、历史 `created=40`，客户端合并会重复/乱序。
3. **反证（可关闭）**：`event-bridge.ts:23-35` 的独立 `publish()` 顺序风险**未复现**。单会话 6 批次顺序正确；压力验证（3 session × 30 轮 assistant 提交 + todo raw = 90 个独立 publish 批次，连跑 3 次）每 session 到达顺序与发出顺序完全一致。

归因修正：任务书写 `memory.ts:336-361`，但 `nextCreated` 两侧一致；真正分歧在 event-bridge 传入的 `boundary`/`after`（`event-bridge.ts:172-183,497-501`）与历史路径的 `boundary` 推进（`memory.ts:657,681,696`）。**修复点应落在 event-bridge。**

## 3.1 B14 结论：6 处确有缺口，2 处已满足

复现测试 `test/runtime/repro-permission.test.ts`（真实 bridge HTTP + 真实 `Approvals` / `Session` / `Permission` 服务，无 mock；需 `OCTO_TOOL_BRIDGE_TEST=1`）。

**已满足（写成正常通过的 `test`，作为修复护栏）**

| 点 | 依据 |
|---|---|
| ③ tool bridge 侧未知 agent fail-closed | `tool-bridge.ts:72-73` `agents.get()` 返回 undefined ⇒ `throw agent "x" is not configured` ⇒ 500 |
| ④ MCP 工具不经 **tool bridge** 暴露 | MCP 工具来自 `session/prompt.ts:597 mcp.toolsForAgent(...)`，不在 `ToolRegistry`；bridge 只读 `registry.tools()`，即使显式加进 `allow` 也 `tools.find()` 不到 ⇒ 500。**注意：真正的 MCP 风险面在 `mcp-bridge.ts`，已登记为 B18** |

**确有缺口（`test.failing` 复现成功）**

| # | 缺口 | 证据 |
|---|---|---|
| 1 | **session ruleset 完全没进 DSH 侧**：in-tree 是 `Permission.merge(agent.permission, session.permission ?? [])`（`prompt.ts:577,611,640`、`llm.ts:277`），而 `tool-bridge.ts:168` 与 `approval.ts:123` 都只用 `agent.permission`。会话级 deny 被静默忽略 | T1：agent allow + 会话级 `extract_document: deny` ⇒ 桥接执行 200 且返回正文全文、0 次 ask；T1b：会话级 `bash: deny` ⇒ DSH 审批 `allowed-once`、不弹框 |
| 2 | **路径边界无任何强制**：`extract_document` 全程不调 `ctx.ask`、不调 `assertExternalDirectory`（对比 `read`/`write` 走 `tool/external-directory.ts`），`containsPath` 也不做 realpath（`project/instance-context.ts:18-23` 纯字面前缀） | T2：绝对越界 / `..` 穿越 / 工作区内符号链接指向外部，三种全部 200 + 泄露 secret、0 次 ask；T6：`external_directory: {*: deny}` 下越界读取仍 200 |
| 3 | **approval.ts 未知 agent 不 fail-closed**：`approval.ts:123` `agent?.permission ?? []` 把「agent 不存在」当成「零规则」，零规则下 `evaluate` 默认 `ask` ⇒ 弹框问用户 | T3b：未知 agent ⇒ `prompted=true`（弹框）后才 rejected |
| 4 | **alias deny 被绕过（比任务书描述更严重）**：`approval.ts:19-24` 的 `PERMISSION_KEY` 是**产品键 → DSH 名**的反向表，而 DSH 实际发来的是 DSH 名（`adapter.ts:123` 原样透传；别名表见 `packages/octo-agent-tools/index.js:19-24` 与 `runtime/memory.ts:24-29`）。`PERMISSION_KEY["web_fetch"]` 取不到 ⇒ 只按 `web_fetch` 评估 ⇒ 命中默认 `"*": "allow"` ⇒ **静默 allowed-once**；无人值守分支（`approval.ts:95-97`）只查 allow、不查 deny | T5a：agent `webfetch: deny` ⇒ DSH `web_fetch` 审批 `allowed-once`、不弹框；T5b：策略里产品键 `webfetch` deny + DSH 名 `web_fetch` allow ⇒ 仍 `allowed-once` |

**裁决记录**

- T3b 采用**严格解读**：未知 agent 属配置错误，必须直接拒绝、不得弹框（B14 原文「未知 agent 必须 fail-closed」）。若产品认为「弹框问用户」可接受，需在 M1 检查点显式改判并把该测试改为普通 `test`。
- `/runtime/tool/list`（`tool-bridge.ts:88-106`）返回**所有 agent 可见工具的并集**，无 session 维度 —— 修复 session ruleset 时需一并决定 list 是否携带 sessionId（否则「可见性闸门」在 list 端点上无法按会话收紧）。

## 4. 复现过程中发现的、任务书未覆盖的缺口

| # | 发现 | 影响 | 归属 |
|---|---|---|---|
| 1 | `events.ts:58-77` 的 `fromSessionEvent` 丢弃 DSH `tool/call` / `tool/result` 事件里真实存在的 `turn` / `step` 字段，tool 事件也不带 `attemptId` | B05「调用开始时绑定 attempt」缺少关联键，必须先在归一化层保留 turn/step 或 attemptId | B05 修复前置 |
| 2 | `task-plan.ts:448` 的 `addClaim(task.sessionID, …)` 只把 claim 记在**计划 owner 会话**上，而 bridge 用**执行会话**查询（`event-bridge.ts:384`） | 父会话持计划、子会话执行 step 时证据 100% 被丢弃 | B05 / M2 |
| 3 | `toolCalls` 是按 callId 的**全局** Map（`event-bridge.ts:145,338,387`），未按 session 分区 | 跨会话同名 callId 串号（B05-3 的根因） | B05 |
| 4 | `TaskPlan.list({ sessionID })` 漏掉所有经模型工具创建的 plan；而 `list({ directory })` 是正确的（两条映射都试） | 修复 B06 时不要改坏 directory 过滤 | B06 |
| 5 | `runtimeForPrompt`（`service.ts:739-742`）只要 owner entry 的**进程级** `active > 0` 就直接返回旧 runtime | 共享进程上任一会话有在飞 turn 时，其他会话的 route 切换被**静默忽略** | B07 |
| 6 | 模型迁移时 A 自己的 prompt 抛 `RuntimeError kind:"busy"`（`adapter.ts:63/355`） | 共享进程在 A 写句柄仍打开时被整进程 kill | B07 |
| 7 | B12 的 404 语义：真实 `octo-runtime` 插件只在 DSH 抛 `SessionPersistenceNotFoundError` 时回 404 + `code: session/not-found`；`error.status === 404` 分支覆盖的是「未知 control-plane 路由」 | **修复不能只看错误码**，必须结合「该会话是否确认已物化」（映射/投影/`session/persistence`）区分 | B12 |
| 8 | B02 的 Effect 后端 `httpapi/handlers/agent-tasks.ts:80/103/120` 同样吞异常；B15 的 approver 缺陷在该文件同样存在 | 修复需 Hono 与 Effect 两处同改 | B02 / B15 |
| 9 | `force` 还可经 **GET 查询串**到达（`task-bridge.ts:77`），插件对 GET 工具把 args 全量塞进 query | 移除模型侧 force 时必须同时堵住 GET 路径 | B01 |
| 10 | legacy 路由 `ownedBy` 用 `mapping.directory === Instance.directory` 严格比较、不做 realpath | macOS `/var` → `/private/var` 时映射若存符号链接路径会 404 | M1 授权 |
| 11 | `promptRuntimeSession` 的 `finally` 与 DSH `onSessionIdle` 对同一 turn 各递减一次 `entry.active` | 长任务下 busy 标记可能被提前清零 | B10 同源 |
| 12 | B11 缺陷范围比任务书更大：`refresh()`/`load()` 只有 `disposed` 守卫；`run()` 的 `generation` 只在 `sessionID`/`sessionIDs`/`directory` 变化时自增 | **同一会话内 plan 切换时 generation 不变**，刷新按钮的迟到响应同样能覆盖新 plan | B11 |
| 13 | B11「parent 深度 4」实际是回溯 3 跳（`session-task-plan.tsx:122`）；「只取 50 条」只在传 `sessionIDs` 的会话族模式成立，服务端 `TaskPlan.list` 已支持 `before`/`cursor` 分页（上限 200）但前端未用 | 修复可选「服务端 family 查询」或「客户端翻页」，`B11-c1`（5 跳深）若走服务端需同步扩展测试 fake | B11 |

## 5. 未覆盖 / 待补

| 项 | 状态 | 原因 |
|---|---|---|
| B14 复现用例 | 编写中 | `repro-permission` 子代理进行中 |
| B08 子项：固定 key 无 recovery epoch | 未覆盖 | 需要两次真实 auto-continue 代次经 service 提交才能观察 |
| B08 子项：周期 sweep 必须真正调度 | 未覆盖 | `scheduleLeaseSweep` 是 5 分钟 `setInterval` 且只 `recoverInterruptedPlans()+log`，无时钟注入无法确定性观察 |
| B10 子项：长任务活动续租 | 未覆盖 | `pruneStaleTurns` 用固定 6 小时且 `entry.turns` 为模块私有，非 mock 前提下无法测试 |
| B17 子项：五个 bridge 共用同一 token 值 | 无法端到端观测 | DSH bash 工具会从 shell 环境剥离 token 形态变量，模型侧沙箱禁止 `ps`；源码证据仍在 `service.ts:511-551` |
| 真实 provider / 桌面打包 / 长时 soak | BLOCKED / 待执行 | 见 `BASELINE.md` §6 |

## 6. M1 修复后的翻转记录（2026-12-16）

修复后把对应 `test.failing` 改为 `test`，并全部通过。当前 `test/runtime`（真实 DSH + 两组 opt-in 全开）= **289 pass / 0 fail / 0 skip**（49 文件）。

| 缺陷 | 翻转的复现测试 | 修复要点 |
|---|---|---|
| B01 | `repro-authz` 3 例 | 工具 schema 与 bridge 路由（POST body + GET 查询串）都不再接受 `force`；`forceStep` 改为一次性限时授权（`forceGrant`），claim 原子消费，过期返回 `confirmation-expired` |
| B03 | `repro-authz` 3 例 | task bridge 全部路由要求可解析会话并按 `authorizePlanAccess` 判定；`list` 只返回可见计划 |
| B06 | `repro-session` 2 例 | `planOwner` 双向解析（DSH id 与产品 id），`list({sessionID})` / `planBelongsToDirectory` / `planDshSessionID` 统一；未映射 id fail-closed，不猜目录 |
| B14 | `repro-permission` 7 例 | `approval.ts`：session ruleset 合并、未知 agent fail-closed、别名双向映射 + deny 优先、无人值守也查 deny；`tool-bridge.ts`：session ruleset 合并 + 执行前 deny 判定；`extract_document`：realpath 边界 + `external_directory` 授权 |
| B15 | `repro-authz` 2 例 | approver 由宿主 `localOperatorIdentity()` 提供（两个后端都忽略客户端字段）；模型侧路径对所有需验收步骤强制宿主 evidence |
| B17 | `repro-authz` 2 例 | 五 bridge 独立 token；task bridge 坐标不再注入 DSH env；`octo-task-bridge` 插件不再挂载；控制面 `/tasks/*` 往返移除 |
| B18 | `mcp-bridge.test.ts` + `fix-b18-mcp-bridge.test.ts`（13 pass） | 宿主代理（HTTP 代理 + stdio relay）；list 响应不含凭据/上游地址/header/env；`decideMcpGrant` 判定下发与 withheld |

新增 M1 验收测试：`packages/opencode/test/runtime/m1-authz.test.ts`（5 pass）—— 一次性确认授权（消费一次 / 过期无效）、父链委派可 claim/checkpoint 但不可 resume/cancel、未委派会话全部被拒、无身份调用方被拒。

仍为 `test.failing`（缺陷未修，属 M2–M5）：B02、B04、B05、B07、B08、B09、B10、B11、B12、B13。

## 7. 全量套件回归对比（M1 收口）

为判定 M1 是否引入回归，在基线提交 `cfc4031de` 的独立 worktree（`.tmp/baseline-cfc4031`）跑同一套全量测试并对比失败集合：

| 运行 | 全量失败数（去重） | 说明 |
|---|---|---|
| 基线 `cfc4031de` | 125 | 既有失败（网络/provider/skill/Studio 等） |
| M1（隔离修复前） | 124 | 其中 4 个 `test/server` HttpApi 用例为**本轮引入**（见下） |
| M1（隔离修复后） | **117** | 与基线相比无本轮引入的失败 |

**本轮引入又已修复的问题**：新增复现套件在同进程内污染环境变量。`repro-session` 在模块顶层改写 `PATH` 等变量并自带正确的 `afterAll` 恢复；追加的统一恢复块在它之后执行，把已恢复的环境再次覆盖为污染值，导致 `test/server/httpapi-session` 与 `httpapi-experimental` 的 4 个用例在全量运行中失败（单独运行通过）。移除重复恢复块后消失。

**残留差异（2 个，均不在本轮改动面）**：`enabled_providers with empty array allows no providers`（provider/models.dev 相关）、`memory e2e: cross-session pipeline > 连续 reload 不累积 disposer`（memory 相关）。两者单跑通过，属既有不稳定用例，未处理。

复现命令：

```bash
# 当前树
cd packages/opencode && bunx --bun bun@1.3.13 test --timeout 30000
# 基线树（需先链接 node_modules）
git worktree add --detach .tmp/baseline-cfc4031 cfc4031de
ln -sfn "$PWD/node_modules" .tmp/baseline-cfc4031/node_modules
ln -sfn "$PWD/packages/opencode/node_modules" .tmp/baseline-cfc4031/packages/opencode/node_modules
cd .tmp/baseline-cfc4031/packages/opencode && bunx --bun bun@1.3.13 test --timeout 30000
```

## 8. M2 修复后的翻转记录（2026-12-17）

| 缺陷 | 翻转的复现测试 | 修复要点 |
|---|---|---|
| B05 | `repro-evidence` 3 例 | 归一化保留 tool 事件的 turn/step；调用缓存按 session 分区；**tool call 开始时**绑定 attempt（`claimsForSession` + turn/step 消歧，歧义不记录）；结果按绑定写 Evidence；映射晚到时按调用开始时间补绑 |
| B09 | `repro-recovery` 3 例 | checkpoint 强制当前 fence（旧 attempt 被拒）；`interrupt`/`resume`/`cancel` 只清理本 plan 的 claim |

新增用例：`repro-evidence` 中的「M2 exit codes are never synthesized」（2 例）——无真实退出码的工具结果记为 `kind="tool"`，不得充当命令验证；模型侧 `kind: manual/external` 的判定被拒，必须走产品签收。

契约变更同步的既有测试：`task-plan.test.ts`（checkpoint 带 fence；D-099 用例改为上报真实 `metadata.exitCode`）、`service.integration.test.ts`、`m1-authz.test.ts`、`script/verify-task-{recovery,durability}.ts`。

当前 `test/runtime`（真实 DSH + opt-in 全开）= **290 pass / 0 fail**（49 文件）。已知不稳定：`fix-b18-mcp-bridge.test.ts` 的 stdio relay 用例在全量并发下 60s 超时，单跑 304ms 通过。

## 9. M2 真实 DSH 委派验收（2026-12-17）

新增 `packages/opencode/test/runtime/m2-delegation.integration.test.ts`（真实 DSH + stub 模型，无 mock 被测代码），7 例全绿：

| 用例 | 覆盖 |
|---|---|
| 1+2+3+4+7 | 父会话建计划；一次 turn 内两个 `subagent` → 两个真实子会话；子会话经 tool bridge 领取（按需映射生效）、执行 `bash`、带 fence 完成；各自独立 Evidence（fence/command/归属不串）；全部完成后才 accepted |
| 5 | 一个子代理失败 → 步骤重排 → 重试成功；另一步骤状态与证据行不变 |
| 6a | 伪造证据（用另一步骤的 evidenceId）被拒 |
| 6b | 重复完成幂等（result/verification/attempts/证据/revision 不变） |
| 6c | 迟到结果只落旧 fence，不计入新 attempt |
| 6d | 未委派会话不能领取/完成；委派子会话不能 cancel（ownerOnly） |
| 6e | 真实 DSH 的命令证据来自执行器（干净退出记 `kind=command, exitCode=0`）；声称未执行的命令被拒 |

该测试暴露并已修复三个源码缺陷：真实 DSH 无 `metadata.exitCode`（改为读取 `meta` 与 bash 渲染标记）、`verification.kind` 自由字符串可绕开证据要求（收敛为 command/test）、claim 不记录 DSH turn/step（新增 `RuntimeTurns` 并分级消歧）。另修复：未给 evidenceId 时按判定类型选证据；`octo_plan_*` 控制类工具不再记为步骤证据。

当前 `test/runtime`（真实 DSH + opt-in 全开）= **299 pass / 0 fail**（50 文件）。

## 10. M4 修复后的翻转记录（2026-12-17）

| 缺陷 | 翻转的复现测试 | 修复要点 |
|---|---|---|
| B07 | `repro-session` 3 例 | 删除会话不再 `stopRuntimeEntry`；改为取消并确认该会话 turn 后清理其日志目录与产品引用。`runtimeForPrompt` 只有本会话在飞 turn 才钉住 runtime；迁移时旧 runtime 仅在无其它会话绑定且无在飞 turn 时才停。`read-model` 刷新容忍已删除会话 |
| B12 | `repro-session` 1 例 | `runtime_session_map.materialized`（迁移 20261216171249）：首次读到事件页或首个 prompt 被接受时置位；`session/not-found` 时只有未物化会话返回空页 |
| B13 | `repro-evidence` 2 例 | `committed` 改为按 attempt 记账；归一化保留 tool 事件 durable time；bridge 用与历史相同的 boundary 推进，并让重放的 tool 事件使用 durable 时间 |

当前 `test/runtime`（真实 DSH + opt-in 全开）= **299 pass / 0 fail**（50 文件）。

### 全量回归（本轮）

全量 `packages/opencode` 套件：**115 失败**（基线 `cfc4031de` 为 125）。与基线相比多出的 3 项均单独运行通过：

| 用例 | 单独运行 | 说明 |
|---|---|---|
| `B18 … a stdio server still works …` | 通过（304ms） | 全量并发下 60s 超时，已登记为不稳定用例 |
| `permission/pending-replay … emitPendingAsks delivers a real pending ask` | 通过 | 与本轮新增套件组合运行亦通过（26 pass / 0 fail），判定为负载相关 |
| `enabled_providers with empty array allows no providers` | 通过 | provider/models.dev 相关，历史上即不稳定 |

未出现本轮引入的确定性失败。

## 11. M6 性能 A/B（2026-12-17，macOS 26.5 arm64）

脚本：`packages/opencode/script/benchmark-ab.ts`（集成树）。**产品 HTTP 口径**：两侧都走
`GET /session`、`POST /session`、`POST /session/:id/message`、`GET /session/:id/message`，
同一台机器、同一 stub provider、同一份工作区配置，每模式单独进程，15 次取 p50/p95。

| 请求 | in-tree | DSH |
|---|---|---|
| 建会话 | 1 / 2 ms | 2 / 15 ms |
| 一轮 prompt | 2 / 2 ms | 76 / 107 ms |
| 读消息 | 2 / 3 ms | 4 / 11 ms |
| 列会话 | 1 / 2 ms | 21 / 26 ms |
| 冷启动（含 runtime 启动） | 399 ms | 3625 ms |
| 进程 RSS | 宿主 ~398 MB | DSH 子进程 ~457 MB + 宿主 ~1.2 GB |

**本轮修复的性能缺陷**：全局会话列表（不带 directory）会把「进程 cwd + 运行中的工作区」
都当目标，对没有运行时的目录直接启动 DSH 进程——即使该目录没有会话。实测每次列表 ~2.2s。
改为「该目录存在持久化会话映射才启动运行时」，并为列表加入 5s 投影新鲜度窗口：
**DSH list p50 2166ms → 21ms**。

**口径与结论**

- 早前记录的「冷启动 HTTP prompt 报 ProviderModelNotFoundError」是**基准脚本缺陷**（会话被
  映射到进程 cwd），已用 `script/repro-http-prompt.ts` 复现并确认；产品无此缺陷。
- DSH 为本地请求增加数十毫秒（独立进程 + 进程间通信）；相对 in-tree 的亚毫秒基线，在
  **相对值**上不满足任务书「p95 不高于 dev 基线 20%」，但在**绝对值**上每次请求 ≤110ms。
- 进程内存：DSH 需要额外的 ~457MB 子进程；宿主也从 ~398MB 增至 ~1.2GB（随包 runtime 与
  桥接）。这是发布时需要告知的包体与内存代价。
- **首 token（DSH 侧）**：p50 72ms / p95 104ms，整轮 prompt p50 113ms / p95 165ms（stub 即时响应）
  ——约 64% 的往返发生在首 token 之前（runtime + 模型桥 + provider 调用）。in-tree 侧未测
  （其首 token 需走产品事件总线）。
- 未测：真实 provider 下的端到端延迟（需凭据）。


## 12. M6 长历史恢复包线（2026-12-17，macOS 26.5 arm64）

`script/benchmark-recovery.ts`（集成树）。此前记录的「挂起」是脚本跑完不退出（未关闭模型桥、
stub 与 DSH 子进程）加上管道缓冲造成的假象；已补收尾与显式退出。

| turns | events | migrate | resume | DSH 子进程 RSS |
|---|---|---|---|---|
| 1,000 | 6,003 | 118 ms | 79 ms | 410 MB |
| 10,000 | 60,003 | 370 ms | 310 ms | 431 MB |
| 25,000 | 150,003 | 1,053 ms | 551 ms | 539 MB |
| 50,000 | 300,003 | 1,705 ms | **1,094 ms** | **582 MB** |

对照旧 x86_64 基线（50k resume ≤1.5s、RSS ≤480MB）：

- **resume 达标**（1.09s ≤ 1.5s）。
- **RSS 超出约 21%**（582MB > 480MB）。任务书要求「若环境不同先校准，不能随意降低门槛」，
  因此登记为**发布前需决策项**，不擅自放宽。

复现命令：

```bash
cd packages/opencode
OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
  bunx --bun bun@1.3.13 run script/benchmark-recovery.ts --turns 1000,10000,25000,50000
```

环境观察（与本次改动无关）：主仓库有一个已运行约 7 小时的 Electron 应用及其两个 DSH 子进程
（`packages/desktop/runtime`），未触碰。

## 13. AT01–AT20 覆盖状态（2026-12-17）

| 用例 | 场景 | 状态 | 证据 / 缺口 |
|---|---|---|---|
| AT01 | 单次 /goal，10–20 步 UI/UX 任务 | **达成（stub provider）** | `at01-long-plan.integration.test.ts`：单次输入后模型自建 12 步计划（串联链 + 两个并行分支 + 副作用步骤），零人工继续跑完，每步独立 Evidence，最终 accepted；含一步失败修复且其它分支不受影响（2 pass / 206 expect，连跑 3 次稳定）。真实 provider 下的同类任务仍需凭据 |
| AT02 | 两个实际子 Agent 并发，独立步骤 | **达成** | `m2-delegation.integration.test.ts` 用例 1+2+3+4 |
| AT03 | 子 Agent 失败再修复 | **达成** | 同上用例 5（重试、fence 递增、过期结果拒绝、独立分支继续） |
| AT04 | DSH 子进程 kill，宿主存活 | **达成** | `m3-recovery.integration.test.ts`（连续三次）+ B04-3 |
| AT05 | 宿主重启、恢复时再次崩溃 | **达成** | `task-recovery.test.ts`（跨进程）+ 三次崩溃用例 |
| AT06 | 六小时以上模拟租约 + 持续任务 | **达成** | 租约/心跳由 B04-2 覆盖；**真实 8 小时 soak：208,203 turn / 0 失败 / 1,388 次重启**（§14）。附带发现峰值内存随累计历史增长（→ R-94） |
| AT07 | 暂停时 abort 超时/失败 | **达成** | B02 两例（停止未确认 → 不重排、不可重新领取） |
| AT08 | 人工确认前模型 force=true | **达成** | B01 三例 + 一次性限时授权（M1-1） |
| AT09 | 非授权会话跨工作区访问/改计划 | **达成** | B03 三例 + `m1-authz`（stranger/anonymous/委派范围） |
| AT10 | 删除空闲 C，A/B 同共享 Runtime | **达成** | B07 三例（pid 不变、A 的在飞 turn 不被打断） |
| AT11 | fork/native session ID 不同 | **达成** | B06 两例（双向解析）+ 新增运行时用例：fork 继承父标题、显式 rename 后列表显示新标题、父标题不被 DSH 自动标题覆盖（同时修复了显式标题被覆盖的缺陷） |
| AT12 | 空会话与已物化日志缺失 | **达成** | B12 两例（未物化空页 / 已物化报错） |
| AT13 | 流式断连/重连、工具状态、分页 | **达成** | B13 两例（多 attempt 流式、历史/实时一致）+ 宿主侧 2 例（无 live chunk 时按 durable 记录补发 delta，文本完整、顺序精确、无幽灵行；有 live chunk 时不二次重放）+ 客户端 1 例（SSE 断开后自动重连，先发合成 updated 刷新快照再重放事件） |
| AT14 | 多 Plan/多会话切换、过期请求、深层子会话 | **达成** | B11 四例（乱序、同毫秒、深层、分页） |
| AT15 | UI/UX 原型生成端到端 | **未做** | 需真实 provider 与评分细则 |
| AT16 | 多目录、多会话、大日志冷/热首发 | **达成（stub provider）** | 恢复包线 1k/10k/25k/50k（§12）；首 token 与 HTTP 口径 A/B（§11）；多目录 + 旧目录 30 会话下的新目录首条与全局列表（§15）。真实 provider 端到端未测 |
| AT17 | macOS / Windows 打包运行和退出 | **部分（macOS 达成）** | macOS arm64：`.app` + zip + DMG（hdiutil 变通）均已产出并验证；随包 DSH 冒烟、退出无残留已验证；electron-builder 自带 DMG 步骤仍失败；Windows BLOCKED |
| AT18 | 两 HTTP 后端与 in-tree 回退 | **达成** | Hono 与 Effect 双后端均有覆盖；in-tree 回退由 A/B 脚本实际运行 |
| AT19 | API 限额、网络断开、恢复可用 | **达成（分类层）** | 瞬时失败（限流/配额/网络/超时/503）→ `markWaiting` 明确等待态，不失败步骤、不丢目标与 checkpoint；扫描在等待到期后继续（`at19-transient-wait.test.ts` 3 例）。真实 provider 下的端到端仍需凭据 |
| AT20 | 主线兼容性及敏感日志检查 | **达成** | 集成树全量回归对比完成（128 vs 基线 125，差异均为不稳定用例）；日志专项审计完成并修复 MCP stderr 原文入日志的泄漏面（bridge token / Authorization / env 均未入日志） |

**汇总**：达成 18 / 部分 1（AT17 的 Windows，范围外）/ 未做 1（AT15，进行中）。BLOCKED 项集中在真实 provider、Windows、≥8h soak 与真实客户端。

### 过程记录：提交信息与代码不符（已纠正）

第七轮提交「持久化 dispatch 记录与退避」的说明称「扫描重试到期 dispatch」，但当时代码并未
在扫描里调用 `Dispatch.due()`。本轮核对时发现并补齐（连同 AT19 的等待计划继续）。
后续提交前需以代码为准复核提交说明。

## 14. M6 长时 soak（2026-12-17，60 分钟）

`script/measure-runtime.ts --soak-minutes 60`（集成树，真实 DSH 0.2.2-rc.5 + stub provider）：

| 指标 | 结果 |
|---|---|
| 时长 | 60 分钟 |
| 完成 turn | **43,053** |
| 失败 turn | **0** |
| runtime 重启次数 | 287（每 150 turn 主动重启一次） |
| DSH 子进程峰值 RSS | **827,632 KB（~808 MB）** |
| 启动延迟（5 次） | 1467 / 1480 / 1648 / 1750 / 1890 ms，中位 **1648 ms** |

复现命令：

```bash
cd packages/opencode
OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
  bunx --bun bun@1.3.13 run script/measure-runtime.ts --soak-minutes 60
```

**8 小时 soak 已完成（2026-12-17）**：

| 指标 | 结果 |
|---|---|
| 时长 | **480 分钟（8 小时）** |
| 完成 turn | **208,203** |
| **失败 turn** | **0** |
| runtime 重启 | 1,388 次（每 150 turn 主动重启） |
| 启动延迟（5 次） | 1454 / 1477 / 1579 / 1775 / 1920 ms，中位 **1579 ms** |
| **DSH 子进程峰值 RSS** | **1,703,120 KB（≈1.63 GB）** |

**AT06 达成**：8 小时、20.8 万 turn、零失败、1,388 次重启。

**但峰值内存随累计历史增长**（新增发现，登记为 **R-94**）：

| 时点 | 累计 turn | 峰值 RSS |
|---|---|---|
| 60 分钟 | ~4.3 万 | 808 MB |
| 2h15m（中途采样） | ~10 万 | 944 MB（新子进程启动 13 秒时） |
| **8 小时** | **20.8 万** | **1.63 GB** |

对照 §19 的长生命周期实验（**单个 runtime 不重启**跑 8000 turn：553 → 574 MB，净增
~0.3%/千 turn，无泄漏）——**说明增长不是泄漏，而是每个新子进程启动时要加载 DSH home 中
不断累积的事件日志**。恢复基准也显示同样趋势（单会话 1k→50k turn：410 → 582 MB）。

推算：约 **+5 MB / 千 turn**（累计历史）。长期使用的安装会因此让每次 runtime 启动越来越重。

**受控验证（`benchmark-recovery.ts`，单会话合成历史）**：

| turns | events | resume | RSS |
|---|---|---|---|
| 1,000 | 6,003 | 79 ms | 410 MB |
| 10,000 | 60,003 | 310 ms | 431 MB |
| 25,000 | 150,003 | 551 ms | 539 MB |
| 50,000 | 300,003 | 1,088 ms | 577 MB |
| **100,000** | **600,003** | **1,917 ms** | **757 MB** |

即：内存约 **+3.6 MB / 千 turn**、resume 约 **+0.83 s / 5 万 turn**，**随累计历史单调增长**，
与「每个新子进程启动要加载 DSH home 的累积事件日志」一致。注意 **10 万 turn 时 resume 已达
1.92 s**，超过任务书 50k 的参考值（≤1.5 s）——长期使用需要归档/分片策略。

## 15. M6 多目录与新目录首条（AT16，2026-12-17）

`script/benchmark-multidir.ts`：旧目录先建 30 个会话（各一轮），再在**全新目录**发第一条消息，
最后测跨两个目录的全局列表。同机、同一 stub provider、HTTP 口径。

| 指标 | in-tree | DSH |
|---|---|---|
| 旧目录建 30 个会话并各跑一轮 | 408 ms（~14 ms/turn） | 6,806 ms（~227 ms/turn） |
| **新目录第一条消息（含冷启动 runtime）** | 8 ms | **1,821 ms** |
| 跨目录全局列表 p50 / max | 2 / 4 ms | 43 / 65 ms |

**结论**

- 新目录首条 1.8s 的主要成本是**为该目录启动一个 DSH 进程**（启动中位 ~1.6s），属架构固有代价，
  不是回归；启动后同目录后续 turn 回到 ~100ms 量级。
- 旧目录 30 个会话下，全局列表 43ms（此前该场景因「为无会话目录启动 runtime」为 2.2s，已修复）。
- 每 turn 的固定开销（进程间通信 + 模型桥）约 200ms，是任务书性能项的主要差距来源。

## 16. 全量套件在本环境不稳定（2026-12-17，重要口径）

本轮在 8 小时 soak 并发占用机器的情况下重跑 `packages/opencode` 全量套件，失败数在不同运行
之间波动很大：**233 / 249 / 128 / 115**（同一分支）。排查结论：

- 排除本轮新增的 5 个测试文件后重跑，失败数**更高**（249 > 233）——新增测试不是原因。
- 抽样验证「新增失败」：`httpapi-cors`（3 例中 2 例）、`amazon-bedrock`、`share-next`、
  `mcp/tool-tracking` **单跑同样失败**；其中 `httpapi-cors` 在**临时移除我的 CORS 改动后仍然
  失败**，属既有失败。
- 因此本环境下的全量失败数**不能作为门禁**，也不足以证明或否定回归。

可作为门禁的定向证据（本轮均为绿）：

| 套件 | 结果 |
|---|---|
| `packages/opencode` `test/runtime`（真实 DSH + opt-in） | 316 pass / 0 fail（两个分支） |
| `packages/app` `octoapp/context/agent-task.test.ts` | 13 pass / 0 fail |
| `packages/app` `octoapp/components/agent-task-center` | 12 pass / 0 fail |

前端全量套件同样不稳定：同一分支两次运行失败数 273 vs 540（`octoapp` 共 2139 例），
失败集中在与本次改动无关的组件（资产库、画板、NC-* 用例）。

补充：`model-bridge-plugin.test.ts` 补上了 `afterAll` 的环境变量清理（整套测试同进程运行）。

### 17.1 评审修复后的性能复测（2026-12-17）

独立评审的修复（列表守卫收窄到全局列表、投影新鲜度水印、标题锁写回重读）之后重测，
**与修复前一致，未见回退**（本轮 8 小时 soak 并发运行，数值略偏高）：

| 指标 | 修复前 | 复测 |
|---|---|---|
| 列表（HTTP，全局）p50 / p95 | 21 / 26 ms | 29 / 37 ms |
| prompt p50 / p95 | 113 / 165 ms | 104 / 135 ms |
| 首 token p50 / p95 | 72 / 104 ms | 94 / 116 ms |
| 新目录首条（含冷启动） | 1821 ms | 2413 ms |
| 多目录全局列表 p50 | 43 ms | 49 ms |

关键结论不变：会话列表从修复前的 2166 ms 降到 ~30 ms 量级；其余差异在并发负载的噪声范围内。

### 17.2 项目级列表（复核补测）

复核指出上一轮只测了全局列表。实测显式目录列表（`GET /session?directory=…`，空目录）：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 项目级列表（首次，含冷启动） | 2577 ms | 382 ms |
| 项目级列表（后续） | 同步等待 runtime | 2–5 ms |
| 后台启动后的发现 | 同步 | `runtimeStatus().started === true`，后续列表可发现会话 |

即：显式请求的目录改为**后台**启动 runtime——保留「发现其它宿主创建的、尚无映射的 DSH 会话」
的能力（下一个列表周期可见），不再阻塞本次响应；全局列表保持不启动。


## 18. 三轮独立评审与修复（2026-12-17）

| 轮次 | 必修 | 建议 | 关键发现 |
|---|---|---|---|
| 1 | 3 | 3 | 证据归属曾变成「按最新领取猜」；标题锁丢失更新（rename 与在途刷新竞态）；等待态永不清除且不过滤暂停/取消 |
| 2 | 1 | 10 | 瞬时分类读错层级（真实失败在 `reason.error.*`）→ **AT19 对真实 DSH 事件永不触发**；commitAutoContinue 竞态；项目级列表仍同步等待 runtime（2577ms） |
| 3 | 2 | 7 | 读入 message 后**永久失败被判瞬时 → 永不终结的重试循环**；`waitingPlans` 全表扫描回退；后台启动失败告警被吞 |

修复后新增/调整的测试：证据归属 2 例（安全规则）、等待生命周期 4 例、经过 bridge 的分类 8 例
（含 429-in-message、账单类配额、providerRetryAfterMs、伪 timeout、连续等待上限）、标题锁竞态 1 例、
回滚演练 1 套。

当前门禁：`test/runtime`（真实 DSH + opt-in）**332 pass / 0 fail**（54 文件）。

### 18.1 8 小时 soak 中途观察（2026-12-17 08:05，运行 2h15m）

| 指标 | 观察 |
|---|---|
| 宿主进程 RSS | 661 → 664 → 665 MB（40 秒内稳定），**无宿主侧泄漏迹象** |
| DSH 子进程 RSS | 新子进程启动 13 秒时 944 MB（60 分钟那轮的峰值采样为 808 MB） |
| soak 的 DSH home | 84 MB / 15 个文件（会话 ID 固定复用，历史量不大） |
| 进程数 | 全机 DSH 进程仅 soak 子进程 + 主仓库那个 11 小时的旧桌面应用（与本次改动无关） |

子进程 RSS 高于 60 分钟那轮，可能原因有二：① 采样口径不同（那轮的峰值是**每轮之后**采样，
可能漏掉启动尖峰）；② 子进程启动开销随 DSH home 增长。**最终结论以 soak 结束时报告的
`peakRssKb` 为准**，本节仅记录中途观察，不作为结论。

## 19. 长生命周期 runtime 的内存行为（2026-12-17）

soak 每 150 turn 重启一次子进程，因此测不到「一个 runtime 长期不重启」的内存行为——而生产中
runtime 会一直活到空闲回收。`script/measure-longlived.ts` 补上这一项（同一 runtime 连续跑
N turn，每 100/300 turn 采样 DSH 子进程 RSS）。

| turn | 1000 turn 那轮 | 3000 turn 那轮 |
|---|---|---|
| 100 / 300 | 452 MB | 532 MB |
| 500 / 600 | 544 MB | 544 MB |
| 900 | 538 MB | 552 MB |
| 1500 | — | 547 MB |
| 2400 | — | 558 MB |
| 3000 | — | 594 MB |

追加 8000 turn（同一 runtime 不重启）：

| turn | 1000 | 2000 | 3000 | 4000 | 5000 | 6000 | 7000 | 8000 |
|---|---|---|---|---|---|---|---|---|
| RSS | 553 MB | 561 MB | 581 MB | 583 MB | 582 MB | 610 MB | 607 MB | 574 MB |

**结论**：RSS 在前 ~900 turn 增长到 ~550 MB 后进入平台；8000 turn 时 574 MB，净增长约
21 MB / 7000 turn（≈0.3%/千 turn），中间 610 MB 的尖峰随后回落——是 GC 锯齿而非泄漏。
**未见无界增长**。长期运行的工作区应按 ~600 MB/子进程 规划内存，并继续用 8h soak 的最终
`peakRssKb` 交叉验证。

复现：

```bash
cd packages/opencode
OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
  bunx --bun bun@1.3.13 run script/measure-longlived.ts --turns 3000 --sample 300
```

## 20. Windows：BLOCKED（用户明确不纳入本轮范围）

2026-12-17 做过一次**静态可移植性审计**（只读，未在 Windows 运行）。用户随后明确「不用考虑
Windows 打包」，因此**不实现、不验证**，仅存档结论供后续需要时参考：

**静态审计发现的 P0/P1（若将来支持 Windows，必须先修）**

| 级别 | 位置 | 问题 |
|---|---|---|
| P0 | `packages/desktop/scripts/stage-runtime-resources.ts` + `src/main/runtime-env.ts` | 随包 Node 暂存为无扩展名的 `node`；Windows 上 spawn 会找 `node.exe` → ENOENT → DSH 起不来 |
| P0 | `src/runtime/process.ts` `baseEnv` | 子进程环境被剥光：Windows 无 `HOME`/`TMPDIR`，`os.tmpdir()` 落到 `undefined\temp`，MCP relay 的临时目录直接失败 |
| P0 | `src/runtime/profile.ts` | profile 插件用 `fs.symlink`；Windows 用户级安装默认 EPERM → DSH 后端整体不可用（应改 junction） |
| P0 | `src/runtime/mcp-bridge.ts` | stdio relay 直接 `spawn`；Windows 上 `npx`/`uvx`/`.cmd` 起不来 |
| P1 | `process.ts` / `mcp-bridge.ts` / `service.ts` | SIGTERM/SIGKILL 在 Windows 无进程树语义；桌面 sidecar `stop()` 未调用 `stopRuntime()` |
| P1 | `service.ts` / `runtime-registry.ts` / `task-plan.ts` | 目录比较大小写敏感 → 同一工作区可能分裂成两个 runtime |
| P1 | `session-view.ts` 删除会话 | `rmSync` 撞 Windows 文件锁（无重试） |

**已确认可移植**：两个 DSH 侧插件（`octo-runtime` / `octo-model-bridge`）与 control/transport
（loopback HTTP/SSE + NDJSON）无 OS 依赖；`processAlive` 用 `process.kill(pid, 0)` 双平台等价；
`assetName()` 已清洗 Windows 非法字符。

**状态**：Windows 打包与运行 = **BLOCKED / 范围外**（用户决定）。本轮不做任何 Windows 改动。

## 21. dev 固定 SHA 的同口径 A/B（2026-12-17）

任务书要求 A/B 的 dev 侧必须是 `origin/dev` 固定 SHA 的构建。此前用的是本分支的 in-tree 模式，
本轮补上真正的 dev 基线：**同一个脚本** `script/benchmark-http.ts`（不依赖 DSH runtime 层，
因此可在 dev 与本分支上运行）在三处各跑 15 次：

| 指标 p50 / p95 (ms) | `origin/dev@e0b2600b4` | 本分支 in-tree | 本分支 DSH |
|---|---|---|---|
| 建会话 | 2 / 3 | 1 / 2 | 13 / 42 |
| 一轮 prompt | 2 / 3 | 2 / 3 | 122 / 179 |
| 读消息 | 2 / 4 | 2 / 4 | 5 / 16 |
| 列会话 | 1 / 4 | 1 / 3 | 26 / 42 |
| 冷启动（含 runtime 启动） | 503 | 381 | 3199 |

**结论**

- **本分支的 in-tree 路径与 dev 持平**（1–2 ms vs 2 ms），说明本轮改动没有拖慢旧路径。
- DSH 的增量开销：prompt ≈ +120 ms、列表 ≈ +25 ms、建会话 ≈ +12 ms、读消息 ≈ +3 ms；
  冷启动 ≈ +2.7 s。
- 任务书「p95 本地请求开销不高于 dev 基线 20%」在**相对值**上仍不成立（prompt 179 ms vs 3 ms），
  **绝对值**每次请求 ≤ 180 ms。这是需要产品接受的已知代价，已在 `RELEASE_CHECKLIST.md` §12.3 登记。

复现：

```bash
git worktree add /tmp/dev-baseline e0b2600b4 && cd /tmp/dev-baseline && bun install --ignore-scripts
cp <branch>/packages/opencode/script/benchmark-http.ts packages/opencode/script/
cd packages/opencode && bunx --bun bun@1.3.13 run script/benchmark-http.ts --runs 15 --label dev
# 本分支：默认 DSH（需 OCTO_DSH_BIN/OCTO_NODE_BIN）；加 --in-tree 测旧路径
```

## 22. DSH 控制面 IPC 底噪（为 R-93 决策提供依据，2026-12-17）

`script/measure-ipc.ts`（真实 DSH + stub provider，20 次采样）：

| 调用 | p50 | p95 | max |
|---|---|---|---|
| `control.state` | 1 ms | 6 ms | 6 ms |
| `control.listSessions` | 2 ms | 21 ms | 28 ms |
| `control.events`（一页） | 5 ms | 17 ms | 241 ms |
| **submit + wait（完整一轮）** | **59 ms** | **136 ms** | 331 ms |

**结论（对 R-93 的意义）**

- **控制面往返本身很便宜**（1–5 ms p50），所以 R-93 的开销**不是**「我们的 IPC 往返次数太多」造成的，
  减少往返次数不会带来明显收益。
- 一整轮 turn（submit + wait）p50 59 ms / p95 136 ms，成本在 **DSH 的 turn 执行本身**
  （模型桥 HTTP 往返 + agent 循环 + 事件提交），这是「独立进程 + 模型桥」架构的固有成本。
- 因此 R-93 若要优化，方向是 **DSH 进程模型**（复用 runtime、减少每轮固定开销），
  而不是宿主侧的调用次数；本轮按任务书要求登记为 release blocker，不做架构级改动。

## 23. prompt 路径开销拆解（为 R-93 决策，2026-12-17）

`script/measure-prompt-breakdown.ts`（服务层自持 runtime，避免两个 runtime 争同一会话；15 次采样）：

| 环节 | p50 | p95 |
|---|---|---|
| 原始 DSH turn（`submit` + `wait`） | 73 ms | 104 ms |
| **产品 prompt 路径（`promptRuntimeSession`）** | **62 ms** | **74 ms** |
| 读会话消息（`getRuntimeSessionMessages`） | 4 ms | 9 ms |
| 强制投影刷新（`refreshSessionProjection`） | 4 ms | 6 ms |

**结论**

- 产品 prompt 路径**没有额外开销**——它与原始 turn 同量级（62 ms vs 73 ms），宿主侧的读消息与
  投影刷新各只要 ~4 ms。
- HTTP 口径更高的 122 ms 来自**每个用例新建会话**：新会话的第一次 turn 还要付 DSH 侧的会话
  物化成本，同样在 DSH 内。
- 与 §22 一致：**R-93 的开销几乎全部在 DSH 的 turn 执行与会话物化**，宿主侧可优化空间约 4–9 ms。
  若要优化，方向是 DSH 进程模型（复用 runtime、减少每轮固定开销），本轮登记为 release blocker。

## 24. 真实 provider 模型矩阵（2026-12-17，用户授权读取 opencode 配置）

`script/real-provider-matrix.ts`：从用户自己的 `~/.config/opencode/opencode.jsonc` 读取 provider
端点与密钥（**不打印、不提交、不落日志**；工作区配置写在临时目录并在结束时删除），通过产品路径
（`createRuntimeSession` + `promptRuntimeSession` + `route`）驱动**真实 DSH turn**：

- 基础轮：要求模型只回复 `MATRIX_OK`（验证连通、流式、提交）
- 工具轮：要求用 bash 工具执行 `echo matrix-tool-ok`（验证工具调用与结果回传）
- reasoning 轮：仅当配置声明该模型支持 reasoning

**结果：2 个 provider、42 个模型**

| 指标 | 结果 |
|---|---|
| 基础轮通过 | **40 / 42** |
| **工具轮通过（bash 工具真实执行并回传）** | **42 / 42** |
| reasoning 轮 | 1 个声明支持的模型（`ai-gateway/MiniMax-M4`）→ **ok**（有 reasoning 分片） |
| 基础轮耗时 | 2.3 – 9.9 s（含真实模型时间） |
| 工具轮耗时 | 1.6 – 9.9 s |

覆盖的模型族：**DeepSeek**（v4-flash / v4-pro / v4.1-flash，含 volcengine、baidu、dashscope、tencent 路由）、
**GLM**（5.2 / 5.3 / 5.3-flash / 5.4，含 zhipu、dashscope、volcengine、baidu、tencent 路由）、
**Qwen**（3.7-max/plus、3.8-max/flash、4-max）、**Kimi**（k2.7-code、k3、k3.1-pro，含 moonshot/tencent/dashscope/baidu）、
**MiniMax**（M3、M3.1-Flash、M4）、**Doubao**（seed-2.1-pro）、**Hunyuan**（hy3、hy4、hy4-flash）。

**两个未通过基础轮的模型**（均为**模型自身的指令遵循偏差**，turn 正常完成并提交，非 DSH 缺陷）：
`alibaba-cn/qwen3.7-plus` 回复 "Ready to help. What would you like me to work on?"；
`ai-gateway/qwen3.7-plus` 回复 "I'm ready to help with your software engineering tasks…"。两者工具轮均通过。

**本项仍未覆盖**：额度/网络错误的真实触发（无法在不产生真实故障的前提下构造）、真实模型下的
子 Agent 委派（模型是否选择委派不可控）、长上下文（需要大 token 预算）。

## 25. 真实 provider 行为：错误路径与子 Agent 委派（2026-12-17）

`script/real-provider-behaviour.ts`（读取用户 opencode 配置，密钥不打印）：

| 用例 | 结果 |
|---|---|
| **错误模型 id** | turn 以错误结束（`ProviderModelNotFoundError`）；计划**未被标记等待**（`waiting: null`）——永久失败不会被 AT19 自动重试 |
| **错误 API key** | 真实 provider 返回 **401**（`invalid_api_key`、`isRetryable: false`）；计划**未被标记等待** |
| **真实模型下的子 Agent 委派** | 模型调用 DSH 原生 `task` + `wait_agent`；**产生 1 个子会话，列表后被映射并关联到父会话**（`linkedChildren: 1`） |
| **被限流的上游（本地 stub 返回真实 HTTP 429，走完整 DSH turn）** | 计划**进入等待**（`retryAt ≈ 60 s`、`count: 1`） |
| **长上下文** | 提示 108,202 字符；产品侧**完整存储**（`storedUserChars` 相同，无截断）；模型答出首尾两个标记 `BEGIN_MARKER_ALPHA END_MARKER_OMEGA` |

**结论**

- AT19 的分类在**真实 provider 错误**上表现正确：401/模型不存在都被判为永久失败，不进入等待重试
  （此前只有合成载荷的单元测试）。
- 多 Agent 委派在**真实模型**上端到端可用：模型选择的是 DSH 原生 `task` 工具（而非 `subagent`），
  但产品侧的映射与父子关联照常生效（`parentDSHSessionID` 指向父会话），子会话出现在产品列表中。
- **本轮由此发现并修复一个分类缺陷**：真实 429 经 DSH 上报为
  `{ code: "MODEL_ERROR", message: "Rate limit reached for requests" }`——**没有 status、代码是通用的**，
  限流信号只在 message 里。上一轮为避免误判把 message 中的限流词去掉了，导致**真实限流被当成永久失败**
  （AT19 实际不生效）。现已补回 `rate limit` / `too many requests` / `overloaded` /
  `service unavailable` 等无歧义短语；误判风险由状态机里的**连续等待上限（5 次）**兜底。
  新增单测固定这一真实形状。

## 26. AT15 UI/UX 原型生成：评分细则（先于执行定义）

任务书要求：AT15 的「评分比较」须先在 `TEST_MATRIX.md` 写明**评分维度、权重与样例输入**；
细则缺失时该用例记 BLOCKED，不得凭主观印象判定。本节即该细则。

### 26.1 样例输入（两个后端使用完全相同的输入）

```
请为一个「团队任务看板」设计并实现一个可在浏览器直接预览的 Web 原型，产物写入当前工作区：
1. design-spec.md —— 设计规范（配色、字体、间距、圆角、阴影、组件状态）
2. interactions.md —— 交互说明（至少 3 条关键流程，含空态/加载/错误态）
3. components/ —— 至少 3 个可复用组件（HTML 片段或模板）
4. index.html + 至少 1 个其它页面（列表/详情/设置任选），页面之间可互相跳转
5. styles.css —— 样式表；不得依赖外链 CDN 资源（离线可预览）
完成后回复 DONE。
```

### 26.2 评分维度与权重（机械可判定，不含主观印象）

| # | 维度 | 权重 | 判定方式（机器可判定） |
|---|---|---|---|
| 1 | 设计规范完整 | 20% | `design-spec.md` 存在，且同时出现配色/字体/间距三类关键词（**v2**：中英文等价词均算——配色\|color\|颜色、字体\|typography\|font、间距\|spacing\|留白） |
| 2 | 交互说明 | 15% | `interactions.md` 存在，且包含 ≥3 条流程（以 `-`/`1.`/`##` 开头的条目计数） |
| 3 | 组件拆分 | 15% | `components/` 下 ≥3 个文件 |
| 4 | 多页面 | 15% | ≥2 个 `.html` 页面，且存在页面间跳转（`<a href="…html">`） |
| 5 | 预览可用 | 20% | `index.html` 可解析（标签配平）、引用了存在的本地 CSS、**无外链资源**（无 `http(s)://` 的 src/href） |
| 6 | 样式表有效 | 15% | `styles.css` 存在、非空、包含至少 5 条规则（`{` 计数 ≥5） |

**得分** = Σ(通过维度权重)；两个后端在**同一输入、同一评分脚本**下比较。

**细则修订记录（v1 → v2）**：首轮 DSH 运行中「设计规范完整」判为未通过，原因是 v1 只认中文关键词
（配色/字体/间距），而模型产出的规范使用英文（color/typography/spacing）——这是**细则的语言假设
缺陷**，不是产物缺陷。v2 接受中英文等价词。修订后**两个后端都用 v2 重新运行**，不保留 v1 的分数，
以免出现「为通过而调细则」。

### 26.3 证据层级与限制

- 两个后端都使用**真实 provider**（同一模型），差异只来自运行时（DSH vs in-tree）。
- 「dev 侧」使用 `origin/dev` 固定 SHA 的构建（与 §21 的 A/B 口径一致）；若环境不可得，
  退而使用本分支的 in-tree 路径，并在结果中**明确标注**。
- 评分是**机械规则**，不评价视觉美观；视觉质量不在本细则范围内（任务书未定义该维度）。

## 27. M7 生产可靠性加固回归（2026-12-17）

依据 `M7_RELIABILITY_TASKBOOK.md`（基于 2026-12-17 评审报告 + 独立代码核验）。本轮只做正确性修复，
不重开已决策事项（不合入/不推送、不优化 R-92/R-93、不重跑 8h soak）。

| 项 | 变更 | 证据 |
|---|---|---|
| M7-1 授权过期可重新确认 | `claim` 过期时在同一事务内恢复 `awaiting_confirmation`；`ready()` 排除过期 grant；`forceStep` 可重新签发并把 grant 绑定到下一次 attempt 的 fence；UI 显示过期原因并重新提供确认入口 | `test/runtime/m7-reliability.test.ts`（3 例）、`task-plan-card.test.tsx`（2 例） |
| M7-2 Session → Runtime 身份绑定 | `RuntimeInstances.forSession` / `bindSession` / `isStopped`；claim 解析顺序 explicit → session → directory 并记录 `executorSource`；`continueRecoveredPlan` 按 session owner 选 runtime；`recoverInterruptedPlans({instanceID})` | `m7-reliability.test.ts`（4 例） |
| M7-3 Dispatch 状态机（含 M7-5/6/7） | `pending/dispatching/accepted/settled/failed/cancelled/unknown`；提交前不再写「已提交」；租约 + owner fencing；`begin` 原子化；回执对账复用 `SubmitReceiptStore`；busy 在未交付时显式释放；`DISPATCH_MAX_ATTEMPTS = 5` | `m7-reliability.test.ts`（7 例）；迁移 `20261217093000_runtime_dispatch_lease` |
| M7-4 副作用失败不自动重放 | `fail()` 默认 `queued + resumeBlocked`；仅宿主显式 `effectOutcome: "not-started"` 可自动重试；`octo_plan_fail` 描述同步 | `m7-reliability.test.ts`（4 例）；`repro-evidence.test.ts` B05-2 改为授权后领取（原断言目标不变） |

**本机回归（2026-12-17）**

- `packages/opencode`：`bunx --bun bun@1.3.13 test test/runtime --timeout 300000` → **259 pass / 134 skip / 0 fail**（55 文件，962 断言）。
  skip 全部来自本机未设置 `OCTO_DSH_BIN`（真实 DSH 子进程用例）与未开启的 tool-bridge/model-matrix opt-in；
  因此本机**不能**复现文档中「332 pass」的口径，该数字需在带 DSH 的环境复核。
- `packages/opencode` / `packages/app`：`bun typecheck` 通过。
- `packages/app`：`bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center` → **14 pass / 0 fail**。

**未做**：真实 DSH 双 Runtime 崩溃恢复（需 `OCTO_DSH_BIN`）；Dispatch 真实进程级故障注入（当前用已过期租约/回执状态构造）；
8h soak、签名公证、Windows（均按既有决策不在本轮）。

### 27.1 本机打包构建（2026-12-17，仅本机 macOS arm64）

按用户决定，本轮只验证**本机**打包构建，不覆盖其它平台。

| 步骤 | 结果 | 证据 |
|---|---|---|
| 根构建 `bun turbo build --continue` | **5/9 成功**；`@octo-agent-ai/desktop`、`@opencode-ai/app`、SDK 等成功 | 失败项均为**沙箱写权限**（`packages/web` → `EPERM mkdir ~/Library/Preferences/astro`；`opencode#build` → `bun install` 写 tempdir `PermissionDenied`；`console-app` / `enterprise` 同类），与本轮改动无关 |
| sidecar 构建 `bun script/build-node.ts` | **通过**（45 个迁移，含新增 `20261217093000_runtime_dispatch_lease`；8 个 DSH 插件已复制） | `packages/opencode/dist/node/` |
| 运行时资源暂存 | **通过**：DSH `0.2.2-rc.5` + Node `24.22.3`（arm64）+ 8 插件 | `scripts/stage-runtime-resources.ts` → `verify-runtime-resources: ok` |
| 打包（unsigned，本机 arm64） | **通过**：`.app`（1.7 GB）+ `octo-desktop-mac-arm64.zip`（489 MB）+ blockmap | `electron-builder --mac --arm64 -c.mac.notarize=false -c.mac.identity=null` |
| 随包运行时验证 | **通过**：`PACKAGED_RUNTIME {"node":"24.22.3","dsh":"0.2.2-rc.5","usesPackagedNode":true,"healthOk":true,"rejectsMissingToken":true,"licenseAssets":6,"ok":true}` | `node scripts/verify-packaged-runtime.mjs --app "dist/mac-arm64/Octo Agent Dev.app"` |
| 打包产物含 M7 改动 | **通过**：`app.asar` 内含 M7 逻辑（`no live runtime owns the plan's session` / `executorSource`） | `grep` 打包产物 |
| DMG | **未产出**：electron-builder 的 dmg-builder 解析 `hdiutil` 输出失败（`plistlib.InvalidFileException`），直接 `hdiutil create` 在本环境返回「目录非空」；`dist/` 中 2026-12-16 的旧 DMG **不含**本轮改动 | 与 `MERGE_RECOMMENDATION.md` 记录的「electron-builder 自带 DMG 步骤失败」一致，属环境限制 |

**未做**：GUI 启动冒烟（本轮只验证随包运行时闭包与产物内容）；签名与公证（按 2026-12-17 用户决定不做）。

---

## 28. 第十三轮 M8（2026-12-17，工作区 `87804189a` 之上，未提交）

环境：macOS arm64；真实 DSH `0.2.2-rc.5`（`.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`）+ Node `24.22.3`（`.tmp/node24`）。

| 项目 | 命令 | 结果 |
|---|---|---|
| opencode typecheck | `bun typecheck`（`packages/opencode`） | 通过 |
| runtime 套件（无 DSH） | `bunx --bun bun@1.3.13 test test/runtime` | 350 pass / 143 skip / 0 fail（60 文件） |
| runtime 套件（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 600000` | **444 pass / 8 skip / 0 fail**（60 文件，含兼容矩阵 5 例） |
| 进程级故障注入（M8-08） | 同上，含 `test/runtime/m8-dispatch-crash.test.ts` | 7 pass / 0 fail（六个 dispatch 窗口 SIGKILL + 多宿主 sweep） |
| 兼容矩阵（M8-F） | `bunx --bun bun@1.3.13 test test/runtime/capability.test.ts` | 5 pass / 0 fail |
| server 套件 | `bunx --bun bun@1.3.13 test test/server` | 277 pass / **11 fail**；11 个失败全部属于 HEAD 基线集合（HEAD：262 pass / 13 fail），无新增 |
| desktop | `bunx --bun bun@1.3.13 test`（`packages/desktop`） | 217 pass / 0 fail；`bun typecheck` 通过 |
| app 任务中心（M8-E） | `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center` | 26 pass / 0 fail；`bun typecheck` 通过 |

与 HEAD 基线（同一真实 DSH 环境）的对比：HEAD 为 343 pass / 8 skip / 3 fail；M8 工作区最终为 444 pass / 8 skip / 0 fail。

**未在本轮重跑**：8h soak、provider 兼容性矩阵（需真实 provider 凭据，8 个 skip 即此）、Windows / x64 打包。

## 29. 第十四轮 M9（2026-12-17）

环境：macOS arm64；私有 bun 1.3.13（`bunx --bun bun@1.3.13`）；DSH `.tmp/dsh`（`@deepseek-ai/dsh@0.2.2-rc.5`）+ `.tmp/node24`（Node 24.22.3）。基线树：`.tmp/baseline-m8`（`699920cad`）。

| 项目 | 命令 | 结果 |
|---|---|---|
| opencode typecheck | `bun typecheck`（`packages/opencode`） | 通过 |
| runtime 套件（无 DSH） | `bunx --bun bun@1.3.13 test test/runtime` | **394 pass / 162 skip / 0 fail**（66 文件） |
| runtime 套件（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` | **504 pass / 9 skip / 0 fail**（66 文件，242s） |
| M9 新增用例 | `m9-submit-gate` / `m9-recovery` / `m9-stop-and-route`（真实 DSH）/ `m9-preset-rules` / `m9-control-plane` / `m9-tool-bridge-abort` | 全部通过 |
| server 套件 | `bunx --bun bun@1.3.13 test test/server` | 287 pass / **11 fail**；11 个失败全部属于 M8 HEAD 基线集合（基线树实测 275 pass / 13 fail），无新增 |
| desktop | `bunx --bun bun@1.3.13 test`（`packages/desktop`） | 241 pass / 0 fail；`bun typecheck` 通过 |
| app（任务中心 + context） | `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center ./octoapp/context` | 294 pass / 0 fail；`bun typecheck` 通过 |
| SDK | `./packages/sdk/js/script/build.ts` | `types.gen.ts` +8 行（`session.delete` 的 409 Conflict） |

**红→绿核验（临时回退实现后重跑）**：

- M9-02：关闭 inbox 清空后，「已确认的停止移除排队工作」用例失败（停止无法确认，20s 超时）；
- M9-03：恢复「读路径写路由」后，「读路径不记录路由」用例失败（映射被写成默认 provider）。

**未在本轮执行**：8h soak、provider 兼容性矩阵（8 个 skip 即此）、M9-37 的端到端用例（Bun 1.3.13 的 `node:http` 不在客户端断开时发 `close`，用例自跳过；Node 24.22 上语义已人工确认）、DMG / GUI 冒烟 / 签名公证 / Windows。

## 30. 第十五轮 M10 第一批（2026-12-18）

环境：macOS arm64；**固定二进制 bun 1.3.13**（`/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`；并发 `bunx --bun bun@1.3.13` 会竞争并写坏 `$TMPDIR/bunx-501-bun@1.3.13`，本轮已实测）；DSH `.tmp/dsh`（`0.2.2-rc.5`）+ `.tmp/node24`（Node 24.22.3）。基线树：`.tmp/m10-baseline`（`git worktree`，detached `02bd77c9c`）。

| 项目 | 命令 | 本分支 | 基线 `02bd77c9c` |
|---|---|---|---|
| opencode typecheck | `bun typecheck`（`packages/opencode`） | exit 0 | — |
| app typecheck | `bun typecheck`（`packages/app`） | exit 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **546 pass / 9 skip / 0 fail**（555 用例 / 75 文件，263s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66，243s，exit 0） |
| server | `… test test/server --timeout 300000` | 288 pass / 1 todo / **10 fail**（exit 1） | 287 pass / 1 todo / **11 fail**（exit 1） |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp`（`packages/app`） | 1943 pass / 278 fail / 3 errors（2221 / 204） | 1913 pass / 280 fail / 3 errors（2193 / 200） |

**逐条失败名比对**：三组**均无新增失败**；app 与 server 各有 1–2 条基线失败在本分支通过。`test/server` 的 10 个失败为既有基线（任务书 §13 M10-J-4 记 11 个，实测 10–15 随环境波动），待 triage。

**M10-0 逐条红→绿（子 agent 记录，命令与退出码见各执行记录）**：

| 条目 | 红 | 绿 |
|---|---|---|
| M10-0-1 删除保护四态 | 1 pass / 4 fail（启动失败 811ms 返回 true 并删数据；超时注入 20.9s 返回 true；另一宿主在写日志仍被 `rmSync`） | 5 pass（超时注入 20.9s → 5.03s 拒绝；日志与映射完好） |
| M10-0-2 闸门令牌 | 探针：A 先退后 `stopping=false`、新提交被准入、条目被删使 B 的 `drain` 立即结算 | 8 pass（AT-02 四时序全绿） |
| M10-0-3 推理档位 | 2 pass / 5 fail（选 high 后请求体 `reasoning_effort=undefined`；未知档位返回 200） | 35 pass / 0 fail（6 文件） |
| M10-0-3b session-view 集成 | `reasoning_effort` 期望 `high` 实得 `undefined`；不支持档位 `ok` 期望 false 实得 true | 新增 2/2 + `session-view.test.ts` 14/14；相邻 6 套件 41 pass |
| M10-0-4 实验路由守卫 | 10 fail（两后端停止中会话 prompt 返回 200） | 10 pass（AT-15 两后端 409） |
| M10-0-5 收据终局 | 1 pass / 7 fail（`createReceiptReconciler` 不存在、未确认收据单击即丢弃） | 收据相关 6 文件 22 pass；**集成复核再红 2 → 修 → 77 pass** |
| M10-0-6 失败可见 | 消费组件不存在 → 0 pass / 1 fail；元数据失败 `Received: null` | 重写后 13 pass；`context` 合跑 258 pass；全量无新增失败 |
| M10-0-7 迁移入口 | 3 fail（`Module not found "script/migrate-sessions.ts"`） | 3 pass / 27 expect（真实 DSH 迁移 + 回滚 + 二次回滚） |
| M10-0-8 M9-38 | 0 pass / 6 fail（AT-19 违反） | 50 pass / 0 fail（7 文件） |

**集成阶段发现并修复的两处问题（lead）**：

1. `createReceiptReconciler().confirm()` 用默认 `allowQueued=false` 调 `attempt()`，提交成功后的服务端确认**永不发出**（收据停在 `queued`）→ 改 `attempt(true)`；先红（6 pass / 2 fail）后绿。
2. 两个删除保护注入测试在模块顶层写 `process.env.OPENCODE_RUNTIME_*` 且**不还原**，污染同进程后续文件（`routes.test.ts > surfaces a clear error when the switch is on but unconfigured` 失败）→ 加 `afterAll` 还原；全量由 545/1 fail 变为 **546 pass / 0 fail**。
3. M10-0-6 的 DOM 测试渲染真实 `SyncProvider`，在套件合跑时因 `packages/ui/src/context/helper.tsx` 已被 Bun 默认 JSX 变换缓存而抛 `React is not defined`（基线全量已有同类报错）→ 改为 stub 两个 context 导出 + 抽出纯函数 `sessionLoadError` 由非 DOM 测试覆盖。

**未在本轮执行**：`packages/desktop` 套件（本轮未触碰桌面代码）、8h soak、provider 兼容性矩阵（9 skip 即此）、M9-37 端到端（沿用 M9 口径）、真实 provider / 浏览器 / 打包态人工验收、**DSH 0.3 上的 AT 重跑（M10-B-4）**。

## 31. 第十五轮 M10 第二批：M10-A（10 条）+ M10-I-2/I-3（2026-12-18）

环境同 §30（固定二进制 bun 1.3.13；真实 DSH `0.2.2-rc.5` + `.tmp/node24`）。基线树 `02bd77c9c`（`.tmp/m10-baseline`，本轮结束后已移除）。

| 项目 | 命令 | 本分支（`3c0271eca` + M10-A） | 基线 `02bd77c9c` |
|---|---|---|---|
| opencode typecheck | `bun typecheck`（`packages/opencode`） | exit 0 | — |
| app typecheck | `bun typecheck`（`packages/app`） | exit 0 | — |
| desktop typecheck | `bun typecheck`（`packages/desktop`） | exit 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **607 pass / 9 skip / 0 fail**（616 用例 / 87 文件，514s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66） |
| server | `… test test/server --timeout 300000` | 288 pass / 1 todo / **10 fail**（exit 1） | 287 pass / 1 todo / **11 fail** |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp`（`packages/app`） | 1943 pass / 278 fail / 3 errors（2221 / 204） | 1913 pass / 280 fail / 3 errors（2193 / 200） |
| desktop | `… test --timeout 300000`（`packages/desktop`） | **241 pass / 0 fail**（23 文件，exit 0） | 241 pass / 0 fail（M9 口径） |
| 打包（`--dir`） | staging → build-node → verify-runtime-resources → electron-vite build → `electron-builder --dir` → verify-packaged-runtime | 全部 exit 0；`PACKAGED_RUNTIME {node 24.22.3, dsh 0.2.2-rc.5, usesPackagedNode true, healthOk true, ok true}`；安装包不含 `octo-task-bridge` | — |

**M10-A 逐条红→绿（子 agent 记录，命令与退出码见各执行记录）**：

| 条目 | 红 | 绿 |
|---|---|---|
| M10-A-1 模型切换意图 | `queuedPromptRoute is not a function`；重启后 A 的实际 provider 请求是 `m-shared` 而非 `m-next` | `m10-a1-route-intent.test.ts` 4 pass（含集成阶段补的「产品路径不得绕过队列」）；断言 stub provider 实收请求体 |
| M10-A-2 MCP 作用域 | AT-04 越权服务可见 | `m10-a2-a5-dynamic-scope.integration.test.ts` 5 pass（真实 DSH + 生产插件，含真实委派调用结果） |
| M10-A-3 内存与记忆抽取 | 两次并发 idle 读了两条 `{from:0,limit:5000}`、无增量、无节流 | `m10-a3-bridge-state.test.ts` + `m10-a3-memory-extract.test.ts` 10 pass |
| M10-A-4 嵌套事务事件 | `expect(inside).toBe(0)` 实得 1；回滚后总线残留 `task_…:updated` | `m10-a4-nested-tx-events.test.ts` 4 pass；改用 `Database.effect`（最外层提交后钩子） |
| M10-A-5 工具/权限动态化 | AT-22 两次 180s 超时（权限变更不生效） | 同 A-2 的 5 pass（不重启 DSH 即生效） |
| M10-A-6 transport 与审批 | transport 0/5；approval 2/3（超时 60s、峰值 8>2、`always=[]`） | transport 12/0；approval 12/0；实测 8 并发无人应答、上限 2 → 峰值 inflight=2、全部 rejected、`pending()=0` |
| M10-A-7 loopback 加固 | 0/1（导出缺失；实测超限 body=500、host-id 写穿硬链接） | `m10-a7-loopback.test.ts` + `m10-a7-control-plane.test.ts` 13 pass |
| M10-A-8 路径与映射 | `ok:false, reason:"…belongs to another workspace"`；`Received function did not throw` | `m10-a8-path-and-map.test.ts` 10 pass（与 A-4 合跑） |
| M10-A-9 副作用与崩溃证据 | 实测：窗口 2/3 恢复后**同一 prompt 入队 2 次**；模型按 closer 重试 → 外部服务执行 **2** 次 | 修复后 `m10-receipt-crash.test.ts` + `m10-tool-side-effect.test.ts` 7 pass（exit 0）；R-103 关闭、R-101 部分关闭 |
| M10-A-10 移除废弃插件 | —（删除包后需同步改造 2 个既有测试，**未删断言**） | `m8-reliability` 53/0、`repro-authz` 12 pass/4 skip（改用**真实宿主工具 schema**断言）；完整打包验证通过 |

**集成阶段（lead）发现并修复**：`selectRuntimeModel`（产品路径）在 `runtimeForPrompt` 排队后仍对忙会话直发 `sessionSelectModel` RPC，
**绕过 M10-A-1 的队列**。先红（`issued` 实得 `["octo-a1/m-next"]`）→ 修复（存在排队路由时不再下发 RPC）→ 绿（4 pass / 0 fail，exit 0）。

**未在本轮执行**：8h soak、provider 兼容性矩阵（9 skip 即此）、DMG / ZIP / 签名公证 / GUI 冒烟 / Windows、真实 provider 与浏览器人工验收、
**DSH 0.3 上的 AT 重跑（M10-B-4）**、M10-A-9 的 `callId` 转发（决策点 D-13）。

## 32. 第十五轮 M10 第三批：M10-D（部分）+ M10-J-4 / J-5 / J-6（2026-12-18）

环境同 §30–§31。**基线树口径更正（J-4 发现）**：worktree 必须拷入被 `.gitignore` 忽略的生成物
`packages/opencode/src/provider/models-snapshot.js`，否则 provider 状态为空、`test/server` 出现**伪失败**
（`HttpApi SDK > matches generated SDK prompt no-reply routes`，`no providers found`）。
补齐后**干净基线 `02bd77c9c` 的 `test/server` 为 288 pass / 1 todo / 10 fail**（此前记录的 287/1/11 含该伪失败）。
`test/runtime` 基线在补齐前后均为 504 pass / 9 skip / 0 fail；`packages/app` 基线补齐前后均为 1913 pass / 280 fail / 3 errors。

| 项目 | 命令 | 本分支（M10-D + J-4/J-5） | 干净基线 `02bd77c9c` |
|---|---|---|---|
| typecheck | `bun typecheck`（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **607 pass / 9 skip / 0 fail**（616 / 87，496s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66） |
| server | `… test test/server --timeout 300000` | **291 pass / 1 todo / 7 fail**（exit 1） | 288 pass / 1 todo / 10 fail |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp` | **1960 pass / 278 fail / 3 errors**（2238 / 206） | 1913 pass / 278 fail / 3 errors（2193 / 200） |
| desktop | `… test --timeout 300000`（`packages/desktop`） | 241 pass / 0 fail（exit 0） | 241 pass / 0 fail |

**逐条失败名比对**：app 与 server **均无新增失败**；server 净减少 3 条（J-4 修复，见下）；app 基线有 2 条（model pickers）在本分支通过。

**M10-D 逐条**：

| 条目 | 状态 | 红 → 绿 |
|---|---|---|
| D-1 i18n | DONE | 改动前 101 行含中文 UI 文案（去重 93 片段）；新增 **116 个 `task.*` + 2 个 `submit.receipt.reason.*` key**（en/zh 均补，脚本校验 en 零 CJK）；新增复现测试改动前 **0 pass / 10 fail**（exit 1）→ 修复后 agent-task-center **75 pass / 0 fail**、i18n+context **252 pass / 0 fail** |
| D-2 可访问性 | DONE | 同上（`aria-expanded` 期望 "false" 实得 null、`aria-label` 实得 null）→ 绿；AT-23 三项判据达成（英文无中文、键盘可达 + 焦点进出、`aria-live`） |
| D-4 窄屏 | DONE | 红（`Expected to contain "max-width: 400px" Received ""`）→ 绿 |
| D-6 定时任务 hook | DONE（主体） | 红 **0 pass / 6 fail**（4 消费方→4 次 list；5 事件→10 次请求；无错误态；2 消费方→2 个订阅）→ 绿 8 pass（与 `schedule-sidebar-section.test.tsx` 同进程）；按 directory 单例 + 引用计数 + 200ms 去抖 + 单飞 + 错误态。**去标题前缀 BLOCKED**（需改 `src/schedule/worker.ts`） |
| D-8 终端面板 | **BLOCKED / 待裁决** | 复核「零消费方 + 路由重定向」仍成立；但**阻塞依据与实测不符**（in-tree `/pty` 已挂载、前端 context/组件/i18n 均就位）→ 决策点：是否提前接通 |
| D-10 死代码 | 部分 | 删 `context.ts` 的 `mergeSystemPrompts`（零调用方）与 `task-panel.tsx` 未使用 `onClose`；**未删** `read-model.ts:417 listProjections`（唯一调用方是测试断言，删则降低断言）与 `octo-runtime:336`（任务书所指实为 `:383` 的会话搜索路由，属 M10-C-3） |
| D-3 / D-5 / D-7 / D-9 | **未执行** | 下一批 |

**M10-J**：

| 条目 | 状态 | 证据 |
|---|---|---|
| J-4 失败 triage | DONE | 10 条失败在**干净基线与 origin/dev 同样失败 → 本分支零引入**；已修 3 条陈旧测试（只改 `test/server`，断言强度不降）：内置 MCP 注入、`boardCovers` revision/updatedAt（移植 dev 断言）、agent 改名 `octo_ai`。**余 7 条待裁决**：CORS ×2（静态 allowHeaders 缺 `x-opencode-workspace` / `x-opencode-idempotency-key`，跨源预检会被拒，当前无用户可见故障）、UI fallback ×5（Cloudflare 代理已注释改为 503） |
| J-5 证据可信度 | DONE | `verify-delegation-provider.ts`：抽纯函数 + 4 项失败条件 + 超时 + `--self-test/--inject-failure`（注入 → exit 1；真实 DSH + 不可达 provider → exit 1）；`electron-runtime-smoke` / `verify-packaged-runtime`：新增 servedByChild / 版本匹配 / manifest 必需 / 许可资产非空（篡改 manifest → exit 1，HEAD 旧版对同一篡改仍 exit 0）；CI `test.yml` dsh-runtime：钉版本 + Node≥24 + **skip 白名单门禁**（未登记 skip 即 exit 1）+ pass>0 门禁；`publish.yml` 新增 `verify-packaged` job。**未执行**：两个 workflow 的实际运行、真实 provider 绿路径、产物级 packaged 冒烟 |
| J-6 账本一致性 | DONE | `m10/M10-J-6.md`：9 项点名问题全部处置（R-94 去重 → R-127、R-105 补 `planOf` 位置、TEST_REPORT / TEST_MATRIX 索引 / FINAL_ACCEPTANCE / RELEASE_CHECKLIST 口径警示、四向核对机制） |

**未在本轮执行**：8h soak、provider 兼容性矩阵（9 skip）、DMG / ZIP / 签名公证 / GUI 冒烟 / Windows、真实 provider 与浏览器（400px 目视、读屏）验收、DSH 0.3 上的 AT 重跑。

## 33. 第十五轮 M10 第四批：M10-D-3/5/7/9 + M10-J-2 分项复测 + 迁移重启缺陷（2026-12-18）

环境同 §30–§32（固定二进制 bun 1.3.13；真实 DSH `0.2.2-rc.5` + `.tmp/node24`）。

| 项目 | 命令 | 本分支 | 干净基线 `02bd77c9c` |
|---|---|---|---|
| typecheck | `bun typecheck`（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **610 pass / 9 skip / 0 fail**（619 / 88，517s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66） |
| server | `… test test/server --timeout 300000` | 291 pass / 1 todo / 7 fail（exit 1） | 288 pass / 1 todo / 10 fail |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp` | **2020 pass / 278 fail / 3 errors**（2298 / 214） | 1913 pass / 278 fail / 3 errors（2193 / 200） |
| desktop | `… test --timeout 300000`（`packages/desktop`） | 241 pass / 0 fail | 241 pass / 0 fail |

**逐条失败名比对**：app **无新增失败**（基线 2 条 model pickers 在本分支通过）；server 与 §32 相同。

**M10-D 逐条**：

| 条目 | 状态 | 红 → 绿 |
|---|---|---|
| D-3 骨架屏与 loading | DONE | 红 17 tests → 3 pass / 14 fail / 3 errors（exit 1）→ 绿 145 pass / 0 fail；dock 骨架屏、切换指示、拒绝原因提示、卡片处置/签收 `aria-busy` |
| D-5 子会话恢复失败 | DONE（经授权改 `pages/make/index.tsx`） | `failed` 唯一消费点在该页；新增 `createChildRestoreFailures`（记录 + 单飞重试）+ 持久错误提示与重试；**页面接线无自动化测试**（仅 typecheck + 复核） |
| D-7 失败原因可见 | DONE | `planOf` → `planMutationOf`（返回 `{ok, plan, reason}`）+ `planNeedsOperator`；折叠态 waiting / autoContinue / needs-operator chip；R-105 部分完成、R-102 会话级补齐 |
| D-9 可靠性 | DONE（客户端） | 红 2 pass / 10 fail / 2 errors → 绿 27 pass / 0 fail；`./octoapp/context ./octoapp/utils` 395 pass / 0 fail。**服务端不支持 `Last-Event-ID`**（`global.ts:22-29` `id: undefined`，`server.connected` 无 `resumed`）→ 需后端配合，未做 |

**M10-J-2 分项复测（同机同数据集，合成历史 10k=60,003 / 50k=300,003 events，stub provider，load 3.6–7.7）**：

| 分项 | 结果 |
|---|---|
| runtime 启动 | 空 home p50 1,556ms / 50k 历史 p50 1,557ms；RSS ≈399 vs ≈400MB（各 10 样本，exit 0）→ **启动不随历史变重** |
| 历史投影 | 冷全量 10k 91/302ms、50k 427/1,308ms；读全量消息 119/153、544/660ms；读首页 50 条 14–18ms；增量 2ms（15 样本，exit 0） |
| 首屏（服务端数据就绪，非绘制） | 冷 10k 4,119/4,290ms、50k 5,111/5,227ms；热 ≈20ms（10 样本，exit 0）；**UI 绘制未执行** |
| 排队时间 | 第二条 prompt 的 `turn.started − enqueue` p50 565ms / p95 802ms（stub 每轮延迟 500ms）；入队接口本身 p50 4ms → 排队由在飞 turn 决定 |
| 首 Token（stub ≠ 真实 provider） | 热 10k p50 67ms、50k 59ms；**冷首轮 10k ≈4.7s、50k ≈7.9s（p95 8.4s，n=5）→ 十秒级卡顿的可解释来源** |
| 既有脚本复测 | `benchmark-recovery` 50k resume 1,135ms / RSS ≈562MB；`measure-runtime` 中位 1,674ms；prompt 拆解 64/76ms；IPC submit+wait 62/100；`benchmark-ab` dsh prompt 88/152、firstToken 85/134（均 exit 0） |

**R-92 / R-93 / R-94 结论建议**（未改账本，文字见 `m10/M10-J-2.md` §6）：R-92 不变（resume 1,135ms 达标、RSS 562MB 仍超 480MB 约 17%，补充「启动本身不随历史变重」）；R-93 不变；**R-94 建议修订表述**——「每次 runtime 启动越来越重」本轮未证实，实测随历史变重的是 resume / 投影 / 冷首屏 / 冷首轮；8h soak 1.63GB 未复测。

**新发现并修复的缺陷（迁移会话重启后不可用）**：`migrateSessionToDsh` 迁移的会话**重启 runtime 后发一轮**报
`stored log is corrupt: SessionFormatError: system/message requires a protected first surface head`
（连续 3 次「重启→发轮」= `[ok, 坏, 坏]`；产品会话 `[ok, ok, ok]`；不重启连续 15 轮全成功）。
根因：本分支迁移器写的首个 surface 事件是 user/assistant message，从无 `system/message`；DSH 规则
（`session-format-v3-to-v4/src/relationships.ts:124-146`）要求首个 surface 事件必须是 `system/message`（protected head），
该校验只在**读**路径生效（`format.ts:467`），活体追加不校验 → 第 2 次重启读日志即失败。
修复：`packages/octo-runtime/index.js` 在首个 turn 的 `step/start` 后、任何 user 消息前写入一条空 `system/message` 占住 node 0。
证据：新测试红（1 pass / 2 fail）→ 绿（3 pass，exit 0），相邻 4 套件全绿；J-2 脚本 10k restart-check 由 `[ok,坏,坏]` 变 `[ok,ok,ok]`。
**注意：已迁移的旧会话不会自愈**，需 `--rollback` + 重迁（`migrateSessions` 会跳过 migrated）。

**集成阶段（lead）修复的两处测试基础设施问题**：
1. `test/runtime/migrate-restart.integration.test.ts` 在 `beforeAll` 写 `OPENCODE_RUNTIME_*` 且不还原 → 污染同进程后续文件
   （`routes.test.ts > surfaces a clear error when the switch is on but unconfigured` 失败；全量 609 pass / 1 fail）→ 加快照还原后 **610 pass / 0 fail**。
   **这是本轮第二次出现同类问题**（第一次是 M10-0-1 的两个删除保护注入测试）。
2. app 套件级 JSX 变换缓存（R-118）在本轮**实际造成回归**：`global-sdk.m10.test.ts` / `sync-reconnect.m10.test.ts`（及上一轮的
   `sync-load-error.m10.test.ts`）直接 import `.tsx` provider 模块而未注册 Solid 变换，缓存了错误变换的模块，
   导致同进程后续的 `studio-prompt-expansion-preview.test.tsx` 6 条全部失败（全量 283 fail）。
   修复：把三组纯函数抽到 `.ts` 模块（`context/event-stream.ts`、`context/reconnect-resync.ts`、`context/session-load-error.ts`），
   provider 改为 import + `export *` 保持 API，测试只 import `.ts` → 全量回到 **278 fail（与基线同）**。

**未在本轮执行**：8h soak、真实 provider TTFT、UI 首屏绘制、dev 侧 A/B、真实脱敏会话复核（M10-J-3 需授权）、DSH 0.3 上的 AT 重跑。

## 34. 第十五轮 M10 第五批：M10-C（非去重条目）+ R-137 重迁入口 + R-138 服务端 Last-Event-ID（2026-12-18）

环境同 §30–§33。

| 项目 | 命令 | 本分支 | 干净基线 `02bd77c9c` |
|---|---|---|---|
| typecheck | `bun typecheck`（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **629 pass / 9 skip / 0 fail**（638 / 91，516s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66） |
| server | `… test test/server --timeout 300000` | **306 pass / 1 todo / 7 fail**（exit 1） | 288 pass / 1 todo / 10 fail |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp` | **2034 pass / 278 fail / 3 errors**（2312 / 215） | 1913 pass / 278 fail / 3 errors（2193 / 200） |
| desktop | `… test --timeout 300000`（`packages/desktop`） | 241 pass / 0 fail | 241 pass / 0 fail |

**逐条失败名比对**：app **无新增失败**（基线 2 条 model pickers 在本分支通过）；server 的 7 条失败与 §32–§33 相同（CORS ×2、UI fallback ×5，均为既有待裁决项）。

**逐条红→绿**：

| 条目 | 状态 | 红 → 绿 / 要点 |
|---|---|---|
| M10-C-5 审批/提问收敛 | DONE | 别名表实为**四处**（`approval.ts` / `tool-bridge.ts` / `octo-agent-tools` / `memory.ts` 显示映射）；分歧路径：规则 `[{webfetch:deny},{web_fetch:allow}]` 下宿主拒绝、插件不掩码 → 模型看得见必然被拒的工具。收敛为**单一事实源** `src/runtime/permission-alias.ts` + **单侧判定**（插件经新增 loopback `POST /runtime/tool/permission-mask` 转发宿主 deny）。红 2 pass / 4 fail（exit 1）→ 绿 6 pass / 0 fail；相邻 11 文件 89 pass / 0 fail；真实 DSH 动态作用域 5 pass / 0 fail；`bun typecheck` exit 0 |
| M10-C-2 能力矩阵与 UI 对齐 | DONE | `capability.ts` 7 项 unsupported 与路由行为核对**无漂移**（未改）；UI 侧 sharePreview / shell **可达且会发必 501 请求** → 改为解释限制（不再请求）；share/unshare 隐藏；summarize 解释限制；回退面板与重新生成 tooltip 明示「仅影响显示层」；diff 为空改「当前无法获取变更」。红（模块缺失 0 pass / 1 fail）→ 绿 14 pass；相邻 app 31 / 43 pass；opencode 9 / 18 pass；typecheck 双包 exit 0。**注**：diff 文案落在已下线 legacy 页（不可达，R-145）；判定依赖 `slug: dsh-` 前缀（R-144） |
| M10-C-6 能力探测语义 | DONE | `/capabilities`（实际 `:528-538`）**追加** `exposed` / `exposedDeclared`（`exposed[k] = 探针[k] && 宿主声明`；未声明 = 全 false）；8 个旧字段键/值/语义不变。红 1 pass / 6 fail → 绿 7 pass / 0 fail；相邻 25 pass / 0 fail；真实 DSH 集成 1 pass。**宿主声明注入在 `service.ts:868-883` 越界未做**（R-143，fail-closed 无回归） |
| M10-C-3 不可达能力接线 | 部分（分析 + 一处缺陷修复） | 四项均存在、均无生产调用方、代码全保留：MCP OAuth **不接线**（待裁决）、preset 漂移**建议接线但越界**（R-147）、cwd 切换**不接线**（DSH `set()` 不校验工作区边界，待裁决）、会话搜索**明确不做**（base `openAt: never` + 权限口径未定）——但**发现并修复真缺陷**：该路由漏传 `signal`，DSH 首句 `signal.throwIfAborted()` → **必 500**，已先红后绿 |
| M10-C-1 组合缺口 | **推迟到 G3 之后** | 事实复核成立（profile 只挂 base+sdk-app；`session.summarize: unsupported`、`session.diff: overlay-empty`）；实施会与 M10-B-2 的 profile 改动（D-17）撞同一批行，且 0.3 下这四个插件的 id/投影未核验。见 `m10/M10-C-1.md` |
| R-137 重迁入口 | DONE | `--remigrate [--session <id>] [--all --yes] [--force]`：只读检查 → 决策（健康会话跳过；DSH 侧有 in-tree 没有的消息则整批拒绝）→ 备份 → 回滚 → 重迁 → **读回日志验证 protected head**；任何失败回滚到干净「未迁移」态。红 1 pass / 5 fail → 绿 6 pass / 0 fail（51 expect）；相邻 migrate-cli 3/0、migration 4/0、migrate-restart 3/0 |
| R-138 服务端 `Last-Event-ID` | DONE | 新增 `src/server/event-buffer.ts`（有界环形缓冲 2000 条 / 8MiB / 单条 1MiB 超限记墓碑；id=`<epoch>:<seq>`）；两套后端（Hono + Effect HttpApi）都接线；`server.connected.resumed=true`；epoch 不符/游标非法/超前/已淘汰/含墓碑 → **零补发 + resumed:false**（不静默丢事件）。红 8 pass / 7 fail → 绿 15 pass / 0 fail；相邻 33 pass / 0 fail；全量 `test/server` 306 pass / 7 fail（与既有失败集合一致）。**未恢复 `event-replay.ts`**（R-71），关系已写明 |

**未在本轮执行**：8h soak、真实 provider、浏览器跨源与桌面端真实断网 e2e、DSH 0.3 上的 AT 重跑、M10-C-1、M10-C-4（G3 之后）、M10-E…H。

## 35. 第十五轮 M10 第六批：CORS 补头、preset 漂移接线、SDK 重新生成、AT-05/AT-08 覆盖（2026-12-18）

环境同 §30–§34。

| 项目 | 命令 | 本分支 | 干净基线 `02bd77c9c` |
|---|---|---|---|
| typecheck | `bun typecheck`（opencode / app / desktop / sdk-js） | exit 0 / 0 / 0 / 0 | — |
| runtime（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime --timeout 300000` | **636 pass / 9 skip / 0 fail**（645 / 93，514s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66） |
| server | `… test test/server --timeout 300000` | **314 pass / 1 todo / 5 fail**（exit 1） | 288 pass / 1 todo / 10 fail |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp` | **2041 pass / 278 fail / 3 errors**（2319 / 216） | 1913 pass / 278 fail / 3 errors（2193 / 200） |
| desktop | `… test --timeout 300000`（`packages/desktop`） | 241 pass / 0 fail | 241 pass / 0 fail |

**逐条失败名比对**：app **无新增失败**（基线 2 条 model pickers 在本分支通过）；**`test/server` 只剩 5 条 UI fallback 既有失败**（CORS ×2 本批清零）。

**逐条红→绿**：

| 条目 | 状态 | 红 → 绿 / 要点 |
|---|---|---|
| R-131 / R-142 CORS 补头 | DONE | 两栈静态 allowHeaders 追加 `Last-Event-ID` / `x-opencode-workspace` / `x-opencode-idempotency-key`（逐字同序）；两条陈旧 CORS 断言改为共享 `assertStaticAllowList`（精确 `toBe(完整静态列表)` + 4 个 SDK 头逐个 `toContain` + 不含 `*` + 未白名单头不得回显）。红 2 pass / 3 fail → 绿 5 pass / 0 fail（37 expect）；`test/server` CORS 失败清零。**新发现 R-150**：legacy Hono 栈的实例白名单不参与预检（根 `CorsMiddleware` 短路并回显任意头） |
| R-147 preset 漂移接线 | DONE | 新增只读 `GET /experimental/runtime/preset-drift`（两栈同语义；沿用 M10-0-4 守卫；不拉起 DSH 进程，无存活 runtime 回 `{started:false,drift:null}`；控制面失败回固定文案 502，不回显 URL/token）；`control.tasks()` 删除（零调用方，实测 404）。红 0 pass / 4 fail → 绿 4 pass / 0 fail；真实 DSH 集成 3 pass / 0 fail |
| R-117 SDK 重新生成 | DONE | `./packages/sdk/js/script/build.ts` exit 0；`types.gen.ts`（+174/-93）+ `sdk.gen.ts`（+8/-4）：新增三类 `Runtime*Error` 与 prompt 200 的 `reused?`（预期）；`Event`/`GlobalEvent.payload` 80 个联合成员**仅顺序变化**（集合一致）；SDK / opencode / app typecheck 全 0；`httpapi-bridge` 25 pass / 0 fail |
| AT-05 重复 chunk | **发现真缺陷并修复** | `part.delta` 无帧级去重，同一帧重复到达会把文本追加两次（红：deltas 收到 `["hello ","world","world"]`）→ 按 `(attemptId, revision, index)` 去重（两字段皆为数字才去重；per-session 有界集合 5000→2500，已登记 `perSession` 释放）→ 绿 4 pass / 0 fail；相邻 23 + 40 pass / 0 fail。**注意**：改了 `m10-0-8` 的 `chunk()` 夹具使其与真实帧一致（`revision` 逐帧递增、`index` attempt 内递增），**断言一字未动** |
| AT-08 组合场景 | 部分（续页 BLOCKED） | 新增 `plan-runtime.at08.test.ts`（只 import `.ts`）：默认 1700 条（主 1020 + 未加载子会话 680）读全/切换/筛选/重连 4 条全绿；**续页红**（Expected 1700 / Received 1000）→ `mergePlanList` 的 1000 上界在**已见集合**上取前 1000 并丢最旧，仅 `load` 截断与 `loadMore` 走它 → 1600 < 总数 ≤ 10000 时 AT-08 成立，**>10000 或游标不前进时「继续加载」永远到不了第 1001 条且 UI 无提示**；两条判据用例已用 `test.failing` 钉住（非 skip、断言未改），整目录 99 pass / 0 fail |
| `UI_PARITY.md` 实机验收 | **BLOCKED（环境）** | 本会话无 GUI、无浏览器自动化（`agent-browser` / playwright / puppeteer 均未安装）→ 全部「实测」栏维持未执行；已具备的替代证据：app 全量无新增失败、app typecheck 0、desktop 241/0 |

**未在本轮执行**：8h soak、真实 provider、浏览器跨源与桌面端真实断网 e2e、DSH 0.3 上的 AT 重跑、M10-C-1/C-4、M10-E…H。

## 36. 第十五轮 M10 第七批：8 小时 soak 启动 + 待裁决决策点汇总（2026-12-18）

**本批不跑其他重负载**（避免污染 soak 的内存曲线），因此**未重跑** runtime / server / app / desktop 套件；
本批代码改动为**零**（仅文档）。

### M10-J-2：8 小时 soak（进行中）

| 项 | 内容 |
| --- | --- |
| 驱动 | `packages/opencode` 内 `measure-runtime.ts --soak-minutes 480`（隔离 `dshHome`/workspace/stub provider，不读写真实用户数据） |
| 命令 | `OCTO_DSH_BIN=$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js OCTO_NODE_BIN=$PWD/../../.tmp/node24 <bun 1.3.13 固定二进制> run script/measure-runtime.ts --soak-minutes 480` |
| 监控 | `SOAK_PATTERN='^<bun 1.3.13 绝对路径> run script/measure-runtime.ts' DSH_PATTERN='dsh/lib/bin.js --profile octo-measure' script/soak-monitor.sh sample 1 /tmp/soak-m10-r7c`（vmmap physical footprint + ps RSS 双曲线）。**两次修正**：① 首次监控命中 `bash -c` 包装进程（host 恒为 1121K，会使 R-56 判据 1 失真）→ 锚定 bun 进程；② 第二次按全局最大 RSS 命中了**打包验证遗留的桌面 app 的 DSH 子进程**（`packages/desktop/runtime/... --profile octo-08f52eec`，已运行约 4.5 小时），会污染 R-56 判据 2 → 改为只匹配本 soak 的 profile。**最终产物 `/tmp/soak-m10-r7c*`**（host 320–361 MB、DSH 294–501 MB） |
| 判据 | `script/soak-acceptance.mjs --footprint /tmp/soak-m10-r7c-footprint.tsv --required-hours 7`（R-56：末小时中位 ≤ 首小时中位 ×1.2；DSH 峰值 ≤ 中位 ×1.25） |
| 启动前冒烟 | `--soak-minutes 2`：**2211 turn / 0 失败 / 14 重启 / 峰值 RSS 574,240 KB**，exit 0；`START_LATENCY_MS median 1473` |
| 状态 | **已启动（2026-12-18 12:47Z）**，预计约 8 小时；完成前不做结论 |

**soak 期间的纪律**：不跑全量测试、不做打包；结论须等 `soak-acceptance.mjs` 的退出码（0 CLOSE / 1 DOWNGRADE / 2 INSUFFICIENT）。

**判据脚本的三个前提（本轮读码核验，缺一会被误判）**：
1. **必须传 `--log`**：脚本除内存判据外还要求日志健康（至少一条 `SOAK {…}` 汇总、`turns > 0`、`failures === 0`、无 `MEASURE_FAILED` 行、`restarts > 0`），
   不传 `--log` 时 `logHealthy=false` → **无论内存曲线如何都判 DOWNGRADE**。本轮日志：`/tmp/soak-m10-r7.log`。
2. **采样值必须是 MB**：脚本用 `String(v).replace(/[^0-9.]/g,"")` 解析，**`1121K` 会被当成 1121 MB**。
   首次监控正是因此被弃用；当前文件 `/tmp/soak-m10-r7c-footprint.tsv` 已校验：**全部为 `M` 后缀、每行 7 列**。
3. **小时桶需 ≥50 分钟覆盖**：60s 采样 × 8h → 8 个桶、7 个完整小时，满足 `--required-hours 7`。

**判据管线预演（2026-12-18，soak 第 21 分钟）**：提前跑了一次结论命令，验证「解析 → 分桶 → 日志健康」全链路可用：
`samples=13`、`completeHours=0` → `verdict=INSUFFICIENT`（exit 2，符合预期）；`log.reason="no SOAK summary in log"`
（`SOAK {…}` 汇总只在结束时输出，**因此绝不能中途 kill soak，否则日志健康判据必然失败**）；
初步 `dshPeakGrowthRatio=1.322`（13 个 pid 各 1 个样本，**样本量不足，不作结论**）。

**关于采样频率的结论（实测后放弃快速采样器）**：曾尝试 5s 间隔的补充采样器（/tmp，未入库），实测
`vmmap --summary` 单进程耗时 **0.75–0.82 s** → 2–5s 间隔会给 DSH 子进程带来 25–40% 的采样占空比，
可能扰动 soak 的 turn/失败计数（进而影响 `logHealthy`）。而 R-56 判据 2 比较的是**各 pid 峰值的分布**（max vs 中位），
60s 采样在 8 小时内已能提供约 450 个 pid 样本，足以稳定该分布；DSH 子进程寿命约 8s，**每个 pid 拿到 1 个样本是预期行为**。
故**保留 60s 监控，不再加快速采样器**（已删除该临时脚本）。

**④ 判据前必须清洗采样文件（2026-12-18 第二十九批新增，实测发现）**：
监控偶尔会把自己的 `bash -c` 包装进程当成 DSH 子进程采样（包装进程的命令行里含有 DSH pattern），
该行单位是 **`1121K`**，而判据脚本用 `replace(/[^0-9.]/g,"")` 解析 → **会被读成 1121 MB**，凭空造出一个 per-pid 峰值。
实测对比（第 46 分钟，39 个采样）：

| 输入 | `dshPeakGrowthRatio` | 备注 |
| --- | --- | --- |
| 原始 `/tmp/soak-m10-r7c-footprint.tsv` | **2.047**（max 1121 MB） | 假峰值，足以把 CLOSE 翻成 DOWNGRADE |
| 清洗后 `/tmp/soak-m10-r7c-clean.tsv` | **1.222**（≤1.25 ✓） | 38 行保留、1 行剔除 |

**结论命令（soak 结束后执行）**：
```bash
cd packages/opencode
# ① 先清洗：剔除非 MB 单位 / 非法 pid 的行（确定性过滤，不改判据本身）
node script/soak-footprint-clean.mjs /tmp/soak-m10-r7c-footprint.tsv /tmp/soak-m10-r7c-clean.tsv
# ② 再跑判据（必须带 --log）
node script/soak-acceptance.mjs --footprint /tmp/soak-m10-r7c-clean.tsv \
  --log /tmp/soak-m10-r7.log --required-hours 7
# 退出码：0 CLOSE / 1 DOWNGRADE / 2 INSUFFICIENT；随后按实测更新 R-56 / R-94 与本节
```

### 待裁决决策点汇总

新增 `m10/DECISIONS_PENDING.md`：把六批累积的决策点按阻塞程度分为 A（阻塞级，D-12）、B（影响 G1）、
C（影响后续阶段）、D（最小答复集 5 条）、E（本批状态）。**均未实现，仅登记**。


## 37. 第三十二批修复后的**分项复跑**（2026-12-18，soak 期间；全量 runtime 不跑）

近几批改了 `adapter.ts` / `events.ts` / `routes/instance/index.ts`（R-150、R-152）、`pages/make/index.tsx` /
`plan-runtime.ts` / `session-task-plan.tsx` / `entry.tsx` / i18n（R-151③、AT-18、R-154）、`preview-server.ts`（R-154）。
**能轻量复跑的都复跑了**（含 app 全量，44.9s、不拉起 DSH）；只有全量 `test/runtime` 会拉起真实 DSH，**soak 期间不跑**、留到 soak 后刷新。

| 项目 | 本次结果 | 退出码 | 说明 |
| --- | --- | --- | --- |
| `test/server` 全量 | **316 pass / 1 todo / 5 fail**（322 用例 / 54 文件，124.6s） | 1 | 5 条失败**仍是既有 UI fallback ×5**（D17 待裁决），**无新增失败**；pass 由 314 → 316 = 本轮新增的 2 条 CORS origin 用例 |
| `packages/desktop` 全量 | **243 pass / 0 fail**（24 文件 / 621 expect） | 0 | 含新增 `preview-cors.test.ts`（2 条） |
| `packages/app` agent-task-center 目录 | 100 pass / 0 fail（14 文件 / 995 expect） | 0 | 含新增「上界丢弃必须可回报」用例；两条 `test.failing` 仍如实记录为未满足 |
| `packages/opencode` 定向套件 | 24 pass / 0 fail（AT-05 / D-AT05-1 / m10-0-8 / events / m8-b10-event-order） | 0 | 事件与去重相关 |
| `packages/opencode` adapter 关联套件 | **13 pass / 1 skip / 0 fail**（`approval-adapter` + `repro-evidence`，14 用例） | 0 | **skip 是 `runtime adapter approvals (P0-06) > answers DSH approval/request with the product decision`**（需要真实 DSH，本次未设 DSH 环境变量 → **不算通过**，待 soak 后随全量 runtime 重跑） |
| `packages/opencode` / `packages/app` / `packages/desktop` typecheck | 全通过 | 0 | — |
| `test/runtime`（真实 DSH） | **636 pass / 9 skip / 0 fail**（**未重跑**，沿用第六批） | — | soak 结束后重跑并刷新本行 |
| `packages/app` 全量 `./octoapp` | **2044 pass / 278 fail / 3 errors**（2322 用例 / 217 文件，44.9s） | 1 | **失败数与基线一致（278），无新增失败**；pass 2041 → 2044 = 新增 3 条用例（`opencode-host` 2 + plan-runtime「上界丢弃必须可回报」1） |


## 37. 第十五轮 M10 第一百零八批：8 小时 soak 终判（2026-12-18）

- 命令（`packages/opencode`）：
  `{ cat /tmp/soak-m10-r7c-footprint.tsv; tail -n +2 /tmp/soak-m10-r7e-footprint.tsv; } > /tmp/soak-m10-r7-all.tsv`
  → `node script/soak-footprint-clean.mjs … /tmp/soak-m10-r7-all-clean.tsv`
  → `node script/soak-acceptance.mjs --footprint /tmp/soak-m10-r7-all-clean.tsv --log /tmp/soak-m10-r7.log --required-hours 7`
- soak 正常结束：`SOAK {"minutes":480,"turns":210150,"failures":0,"restarts":1401,"peakRssKb":1735840}`
- 判据：**`samples 444 | completeHours 8 | peakRatio 1.688 | verdict DOWNGRADE`（exit 1）**
  - 判据 1（host 小时中位 ≤ 首小时 ×1.2）：**×1.004 ✅**
  - 判据 2（DSH 各 pid 峰值 ≤ 中位 ×1.25）：**1.688 ❌**
  - 判据 3（日志健康）：turns 210,150 / failures 0 / restarts 1,401 ✅
- DSH 小时中位 584.1 → 1433.6 MB（×2.454，+106 MB/小时、+4.04 MB/千 turn）；宿主 362.9 → 364.5 MB（持平）
- 监控中途更换（§8.9）与单位解析修复（§8.10）见 `m10/M10-J-2.md`；**本批未重跑任何测试套件**（四组口径数字不变）


## 38. 第十五轮 M10 第一百一十二批：soak 后刷新 runtime / app 口径（2026-12-18）

soak 结束后按既定顺序重跑（**替代 §36 中「未重跑」的 runtime 行**）：

| 套件 | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| `test/runtime`（真实 DSH） | `OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000` | **639 pass / 9 skip / 0 fail**（648 用例 / 94 文件，514.5s） | 0 |
| `packages/app` 全量 `./octoapp` | `bun test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000` | **2044 pass / 278 fail / 3 errors**（2322 用例 / 217 文件，45.1s） | 1 |

- runtime：此前记录 **636 / 9 / 0（645 / 93）** → 本批 **639 / 9 / 0（648 / 94）**，**0 fail**；
- app：数字与此前**完全一致**（失败数仍为基线 278，无新增失败）；
- server / desktop 本批**未重跑**（沿用 §35/§36 口径）；typecheck 未重跑（本批无 TS 改动，仅脚本）。


## 39. 第十五轮 M10 第一百一十八批：DSH 0.3 升级 spike（双版本全量，2026-12-19）

授权：用户裁决 **D-12=①、D-12-1=①**。环境：`.tmp/dsh03/dsh` = **0.3.0-rc.2**（node v24.22.3）；对照 `.tmp/dsh` = 0.2.2-rc.5。

| 套件 | 命令（`packages/opencode`） | 结果 | 退出码 |
| --- | --- | --- | --- |
| `test/runtime`（真实 DSH **0.3.0-rc.2**） | `OCTO_DSH_BIN=<0.3 bin> OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000` | **640 pass / 9 skip / 0 fail**（649 用例 / 94 文件，706.4s） | 0 |
| `test/runtime`（真实 DSH **0.2.2-rc.5** 回归） | 同上，bin 指向 `.tmp/dsh` | **640 pass / 9 skip / 0 fail**（649 / 94，518.1s） | 0 |
| `packages/desktop` 全量 | `bun test --timeout 300000` | **271 pass / 0 fail**（27 文件 / 664 expect，48.3s） | 0 |

- **首轮 spike（未适配前）**：0.3 上 **630 pass / 9 skip / 10 fail** → 10 条全部定位并修复
  （`tools.definitions`→`getAll` ×4、imageRequestTarget 字段、model catalog ×2、service.integration ×3）；
- `bun typecheck`（packages/opencode）exit 0；`packages/desktop` typecheck exit 0；
- **本批未重跑**：`test/server`、`packages/app`（沿用 §38 口径）；**AT 清单逐项勾选未做**（D9 要求 M10-0/M10-A 的 AT 在 0.3 上重跑）；
- 详见 `m10/M10-B-3_spike-result.md`（含 settings-controller 未激活的探针证据与自投影兜底）。


## 40. 第十五轮 M10 第一百一十九批：**DSH 模式** server 基线（首次测量，2026-12-19）

**背景**：账本此前记录的 `test/server` **316 pass / 1 todo / 5 fail** 是 **in-tree 口径**（未设 `OPENCODE_RUNTIME=dsh`）。
本次升级收口需要 DSH 模式下的真实数字，结果发现**该口径此前从未测过**（证据缺口）。

| 配置 | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| **0.2.2-rc.5 + DSH 模式** | `OCTO_DSH_BIN=<0.2.2 bin> OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/server --timeout 300000` | **310 pass / 1 todo / 11 fail**（322 用例 / 54 文件，77.3s） | 1 |
| **0.3.0-rc.2 + DSH 模式** | 同上，bin 指向 `.tmp/dsh03` | **310 pass / 1 todo / 11 fail**（322 / 54，91.0s） | 1 |
| 对照：**in-tree**（不设 `OPENCODE_RUNTIME`） | `bun test test/server/httpapi-bridge.test.ts` | 25 pass / 0 fail（该文件） | 0 |

⇒ **升级没有引入 server 回归**（两个版本 DSH 模式数字**完全一致**）；11 条失败是**既有缺陷**，
其中 5 条是已知的 `HttpApi UI fallback`，**另 6 条是本次新发现的 DSH 模式产品缺口**：

1. `experimental HttpApi > serves global session list through Hono bridge`
2. `experimental HttpApi > paginates with composite cursor when sessions share the same timestamp`
3. `session HttpApi > serves lifecycle mutation routes through Hono bridge`
4. `session HttpApi > persists selected workspace id when creating a session`
5. `HttpApi server > Studio board routes, creation retry keys and revisions work on both HTTP stacks`
6. `HttpApi SDK > matches generated SDK prompt streaming through fake LLM across backends`

**根因（已定位第 5 条）**：`httpapi/handlers/session.ts:341-350` 在 `runtimeEnabled()` 时走
`createRuntimeSession({ directory, title, agent })`——**丢弃 `studio_mode` / `studio_creation_id`**
（`Session.create` 的对应分支 `src/session/session.ts:729-742` 才有幂等 id + studio_mode 落库），
因此 Studio 画布在 DSH 模式下**既丢模式也丢创建幂等键**；同文件的 legacy 路由有相同分支（探针：两处 `svc.create`/`Session.create` 在 DSH 模式下均未触发）。
其余 5 条待逐条定位。

**风险登记**：新增 **R-165**（DSH 模式 server 缺口，含 Studio 画布丢模式/幂等）。
**口径变更**：账本的 `test/server` 数字自本节起以 **DSH 模式**为准（310 / 1 / 11），in-tree 口径（316 / 1 / 5）保留为对照。


## 41. 第十五轮 M10 第一百二十一批：`packages/app` 在 0.3 环境下复跑（2026-12-19）

| 套件 | 命令（`packages/app`） | 结果 | 退出码 |
| --- | --- | --- | --- |
| `packages/app` 全量 `./octoapp`（**0.3.0-rc.2 环境**） | `OCTO_DSH_BIN=<0.3 bin> OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh bun test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000` | **2044 pass / 278 fail / 3 errors**（2322 用例 / 217 文件，45.5s） | 1 |

- 与 0.2.2 口径（**2044 / 278 / 3**）**完全一致**，无新增失败；
- 说明：`packages/app` 的用例**不启动 DSH**（UI 层），因此该复跑只证明「0.3 环境变量不引入回归」，
  **不能替代真实 provider 与桌面端用户路径验收**；
- 至此 **G3 剩余项**收窄为：① **AT 清单（D9）逐项在 0.3 上重跑**；② **0.3 打包验证**（`--dir` + `verify-packaged-runtime`）；
  ③ `dsh-api-settings-controller` 未激活的处置（当前自投影兜底）。


## 42. 第十五轮 M10 第一百二十三批：**0.3 打包验证**（AT-13，2026-12-19）

| 步骤 | 命令（`packages/desktop`） | 结果 | 退出码 |
| --- | --- | --- | --- |
| staging | `OCTO_DSH_SOURCE=<.tmp/dsh03/dsh/node_modules> OCTO_DSH_VERSION=0.3.0-rc.2 OCTO_NODE_BIN=<.tmp/node24> bun scripts/stage-runtime-resources.ts` | `staged Node 24.22.3 + 7 plugins`，manifest 写入 `dsh.version = 0.3.0-rc.2` | 0 |
| 资源校验 | `bun scripts/verify-runtime-resources.ts` | `verify-runtime-resources: ok` | 0 |
| 打包 | `OCTO_CHANNEL=dev CSC_IDENTITY_AUTO_DISCOVERY=false bun x electron-builder --config electron-builder.config.ts --dir --publish never` | DSH/Node runtime 已拷入 `.app`；ad-hoc 签名、**跳过公证**（符合不签名/不发布约束） | 0 |
| 随包运行时校验 | `node scripts/verify-packaged-runtime.mjs --app "dist/mac-arm64/Octo Agent Dev.app"` | `PACKAGED_RUNTIME {node 24.22.3, dsh 0.3.0-rc.2, healthOk true, usesPackagedNode true, rejectsMissingToken true, packagedDshVersion 0.3.0-rc.2, dshVersionMatches true, ok true}` | 0 |

- 随包 `runtime-plugins` **7 个**：`octo-agent-persona` / `octo-agent-presets` / `octo-agent-tools` /
  `octo-mcp-bridge` / `octo-model-bridge` / `octo-runtime` / `octo-tool-bridge`；**不含 `octo-task-bridge`** ✅
- **状态变更**：`packages/desktop/runtime/`（**gitignored**）现在暂存的是 **DSH 0.3.0-rc.2**——
  后续任何 `package:dev` 都会打出 **0.3** 的包（与 D1「升级必做」一致）。
- **未做**：首次启动 / 首条消息 / 模型切换 / 长会话恢复 / 持续运行的**实机 GUI 验收**（本环境无 GUI）；
  **0.3 的 DMG 未重打**（`dist/OctoAgent-dev-unsigned.dmg` 是 **0.2.2** 产物；标准 electron-builder DMG 路径受 R-58 阻塞，
  hdiutil 兜底可用）。


## 43. 第十五轮 M10 第一百三十五～一百三十七批：**整合后全量重跑**（2026-12-19）

三个工作流（`sec-win` 桌面窗口安全 / `sec-ipc` IPC 安全 / `c1-impl` M10-C-1）落地后，lead 在**整合后的工作树**上
**串行重跑全部套件**（避免并发导致抖动）：

| 套件 | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| `test/runtime`（真实 DSH **0.3.0-rc.2**） | `OCTO_DSH_BIN=<0.3 bin> OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000` | **643 pass / 9 skip / 0 fail**（652 用例 / 94 文件，700.1s） | 0 |
| `test/runtime`（真实 DSH **0.2.2-rc.5**） | 同上，bin 指向 `.tmp/dsh` | **643 pass / 9 skip / 0 fail**（652 / 94） | 0 |
| `packages/desktop` 全量 | `bun test --timeout 300000` | **320 pass / 0 fail**（31 文件 / 798 expect） | 0 |
| `packages/app` 全量 `./octoapp` | `bun test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000` | **2054 pass / 278 fail / 3 errors**（2332 / 219） | 1 |

- typecheck：`packages/opencode` / `packages/app` / `packages/desktop` **全部 exit 0**；
- **app 的 fail（278）与 errors（3）与基线一致**；pass 2044 → 2054 = `sec-win` +5（预览沙箱）+ `c1-impl` +5（runtime-composition）；
- runtime 640 → **643** = M10-C-1 新增用例（投影/导出/workspace-changes 集成断言 + profile 0.3 用例）；
- **口径**：子代理 `c1-impl` 报的 app 2049 是**未含 `sec-win` 改动**时测得；整合后以本节 **2054** 为准。
  `c1-impl` 最后一次 0.2.2 复跑曾出现 1 次 `M10-A-1 … queued, never dropped` 超时失败（35.1s，贴近超时），
  **本节两次整合重跑均 643/9/0**，判为负载抖动（如实记录）。
- **本批未重跑**：`test/server`（沿用 §40 的 DSH 模式 310 / 1 / 11，两版本一致）。
