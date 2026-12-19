# exp/harness-base-switch 分支评审：DSH 能力差距、UI 缺口与下一步计划

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-18 |
| 分支 | `exp/harness-base-switch`，HEAD `02bd77c9c`（M9 第十四轮） |
| 基线 | `origin/dev`，merge-base `aab55d6d88` |
| 规模 | 283 提交 / 416 文件 / +125,305 −1,131；源码侧 197 文件 +29,299 |
| 方法 | 主代理通读任务书/账本 + 四个只读子代理（DSH 能力盘点、后端 runtime、UI、文档状态）+ 主代理逐条复验关键断言 |
| 证据标记 | ✅ = 主代理已亲自核验（命令/行号可复现）；◻ = 子代理只读复核，未逐条复验 |

---

## 0. 结论摘要

1. **底座切换本身是成功的**：会话/事件日志、agent loop、工具协议、preset、压缩、MCP manager、审批与提问回调都接到了 DSH 原生能力上，真实 DSH 环境下 `test/runtime` 504 pass / 0 fail，M9 的 P0（重复提交、停止确认、路由持久化、UI 危险入口）已收口。
2. **最大的能力差距不是"少做了功能"，而是版本与组合**：分支锁定 DSH `0.2.2-rc.5`，而 DSH 已到 `0.3.0-rc.2`；这之间有 54 个新包、8 个包被移除/改名。同时 profile 只挂 `dsh-base + dsh-sdk-app`，web-app bundle 里的统计、大纲、日志导出、workspace changes、终端/作业控制器等一概未挂。**（2026-12-18 后续核验修正）**：两侧源码逐项 diff 后，升级的实际影响面小于本节初稿的判断——`sessionPersistence`、`sessionController` 主体、SDK 方法集、事件载荷与会话格式 v4 均未变，必须改的只有 6 类（`tools.definitions→getAll`、`modelCatalog→modelController.catalog`、`ImageRequestTarget`、profile 行冲突、Node 引擎、打包源）。详见 `docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md` 附录 C。
3. **第二个差距是重复造轮子**：DSH 原生已有 goal / plan-mode / jobs / workflow / agent-team / todo / approval / user-questions，且 `dsh-base` 已经挂载；分支却自建了 1868 行的 task-plan + dispatch + evidence + 幂等收据 + 四张投影表 + 自研 SSE 中继 + 自研控制面。工具面上还出现两套同义工具（`todo_write`/`todowrite`、`task`/`subagent`、`web_fetch`/`webfetch`、`ask_user_question`/`question`）。
4. **M9-F…M9-I（多 Agent 工作台、Inspector、交付中心、统计、全局任务中心）尚未开始**——这正是决定"建在 DSH 原生 agent-team/goal/timeline 上，还是继续建在自有 task-plan 上"的最佳时点，也是本计划的核心决策点。
5. **存在若干"已实现但产品不可达"的能力**：历史会话迁移（只有测试调用）、MCP OAuth、preset 漂移观测、cwd 切换、会话搜索路由；以及一条**已核验的功能性缺陷：UI 选择的推理档位（variant/reasoningEffort）在宿主模型桥被静默丢弃**。
6. **UI 侧 P0 集中在"提交收据"与"失败可见性"**：收据文案承诺"稍后自动对账"但只对账一次；`submitting` 无超时；`sync.error()` 无任何消费方（加载失败仍显示空会话）；任务中心全中文硬编码、无 i18n；终端面板代码存在但不可达。
7. **与 `origin/dev` 的差距在扩大**：落后 132 提交、120 个 UI 文件差异，`UI_PARITY.md` 仍未产出；用户已决定本轮不合入。
8. **账本与证据可信度欠账**：文档仍写"改动未提交"（实际已提交）、`TEST_MATRIX` 索引与正文口径矛盾、`RISK_REGISTER` 有重复 R-94、`TEST_REPORT` 仍是旧数字、`test/server` 11 个失败长期以"属基线"带过、第九轮指出的恒真断言/恒 exit 0 脚本未整改。

---

## 1. 分支改动画像

### 1.1 架构链路（现状）

