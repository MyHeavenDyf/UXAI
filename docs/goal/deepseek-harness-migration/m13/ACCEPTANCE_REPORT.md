# M13 统一验收报告（草稿，未完成）

- 任务书：`OctoAgent_M13_DSH原生长程任务与多Agent改造任务书_V3.0_完整版.md`
- 仓库/分支：UXAI `exp/harness-base-switch`
- 评审基线：`62b8f57dd0eda82e7fcbba8e9c8628a5de4f1c1a`
- 候选状态：本工作区改动，**未 commit / 未 push / 未合并 / 未发布**
- 日期：2026-12-25

## 0. 用户范围决定（2026-12-25）

- 真实 provider 连接关闭确认：不做。A03 的 host model bridge per-session cancel 与 pause 行为已完成/验证；不再要求真实 provider 连接关闭观测。
- 桌面打包/DMG：不做。已产出的 `.app`/zip、packaged runtime 与 Electron smoke 证据保留，但不再作为验收必需项；DMG 不再重试。
- 真实 LLM 接入：不做。验收继续使用本地模型 stub；8 个 bridge provider matrix skip 视为范围外，不计为通过。
- 仍保留：Make/Insight 页面截图（属上一版第 3 项 UI/端到端）、UI/交付件真实面板、Jobs UI、性能 UI P95 对照、A09 新旧并行重启补偿（完整运行中恢复）。

## 1. 实际环境

| 项 | 值 |
|---|---|
| OS | macOS 26.6.2 x86_64 |
| bun | 1.3.13（固定二进制） |
| Node | 24.23.0（DSH 0.3 要求 ^24.22.3） |
| DSH 实测 | 0.3.0-rc.2（`/Users/ucd/.../.tmp/dsh03`，npm 安装） |
| 仓库内置 DSH | 0.2.2-rc.5（`packages/desktop/runtime`，gitignored 构建产物，未更新） |
| 验证 harness | 外层需 full-access，否则嵌套 macOS sandbox-exec 无法启动；**产品侧 DSH preset 仍为 workspace-write** |
| 模型 | 本地 OpenAI 兼容 stub（可控模型）；未使用真实 provider 凭据 |
| 数据库 | 测试使用临时 DB；本地存量只读统计，未修改用户 DB |

## 2. 已交付代码

- 引擎绑定与迁移：`runtime_session_map.engine`（回填 legacy）、`origin`（subagent/fork 冷身份）、`engineForNewRoot/Child/Session`、`OPENCODE_RUNTIME_NATIVE_AGENT` 回退开关；子会话在映射落库前通过 DSH header parentSession 继承根引擎，未知结果不缓存。
- 原生 `/goal`：DSH command plane（`ctx.commands.execute`），`command/run`/`command/done` 历史与实时投影；旧会话保留旧模板路径；冷会话从 DSH summary 读目标并显示 `activation=disarmed`。
- 工具隔离：native 隐藏 `octo_plan_*`，legacy 隐藏 `team_task_*`/Goal 工具；Team 模式由 DSH 动态开关；0.2.2 保留全局 team 禁行；native 建旧计划在工具和 task-bridge 双重拒绝；引擎查询失败按 legacy 并重试。
- 产品 HTTP：Hono 与 Effect HttpApi 两侧的 Goal/Team/Jobs/Subagent 读写路由；legacy native 写返回 `409 engine/legacy`。
- 能力声明：`agentTeams`、`jobs` 加入 `exposed`。
- UI：目标栏、Agent Teams 开关（确认提示）、协作面板（任务板只读/成员/Jobs/交付件）、命令气泡；移除 DAG 无落点按钮。
- 测试：native Teams 双真实子 Agent、Goal 完成/编辑/恢复/重启、回退开关、性能探针、A32 端到端、四类样本迁移、M11-B-5 冷家族、M2 旧路径、UI 目标栏/协作面板组件测试。
- 文档：D-121 决策、D-114/M12-2-1 适用范围、能力隔离/性能/回退/发布说明、执行台账与 inventory SQL。

## 3. 验收矩阵摘要

详见 `m13/README.md` 的 A01–A32 表。当前已实测：

