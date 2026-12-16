# DeepSeek Harness 第九轮代码评审结论与修改意见

- 日期：2026-12-16
- 仓库：`MyHeavenDyf/UXAI`
- 分支：`exp/harness-base-switch`
- 评审 HEAD：`3fe9b16d44efabd8bc9b55c39795d36c81282b35`（`feat(schedule): 移植 dev 日程后端/UI；R-56 按 recovery 25k/50k 收敛为低`）
- 对比基线：`dev`（merge-base `aab55d6d88e9ed2ba8537ca394c9fbf941b05c84`）
- 评审范围：**全分支**（非增量）——169 commits / 304 files / +73,869 / -918 行
- 与 `origin/dev` 的关系：ahead 169 / behind 44
- 评审方式：分 8 个方向并行只读评审 + 主审复核；未运行任何构建、测试或打包脚本
- 二轮复核：2026-12-16 由第二位评审者对照代码逐条核实 9 个 P0 与 5 条 P1（P1-22/25/27/29/38），全部属实、无误报；对 4 个条目的严重度前提作了补充说明，见各条目中的「复核补充」与第五节"二轮复核补充"
- **评审结论：工程完成度高，但核心正确性链条存在 9 个 P0 级缺陷，其中 4 个直接导致用户看到错误界面或数据被越权访问；另有大量"文档/测试声称已验证、实际未验证"的名实不符。不建议在 P0 修复前合入或发布。**

> 说明：分支内部文档中的"第九轮 / 第十轮"（D-101～D-115）指的是**开发修复轮次**，与本评审报告所属的**评审轮次编号**无关。本报告为 `docs/review/` 评审系列的第九轮。
>
> 版本说明：本报告评审 HEAD 为 `3fe9b16d4`。二轮复核时分支已前进到 `72f2e4efc`（仅改动前端 `session-task-plan.tsx` / `make/index.tsx` 与文档），经核对该提交不影响任何 P0 结论，对 P1-32 的影响见 3.6 节的复核补充。

---

## 一、结论摘要

分支的工程完成度值得肯定：任务状态机、幂等提交、attempt fencing、fail-closed 审批、读模型分页、双后端契约等都有明确设计且配有测试，`packages/opencode` 类型检查通过。但本轮全量复查发现的问题集中在三个层面：

1. **安全闸门在 DSH 路径上被整体绕过**：工具桥丢弃 agent/provider 级工具可见性与 `ctx.ask` 权限闸门；Effect 后端新增的 runtime 路由组未声明鉴权中间件。两者都是 fail-open。
2. **用户可见的正确性缺陷**：助手消息 `time.created` 与其 user 行相同导致回复约半数不渲染；event-bridge 的流式状态键写入与读取不一致导致幽灵流式行永久残留；删除一个会话会停掉同目录全部 runtime。
3. **并发与数据完整性**：启动恢复全局扫描会抢跑其它 runtime 正在执行的步骤（fencing 形同虚设）；无 messageId 的 pending 回执永久锁死幂等键。

同时存在若干"证据不可信"问题：CI 发布流水线无法产出桌面产物且绕过新增门禁、真实 provider 委派验证脚本永远 `exit 0`、CI 完全不覆盖 DSH 运行时路径、soak 验收可对崩溃的 soak 判 CLOSE。相关文档（RELEASE_CHECKLIST / RISK_REGISTER / TEST_REPORT / FINAL_ACCEPTANCE）中据此得出的"通过 / 已关闭"结论需要撤回或降级。

### 1.1 修复优先级总表

| 优先级 | 数量 | 主题 |
| --- | --- | --- |
| P0 | 9 | 安全 fail-open ×2、用户可见错误 ×3、并发/数据完整性 ×2、资源泄漏 ×1、发布与证据 ×2（其中 1 项与并发重叠） |
| P1 | 约 35 | 并发与任务、流式与读模型、路由与双后端、安全、前端、构建与测试、移植漂移 |
| P2 | 约 40 | 死代码、恒真断言、遥测默认开启、文档与实现不一致 |

### 1.2 建议修复顺序

1. **先堵安全**：工具桥改用 `registry.tools()` + 真实 `ctx.ask`；runtime 路由组补 `Authorization` 中间件。
2. **再修用户可见的正确性**：`memory.ts` 的 `created` 严格递增、`event-bridge` 键统一、删除会话只停自己拥有的 runtime。
3. **并发与数据完整性**：恢复/续跑按归属过滤、claim/complete 加事务 CAS、pending 回执加超龄降级并映射为 409/202。
4. **资源与发布**：失败路径 kill 子进程、关机路径调 `stopRuntime`、CI 接入 stage+verify 并新增 DSH 集成 job。
5. **名实对齐**：删除或补齐 `event-replay` 与客户端遥测，修正文档中与实际不符的签收结论。

---

## 二、P0 缺陷详述

> 标注说明：**【已复核】** = 主审亲自读代码验证；**【部分复核】** = 二轮复核确认了其中一部分；**【未复核】** = 来自方向评审，结论可信但主审未逐行验证。

### P0-1 工具桥丢弃全部权限闸门，fail-open【已复核】

- **位置**：`packages/opencode/src/runtime/tool-bridge.ts:92`（`registry.all()`）、`:113`（`ask: () => Effect.void`）、`:22-30`（`DEFAULT_TOOL_ALLOWLIST`）
- **对照**：`packages/opencode/src/tool/registry.ts:285-288`（`all()` 原样返回 builtin+custom）与 `:309-360`（`tools({agent, providerID, modelID})` 做可见性过滤）

**问题**：两处叠加导致产品侧权限体系在 DSH 路径上整体失效。

1. 用 `ToolRegistry.all()` 而非 `tools({agent, providerID, modelID})`，agent 级 / provider 级工具可见性全部失效。`registry.ts:318-332` 明确把 `knowledge_search` / `insight_report_search` / `get_session_identity` 限定给 `octo_insight`（注释写明"避免泄漏到 make / studio / pattern"），`:312-313` 把 websearch 限定给 opencode provider 或 `OPENCODE_ENABLE_EXA`，`agent.ts:123-155` 的 defaults 中 `extract_document: "deny"`、`load_components_docs: "deny"`，以及 `agent.ts:533-725` 一批 `Permission.fromConfig({"*":"deny"})` 的子代理——在 DSH 下一律不生效。
2. 合成 ctx 的 `ask` 是空操作，而白名单里的 `websearch` 自身就靠 `ctx.ask({permission:"websearch", patterns:[query], always:["*"]})` 做闸门（`tool/websearch.ts:36-47`）。
3. `extract_document` 自身无 `ctx.ask`、不做 cwd 校验（`tool/extract_document.ts:380-420` 直接 `readFile(path)`），唯一闸门就是被丢掉的 agent 权限。

**失败场景**：任何 DSH 会话（含 `websearch: "deny"` 的 octo_ai / octo_make 系 agent 与 `{"*":"deny"}` 子代理）都能无审批地把任意查询打到外部 Exa——提示注入即可让模型把敏感文本当 query 外发；也可读取磁盘任意 `.txt/.md/.pdf/.docx/.xlsx/.pptx` 绝对路径并把正文灌进模型上下文。

**关键反证**：代码注释声称"DSH's approval pipeline is authoritative for bridged tools"，但分支自己的 `docs/goal/deepseek-harness-migration/RISK_REGISTER.md:48`（R-40）记录：真实 DSH 在 `workspace-write` 下 `bash` 写工作区与平台临时区**均不触发** `approval/request`（0 次），只有显式沙箱升级或 `plugin_manager` 类工具才走审批，而当前 profile 未挂载这些工具。因此不能依赖 DSH 侧兜底。

**复核补充（DSH 侧的权限映射插件不构成反证）**：DSH 侧另有一个把产品权限规则转成工具可见性的插件 `packages/octo-agent-tools/index.js`（调用 `ctx.tools.restrict(...)`），初稿未提及。经核对它不能缓解本条：

- 该插件在 `service.ts:415-419` 声明为 `mountOnly: true`，只作为 agent preset 的子插件挂载（`packages/octo-agent-presets/index.js:77-78`），因此**只约束经 `agent_preset` 委派的子 agent，不约束主交互会话**；主会话的桥接工具由 `packages/octo-tool-bridge/index.js:53` 的 `ctx.tools.register({ name, description, parameters, output, execute })` 注册，未声明任何审批要求。
- 即使对子 agent，`{"*":"deny"}` 且无 allow 规则的 agent 会命中 `index.js:81-84` 的"allowlist 为空则保持默认工具集"分支，限制被整体放弃——与下文失败场景中"`{"*":"deny"}` 子代理"的描述一致，且说明 DSH 侧这层缓解本身也是 fail-open。

**建议**：

1. `ctx.ask` 改为真实实现：按 `RuntimeSessionMap` 取该会话的 agent + session ruleset（`Permission.merge(agent.permission, session.permission ?? [])`）走 `Permission.ask`，或在 DSH 侧复用 `Approvals.request`。
2. 用 `registry.tools({agent, providerID, modelID})` 替代 `all()`；会话有映射 agent 时用映射 agent。
3. 白名单按 agent 收敛，把三个 insight 专属工具移出 `DEFAULT_TOOL_ALLOWLIST`。

### P0-2 Effect 后端 `/experimental/runtime/*` 完全免鉴权【已复核】

- **位置**：`packages/opencode/src/server/routes/instance/httpapi/groups/runtime.ts:30-61`（整组无 `.middleware(Authorization)`）
- **对照**：`groups/session.ts:565-567`、`groups/agent-tasks.ts:103-105` 等 20 个 instance 组均声明 `InstanceContextMiddleware` + `WorkspaceRoutingMiddleware` + `Authorization`
- **挂载点**：`packages/opencode/src/server/routes/instance/httpapi/api.ts:66`（`.addHttpApi(RuntimeApi)`，确认已生效）
- **鉴权机制**：`httpapi/server.ts:162-168` 仅 `provide` 了 `authorizationLayer` 服务实现，鉴权由各 group 显式声明中间件生效

**问题**：runtime 组是本分支新增的、唯一没有声明鉴权中间件的 instance 级 group（control / global / studio-global / v2 为 root 组）。当后端为 effect-httpapi（dev/beta/local 渠道默认开启，见 `packages/core/src/flag/flag.ts:94-96`）且配置了 `OPENCODE_SERVER_PASSWORD` 时，`/experimental/runtime/*` 全部免认证。

**失败场景**：任何能连到服务端口的一方可 `GET sessions` / `messages` / `usage` 读取任意 DSH 会话内容，`POST .../prompt` 向任意会话注入 prompt，`POST .../cancel` 中止正在进行的回合。Hono 后端同一路由受 `server.ts:114` 全局 AuthMiddleware 保护，需要 Basic 认证——**两个后端鉴权行为相反**。现有 bridge 测试的鉴权用例只覆盖 `/file/content`（`httpapi-bridge.test.ts:597-620`），抓不到。

**复核补充（暴露面的前提）**：两个后端的行为差异**仅在配置了 `OPENCODE_SERVER_PASSWORD` 时成立**；未配置密码时（默认本地开发），两个后端对本组路由都不鉴权，本条不构成新增风险。Hono 的全局 `AuthMiddleware`（`server.ts:114`）与 Effect 侧 group 无中间件均已对照代码确认。鉴于修复只需一行中间件、且一旦设置密码即形成越权读写，维持 P0。

**附带问题**：`handlers/runtime.ts:25/32/39/46/52/59` 的 `getRuntime()` 不带 directory、始终用 `process.cwd()`。

**建议**：给 runtime 组补 `.middleware(InstanceContextMiddleware).middleware(WorkspaceRoutingMiddleware).middleware(Authorization)`；新增一条 `app({password})` 请求 `/experimental/runtime/status` 断言 401 的测试；`getRuntime()` 改为 `(yield* InstanceState.context).directory`。

### P0-3 助手行 `time.created` 与其 user 行完全相同，回复约半数不渲染【已复核】

- **位置**：`packages/opencode/src/runtime/memory.ts:113`（`created = boundary > 0 ? Math.min(boundary, time) : time`）
- **消费方**：`session-view.ts:471-477`、`packages/app/octoapp/pages/make/utils/message-order.ts:11-35`、`pages/make/components/insight-turn.tsx:658`

**问题**：无工具的一轮里，事件是 `user/message(t0)` → `assistant/message(t1)`；投影时 `boundary = t0`，于是助手行 `created = min(t0, t1) = t0`，**与 user 行相等**（in-tree 后端助手 created 严格大于 user）。DSH 消息 id 是 `randomUUID()`，因此：

- `pageRuntimeSessionMessages` 的 `sort(timeOf || id.localeCompare)`（`session-view.ts:477`）与 app 的 `sortMessagesByTime`（`message-order.ts:12`）都靠 id 破平局 → 约 50% 概率助手排在它的 user 之前；
- `assistantMessagesInTurn` 从 user 位置向后收集助手，遇到排在 user 前面的助手就漏掉 → **本轮回复不渲染**。

前端 `message-order.ts` 的注释已承认该症状（"a committed assistant row whose UUID sorts before the user's UUID … disappears"），但根因在后端投影：前端"按 `time.created` 排序"的缓解措施被"created 完全相等"抵消。此外同一处比较器不一致：排序用 `localeCompare`，游标过滤用 `id < boundary.id`（字节序），平局时可能整行被跳过。

**来源**：该缺陷是提交 `4703ec60b`（"fix(runtime): 回合耗时不再恒为 0 秒（toWithParts boundary）"）引入的——修复"耗时恒为 0"时把 created 压到了 boundary 上。

**复核补充（"约半数"依赖未验证的前提）**：`created` 相等已由代码确认——`memory.ts` 中 user 行以 `created: time` 写入后紧接 `boundary = time`，无工具回合的助手行 `created = min(boundary, time)` 必然与之相等。但"约 50% 概率排错"还取决于**DSH 消息 id 是随机 UUID**这一前提，本机安装的 DSH 未解包，二轮复核同样无法独立验证。若 DSH 的 id 是时间有序的（如 UUIDv7），平局会自然按时间排列，本条应降为潜在缺陷而非现网故障。**动手修复前先确认 DSH 消息 id 的生成方式**；无论结果如何，下面两点都应修正：排序用 `localeCompare` 而游标过滤用字节序比较，以及前端靠 id 破平局。

**建议**：投影时保证 `created` 严格递增（如 `Math.max(lastCreated + 1, Math.min(boundary, time))`），或给行带上事件 `seq` 并让分页/游标按 seq 排序；排序与游标过滤必须使用同一个比较器。

### P0-4 `event-bridge` 的 `streams` 写入键与读取键不一致【已复核】

- **位置**：`packages/opencode/src/runtime/event-bridge.ts:142` 写入用 `mapping.octoSessionID`；读取/删除用 DSH id：`:126`、`:134`、`:195`、`:200`、`:204`、`:257`、`:259`

**问题**：`event.sessionId` 是 DSH 会话 id（`:122` 用 `RuntimeSessionMap.get(event.sessionId)` 能查到 mapping 即为证）。`octoSessionID === dshSessionID` 只对 `createRuntimeSession`（`session-view.ts:149-156`）成立；**fork**（`session-view.ts:956-962`，octo 侧是新 `SessionID.descending()`）与 **DSH 原生会话**（`ensureMapping`，`session-view.ts:82-87`）两者不同。对这些会话：

- 每个 delta 都 `streams.get(dsh)` 取不到 → 每次新建 state（messageID 相同）→ 每个 token 重发一次 `message.updated` + 一个空 `message.part.updated`；
- commit 时 `state` 永远 undefined → 临时 `msg_stream_*` 行**永不删除**；`attempt.end` 的 5 秒清理也因取不到 state 而不触发 → 每轮结束后残留一个幽灵助手气泡，直到整页重载；
- `live` 恒为 false → 永远走 catch-up delta 路径。