```
UI ──HTTP──▶ routes/instance/session.ts（prompt/async/abort/command；501 策略 runtime-session-policy.ts）
             httpapi/handlers/session.ts（Effect 后端，同语义）
   │
   ├─ session-view.ts  promptRuntimeSession / submitRuntimePromptAsync
   │     SubmitGate（submit-gate.ts）· markRuntimeBusy · 附件 admit · 停止确认（abort + 队列清空 + 水位）
   ├─ service.ts      runtimeForPrompt（注册表键 = dir+provider+model；LRU）
   ├─ adapter.ts      submit（幂等收据/对账）→ enqueue（会话锁 + ensureLive/resume）
   └─ transport.ts    stdio JSON-RPC ──▶ DSH 子进程（process.ts，Node ≥ 24.9）
                                     │
        ┌────────────────────────────┴──────────────────────────────────────┐
        │ DSH 进程内插件（packages/octo-*）                                   │
        │ octo-runtime      loopback 控制面 + SSE(/stream)                   │
        │ octo-model-bridge ──▶ host model-bridge.ts（AI SDK v6 provider）    │
        │ octo-tool-bridge  ──▶ host tool-bridge.ts（产品 ToolRegistry）      │
        │ octo-mcp-bridge   ──▶ host mcp-bridge.ts                           │
        │ octo-agent-presets / persona / tools（把产品 agent 变成 DSH preset）│
        └───────────────────────────────────────────────────────────────────┘
   回传：SSE 帧 → control.ts → adapter.startControlStream（去重/重连）
        → event-bridge.ts（临时消息 + PartDelta，按目录串行队列）→ Bus → UI
   投影/持久：read-model.ts（增量水位）· session-map.ts · overlay.ts · session-meta.ts · event-log.ts（分页）
   编排：plan-tools.ts（宿主工具）→ task-plan.ts(1868) → dispatch.ts / evidence.ts
```

### 1.2 里程碑与验收状态

- 阶段 0–9（底座任务书）与 M0–M6（生产交付任务书）文档记为完成；M7 可靠性加固、M8 评审优化、M9 可靠性收口均已提交。
- **M9 状态**：`M9-0…M9-E`（P0 阻断、恢复与状态机、模型路由与多模态、安全权限与删除、任务 UI 安全闭环、归属分页与 Desktop）与 `M9-J`（工程性与账本）已完成；**`M9-F…M9-I` 未开始**。
- 验收：AT01–AT20 中 18 达成 / 1 部分（AT17 打包，Windows BLOCKED）/ 1 未做（AT15 UI 评分）；`FINAL_ACCEPTANCE.md` 自评 **PARTIAL，非 DONE**。
- 测试口径（M9 工作区）：`test/runtime` 真实 DSH 504 pass / 9 skip / 0 fail；无 DSH 394 / 162 / 0；`test/server` 287 pass / 11 fail（称与基线无新增）；desktop 241；app（任务中心 + context）294；typecheck 通过。
- 用户既有决定：**不合入 dev、不推送、不灰度、不签名**；R-92/R-93 性能预算不优化；R-94 只登记研究。

---

## 2. 相对 DSH 的能力差距

### 2.1 版本差距（优先级最高）

| 事实 | 证据 |
|---|---|
| 分支锁定 DSH `0.2.2-rc.5`（`.tmp/dsh`，打包脚本 `EXPECTED_DSH` 硬编码同版本） | ✅ `packages/desktop/scripts/stage-runtime-resources.ts:77` |
| 本机 DSH 已到 `0.3.0-rc.2` | ✅ `DSH_INSTALL_DIR/package.json` |
| 包集合差异：**54 个新包 / 8 个移除或改名** | ✅ 对比 `.tmp/dsh/node_modules/@deepseek-ai` 与安装版目录 |
| 打包源默认取 `~/dsh-spikes/S1/a/node_modules`（开发者本机路径），不可复现 | ✅ `stage-runtime-resources.ts:34` |

**0.2.2-rc.5 → 0.3.0-rc.2 的破坏性变更**（来自安装版 `docs/upgrade-guide/README.md`，✅ 已读）。**注意**：下表是按升级指南列出的"可能影响面"，其中多数经后续源码核验确认为**对本分支无影响**（`ctx.sessionData` 改造由 base 内部消化、OctoAgent 只用 `sessionPersistence`；`ToolExecutionInput.parent` 未被读取；`sessionPanelActivities`/React 19 与本分支无关）。实际必改项以 M10 任务书附录 C 为准：

