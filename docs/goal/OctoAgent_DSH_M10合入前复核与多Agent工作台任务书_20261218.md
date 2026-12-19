# OctoAgent DSH M10 任务书：合入前复核、底座升级与多 Agent 工作台

- 日期：2026-12-18
- 仓库：`MyHeavenDyf/UXAI`　分支：`exp/harness-base-switch`　HEAD：`02bd77c9c`（M9 第十四轮）
- 对比基线：`origin/dev` = `a21551ee0`（2026-12-18 fetch）；本分支**领先 283、落后 195 个提交**；`packages/app/octoapp` 差异 **183 个文件**，`packages/opencode/src` 差异 **98 个文件**
- 锁定 DSH：`@deepseek-ai/dsh@0.2.2-rc.5`（`.tmp/dsh`；打包脚本 `EXPECTED_DSH` 同版本）；本机安装版 `0.3.0-rc.2` 仅用于能力对照
- **已确认决策（2026-12-18，用户）**：**D1 = 升级到 DSH `0.3.0-rc.2`（是）**；**D2 = 多 Agent 工作台建在 DSH 原生能力上**（`ctx.agentTeams` / `ctx.goals` / `ctx.jobs` / `dsh-timeline` / workflow / deliverables，自有 task-plan 退化为薄适配层）；**D3 = 合入判断与工作台验收分离**（采纳 GPT 建议）。三条决策已写入 §16，阶段排序与闸门据此调整（§2）。
- 输入材料：
  1. GPT 评审《OctoAgent DSH M9 代码评审与多 Agent UI 差距分析》（2026-12-18，231 行，sha256 `d84ec297…3940a5`，源文件位于用户 `~/Downloads`）
  2. 本方评审《exp-harness-base-switch 分支评审：DSH 能力差距、UI 缺口与下一步计划》（2026-12-18，`docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md`）
  3. 仓内账本：`PROGRESS.md` / `TEST_MATRIX.md` / `RISK_REGISTER.md` / `RELEASE_CHECKLIST.md` / `FINAL_ACCEPTANCE.md` / `CAPABILITY_MAP.md` / `DEV_SYNC_MATRIX.md` / `TRIAL_MERGE_CONFLICTS.md`；M8、M9 任务书
- 证据分级：**✅ 已核验**（本次逐条读码/命令复现，行号可复查）｜**◻ 待复现**（静态判断，需先写复现测试）｜**▲ 任务书条目未执行且未登记遗留**
- 结论：**M9 的可靠性主体可信，但任务书 M9-J 范围内的 M9-38 未执行、也未登记为遗留，且合入前仍有两个 P0 需要复现或反证。D1/D2/D3 已确认后，关键路径变为：M10-0 + M10-A（合入前复核，仍在 0.2.2 上）→ M10-B（DSH 0.3 升级，必做）→ M10-C（按 D2 收敛到原生）→ M10-E…H（工作台）；工作台不作为底座合入的前置条件（D3）。**

---

## 0. 总体判断

1. M9 已补齐停止确认、崩溃恢复、模型切换、图片转发、人工处置等关键路径，真实 DSH 下 `test/runtime` 504 pass / 0 fail。
2. 用户仍无法回答四个问题：**谁在执行、为什么卡住、哪些任务受影响、交付物是否通过验证**——这是 M9-F…M9-I 未开始的直接后果。
3. 合入判断与工作台验收必须分开（采纳 GPT 建议）：底座合入看数据安全、操作幂等、权限与主线回归；工作台按产品里程碑验收。
4. 本方评审发现的最大差距不在"少做功能"，而在**版本与组合**：锁定 `0.2.2-rc.5` 与当前 `0.3.0-rc.2` 之间有 54 个新包、8 个包改名/移除；profile 只挂 `dsh-base + dsh-sdk-app`，web-app bundle 的统计/大纲/日志导出/workspace changes/终端与作业控制器一概未挂。**升级影响面经两侧源码核验后比预想小**：`sessionPersistence`（`create/open/list` + `SessionHandle`）、`sessionController` 主体、SDK JSON-RPC 方法集、Session 事件名与载荷、会话格式版本（仍为 4）均未变；真正要改的是 `ctx.tools.definitions()` → `getAll()`、`sessionController.modelCatalog()` → `ctx.modelController.catalog()`、`ImageRequestTarget` 字段、profile 的 `mcp-manager` / `agent-preset-registry` 行冲突、`skill-filesystem` 覆盖、Node 引擎与打包源（详见 **附录 C**）。
5. 分支与 `dev` 的差距比账本记录的大：旧账本与陈旧的本地引用记 132，GPT 记 193，fetch 后实测 **195 提交 / 183 个 UI 文件 / 98 个 opencode src 文件**；dev 仍在持续合入（model-status、memory、studio、schedule、Session 加载性能），集成窗口在收窄。
6. **D1/D2/D3 确认后的影响**：升级从"待定 spike"变为**必做里程碑**，且 D2（工作台建在原生）意味着 M10-C 的去重方向已定、不能继续扩展自建编排层；升级改变了工具注册表、模型目录、preset 挂载与 profile 组成（附录 C），因此 **M10-0/M10-A 的 AT 清单仍须在 0.3 上重跑一遍**。合入评估仍只看可靠性/安全/主线回归（D3），不把工作台作为前置。

---

## 1. 与 GPT 评审的关系：采纳 / 修正 / 补充 / 不采纳

### 1.1 采纳（本次已核验成立）

| GPT 条目 | 核验结果 |
|---|---|
| P0-01 获取 Runtime 失败可能放行会话删除 | ✅ `session-view.ts:1043-1044` 把 `runtimeForSession` 的任何异常 `.catch(() => undefined)` 后返回 `no-runtime`；`:1545-1550` 仅对 `unconfirmed` 拒绝，`no-runtime` 记警告继续；`:1552-1561` 随后 `rmSync` 日志目录。R-108 接受的只是"本机确实无 runtime"，不是"查询失败" |
| P0-02 重叠停止可能提前开放提交 | ✅ `submit-gate.ts:18` 的 `stopping` 是布尔而非计数；`:59-71` `beginStop/endStop` 无令牌；`:31-34` `release` 在 `inflight===0 && !stopping` 时删条目；`session-view.ts:1040/1077` 在 `finally` 里 `endStop`。先结束者会清掉后结束者的闸门 |
| P1-02 MCP 插件不传 sessionId（R-106） | ✅ `packages/octo-mcp-bridge/index.js:133` 固定 `GET /runtime/mcp/list`（无 `sessionId`），宿主侧的 `?sessionId=` 过滤在生产不生效 |
| P1-03 事件桥"空 attempt 提交"与迟到分片 | ✅ `event-bridge.ts:754` `state?.attemptID ?? ""` 会以空 attempt 记 `committed`；`:497` 的抑制条件按 `(sessionId, attemptID)` 精确匹配，空 attempt 的标记**匹配不到**带 attemptId 的迟到分片 |
| P1-04 R-102 / R-105 | ✅ `packages/app/octoapp/context/agent-task.ts:164` `planOf` 只取 `.plan`，丢弃 `ok`/`reason`；`needs-operator` 无聚合入口 |
| P1-06 与 dev 差异扩大、缺 `UI_PARITY.md` | ✅ 刷新后落后 195 提交 / 183 UI 文件；`UI_PARITY.md` 不存在 |
| P2-01 `octo-task-bridge` 仍在 staging（R-109） | ✅ `packages/desktop/scripts/stage-runtime-resources.ts:89` |
| §4 会话接口限制表 | ✅ 与 `runtime/capability.ts:27,34,38-43` 一致；`session-view.ts:1391-1439` 证实消息删除/编辑/撤回/revert 只改产品显示层，DSH 上下文不变 |
| §5.1 现有拓扑局限 | ✅ `agent-topology.tsx:29-33` 无会话 ID 时按 agent 名兜底；`:63` 运行态只看 `step.status === "running"`；`:66` 无步骤的 owner 节点被过滤 |
| §4 控制面 `capabilities` 只探服务存在 | ✅ `octo-runtime/index.js:456-467` 全部是 `ctx.get(x) !== undefined` |
| §8 验收清单 AT-01…AT-13 | 采纳为本任务书验收基线（见 §14） |
| 建议：合入判断与工作台验收分开；M14（dev 对齐）立即并行 | 采纳为闸门设计（§2）与 M10-I |

### 1.2 修正（方向对，表述或定位需调整）

| GPT 条目 | 修正 |
|---|---|
| P1-01 "显式切换后写入会话路由，忙碌或未传 route 时可能取进程默认值" | `service.ts:1075-1079` 记录的是**实际运行的路由**（owner 的路由），不是"默认值覆盖"，这一设计是 M9-03 的正确结论。真正的问题是**意图与实际不一致且无提示**：会话忙时用户选 N、实际跑 M（`service.ts:1097-1104`），以及无 route 时回落默认 runtime 并落库（`:1105-1115`）。验收要核对**实际 provider 请求**，而不只是路由表 |
| P1-03 定位为"回归风险" | 更严重的是**任务书条目静默漏做**：M9-38 只出现在 M9 任务书 §12（`:290`，要求"改为记录该会话流已过期直到下一个 attempt/turn 开始"），代码里没有该机制（只有空 attempt 标记）；而 M9 任务书 §19 执行记录、提交说明、`PROGRESS.md`、`TEST_MATRIX.md`、`RISK_REGISTER.md` **均未提及 M9-38**，既没记完成也没记遗留。应按"未执行"补做并补登，而不是当作回归 |
| §4 "Agent Teams / Jobs 未完整开放" | 根因不是 DSH 缺能力：`dsh-base` 已挂 `dsh-goal` / `dsh-goal-round-driver` / `dsh-plan-mode` / `dsh-jobs-local` / `dsh-workflow-ptc` / `dsh-agent-team` / `dsh-tool-agent-team`（✅ 读 `.tmp/dsh/.../dsh-base/cordis.patch.yml`）。未开放的是**产品侧入口与组合**，且产品自建了同类能力（见 §1.3） |
| §6 "落后 193 个提交" | 与实测同量级：本地 `origin/dev` 引用此前陈旧（`e0b2600b4`，对应 132），2026-12-18 fetch 后为 `a21551ee0`、**195**。**旧账本与 `DEV_SYNC_MATRIX.md` 的 132 是陈旧引用造成的低估**，需在 M10-I-1 重算并更新 |
| §1 完成度百分比（75% 等） | 无权重与计分基准，**不作为验收依据**；改用"AT 达成率 + 阻塞项计数"（§14、§17） |
| §6 "本分支未找到 `model-status-indicator.tsx` / `dialog-memory.tsx`" | ✅ dev 确有、本分支确无。但工作区存在已修改的《模型闲忙状态感知系统——质量收敛与最终合入长程任务书》，说明该线在 dev 仍在收敛；集成应按任务书口径而非简单搬运 |

### 1.3 补充（GPT 未覆盖，本方核验后纳入）