**附带问题**：`:203` 把 DSH id 当作产品 sessionID 发 `Removed`；`streams` / `committed` / `lastUser` / `lastUserTime` 四个 Map 无按会话清理（长驻 runtime 下缓慢泄漏）。

**建议**：统一用 `event.sessionId` 作键（`streams.set(event.sessionId, state)`）；`attempt.end` 里的 `removeProvisional` 传 `mapping.octoSessionID`。

### P0-5 启动恢复与自动续跑是全局扫描，会抢跑其它 runtime 正在执行的步骤【已复核】

- **位置**：`packages/opencode/src/runtime/task-plan.ts:725-735`（`recoverInterruptedPlans`）、`packages/opencode/src/runtime/service.ts:487-518`（`startRuntime` 内调用 + `stalledPlans()` + `started.submit`）

**问题**：`recoverInterruptedPlans()` 遍历 `TaskRegistry.list()` 中**所有** plan，不按目录 / runtime 归属过滤；而 `startRuntime()` 每启动一个 runtime（每个 `directory+provider+model` 组合）都会执行一次。

**失败场景**：工作区 A 的 runtime 正在执行步骤 X（status=running, fence=1）；用户在工作区 B 打开项目，或只是在 composer 里切换模型（`runtimeForPrompt` 会 `startRuntime` 新进程，`service.ts:602-624`）→ B 的 runtime 启动 → `TaskPlan.resume(A 的 plan)` 把 X 重新置为 queued（A 仍在跑）→ A 的 `complete(fence=1)` 抛 "not running"，同时 X 可被 B 的会话再次 claim，**同一步骤被并发执行两次**，fencing 形同虚设。随后 `candidates` 里的 `stalledPlans()` 也是全局的，`started.submit(plan.sessionID, …)`（`service.ts:511`）会把**别的目录**的会话在本 runtime 里 resume 并执行——cwd、skills、工具桥全是错的。

**建议**：恢复与自动续跑必须按归属过滤：只处理 `plan.sessionID` 映射到本次 `directory` 的 plan（用 `RuntimeSessionMap.get(plan.sessionID)?.directory` 判定）；跨进程再加租约——`claim` 写入的 `claimedAt`（`task-plan.ts:119/351`）目前完全未被使用，应改成"running 且 claimedAt 超过阈值 + 持有进程心跳已失"才允许 requeue。

### P0-6 没有 messageId 的 pending 回执永久锁死该幂等键【已复核】

- **位置**：`packages/opencode/src/runtime/submit-receipt.ts:114-138`（`begin`）、`:167-195`（`prune`）、`packages/opencode/src/runtime/adapter.ts:189-216` / `:231-241` / `:251-258`

**问题**：

1. `begin` 先写入 `{pending:true}` 占位符，只有 `markQueued` 之后才有 messageId。
2. `reconcilePending` 第一行（`adapter.ts:258`）在 messageId 缺失时直接 `return undefined` → `submit` 抛 `idempotency/pending`（`adapter.ts:196-199`、`:212-215`）。
3. `prune` 明确**永不**删除 pending 行（`submit-receipt.ts:187` 的 `if (pending) continue`），且没有超龄降级。
4. 路由只映射 `idempotency/conflict` → 409（`session.ts:1348-1353`、`handlers/session.ts:552-558`），`idempotency/pending` 落到 **500**。
5. `adapter.ts:236-239` 的清理白名单只含 `not-found` / `busy` / `protocol` / `control`，**不含** `unavailable` / `unknown`——即进程在 `session/prompt` 途中被杀时占位符会被保留。

**失败场景**：DSH 子进程在 `session/prompt` 请求途中被杀 → 占位符留下且无 messageId → 该 key 之后每次重试都返回 `idempotency/pending` → HTTP 500 永久。`message:${messageID}` 意味着用户那条消息再也发不出去；`auto-continue:${planId}` 意味着该 plan 再也不会自动续跑。只能手工删库。

**建议**：① `begin` 时就把调用方生成的关联 id（`requestId` / 客户端 messageID）写进占位符，`reconcilePending` 用它在事件日志里检索；② 给"无 messageId 的占位符"加显式超龄（如 24h）后降级为 `unknown` 并通过 `/session/:id/receipt` 暴露；③ 把 `idempotency/pending` 映射为 409/202 而非 500。

### P0-7 子进程与 bridge 的失败清理缺失，且没有关机路径【部分复核】

- **位置**：`packages/opencode/src/runtime/process.ts:105-132`、`adapter.ts:106-119`、`service.ts:429-464`（失败清理在 `:535-541`）、`service.ts:557-566`（`stopRuntime`）、`src/index.ts:249-252`、`packages/desktop/src/main/index.ts:234-253`

**问题**：

1. **启动失败不 kill 子进程**：握手 promise 在三种情况下 reject——60s 超时、握手前子进程退出、握手行 JSON 解析失败——此时 `startDsh` 直接抛出，调用方拿不到 child 引用，child 既没被 kill 也没被 unref，仍在跑（DSH 自身有控制面 HTTP server，不会因 stdio 断开而退出）。`AgentRuntime.start` 中 `initialize` 失败时同样没有 `process.dispose()`。
2. **bridge 泄漏**：`startRuntime` 依次启动 5 个 bridge（model/tool/mcp/agent/task，均为 `createServer().listen()`），之后才 `AgentRuntime.start`。任一步失败时 catch 只记录 lastError 并 rethrow，**已启动的 bridge 永不 close**；`stopRuntime()` 也看不到它们（从未进 `runtimes`）。
3. **没有关机路径调用 `stopRuntime()`**：全仓 `stopRuntime` 只在 `session-view.ts:1164`（删除会话）和测试里被调用。server 退出走 `finally { process.exit() }`，desktop 的 before-quit/will-quit/SIGINT/SIGTERM 只 `killSidecar()`。DSH 子进程是独立 node 进程、非 detached、无进程组清理 → 退出应用后 DSH 进程（及其 MCP 子进程）极可能残留。
4. **in-flight 启动竞态**：`stopRuntime` 只遍历 `runtimes`、不碰 `starting`。关机/删除会话时若有 in-flight 启动（握手最长 60s），该 task 完成后仍会 `runtimes.set(key, entry)`（`service.ts:531`）把本该停掉的 runtime 重新注册。

**复核补充**：第 1 点与第 3 点已对照代码确认——`process.ts:108-127` 中握手超时、握手前子进程退出、握手行 JSON 解析失败三条 reject 路径均不 kill 子进程，调用方在 `const control = await handshake` 处抛出后拿不到 child 引用；全仓生产代码中 `stopRuntime` 仅 `session-view.ts:1164` 一处调用，`src/index.ts` 在 `finally { process.exit() }` 之前没有任何 runtime 清理。第 2 点（bridge 泄漏）与第 4 点（in-flight 启动竞态）二轮复核未核对，维持"未复核"。本条为读代码结论，未实际复现进程残留。

**建议**：`startDsh` 失败路径 `child.kill("SIGKILL")`；`AgentRuntime.start` 用 try/finally 包住 initialize；`startRuntime` 内累积已启动 bridge 并在 catch 中逐个 close；server shutdown（SIGTERM/SIGINT/beforeExit）里 `await stopRuntime()`；给 `starting` 加 generation/`stopped` 标记；child 放进独立进程组（`detached: true` + `process.kill(-pid)`）以便连同孙进程清理。

### P0-8 CI 发布流水线无法产出桌面产物，且门禁被绕过【已复核】

- **位置**：`.github/workflows/publish.yml:343`、`:357`（`npx electron-builder …`）、`:317-329`；`packages/desktop/electron-builder.config.ts:49-54`（afterPack 抛错）；`packages/desktop/scripts/prebuild.ts:15-18`

**问题**：

1. 分支只给 `package*` npm 脚本加了 `verify-runtime-resources.ts` 前置（`packages/desktop/package.json:23-26`），但 CI 直接调 `npx electron-builder`，**完全绕过该门禁**。
2. `prebuild` 只在 `OCTO_REQUIRE_RUNTIME_RESOURCES=1` 时才 stage，workflow 里没有这个 env，也没有任何步骤提供 `OCTO_DSH_SOURCE` / `OCTO_NODE_BIN`（默认 `~/dsh-spikes/S1/a/node_modules`、`/usr/local/bin/node` 均为构建机私有路径）。
3. 结果：afterPack 检测到 `packages/desktop/runtime/dsh` 不存在即抛错，Electron 任务必失败。
4. `verify:packaged-runtime`（唯一真正执行随包 Node+DSH 的检查）没有被任何 workflow 或 release 脚本调用，只有人工跑。

**文档名实不符**：`RELEASE_CHECKLIST.md:32` 写"publish.yml Electron 任务生效 — 通过（构建链已接入）"，属于对未验证链路的夸大。

**建议**：workflow 增加"获取锁定版本 DSH 闭包 + 对应平台 Node"的步骤并设 `OCTO_REQUIRE_RUNTIME_RESOURCES=1`；打包步骤改为 `bun run package:prod/beta`（或显式先跑 stage+verify）；打包后加 `node scripts/verify-packaged-runtime.mjs --app …` 作为门禁；未做之前把 `RELEASE_CHECKLIST.md:32` 改为"发布前"。

### P0-9 `verify-delegation-provider.ts` 永远退出 0，R-44 签收证据不可信【已复核】

- **位置**：`packages/opencode/script/verify-delegation-provider.ts:145-151`（`finally { … process.exit(0) }`）、`:123-144`

**问题**：脚本只打印 `DELEGATION {...}`，对 `subagentCalls`、`childSession`、`brokenPresets`、`drift` 没有任何断言；更严重的是 `process.exit(0)` 写在 `finally` 里，`try` 块中任何异常（submit 超时、listSessions 失败、JSON 解析失败）都会被吞掉并以 0 退出。

**失败场景**：模型没调 subagent 或 preset 全 broken，脚本仍返回 0，评审据此签收。`RISK_REGISTER.md:55` 与 `RELEASE_CHECKLIST.md:91` 据此把 R-44 标记为"已关闭 / 通过（子会话创建、23 preset / 0 broken、漂移为空）"。

**建议**：把 `exit 0` 移出 `finally`（finally 只做 dispose/close），并在打印后断言 `delegated.length >= 1 && child !== undefined && brokenPresets.length === 0 && drift 为空`，任一不满足 `process.exit(1)`。

---

## 三、P1 缺陷（按主题）

### 3.1 运行时生命周期与进程管理

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-1 | `service.ts:84-108`、`:328-357`、`:602-634`；`transport.ts:30-36` | 子进程崩溃后无检测或恢复：`DshTransport` 在 child exit 时只 `emit("exit")`，service/adapter 从未订阅。崩溃的 entry 永久留在 `runtimes`（`runtimeStatus()` 仍报 `started:true` + 死 pid），所有调用以 `dsh runtime exited` 失败；该 runtime 的 pending 审批永不清理；若 `active>0`，reclaim 还会跳过它 | `AgentRuntime` 暴露 `onExit(cb)`，注册 entry 时订阅：退出即 `runtimes.delete` + `forgetOwner` + `disposeEntry`；至少在命中 existing 时检查 `transport.isClosed` 并重建 |
| P1-2 | `service.ts:468-470`、`:509`、`:520-534`、`:644-658`；`session-view.ts:608-617`、`:766-777` | "in-flight turn 不可回收"的保护在三处失效：(a) 自动续跑在 entry 注册**之前**调 `markRuntimeBusy`，标记被静默丢弃；(b) `active` 是**每 runtime** 计数而 idle 通知是**每 session** 的，同一 runtime 上 session A 结束会释放 session B 的标记，reclaim 可在 B 仍在跑时杀进程；`fromStatusNotification` 把一切非 `running` 状态映射成 idle；(c) 异步提交只靠 idle 事件释放，一旦没有 idle 事件（报错/取消/崩溃/丢失）`active` 永远 >0，该 runtime 永不被回收，进程数无上限增长 | 改为按 `dshSessionID` 记录在途 turn（`Map<sessionId, count>`），idle/失败/退出时按 session 释放；entry 注册后再打 busy 标记；加时间戳与超时兜底 |
| P1-3 | `transport.ts:25-37`、`:76-90`、`:101-125`、`:132-138` | child 与其 stdio 流上没有任何 `error` 监听：spawn 失败（cwd 已删除 → ENOENT）会异步 emit `error`，无监听即未捕获异常打挂宿主进程；子进程退出后仍 `stdin.write` 会 emit EPIPE/ERR_STREAM_DESTROYED 同样未捕获，且对应 pending 不会 reject | 构造时 `child.on("error", …)`、`child.stdin.on("error", …)`；写失败时 reject 对应 pending |
| P1-4 | `transport.ts:101-125`；`adapter.ts:109-117`、`:298`、`:321`、`:333`、`:342` | 除 `shutdown` 外所有 JSON-RPC 调用无超时。`initialize` 无超时 → DSH 打印握手后若 SDK peer 卡死，`startRuntime` 的 promise 永不 settle，`starting` 永久持有该 key，该 workspace 每次 `getRuntime` 都 await 永不结束的 promise，产品彻底卡死；`session/wait` 无 AbortSignal，客户端断开后仍挂着 | `initialize` 加显式超时（30s）并在失败时 dispose 子进程；prompt/wait/resume 传入 `timeoutMs` 或由 HTTP 请求生命周期驱动的 AbortSignal |
| P1-5 | `control.ts:29-42`、`:244-269`；`adapter.ts:472-486` | 控制面 HTTP 客户端无超时/AbortSignal；`stream()` 任何异常（SSE 帧 JSON 解析失败、连接被掐断）都冒泡到 `adapter.ts:482` 的空 catch 被完全吞掉，**不重连、不记日志**，此后该 runtime 实时 token 流永久失效；生成器无 `finally { reader.releaseLock()/cancel() }` | `request`/`stream` 接受 `AbortSignal.timeout(...)`；`startControlStream` 改为带退避的重连循环并 `log.warn`；SSE 解析失败跳过该帧而非终止整个流 |
| P1-6 | `service.ts:217-247`（尤其 `:234-243`） | 无默认 model 时的启动路由只看内联凭据（`options.apiKey || headers`），而产品凭据主存储是 `auth.json`（`auth/index.ts:10`，由 `POST /auth/:providerID` 写入）另有一批 provider 走环境变量。干净安装（只有登录、无顶层 `model`）下 `resolveProviderModel` 直接抛 "no model configured" → 侧边栏/会话列表不可用。现有测试用内联 apiKey 的 stub provider，未覆盖真实登录态 | 用 `Provider.list()` 里实际可用的 provider/model 兜底，或把 `Auth.get(providerID)` 纳入 `authenticated` 判定 |
| P1-7 | `profile.ts:182-190`（另见 `:68-81`） | 插件软链从不刷新：`symlink` 错误被 catch 全吞，目标已存在（EEXIST）时旧链接原样保留——打包版升级后仍链到旧版本插件（甚至已删除路径 → DSH 启动失败），而 `ensureProfile` 每次都"成功"返回。package.json / cordis.yml / cordis.patch.yml 用 `writeFile` 非原子写，多进程共用同一 DSH_HOME 时可能读到被截断的文件 | 先 `readlink` 比对，不一致则 `rm` 后重建；写文件用临时文件 + `rename` 原子替换 |