| 变更 | 影响的本分支代码 |
|---|---|
| `dsh-session` 不再是插件，改挂 `dsh-session-store`；会话创建/恢复/读取/fork 改走 `ctx.sessionData`（新包 `dsh-session-data` / `dsh-session-data-persisted`） | `octo-runtime` 注入 `['sessionController','sessions','sessionPersistence']` 并直接调 `ctx.sessionPersistence.create/open/list`（✅ `packages/octo-runtime/index.js:20,271,370,378,399`） |
| 工具执行器改为根注册表（`dsh-tool-executor-*` → `dsh-tool-registry-*`），`ctx.tools` 以其为送达目标 | `octo-tool-bridge` / `octo-agent-tools` / `octo-task-bridge` 的 `ctx.tools.register / definitions / restrict`（✅ 三包 `inject = ['tools']`） |
| Agent 创建/身份改走 `ctx.agents`；`dsh-agent-loop` 不再接受 `config.agents` | `octo-agent-presets`（`agentPresets`）与 preset 子插件装配方式 |
| 模型目录与默认模型改走 `models` Remote namespace | `octo-model-bridge` 的 catalog/`resolveModel`、宿主 `/runtime/model/catalog` |
| `ToolExecutionInput.parent` 改为对象（token + target） | 工具桥 execute 上下文解析 |
| `sessionActivities` → `sessionPanelActivities`；投影发布/停止单元语义变化；会话状态改走 `ctx.sessionData` | 投影/读模型相关（若未来挂 client UI 插件） |
| 客户端插件运行在 React 19；`dsh-tool-office` → `dsh-tool-document`（`document_*`）；`dsh-tool-working-directory` → `-context` | 工具名与 Office 能力映射 |

**0.3 独有、当前分支拿不到的能力**（✅ 包名对比）：`dsh-session-data*` / `dsh-session-store` / `dsh-session-persistence-sqlite`（会话数据层与 SQLite 持久化）、`dsh-timeline`（任务树 + 进度条）、`dsh-exec-host*` / `dsh-fs-exec-host` / `dsh-remote-config` / `dsh-client-remote-connection`（远程执行主机）、`dsh-tool-session-control`（跨会话消息）、`dsh-read-aloud` / `dsh-speech-to-text-deepseek` / `dsh-text-to-speech`（语音）、`dsh-mcp-account` + 连接器账号页、`dsh-forge-gitlab`、`dsh-session-auto-resume`、`dsh-sandbox-policy-git` / `dsh-util-bwrap`、`dsh-upstream-skills`、`dsh-cua-macos` / `dsh-cua-mcp`（Computer Use 转内置）。

> 结论：**升级 DSH 不是"顺手升一下"，而是一个独立里程碑**（8 个插件全部要改），但它同时是拿到 timeline / session-data / 远程执行主机 / 语音 / 连接器账号 / GitLab forge 的唯一路径。

### 2.2 组合差距（profile 挂得太少）

`profile.ts` 只在 `dsh-base + dsh-sdk-app` 上插入：`session-controller`、`workspace-controller`、`mcp-manager`、`agent-preset-registry`、`tool-subagent`、`skill-filesystem`、`permission`、`compaction-basic`（✅ `packages/opencode/src/runtime/profile.ts:83-177`）。

未挂载、因而产品侧不可用的 DSH 能力（web-app bundle 才有）：`dsh-session-stats`（统计）、`dsh-session-turn-outline`（轮次大纲）、`dsh-session-log-export`（日志导出）、`dsh-workspace-changes`（改动文件卡）、`dsh-message-quotes`、`dsh-session-reference`、`dsh-api-job-controller`、`dsh-api-terminal-controller`、`dsh-api-settings-controller`、`dsh-api-remotes`、全套 `dsh-client-ui-*`。

直接后果（✅ `runtime/capability.ts:27,34,38-43`）：`session.share / sharePreview / init / summarize / shell / update.permission` 全部 501，`session.diff` 返回空；`session.summarize` 不可用意味着**用户无法手动触发压缩**（DSH 侧 `/compact` 命令与 `compaction-basic` 已在 profile 里，但产品没有入口）。

### 2.3 重复建设（DSH 原生已有）

| 自建实现 | 位置 | DSH 原生对应 |
|---|---|---|
| 计划编排 + 派发 + 证据（1868 行） | `runtime/task-plan.ts`、`dispatch.ts`、`task-registry.ts`、`evidence.ts`、`plan-tools.ts` | `dsh-goal` / `dsh-goal-round-driver` / `dsh-plan-mode` / `dsh-jobs-local` / `dsh-workflow-ptc` / `dsh-agent-team` / `dsh-tool-agent-team`——**均已在 `dsh-base` 中挂载**（✅ 读取 `.tmp/dsh/.../dsh-base/cordis.patch.yml`） |
| 审批/提问转回产品再映射回 DSH 词汇，alias 表三处重复 | `runtime/approval.ts`、`runtime/tool-bridge.ts`、`octo-agent-tools/index.js:19-24` | `dsh-user-approval` / `dsh-user-questions` / `dsh-permission-presets` |
| 幂等收据与对账 | `runtime/submit-receipt.ts`、`adapter.ts` | DSH 侧无对应（属合理自建，但与 goal 的 round 语义重叠） |
| 四张表重建会话列表/消息视图 | `read-model.ts` / `overlay.ts` / `session-meta.ts` / `session-map.ts` | `ctx.sessionQuery`（逻辑记录、精确事件读、关系追踪、全文分页）、`session-projection` |
| 实时 token 流自研 SSE 中继 | `octo-runtime` `/stream`、`adapter.startControlStream` | wire 只带 committed 事件，属 DSH 上游限制（见 2.5） |
| 自建 loopback HTTP 控制面 | `octo-runtime/index.js` | SDK stdio 只有 8 个方法，属上游限制；DSH 的 Typert API Gateway（`@Remote`、stream、`ctx.remote`）是更合适的替代 |
| 工具面双份 | `octo-agent-tools` 的 ALIAS：`todo_write→todowrite`、`subagent→task`、`web_fetch→webfetch`、`ask_user_question→question` | 同一能力两套工具同时暴露给模型 |