- 真实 DSH：native 工具面含 `get_goal`、无 `octo_plan_*`；legacy 含 `octo_plan_create`、无 `get_goal`/`team_task_create`。
- 真实 DSH：`/goal` 查询无模型请求；创建记录真实 command 气泡；自动续轮；`maxGoalRounds=1` 阻塞 `round-limit`；长模型请求在途时暂停生效且暂停后无新轮次。
- 真实 DSH：native Teams 板 create/claim/complete 与 CAS 归属；fork 继承暂停目标且 `activation=disarmed`、不复制旧计划。
- 真实 DSH（full-access harness）：M2 双真实子代理委派首例通过。
- 真实 DSH：`exposes the essential DSH tool surface`。
- 单测/组件：引擎绑定/回退、命令投影、profile 版本差异、legacy native 写拒绝、目标栏渲染+CAS 暂停、协作面板（团队/Jobs/交付件/输出/停止/预览/中断/折叠释放订阅/模拟分享确认）、Jobs/交付件辅助函数、i18n parity、DAG 移除。
- 旧路径回归：`task-plan`、`m11-b3-plan-board`、读写桥、profile、routes 等通过。

- 真实 DSH：A09/A31 四类样本运行中重启通过。同一工作区并行 legacy（history/active/pending）与 native，重启后旧 board compensation 只命中旧任务；active legacy 只自动续跑一次；native 无旧记录、Team task 不变；无新增 plan/非 plan 行。修复了启动时 board recovery 误用新 runtime instance、cold board 恢复前未 ensure-live 两处问题。
- 真实 Chrome + 真实后端/DSH：A18 Make/Insight 切换、收起面板、390x844 窄窗口；A27 两个后台作业独立增长、折叠后仍运行、重开继续读取；A30 中断后重新进入、取消分享 0 请求、确认分享 1 请求且只发送授权文件。截图见 `m13/evidence/ui-20261225/`。A18 深色因产品 `ForceLightScheme` / Insight force-light 按设计不适用，仅浅色验证。
- A20：新增通知先于响应/重复投递/快速新建目标的传输、组件和命令投影测试；A07 子会话显示 `agent-message` / `team-message` inbox 消息。
- 真实 DSH：A32 端到端（Goal+Teams+两个真实子 Agent+report.md+bash 校验+真实 session.diff report.md）通过；Goal 暂停中编辑/resume、重启后 `activation=disarmed` 通过；回退开关下已有 native goal/team 保持、新建根 legacy 通过；A30 模拟分享记录 report.md 一次，未授权路径拒绝。
- 真实 DSH 性能探针：native 34 / legacy 54 每 Agent 工具；30 次短历史读取 P50 44.3ms / P95 55.7ms（单独）与 27.5ms / 29.5ms（全量内），非 UI P95。

尚未完成：A01 四种开关组合的完整 UI 截图、A05 前端重连实机、A15 旧计划完整 UI、A19/A29 真实 UI 的暂停/预览/导出点击、性能 UI P95 与基线对照；A18 深色按产品设计不适用。真实 provider 连接关闭确认、桌面打包/DMG、真实 LLM 按用户决定不做。用户列出的 A09/A11/A12/A18/A20/A27/A30/A31/A07/A14 残留已收口；但上述未测项和性能门槛仍在，**不能以当前结果宣称整体通过。**

## 3.1 全量回归中发现并修复的问题