### 3.2 任务、幂等、fencing 与并发

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-8 | `task-plan.ts:336-354`（claim）、`:366-443`（complete）、`:452-485`（fail）；`task-registry.ts:69-96` | claim 的 fence 写入与状态 CAS 不原子（CAS 只覆盖 status 列，随后才把 `fence+1` 写进 payload）；complete/fail 是"先读后写"无 CAS。**跨进程共享 DB 时**（本分支明确支持的部署形态）：进程 A CAS 成功后尚未写 fence，B 的旧 runner 调 `complete(fence=1)` 读到 status=running 且 payload.fence 仍是 1 → 校验全通过 → 用旧尝试结果标记成功，**fencing 被绕过**；complete 读到 running 后、update 前若另一进程 cancel，会把 cancelled 覆盖回 succeeded。现有测试只覆盖"先 cancel 再 complete"的顺序场景 | 读+校验+写放进 `Database.transaction(..., {behavior:"immediate"})`；或提供带条件的单条更新 `UPDATE … WHERE id=? AND status='running' AND json_extract(payload,'$.fence')=?`，claim 把 fence 自增并入 CAS 语句 |
| P1-9 | `task-plan.ts:488-494`（checkpoint）、`:496-503`（milestone）、`:511-516`（pause）、`:518-540`（resume）、`:543-571`（forceStep/approveStep）、`:679-709`（auto-continue）；`task-registry.ts:69-96` | 所有 payload 读-改-写无事务、无版本号，`update` 不带条件。`commitAutoContinue` 读到 payload 后另一进程 `pause` 写入 `paused:true` 会被旧 payload 覆盖 → **paused 标志丢失**，计划在操作员暂停后又能被 claim/自动续跑；checkpoint 与 claim/complete 并发时整段丢失；milestone 并发丢里程碑 | payload 更新统一走事务 + 乐观版本号（加 `version` 列，`UPDATE … WHERE id=? AND version=?`），或把可变字段拆成独立列 |
| P1-10 | `task-plan.ts:99`、`:355`、`:438-441`、`:479-482`；`event-bridge.ts:214-248` | `activeClaims` 是进程内 Map 且每会话只有一个槽位。模型并行领取两个步骤时，步骤 A 的 `tool.result` 会被 `Evidence.record` 记成步骤 B + B 的 fence；随后 B 以 `sideEffect` 完成时 `Evidence.forStep(B, fence)[0]`（`:392`）拿到这条 exitCode=0 的"证据"直接通过 → **D-099 可信证据校验被绕过**。该 Map 不持久化，重启后 running 步骤的工具结果不再产生证据（fail-closed，但副作用步骤无法完成） | 改为 `Map<sessionID, Map<stepId, {planId, fence}>>`，`tool.result` 时按调用方上下文匹配；或把当前 claim 持久化到 step payload 并由 event-bridge 按 session 内所有 running step 匹配 |
| P1-11 | `httpapi/handlers/agent-tasks.ts:69-88`；`packages/app/octoapp/components/agent-task-center/session-task-plan.tsx:224` | ① 幂等键由 **resume 之前**的 `plan.counts` 拼成（`:succeeded:failed:running`），`TaskPlan.resume` 把 running 改回 queued 后 counts 变化 → 超时重试同一"继续"请求会算出**不同的 key** → 第二次真的入队一条新 continue 提示（重复 turn）。② 与 pause/cancel 不同，`continue` **不调用** `abortRuntimeSession` 却直接 resume 把正在执行的步骤 requeue → 旧 runner 仍在跑外部动作，新 runner 可再次 claim。③ `submitRuntimePromptAsync` 抛 `idempotency/pending` 时 plan 已被 resume（状态已变更、响应却是 500） | key 改为与状态无关的稳定值；`continue` 先 `abortRuntimeSession` 再 resume；submit 失败映射为明确的 409/202 并保证"要么都成功要么都不改状态" |
| P1-12 | `task-bridge.ts:65-122` | 桥接只校验所有 bridge 共用的 bearer token，**不校验该 plan 是否属于发起请求的 DSH session**。模型（或被注入的任意 session）可 `octo_plan_cancel` 别人的 plan，或 `octo_plan_resume` 自己正在执行的 plan（把 running 步骤 requeue → 自己再 claim → 副作用步骤用 force 就重复执行）；`checkpoint`/`milestone` 同样无状态校验，可写已取消/已完成的步骤 | 桥接请求带上 DSH sessionId，服务端用 `RuntimeSessionMap` + `plan.sessionID` 做归属校验；`resume`/`cancel` 这类破坏性操作只允许产品 API 触发 |
| P1-13 | `approval.ts:85-121`（request）、`:129-144`（cancelSession） | `inflight.set(id)` 之后要经过 `await WithInstance.provide(...)`（可能触发实例 bootstrap）才真正 `permission.ask` 注册。若 `cancelSession` 落在这段窗口内，`permission.reply({reply:"reject"})` 因请求尚未注册而失败并被 `.catch(() => {})` 吞掉；随后 `ask` 注册成功并**永远等待人工** → DSH 的 `approval/request` 永不返回，该 turn 挂死，UI 上留着已取消会话的权限弹窗 | `ask` 注册成功后立刻复查 `inflight.get(id)?.cancelled`，命中则立即 reply reject；或 `Effect.race(ask, cancellationSignal)`；至少不要吞掉 reply 的错误 |
| P1-14 | `task-plan.ts:119/351`（`claimedAt` 写入但从不使用）、`:658-668`（stalledPlans 只看 queued）、`:712-717`（pendingPlans 无调用方）；`service.ts:139-169` | running 步骤没有租约/心跳，只有"进程重启"才会恢复。DSH 子进程崩溃或被 LRU 回收（reclaim 只看 `active`，一次 idle 通知即可归零，即使 plan 仍在多轮执行中）→ 步骤永久停在 running，`ready()`/`stalledPlans()` 都不会再选它，plan 永远 pending，无任何超时救回 | 给 claim 加租约（`claimedAt` + 持有者 id + 心跳），后台扫描把超龄 running 步骤按 `recoverInterruptedPlans` 同样规则回收；或让 `stalledPlans`/`pendingPlans` 覆盖"running 但租约过期" |
| P1-15 | `session-view.ts:792-817` vs `adapter.ts:251-290`；`submit-receipt.ts:19-35` | 同一套"pending 回执对账"有两份实现，产品侧那份 **fail-open**：`getRuntimeReceiptStatus` 里 `listSessions().catch(() => false)`（`:806`）——控制面读失败时 `active=false`，若日志扫描恰好返回 `missing` 就返回 `"retry"`（可重新入队），而 adapter 同名逻辑是 `.catch(() => true)`（fail-closed）。控制面瞬时抖动会让客户端认为"可以安全重发"→ 重复 turn。另 `decideReceiptReconciliation`（`submit-receipt.ts:19-35`）生产代码从不调用，只有测试在测它 | 抽出共享函数，`catch` 一律 fail-closed（保持 `unknown`）；删除 `decideReceiptReconciliation` 或让它成为唯一实现 |

### 3.3 流式、事件桥接与读模型

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-16 | `event-bridge.ts:273-284`；`memory.ts:85`、`:158-172`、`:196` | 实时 commit 只投影单条 `assistant/message` 事件 → 实时发布的助手行**没有 tool part**（`tool/call`/`tool/result` 不在输入里），历史读却有 → 工具调用要刷新后才出现；单事件投影时 `parentID` 停在 `msg_dsh_root`，历史读得到真实 user id → 同一 message id 的 `parentID` 实时与历史不同，按 parent/child 建树会挂到不存在的父节点 | 给 `toWithParts` 增加 `parentID` 选项，commit 时传 `lastUser.get(event.sessionId)`；投影"本轮自上次 commit 以来"的事件，或把 `tool.called`/`tool.result` 桥成该助手行上的 `message.part.updated` |
| P1-17 | `session-view.ts:452-468` | 分页窗口锚定在未刷新的 `projection.lastSeq`（只读一次），而 DSH `handle.read(offset, length)` 的 offset 是**包含式首 seq**，窗口恰好止于 `lastSeq`。投影落后时窗口尾部之后的事件全部读不到（重载后最近一轮缺失，且后台刷新完成后不会重新拉取）；投影行不存在时 `lastSeq = 0` → "最新一页"返回的是**最旧**的 5001 条事件 | 分页前 `await refreshSessionProjection(...)`，或用 `control.state(sessionId).cursor` / 尾部探测拿真实 lastSeq |
| P1-18 | `model-bridge.ts:203-207` | 用 `req.on("close")` 判断客户端断开，且在 `await readBody(req)` **之后**才注册。Node ≥16 / Bun 的 `node:http` 中 `IncomingMessage` 的 `close` 在请求体读完时就触发，注册时通常已错过 → DSH 取消一轮时 `abort.abort()` 不执行，provider 调用继续跑完（继续烧 token）并向已断开 socket 写。`res.write` 返回值被忽略，长推理流会堆在 socket 缓冲 | 改用 `res.on("close", …)` 并在 `readBody` 之前注册；处理 `res.write` backpressure |
| P1-19 | `adapter.ts:472-486`；`events.ts:91-100` | 控制面 SSE 无重连、`revision` 解析后从未使用（未去重）。DSH 明确说明 "Chunk frames are transient"，控制面 `/stream` 不带游标。loopback SSE 一旦断开，该 runtime 余生不再有 live delta，UI 只能在 commit 时靠 durable stream 补发整段文本 | `startControlStream` 内带退避重连；按 `(attemptId, revision)` 去重 |
| P1-20 | `server/event-replay.ts`（`since:116`、`has:133`、`idOf:81`、`clearScope:139` 均无调用方）；`bus/index.ts:113`；`bus/global.ts:23` | **只写不读的死代码**：全仓只有两处 `EventReplay.record(...)`，无任何读取方；三条 SSE 路由都不发 `id:` 行，`server.connected` 的 properties 恒为 `{}`（无 `resumed`）。代价：每条 bus 事件被 `JSON.stringify` **两次**（instance scope + global scope），缓冲最多 64 scope × 4MB ≈ 256MB 常驻且 `clearScope()` 无调用者。app 端按 `resumed` 契约写的代码（`sync.tsx:606-610`、`global-sync.tsx:430-436`、`global-sdk.tsx:216-220`）永远走不到，行为退化为每次重连全量补拉（安全但慢） | 二选一：补齐（三条路由写 `id:`、读 Last-Event-ID 调 `has()/since()`、`server.connected` 带 `resumed`、实例销毁时 `clearScope`）；或删除模块与两处 `record`，避免热路径开销与内存常驻 |
| P1-21 | `session-view.ts:1164` → `service.ts:557-566` | `DELETE /session/:id`（DSH 会话）调用 `stopRuntime(mapping.directory)`，停掉该目录下**所有** runtime entry（含其它 provider/model 的、以及 `active > 0` 正在跑回合的），并 dispose 全部 5 个 bridge。删除一个会话会打断同一 workspace 里其它会话正在进行的回合（`runtime.wait()` 失败或永久挂起，owner 被 `forgetOwner` 清掉后这些会话 fallback 到 `getRuntime(directory)`，可能被路由到另一个 provider 的 runtime） | 只停拥有该会话的 runtime（`stopRuntimeEntry(directory, owner.runtime)`），若仍被其它会话使用则不停止（仅 cancel + 删映射）；`active>0` 时先只删映射、延后清理 |

### 3.4 路由与双后端一致性

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-22 | `httpapi/groups/agent-tasks.ts:45-112`；`test/server/httpapi-bridge.test.ts:444-466`；`packages/app/octoapp/context/agent-task.ts:72-79` | `/agent-tasks/*` 8 条路由只存在于 Effect 树，Hono 树（`routes/instance/index.ts:87-209` 白名单）无对应实现，但桌面端 Agent Task Center 无条件调用、生成 SDK 也有 `AgentTask*` 方法 → prod/latest 渠道或 `OPENCODE_EXPERIMENTAL_HTTPAPI=0` 时 list/detail/continue/pause/cancel/force/approve 全部 404。审计测试"covers every generated OpenAPI route"断言 effect-only 集合恰好等于 `:444-466` 的数组，其中没有这 8 条 → 该断言按现状不可能通过（**需复核**：在 `packages/opencode` 跑 `bunx --bun bun@1.3.13 test test/server/httpapi-bridge.test.ts`）。另 `httpapi-agent-tasks.test.ts:13` 用 `Server.Default()` 而不固定 `Flag.OPENCODE_EXPERIMENTAL_HTTPAPI`，依赖环境渠道 | 给 Hono 树补 `/agent-tasks` 转发，或在 app 侧按后端能力隐藏 Task Center；把 8 条路由加进 bridge 白名单并注明 Effect-only；测试里显式置 `Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true` |
| P1-23 | `routes/instance/session.ts:1441-1478` vs `httpapi/handlers/session.ts:635-660`；`runtime-session-policy.ts:17-29` | Effect 后端对 DSH 会话的 command 走 `commandRuntimeSession` 并展开 `/goal`；Hono 后端没有 runtime 分支，policy 也没把 `/command` 列为不支持 → 请求落到 in-tree `SessionPrompt.Service.command`，该服务在产品 DB 里找不到 DSH 会话 id，返回 404/500。`runtimeEnabled()` 默认就是 dsh，因此 Hono 后端下所有 slash command（含 `/goal`）在 DSH 会话上一律失败，错误形状与 Effect 的 200/501 完全不同 | Hono command 路由补与 Effect 相同的 runtime 分支；暂不做则至少对 DSH 会话返回 501 |
| P1-24 | `routes/instance/session.ts:1126-1139` vs `httpapi/handlers/session.ts:321-328` | Effect 后端 `GET /session/:id/message/:messageID` 对 DSH 会话用 `getRuntimeMessage`，Hono 直接 `MessageV2.get` → DSH 会话的任何单条消息一律 404，而 list(messages) 又能返回这些消息，前后端行为自相矛盾 | Hono 补同样的 `getRuntimeMessage` 分支（含 RUNTIME_HEADER 与 404 形状） |
| P1-25 | `routes/instance/schedule.ts:203-210` vs `httpapi/handlers/schedule.ts:29-38`；`src/schedule/schedule.ts:443-445`；`public.ts:126-131`、`:154` | `schedule.update` 文档与 UpdateInput 明确"null 清除覆盖"。Hono 写的是 `...(model ? {model: decode(model)} : {model: model ?? undefined})`，把 `model: null` 变成 `undefined` → service 走 `input.model === undefined` 分支**保留旧模型**：编辑弹窗的"默认模型"在 Hono 后端静默失效，而 Effect 把 null 原样传入真正清除。叠加：`public.ts` 的 `stripOptionalNull` 把 null 从公开 schema 剥掉，`types.gen.ts` 的 `ScheduleUpdatePayload` 是 `agent?: string; model?: ScheduleModel`，类型化调用方根本无法表达 null | Hono 改为 `...(model === undefined ? {} : {model: model === null ? null : decode(model)})`；在 `public.ts` 把 agent/model 的 null 加回 schema，或改文档定义另一种清除方式 |
| P1-26 | `session-view.ts:619-622`（promptRuntimeSession）、`:981-984`（getRuntimeMessage）、`:1080`（revertRuntimeSession） | 同步 prompt 在 `wait()` 结束后调用 `getRuntimeSessionMessages` → `collectRuntimeEvents` 把整个事件日志分页读完 + `toWithParts` 全量投影 + overlay 套用，只为取最后一条 assistant。N 万事件的会话每发一条消息都要 O(N) 重读重投影，且发生在同步 HTTP 请求路径上（连接一直占着）；`getRuntimeMessage` 与 revert 同样整库重读 | prompt 只读增量：记录 submit 前的 projection lastSeq，用 `events(from=lastSeq)` 取本回合事件；`getRuntimeMessage`/revert 走尾窗或按 messageID 在事件里定位 |