### 2.4 已实现但产品不可达（"最后一公里"缺口）

| 能力 | 状态 | 证据 |
|---|---|---|
| **推理档位（variant / reasoningEffort）** | **静默失效**：UI → `session-view.ts:1378` → 插件 `octo-model-bridge:216` → 宿主 `model-bridge.ts` 只在请求体类型里声明（`:35`），`streamText` 从不传入 | ✅ 已核验 |
| 历史 in-tree 会话迁移 | `migrate-session.ts` / `migrate-batch.ts` 与插件 `POST /migrate/session` 均**只有测试调用**，无路由/CLI/UI 入口 | ✅ 已核验 |
| MCP OAuth | `control.mcpAuthState/Start/Finish`、`mcpServers()` 无调用方；宿主桥与插件路由齐备 | ◻ |
| preset 漂移 / 工具清单 / 能力探测 | `control.tools()/capabilities()/tasks()/agentPresetDrift()` 无调用方，只剩插件 stderr | ◻ |
| 会话 cwd 切换 | `adapter.setWorkingDirectory/getWorkingDirectory` 无调用方 | ◻ |
| 会话搜索 | 插件 `GET /session/search`（`octo-runtime:336`）未被使用；产品侧无搜索 UI | ◻ |
| 工具清单/权限掩码时效 | 工具清单是启动快照；agent 工具掩码仅在 mount 后 1s 重试一次 | ◻ |
| 审批体验 | 无"始终允许"、无超时（`approval.ts:192` `always: []`） | ◻ |

### 2.5 DSH 上游限制（不可控，需在计划里显式接受或绕行）

- SDK stdio 仅 8 个 client→server 方法，无 cancel / 无协议版本协商；`serverInfo.version` 恒 `0.0.1`。
- `SessionListValue` 只有 `items`、无 cursor——`listAllSessions` 的 cursor 分支在生产是死代码（M9-26 已更正账本）。
- `SessionSummary` 无 `agentPreset`，需从 `GET /session/persistence` 的 header 或 `agent-preset/selected` 事件取（M9-15 已绕行）。
- `cancel` 为 `keepInbox: true`，取消不清队列（M9-02 已用 `updateQueue` 绕行）。
- 0.2.2 的 MCP 无 OAuth（0.3 有 `dsh-mcp-account`）。
- 压缩策略中 summary prompt / shrink steps 无法表达（`profile.ts:164-167` 自述缺口）。

---

## 3. UI 缺口

### 3.1 P0（影响正确性 / 用户自助）

| 缺口 | 说明 | 证据 |
|---|---|---|
| 收据 `unknown` 只对账一次 | 文案承诺"稍后会自动对账"，但 reconcile 仅由 800ms/1200ms 两个定时器触发一次，之后无周期重对账，`unknown` 行可无限停留 | ✅ `pages/make/index.tsx:4717-4747` |
| `submitting` 无超时 | `promptAsync` 不返回则永久"正在提交…"，而重试按钮只在 retry/failed 出现，用户无法自救 | ◻ `components/submit-receipt-status.tsx:55` |
| 关闭按钮可丢弃未确认收据 | 对 `unknown`/`retry` 也允许 ×，丢弃后无从判断消息是否入队 | ◻ 同上 `:72-84` |
| 会话加载失败无错误态 | `sync.error(sessionID)`（`context/sync.tsx:682`）**全仓零消费方**；失败页不再写成空会话，但 UI 仍显示空会话、无重试 | ✅ 已核验 |

### 3.2 P1（体验 / 可维护性）