| 编号 | 事项 | 证据 |
|---|---|---|
| S-01 | **推理档位静默失效**：`session-view.ts:1378` → `octo-model-bridge:216` → 宿主 `model-bridge.ts` 只在请求体类型声明（`:35`），`streamText` 从不传入 | ✅ |
| S-02 | **DSH 版本差距**：0.2.2-rc.5 → 0.3.0-rc.2，54 新包 / 8 移除。**实测必须改的只有 6 类**（附录 C）：① `ctx.tools.definitions()` 删除 → `getAll(scope?)`（`octo-runtime`、`octo-agent-tools`）；② `sessionController.modelCatalog()` / `initializeDefaultModel()` 删除 → `ctx.modelController.catalog()`（`octo-runtime`、`control.ts`）；③ `ImageRequestTarget.maxBytes` → `maxImageBytes` + `imageTargetBytes`（`octo-model-bridge:145`）；④ profile 行冲突：`mcp-manager`（0.3 sdk-app 已 insert）、`agent-preset-registry`（0.3 base 已有 `disabled: true`）→ insert 改 patch；`skill-filesystem` patch 会覆盖 sdk-app 注入的 dsh-doc 技能目录；⑤ Node 引擎 `>=24.9.0` → `^24.22.3 \|\| >=26.13.1`（`process.ts`、打包脚本）；⑥ 打包源必须是解压后的 `node_modules`（ASAR 内无法 `cpSync`）。**未变**：`sessionPersistence`、`sessionController` 主体、`SessionListValue`（仍无 cursor）、SDK 方法集、事件名与载荷、会话格式 v4、`LlmAdapter` 契约、`ToolExecutionInput.parent` 对象化（OctoAgent 未读 parent/toolSet） | ✅ |
| S-03 | **组合缺口**：profile 只挂 base+sdk-app（`profile.ts:83-177`），web-app 的 `session-stats` / `turn-outline` / `log-export` / `workspace-changes` / 终端与作业控制器未挂 → `summarize`/`shell`/`share` 501、`diff` 为空 | ✅ |
| S-04 | **重复建设与双份工具**：`dsh-base` 已有 goal/plan-mode/jobs/workflow/agent-team/todo/approval/questions，产品另建 1868 行 task-plan + dispatch + evidence + 收据 + 四张投影表 + SSE 中继 + 控制面；`octo-agent-tools:19-24` 的 ALIAS 表明 `todo_write`/`todowrite`、`task`/`subagent`、`web_fetch`/`webfetch`、`ask_user_question`/`question` 同时暴露 | ✅ |
| S-05 | **`/experimental/runtime` 无守卫且绕过闸门**：`server/routes/instance/runtime.ts:72-128` 直连 `runtime.submit`，不经 SubmitGate / 路由记录 / 幂等键；仅 `/sessions` 有 `runtimeEnabled()` 守卫；挂载于 `index.ts:220` | ✅ |
| S-06 | **历史会话迁移不可达**：`migrate-session.ts:22` / `migrate-batch.ts` 与插件 `POST /migrate/session` 只有测试调用 | ✅ |
| S-07 | **event-bridge 五张 per-session Map 只增不删**：`lastUser` / `lastUserTime` / `lastBoundary` / `runtimeStatuses` / `lastRowCreated`（`:375-406`），`turn.started` 只清另外几张 | ✅ |
| S-08 | 记忆抽取每次 idle 全量读事件日志且无 single-flight（`service.ts:908` → `memory.ts:734`）；`atomic()` 每次调用都各自发布其排队事件（`task-plan.ts:33-51`），嵌套时外层回滚无法撤回内层已发布事件；`authorizePlanAccess` 用 `path.resolve`（`:1858`）而 `planIsManagedFrom` 用 `realpathSync`（`:1782`）；`setRoute/setAgentPreset`（`session-map.ts:156,171`）静默 no-op；transport 无单行上限与入站超时；loopback token 用 `!==` 比较 | ✅（行号已核验）／嵌套事务是否真实发生待复现 |
| S-09 | **不可达能力**：MCP OAuth（`control.mcpAuth*`）、preset 漂移观测（`control.tools/capabilities/tasks/agentPresetDrift`）、cwd 切换（`adapter.setWorkingDirectory`）、会话搜索（`octo-runtime:336`）均无调用方 | ◻ |
| S-10 | **UI 正确性**：`unknown` 收据只对账一次（`pages/make/index.tsx:4717-4747` 只有 800/1200ms 两个定时器）；`submitting` 无超时；可关闭未确认收据；`sync.error()`（`context/sync.tsx:682`）零消费方；终端面板 `TerminalPanel`（`pages/session/terminal-panel.tsx:23`）零消费方且路由重定向；任务中心无 i18n key | ✅ |
| S-11 | **打包源不可复现**：`stage-runtime-resources.ts:34` 默认 `~/dsh-spikes/S1/a/node_modules`，`:77` 硬编码 `0.2.2-rc.5` | ✅ |

### 1.4 不采纳 / 降级

- 完成度百分比（§1）不作为验收口径。
- "插件市场、HMR、浏览器侧栏、Worktree、LiveShare 列为候选扩展"——本轮不排期，仅在 D6 决策范围内择要（会话搜索、终端、统计/日志、交付卡）。
- Studio 维持 in-tree（沿用既有决定），本轮只做产品回归，不改底座。

---

## 2. 优先级、闸门与阶段总表

优先级：**P0** = 合入阻断（数据丢失 / 越权 / 重复执行 / 静默终结）；**P1** = 本轮必修；**P2** = 本轮内应处理；**P3** = 记录并排期。

| 阶段 | 内容 | 条目 | 退出标准 | 闸门 |
|---|---|---|---|---|
| M10-0 | 合入前 P0 复核与已失效能力修复 | M10-0-1…0-8 | 两条 GPT P0 完成复现或反证；本方 5 项已失效/不可达能力修复 | **G1 合入闸门** |
| M10-A | 可靠性与安全补强 | M10-A-1…A-10 | P1 全绿；R-101/R-103 有真实崩溃证据 | **G1** |
| M10-B | **DSH `0.2.2-rc.5 → 0.3.0-rc.2` 升级（D1 已确认，必做）** | M10-B-1…B-6 | 8 个插件与 profile 改造完成；全量回归 + AT 清单在 0.3 上重跑通过；打包源可复现 | **G3 升级闸门** |
| M10-C | 能力对齐与去重（**方向已定：收敛到 DSH 原生**） | M10-C-1…C-6 | 能力矩阵与 UI 一致；不可达能力有入口或明确不做；双份工具收敛为单一面 | G1（部分） |
| M10-D | UI 体验与可达性补齐 | M10-D-1…D-10 | UI P0/P1 清零；i18n、a11y、失败可见 | G1（部分） |
| M10-E | Agent Instance 数据模型（= M9-30，**建在 DSH 原生 agentTeams/goals/subagents 上**） | M10-E-1…E-5 | 真实实例数据，重启可恢复 | **G2 工作台闸门** |
| M10-F | 四视图 / Inspector / 时间线（= M9-31…33） | M10-F-1…F-4 | 三视图同源真实数据 | — |
| M10-G | 交付与验收中心（= M9-34） | M10-G-1…G-4 | 交付物可追溯到 Agent/步骤/尝试/版本 | — |
| M10-H | 用量统计与全局任务中心（= M9-35…36） | M10-H-1…H-2 | 未知值不伪造；跨项目可管理 | — |
| M10-I | 与 dev 对齐（**立即并行**） | M10-I-1…I-5 | `UI_PARITY.md` 完成且无 P0 回归 | G1（部分） |
| M10-J | 发布验收与账本整改 | M10-J-1…J-6 | 打包/soak/迁移/证据可信度齐备 | 发布闸门 |

**闸门定义**
- **G1（底座合入）**：M10-0 + M10-A 完成，M10-C/M10-D 中标记为合入相关的条目完成，M10-I 的 `UI_PARITY.md` 无 P0 回归。**M10-E…M10-H 不作为 G1 的前置**（采纳 GPT 建议）。
- **G2（工作台开工）**：M10-E 完成（实例模型与真实事件查询就绪）后，M10-F/G/H 才能开工——避免在假数据上做 UI。
- **G3（升级完成）**：**M10-B 完成前不启动 M10-C 的去重改造与 M10-E**（去重与实例模型的语义依赖 DSH 0.3 的 `ctx.sessionData` / 工具根注册表 / `ctx.agents` / `agentTeams` / `goals`）。

**D1/D2/D3 确认后的执行顺序（建议）**
1. **第一梯队（0.2.2 上，可并行）**：M10-0 → M10-A（解锁 G1 合入评估）；M10-D 的 P0/P1（与后端无耦合部分）；M10-I（dev 对齐，立即并行）。
2. **第二梯队**：M10-B 升级（可与第一梯队并行推进，但**合并回主线前**必须把 M10-0/M10-A 的 AT 清单在 0.3 上重跑一遍）。
3. **第三梯队（G3 之后）**：M10-C（按 D2 收敛到原生）→ M10-E（实例模型）→ M10-F/G/H。
4. **全程**：M10-J 的账本与证据可信度整改随做随清。

> 新增决策点 **D9（升级与合入评估的先后）**：建议"先在 0.2.2 上完成 M10-0/M10-A 并达到可合入状态，升级作为同一分支的后续批次"，理由是避免把可靠性修复与底座升级的回归面叠在一次评估里；若用户希望一次合入，则 M10-B 必须排在 M10-0/A 之前，且 G1 的 AT 清单直接在 0.3 上跑。

---

## 3. M10-0：合入前 P0 复核与已失效能力修复

### M10-0-1 / P0：删除保护的三态建模（GPT P0-01）
- 位置：`session-view.ts:1027-1044`（`StopOutcome` 三态 + `.catch(() => undefined)`）、`:1537-1561`（删除路径）。
- 问题：连接/配置/启动失败与"本机确实无 runtime"被折叠为同一 `no-runtime`；R-108 接受的只是后者。共享 `DSH_HOME` 下另一宿主仍在写日志时，删除会毁掉在写日志。
- 修改：`StopOutcome` 扩为四态——`stopped` / `unconfirmed` / `no-runtime`（能证明本机无 runtime 且无跨宿主在飞证据）/ `unavailable`（查询失败）。`unavailable` 与 `unconfirmed` 同样拒绝删除；`no-runtime` 删除前做日志目录近期写入与跨宿主租约检查，或先移动到可恢复位置而非 `rmSync`；两个 HTTP 后端语义一致。
- 验收：AT-01（注入超时 / 启动失败 / 明确不存在三种结果，前两种不删除任何数据）+ AT-21。

### M10-0-2 / P0：重叠停止的闸门令牌（GPT P0-02）
- 位置：`submit-gate.ts:18-34`（布尔 `stopping` + `release` 删条目）、`:59-71`（`beginStop`/`endStop`）、`session-view.ts:1040,1077`。
- 问题：两个停止操作覆盖同一会话时，先结束者在 `finally` 里清掉 `stopping`，后结束者仍在确认窗口内，新提交可被准入；`release` 还会在 `inflight===0` 时删条目，使后者 `drain` 看不到状态。
- 修改：`stopping` 改为令牌集合或计数——`beginStop` 返回令牌，`endStop(token)` 幂等释放，最后一个令牌释放才重开；仍有令牌时 `release` 不得删条目；`drain` 需等待"本调用者之后无新令牌且 inflight 归零"。
- 验收：AT-02（A 先退 / B 先退 / A 超时 / B 超时四种时序；最后一个令牌释放前，普通提交与自动续跑都被拒）。

### M10-0-3 / P0：推理档位静默失效
- 位置：`session-view.ts:1357-1378` → `packages/octo-model-bridge/index.js:216` → `runtime/model-bridge.ts:35`（仅类型声明）。
- 问题：UI 选择的 variant/reasoningEffort 一路传到宿主后被丢弃，`streamText` 从不携带；用户选择静默无效。
- 修改：宿主把 `reasoningEffort` 落到 provider options（按 provider 能力映射）；无法支持时显式返回可诊断错误或降级提示，不得静默丢弃。
- 验收：AT-14。

### M10-0-4 / P0：`/experimental/runtime` 无守卫且绕过闸门
- 位置：`server/routes/instance/runtime.ts:72-128`（prompt/cancel/events 直连 `runtime.submit`/`cancel`/`subscribe`）、`server/routes/instance/index.ts:220`（无条件挂载）。
- 问题：绕过会话映射、SubmitGate、busy 标记、路由记录与幂等键；停止中的会话仍可入队；LRU 可能回收在跑的 runtime。只有 `/sessions` 有 `runtimeEnabled()` 守卫。
- 修改：三条路由补 `runtimeEnabled()` 守卫；或改走 `session-view`（含 SubmitGate / 路由记录 / 幂等键）。若保留为调试入口，必须在非 debug 构建中关闭。
- 验收：AT-15。