### 3.5 安全（权限、审批、MCP）

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-27 | `approval.ts:95-109`（`ruleset: []`）；对照 `session/prompt.ts:571-579` | 交互式审批把产品规则集整体丢弃（in-tree 同一入口传的是 `Permission.merge(agent.permission, session.permission ?? [])`）。后果是"deny 降级为 ask"：用户配置的 `bash: "deny"`、`edit: "deny"`、`external_directory: {"*":"ask"}`、`read: {"*.env":"ask"}` 一律不生效，点一次 "once" 就放行；`patterns: [params.toolName]` 把参数级规则也丢了。`Permission.ask` 仍会合并项目级持久 `approved`，历史上点过 "always" 且 pattern 命中工具名的规则会**静默自动放行** | `ruleset` 传 `Permission.merge(agent.permission, session.permission ?? [])`；`patterns` 用 DSH 传来的真实参数，若协议只有 toolName 则显式记录"参数级规则在 DSH 路径不可用" |
| P1-28 | `approval.ts:70-76`；`profile.ts:126-148`；`service.ts:422` | headless 策略的"不显式 allow 即拒绝"契约在真实 DSH 下基本不成立：策略只在 `approval/request` 通道评估，而 profile 把预设钉死为 `workspace-write` + `approval: ask`，R-40 实测该预设下不触发审批 → 定时任务可在无人值守下写工作区、执行 bash。另 `evaluate(params.toolName, params.toolName, policy)` 用 DSH 工具名同时当 permission 和 pattern，而 DSH 工具名与产品权限键不一致（`packages/octo-agent-tools/index.js:19-24` 的 ALIAS 佐证：`web_fetch`/`subagent`/`ask_user_question`/`todo_write`）→ 产品侧 `{permission:"webfetch", pattern:"*", action:"deny"}` 匹配不到 DSH 的 `web_fetch`；若快照含通配 allow（agent defaults 的 `{"*":"allow"}`），未命中具体 deny 的 DSH 工具会被**自动放行**。当前多数是 HEADLESS_DENY-only → 全部 rejected，属"靠巧合安全" | headless 会话在 DSH 侧改用 `read-only` 预设；评估前把 DSH 工具名归一到产品权限键（复用 ALIAS）；对 `permission: "*"` 的 allow 增加"headless 下不作为兜底放行"的显式规则 |
| P1-29 | `question.ts:42-50`、`:76-105`；`session-view.ts:731-743`；`schedule/schedule.ts:221-226` | ① `Questions.request` 完全不查 `policies`，`HEADLESS_DENY` 里的 `{permission:"question", pattern:"*", action:"deny"}` 在 DSH 路径是死规则（in-tree 靠 `Permission.disabled` 隐藏 question 工具）→ 定时/无人值守运行一旦让模型发问，问题坞挂一条等待人类的请求，run 阻塞到 `timeout_ms`（默认 900s）。② `abortRuntimeSession` 只调 `Approvals.cancelSession`，不调 `Questions.cancelSession`（后者只在 `adapter.ts:494-496` 的 dispose 里调）→ 用户点"停止"或 run 超时后问题仍挂在 UI 坞、`Question` 服务 pending 不释放 | `Questions.request` 开头查 `policies`；`abortRuntimeSession` 与 `entry.ts` 超时路径补 `Questions.cancelSession(mapping.dshSessionID)` |
| P1-30 | `packages/octo-mcp-bridge/index.js:50-65`（`sync()`）；`mcp-bridge.ts:50` | MCP 桥插件只遍历 `payload.servers` 做"新增/签名变化时重注册"，从不清理从列表里消失的服务器。`toDshEntry` 对 `enabled === false` 返回 undefined，于是用户在产品配置里**停用或删除某个 MCP server 后，DSH 侧仍保持旧注册**（含 env 里的密钥与注入的 OAuth bearer），直到 runtime 重启——"配置已禁用"的安全预期被绕过，撤销动作无效 | `sync()` 里对 `registered` 中不在本次 payload 的 name 调 `dispose()` 并删除；对签名变化的重注册加抖动/去重，避免 token 轮换时 dispose 掉正在使用的连接 |

### 3.6 前端同步、状态管理与任务中心

> 注：`octoapp` 是 **SolidJS**（`createStore`/`createMemo`/`createEffect` + `@tanstack/solid-query`），非 React。

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-31 | `packages/app/octoapp/context/sync.tsx:463`（伤害在 `:477-500`） | `const busy = store.session_status[input.sessionID]?.type === "busy"` 在 `await fetchMessages(input)` **之后**（响应落地时）采样，而"快照是否可能落后于 SSE"取决于**请求发出时**的状态。场景：T0 打开正在 streaming 的会话发出 GET；T1 服务端发出最后一条 `message.part.updated` 全量快照写入 store；T2 status 翻 idle；T3 响应落地 `busy===false` → 走整体替换分支 → 用 T0 的旧快照覆盖 T1 的完整文本 → 助手消息尾部被截断，直到切走再切回才自愈。注释（"Fix 3/Fix 7"）本身承认该风险，但闸门放错了时间点 | 把 `busy` 采样移到 `await fetchMessages` **之前**（`busyAtRequest`），并用它驱动 `resolveMessagePage` 与 parts 的 merge 分支；响应时若 `busyAtRequest \|\| busyAtResponse` 为真就走 merge |
| P1-32 | `components/agent-task-center/session-task-plan.tsx:37-50`（`run`） | `run` 里的 `setPlan(await action(target, current.planId))` 无任何"当前会话"校验，而同一 hook 的 `load()` 与 `watchAgentTask` 回调都用 `disposed` 防护。场景：会话 A 有计划，用户点"取消任务"；请求在途时切到会话 B → effect 重跑 `setPlan(undefined)`、`disposed=true`；A 的响应落地 → `setPlan(旧计划)` 把 **A 的计划写进 B 的 dock**；若 B 根本没有计划，`load()` 返回空不会 `setPlan`，旧计划**永久停留在 B 的界面**上，且"取消任务/暂停/确认恢复/签收"按钮全部可用、指向 A 的 planId | 给 `run` 加与 `load` 相同的代数护栏（`let token = 0` 或复用 `disposed`），`run` 捕获后 `if (!alive()) return` 再 `setPlan`；`onCleanup` 里补 `setPlan(undefined)` |
| P1-33 | `sync.tsx:445` | `loadMessages` 开头的 `if (meta.loading[key]) return` 会**静默吞掉强制重取**。`runInflight`（`:27-42`）专门为 `force` 设计了"排在 pending 之后串行执行、不吞 force 语义"，但 force 的实际动作在 `loadMessages` 内部被这行提前 return 掉。SSE 重连（`server.connected` 且 `resumed !== true`）触发 `syncSession(id, {force:true})` 时若该会话恰好有一次 `loadMessages` 在途，断连窗口内丢失的事件不会恢复，只能等用户手动切走再切回。返回 `undefined` 而非抛出，调用方无法感知 | 给 `loadMessages` 传 `force`，force 时跳过 `meta.loading` 早退并走 `runInflight` 串行链；或把 `loadMessages` 整体纳入 `inflight` map |

> 复核补充（P1-32）：评审 HEAD 之后的提交 `72f2e4efc` 改动了同一文件的 `load()`（改为按 session 父链匹配整个 session 家族、`limit: 50`），但**没有给 `run()` 加任何防护**，本条仍成立。该提交同时把轮询条件从"会话 busy 时"改为"页面可见且无计划时持续轮询"，间隔由 1.5s 改为 2s，因此第 4.5 节"普通对话回合每 1.5s 轮询 `GET /agent-tasks`"的范围比初稿描述的更大（不再以 busy 为前提），且每次拉取最多 50 条。

### 3.7 构建、打包、发布门禁与测试质量

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-34 | `test/preload.ts:5`（`OPENCODE_RUNTIME ??= "in-tree"`）；12 个 `test/runtime/*.integration.test.ts` 的 `const describeX = DSH_BIN ? describe : describe.skip`；`tool-bridge.test.ts:6`、`model-matrix.test.ts:7`；`test.yml:67` | **CI 完全不覆盖 DSH 运行时路径**（产品默认后端）：测试预加载强制 in-tree，12 个真实 DSH 集成套件在 `OCTO_DSH_BIN` 未设时整体 skip，tool-bridge / model-matrix 还需 `OCTO_TOOL_BRIDGE_TEST=1` / `OCTO_MODEL_MATRIX_TEST=1`。CI 不设这些变量且默认超时 30s（TEST_REPORT 自己用的是 300s）→ CI 绿灯只证明旧 in-tree loop 没坏。`TEST_REPORT.md:24` "172 pass / 8 skip" 与汇总"172/172"自相矛盾 | 新增带 DSH 闭包 + Node 的 CI job（或 nightly）跑 `test/runtime` 并设 300s 超时；`OPENCODE_RUNTIME` 默认值改为由测试显式选择；TEST_REPORT 写清"CI 未覆盖 DSH 路径" |
| P1-35 | `electron-builder.config.ts:49-67`（afterPack 无 arch 校验）；`scripts/verify-runtime-resources.ts:31`（只比对 `manifest.arch !== process.arch`）；`publish.yml:259-267` | 跨架构打包：verify 只保证"暂存树与构建机同架构"，afterPack 把同一份 `runtime/{dsh,node}` 原样拷进任何 target。x64 host 构建 aarch64-linux / arm64-windows 时产物里是 x64 的 `node/bin/node` 与含 `@img/sharp-libvips-*-x64` 的 DSH 闭包，而所有门禁都通过 → 用户拿到 arm64 包后 sidecar 起 DSH 直接 exec format error。`verify-packaged-runtime` 在 x64 机器上跑也会"通过"（只比版本号） | afterPack 用 `context.arch` / `electronPlatformName` 与 `manifest.arch` 比对，不一致抛错；`verify-packaged-runtime` 增加 `process.arch` 与随包 node `-p process.arch` 的一致性断言 |
| P1-36 | `script/soak-acceptance.mjs:46-59`、`:124`；`script/measure-runtime.ts:169-187`；`script/soak-monitor.sh:61-102` | soak 验收可对着"崩掉的 soak"给出 CLOSE：失败计数 `failures`、重启数、是否出现 `MEASURE_FAILED` 都不参与判定，验收脚本只读内存采样文件，只要首样本起有 ≥7 个覆盖 50 分钟的整点桶就可能 CLOSE。soak 在第 7.5 小时崩溃退出、`runtime.wait` 永久挂起被人工 kill、或 100% turn 失败（turns=0 → 零重启）时，内存曲线照样"平稳"，脚本 exit 0 = CLOSE。`FINAL_ACCEPTANCE.md:154`、`RELEASE_CHECKLIST.md:146` 把它当作 8 小时稳定性结论依据 | soak-acceptance 增加 `--log` 解析 `SOAK {...}` 行，断言 `failures === 0 && turns > 0 && restarts > 0` 且无 `MEASURE_FAILED`，否则 INSUFFICIENT/DOWNGRADE；measure-runtime 给 submit/wait 加单轮超时并在 `failures > 0` 时非零退出 |
| P1-37 | `test/runtime/multi-workspace.test.ts:37`、`:48`、`:74-84`；`test/runtime/approval-adapter.test.ts:110`；`src/runtime/process.ts:48-56` | 两个未加门禁的测试硬编码 `process.env.OCTO_NODE_BIN ?? "/usr/local/bin/node"`，且 `assertNodeRuntime` 会真的 spawn 该路径 → Windows runner 上 ENOENT 失败。`multi-workspace` 还在 afterAll 里**整体替换 `process.env` 对象**、beforeAll 里全局改写 `OPENCODE_RUNTIME*`，同进程后续文件会看到被改写的环境（bun test 单进程跑所有文件）；12 个集成文件在 beforeAll 里全局改写 `XDG_*`/`OPENCODE_DB` 且不还原，而 `src/storage/db.ts:36-41` 的 `Path` 是模块加载时求值，跨文件顺序一变就会串库。另该用例名为 LRU 却只断言 `length <= 2 && contains(d)`，无法区分 LRU 与 FIFO/随机淘汰 | node 路径改为 `process.env.OCTO_NODE_BIN ?? Bun.which("node")`，找不到真实 Node ≥24.9 时 `describe.skip` 并打印原因；env 改写收敛到 helper 并在 afterAll 还原（不要整体替换 `process.env`）；LRU 用例断言被淘汰的具体工作区 |

### 3.8 最新三个移植提交的完整性

三个提交：`23f2ff8d8`（port app P0）、`a2f614ae7`（port make P1）、`3fe9b16d4`（port schedule）。`git merge-base dev HEAD` 之后 dev 有 8 个提交全部不在 HEAD 祖先里，均为手工移植，逐个核对结果：前端移植基本完整，**后端有两处整块漏移，另有一处 dev 修复完全没移植**。

| 编号 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| P1-38 | `server/routes/instance/artifact-shared.ts:122`；`httpapi/handlers/artifact.ts:360`、`:391`；`routes/instance/artifact.ts:118` | dev 的 `1e08b8edb` / `2fa74a239` / `b74f5c456` 的**后端部分完全没移植**，而 `a2f614ae7` 把**前端部分完整移植了**（`make/index.tsx:2010`、`:2019` 读 `gen.truncated`；mention-popover / addon-menu 显示"文件过多，仅显示部分结果"）。HEAD 的 `collectArtifactFiles` 只跳过点目录，没有深度/目录数/耗时上限、没有 node_modules 等排除、没有 `truncated` 字段（grep 全 src 无 artifact 相关 truncated）→ 大仓库里每次挂载都做无上限递归 + 逐条 stat；前端提示永不出现；`make/index.tsx:1996` 的注释"服务端已排除依赖/构建目录、限制深度与数量"在本分支是假的 | 移植 `RECURSIVE_SCAN_EXCLUDED_DIRS` / `DEFAULT_MAX_RECURSIVE_*` / `collectProjectArtifactFiles`、两套 handler 的 truncated 透传与 `config.ts` 的 `artifact.recursive_exclude`；否则把前端 truncated UI 与注释一起回退，避免"半应用" |
| P1-39 | `schedule-create-dialog.tsx:106`、`:116-125`；`src/schedule/schedule.ts:401-427`；`src/schedule/cron.ts:47` | 编辑模式必然失败于"已触发的 once 任务"：弹窗提交时**总是**带 `schedule_kind: kind()` 和对应 spec 字段 → 服务端 `scheduleTouched` 恒为 true → `validateSpec("once", {run_at: 过去})` 返回 "run_at must be in the future" → 400。用户只想改提示词，保存即报错。服务端注释（`schedule.ts:386-389`）明确说"name/prompt-only edits must keep working on a fired once task"，但 UI 永远让 scheduleTouched 为真 | 编辑模式只在字段与原值不同时才发送 schedule_kind/spec 字段；或服务端在 kind 与 spec 均未变化时跳过 validateSpec/nextRun 复算 |
| P1-40 | `src/session/message-v2.ts:688`、`:695` | dev 的 `a64bea085`（"兼容历史负数 Token 修复消息读取 400"，2026-12-14，早于三个 port 提交）没有移植：HEAD 无 `normalizeTokenValue/normalizeTokens`，`info()`/`part()` 仍是 `{...row.data, id, sessionID}`。历史 assistant 消息或 step-finish part 含负数 token 时 GET messages 解码失败返回 400；本分支 `sync.tsx:395-399` 的"失败页绝不当成空会话"会把它写成错误态，用户打不开该会话。非这三个提交引入的回归，但属于本轮"移植 dev P0/P1 修复"的遗漏 | 移植 `normalizeTokens`（info/part 两处 + parts() 的 map(part)），补 `test/server/session-messages.test.ts` |