- SSE 错误被吞（`session-task-plan.tsx:342` 传 `() => undefined`），实时流断开无提示，只靠轮询兜底。
- 首次加载无骨架屏；切换计划、处置、签收均无 loading 态。
- **无 i18n**：任务中心、收据、处置面板全为硬编码中文，`i18n/en.ts` 无对应 key（✅ 已核验），英文界面下任务中心全中文。
- 可访问性薄弱：任务中心仅 3 处 aria；折叠按钮无 `aria-expanded`；状态变化无 `aria-live`；处置/签收输入无 label；步骤状态仅靠色点。
- 窄屏只有一处 media query；卡片按钮 min-width 76px、步骤区固定 260px，<400px 挤压。
- 子会话恢复失败无 UI（`failed` 仅用于 keep），无提示、无手动重试。
- `useScheduleSessions` 在 4 处各建一份，每次 `schedule.*` 事件全量重拉 list+history，无去抖/无错误态。
- 定时会话识别靠标题前缀兜底，run 结束前闹钟入口不出现。
- `needs-operator` / `blocked` 无聚合入口（R-102）；`planOf()` 不透 `ok`/`reason`（R-105）。

### 3.3 相对 DSH 自带 GUI 的空白

| DSH GUI 能力 | OctoAgent 现状 | 证据 |
|---|---|---|
| 终端面板（持久 PTY、可接管） | `pages/session/terminal-panel.tsx` + `context/terminal.tsx` 存在，但 `TerminalPanel` **无任何消费者**，`/:dir/session/:id` 路由直接重定向到 `/insight` | ✅ 已核验 |
| 会话搜索（侧栏关键字） | 侧栏/会话列表无搜索框（仅归档弹窗内有） | ◻ |
| worktree / 变更请求面板（GitHub PR、GitLab MR） | `worktree` 只作目录字段，无管理 UI、无 PR 面板 | ◻ |
| 统计面板 / Session log / Slot 树 / 时间线轨迹 | 无（仅进度条 + 一行里程碑） | ◻ |
| 语音输入 / 朗读 | 无 | ◻ |
| 通知徽标 / 账号通知 | 未见 unread 徽标组件 | ◻ |
| 插件页 / 连接器页 | 有 MCP 表单、provider 对话框、Skills 页，但无 DSH 式插件/连接器管理页 | ◻ |
| 交付卡（deliverables） | 有产物面板，但无"交付物 + 证据 + 验收"闭环（M9-H 未开始） | ◻ |

已有对应物：审批交互卡片、提问 dock、消息内 diff/图片/附件渲染。

### 3.4 UI 可靠性风险（◻）

1. 请求放大：watch 回调直接 refresh + 10s tick + 20s 全家族分页，事件风暴无节流。
2. 竞态窗口：`newer()` 仅在 revision 存在时比较；`applyRead` 在 selectedId 为空时放行 expectPlanId 检查。
3. SSE 无 Last-Event-ID（只解析 `data:`），重连靠"连上后强制 refresh 一次" + 轮询补偿；reader 无 finally cancel。
4. 步骤列表无虚拟化（百级步骤 × 10s 刷新）。
5. `plans` 只增不减，长期停留 + 多次加载会让切换器线性膨胀。
6. 全局收据 store 为模块级、不随卸载清理；`reconcileClient` 每次新建、fetch 无 signal/超时。
7. 产物面板：最新请求若永挂，Loading 永久。
8. perf-log batcher 无 dispose；flush 失败静默。
9. global-sdk 连续失败 8 次只告警不降级，无离线 UI 提示。

---

## 4. 代码级风险（后端）