- 旧测试在 `stopRuntime()` 后用隐式 `getRuntime()` 重启，被 M12.1-3-2 拒绝：改为显式启动参数，模拟真实提示/手动启动；产品行为不变。
- M12 `session-title-llm` 的首轮标题请求被旧测试算进对话请求数：测试按标题提示词过滤；产品不新增对话请求。
- 旧 TaskPlan/task-bridge 测试新建会话默认 native，被 M13 的 native 禁旧计划防线正确拒绝：测试显式回退 legacy。
- A23：`TEAM_TASK_PERSISTENCE_UNCONFIRMED` 插件路由保留 code 并映射 409；plan-board 创建失败不自动重试，已可见任务按 id/revision 保留，错误消息带任务 id/revision，重读仍可见。
- A11：Team task 写超时 `ETIMEDOUT` 映射 504；plan-board 失败、任务保留、无第二次创建；不自动重试。
- A03：pause 现在同时调用 host model bridge 的 per-session cancel（实测取消计数 1）并取消 DSH root agent turn；slow goal pause 测试通过。Bun 本地 stub 的最小复现显示 fetch abort 会抛 AbortError，但 server res.close 不触发，因此 server 侧 close 不可观测；host 侧 abort 已执行；真实 provider 连接关闭确认按用户决定不做。
- P0-03 persona test: a late title-provider request for the design session arrived after the stub reset and was included in the insight body; the test now filters by the prompt marker. The product per-session persona mapping is correct (the persona test alone passes).
- M13 `/goal` 对从未 prompt 的新会话：`ensureLive` 看到 `agentAvailable=false` 就 `resume`，DSH 对 blank 会话没有可恢复的 Agent，返回 `SESSION_NOT_LIVE`；改为 `blank===true` 时走 `session/query` 懒创建，只有非空历史会话才 `resume`。
- M10-A-1 queued switch under load: DSH state is idle while the host turn marker still lags, so `runtimeForPrompt` kept the old model for the next prompt. It now checks the DSH `running` state when a queued switch exists and the prompt has no explicit route; if idle, it releases the local marker and applies the queue. M10-A-1 file alone 4 pass / 0 fail.
- 冷会话家族读取在 operator 停止后抛错：新增只读映射冷路径（不启动进程），并把 DSH header 的 preset/parent/origin 回写映射；`origin` 新增迁移。
- 引擎查询失败重试：1.5s 重试（最多 20 次）并在 `agent/disposed` 清理，避免并行负载下长期误判 legacy。
- M13 fork goal：fork 复制 durable goal summary；测试在 fork 前等待源 goal 的 `phase` 为 `paused`，避免 summary 写入竞态。该用例单独 1 pass / 0 fail。
- `promptRuntimeSession`：DSH turn-end 通知可能先于 assistant 事件可见，产品改为最多 2s 轮询 projection，仍找不到才抛 `the DSH turn produced no assistant message`。修复 M10-A-1 first-prompt / P0-03 persona 的 no-assistant-message flake；persona 测试单独 1 pass / 0 fail。

## 4. 测试命令与结果

详见 `m13/README.md`“测试证据”。关键命令（在 `packages/opencode`/`packages/app` 下）：

```bash
# 类型检查
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> typecheck

# 定向单测
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-engine.test.ts
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/profile.test.ts

# 真实 DSH 0.3（前提前设 OCTO_DSH_BIN / OCTO_NODE_BIN / OPENCODE_RUNTIME=dsh / OCTO_TOOL_BRIDGE_TEST=1）
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/service.integration.test.ts -t "M13" --timeout 600000
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-native-teams.integration.test.ts --timeout 600000
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-goal-lifecycle.integration.test.ts --timeout 600000
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-rollback.integration.test.ts --timeout 600000
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-a32-e2e.integration.test.ts --timeout 900000
TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime/m13-perf.integration.test.ts --timeout 600000

# app UI component tests (opt-in; otherwise skipped to avoid mock leakage)
cd packages/app
OCTO_M13_UI_TEST=1 TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-agent-panel.test.tsx ./octoapp/components/native-collab-panel.test.tsx
```

全量 `test/runtime` 最终在 full-access harness、TMPDIR 仓库外、`--parallel=2` 下为 **805 pass / 9 skip / 0 fail**（814 tests，116 files，1150.43s，run 33）。run 32（A31 rollback 新断言 + A18 app 修复后）曾 **804 pass / 9 skip / 1 fail**：唯一失败是 phase-e cancel 在负载下 `turn.ended.completed`（期望 `aborted`）；将该测试慢流从 2s 延长到 30s 并在断连时提前结束后，run 33 恢复 0 fail；A31 rollback 用例在 run 33 通过，A18 app 组件 1 pass / 45 expects。默认并行曾出现 1 次 `M10-A-1` first prompt `no assistant message`；`--parallel=4` 曾出现 1 次 queued switch 在 DSH idle/host marker 滞后时未应用，已修复后该文件单独 4 pass / 0 fail，最终全量 0 fail。9 个 skip 为 8 个 bridge provider matrix 与 1 个 M9-37 端到端 abort；8 个 provider matrix 按用户决定为范围外，1 个 M9-37 abort 仍为测试缺口。首次在嵌套 workspace-write 下的失败主要来自外层 sandbox-exec 不可用和测试生成的 ESM `.js` 问题，不能算产品回归。