---

## 四、P2 与卫生问题

### 4.1 死代码与恒真断言

| 位置 | 问题 |
| --- | --- |
| `packages/desktop/scripts/electron-runtime-smoke.cjs:141` | `health.node !== process.versions.node \|\| NODE_BIN !== process.execPath` 恒真（`:87` 已 `if (NODE_BIN === process.execPath) throw`）→ 宣称验证的 D-011/R-37（"DSH 绝不能跑在 Electron 自带 Node 上"）实际什么都没验证。`DECISIONS.md:871-878`、`PHASE9_REPORT.md:145` 把它当作缓解措施的执行证据 |
| `scripts/verify-packaged-runtime.mjs:136`、`:144` | `licenseAssets === 6` 是 6 个键的对象字面量长度，恒为真；真正的检查只有前面的 existsSync，许可文件只验存在不验内容 |
| `sync.tsx:148-166` vs `:168-194` | `applyOptimisticAdd/Remove`（produce 版，被 `sync-optimistic.test.ts` 断言）生产代码**无调用者**；真正执行的是未导出、无测试的 `setOptimistic*`。两份实现语义还不一致（`setOptimisticRemove` 有 `result.found` 守卫，`setOptimisticAdd` 没有）→ 测试给的是"绿"的假象，违反 AGENTS.md "Test actual implementation, do not duplicate logic into tests" |
| `sync.tsx:779-810`、`:811` | `session.fetch` / `session.more` 全仓无调用者；若将来接上它是坏的：不传 `roots: true`、按 id 升序 `slice(0, limit)` 保留最旧的 N 条并丢掉所有近期会话与子会话 |
| `runtime/submit-receipt.ts:19-35` | `decideReceiptReconciliation` 生产代码从不调用，只有测试在测 |
| `event-bridge.ts:214-219` | `toolCalls` 无界泄漏：`if (!mapping \|\| !claim) return` 在 `toolCalls.delete(event.callId)` **之前**返回，普通交互会话无 `TaskPlan.activeClaim` → 每次 `tool.called` 写入的条目（含完整 arguments）永不释放 |
| `electron-builder.config.ts:78-81` | `!resources/dsh/**` 等排除是死配置（运行时实际在 `packages/desktop/runtime/`，经 afterPack 发布） |
| `script/build-node.ts:112` | 插件缺失时 `continue` 静默跳过 |
| `global-sync/queue.test.ts:69-272` | `describe` 在第 69 行就闭合，后面 8 个 `test(...)`（含"paused 不忙循环""clear 后 control 感知取消"关键回归）落在 describe 之外成为顶层 test |

### 4.2 新增遥测默认开启

- **位置**：`packages/app/octoapp/utils/perf-log.ts:67-73`、`:174-186`；`utils/long-task.ts:17-34`；`context/global-sdk.tsx:45-46`
- **问题**：`perf-log.ts` 是本分支**新增**文件（`dev` 上不存在），由 `23f2ff8d8`（标为"port(app): 移植 dev P0 事件/同步修复"）引入。性能日志**默认开启**（只有 `localStorage["octo-perf-log"] === "0"` 才关闭），生产包也会每 2 秒 / 50 条向 `POST /log` 上报：每次 SSE connect/close、每次 message/session 请求、每个 >200ms 的 renderer long task。字段含 `directory`（本地绝对路径）与 `error: String(error)`；未发现 prompt/消息正文，敏感面有限，但这是常驻的调试上报。此外 `disabled()` 在**每条事件**上都同步读一次 localStorage；`flush()` 按 traceId 分组后每个分组发一次 POST，若批次内 traceId 各异会把批量上报退化为 N 次并行请求。
- **建议**：用 `import.meta.env.DEV` 或默认关闭的开关门控；long-task 观察器只在显式开启时启动；`disabled()` 结果做缓存。
- **同类**：`global-sync.tsx:211` 的 `log: (event, fields) => console.debug("[octo:queue]", …)` 无条件开启，每次 queue.push / batch 都打，重连风暴时刷屏。

### 4.3 提交信息与内容不符

- `3fe9b16d4` 标为 `feat(schedule): 移植 dev 日程后端/UI`，实际新增了与日程无关的 `packages/opencode/src/server/event-replay.ts`（155 行，`dev` 上不存在）。
- `23f2ff8d8` 标为 `port(app): 移植 dev P0 事件/同步修复`，实际新增了 `packages/app/octoapp/utils/perf-log.ts`（193 行，`dev` 上不存在）。

### 4.4 文档与实现不一致（需撤回或降级的签收结论）

| 文档位置 | 声称 | 实际 |
| --- | --- | --- |
| `RELEASE_CHECKLIST.md:32` | "publish.yml Electron 任务生效 — 通过（构建链已接入）" | CI 直接 `npx electron-builder`，绕过 verify；无 stage 步骤；Electron 任务必失败（P0-8） |
| `RISK_REGISTER.md:55`、`RELEASE_CHECKLIST.md:91` | R-44 "已关闭 / 通过（子会话创建、23 preset / 0 broken、漂移为空）" | 验证脚本永远 exit 0 且零断言（P0-9） |
| `FINAL_ACCEPTANCE.md:154`、`RELEASE_CHECKLIST.md:146` | 以 soak-acceptance 作为 8 小时稳定性结论依据 | 验收只看内存采样，崩掉的 soak 也能 CLOSE（P1-36） |
| `DECISIONS.md:871-878`、`PHASE9_REPORT.md:145` | electron-runtime-smoke 是 D-011/R-37 的执行证据 | 该断言恒真，什么都没验证（4.1） |
| `TEST_REPORT.md:24` 与汇总 | "172 pass / 8 skip" 与 "172/172" 自相矛盾；"165/8/0" | 12 个 DSH 集成套件在 CI 中整体 skip，CI 未覆盖 DSH 路径（P1-34） |
| `FINAL_ACCEPTANCE.md:154` | "479 个每分钟 ps RSS + 91 个每 5 分钟 vmmap" | `soak-monitor.sh:36-56` 同一循环同一间隔同时写两个文件，默认参数无法复现该证据 |
| `DECISIONS.md:1102` | "7 个插件" | `stage-runtime-resources.ts:75-84` 是 8 个 |
| `docs/goal/.../THIRD_PARTY_PACKAGES.md:6-8` | 599 包 / 2026-12-14 | 静态快照，构建时不按实际暂存的 DSH 闭包重新生成；`OCTO_DSH_VERSION` 被 env 覆盖后清单即与实际依赖不符，且把构建机绝对路径（`/Users/ucd/Documents/GitHub/UXAI/...`）随包发出去 |

### 4.5 其余 P2（择机处理）

**运行时 / 任务**

- `process.ts:107-124`、`:48-56`：`stderr` 字符串在进程整个生命周期内无上限累积，且每收到一个 chunk 就对**整个**累积缓冲做 `split("\n").find(...)`（O(n²) 同步字符串操作，阻塞事件循环）；`assertNodeRuntime` 的 spawn 无超时。
- `session-view.ts:916-928`：fork 的 `messageSeq` 仍保留 100k 上限（`memory.ts:266` 同款），超过 10 万事件的会话按 messageID fork 会误报 message not found；每次 fork 都全量读。
- `session-view.ts:466-484`：`more = ordered.length > limit` 只统计窗口内、游标过滤后的行；当窗口未覆盖日志开头（`from > 0`）且过滤后 `ordered.length <= limit` 时不返回 cursor，但窗口外还有更早的行 → 客户端认为历史已到底。
- `event-bridge.ts:319-333`：`deltaEvents` 按数组位置把 stream 记录映射到 part，而 DSH 的 `AssistantStreamAccumulator` 在"上一条记录不是同 type+index"时就新开一条记录，同一 block index 可能有多条 `text-chunks` → 位置错位时 A 块的 delta 会发到 B part，叠加 app 侧"保留本地更长文本"合并后错误文本会盖过最终快照。
- `task-plan.ts:182-190`、`:266-304`、`:310-320`、`:597-606`：`TaskRegistry.list()` 每次全表读，每轮循环调用 6~8 次；`TaskPlan.list:244-264` 在 `slice(0,limit)` 之前为**所有** plan 计算 status → 任务多时 O(n²)。`SubmitReceiptStore.begin:116` 每次提交都全表扫描 + 逐行 `JSON.parse` 做 prune。
- `adapter.ts:130-141`：`withSessionLock` 从不删除 `sessionLocks` 条目，且 `enqueue` 在锁内无超时。`task-plan.ts:218-237`：`create` 非事务，中途失败留下半成品 plan。
- 失败且耗尽 attempts 的步骤无法重试（`claim` 对 failed 返回 already-finished），也没有对应的操作员动作；`approveStep` 可把已验收 plan 的验证改写为 `passed:false`（步骤仍 succeeded），无审计。
- `packages/app/octoapp/context/agent-task.ts:203-205`：`needsSignOff` 恒为 false（服务端 `complete` 保证 succeeded 必有 passed 验证），导致 `task-plan-card.tsx:207` 的签批入口永不出现；`watchAgentTask:148-184` 对 404 plan 固定 1s 重连、无退避。

**安全**

- `mcp-bridge.ts:120-127`：`/runtime/mcp/list` 直接注入 `stored?.tokens?.accessToken`，不查 `auth.isTokenExpired`（该能力只在没人调用的 `auth/state` 路由里用到）→ 过期 token 被当成有效凭据注册给 DSH。
- `mcp-bridge.ts:164-174` → `src/mcp/index.ts:1122-1145`：桥的 `/runtime/mcp/auth/finish` 直接调 `finishAuth(name, code)`，**跳过** `MCP.authenticate` 的 `storedState !== result.oauthState` CSRF 校验；控制面把它暴露为 `POST /mcp/auth/finish`。
- `tool-bridge.ts:40-45`、`mcp-bridge.ts:31-36`、`model-bridge.ts`：`readBody` 无 `content-length` / 累计字节上限，全量 Buffer 拼接后 `JSON.parse`。
- `entry.ts:64-91`：超时路径里 `abortRuntimeSession` 是 fire-and-forget，而 `finally` 立刻 `clearPolicy(created.id)` → DSH 真正取消前仍可能发出 `approval/request`，此时策略已清空，落到交互式分支并在已标记 error 的 run 上弹审批。
- `tool-bridge.ts:104-114`：合成 ctx 无 `extra`、`agent: "runtime-bridge"` → `knowledge_search` / `insight_report_search` 永远走"未获取到当前登录账号"分支，`get_session_identity` 永远返回"未获取到身份"，`load_components_docs` 丢掉 `designSystem`，`extract_document` 的 `xlsxGuidance` 永不生效 → 白名单里 4/7 的工具在 DSH 下"暴露了但必然失败"。
- `memory.ts:266`：每次 session idle 都全量拉取最多 10 万条事件并物化成 `MessageV2.WithParts`，无分页/大小上限。

**路由**

- `session.ts:748`（Hono fork 无 catch）vs `handlers/session.ts:452-458`（catchIf → 404）；`session.ts:286-292`（portableShare → 400）vs `handlers/session.ts:186-190`（→ 500）；`session-view.ts:1082`（revert 抛 message/not-found，两边都没映射）→ 同一失败在两个后端映射成不同状态码。
- `handlers/agent-tasks.ts:29-32`（`ownedBy`）vs `task-plan.ts:250-256`（`list`）：归属校验对"孤儿 plan"放行（mapping 缺失时 `ownedBy` 返回 true，而 `list` 在 mapping 缺失时过滤掉）；删除会话会 `RuntimeSessionMap.remove` 但不删 TaskPlan 行 → 该 plan 从列表消失却仍可被任意 workspace 凭 planId 读取并 continue/pause/cancel/force/approve。`load()`/`mutate()` 把存储异常也映射成 404/400，掩盖真实 500。
- `routes/instance/message-inspect.ts:47-49`：`X-Opencode-Invalid-Messages` 把所有脏行 id 逗号拼进一个响应头；上千条历史脏行时头部会超过上限导致整个响应 500——"容错"反而让整页不可读。
- `handlers/runtime.ts:30-35`（固定 `events(id, 0, 1000)`）vs `routes/instance/runtime.ts:50-55`（支持 `?fromSeq=`）：Effect 忽略 fromSeq，两边都硬编码 1000 条且响应无 nextSeq，长会话只返回最旧的 1000 条且调用方看不出被截断。

**前端**

- `global-sync/bootstrap.ts:287-288` + `global-sync.tsx:242-249` + `session-prefetch.ts:24-26`、`:81-99`：三处缓存 key 归一化不一致（`providerRev.set` 用原始目录、清理端用 `directoryKey()` 归一化），目录写法与归一化结果不同（Windows `C:\foo`、带尾斜杠）时两张表永远清不掉；`getSessionPrefetch` 不看 `at`，"15 秒 TTL" 实际不生效（`shouldSkipSessionPrefetch` 生产代码无调用者）。
- `sync.tsx:338-348`（`clearMeta`）：删了 `limit/cursor/complete/loading` 唯独没删 `error` → 已驱逐/已删除的会话仍报历史错误。
- `session-task-plan.tsx:86-89`、`:99-103` + `agent-task.ts:169-171`：普通对话回合（不产生任务计划）在整个回合内每 1.5s 轮询 `GET /agent-tasks`；计划存在后服务端每 15s `ping` 心跳也触发全量重拉 + `setPlan` 整对象替换 → `<For each={props.plan.steps}>` 按引用 diff 全部步骤行销毁重建，用户点击可能丢失。
- `sync.tsx:313-331`：`seen` 与 `children.children` 生命周期解耦，`seenFor` 驱逐旧条目时 `globalSync.child(first, {bootstrap:false})` 会**复活**已被销毁的 child store 并发出 4 个 HTTP 请求。
- `global-sync.tsx:345-349`：`void promise.finally(cleanup)` 在 `fetchQuery` 自身 reject 时产生 unhandledrejection（清理仍正确执行，只是噪声）。
- `global-sync.tsx:234-238`、`:353-362`：活跃目录走 `queue.clear(directory)` + 直连 `bootstrapInstance(directory)` 时，若该目录已有"已登记在 booting、尚未开始执行"的任务，clear 会 bump 纪元使其在 `control.cancelled()` 处 return，而紧接着的直连调用命中 `booting.get(key)` 去重、返回的正是这个被取消的 promise → 这次 bootstrap 实际没发生（需微任务级交错，概率低）。
- `hooks/use-schedule-sessions.ts:28-49`：任何 `schedule.*` 事件（含 run.started / run.finished / updated）都触发一次无分页的 `schedule.list()` + `schedule.history()` 全量拉取，history 无 limit。
- `src/schedule/schedule.ts:267`、`:290`、`:311`：`setEnabled` / `runNow` / `rename` 直接写库不发事件，`use-schedule-sessions` 不会刷新，弹窗文案保持旧值。
- `src/schedule/projectors.ts:14-22`：注释说 "Updated event must not clobber those columns"，但 projector 用 `Schedule.toRow(data.info)` 全量覆盖所有列；`update()` 的读-改-写无事务（窗口极小，主要是注释与实现矛盾）。

**构建 / 打包**