| 严重度 | 风险 | 位置 | 核验 |
|---|---|---|---|
| 高 | event-bridge 中 `lastUser` / `lastUserTime` / `lastBoundary` / `runtimeStatuses` / `lastRowCreated` 五个 per-session Map 只增不删（`turn.started` 只清另外几张），删会话也不释放 → 长驻 runtime 内存单调增长 | `runtime/event-bridge.ts:375-406` | ✅ |
| 高 | 每次 session idle 全量读事件日志做记忆抽取，且无 single-flight → 长会话每轮 O(history)，重复 idle 可并发多次全量读 + LLM 调用 | `runtime/service.ts:908-912` → `runtime/memory.ts:743` | ◻ |
| 高 | 删除会话在 `no-runtime` 分支仍 `rmSync` 磁盘日志：多主机共享 DSH_HOME 时另一主机的 turn 仍在写 | `runtime/session-view.ts:1548-1561` | ◻ |
| 中高 | `/experimental/runtime` 的 prompt/cancel/events 直连 `runtime.submit`，绕过映射、SubmitGate、busy 标记、路由记录与幂等键；该路由**无 `runtimeEnabled()` 守卫**（只有 `/sessions` 有），DSH 模式下即生效 | `server/routes/instance/runtime.ts:72-128`；挂载 `server/routes/instance/index.ts:220` | ✅ |
| 中高 | 嵌套 `atomic()` 在内层提交后立即发布事件，外层回滚时事件已上总线 | `runtime/task-plan.ts:33-51` | ◻ |
| 中 | tool-bridge 的 provider/model 启动时固定，同进程内 `selectModel` 切模型后工具可见性按旧模型计算 | `runtime/tool-bridge.ts:143-144` vs `service.ts:1122-1139` | ◻ |
| 中 | `setRoute/setAgentPreset` 对不存在的行静默 no-op → 后续恢复判 `route-unknown` 并 markBlocked | `runtime/session-map.ts:156-179` | ◻ |
| 中 | 控制面 SSE 广播无背压、仅抛错才移除订阅者；帧为瞬态，断流窗口丢失的 chunk 永不补发 | `octo-runtime:308-318`、`adapter.ts:558-609` | ◻ |
| 中 | transport 无单行长度上限、坏帧静默丢弃；入站 request 无超时 → 审批/提问无人应答时 inflight 长期驻留 | `runtime/transport.ts:56-107`；`approval.ts:60,125` | ◻ |
| 中 | 目录比较不一致：`authorizePlanAccess` 用 `path.resolve`，其余用 realpath → macOS `/var` vs `/private/var` 下委派子会话被误判跨工作区 | `runtime/task-plan.ts:1855-1860` vs `:1773-1802` | ◻ |
| 中低 | 投影刷新失败仍 `markProjectionRead` → 5s 窗口内列表把失败当新鲜 | `runtime/read-model.ts:195-201` | ◻ |
| 低 | 所有 loopback 桥 token 用 `!==` 比较、body 无大小上限；host-id 非原子写 | `model-bridge.ts:260`、`tool-bridge.ts:193`、`octo-runtime:83-87`、`runtime-registry.ts:53-63` | ◻ |

**贴合度判断**：底座（会话/日志/agent loop/工具协议/preset/压缩/MCP manager）贴合度高；编排、幂等、投影、审批词汇、实时流是自建层。其中"审批双判 + alias 三处重复"与"工具清单/preset 启动快照"是最容易随 DSH 升级漂移的两处，建议优先收敛。

---

## 5. 账本与证据可信度欠账

- 文档与仓库状态不符：`PROGRESS.md`、M8/M9 任务书、`RELEASE_CHECKLIST.md` 仍写"改动全部在工作区，未提交、未推送"，实际 M8（`699920cad`）与 M9（`02bd77c9c`）均已提交（✅）。
- 口径矛盾：`TEST_MATRIX.md` 索引（达成 17 / 部分 2）与正文（18 / 1 / 1）不一致；`PROGRESS.md` 仍写 M8-F"收尾中"；`RISK_REGISTER.md` 有重复 R-94；`TEST_REPORT.md` 仍是 172 pass 的旧数字。
- 证据可信度（第九轮评审指出，未见整改记录）：`verify-delegation-provider.ts` 恒 exit 0；CI 中 12 个 DSH 集成套件整体 skip；`electron-runtime-smoke` 断言恒真；`publish.yml` 绕过 verify。
- `test/server` 11 个失败长期以"属 HEAD 基线"带过，无 triage 结论。
- 未关闭风险（摘要）：R-92（50k turns RSS 582MB 超预算）、R-93（prompt p95 179ms vs dev 3ms）、R-94（DSH 子进程内存随历史增长，8h soak 峰值 1.63GB）、R-101（工具级副作用重放）、R-102（needs-operator 无聚合 UI）、R-103、R-105、R-106（MCP per-session 作用域生产不生效）、R-109、R-110、R-58（DMG）、R-88（主线集成 5 个取舍点）。

---

## 6. 下一步计划（M10 建议）

> 排序原则：**先补"已实现但不可达/已失效"的，再补正确性，再谈升级与产品建设**；产品建设（M9-F…I）的底座选择必须先决策，否则会重复投入。
> 估算为粗略人日，仅用于排序，不含评审与回归等待。

### M10-0 收口：已失效/不可达能力（建议 3–5 人日，最高优先）