## 4.1 桌面运行时

- `packages/opencode` 已用 `bun script/build-node.ts` 重建 node bundle 与 7 个 runtime plugins（53 migrations）。
- `packages/desktop` 已 staging：DSH 0.3.0-rc.2 + Node 24.23.0 + 7 plugins，`verify-runtime-resources: ok`。
- `bun run build`：成功（electron-vite，42.95s）。
- `bun run package:dev`：`.app` 与 `octo-desktop-mac-x64.zip` 产出成功，含 `runtime-manifest.json`、`dsh`、`node`、`runtime-plugins`、licenses；DMG 阶段两次均因宿主 `hdiutil: create failed - 资源忙` / invalid plist 失败，`dist` 中的旧 DMG 仍是 12 月 20 日产物，不能作为候选证据；这是当前 macOS 宿主限制，待换环境重试。
- `verify-packaged-runtime.mjs`：`ok: true`（Node 24.23.0、DSH 0.3.0-rc.2、health ok、拒绝无 token、许可证资产齐全、版本匹配）。
- `electron-runtime-smoke.cjs`（packaged）：`ok: true`（Electron 42.0.0、bundled Node 24.23.0、DSH 0.3.0-rc.2、plugin 来自 packaged resources、子进程随父退出）。
- 旧 `dist/mac/Octo Agent Dev.app` 缺少 runtime-manifest，已由本次构建替换；不能再作为 M13 证据。

## 4.2 冗余清理与边界

- **替换**：0.2.2 的全局 `tool-agent-team` 禁行在 0.3 移除，改为按根 Team 模式 + 引擎掩码；旧 DAG 计划卡中无 native 落点的“添加/编辑步骤”入口移除。
- **保留**：legacy TaskPlan/Board 适配器、补偿 outbox、签收与恢复扫描；这是旧会话的兼容路径，不删除，也不在 native 会话启用。
- **保留**：`octo_plan_*` 工具在 legacy 可用、native 隐藏；旧计划不自动迁移为 Goal，不删除历史计划或任务书。
- **无重复调度器**：Goal/Team/Jobs/Subagent 共用 DSH 状态，Octo 只做交互、授权、交付件和异常恢复；未新增定时器或第二套任务执行器。
- **未开放全局写入**：DSH 预设仍为 `workspace-write`；Team 写入范围只是 advisory；`tools.restrict` 按会话引擎收紧。
- **未用提示词模拟原生命令**：`/goal` 走 `ctx.commands.execute`，历史由 `command/run`/`command/done` 投影。
- **未删除历史数据**：M13 只新增 engine/origin 列并回填一次；旧任务行与历史文档保留。旧 DMG 不删除但不再作为 M13 候选。
- **测试侧调整**：M12 标题 provider 请求在旧测试中过滤/隔离；旧测试的隐式运行时重启改为显式启动；这些是测试适配，不是产品行为变更。

## 5. 性能

见 `m13/PERFORMANCE.md`。已证：`/goal` 查询 0 模型请求；普通 prompt 2 次（turn + M12 标题 provider）；Goal 每轮 1 次；全局工具注册 49（含 4 个 team 工具）；native 每 Agent 34-48（MCP 注册时序）/ legacy 54（引擎专属差异为 goal 工具 vs 9 个 plan 工具）；30 次短历史读取单独 P50 44.3ms / P95 55.7ms、全量内 27.5/29.5ms、`--parallel=4` 113.3/127.0ms、10.0/341.6ms、122.5/230.9ms、`--parallel=2` 156.5/214.5ms、4.2/659.8ms、3.2/192.8ms、run 26 4.6/208.7ms、run 27 4.3/206.9ms、run 28 5.0/637.0ms、run 29 15.4/291.0ms、run 30 4.0/208.6ms、run 31 159.1/299.9ms、run 33 172.1/294.7ms（后端 API，非 UI 切换）。**未完成** UI P95、主线程长任务、活跃监听数、内存趋势、完整工具描述 Token 的 M12.3 基线对照。

## 6. 回退