- `soak-acceptance.mjs:52`、`:87-99`、`:121`：判据 2 名不副实——读的是 `dsh_mb`（第 5 列）而非 `dsh_peak_mb`（第 7 列），"per-process peak" 只是 5 分钟采样的瞬时最大值；判据写成 `max/median ≤ 1.25` 是离散度而非 R-56 原文的"峰值不随重启顺序增长"，只有一个 DSH pid 时 `peakMax/peakMedian === 1` 恒过。
- `stage-runtime-resources.ts:34`、`:37`、`:69`、`:94-123`：两个默认值是特定开发机私有路径；DSH 版本锁可被 env 任意覆盖（发布门禁可被绕过）；幂等跳过分支只校验 `dsh/lib/bin.js`、LGPL 文本与两份声明，没校验 `node/bin/node` 与其余许可文件——单独跑 stage 的人会拿到"up to date"而实际缺件。
- `verify-packaged-runtime.mjs:31-35`、`:93-149`：`dist/mac` 下同时存在 x64 与 arm64 两个 .app 时 `readdirSync(...)[0]` 顺序不保证，可能验错架构；无 try/finally，抛错时既不 kill 已启动的 DSH 子进程也不清理 `mkdtemp` 目录（临时 profile 内含 token）。
- `task-plan.test.ts`、`submit-receipt.test.ts`、`prompt-async.test.ts:25-31`：并发/幂等的关键保证未被断言——无并发 claim 测试、无跨进程 fencing 测试、无 cancel-vs-commit 竞态测试；全仓 `runtime.submit(...)` 调用都没有传 idempotencyKey，因此 `begin/markQueued/commit/reconcilePending/conflict/pending` 这条最危险的链路**零端到端覆盖**。
- 风格偏离 AGENTS.md：`global-sync/bootstrap.ts:400` 的 `].filter(Boolean) as (() => Promise<any>)[]`（应避免 `any`）；`runInflight` 用 `pending.catch(() => {})` 吞错、`sync.tsx` 用 `catch` 做控制流。

---

## 五、主审独立验证记录

| 验证项 | 方法 | 结果 |
| --- | --- | --- |
| `packages/opencode` 类型检查 | 在 `packages/opencode` 目录执行 `bunx --bun bun@1.3.13 run typecheck`（`tsgo --noEmit`） | **通过**，exit 0 |
| `packages/app` 类型检查 | 同上，在 `packages/app` 目录 | **失败**，68 个错误，全部位于 `octoapp/pages/studio/board/studio-board.tsx`（42）与 `studio-board-submission.test.tsx`（26）。根因：本地 `node_modules` 未安装 `@antv/x6@3.1.8`（`packages/app/package.json:50` 声明，`dev` 上同样声明），13 个 `TS2307 Cannot find module '@antv/x6'` 及其引发的级联隐式 `any`（TS7006/TS7031/TS2339）。**这两个文件本分支未改动**（`git diff --name-only dev...HEAD -- packages/app/octoapp/pages/studio` 为空），属本地环境问题，**不是分支回归**；前端类型检查在补装依赖前无法得出结论 |
| 工具桥权限（P0-1） | 读 `tool-bridge.ts:80-120`、`tool/registry.ts:280-335` | 成立 |
| runtime 路由鉴权（P0-2） | 读 `groups/runtime.ts`、比对 24 个 group 的 `middleware(` 声明、确认 `api.ts:66` 挂载与 `server.ts:162-168` 鉴权机制 | 成立（唯一未声明 `Authorization` 的 instance 组，且已挂载） |
| 助手 created 相同（P0-3） | 读 `memory.ts:100-125`、`session-view.ts:465-480`、`message-order.ts:1-35` | 成立 |
| event-bridge 键不一致（P0-4） | 读 `event-bridge.ts:112-206`、grep 全部 `streams.set/get/delete` | 成立（1 处写用 `octoSessionID`，7 处读/删用 `event.sessionId`） |
| 恢复全局扫描（P0-5） | 读 `task-plan.ts:712-745`、`service.ts:485-520` | 成立 |
| pending 回执锁死（P0-6） | 读 `submit-receipt.ts:110-195`、`adapter.ts:186-262`、grep 路由的 `idempotency/` 映射 | 成立（路由仅映射 `conflict`→409） |
| CI 绕过门禁（P0-8） | 读 `publish.yml`（grep `electron-builder`/`OCTO_*`）、`prebuild.ts`、`packages/desktop/package.json` | 成立（`:343`/`:357` 直接 `npx electron-builder`；workflow 无 `OCTO_REQUIRE_RUNTIME_RESOURCES`） |
| 委派脚本 exit 0（P0-9） | 读 `verify-delegation-provider.ts:115-155` | 成立（`process.exit(0)` 在 `finally`，零断言） |
| event-replay 死代码（P1-20） | grep 全仓 `EventReplay.`/`idOf`/`clearScope`/`Last-Event-ID`；`git log --diff-filter=A` 确认来源 | 成立（仅 2 处 `record`，无读取方；`dev` 上不存在该文件，由 `3fe9b16d4` 新增） |
| perf-log 默认开启（4.2） | 读 `perf-log.ts` 全文、grep `createPerfLogger` 调用点、`git ls-tree dev` 确认 `dev` 无此文件 | 成立（3 处调用点均无条件启用） |
| 分支与 dev 的关系 | `git rev-list --left-right --count` | ahead 169 / behind 44 |

**二轮复核补充（2026-12-16，第二位评审者）**

| 验证项 | 方法 | 结果 |
| --- | --- | --- |
| 9 个 P0 的代码位置 | 对照 `3fe9b16d4` 逐条读 `tool-bridge.ts`、`registry.ts`、`groups/runtime.ts`、`api.ts`、`server.ts`、`memory.ts`、`session-view.ts`、`message-order.ts`、`event-bridge.ts`、`task-plan.ts`、`service.ts`、`process.ts`、`submit-receipt.ts`、`adapter.ts`、`publish.yml`、`electron-builder.config.ts`、`prebuild.ts`、`verify-delegation-provider.ts` | **全部属实，无误报**。P0-1～P0-6、P0-8、P0-9 完全确认；P0-7 确认第 1、3 点（见该条复核补充），第 2、4 点未核对 |
| P0-1 的 DSH 侧缓解 | 读 `packages/octo-agent-tools/index.js`、`packages/octo-agent-presets/index.js`、`service.ts` 的插件挂载 | 发现初稿未提及的权限映射插件，但它只约束被委派的子 agent，且对无 allow 规则的全局 deny agent 会放弃限制，**不构成反证** |
| P0-3 的触发前提 | 读 `memory.ts` 的 `boundary` 赋值；尝试在本机 DSH 安装目录核对消息 id 生成方式 | `created` 相等确认；id 是否随机**仍无法独立验证**（安装目录未解包） |
| P1 抽查（P1-22/25/27/29/38） | 读 `routes/instance/index.ts`、`schedule.ts`、`approval.ts`、`question.ts`、`session-view.ts`、`artifact-shared.ts` | **5 条全部属实** |
| `packages/opencode` 类型检查 | 在 `packages/opencode` 目录执行 `bunx --bun bun@1.3.13 run typecheck` | **通过**，与主审记录一致 |
| P1-22 的审计断言 | 在 `packages/opencode` 目录执行 `bunx --bun bun@1.3.13 test test/server/httpapi-bridge.test.ts` | **未能运行**：本地 `node_modules/gitlab-ai-provider` 读取失败（ENOENT），测试在加载阶段即报错，0 个用例执行。该项仍待在依赖完整的环境复核 |
| 分支规模与基线 | `git diff --shortstat`、`git rev-list --count`、`git rev-list --left-right --count origin/dev...3fe9b16d4` | 169 commits / 304 files / +73,869 / −918、ahead 169 / behind 44、merge-base，**全部与报告一致** |
| 评审 HEAD 之后的提交 | `git show 72f2e4efc` | 仅涉及前端 dock 逻辑与文档，不影响任何 P0；对 P1-32 与轮询问题的影响见 3.6 节 |

**未验证项（如实记录）**

- 未运行任何测试、构建或打包脚本（可能写文件、起进程、连真实 provider）。
- 二轮复核除上表所列的一次 typecheck 与一次测试尝试外，同样未运行其他测试、构建或打包脚本；P0-5（同一步骤并发执行两次）与 P0-7（进程残留）均为读代码结论，未实际复现。
- P0-7 的第 2、4 点（bridge 泄漏、in-flight 启动竞态）来自方向评审，两轮均未逐行复核。
- P1-22 中"审计断言按现状不可能通过"需在依赖完整的环境于 `packages/opencode` 运行 `bunx --bun bun@1.3.13 test test/server/httpapi-bridge.test.ts` 复核（二轮复核因本地缺依赖未能执行）。
- 涉及 DSH 内部行为的判断（审批是否触发、消息 id 是否 `randomUUID()`、孙进程是否存在、`handle.read` offset 语义）来自方向评审解包 `app.asar` 核对已安装 DSH 运行时包，以及分支自身文档（RISK_REGISTER R-40 等）；本机仓库内未安装 `@deepseek-ai/dsh`，主审无法独立复验。
- `model-stream.ts:90/93/100` 在 provider 不给 `id` 时 `text-start` 的回退 id（`text-${nextIndex}`）与 `text-delta`/`text-end`（`"text"`）不一致，可能留下永不关闭的空块；`model-bridge.ts:314-317` 的 catch 不检查 mapper 是否已发过 `finish`，理论上可能发出两个终止块——均为低置信观察，未列为正式发现。

---

## 附录 A：各方向覆盖说明（已核查且未发现问题的部分）

**运行时生命周期 / 传输**

- transport 的行分帧、pending 表在 exit 时统一 reject（`transport.ts:30-36`）、超时定时器在 resolve/reject 时 clear（`:106-122`）：无泄漏。
- `withSessionLock`（`adapter.ts:130-141`）的串行化与异常释放正确；`onRequest` 用 `removeAllListeners` 保证单 handler。
- `submit`/`reconcilePending` 的幂等与崩溃对账逻辑（`adapter.ts:169-290`）与 `submit-cache.ts` 的 TTL/失败不缓存语义自洽；`findUserMessage` 分页有 `maxEvents` 上限并正确返回 "incomplete"。
- `dispose()`（`adapter.ts:488-500`）只取消本 runtime 拥有的 approvals/questions，会 abort 控制流并等待 streamTask。
- `reclaim`（`service.ts:139-170`）不会回收 `starting` 中的条目，cap 循环在全部繁忙时选择超限而非中断 turn。
- `ensureProfileOnce`（`:123-129`）的并发去重与失败后清理正确；`profileFor` 的 cwd/哈希命名不会让两个 workspace 撞同一 profile。
- `runtimeKey` 用 `\0` 分隔 + `path.resolve`，`getRuntime` 的 pending 前缀匹配不会跨 workspace 误命中。
- `control.ts` 的错误映射（404→not-found、409→busy）与 `classify` 一致；`session-view.ts` 的 busy/idle 调用点成对（除 P1-2 所述语义问题）。

**任务 / 幂等 / 并发**

- `TaskRegistry.claim` 的 status CAS 本身是原子的（单条 `UPDATE … WHERE id AND status`），**单进程内** claim/complete/fail/cancel 全同步不会交错——P1-8/P1-9 的成立前提是两个 opencode 进程共享同一个 DB 文件（这是本分支明确支持的部署形态）。
- `SubmitReceiptStore.begin` 用 `Database.transaction(..., {behavior:"immediate"})` 做了 check-and-insert，跨进程互斥成立；同进程内重复 key 正确落到 conflict/pending/复用回执三条分支；payload hash 冲突检测覆盖"同 key 异 payload"。
- `findUserMessage` 分页、`incomplete` 不猜（fail-closed）、`prune` 解析 JSON 判断 pending 且解析失败保留——逻辑正确，测试也确实断言了。
- 状态机：无自环/环依赖（`validate:140-152`）、side-effect 步骤不可关闭 verify、queued 依赖失败派生 blocked、complete/fail 对非 running 抛错、complete 幂等（同 fence 重试返回状态）、`fail` 不覆盖 succeeded/cancelled——顺序语义都正确。
- `resume` 对副作用步骤置 `resumeBlocked`、`forceStep` 需要显式确认、`recoverInterruptedPlans` 跳过 paused plan——语义正确（问题在触发时机）。
- 副作用步骤的可信证据校验（fence 匹配、exitCode、command 一致性）在单步骤单 claim 场景下有效。
- `submit-cache` 的"失败不缓存"、pending 条目不参与 TTL 淘汰，实现正确。
- `approval.ts` 的 fail-closed 默认（未映射会话 → `cancelled`、无人值守策略只放行显式 allow）正确；`inflight` 的 finally 清理正确（除 P1-13 的窗口）。
- `agent-tasks.ts` 的 `load()` 对归属做了目录校验（`ownedBy`），但 mapping 缺失时放行——已计入 P2 同类问题。

**流式 / 读模型**

- 分页 off-by-one：`collectRuntimeEvents`（`session-view.ts:399-416`）与 `runRefresh`（`read-model.ts:190-198`）对"offset 为包含式首 seq"的语义正确（满页时 `next = last.seq + 1`，不满页即停；`runRefresh` 对 `seq <= base.lastSeq` 的重读事件做了跳过）。
- id 契约（committed 路径）：commit 走 `toWithParts`，part id 与历史读一致（`prt_${messageID}_${n}`）；临时行 id 用 DSH block index，commit 时随消息一起删除，不冲突。
- 消息/事件流不泄漏跨会话、跨工作区：插件按 subscriber 的 sessionId 过滤，控制面帧带 sessionId；桥接器每条事件都重新解析 mapping 并发布到该会话自己的 directory 实例。
- `StreamChunk` 契约：`model-stream.ts` 的输出与 DSH `dsh-llm/src/types.ts` 的 `StreamChunk`（block-start / text-delta / reasoning-delta / tool-call-delta / block-end / usage / finish）一致；`tool-call` 与 `tool-input-*` 的去重避免了重复执行工具；`terminated` 保证正常路径只有一个终止 `finish`。
- `committed` 集合与 `turn.started` 的配合：只有 `assistant/message` 结算会静音迟到 chunk，user/system 提交不会误伤。
- 服务端 SSE 未关闭流：Hono 路由 `finally stop()`、HttpApi 路由 `Stream.ensuring` + 请求作用域内 eager 订阅，断连时都能释放；`writeSSE` 逐条 await，有 backpressure。
- app 侧 reducer 的 `existing?.endsWith(delta)` 去重（`event-reducer.ts:393`）会吞掉合法的重复 delta，但该代码在 `dev` 上已存在、非本分支引入。

**安全**

- 桥的鉴权与监听面：`startToolBridge/startMcpBridge/startModelBridge/startAgentBridge/startTaskBridge` 全部 `127.0.0.1` + `Bearer ${randomUUID()}`（`service.ts:427-433`），每条路由（含 `/stream`、控制面全部路由）都先校验 token，无例外路由；token 只经 env 传给 DSH 子进程，未见日志打印。
- 未知会话 fail-closed：`Approvals.request`（`approval.ts:78-83`）对未映射会话返回 `cancelled`；`Questions.request`（`question.ts:46-50`）返回 `{cancelled:true}`；策略路径 `evaluate` 默认 `ask` → `rejected`。
- 审批不会自动放行：`Permission.ask` 只在 ruleset/approved 命中 allow 时静默通过，其余必须 deferred 被 reply；无超时自动批准；`cancelSession` 用 reject 收口。
- 审批身份：reply 路由虽不校验 sessionID，但 `Permission.reply` 走 `InstanceState`，跨实例/跨 workspace 的 requestID 查不到即 no-op，未构成越权回答。
- 记忆提取的敏感数据：`memory/extract.ts:264-273` 只取 `type === "text"` 的 part 且过 `persist.redactSecrets`；`memory.ts` 无路径拼接外部输入。
- 附件物化：`assetName`（`session-view.ts:562-566`）用 `[^a-zA-Z0-9._-]` 白名单清洗文件名，无 `../` 穿越；`toContentBlocksWithAttachments`（`:494-526`）只接受 data: URL，不发起 http 抓取，无 SSRF。
- MCP 写入面：桥只读配置 + `ctx.mcpManager.register`（内存注册），不写产品配置文件；`startAuth` 校验服务器存在/为 remote/oauth 未禁用，`finishAuth` 要求存在 pending transport，无配置注入/覆盖写。
- DSH 预设面：profile 显式省略 `danger-full-access`，两个预设都 `approval: ask`（`profile.ts:126-148`）；YAML 值统一 `JSON.stringify`，未见未转义插值导致的 patch 注入。
- 未发现新增凭据泄漏：分支 diff 中未发现 `sk-*` / `AKIA` / `ghp_` / 私钥，测试与脚本里的 token 均为一次性随机或明显的假值（`measure-key`、`matrix-key`、`tool-bridge-token`）。