### M10-0-5 / P0：提交收据的终局
- 位置：`pages/make/index.tsx:4717-4747`（reconcile 仅 800/1200ms 两次）、`components/submit-receipt-status.tsx:55,72-84`。
- 问题：`unknown` 文案承诺"稍后自动对账"但只对账一次，可无限停留；`submitting` 无超时且重试按钮只在 retry/failed 出现；可关闭未确认收据，丢弃后无从判断消息是否入队。
- 修改：`unknown` 周期重对账（带退避与次数上限，超限转 `needs-operator`）；`submitting` 加超时（转 `unknown` 并进入对账）；`unknown`/`retry`/`reconciling` 禁止关闭或关闭需二次确认。
- 验收：AT-17。

### M10-0-6 / P1：会话加载失败可见
- 位置：`packages/app/octoapp/context/sync.tsx:682`（`error(sessionID)` getter，零消费方）。
- 修改：接入 UI 错误态 + 重试；失败页不得显示为空会话。
- 验收：AT-18。

### M10-0-7 / P1：历史会话迁移产品化或明确不做
- 位置：`runtime/migrate-session.ts:22`、`runtime/migrate-batch.ts`、`packages/octo-runtime/index.js:488`（`POST /migrate/session`）。
- 问题：三条路径齐备但只有测试调用，旧 in-tree 会话无法进入 DSH。
- 修改：二选一——提供 CLI/设置页入口（含回滚与进度），或明确记录"不支持迁移"并删除死代码与账本中的相关表述。
- 验收：AT-16。

### M10-0-8 / P1（▲）：M9-38 未执行且未登记遗留
- 位置：`event-bridge.ts:746-761`（空 attempt 记 `committed`）、`:490-497`（按 `(sessionId, attemptID)` 精确抑制）、`:184-186`（`committedKey` / `committedAttempts`）。
- 问题：M9 任务书 §12 的 M9-38（`:290`）要求"记录该会话流已过期直到下一个 attempt/turn 开始"，代码中无此机制；空 attempt 标记匹配不到带 attemptId 的迟到分片，可能在权威消息已上总线后仍创建 provisional 行（重复 / 闪回）。该条目在 §19 执行记录、提交说明与三份账本中均无踪迹——**既未完成也未登记遗留**（✅ 已核验）。
- 修改：按 M9-38 原意实现"会话级流过期"标记（直到下一个 attempt/turn 开始），或改为在 `message.committed` 时同时标记该会话当前所有已知 attempt；补复现测试（先 commit 后 chunk、跨 attempt 迟到、SSE 重连重放）。
- 验收：AT-05 / AT-19；补登为遗留并在本轮闭环（§13 J-6）。

---

## 4. M10-A：可靠性与安全补强

| 条目 | 优先级 | 位置 | 问题 → 修改 | 验收 |
|---|---|---|---|---|
| M10-A-1 模型切换意图与实际不一致 | P1 | `service.ts:1089-1139` | 忙时用户选 N 实际跑 M 且无提示；无 route 时回落默认 runtime 并落库 → 忙时切换返回明确提示/排队语义；无 route 的 prompt 显式声明所用模型；补"实际 provider 请求"断言 | AT-03（GPT） |
| M10-A-2 MCP per-session 作用域 | P1 | `packages/octo-mcp-bridge/index.js:133` | 插件不传 `sessionId`，宿主过滤在生产不生效（R-106）→ 插件侧按会话/agent 注册，或等待 DSH 会话级 MCP；在此之前 UI 明示"可见范围为工作区级" | AT-04（GPT） |
| M10-A-3 长会话内存与记忆抽取 | P1 | `event-bridge.ts:375-406`；`service.ts:908` → `memory.ts:734` | 五张 per-session Map 只增不删；每次 idle 全量读事件日志且无 single-flight → 会话删除/空闲超期清理；记忆抽取加 single-flight 与最小间隔、增量读取 | AT-20 |
| M10-A-4 嵌套事务的事件发布边界 | P1 | `task-plan.ts:22-51`（`queuedEvents` / `transactionDepth` / `atomic`） | `publishAfterCommit` 在深度 > 0 时入队，但 `atomic` 每次调用都把队列换出并在本层事务返回后立即发布；若内层是外层的保存点而外层回滚，内层已发布事件对应的变更会被撤销 → **先确认是否存在嵌套调用、`Database.transaction` 是否为保存点**（写复现测试），确认后改为仅最外层提交后统一发布 | 事务回滚后总线无残留事件 |
| M10-A-5 工具清单与权限掩码动态化 | P1 | `octo-tool-bridge:47-101`；`octo-agent-presets:66`；`octo-agent-tools:92` | 工具清单是启动快照、preset 不随后续变更更新、掩码仅 1s 重试一次 → 按会话/preset 动态解析；权限变更后即时生效 | AT-22 |
| M10-A-6 transport 与审批超时 | P1 | `transport.ts:56-107`；`approval.ts:60,125,192` | 无单行上限、坏帧静默丢弃、入站无超时；审批无超时、无"始终允许" → 加行上限/超时/坏帧计数；审批超时与"始终允许"策略（受 preset 约束） | 无人应答时 inflight 有界 |
| M10-A-7 loopback 桥加固 | P2 | `model-bridge.ts:260,109-114`；`tool-bridge.ts:193`；`octo-runtime:83-87`；`runtime-registry.ts:53-63` | token 用 `!==`、body 无上限、host-id 非原子写 → `timingSafeEqual`、body 上限、原子写 | 单元测试覆盖 |
| M10-A-8 路径与映射一致性 | P2 | `task-plan.ts:1858` vs `:1782`；`session-map.ts:156,171` | `authorizePlanAccess` 用 `path.resolve`（macOS `/var` vs `/private/var` 误判）；`setRoute/setAgentPreset` 静默 no-op → 统一 realpath；no-op 改抛错 | 委派子会话不再误判跨工作区 |
| M10-A-9 副作用去重与回执窗口崩溃证据 | P1 | R-101 / R-103 | 工具级副作用重放无真实用例；`begin`↔`commit` 窗口无进程级 SIGKILL 证据 → 可计数外部服务 + 崩溃注入，核对执行次数；无法确认时先对账或转人工 | AT-06（GPT） |
| M10-A-10 移除废弃插件 | P2 | `stage-runtime-resources.ts:89`（R-109） | `octo-task-bridge` 仍参与打包 → 从 staging 移除并删除包，重做一次完整打包验证 | 安装包不含该包 |

---

## 5. M10-B：DSH `0.2.2-rc.5 → 0.3.0-rc.2` 升级（D1 已确认，必做）

> D1 已确认升级。0.3 独有能力：timeline、session-data / SQLite 持久化、远程执行主机、`tool-session-control`、`mcp-account`、朗读/语音、GitLab forge、session auto-resume、`sandbox-policy-git`；D2 的工作台底座（`agentTeams` / `goals` / `jobs` / `timeline`）也依赖 0.3 的语义。**实测影响面小于预想**（`sessionPersistence` / `sessionController` 主体 / SDK 方法集 / 事件载荷 / 会话格式 v4 均未变），但工具注册表、模型目录、preset 挂载与 profile 组成确有变化，因此升级必须与"全量回归 + AT 清单重跑"绑定。

| 条目 | 内容 | 退出标准 |
|---|---|---|
| M10-B-1 破坏性变更对照 | 逐条对照安装版 `docs/upgrade-guide/README.md`（v0.2.2-rc.5 之后各节）并**读两侧源码/类型验证**；结论见 **附录 C**（已核验）。必须改的 6 类见 §1.3 S-02；其余指南条目（`ctx.sessionData`、`sessionPanelActivities`、投影发布语义、`dsh-tool-office`→`dsh-tool-document`、cordis `emit` 错误隔离等）对 OctoAgent 无影响或影响为 0 | 附录 C 的对照表与仓内调用点一一对应 |
| M10-B-2 调用点改造 | 按附录 C 改造：`octo-runtime`（`definitions`→`getAll`、`modelCatalog`→`modelController.catalog()`）、`octo-agent-tools`（`getAll` + `allow` 只能含继承工具名）、`octo-model-bridge:145`（`imageRequestTarget` 字段）、`octo-tool-bridge` / `octo-task-bridge`（建议声明 `host: 'independent'`，否则选择远程执行主机时 `HOST_UNSUPPORTED`）、`octo-agent-presets`（确保 registry `default` 仍配置，0.3 缺省会抛 `agent-preset/no-default`）、`profile.ts`（行冲突与 `skill-filesystem`）、`control.ts`（`model-catalog` 路由）、`process.ts` 与打包脚本（Node 门槛、`EXPECTED_DSH`）；改造期保留 `OPENCODE_RUNTIME=in-tree` 回退 | 8 个插件在 0.3 profile 下加载成功且无 stderr 报错；`test/runtime/profile.test.ts` 等断言同步更新 |
| M10-B-3 升级 spike 验证 | 在独立分支先跑通一次完整 turn：prompt + 工具调用 + 子 Agent 委派 + 取消 + 停止确认 + 历史读取 + 附件/图片 | AT-24 |
| M10-B-4 全量回归与 AT 重跑 | `test/runtime`（真实 DSH 0.3）/ `test/server` / desktop / app 全量；**M10-0 与 M10-A 的 AT 清单在 0.3 上重跑**（DSH 行为变化可能改变结论） | 无新增失败；AT 结论更新 |
| M10-B-5 打包源固化 | 去掉 `~/dsh-spikes/S1/a/node_modules` 默认路径，改为可复现获取（版本 + 校验和 + 缓存）；`EXPECTED_DSH` 指向 `0.3.0-rc.2`；Node 门槛改为 `^24.22.3 \|\| >=26.13.1`（**Node 25 不再支持**）；`OCTO_DSH_SOURCE` 必须指向**解压后**的 0.3 `node_modules`（ASAR 内目录无法 `cpSync`） | 干净环境可复现打包；安装包内 DSH/Node 版本与清单一致 |
| M10-B-6 升级 ADR、回滚与护栏 | 记录升级范围、回归面、回滚方式（切回 0.2.2 锁定版本 / `in-tree`）与数据兼容性（会话格式仍为 v4，迁移器写入的 12 类事件仍存在）；**护栏**：① 不采用 `dsh-sdk-preset` bundle（它把 `tool-subagent`/`compaction-basic`/`skill-filesystem`/`permission` 等 host 行 `disabled: true`，会使 `profile.ts` 的 patch 目标失效）；② 本次**不启用** `dsh-session-persistence-sqlite`（旧库首开即升级且不可回退）；③ 决定 `tool-fs` 是否补 `applyPatch: false`（0.3 base 不再关闭，模型会多出 `apply_patch`）；④ 决定是否关闭 sdk-app 新增的 `action-cards` / `creation-recommendations` / `plugin-recommendations` / `tool-cordis`（模型可见 `cordis_inspect`，最终回复可能带推荐块）；⑤ 评估 `sdk-jsonrpc-server.startupWaitMs: 5000` 对首条 prompt 时延的影响（与 R-93 / 冷启动口径相关） | ADR 入库；护栏有明确决定；回滚演练有记录 |

> 详细的前后 API 对照与调用点清单见 **附录 C**（本次基于安装版源码与升级指南整理）。

---

## 6. M10-C：能力对齐与去重