见 `m13/ROLLBACK.md`。已测：回退开关只影响新根；已有 native goal/team/后台 job 在开关后保持可读/可停止；新建根绑定 legacy；legacy 会话 native 写拒绝；旧计划回归；真实 DSH legacy 路径可通过 M2 用例（full-access）；真实本地库只读备份到临时副本后重放迁移（32 mappings/5 plans/23 steps，全部 legacy，任务行不变）；暂停目标重启后 `activation=disarmed`。**未完成** 完整运行中恢复/回滚到 in-tree 的演练。

## 7. 遗留风险

1. 已按用户决定关闭：A03 的 pause 已实现 host model bridge per-session cancel 与 DSH root agent turn cancel，暂停后无新轮次；真实 provider 连接关闭确认不再要求。
2. 已按用户决定不做：桌面打包/DMG 不再作为验收必需项；已产出的 `.app`/zip、packaged runtime 与 Electron smoke 证据保留。
3. 交付件 UI 面板真实去重/移动/预览/导出/分享、异常注入、Jobs 面板实机仍未覆盖；真实 LLM 按用户决定不做。
4. 性能 UI P95/主线程/监听数/内存/工具描述 Token 与 M12.3 基线对照未完成。
5. 分享能力受宿主限制禁用；写入范围仅 advisory。
6. Insight 子会话本身会重定向回根；M13 面板进入子会话改为打开 Make 视图。
7. A11/A12 的 M13 专属注入：Team task 写超时/A23 未确认与 M7/M8/M10-A8 已交叉覆盖；M13 goal 写超时与 M13 native goal/team 外部提交崩溃/过期/跨项目未单独注入。

## 8. 发布状态

未授权合并/发布/对外发送。当前仅作为评审候选与验收草稿。


## 9. 当前结论