**路由 / 双后端**

- session 的 list/get/children/todo/diff/messages/create/remove/update/reorder/fork/abort/prompt/prompt_async/portableExport 分支条件、请求与响应形状、RUNTIME_HEADER 基本一致；messages 的游标校验（before 必须配 limit、cursor decode）两边都有。
- 501 策略：Hono `runtimeSessionPolicy` 与 Effect `runtimeUnsupportedResponse` 的负载完全一致，覆盖 share/unshare/share-preview/init/summarize/shell。
- CORS exposedHeaders 两边已对齐（含 Link、X-Next-Cursor、X-Opencode-Invalid-Messages）。
- receipt 端点：两个后端实现一致，公开 spec 经 `public.ts` 的 `PathParameterSchemas` 把 sessionID 归一为同一 pattern，SDK 的 `SessionReceiptResponses` 与 group 契约一致。
- 生成的 SDK：`sdk.gen.ts` / `types.gen.ts` 看起来是重新生成的产物（commit `7c7678229`），未发现手写逻辑；新增 `AgentTask*`/`Runtime*`/`ScheduleUpdate*`/`SessionReceipt` 类型与 group 契约一致（唯一偏差见 P1-25 的 null 剥离）。
- schedule 其余路由（list/create/remove/history/setEnabled/run）两边一致，history 新增的 task_id/agent 两边都有；portableProgress 的 operationID minLength 已对齐。
- 测试：`history-message-tolerance.test.ts` 对两个后端的断言一致且与实现相符；`httpapi-receipt.test.ts` 覆盖两个后端的三种状态（但只测 messageID 形式，未测 key 形式）。

**前端**

- `queue.ts` 的去重/丢项/优先级：逐条核对 `push`（同 key 合并 opts、优先级提升时 delete+set）、`take(2)`（high 组在前、同组保持 Map 插入序）、`drain` 的 `finally`（paused 短路、`root || queued.size` 才 reschedule，无忙循环）、`clear/dispose` 的 generation 取消探针——未发现重复项或丢项，`queue.test.ts` 的 11 个用例覆盖了这些路径。`queue.refresh()` / `drain` 里的 `input.bootstrap()` 分支在生产代码中无调用者（`root` 恒为 false），"bootstrap reject → drain 重试风暴"的风险不存在。
- 定时器 / AbortController / 订阅清理：`global-sdk.tsx` 的 heartbeat watchdog、`cancelBackoff`、`abort.signal` 监听（finally 里 removeEventListener）、`generation` 防双循环、`onCleanup(stop+abort+flush)` 都成对；`global-sync.tsx` 的 eventFrame/eventTimer、unsub、queue.dispose()、children.disposeDirectory 都有 onCleanup；`sync.tsx` 的 unsubReconnect、`watchAgentTask` 的 `active + abort.abort()`、`session-task-plan` 的 timer/unwatch/disposed 均在 onCleanup 里全清。
- child-store 的 pin/unpin 配平：`loadSessions`、`bootstrapInstance`、`pinForOwner` 三套计数互不干扰；`disposeDirectory` 在 pinned/booting/loadingSessions 时拒绝回收；`bootstrap:false` 的 `child()` 不会误触发 bootstrap。
- `directoryTargets` 双写（`/var` vs `/private/var`）：匹配逻辑正确，同一事件 fan-out 到多个 store 时每个 store 只应用一次。
- `mergeSessionStatusSnapshot`：`before` 在请求前快照、`current` 在响应后读取、`trustIncoming` 只在重连补拉时为真，测试覆盖了"在途被事件改过"和"旧 idle 快照不覆盖本地 busy"。
- `mergeOptimisticPage` / `resolveMessagePage` / `runInflight` 的纯逻辑正确（除 P1-31/P1-33 指出的调用点时机问题）。
- Solid 响应式卫生：`session-task-plan` 的 `createEffect(on(...))` 回调内被 `on` untrack 不会自触发；`current = createMemo(...)` 返回稳定的 `[store,setStore]` 引用；`TaskPlanCard` 在 `<Show>` 函数子节点里只创建一次、`<For>` 之外的签收表单状态不会随计划刷新被销毁；`props.plan` 全程走 getter，无解构失活。
- `SessionTaskPlanDock` 双挂载点（`make/index.tsx:6956` fallback 分支与 `:7433` 主分支）互斥，不会出现同一会话两条 SSE + 两个轮询定时器。
- `createSessionMetaLoader` / `inflight-cache`：`read` 命中直返、`force` 链式串行、`finally` 里 `if (inflight.get(key) === promise) delete` 守卫都正确。
- `child-session-restore.ts`：`syncOne` 先 await 再 `loaded.add`、失败/取消清理 in-flight、`isCurrent()` 逐层短路、`failed` 与"不存在"语义分离，逻辑与测试一致。
- `long-task.ts`：模块级 `started` 幂等，不会重复 observe。
- `global-sdk.tsx` 的 delta 丢弃：`staleDeltas` 只在"同帧内同一 part 的第二条 part.updated 覆盖第一条"时写入，而最后一条 part.updated 是全量快照，丢弃其前后的 delta 不会丢内容——不是 bug。

**构建 / 打包 / 测试**

- 打包门禁链路本身（`release.ts:41-42` stage+verify → `package*` verify → afterPack 拷贝）逻辑正确；`verify-runtime-resources.ts` 对 manifest/DSH bin/Node bin/arch/许可/8 个 runtime-plugins 的检查是真实存在性检查，无恒真断言。
- `verify-packaged-runtime.mjs` 的核心断言（`health.node === manifest.node.version && node !== process.execPath`、`rejectsMissingToken`、`sessionItems >= 0`）非恒真；401/health/session-list 走的是真实控制面。
- `turbo.json` 新增的构建链 `@octo-agent-ai/desktop#build → opencode#build → @opencode-ai/app#build → @opencode-ai/sdk#build` 无环（sdk 依赖只有 cross-spawn），包名与 `package.json` 一致（`packages/desktop` 为 `@octo-agent-ai/desktop`，`packages/app` 为 `@opencode-ai/app`）。
- `publish.yml` 的 `if:` 改动（fork 需 `vars.PUBLISH_ENABLED == 'true'`）与 `vars.BETA_REPO` 回退是收紧而非放松，无凭据泄漏。
- server 侧新增测试（httpapi-agent-tasks / httpapi-receipt / history-message-tolerance）走真实 Server app + 真实 DB + 真实路由，flag/env 在 afterEach 还原，质量良好；`task-recovery.test.ts` 是真正的跨进程 SIGKILL 恢复。
- 12 个 runtime 集成测试除 env 门禁外没有重 mock：resilience/service/two-workspaces 等都起真实 DSH + 本地 stub provider；process-env / mode / mcp-bridge / session-map / overlay 等单测直接测实现，未复制实现逻辑。
- `runtime-env.test.ts`（9 例）对 `resolveRuntimeEnv` 的覆盖合理（含 manifest、Electron execPath 拒绝、缺资源降级）。
- `soak-monitor.sh` 的 vmmap 解析失败会写 0，`soak-acceptance` 对 0/NaN 走 fail-safe（判据为 false → DOWNGRADE），不会假通过。
- `THIRD_PARTY_PACKAGES.md` 汇总数字自洽（599 = 各行之和，无 UNKNOWN 包）。

**最新三个移植提交**

- make 页分支专属逻辑完整保留：prompt_async + SubmitReceipts 回执（`make/index.tsx:4695-4743`）、SubmitReceiptStatus / SessionTaskPlanDock（`:6955-6956`、`:7432-7433`）。
- `queue.ts` 的 high 优先级 / 取消纪元 / paused 忙循环短路与 dev 一致，测试随移植；session-meta + inflight-cache 的去重语义与 dev 一致；`syncSession` 仍固定用 `sdk.directory`/`sdk.client`，`loadSessionMeta` 复用同一 client，无跨目录串用。
- `sync.tsx` "失败页不写成空会话"的错误态保留；`resumed` 判定只是恒为 false，不影响正确性。
- `global-sdk` 的 generation / 指数退避+抖动 / `sseMaxRetryAttempts: 1`（SDK 确实支持）/ heartbeat watchdog / stop 打断退避，逻辑自洽；并移除了 dev 上临时的 `[octo:evt]` 诊断日志。
- dev `5cc5556a2` 的 surface 分流在分支上是超集（新增编辑模式与按 surface 过滤列表/历史）；SDK `schedule.update({ id, scheduleUpdatePayload })` 签名与调用一致；SyncEvent.run 默认 publish，`schedule.updated` 能到达客户端；`Schedule.update` 有 `row.directory !== directory` 的目录隔离。
- 运行时安全：worker 走 `runBackgroundEntry` 时会等待 turn、超时 abort、并 `Approvals.registerPolicy`（fail closed）；create 默认 `permission: HEADLESS_DENY`，不会被空规则集绕过。
- dev 的 `1e08b8edb` / `80e36d090` / `ac06734bf` / `b74f5c456` 的**前端**部分（artifact-file-api in-flight 去重、artifact-refresh 请求版本/刷新身份、design-files-panel 版本号、mention/addon-menu truncated 提示）已完整移植，行数与 dev 差异一致。

---

## 附录 B：复核状态清单

**主审已亲自复核（读代码确认成立）**

P0-1、P0-2、P0-3、P0-4、P0-5、P0-6、P0-8、P0-9；P1-20（event-replay 死代码）；4.2（perf-log 默认开启）；4.3（提交信息与内容不符）；以及 `packages/opencode` 类型检查通过、`packages/app` 类型检查失败属环境问题。

**二轮复核补充确认（第二位评审者读代码确认）**

P0-1～P0-6、P0-8、P0-9 的代码位置全部属实；P0-7 的第 1、3 点；P1-22、P1-25、P1-27、P1-29、P1-38；`packages/opencode` 类型检查通过。其中 P0-1、P0-2、P0-3 的严重度前提有补充说明，P1-32 在 `72f2e4efc` 之后仍成立，详见各条目的「复核补充」。

**来自方向评审、主审未逐行复核**

P0-7 的第 2、4 点；3.1～3.8 中除 P1-22/25/27/29/38 外的 P1 条目；第四章全部 P2 条目。这些结论均由方向评审逐行读代码得出并标注了不确定项，可信度较高（二轮抽查的 5 条 P1 全部成立），但建议在动手修复前各自再确认一次上下文。

**需运行测试/环境才能确认**

- P1-22 的"审计断言按现状不可能通过"（需在依赖完整的环境跑 `test/server/httpapi-bridge.test.ts`；二轮复核在本机因缺依赖未能执行）。
- `packages/app` 的类型检查结论（需补装 `@antv/x6`）。
- 涉及 DSH 内部行为的条目（审批触发条件、消息 id 生成、offset 语义、孙进程）——需解包或安装 DSH 运行时后复验；其中"消息 id 是否随机"直接决定 P0-3 的严重度，建议优先确认。

---

## 附录 C：修复进度（长程任务，按批次更新）

> 环境说明：本机 `bun install --frozen-lockfile` 因镜像源缺 `undici@^7.0.0` 失败，依赖 `Server` 的 `test/server/*` 与需要 DSH / Node ≥ 24.9 的集成测试无法在本地运行；`test/runtime/*.test.ts` 中的单元测试、`OCTO_TOOL_BRIDGE_TEST=1` 的工具桥测试与 `bun typecheck` 可在本地验证。