| 条目 | 优先级 | 内容 |
|---|---|---|
| M10-C-1 组合缺口 | P1 | 按需在 profile 中挂 `dsh-session-stats` / `dsh-session-turn-outline` / `dsh-session-log-export` / `dsh-workspace-changes`（`profile.ts:83-177`），使 `session.summarize`（`/compact`）、`session.diff` 不再是 501/空；每挂一项都要有产品入口，不做"挂了但不可达" |
| M10-C-2 能力矩阵与 UI 对齐 | P1 | `capability.ts` 中 `unsupported` 的操作（分享/取消分享/预览、init、shell、更新会话权限）在 UI 隐藏或解释限制，保留可用导出；消息删除/编辑/撤回/revert 明示"仅影响显示层，DSH 上下文不变"；diff 为空时显示"当前无法获取变更"而非"未修改文件" |
| M10-C-3 不可达能力接线 | P1 | MCP OAuth（`control.mcpAuth*`）、preset 漂移观测（`control.tools/capabilities/tasks/agentPresetDrift`）、cwd 切换（`adapter.setWorkingDirectory`）、会话搜索（`octo-runtime:336`）——给出入口或明确记录不做 |
| M10-C-4 去重（**D2 已定：路线 A**） | P1 | 多 Agent 工作台建在 `ctx.goals` / `agentTeams` / `jobs` / `timeline` / deliverables 上；**自有 task-plan / dispatch / evidence 退化为薄适配层**（保留产品侧审批、证据、签收、副作用处置与提交收据幂等）；迁移期明确单一事实源，禁止双写。**双份工具必须收敛为单一面**（`todo_write`/`todowrite`、`task`/`subagent`、`web_fetch`/`webfetch`、`ask_user_question`/`question`）——收敛方向：模型只看到一套，OctoAgent 侧工具要么下线、要么改为 DSH 原生工具的薄包装 |
| M10-C-5 审批/提问收敛 | P1 | alias 表三处重复（`approval.ts:24-40`、`tool-bridge.ts:57-68`、`octo-agent-tools:19-24`）与"两侧各判一次"→ 单一映射表 + 单侧判定 |
| M10-C-6 能力探测语义 | P2 | `octo-runtime:456-467` 的 `/capabilities` 只探服务存在 → 增加"产品已开放"维度，避免把探测当能力；UI 与账本以产品开放为准 |

---

## 7. M10-D：UI 体验与可达性补齐

| 条目 | 优先级 | 内容 |
|---|---|---|
| M10-D-1 i18n | P1 | 任务中心、收据、处置、签收、调度全部文案入 i18n（当前 `i18n/en.ts` 无对应 key，英文界面下全中文） |
| M10-D-2 可访问性 | P1 | 折叠按钮 `aria-expanded/controls`、状态变化 `aria-live`、处置/签收输入 label、步骤状态除色点外补文字、键盘焦点管理 |
| M10-D-3 骨架屏与操作 loading | P1 | 首次加载、切换计划、处置、签收均需 loading/骨架；当前 dock 在 plan 到达前整体不渲染 |
| M10-D-4 窄屏 | P2 | 卡片按钮 min-width、处置输入、步骤区固定宽度在 <400px 挤压；收据条无窄屏处理 |
| M10-D-5 子会话恢复失败 | P1 | `failed` 目前只用于 keep，无提示、无手动重试 |
| M10-D-6 定时任务 hook | P1 | `useScheduleSessions` 在 4 处各建一份、每次事件全量重拉 → 单一数据源 + 去抖 + 错误态；定时会话识别不再靠标题前缀兜底 |
| M10-D-7 失败原因可见 | P1 | `planOf`（`context/agent-task.ts:164`）透出 `ok`/`reason`（R-105）；会话内可辨识 `waiting`（原因 + retryAt）、`autoContinue: pending`、`needs-operator`（R-102 的会话级部分） |
| M10-D-8 终端面板 | P2 | `TerminalPanel` 零消费方且路由重定向到 `/insight` → 接通或删除死代码（依赖 D6） |
| M10-D-9 可靠性 | P1 | SSE 错误提示、`Last-Event-ID`、请求节流（当前 watch/tick/分页三路刷新无去重）、步骤列表虚拟化、`plans` 只增不减、收据 store 卸载清理、perf-log dispose、离线提示 |
| M10-D-10 死代码清理 | P2 | `read-model.ts:417`、`context.ts:86`、`octo-runtime:336` 等未使用导出；`task-panel.tsx` 未使用的 `onClose` |

---

## 8. M10-E：Agent Instance 数据模型（= M9-30）

- **M10-E-1 实例模型**：稳定 ID、preset、父实例、产品会话、runtime 实例、实际 provider/model、当前步骤、startedAt / finishedAt / heartbeatAt；状态枚举至少覆盖 `starting / running / waiting_tool / waiting_agent / waiting_approval / queued / blocked / recovering / failed / lost / succeeded / cancelled`。
- **M10-E-2 数据来源**：DSH **session header**（字段名为 `parentSession` / `origin: 'subagent'|'side'|'rewind'` / `delegationDepth` / `agentPreset` / `isSeeded` / `cwd`，经 `GET /session/persistence` 或 `agent-preset/selected` 事件；✅ 两侧源码核验）——注意**列表项 `SessionSummary` 用的是 `parentSessionId`**（`session-resolve.ts:88` 读的就是它），两者不要混用；+ `subagentCatalog`（`{id, createdAt, mode, label?, name?}`）+ `subagentTiming`（`settledMs` / `active{since,through}` / `lastTurnCompleted` / `lastTurnEndedAt`，**准活跃度，不是心跳协议**）+ `agentTeam` / `goal` projection + `RuntimeInstances`；**缺失字段保持"未知"，不得伪造**。注意 0.3 registry 会在 agent 进入 `running` 且日志未记录时**自动追加 `agent-preset/selected`**，`memory.ts:453` 的 agent 归属时机因此变化。
- **M10-E-3 拓扑改造**：`agent-topology.tsx:29-66` 不再按 agent 名兜底、不再过滤无步骤的 owner、同名实例分离；等待/阻塞/失联不得显示为空闲。
- **M10-E-4 重启可恢复**：身份与父子关系在 runtime 重启后可恢复（依赖 M9-15 的映射扩展）。
- **M10-E-5 底座（D2 已定：DSH 原生）**：实例模型映射到 `ctx.agentTeams`（成员/任务 DAG/身份）、`ctx.goals`（长程目标与轮次）、`ctx.subagents`（父子谱系、`listDescendants()`、`subagent/*` 事件）与 session header（`parentSessionId`/`origin`/`delegationDepth`/`agentPreset`）；**OctoAgent 侧只保留产品语义**（审批、证据、签收、处置、收据幂等），不再自建实例/任务事实源。原生能力缺口（per-agent 心跳、needs-operator 聚合、attempt 级记录、跨项目查询、实例级中止/重试/重新分配、版本化交付物与签收）按 **附录 D** 的结论决定"扩 DSH 插件"还是"保留自建"，不得默认双写。
- 验收：AT-07（两个同名子 Agent 并行、其中一个继续委派；主 Agent 无直接步骤时仍可见；重启后保持层级）。

## 9. M10-F：四视图 / Inspector / 时间线（= M9-31…33）

- **M10-F-1 Agent Tree 与 DAG 同源**：节点=步骤、连线=`dependsOn`、泳道=Agent；并行、关键路径、失败影响范围、阻塞原因；大规模节点虚拟化与增量更新。
- **M10-F-2 Inspector**：身份与模型、当前目标、执行状态与等待原因、对话过程、工具调用（时间线、参数摘要、结果）、错误、Checkpoint、Evidence、每次 Attempt 记录。**后端必须按 Agent Session / Turn / Tool Call / Attempt 提供真实事件查询，前端不得自行拼日志。**
- **M10-F-3 协作事件时间线**：Goal/Plan 创建、Agent 启动、委派、接收、工具执行、Checkpoint、完成、回传、Evidence、验收、失败重试、暂停恢复；按 Agent/步骤/类型筛选；断线重连不丢不重（事件游标）。
- **M10-F-4 布局**：保留左侧导航与会话列表、中间对话与轻量 Dock，右侧可展开详情区提供 Agent / DAG / 时间线 / 交付物四视图；关闭后保留原会话、所选计划与滚动位置。
- 验收：AT-09 + GPT 评审 §9 用例 1–8、13–15。

## 10. M10-G：交付与验收中心（= M9-34）

- **M10-G-1 交付物**：文件、原型预览、图片、源码包、ZIP；文件版本；关联 Agent / 步骤 / 执行尝试。
- **M10-G-2 自动验收**：接入 UI 一致性检查后，分别列出设计规范、功能完整性、交互状态覆盖与未通过项；不得只显示"已完成"。
- **M10-G-3 人工签收**：操作者、依据、时间、处置结果；文件变化时标明旧验收对应的版本，新旧版本的证据与签收记录不得混用。
- **M10-G-4 合并入口**：与 M10-0-5 的副作用处置、`needs-operator` 聚合入口合并为同一处置中心。
- 验收：AT-10。

## 11. M10-H：用量统计与全局任务中心（= M9-35…36）

- **M10-H-1 用量与耗时**：Input / Output / Cached / Reasoning、实际 Cost、启动/运行/等待时间、TTFT、工具耗时、任务成功/重试数、验收通过率；按 Agent 与 Goal 双层汇总；**缺失 usage 的模型显示"未知"，不得推算**；重试、恢复、模型切换可追溯。
- **M10-H-2 全局任务中心**：三层结构（当前会话 Dock / 当前项目 Task Center / 全局 Goal 总览）；搜索、筛选、排序、失败与待确认聚合、历史归档、批量操作；复用现有会话与任务中心，不另建聊天界面；重复点击只产生一次动作。
- 验收：AT-11。

## 12. M10-I：与 dev 对齐（立即并行）

| 条目 | 内容 |
|---|---|
| M10-I-1 固定基线与节奏 | 固定双方 SHA（HEAD `02bd77c9c` vs `origin/dev` `a21551ee0`），建立每周同步节奏并**每次 fetch 后重算**；当前落后 195 提交、183 个 UI 文件、98 个 opencode src 文件；`DEV_SYNC_MATRIX.md` 的 132 为陈旧引用下的数字，需更新 |
| M10-I-2 `UI_PARITY.md` | 逐模块记录双方 SHA、用户入口、操作步骤、预期与实测、截图或日志、处置决定：模型状态、Memory、Design 对话、资产与预览、定时任务、Insight、Studio、个人助手与 Desktop |
| M10-I-3 R-88 五个取舍点 | 定时任务模型是否必选、perf 遥测生产默认值、递归索引上限 500 vs 5000、schedule 历史是否常驻、DSH runtime fork 是否支持 `title` |
| M10-I-4 与 PR #1264 的重叠 | `global-sync/queue.ts`、`sync.tsx`、`instance-store.ts`、`perf.ts` 属冲突文件与取舍点 B，集成时一并处理 |
| M10-I-5 缺失文件与在收敛的线 | `model-status-indicator.tsx`、`dialog-memory.tsx` 已核验 dev 有、本分支无；工作区《模型闲忙状态感知系统》任务书仍在收敛，按任务书口径集成而非简单搬运 |
| 退出标准 | `UI_PARITY.md` 完成且无 P0 回归；差异收敛到可合入范围 |

## 13. M10-J：发布验收与账本整改

| 条目 | 内容 |
|---|---|
| M10-J-1 打包与平台 | DMG（electron-builder 失败项）、GUI 启动冒烟、签名公证、Windows/x64、安装包启动与用户工作目录回归 |
| M10-J-2 稳定性与性能复测 | 在最新代码上重跑 8h soak；长历史性能按**同机同数据集分项**复测：排队时间、runtime 启动、历史投影、首屏、首 Token（接口耗时不等于首 Token 时间，也不能解释用户侧十秒级卡顿）；R-92 / R-93 / R-94 结论按实测更新 |
| M10-J-3 数据迁移 | 获授权的脱敏数据库副本，对账会话、消息、附件、任务与映射，验证回滚（AT-12） |
| M10-J-4 失败 triage | `test/server` 11 个失败逐项标注影响与责任模块，不得长期以"属基线"带过 |
| M10-J-5 证据可信度 | 恒 exit 0 的 `verify-delegation-provider.ts`、恒真断言的 `electron-runtime-smoke`、CI 中 12 个 DSH 集成套件整体 skip、`publish.yml` 绕过 verify |
| M10-J-6 账本一致性 | 补登 M9-38（▲ 任务书条目未执行且未登记）；`TEST_MATRIX` 索引与正文口径；重复 R-94；`TEST_REPORT` 旧数字；"改动未提交"表述；R-105 的 `planOf` 符号位置；R-108 状态与 M10-0-1 的关系；`PROGRESS.md` 首页 M8 口径；**建立"任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本"四向核对，避免再出现静默漏做** |

---

## 14. 测试与证据要求