- 已实现并真实 DSH 验证：引擎绑定/回退开关、native `/goal` 命令面与历史、自动续轮/轮次上限、在途暂停、暂停中编辑保持 paused、resume 后按新目标继续、模型自行完成目标、完成后新目标新身份、暂停后重启仍 `activation=disarmed` 且无新 goal round、工具隔离、native Teams 板服务、两个真实子 Agent 通过 `team_task_*` 认领并完成共享任务、两个真实后台 bash 作业输出隔离且停止一个另一个仍运行、两个真实子 Agent 竞争同一任务且恰好一个收到 stale、DSH goal-round-driver 在子树推进期间等待且收敛后进入下一轮、A32 端到端（Goal+Teams+两个子 Agent+report.md+bash 校验+真实 session.diff report.md）、A32 暂停/重启/编辑/恢复组合（暂停期间子任务完成但 goal 不续轮；重启后 goal 仍 paused/disarmed；resume 后按新目标完成且任务不重复）、A24 关闭 Teams 保留活动子任务并收回 root/child 团队工具，单独停止一个子 Agent 后其 bash 停止、另一任务仍 completed、未完成任务保持 in_progress、A04 模型完成/轮次上限/清除自动续轮停止（清除在长 goal 请求在途时执行，goal 消失且无新自动轮）、A28 真实后台作业停止终态 `killed`、重复停止 `already-finished`、未知/跨会话 job id 分别 `JOB_NOT_FOUND`/`JOB_FOREIGN_SESSION` 且不影响其他作业、A21 暂停中编辑后清除仍让独立子任务继续完成且历史可查、A27 组件级根+子会话两个 job/子会话输出读取/折叠重订阅/跳转子会话/打开输出后按 next 增量轮询（缓存 50k）、A07 真实父子 reassign+send_message 单会话投递与子会话新回合追加、A10/A11/A12/A17 交叉覆盖（M13 goal 写超时/goal-team 外部提交未单列）、A13 按用户范围、A29 组件级去重/来源/移动模拟/预览/导出/缺失提示、A14 真实 DSH 重叠写入/子 Agent 异常退出（写入范围仍 advisory）、A15/A19 交叉覆盖（旧计划 UI/目标栏真实 UI 实机未跑）、A18 组件级会话切换清空/旧刷新丢弃/监听释放（真实 LLM/限流/重新登录不做）、A23 TEAM_TASK_PERSISTENCE_UNCONFIRMED 注入（插件 409/code + plan-board 失败/可见/无重试）、fork 新根、冷会话家族身份、legacy native 写拒绝、Teams 关闭/重启/重开冷板只读与工具恢复、回退开关后已有 native goal/team/后台 job 可读且新建根 legacy；A31 rollback 样本 history/pending 的 runtime_task 行保留、active native 可读；A18 组件级会话切换清空/旧刷新丢弃/监听释放。
- 桌面：`.app` 已重建并包含 DSH 0.3.0-rc.2 + Node 24.23.0 + 7 plugins；packaged runtime 校验与 Electron smoke 通过；DMG 两次重试因宿主 `hdiutil` 失败。按用户决定不再作为验收必需项，已产出证据保留。
- 全量 runtime：最终 run 33 在 `--parallel=2` 下 **805 pass / 9 skip / 0 fail**（814 tests，116 files，1150.43s）；run 32 曾为 804/9/1，唯一 phase-e cancel 负载竞态已通过延长慢流修复；默认并行曾出现 1 次 `M10-A-1` first prompt flake，`--parallel=4` 曾出现 1 次 queued switch 竞态（已修复）。9 个 skip 不计为通过（8 个 provider matrix 范围外，1 个 M9-37 abort 仍为缺口）。
- **未完成**：A09/A18/A20/A27/A30 的真实 UI/恢复项（A14 真实并发已测，A15/A19 交叉覆盖，A29 组件级已测，A31 四类样本升级/回退已测，真实 UI 实机未跑；A09 新旧并行重启补偿未跑）；M13 goal 写超时与 goal/team 外部提交崩溃未单列注入（由 A23/A11/M10-A8 交叉覆盖）；交付件真实 UI 实机（A29 组件级去重/来源/移动模拟/预览/导出/缺失提示与 A32 report.md 真实 session.diff 已测；分享按宿主禁用；Jobs 组件级重连/跨会话跳转已测）、Jobs 真实 UI 实机、性能 UI P95/基线对照、A09 新旧并行重启补偿（完整运行中恢复）、Make/Insight 页面截图。真实 provider 连接关闭确认、桌面打包/DMG、真实 LLM 按用户决定不做。
- **测试稳定性备注**：默认并行全量曾出现 1 次 `M10-A-1` first prompt `no assistant message`；`--parallel=2` 含 A32 session.diff 断言的全量曾出现 1 次 `M10-A-9` receipt-window 3 的 kill 时序 flake（该文件单独 4 pass / 0 fail）；`--parallel=2` 含 A32 diff 的全量另出现 1 次 M13 fork goal pause phase 竞态（fork 前等待源 goal paused 后，该用例单独 1 pass / 0 fail）；run 25 出现 1 次 P0-03 persona 的 `no assistant message`，产品 `promptRuntimeSession` 增加最多 2s projection 轮询后，该用例单独 1 pass / 0 fail；`--parallel=4` 曾出现 1 次 queued switch 在 DSH idle 但 host marker 滞后时未应用，已修复为查询 DSH `running` 状态并释放 marker；`--parallel=4` 含 A11 的全量又出现 1 次 `B17` env-dump 等待超时（B17 单测 1 pass / 0 fail）；`--parallel=2` 含 A11 的全量出现 1 次 P0-03 persona 测试标题 provider 请求串入（测试按 prompt 过滤后单测 1 pass）。最终 run 26 在 A24 + projection 轮询后 `--parallel=2` 下 0 fail（801 pass / 9 skip，810 tests）；run 27 在 A04 clear 后 0 fail（802 pass / 9 skip，811 tests）；run 28 在 A28 后 0 fail（802 pass / 9 skip，811 tests）；run 29 在 A21 后 0 fail（803 pass / 9 skip，812 tests）；run 30 在 A07 后 0 fail（804 pass / 9 skip，813 tests）；run 31 在 A14 后 0 fail（805 pass / 9 skip，814 tests）；run 32 在 A31 新断言后 1 fail（phase-e cancel 负载竞态，该用例单测 1 pass，A31 rollback 通过）；phase-e 慢流延长到 30s 后 run 33 0 fail（805 pass / 9 skip，814 tests）。
- 因此不宣称整体通过，goal 保持 active；未授权不合并、不发布、不对外发送文件。