| 批次 | 条目 | 状态 | 改动与验证 |
| --- | --- | --- | --- |
| 1 | P0-2 | 已修复 | `groups/runtime.ts` 补 `InstanceContextMiddleware` / `WorkspaceRoutingMiddleware` / `Authorization`；`handlers/runtime.ts` 改用 `(yield* InstanceState.context).directory` 取 runtime。**待办**：补 `app({password})` → 401 的测试（本机无法运行 `httpapi-bridge.test.ts`） |
| 1 | P0-3 | 已修复 | `memory.ts` 的 `created` 在整个投影内严格递增（`nextCreated`）；`session-view.ts` 游标过滤改用与排序相同的 `localeCompare`；`event-bridge.ts` 流式临时行 `created` 取 user 时间 +1。新增 `memory.test.ts` 用例，更新 `session-view.test.ts` 两处断言（原断言把"助手行与 user 行同时间"写成了预期） |
| 1 | P0-4 | 已修复 | `event-bridge.ts` 的 `streams` 统一以 `event.sessionId` 为键，`attempt.end` 清理改用 `mapping.octoSessionID`；同时修复 4.1 节 `toolCalls` 在无 claim 时不释放的泄漏。新增 `event-bridge.test.ts`（修复前 2 个临时行 → 失败，修复后 1 个） |
| 1 | P0-9 | 已修复 | `verify-delegation-provider.ts`：`exit(0)` 移出 `finally`，新增 4 项断言（子会话存在、`subagentCalls ≥ 1`、0 broken、漂移为空），任一不满足或异常均非零退出；`RISK_REGISTER.md` R-44 与 `RELEASE_CHECKLIST.md` 对应行降级为"待重跑" |
| 1 | P0-1 | 已修复 | `tool-bridge.ts` 重写：工具可见性改为 `registry.tools({agent, providerID, modelID})` + `Permission.disabled`（与 in-tree 一致）；`ctx.ask` 接入 `Permission.ask` 并带上 agent 规则集；未知会话一律拒绝；`DEFAULT_TOOL_ALLOWLIST` 移除 3 个 insight 专属工具；`service.ts` 与两个脚本向桥传入 provider/model。**行为变化**：默认 agent `octo_ai` 本身拒绝 `websearch` / `extract_document` / `load_components_docs`，因此默认会话下桥不再暴露这些工具（与 in-tree 行为一致）。`tool-bridge.test.ts` 重写为 6 个用例（含审批往返：工具发起请求 → 产品收到 `permission.asked` → 用户拒绝 → 调用失败） |
| 1 | P1-27（提前） | 已修复 | `approval.ts` 交互式审批改为携带 `Permission.merge(agent.permission)`，agent 级 `deny` 直接拒绝、`allow` 静默通过，只有未匹配的规则才等待用户；DSH 工具名与产品权限键不一致时两个键都检查。`approval.test.ts` 新增 2 个用例，共 7 个通过 |
| 1 | P1-37（部分） | 已修复 | 新增 `test/runtime/fixtures/node-bin.ts`：找不到 Node ≥ 24.9 时带原因跳过；`multi-workspace.test.ts` 与 `approval-adapter.test.ts` 改用该门禁，环境变量逐键还原（不再整体替换 `process.env`），LRU 用例改为断言被淘汰的具体工作区 |
| 1 | P0-6 | 已修复 | 与评审建议的"超龄降级"不同，采用可证明的对账：占位符在 `begin` 时记录提示词文本哈希与预留时间（`placeholderFor`），重试时在事件日志中按"预留之后 + 文本一致"识别自己的消息；日志完整读完、会话空闲且预留之后没有任何 user 消息，即可证明未入队并安全重试（对修复前遗留的旧占位符同样有效，因为用的是行创建时间）。对账逻辑收敛为 `reconcilePendingReceipt` 单一实现（顺带解决 P1-15：回执接口原来 fail-open）；`idempotency/pending` 在两个后端共 4 处映射为 409 `IdempotencyPending`（带可读 message），不再是 500。`submit-receipt.test.ts` 重写为 11 个用例 |
+| 1 | P0-5 | 已修复 | 只按目录过滤不够（同目录切换模型仍会抢跑），因此改为按**持有进程**判断：`claim` 记录 `ownerPid`，`recoverInterruptedPlans` 跳过"仍有存活进程持有的运行中步骤"的计划，只恢复持有进程已死的；自动续跑只针对 `plan.sessionID` 映射到本 runtime 目录的计划，并用映射的 DSH 会话 id 提交（原来直接用产品 id，fork 会话会提交到不存在的 DSH 会话）；runtime entry 改为在续跑入队**之前**注册，`markRuntimeBusy` 不再被丢弃（P1-2a）。`task-plan.test.ts` 新增 2 个用例；`phase-e.integration.test.ts` 原先靠"启动时恢复仍在执行的步骤"这一错误行为通过，已改为显式模拟持有进程死亡 |
| 2 | P0-7 | 已修复 | `process.ts`：握手超时 / 握手前退出 / 握手行解析失败 / spawn 出错四条路径都会 `SIGKILL` 子进程，并常驻 `error` 监听避免打挂宿主；`adapter.ts`：`initialize` 失败时释放子进程；`service.ts`：启动过程中任一步失败都会关闭已启动的 bridge 与子进程，启动期间收到停止请求的 runtime 在启动完成后直接释放而不是注册（`stopping` 集合），并在第一个 runtime 注册后安装 `SIGINT` / `SIGTERM` 处理（先 `stopRuntime` 再退出）；`index.ts` 退出前调用 `stopRuntime()`。新增 `process.test.ts`（修复前 2 个用例均失败、修复后通过）；`multi-workspace.test.ts` 清理钩子超时放宽到 60s。**未做**：独立进程组（`detached` + `kill(-pid)`）清理孙进程，评审将其列为建议而非缺陷，留待 P1 |
| 2 | P0-8 | 已修复（CI 仍需配置） | `publish.yml`：新增"Stage DSH runtime resources"（资源位置取自仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN`）与"Verify DSH runtime resources"两步，两个打包步骤由 `npx electron-builder` 改为 `bun run package:prod\|beta …`，不再绕过门禁。`RELEASE_CHECKLIST.md:32` 由"通过"改为"发布前待验证"并说明原因。**仍需人工完成**：DSH 闭包不在 npm 上，需在仓库变量中配置其来源后实际触发一次流水线；本机无法验证流水线运行结果 |
| 3 | P1-3 | 已修复 | `transport.ts`：`child` / `stdin` 上的 `error` 事件统一走 `close()`（拒绝所有挂起请求并标记关闭），不再成为未捕获异常；所有写入经 `write()`，写入失败同样关闭。`transport.test.ts` 新增 2 个用例 |
| 3 | P1-4 | 部分修复 | `initialize` 增加 30s 超时（`INITIALIZE_TIMEOUT_MS`），超时后释放子进程。**未做**：prompt / wait / resume 的超时与 AbortSignal（需按 HTTP 请求生命周期贯通，留后续批次） |
| 3 | P1-13 | 已修复 | `approval.ts` 与 `question.ts` 在真正注册审批 / 提问之前复查是否已被取消，取消先到则不再注册；取消后的回复失败改为记录日志而不是吞掉 |
| 3 | P1-21 | 已修复 | 删除会话只停止拥有该会话的 runtime（`stopRuntimeEntry`），同目录其它 runtime 继续服务 |
| 3 | P1-29 | 已修复 | `Questions.request` 先检查无人值守策略，非显式允许即取消；`abortRuntimeSession` 同时取消问题坞中的提问；`entry.ts` 超时路径改为等中止完成后再清除策略。`question.test.ts` 新增 1 个用例 |
| 3 | P1-30 | 已修复 | `packages/octo-mcp-bridge/index.js` 的 `sync()` 会注销已从配置中消失或被停用的服务器 |
| 3 | P1-10 | 已修复（fail-closed） | 领取记录改为每会话一个集合；工具结果不带步骤 id，同一会话同时执行多个步骤时无法归属，此时不再记录证据，而不是记到错误的步骤上。副作用：模型在同一会话并行执行多个副作用步骤时，这些步骤无法凭证据完成 |
| 3 | P1-11 | 已修复 | "继续"的幂等键去掉会随 `resume` 变化的 running 计数，并在中止当前回合之后再 `resume`；前端每次点击生成独立幂等键；`idempotency/pending` 已映射为 409（见 P0-6） |
| 3 | P1-12 | 已修复（按操作区分） | `resume` / `cancel` 只允许计划所属会话经模型工具调用；claim / complete / fail / checkpoint 保持对委派子会话开放（步骤由子会话执行，强制归属会阻断委派流程）；`checkpoint` 拒绝写入非运行中的步骤。**未做**：按会话对其它操作做归属校验 |
| 3 | 游标用例间歇性失败 | 已修复（真实缺陷） | 根因：`TaskRegistry.list` 只按 `created_at` 倒序且无第二排序键，同一毫秒创建的两行顺序由数据库任意决定，分页游标同样受影响。修复：进程内 `created_at` 严格递增，查询以 `rowid` 作为第二排序键。修复前约 20~30% 的运行失败，修复后连续 15 次运行无失败 |
| 4 | P1-5 | 已修复 | `control.ts`：请求加 30s 超时；SSE 坏帧跳过而非终止流；流结束时释放 reader。`adapter.ts`：控制面流断开后按 250ms→10s 退避重连并记录日志，不再吞掉异常 |
| 4 | P1-6 | 已修复 | `resolveProviderModel` 的"有凭据"判定纳入 `auth.json`（`Auth.all()`）与 `*_API_KEY` 环境变量；`provider-default.test.ts` 新增 1 个用例 |
| 4 | P1-7 | 已修复 | `profile.ts` 插件软链先比对目标，不一致则删除重建；链接失败改为报错而不是静默忽略。**未做**：配置文件原子写 |
| 5 | P1-25 | 已修复 | Hono 日程更新把 `null` 原样传给服务层（清除覆盖）；`public.ts` 为 `ScheduleUpdate` 的 `agent` / `model` 恢复 null；重新生成 SDK（`ScheduleUpdatePayload` 现为 `string \| null`、`ScheduleModel \| null`） |
| 5 | P1-31 | 已修复 | `sync.tsx` 的 busy 状态改为在请求**发出时**采样，并与响应时的状态取或 |
| 5 | P1-32 | 已修复 | `session-task-plan.tsx` 的 `run` 增加会话代数护栏，响应落地时会话已切换则丢弃；清理时重置计划与忙碌状态 |
| 5 | P1-33 | 已修复 | `loadMessages` 接受 `force`，强制重取不再被 `meta.loading` 吞掉 |
| 6 | P1-24 | 已修复 | Hono 单条消息路由补上 DSH 会话分支（与 `getRuntimeMessage` 一致，带 `RUNTIME_HEADER`） |
| 6 | P1-23 | 已修复 | Hono command 路由补上与 Effect 相同的 runtime 分支（`/goal` 展开后走 prompt，其余走 `commandRuntimeSession`，不支持时返回相同的 501 负载） |
| 6 | P1-39 | 已修复 | `Schedule.update` 在请求中的调度规格与已存值相同时不重新校验、不重算下次运行时间（编辑已触发的一次性任务只改名/提示词即可保存）；`sameSpec` 辅助函数；`schedule.test.ts` 新增 1 个用例 |
| 6 | P1-40 | 已修复 | 移植 dev 提交 `a64bea085`：`message-v2.ts` 的 `normalizeTokens`，并移植其 `session-messages.test.ts`（7 个用例通过） |
| 6 | P1-22 | 已修复 | 新增 `routes/instance/agent-tasks.ts`（Hono 侧 8 条路由，行为与 Effect handler 对齐），注册到 instance 路由；`httpapi-bridge.test.ts` 的路由覆盖与参数一致两项现在通过 |
| 7 | P1-18 | 已修复 | `model-bridge.ts` 改用 `res.on("close")` 并在读请求体之前注册；流式写入处理 `drain` 背压 |
| 7 | P1-17 | 已修复 | 分页前先执行增量 `refreshSessionProjection`，使窗口基于真实尾部而非过期 `lastSeq` |
| 7 | P1-16 | 已修复 | `toWithParts` 新增 `parentID` 选项；事件桥按会话缓冲本步骤的 `tool/call`、`tool/result`，提交助手消息时一并投影并传入真实父消息 id，使实时行与历史投影一致 |
| 7 | P1-20 | 已修复（删除） | 删除 `server/event-replay.ts` 及 `bus/index.ts`、`bus/global.ts` 两处只写不读的记录调用（dev 上本无此模块）；修正 R-71 / FINAL_ACCEPTANCE 中关于 event-replay 已移植的表述 |
| 7 | P1-19 | 已修复 | 控制面 SSE 帧按 `(sessionId, attemptId, revision)` 去重（上限 5000 条，超限裁剪），重连重放不再重复投递 delta |
| 7 | P1-1 | 已修复 | `AgentRuntime` 暴露 `onExit` 与 `alive`；service 在注册时订阅退出事件，崩溃后移除 entry、清理 owner 并释放；`getRuntime`/`startRuntime` 不再复用已崩溃的 runtime |
| 7 | P1-2 | 已修复 | 忙碌标记改为按 DSH 会话的 `turns` Map + 时间戳（6 小时兜底），忙/闲按会话释放；空闲通知、同步/异步提交、自动续跑都传会话 id |
| 7 | —（环境缺陷） | 已修复 | `assertNodeRuntime` 原在 `exit` 事件上解析版本，stdout 尚未读完时偶发得到空串；改为在 `close` 事件解析。运行时测试 156 通过、连续 3 轮 0 失败 |
| 8 | P1-4（其余） | 已修复（超时） | `wait` 30 分钟、`resume` / `session/prompt` 30 秒超时；**未做**：HTTP 请求断开驱动的 AbortSignal |
| 8 | P1-8 / P1-9 | 已修复 | `task-plan.ts` 的读写操作（claim / complete / fail / checkpoint / milestone / pause / resume / forceStep / approveStep / cancel / create 与 auto-continue 状态）包进 `Database.transaction(..., { behavior: "immediate" })`，跨进程检查-写入串行化 |
| 8 | P1-14 | 部分修复 | 运行步骤增加 6 小时租约兜底（`hasExpiredLease`），service 每 5 分钟清扫一次过期/持有者已死的运行步骤；无心跳精细化 |
| 8 | P1-26 | 已修复 | 同步 prompt 在 wait 后只读取投影水位之后的事件，不再全量重读重投影 |
| 8 | P1-28 | 部分修复 | 无人值守策略：去掉通配 `*: allow` 兜底、按 DSH 工具名与产品权限键双向判定；**未做**：headless 会话改用 `read-only` 预设 |
| 8 | P1-34 | 已配置（待仓库变量） | `test.yml` 增加 `dsh-runtime` job（`vars.OCTO_DSH_SOURCE` / `vars.OCTO_DSH_NODE_BIN` 存在时运行 `test/runtime`，300s 超时，开启 tool-bridge/model-matrix）；本机无法验证 CI 运行 |
| 8 | P1-35 | 已修复 | `afterPack` 校验 `manifest.arch === context.arch`；`verify-packaged-runtime` 比较随包 Node 的 `process.arch` 与宿主 |
| 8 | P1-36 | 已修复 | `soak-acceptance.mjs` 支持 `--log`：要求有 SOAK 汇总、无 `MEASURE_FAILED`、`failures=0`、`turns>0`、`restarts>0` 才可 CLOSE；`measure-runtime.ts` 单轮 wait 超时 5 分钟、有失败非零退出 |
| 8 | P1-37 | 部分修复 | 硬编码 `/usr/local/bin/node` 的测试/脚本改为 `OCTO_NODE_BIN ?? Bun.which("node") ?? "node"`；**未做**：12 个集成测试的 XDG/env 还原 |
| 8 | P1-38 | 已修复 | 移植 dev 的 artifact 递归扫描（排除依赖目录、深度/数量/耗时上限、`truncated`，`artifact.recursive_exclude` 配置，两套后端透传），保留本分支的 DSH 附件物化；`artifact-shared.test.ts` 12 pass |
| 8 | P2（部分） | 已修复 | `electron-runtime-smoke.cjs` 恒真断言改为比较 Node 二进制实际版本；`verify-packaged-runtime.mjs` 去掉恒真的 `licenseAssets === 6`；perf-log 默认关闭（仅 dev 或显式开启）、long-task 观测器同门控、queue 调试日志仅 dev；queue.test.ts 的 describe 归位；`electron-builder.config.ts` 删除死的 resources 排除；`build-node.ts` 缺插件改为报错；`sync.tsx` 乐观更新生产实现统一走导出纯函数、`clearMeta` 清除 error |
| 9 | P0-1（补充） | 已修复 | 集成测试暴露：桥的 `/runtime/tool/list` 只按默认 agent 过滤会让其它 agent 显式允许的工具无法注册。改为注册所有 agent 可见工具的并集，执行时仍按会话 agent 校验；更新 R-53 集成测试（移除对已删除 insight 专属工具与 provider 相关 websearch 的旧断言） |
| — | 其余 P2 | 未完成 | 4.5 节的部分性能/路由/前端项与文档声明仍有未处理 |

### 自测记录（2026-12-16，最终 HEAD 改动集）

| 项目 | 命令/环境 | 结果 |
| --- | --- | --- |
| `packages/opencode` 类型检查 | `bunx --bun bun@1.3.13 run typecheck` | 通过 |
| 真实 DSH 运行时测试 | `OCTO_DSH_BIN=…/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js OCTO_NODE_BIN=…/runtime/node/bin/node OCTO_TOOL_BRIDGE_TEST=1 test test/runtime --timeout 300000` | **202 pass / 8 skip / 0 fail**（8 skip 为 `OCTO_MODEL_MATRIX_TEST` 门禁；开启后 `model-matrix.test.ts` 6 pass / 0 fail） |
| 调度测试 | `test test/schedule` | 31 pass / 0 fail |
| 服务器测试（类型/路由/回执/bridge） | `test test/server` | 262 pass / 11 fail；11 个失败在未改动 HEAD 上同样存在（CORS、UI fallback、Studio board、MCP、SDK streaming、catalog），非本次引入 |
| `packages/app` 类型检查 | `bunx --bun bun@1.3.13 run typecheck` | 通过 |
| 前端相关测试 | `agent-task.test.ts`、`sync-optimistic.test.ts`、`queue.test.ts` | 全部通过；`schedule-create-dialog.test.tsx` 因 Solid SSR 导出环境问题无法运行（与本次改动无关） |
| SDK 生成 | `bun packages/sdk/js/script/build.ts` | 成功；`ScheduleUpdatePayload` 的 `agent` / `model` 现可为 `null` |
| 其余制品级验证 | 打包、CI 流水线、真实 provider 委派脚本、8h soak | **本机/本环境无法验证**，需按附录中相关条目的「待重跑」说明补做 |