**验收清单（AT-01…AT-13 采纳 GPT，AT-14…AT-24 本方新增）**

- [ ] AT-01 删除保护：注入 Runtime 超时 / 启动失败 / 明确不存在；前两种不删除任何会话数据
- [ ] AT-02 重叠停止：并发停止父子会话；释放任一停止后，另一操作结束前新提交仍被拒
- [ ] AT-03 模型切换：两会话共享 M，仅 A 改 N；验证忙时排队、无显式路由请求、重启后 A/B 的**实际 provider 请求**
- [ ] AT-04 MCP 隔离：两个不同预设同一工作区，经生产插件验证各自允许的服务列表与调用结果
- [ ] AT-05 事件乱序：先 commit 后 chunk、重复 chunk、SSE 重连；不闪回、不重复、不丢失
- [ ] AT-06 恢复与副作用：外部操作完成但回执未写入时中断进程；恢复后核实执行次数，无法确认时提供人工入口
- [ ] AT-07 实例拓扑：两个同名子 Agent 并行且其一继续委派；主 Agent 无直接步骤时仍可见；重启后保持层级
- [ ] AT-08 计划分页：主会话与未加载子会话均有计划、总数 > 1600；续页/切换/筛选/重连后无漏项无重复
- [ ] AT-09 工作台联动：从阻塞步骤进入对应 Agent、工具调用与失败尝试；返回时保留选中项
- [ ] AT-10 交付追溯：原型验收失败后修复并生成新版本；新旧版本证据与签收记录不混用
- [ ] AT-11 全局处置：离开原会话、切换工作区、重启客户端后仍可定位待处理任务；重复点击只产生一次动作
- [ ] AT-12 数据迁移：脱敏副本对账会话/消息/附件/任务/映射并验证回滚
- [ ] AT-13 桌面回归：记录当前 SHA、安装包、首次启动、首条消息、模型切换、长会话恢复与持续运行结果
- [ ] AT-14 推理档位：带 reasoning 的模型在 UI 选档后请求体可观测到差异；不支持时返回可诊断错误
- [ ] AT-15 实验路由：DSH 模式下停止中的会话无法经 `/experimental/runtime` 入队
- [ ] AT-16 历史迁移：旧会话可迁移（含回滚）或用户得到明确"不支持"说明；无死代码
- [ ] AT-17 收据终局：`submitting` 超时转 `unknown`；`unknown` 周期对账有上限并可转人工；未确认收据不可静默关闭
- [ ] AT-18 失败可见：会话加载失败显示错误态与重试，不显示为空会话
- [ ] AT-19 迟到分片：commit 早于 chunk 时不产生 provisional 重复行（先红后绿）
- [ ] AT-20 长会话内存：会话删除/空闲超期后 per-session 状态释放；记忆抽取不并发全量读
- [ ] AT-21 共享 DSH_HOME：另一宿主在飞 turn 时删除被拒或延后，日志不被毁
- [ ] AT-22 权限动态生效：运行中变更 agent 权限/工具可见性后即时生效（不依赖启动快照）
- [ ] AT-23 UI 可达性：英文界面下任务中心无中文硬编码；键盘可达；状态变化有 `aria-live`
- [ ] AT-24 升级 spike：DSH `0.3.0-rc.2` 下跑通 prompt + 工具 + 委派 + 取消 + 停止确认 + 历史读取

**执行纪律**
- 每条修复先写复现测试确认红，再修，再跑相邻套件；**不删测试、不降低断言、不把 skip 当通过**。
- 真实 DSH 环境命令（`packages/opencode`）：`OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000`；记录 pass/fail/skip、命令、退出码与 SHA；**CI 缺 DSH 时 fail 而非 skip**。
- 两组 runtime 套件覆盖重叠，数字不得相加；真实 DSH 测试不能替代真实 provider 与桌面端用户路径验收。
- 未执行项明确标注 BLOCKED / 未执行，不得以推断代替证据。

---

## 15. 明确不做 / 延期

- 不合入 `dev`、不推送、不灰度、不签名发布（需用户显式授权；沿用既有决定）。
- R-92 / R-93 性能预算按既有决定不优化；R-94 只登记与研究（D5 决定是否立项）。
- DSH 实验性能力（插件市场、浏览器侧栏、worktree、LiveShare、语音、推理翻译、Ralph、统计页）不在本轮范围；是否补齐由 D6 决定。
- 不删除 OctoAgent 自有产品面（Make / Insight / Studio / Pattern、模板、资产、Skills、分享导入、Schedule、Ask User 等）去对齐 DSH 原生 UI；Studio 保持 in-tree。
- 在 G2（M10-E 完成）之前不开发 M10-F/G/H 的视图；在 G3（M10-B 升级完成）之前不启动 M10-C 的去重改造与 M10-E。
- **D2 已定后**：不再扩展自建编排层（`task-plan.ts` / `dispatch.ts` / `evidence.ts` / 四张投影表）的新功能；这些模块只做"向 DSH 原生收敛"的适配改造，缺陷修复照常。
- 升级期间不引入与 0.3 无关的重构；不做 0.3 独有能力的全量接入（按 M10-B-1 的候选清单排期，优先 `agentTeams` / `goals` / `timeline` / `session-data`，其余按 D6）。

---

## 16. 决策点（需用户确认；未确认前按"建议"执行并记录）

| 编号 | 决策 | 建议 | 理由 |
|---|---|---|---|
| **D1** | 是否升级到 DSH `0.3.0-rc.2` | ✅ **已确认：升级**（2026-12-18，用户） | 实测影响面可控（6 类必改，见附录 C）；0.3 独有能力是长期差距主要来源，且 D2 的原生底座依赖 0.3 语义 |
| **D2** | 多 Agent 工作台建在 DSH 原生还是自有 task-plan | ✅ **已确认：DSH 原生**（2026-12-18，用户） | 唯一低成本切换时点；自有 task-plan 退化为薄适配层，保留审批/证据/签收/处置/收据幂等 |
| **D3** | 合入判断与工作台验收是否分离 | ✅ **已确认：分离**（2026-12-18，用户；采纳 GPT 建议） | G1 只看可靠性/安全/主线回归；M10-E…H 不作为合入前置 |
| D4 | dev 集成节奏 | **立即并行**（M10-I），固定双方 SHA + 每周同步 + 每次 fetch 后重算 | 落后 195 提交 / 183 UI 文件，dev 仍在持续合入 |
| D5 | 性能与长历史 | R-94 立项研究（归档/冷热分层/按需物化）；R-92/R-93 维持不优化但按 M10-J-2 口径复测 | 8h soak 峰值 1.63GB、10 万 turn resume 1.92s |
| D6 | DSH GUI 独有能力补齐范围 | 优先：会话搜索、终端、统计/日志、交付卡；暂缓：语音、LiveShare、插件市场、连接器 | 前四项直接支撑工作台与排障 |
| D7 | 历史会话迁移是否产品化 | 产品化（CLI 或设置页），否则删死代码 | 迁移器已实现但不可达 |
| D8 | 分享能力（当前 501） | 暂不补，UI 隐藏并保留导出；LiveShare 列入 D6 候选 | 属增量体验，且涉及安全模型 |
| **D9** | 升级与合入评估的先后 | **建议：先在 0.2.2 上完成 M10-0/M10-A 并达到可合入状态，升级作为同一分支的后续批次**；若希望一次合入，则 M10-B 排在 M10-0/A 之前且 AT 直接在 0.3 上跑 | 避免把可靠性修复与底座升级的回归面叠在一次评估里 |
| **D10** | D2 落地时原生能力缺口的处置原则 | **建议：能用 DSH 原生扩展（插件/配置）解决的不自建；确需自建的只做薄适配层并声明单一事实源**，禁止双写 | 双源会在升级与恢复路径上反复出问题 |
| **D11** | 原生 goal"每 session 单例"与产品"多任务"语义冲突 | **建议：多任务由任务板（`team/task`）承载，goal 只承载"当前长程目标"；需要并行多目标时按 session 拆分** | `dsh-goal` 每 session 仅一个 current goal，resume/fork 后自动 disarm（附录 D.2）；强行多 goal 会与 round driver 的 reservation 校验冲突 |

---

## 17. 完成定义（DoD）