| 项 | 内容 | 退出标准 |
|---|---|---|
| 0-1 | 修复推理档位链路：宿主 `model-bridge` 把 `reasoningEffort` 落到 provider options，或在无法支持时显式拒绝而非静默丢弃 | 带 reasoning 的模型在 UI 选档后请求体可观测到差异；不支持时返回可诊断错误 |
| 0-2 | `/experimental/runtime` 的 prompt/cancel/events 加 `runtimeEnabled()` 守卫，或改走 `session-view`（含 SubmitGate / 路由记录 / 幂等键） | DSH 模式下停止中的会话无法经此路由入队 |
| 0-3 | 历史会话迁移产品化：给出 CLI 或设置页入口（或明确记录"不支持迁移"并从代码与账本中移除死路径） | 旧会话可迁移或用户得到明确说明；`migrate-batch.ts` 不再是死代码 |
| 0-4 | 收据：`unknown` 周期重对账（带上限与退避）、`submitting` 超时、禁止关闭未确认收据 | 三种状态在 UI 均有确定终局 |
| 0-5 | 会话加载失败可见：`sync.error()` 接入 UI（错误态 + 重试） | 断网/失败时不再显示空会话 |

### M10-A 可靠性与安全补强（建议 5–8 人日）

- event-bridge 五个 per-session Map 在会话删除/空闲超期时清理；记忆抽取加 single-flight 与最小间隔。
- 删除会话在 `no-runtime` 分支不删共享 DSH_HOME 下的磁盘日志（或加主机归属校验）。
- 嵌套 `atomic()` 改为内层不发布、外层提交后统一发布。
- `authorizePlanAccess` 统一 realpath；`setRoute/setAgentPreset` 静默 no-op 改为抛错。
- transport 单行上限 + 入站请求超时；审批请求加超时与"始终允许"策略。
- loopback 桥 token 改 `timingSafeEqual`、请求体大小上限、host-id 原子写。
- 工具清单/权限掩码从"启动快照"改为按会话/preset 动态解析。

### M10-B DSH 升级预研（spike，建议 5 人日；与 M10-A 可并行）

- 在独立分支把锁定 DSH 换成 `0.3.0-rc.2`，逐条对照升级指南改造 8 个插件（`ctx.sessionData` / `dsh-session-store` / 工具根注册表 / `ctx.agents` / models Remote / `ToolExecutionInput.parent`），产出**改造清单 + 工作量评估 + 风险**（ADR）。
- 固化打包源：DSH 产物改为可复现获取（版本 + 校验），去掉 `~/dsh-spikes` 默认路径。
- 评估升级收益：timeline、session-data/SQLite 持久化、远程执行主机、语音、连接器账号、GitLab forge、auto-resume、`tool-session-control`。
- 退出标准：spike 分支能跑通一次真实 prompt + 工具调用 + 子 Agent 委派；给出"升级/不升级"的量化建议。

### M10-C 能力对齐与去重（建议 10–15 人日，依赖 D1/D2 决策与 M10-B 结论）

- 决策后二选一：
  - **路线 A（收敛到 DSH 原生）**：多 Agent 工作台建在 `ctx.goals` / `agentTeams` / `jobs` / `timeline` / deliverables 上，自有 task-plan 退化为薄适配层（保留产品侧审批、证据、签收语义）。
  - **路线 B（保留自建）**：明确记录与 DSH 原生 goal/jobs/agent-team 的边界，禁用 DSH 侧同名工具避免模型困惑，并承担长期升级漂移成本。
- 收敛审批/提问 alias 到单一映射表，消除三处重复与"两侧各判一次"。
- 接通已实现但不可达的能力：MCP OAuth 入口、preset 漂移观测、cwd 切换、会话搜索。
- 补组合缺口：按需挂 `session-stats` / `turn-outline` / `log-export` / `workspace-changes`，让 `session.summarize`（`/compact`）、`session.diff` 不再是 501/空。

### M10-D UI 补齐（建议 10–15 人日，可与 M10-C 并行）

- P0/P1 全部条目（3.1、3.2）。
- 任务中心 i18n 化、可访问性（aria / 焦点 / aria-live）、骨架屏、窄屏布局。
- `needs-operator` / `blocked` 聚合入口（R-102）；`planOf()` 透出 `ok`/`reason`（R-105）。
- 定时会话 hook 去重（单一数据源 + 去抖 + 错误态）。
- 决策 D5 范围内补 DSH GUI 独有能力：会话搜索、终端面板（接通或删除死代码）、worktree/变更请求、统计/日志、通知徽标、交付卡。

### M10-E 与 `origin/dev` 集成（建议 5–10 人日，依赖 D3 决策）

- 梳理 132 个提交、120 个 UI 文件差异，产出 `UI_PARITY.md`（生产任务书要求 UI 不降级）。
- 处理 R-88 的 5 个取舍点（定时任务模型是否必选、perf 遥测默认值、递归索引上限 500 vs 5000、schedule 历史是否常驻、DSH runtime fork 是否支持 `title`）。
- 与 PR #1264（`global-sync/queue.ts`、`sync.tsx`、`instance-store.ts`、`perf.ts`）的重叠改动一并处理。

### M10-F 发布验证与账本整改（建议 5 人日 + 长时任务）

- 打包与平台：DMG（electron-builder 失败项）、GUI 启动冒烟、签名公证、Windows/x64、真实用户 DB 迁移演练。
- 在最新代码上重跑 8h soak；`test/server` 11 个失败 triage。
- 证据可信度整改：恒 exit 0 脚本、恒真断言、CI 中 12 个 skip 套件、`publish.yml` 绕过 verify。
- 账本一致性：修正"未提交"表述、`TEST_MATRIX` 索引、重复 R-94、`TEST_REPORT` 数字。

### 明确不建议现在做

- 在 D1/D2 未决策前启动 M9-F…M9-I 的任何视图开发（会锁定错误底座）。
- 继续扩大自建编排层（task-plan/dispatch/evidence）的新功能。
- 性能预算 R-92/R-93 的优化（用户已决定本轮不做）；R-94 仅立项研究。

### 第一个 48 小时（最小可行动清单）

1. 修推理档位静默失效（M10-0-1）——这是用户可见的功能性缺陷。
2. 给 `/experimental/runtime` 加守卫（M10-0-2）。
3. 收据三连修（M10-0-4）与 `sync.error` 接入（M10-0-5）。
4. 起 DSH 0.3 升级 spike 分支，只做"能否跑通一次完整 turn"的验证（M10-B 第一步）。
5. 把 D1/D2 两个决策点提交用户确认。

---

## 7. 决策点（需用户确认）

| 编号 | 决策 | 建议 | 理由 |
|---|---|---|---|
| D1 | 是否升级到 DSH `0.3.0-rc.2` | **先做 spike 再决定**；若 spike 工作量 ≤ 15 人日则升级 | 8 个插件全部受破坏性变更影响，但 0.3 独有能力（timeline/session-data/远程执行主机/语音/连接器账号）是长期差距的主要来源 |
| D2 | 多 Agent 工作台（M9-F…I）建在 DSH 原生还是自有 task-plan | **倾向路线 A（收敛到 DSH 原生）**，前提是 D1 升级可行 | 现在是唯一低成本切换时点；继续自建会把升级漂移成本推高 |
| D3 | 何时启动与 `origin/dev` 的集成 | M10-0/A 完成后立即启动，避免差距继续扩大 | 已落后 132 提交 / 120 UI 文件，`UI_PARITY.md` 是生产任务书硬要求 |
| D4 | R-92 / R-93 / R-94 是否立项 | R-94 立项研究（归档/冷热分层/按需物化）；R-92/R-93 维持不优化 | 8h soak 峰值 1.63GB、10 万 turn resume 1.92s，长期会成为硬约束 |
| D5 | DSH GUI 独有能力补齐范围 | 优先：会话搜索、终端面板、统计/日志、交付卡；暂缓：语音、LiveShare、插件市场、连接器 | 前四项直接支撑 M9-F…I 与排障；后四项属增量体验 |
| D6 | 历史会话迁移是否产品化 | 产品化（CLI 或设置页），否则删除死代码 | 迁移器已实现但不可达，属"最后一公里" |

---

## 8. 附录：核验方式

- 分支/差异：`git log origin/dev..HEAD`、`git diff --stat $(git merge-base origin/dev HEAD)...HEAD`。
- DSH 版本与包集合：读取 `DSH_INSTALL_DIR/package.json`；用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"` 列 `app.asar/dsh/node_modules/@deepseek-ai`，与 `.tmp/dsh/node_modules/@deepseek-ai` 做 `comm` 对比。
- 升级指南：安装版 `docs/upgrade-guide/README.md`（v0.2.2-rc.5 之后各节）。
- 组合差距：`packages/opencode/src/runtime/profile.ts` 对比 `.tmp/dsh/.../dsh-base|cordis.patch.yml` 与 `dsh-web-app/cordis.patch.yml`。
- 关键断言复验：推理档位（`model-bridge.ts:35` vs `streamText` 调用）、迁移调用方（全仓 grep 仅测试）、实验路由守卫（`runtime.ts` + `index.ts:220`）、event-bridge Map 清理（`event-bridge.ts:375-406` 与 `turn.started` 清理块）、收据对账触发（`pages/make/index.tsx:4717-4747`）、`sync.error` 消费方、`TerminalPanel` 消费方、i18n key 缺失。