- [ ] M10-0 全部条目先红后绿并单独签收：删除保护三态、重叠停止令牌、推理档位、实验路由守卫、收据终局、失败可见、迁移入口、M9-38 补做与补登。
- [ ] M10-A 全部 P1 有代码修复或可复查反证，并附回归测试；R-101 / R-103 有真实崩溃证据。
- [ ] M10-B 升级完成：8 个插件与 profile 改造、全量回归、**M10-0/M10-A 的 AT 清单在 0.3 上重跑**、打包源可复现、升级 ADR 与回滚记录（AT-24）。
- [ ] M10-C 中标记为合入相关的条目完成；能力矩阵与 UI 一致；不可达能力有入口或明确不做。
- [ ] M10-D 的 UI P0/P1 清零（AT-17、AT-18、AT-23）。
- [ ] M10-I 的 `UI_PARITY.md` 完成且无 P0 回归；R-88 五个取舍点有决定。
- [ ] M10-E…M10-H 按实际执行态呈现，数据来自真实运行时；未知值不伪造。
- [ ] M10-J 的打包、soak、迁移、triage、证据可信度与账本一致性完成或明确标 BLOCKED。
- [ ] 账本（`PROGRESS` / `TEST_MATRIX` / `TEST_REPORT` / `RISK_REGISTER` / `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `UI_PARITY`）与代码一致。
- [ ] §16 决策点已获答复；实现中出现新决策点先提出再继续，不静默改口径。
- [ ] 未满足以上任一项时不得宣称 DONE。

---

## 18. 给开发 Agent 的执行提示词

> 以 `exp/harness-base-switch` 当前 HEAD（`02bd77c9c`）为基线，按本任务书推进 M10。**先做 M10-0 与 M10-A（合入前复核与可靠性补强），M10-I（dev 对齐）立即并行**；M10-B spike 结论出来前不做 M10-C 的去重改造；M10-E 完成前不开发 M10-F/G/H 视图。每条先复核行号与结论，写复现测试确认红，再修，再跑相邻套件；不删测试、不降低断言、不把 skip 当通过。§1 的差异表是本轮复核结论，与 GPT 评审不一致处以本表为准。§16 的决策点若未获答复，按"建议"执行并记录；实现中发现结论不可行时提出新决策点并停下相关项。严格遵守不合入、不推送、不灰度、不签名的既有决定。最终输出逐项完成情况、实际测试命令与结果、最新 SHA、遗留风险与下一步建议；未满足 DoD 不得宣称 DONE。

---

## 19. 索引

- GPT 评审：用户 `~/Downloads/OctoAgent_DSH_M9代码评审与多Agent_UI差距分析_02bd77c9c.md`（sha256 `d84ec297…3940a5`）
- 本方评审：`docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md`
- 前序任务书：`docs/goal/OctoAgent_DSH_M9可靠性收口与多Agent工作台任务书_20261217.md`（M9-30…M9-36 编号沿用）、`docs/goal/OctoAgent_DSH_M8代码评审与优化任务书_20261217.md`、`docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md`
- 账本：`docs/goal/deepseek-harness-migration/{PROGRESS,TEST_MATRIX,TEST_REPORT,RISK_REGISTER,RELEASE_CHECKLIST,FINAL_ACCEPTANCE,CAPABILITY_MAP,DEV_SYNC_MATRIX,TRIAL_MERGE_CONFLICTS}.md`
- 关键源码：`packages/opencode/src/runtime/{session-view,submit-gate,service,adapter,event-bridge,task-plan,model-bridge,tool-bridge,mcp-bridge,approval,session-map,capability,control,process,profile,memory,migrate-session,migrate-batch}.ts`、`packages/opencode/src/server/routes/instance/{runtime,agent-tasks}.ts`、`packages/octo-*/index.js`、`packages/app/octoapp/{components/agent-task-center/*,context/{agent-task,sync,submit-receipt}.ts,pages/make/index.tsx}`、`packages/desktop/scripts/stage-runtime-resources.ts`
- DSH：锁定版 `.tmp/dsh/node_modules/@deepseek-ai`（`0.2.2-rc.5`）；对照版 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh`（`0.3.0-rc.2`，含 `docs/upgrade-guide/README.md`）

---

## 附录 A：GPT 评审条目处置对照表

| GPT 条目 | 处置 | 本任务书位置 |
|---|---|---|
| P0-01 删除放行 | 采纳（已核验） | M10-0-1、AT-01、AT-21 |
| P0-02 重叠停止 | 采纳（已核验） | M10-0-2、AT-02 |
| P1-01 路由写入 | 修正后采纳（问题是意图与实际不一致，非默认值覆盖） | M10-A-1、AT-03 |
| P1-02 MCP sessionId | 采纳（已核验） | M10-A-2、AT-04 |
| P1-03 事件桥空 attempt | 采纳；并指出 M9-38 未执行且未登记遗留 | M10-0-8、AT-05/AT-19、M10-J-6 |
| P1-04 R-102 / R-105 | 采纳（已核验 `planOf`） | M10-D-7、M10-G-4、M10-H-2 |
| P1-05 R-101 / R-103 | 采纳 | M10-A-9、AT-06 |
| P1-06 dev 差异 / UI_PARITY | 采纳（数字更新为 195 / 183） | M10-I、AT-13 |
| P2-01 octo-task-bridge | 采纳（已核验 staging） | M10-A-10 |
| P2-02 账本口径 | 采纳 | M10-J-6 |
| §1 完成度百分比 | 不采纳为验收口径 | §1.4、§14、§17 |
| §2 M9 变更复核表 | 采纳为回归清单 | §14 AT 列表 |
| §3 仓库测试记录 | 采纳（含"两组 runtime 不可相加"的告诫） | §14 执行纪律 |
| §4 DSH 能力差距表 | 采纳并补充版本/组合/重复建设三层根因 | §1.2、§1.3、M10-B、M10-C |
| §4 会话接口限制表 | 采纳（已核验） | M10-C-2 |
| §4 长历史性能 | 采纳复测口径 | M10-J-2、D5 |
| §5 多 Agent UI 接入清单 | 采纳为 M10-E…M10-H 范围 | §8–§11 |
| §5.1 拓扑局限 | 采纳（已核验） | M10-E-3 |
| §5.2 工作台布局 | 采纳 | M10-F-4 |
| §5.3 交付验收 | 采纳 | M10-G |
| §6 dev 功能对齐表 | 采纳（数字更新；补充在收敛的 model-status 线） | M10-I |
| §7 推荐实施顺序 | 采纳为阶段骨架，插入 M10-B/C/D 与闸门 G1/G2/G3 | §2 |
| §8 验收清单 AT-01…13 | 采纳 | §14 |
| §9 建议决策（暂缓合入、先验删除与停止） | 采纳 | §0、§2 G1、D3 |

## 附录 B：本次核验记录

| 断言 | 方式 | 结果 |
|---|---|---|
| `no-runtime` 折叠查询失败 | 读 `session-view.ts:1043-1044,1545-1561` | 成立 |
| 闸门为布尔、无令牌 | 读 `submit-gate.ts:18-34,59-71` + `session-view.ts:1040,1077` | 成立 |
| MCP 插件不传 sessionId | `grep -n "runtime/mcp/list" packages/octo-mcp-bridge/index.js` → `:133` | 成立 |
| 空 attempt 标记匹配不到迟到分片 | 读 `event-bridge.ts:184-186,497,754` | 成立 |
| M9-38 未执行且未登记 | `grep -n "M9-38"` 于 M9 任务书（仅 `:290`）、`PROGRESS.md`、`TEST_MATRIX.md`、`RISK_REGISTER.md`、提交说明 `02bd77c9c` | 成立（仅任务书 §12 提及） |
| `planOf` 丢弃 ok/reason | `grep planOf` → `packages/app/octoapp/context/agent-task.ts:164` | 成立 |
| 拓扑按 agent 名兜底、过滤无步骤 owner | 读 `agent-topology.tsx:29-66` | 成立 |
| `/capabilities` 只探服务存在 | 读 `octo-runtime/index.js:456-467` | 成立 |
| 消息编辑/删除/revert 仅显示层 | 读 `session-view.ts:1391-1439` | 成立 |
| octo-task-bridge 在 staging | `grep` → `stage-runtime-resources.ts:89` | 成立 |
| dev 落后提交数 | `git fetch origin dev`（`e0b2600b4..a21551ee0`）→ `git log HEAD..origin/dev \| wc -l` = 195；`git diff --name-only HEAD...origin/dev` 统计 UI 183、opencode src 98 | 成立；132 为陈旧引用下的旧数 |
| dev 独有 `model-status-indicator.tsx` / `dialog-memory.tsx` | `git ls-tree -r --name-only origin/dev` | 成立 |
| 推理档位被丢弃 | `grep reasoningEffort runtime/*.ts` → 仅类型声明与转发，`streamText` 未使用 | 成立 |
| 迁移器无产品调用方 | 全仓 grep `migrateSessionToDsh` / `migrate-batch` → 仅测试与自身 | 成立 |
| 实验路由无守卫 | 读 `server/routes/instance/runtime.ts:15-128` + `index.ts:220` | 成立 |
| 五张 per-session Map 无清理 | `grep` `event-bridge.ts` 的 `delete(` / `.clear()` 与 `:375-406` 定义 | 成立 |
| 收据只对账一次 | 读 `pages/make/index.tsx:4717-4747` | 成立 |
| `sync.error` 零消费方 | 全仓 grep `error(session` / `.error(`（排除 `console.error`） | 成立 |
| `TerminalPanel` 零消费方 | 全仓 grep `TerminalPanel` → 仅定义 | 成立 |
| 任务中心无 i18n key | `grep` `i18n/*.ts` 无 task/plan 相关 key | 成立 |
| `dsh-base` 已挂 goal/jobs/workflow/agent-team | 读 `.tmp/dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml` | 成立 |
| DSH 0.3 包集合差异 54/8 | `comm` 对比 `.tmp/dsh` 与安装版 `@deepseek-ai` 目录 | 成立 |
| 0.3 删除 `sessionController.modelCatalog()`、新增 `ctx.modelController.catalog()` | 两侧 `dsh-api-session-controller/src/index.ts`（OLD `:326,343-344`；NEW 无）、NEW `dsh-api-settings-controller/src/models.ts:108,113,144` | 成立 |
| 0.3 删除 `ctx.tools.definitions()`、提供 `getAll(scope?)` | 两侧 `dsh-tools/src/index.ts`（OLD `:305`；NEW `:387`） | 成立 |
| `restrict()` 校验措辞由"global"改为"inherited"（scoped ctx、空 filter、`run_code` 限制两侧一致） | 两侧 `dsh-tools/src/index.ts`（OLD `:162-187`；NEW `:273-295`） | 成立 |
| `SessionListValue` 升级后仍只有 `items`（无 cursor） | 两侧 `dsh-api-session-controller/src/types.ts`（OLD `:252-254`；NEW `:195-197`） | 成立（M9-26 结论在 0.3 仍有效） |
| header 字段是 `parentSession`（列表项才是 `parentSessionId`） | 两侧 `dsh-session/src/types.ts`（OLD `:112,158,439`；NEW `:118,164,369`）与 `dsh-api-session-controller/src/types.ts`（OLD `:163`；NEW `:108`） | 成立（`session-resolve.ts:88` 读列表项字段，正确） |
| Node 引擎 `>=24.9.0` → `^24.22.3 \|\| >=26.13.1` | 两侧 `dsh/package.json`（OLD `:184`；NEW `:195`） | 成立 |
| 0.3 base 新增 `agent-preset-registry` 行、sdk-app 新增 `mcp-manager` 行 | NEW `dsh-base/cordis.patch.yml:185-186`、NEW `dsh-sdk-app/cordis.patch.yml:132-133`（OLD 两侧均无） | 成立 |
| `ImageRequestTarget.maxBytes` → `maxImageBytes` + `imageTargetBytes` | 两侧 `dsh-attachment/src/types.ts`（OLD `:148`；NEW `:148-150`）；仓内 `octo-model-bridge/index.js:145` 仍返回 `maxBytes` | 成立（必改） |

---

## 附录 C：升级实施清单（`0.2.2-rc.5 → 0.3.0-rc.2`）

> 依据：安装版 `docs/upgrade-guide/README.md`（v0.2.2-rc.5 之后 8 节）＋ **两侧源码逐项 diff**（`OLD=.tmp/dsh/node_modules/@deepseek-ai`，`NEW=安装版 ASAR 内 @deepseek-ai`）。✅ = 主代理已亲自核验；◻ = 子代理核验（源码级），spike 阶段需实机确认。

### C.1 必须改的调用点

| # | 位置 | 0.2.2 | 0.3 | 改造 | 量 |
|---|---|---|---|---|---|
| 1 | `packages/octo-runtime/index.js:446,451`（`GET /tools`） | `ctx.tools.definitions()` / `definitions(scope.key)` | `definitions` 已删除 | 改 `getAll()` / `getAll(scope.key)`（同名多定义时抛 `ToolCompositionError`） | S ✅ |
| 2 | `packages/octo-runtime/index.js:363`（`GET /session/model-catalog`） | `ctx.sessionController.modelCatalog()` | 已从 session-controller 删除（含 `initializeDefaultModel`） | 改 `ctx.modelController.catalog()`（`dsh-api-settings-controller`，Remote namespace `models`，`inject ['llm','agentDefaultModel']`），profile 增 settings-controller row；`control.ts:96-98` 的路由同步改 | S ✅ |
| 3 | `packages/octo-agent-tools/index.js:62,85` | `definitions()` + `restrict({allow}\|{deny})` | `definitions` 删除；`restrict` 仍要求 scoped ctx、拒空 filter 与 `run_code`，但校验措辞由"unknown **global** tool"改为"unknown **inherited** tool" | 改 `getAll()`；`allow` 白名单只能含**继承**工具名（preset 自身注册名会抛错），需对工具桥异步注册的工具做兜底 | S ✅ |
| 4 | `packages/octo-model-bridge/index.js:145` | `imageRequestTarget → {width,height,maxBytes}` | `{width,height,maxImageBytes,imageTargetBytes}` | 返回 `{width,height,maxImageBytes:image.bytes,imageTargetBytes:image.bytes}` | XS ✅ |
| 5 | `packages/octo-tool-bridge/index.js`、`octo-task-bridge/index.js` | `register(definition, options?)`；`exec.parent: ToolExecutionToken`、`toolSet` | `register(tool)`（去掉 `options.when`）；`parent: {token, host}`、`toolStep`、`exec.definition`、`exec.host`；工具执行器→根注册表 | 签名兼容（未用 `when`、未读 `parent`/`toolSet`）；**建议声明 `host: 'independent'`**，否则会话选择远程执行主机时以 `HOST_UNSUPPORTED` 失败 | XS ◻ |
| 6 | `packages/octo-agent-presets/index.js` | `agentPresets.register/list/acquireScope`；registry `Config.default` 必填 | 三方法实现未变；`default` 变可选，缺省抛 `agent-preset/no-default`；新增 `remoteComposedPreset`、`agentPresetSelectable` 投影；agent 进入 `running` 且日志未记录时**自动追加 `agent-preset/selected`** | 确保 profile 仍写 `default`；复核 `memory.ts:453` 的 agent 归属时机 | XS ◻ |
| 7 | `packages/octo-agent-persona/index.js:31-39` | `systemPrompt.section({name,order,text,interpolate,complete})` | 字段全保留；同名不再抛错（就近 scope + 最新注册胜出）、文本渲染前 **trim**、新增 `replacement`/`retirement` 与 admission/supersession 通知写入会话 | 无需改；验证 persona 首尾空白被裁、system 通知是否进入 memory/read-model 投影 | XS ◻ |
| 8 | `packages/opencode/src/runtime/process.ts:34,100-124` | Node `>=24.9.0` 断言 | `^24.22.3 \|\| >=26.13.1`（**Node 25 不支持**） | 提高门槛并拒绝 25.x | XS ✅ |
| 9 | `packages/desktop/scripts/stage-runtime-resources.ts:46,67-70,77` | `EXPECTED_DSH="0.2.2-rc.5"`、Node ≥24.9 | 同上 | 改 `0.3.0-rc.2`、Node 门槛；`OCTO_DSH_SOURCE` 必须指向**解压后**的 `node_modules`；同步 `verify-runtime-resources.ts` / `verify-packaged-runtime.mjs` | XS ✅ |

### C.2 `profile.ts` 必改项

| # | 现状（`profile.ts`） | 0.3 事实 | 改造 |
|---|---|---|---|
| 1 | `:92-97` `insert id: mcp-manager, inject:[credentials]` | **sdk-app 已 insert 同 id 行**（NEW `dsh-sdk-app/cordis.patch.yml:132-133`） | 删掉该 insert 或改为 patch；`mcpManager:false` 时 0.3 仍会挂载（`/capabilities.mcpManager` 恒 true），需重新定义该开关语义 |
| 2 | `:104-114` `insert id: agent-preset-registry` + `config.default` | **base 已有该行**（`disabled: true`，NEW `dsh-base/cordis.patch.yml:185-186`） | 改 patch：`- id: agent-preset-registry` / `disabled: false` / `config.default: …` |
| 3 | `:117-124` `- id: skill-filesystem` + `customSkillDirs` | sdk-app 现在也 patch 该行（注入 `dsh-agent-preset/skills`） | patch 会**整段替换 config** → 必须把 dsh-doc 技能目录一并写入 `customSkillDirs`，否则丢失 |
| 4 | 无 | base 不再写 `tool-fs config.applyPatch: false` | 决定是否补 `- id: tool-fs` + `config: {applyPatch: false}`（否则模型多出 `apply_patch`） |
| 5 | 无 | sdk-app 新增 `action-cards` / `creation-recommendations` / `plugin-recommendations` / `cordis-host-runner`+`tool-cordis`（模型可见 `cordis_inspect`）、`sdk-jsonrpc-server.startupWaitMs: 5000` | 决定是否 `tool-cordis disabled: true`、`action-cards config.enabled: false`；评估 5s 启动等待对首条 prompt 时延的影响 |
| 6 | `:126-177` `permission` / `tool-subagent` / `compaction-basic` | config 字段全部保留 | 无需改 |
| 7 | `DEFAULT_BUNDLES = base + sdk-app` | 仍存在；**新增 `dsh-sdk-preset` bundle**（把 `tool-fs`/`tool-bash`/`tool-skill`/`skill-filesystem`/`compaction-basic`/`tool-subagent`/`tool-web`/`tool-todo` 等 host 行 `disabled: true`，改由 preset 声明） | **不采用**（会使 `profile.ts` 的 patch 目标失效） |

### C.3 行为变化与护栏（需在 M10-B 内决定）

1. **Node 25 不再支持**（`^24.22.3 || >=26.13.1`）——影响 `process.ts` 断言与打包脚本；`.tmp/node24` 需升级到 24.22.3+。
2. **不启用 `dsh-session-persistence-sqlite`**：旧库首开即升级且**不可回退**；本次升级只用 JSONL。
3. **不采用 `dsh-sdk-preset`**（见 C.2-7）。
4. **会话格式仍为 v4**，迁移器写入的 12 类事件仍存在 → `migrateSession` 无需改；`SessionHandle`（`read/append/flush/close`）两侧**逐字节相同**。
5. `ctx.sessions` 在 0.3 变为接口（`create/fork` 迁到 `ctx.sessionData`），但 OctoAgent 只 inject `sessions`、实际只用 `sessionPersistence` → **无需改造**。
6. `SessionListValue` 仍无 cursor → **B-06 / M9-26 的结论在 0.3 依然成立**，升级不解决列表分页。
7. `cancel` 仍是 `agent.cancel({kind:'user'},{keepInbox:true})` → M9-02 的 `updateQueue` 绕行继续有效。
8. 0.3 的 `cordis-plugin-include` YAML 解析器由 js-yaml 换为 `yaml`（YAML 1.2 core + 自定义 `!!js`）——`profile.ts` 手写的 patch 只含普通标量/列表，风险低但需实机确认。

### C.4 确认未变（避免误判为"必须改"）

`ctx.sessionPersistence.create/open/list/stat`（`create` 仅新增可选 `parentSource`）｜`ctx.sessionController` 的 `list/search/create/selectModel/rename/fork/prompt/attachment/updateQueue/cancel/page/events/state/wait/follow/projections`（仅 `SessionForkRequest` 新增 `origin?: 'side'`；workspace 相关方法迁到 workspace-controller，OctoAgent 未用）｜SDK stdio JSON-RPC 的 8 个 client→server 方法与全部 server→client 通知（仅新增可选 `timeZone` / `permissionMode`；`session/resume` 现拒绝未知参数，OctoAgent 只传 `sessionId`）｜`approval/request` 与 `user-question/ask` 线协议（逐字相同）｜Session 事件名与载荷（`turn/*`、`user/message`、`assistant/message`、`tool/call|result`、`subagent/catalog`、`compaction/*`、`agent-preset/selected`、`agent/inbox/spliced`、`agent/assistant-stream` 帧）——`known-event-types` 仅新增 `action-cards/decision`、`workspace-root/change`（`data.environment`→`data.host`）｜`LlmAdapter` 成员与签名（仅 `imageRequestTarget` 默认值变化）、`resolveModel` 的 `reasoning.efforts` 约束｜`ctx.mcpManager.register/list`（新增可选 `oauth`/`reconnect`/`toolLoading`）｜`ctx.attachments.admitEncodedFile/readImageRequest`｜`tool-subagent.allowedAgentPresets`、`compaction-basic`、`permission-presets`、`skill-filesystem.customSkillDirs` 的 config 字段。

### C.5 spike 必查的未验证项

1. **重复 row id 的实际后果**：`mcp-manager` / `agent-preset-registry` 若保留 insert，是"双实例挂载报错"还是"后写者胜出"（两个子代理依据不同源码给出不同判断）→ 无论如何改为 patch。
2. **根注册表下异步注册工具的派发**：工具桥在 mount 后 `fetch` 再 `register`，0.3 把注册路由到"scope 选定的根注册表"，是否仍被 native 根完整采纳。
3. **`restrict({allow})` 在 preset scope 下与"继承名"规则**的实测行为（own-layer 名称是否必然抛错）。
4. **`agent-preset/selected` 自动追加**对 `memory.ts` agent 归属与会话投影的实际影响。
5. **systemPrompt admission/supersession 通知**是否作为 system 消息进入 memory/read-model 投影。
6. `ctx.modelController.catalog()` 的完整依赖（是否必须 `settings`/`credentials`）与返回是否与旧 `modelCatalog()` 同形。
7. `session/event`、`agent/*` 事件载荷的逐字段比对（本次只核对了事件名与主要字段）。
8. `ImageRequestTarget` 之外是否还有其他 `LlmAdapter` 细节差异（本次核对了成员集合与签名）。

---

## 附录 D：DSH 0.3 原生多 Agent 能力规格（D2 落地依据）

> 依据：安装版 `0.3.0-rc.2` 的包 README、`src/` 与 `docs/subsystems/`。**文档缺口（未验证）**：安装版 `docs/subsystems/` 中不存在 `agent-team.md` 与 `timeline.md`（`dsh-agent-team/README.md:163` 的链接悬空），故 Team/Timeline 结论以包 README + `src/` 为准。

### D.1 Agent Teams（`ctx.agentTeams`）

- 服务：`TeamService extends TypertRemoteService`，`inject: agents, sessions, sessionPersistence, sessionProjections, subagents`；方法 `isEnabled(caller)`、`@Remote setEnabled(agent, enabled, signal?)`、`createTask`、`getTask`、`listTasks`、`updateTask`（`dsh-agent-team/src/index.ts:46-161`）。**只有 `setEnabled` 是 `@Remote`**——任务读写必须**进程内插件**（OctoAgent 的 loopback 控制面插件可行）或经模型工具。
- 数据模型：`TeamTaskSnapshot{id: 'task-<n>', revision, subject(≤200), description(≤16384), status: pending|in_progress|completed|deleted, ownerId?, ownerName?, blockedBy: TeamTaskId[], writeScopes: string[]}`；`TeamTaskView` 追加派生 `ready`、`writeScopeWarnings`；动作 `claim|release|edit|set_dependencies|complete|reopen|reassign|delete` 全部 **CAS（`expectedRevision`）**；错误码含 `TEAM_TASK_STALE_REVISION / BLOCKED / ALREADY_CLAIMED / UNAUTHORIZED / INVALID_TRANSITION / DEPENDENCY_CYCLE / HAS_DEPENDENTS / NOT_FOUND / DELETED / LIMIT / PERSISTENCE_UNCONFIRMED / STATE_CORRUPT / DISABLED / LEAD_REQUIRED / MEMBER_NOT_FOUND`。
- DAG：每次提交后全图校验 `missing|duplicate|cycle`（`src/task-graph.ts`）；配置 `maxTasks`（默认 256）、`defaultEnabled`（默认 false）；`maxMembers/maxMessageBytes/disposalTimeoutMs` 已移除且启动报错。
- 成员与身份：**无独立成员表**，成员 = subagent 树，root 由 `ctx.subagents.rootOf(caller)` 解析；历史 `team/member` 可读但**不授权**；`reassign` 仅 root 可用，目标必须是 root 自身或 `listDescendants()` 中 `mode==='continuable'` 的后代。
- 写入范围冲突：`writeScopes` 只产出**建议性**重叠警告（不阻塞、不加锁）；无 worktree/文件锁/合并。
- 失败重分配：**无**——不活动、中断、进程退出、失败都不释放 owner，只能 root 手动 `reassign` 或 owner `release`。
- 事件与持久化：Session 事件 `team/mode`、`team/task`(v2)；权威 = Lead(root) Session log + `agentTeam` projection（`stateVersion 7`）；flush 失败/无监听者 → `TEAM_TASK_PERSISTENCE_UNCONFIRMED`，需先读再重试。
- 模型工具：`team_task_create|list|get|update`，仅当 root 处于 Team mode 时对整棵树注册。

### D.2 Goal（`ctx.goals` + round driver）

- `GoalRef{id, revision}`；`GoalSnapshot{objective, phase: active|paused|blocked|complete, blockedReason?{code, message}, maxGoalRounds}`；`GoalView` 加 `roundsStarted/createdAt/updatedAt/activation: armed|disarmed`（**进程本地、不持久**）；projection key `goal`；事件 `goal/change`(v1) 与 cordis `goal/changed`、`goal/activation-changed`；续跑轮次归属 `user/message.source = {kind:'goal', goalId, revision, round}`。
- round driver：仅在 agent `idle`、无竞争排队消息、fiber ACTIVE 时驱动；先 `sessions.flush` 做 checkpoint，再 `subagents.waitForTreeWork`；`roundsStarted >= maxGoalRounds` → `block(code:'round-limit')`；`agent.followup(<goal_round>)` 入队；`agent/pre-step` 复核 reservation（id/revision/round/phase/armed），失效即 `reject`；`agent/error`、`turn/end:max-tokens`、`disposed` → `disarm`；入队失败/提示被拒 → `block('queue-failed'|'prompt-rejected')`；驱动异常一律 disarm（fail-closed）。
- **限制**：每 session 仅一个 current goal；resume/fork 后 active goal 自动 disarm，需显式 `resume`；`maxGoalRounds` 只计轮数（不计量 token/金额/时间）；无独立 evaluator；**无 needs-operator 队列**——"人工处置"只能用 `blocked + code + 人工 resume` 近似。

### D.3 Jobs（`ctx.jobs` / `ctx.jobController`）

- 状态机 `running|stopping|completed|killed|failed`；`JobView{id('<kind>-<uuid16>'), kind, label, owner?, outputLimitBytes?, status, progress?, detail?, exitCode?, startedAt, finishedAt?, output{total, earliest, spillPaths?}}`；事件 `registered|progress|stopping|removed|settled(cause, awaited)|output`。
- **进程内、随进程消亡**；Session log 只有 log-only 的 `job/registered` / `job/settled`；teardown 时最终 settled 可能未落盘。远程面 `ctx.jobController`：`@Remote stream list/follow`、`@Remote('kill') kill`（owner-fenced）；**无跨 session 查询、无重启恢复、无重试**。与 `ctx.schedule`（Host 定时消息）无关。

### D.4 Timeline（`dsh-timeline`）

- **不是 ctx service**；实验性 bundle、默认关闭。注册 `timeline` projection、工具 `timeline_tree|tasks|pull|read|reply`、`/timeline` 命令、RPC `/timeline`（仅 `edit`/`locale`）。
- 模型：`Tree{id,title,description,tasks[],createdAt,lastTaskUpdate?}`；`Task{id,parent|null,title≤120,description≤320,status: pending|active|paused|blocked|done|retired, done:[n,n], timeShare, remaining, mode: serial|parallel, note≤400, details≤4000, priority P0..P3|null, createdAt, updatedAt, history: TaskRevision[]}`；`Annotation`（讨论 + `control: pause|resume`）；`Report{id, level 0..4, start, end, policy, children[], source: model|no-activity, toolCount, covered, contextSeq, summary{progress, uncertainties, userActions}}`。
- 上限：7 天报告、512 讨论、50400 reports、每次更新写整棵树 ≤2MiB。`Replace Todo tools` 默认开启时取代 `dsh-tool-todo`；共存行为未验证。

### D.5 Workflow（`ctx.workflowEngine`）

- `start(request) → WorkflowRun{id, meta, result, cancel, dispose}`；`WorkflowStartRequest{script, meta{name,description,whenToUse?,phases?}, args?, subagentProvider?, maxTotalAgents?, parent(必填), signal?}`；`WorkflowResult{value, stopReason: completed|cancelled|error, error?, errorCode?, agentsStarted}`。
- 执行：PTC 引擎（Node PTC 进程）；每个 `agent()` 启动一个受管 subagent Activation（父固定为 `parent`），可带 `outputSchema`；`pipeline/parallel`；`maxTotalAgents` 默认 1000；并发受 PTC `maxPendingCalls` 限制；**无整体超时**。
- 事件 `workflow/start|phase|log|agent-start|agent-end|end` 为 observe-only 快照（**不含 result value、不暴露 cancel 句柄**）；历史只在父 Session 记录 `tool-workflow/run-start|agent-start|agent-end|run-end`（`runId+seq` 配对，缺尾=中断证据），**无运行注册表/查询 API**。

### D.6 可观测与追溯

- **SessionEventMap（53 类）**：含 `assistant/attempt`（内嵌完整 compact stream → **失败/重试/取消的 attempt 可追溯**）、`tool/call|result|ptc-dispatch(-start)`、`approval/asked|decided|policy`、`goal/change`、`team/*`、`job/registered|settled`、`subagent/catalog|descriptor|model-selection-policy`、`compaction/start|end|summary|prune`、`model/selection`、`permission/preset`、`plan/mode`、`schedule/change`、`todo/write`、`deliverables/presented`、`workspace/changes`、`session/title`、`command/run|done`、`sandbox/mode`、`agent/inbox/spliced` 等。
- **`ctx.sessionQuery`**：`listSessions/filterSessions(id|cwd|created-at/parent/availability)`、`readSession`、`listEvents/filterEvents(seq|time|type|surface|text)`、`readSurface`、`readEvent(seq±before/after)`、`traceSession`（ancestors + 递归 descendants）、`traceEvent`（replacedBy/replacementChain/sourceEventSeqs/derivedEventSeqs）、`searchSessions/searchEvents`（全文 + cursor 分页，SQLite provider）、`readTitle`、`observeSession`；17 个错误码。
- **投影全集**：`agentTeam, goal, timeline, todos, plan, permissions, agentPreset(+Selectable), inbox, subagentCatalog, subagentTiming, subagent, sessionStats, turnOutline, tokenUsage, contextPressure, contextBreakdown, title, sessionListMetadata, workingDirectory(+Host), userQuestions, actionCards, imageLimits, conversationContinuation, worktree, forgeChangeRequests, forgeWorktree, forkLineage`。
- **用量**：`sessionStats{turns, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens}`；`tokenUsage{uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}`——**无 reasoning 桶、无 Cost**（单次 `TokenUsage` 有 `reasoningTokens`，累计投影不含）；`turnOutline{turn, seq, prompt, response}`。
- **checkpoint**：`dsh-session-checkpoint-policy` 是持久化 flush 屏障（模型请求前 / 顶层工具前 / pre-step），**不是产品级 checkpoint 记录**；崩溃后未匹配 tool call → `TOOL_OUTCOME_UNKNOWN`，不自动重试；可作 checkpoint 语义的只有 `compaction/*`。
- **deliverables**：`deliverables/presented{turn, callId, files:[{path, description?}]}`——**无版本、无哈希、无签收**。

### D.7 子 Agent 与父子关系

- `ctx.subagents`：`registerProvider/getProvider`、`startActivation`（local continuable / external）、`rootOf`、`capacityOf{running,limit}`、`namesOf{self,parent}`、`resolveName`、`waitForTreeWork`、`sendMessage`、`interrupt(target, authority: user|ancestor)`、`selectModel`、`drainDescendants`、`listDescendants(rootId) → {parentId, depth, path?}`；Remote：`prompt` / `interruptByUser` / `selectModelByUser`；事件 `subagent/start`、`subagent/end`（按 tree root 过滤）、`subagent/provider-added|removed`。
- **Session header**：`parentSession`、`origin: 'subagent'|'side'|'rewind'`、`delegationDepth`（持久化）、`agentPreset`、`isSeeded`、`cwd`；`agent-preset/selected` 既是 session 事件也是 cordis emit。
- **稳定实例 ID = SessionId（durable）**；名字是 model-facing（`lead` 或 slash path，缺名退回 SessionId）；`subagentCatalog{id, createdAt, mode: continuable|one-shot|external|unknown, label?, name?}`；`subagentTiming{settledMs, active{since,through}, lastTurnCompleted, lastTurnEndedAt}` 可作**准活跃度（非心跳协议）**。
- 重启可恢复：continuable 子会话有 durable Session，可冷恢复（`sendMessage` 冷恢复、`selectModel` 维护性恢复），但**必须有 live root**；无"自动恢复整棵树"（`session-auto-resume` 范围未验证）。

### D.8 与 OctoAgent 自建能力的边界（D2 落地准则）

**必须保留自建**：① 审批/提问产品 UI 与策略（DSH 只有 `ctx.approval`（outcome `allowed-once|rejected|cancelled|unavailable`，策略仅 `ask|never`，审计 `approval/asked|decided`）与 `ctx.userQuestions` answerer 瀑布）；② Evidence 与人工签收（无原生签收/版本记录）；③ 副作用处置（DSH 明示"durable intent ≠ exactly-once"，建议工具用 `exec.callId` 作幂等键）；④ 提交收据幂等（无 receipt 记录；`team/task.revision`、`job/settled` 仅部分替代）；⑤ 产品侧会话投影/overlay（DSH projection 可被外部读，但产品字段需自建 projection 或 overlay）；⑥ 权限规则映射。

**改为薄适配**：plan/step/dispatch/evidence 四表 → `team/task`（DAG + CAS）+ `agentTeam` projection；长程自动续跑 → goal + round driver；后台执行 → jobs；进度树/定时报告 → timeline（可选）；子代理编排 → subagents / workflow。

**双写/双源风险（必须显式规避）**：① plan 表与 `team/task` 双写 → 以 revision CAS 为唯一权威，plan 表降级为**只读索引**；② evidence 表与 session log 双源 → evidence 只存"session seq 引用 + 签收"；③ goal **每 session 单例**，与产品"多任务"语义冲突（需产品侧决定：一个会话多任务如何映射——多 session 或 goal 之外的 task board）；④ timeline / todo_write / 产品 step 三源并存；⑤ jobs 进程内，重启后需标记 unknown 而非重建；⑥ 迁移期 dispatch 表与 `subagentCatalog` 并存 → 成员权威必须是 `subagentCatalog`。

### D.9 原生缺口（需自建或扩 DSH 插件）

| 能力 | 原生状态 | 结论 |
|---|---|---|
| per-agent 心跳/租约 | 无（仅 `subagentTiming` 派生） | 自建（timing + `agent/status`） |
| needs-operator 聚合 | 无（仅 goal `blocked{code}`；team 无此态） | 自建 |
| attempt 级记录 | 有 `assistant/attempt` | 直接用 |
| 跨项目/全局查询 | `sessionQuery` 可按 cwd/parent 过滤全 corpus；team/goal/jobs/timeline **无跨 session 聚合** | 自建索引 |
| 实例级中止/重试/重分配 | `interrupt`（user/ancestor）+ root 手动 `reassign`；无重试、无自动释放 | 自建策略层 |
| 版本化交付物与签收 | 无（`deliverables/presented` 仅路径 + 描述） | 自建 |
| Cost / reasoning 用量聚合 | 无（tokenUsage 四桶；单次 usage 有 reasoningTokens） | 自建（从事件 fold） |
| per-tool 耗时分布 | 仅 `toolMs` 总和 | 自建（`tool/call`→`tool/result` fold） |
| 写冲突强约束 | 无（writeScopes 建议性） | 自建（worktree / 锁 / review gate） |
| 进程外写任务板 | 无（仅 `setEnabled` 是 Remote） | 需 DSH 侧薄插件或 loopback 控制面（OctoAgent 已有） |

### D.10 落地路线（按依赖顺序）

1. **只读桥接**（无前置）：在 loopback 控制面插件注册只读 RPC——`ctx.sessionQuery`（`listEvents/traceSession/readEvent`）+ `ctx.sessionProjections.getProjections`（`agentTeam`/`goal`/`subagentCatalog`/`sessionStats`/`tokenUsage`/`turnOutline`）。产出"DSH 事实视图"，验证投影在进程外可读。
2. **任务板写适配**（前置 1）：封装 `ctx.agentTeams.createTask/updateTask/listTasks`（需 exact live Agent caller）；plan/step 表降级为只读索引，以 `revision` CAS 为权威。产出任务 DAG 单一来源 + 双写守卫。
3. **成员与编排**（前置 2）：以 `ctx.subagents.listDescendants/rootOf/namesOf` 替换 dispatch 成员表；`sendMessage/interrupt` 替换自建派发；失败重分配策略自建（轮询 `subagentTiming` + root `reassign`）。产出稳定实例 ID / 父子关系 / 状态视图。
4. **长程续跑**（前置 2）：`ctx.goals` + round driver 承接"长程任务"；产品侧自建 needs-operator 队列（映射 `blocked.code` + 人工 `resume`），处理"每 session 单 goal"限制。
5. **后台作业与定时**（前置 1）：`ctx.jobs`（进程内）+ `ctx.jobController` 远程读杀；重启后标记 unknown；`ctx.schedule` 承接定时投递。
6. **产品语义层**（前置 2–4）：自建审批 UI/策略（注册 `ctx.approval` answerer + `ctx.userQuestions` answerer）、Evidence（引用 session seq + 人工签收）、副作用处置与提交收据幂等（`exec.callId`）。
7. **可观测与用量**（前置 1）：基于 `sessionQuery` + `sessionStats`/`tokenUsage`/`turnOutline` + `assistant/attempt`/`tool/*` fold 出 Inspector 与用量（补 Cost、reasoning、per-tool 耗时）。
8. **可选增强**（前置 5）：按需启用 `dsh-timeline`（进度树 + 定时报告）或 `dsh-workflow`（脚本 fan-out）；先验证与产品 step 表的三源冲突再开。
