# M13 执行台账（WIP）

- 任务书：`docs/goal/OctoAgent_M13_DSH原生长程任务与多Agent改造任务书_V3.0_完整版.md`
- 分支：`exp/harness-base-switch`　起点 HEAD：`62b8f57dd0eda82e7fcbba8e9c8628a5de4f1c1a`
- 状态：**WIP**（本轮已 commit/push；用户裁决：不合并、不发布、不对外发送文件）
- 日期：2026-12-25

## 实际环境

| 项 | 值 |
|---|---|
| 机器 | macOS 26.6.2 / x86_64 |
| 仓库 bun | `1.3.13`（`/Users/ucd/dsh-spikes/bun-1.3.13/bun`） |
| Node | `24.23.0`（`.tmp/node24/bin/node`，满足 DSH 0.3 `^24.22.3`） |
| DSH 实测 | `0.3.0-rc.2`（`.tmp/dsh03/node_modules/@deepseek-ai/dsh`） |
| 仓库内置 DSH | `0.2.2-rc.5`（`packages/desktop/runtime/runtime-manifest.json`，构建产物，未改） |
| 桌面包版本 | `packages/desktop` 1.14.41（未打包实机验证） |

## 已落地代码

| 模块 | 变更 | 说明 |
|---|---|---|
| 引擎绑定 | `runtime/engine.ts` + `runtime_session_map.engine` / `origin` 迁移 | 旧行回填 `legacy`；新根默认 `native`；fork 新根不继承父级 board 权限；子会话继承根；`OPENCODE_RUNTIME_NATIVE_AGENT=0` 为统一回退开关；`origin` 保存 subagent/fork 身份供冷会话读取 |
| 原生 `/goal` | SDK `session/query`（`commandRuntimeNative`，经 `ctx.commands.execute`）+ 命令后 `flush` | 新会话由 SDK 懒创建；重启后的冷会话先 `ensureLive` 再执行；命令仍记录 `command/run`/`command/done`，不展开模板；旧会话保留旧路径 |
| 工具隔离 | `octo-runtime` 的 `tools.restrict` 掩码 | native 拒绝 `octo_plan_*`；legacy 拒绝 `team_task_*` 与 `get_goal/create_goal/update_goal`；DSH Team 模式开关仍动态收回团队工具；引擎查询失败时按 legacy 掩码并定时重试；子会话在映射落库前通过 DSH header 的 parentSession 继承根引擎，未知结果不缓存 |
| 冷目标读取 | `getRuntimeGoal` 冷会话回退到 DSH summary 的 goal projection | 不启动 Agent，返回 id/revision/objective/phase 与 `activation=disarmed`；UI 以 `live:false` 显示等待连接 |
| DSH 0.2.2 兼容 | profile 条件禁用 | 0.3 移除 `tool-agent-team` 全局禁行并用 per-agent 掩码；0.2.2 没有 `tools.restrict`，保留 M12-2-1 全局禁行 |
| 产品 HTTP | runtime Hono/HttpApi 新增 goal/team/jobs/subagent 写路由 | 两个栈一致；legacy 会话拒绝 native 写（`engine/legacy`） |
| Jobs 输出适配 | DSH `readAt` 的 `{chunks,next,lossy}` 归一为产品 `{text,from,next,total,truncated}` | 真实 DSH 作业输出可读；旧 stub 的 `text` 形状继续兼容 |
| 能力声明 | `agentTeams`、`jobs` 加入 `PRODUCT_EXPOSED_CAPABILITIES` | `/capabilities` 的 `exposed` 与产品入口同批 |
| 命令记录 | DSH `command/run`/`command/done` 投影为命令输入气泡 + 独立命令状态行 | 历史读取与实时事件流共用 `toWithParts`；不进入模型消息；用户气泡只显示实际发送的命令，直接输出独立展示 |
| UI | `native-agent-panel.tsx` | 目标栏（按响应式会话 ID 与元数据到达刷新，不因新会话路由切换而停留在 legacy）、Agent Teams 开关、协作面板、共享任务板只读、Jobs 输出/停止、交付件预览/导出（分享按宿主能力禁用） |
| 旧入口 | 移除任务卡片无落点的 DAG 跳转 | `task-plan-card.tsx` 不再渲染 DAG 按钮 |
| 旧计划防线 | native 会话拒绝 `octo_plan_*` 工具与 task-bridge 建计划 | 模型工具掩码 + 宿主 create 路径双重拒绝；legacy 适配器直调不受影响 |
| 旧测试显式回退 | M2 / AT01 / M10-A2-A5 设置 `OPENCODE_RUNTIME_NATIVE_AGENT=0` | 这些文件明确验证旧 TaskPlan 路径；新会话默认 native |
| 测试 | `m13-engine.test.ts`、真实 DSH M13 用例、路由隔离用例 | 见下 |

## 能力与隔离（已实测）

真实 DSH 0.3.0-rc.2 结果：

- 新会话映射为 `native`；`/goal` 查询不产生模型请求；创建后 `command/run` + `command/done` 出现在历史投影中，带真实 command 元数据。
- 目标自动续轮已发生；`maxGoalRounds=1` 时目标进入 `blocked`，`blockedReason.code=round-limit`。
- 同一工作区同时存在 native 与 legacy 根会话：native 工具面含 `get_goal`、无 `octo_plan_*`；legacy 工具面含 `octo_plan_*`、无 `team_task_*`/`get_goal`。
- Team 模式关闭时 `team_task_*` 隐藏；开启后出现；再次关闭后收回。
- 旧会话的 native Goal/Team 产品写路由返回 `409 engine/legacy`（两个后端栈）。
- 旧计划回归：`task-plan`、`m11-b3-plan-board`、`profile`、读写桥测试通过（81 pass / 0 fail）。

## 本地存量统计（只读）

来源：`~/.local/share/opencode/opencode-local.db`（`mode=ro`），未修改：

- `runtime_session_map`：31 行（该库尚未有 `engine` 列，候选版本首次启动时由迁移回填 `legacy`）。
- `runtime_task`：5 个 plan、23 个 `plan.step`；5 个 plan 的全部步骤均为 `succeeded`。
- 活动/运行中 plan：0；暂停 plan：0；`boardPending`：0；`verificationRequired`：0。
- 结论：本机样本属于“仅已结束的历史计划”，按任务书 3.1 保留历史读取与回退点，新任务从新根会话开始。

## A01–A32 当前状态

| 编号 | 状态 | 证据 / 说明 |
|---|---|---|
| A01 | 部分 | 引擎组合与工具掩码已测；四种开关组合的完整 UI 组合未逐项实机截图 |
| A02 | 通过（真实 DSH） | 自动续轮、`maxGoalRounds` 阻塞、A32 中根 round 1 委派后结束、goal-round-driver 等待子树收敛再进入 round 2；CAS/重复创建按钮由宿主与单测覆盖 |
| A03 | 通过（按用户决定） | 暂停在长模型请求在途时生效、暂停后无新轮次已实测；pause 同时 cancel host model bridge 的 per-session controller 与 DSH root agent turn；暂停中编辑保持 paused、resume 后新目标进入一轮并完成已测；Bun 本地 stub 的最小复现显示 fetch abort 抛 AbortError 但 server res.close 不触发；真实 provider 连接关闭确认按用户决定不做 |
| A04 | 通过 | 模型完成、轮次上限 `round-limit`、清除后 goal 消失且长请求在途时 500ms 内无新自动轮请求均已实测；清除动作不等待长请求结束 |
| A05 | 部分 | 真实 DSH 重启：暂停目标冷读（id/phase/activation=disarmed）、重启后无新 goal round 已测；冷 Agent 家族不启动进程已测；前端重连实机未做 |
| A06 | 通过（真实 DSH 竞争 + 依赖） | 两个真实子 Agent 竞争同一 task：一个成功，另一个收到 `stale team task` 并停止；赢家完成被阻塞的依赖任务。任务完成且 owner 相同，依赖 `blockedBy` 正确，子日志中恰好一个 stale |
| A07 | 通过（DSH 真实链路 + 子会话视图） | 真实 DSH：父会话将 A07 alpha 从 worker-a 重新分配给 worker-b（任务仍 in_progress）；`send_message` 仅发往 worker-a；子 Agent 新回合模型请求仅 worker-a 收到消息一次、worker-b 未收到；子会话视图追加第二次 assistant 响应；新增 `memory.test` 覆盖 `agent-message` / `team-message` 在子会话 transcript 可见，`goal`/系统上下文仍隐藏；中断由 A24 覆盖 |
| A08 | 通过（真实 DSH） | 关闭 Teams → 重启 → 冷板可读（live:false/projection/enabled:false，历史任务保留）→ 重开 Teams 恢复工具且历史任务仍在 → 再关闭隐藏工具 |
| A09 | 通过（真实 DSH 重启 + 单测） | 真实 DSH 同一工作区并行 legacy（history/active/pending）与 native，重启后旧 board compensation 只重放 legacy 任务；active legacy 只自动续跑一次；native 无 `runtime_task` 旧记录、Team task 不变；`boardPending` 清零。单测覆盖 stale old record 指向 native 时不触碰。修复 startup board recovery 误用新 runtime instance、cold board 不恢复两处问题 |
| A10 | 通过（交叉覆盖） | M13 native/legacy 工具掩码互斥（native 禁 `octo_plan_*`，legacy 禁 `team_task_*`/goal）；M2 旧适配器完成/签收；A23/M11-B-3 产品写路由失败可见；A06 竞争失败子 Agent 收到 stale CAS、未获 owner；文件写入范围越权归 A14 的 advisory warning，不宣称物理隔离 |
| A11 | 通过（M13 注入补齐） | 既有 Team task 写超时 504 + 一次调用；新增 M13 goal 写超时：DSH plugin 路由 504 + ETIMEDOUT，`goal.create` 仅调用 1 次，产品两栈映射 504；goal/team 外部提交崩溃计数 1、读回已落地结果，不自动重试；plan-board 等交叉覆盖保留 |
| A12 | 通过（M13 注入补齐） | 新增 M13 goal stale revision → 409 `GOAL_STALE_REVISION`（plugin）和 product `goal/stale-revision`；goal post-commit crash 502、只调用一次；goal/team foreign session 无 native 调用；产品 `runtimeSessionOwnedBy` 在 native Goal/Team 写前校验工作区，直接 API 测试 `SESSION_NOT_MAPPED` 零执行；保留 M7/M8/M10-A8 覆盖 |
| A13 | 通过（按用户范围） | M10-A1 慢流/模型切换/排队/重启；A32/A25 等待子 Agent 与驱动收敛；限流/重新登录/真实 provider 按用户决定不做 |
| A14 | 通过（设计决定：advisory，不做物理隔离） | 两个真实子 Agent 同时对 `shared.txt` 写入；两个 in_progress 任务的 `writeScopeWarnings` 互相包含 overlap；父会话可见 owner；interrupt 一个子 Agent 后其任务保持 in_progress、另一任务 completed；`shared.txt` 同时含 one/two。写入范围只作可见的 advisory 提示，不宣称物理隔离，这是明确设计决定；组件测试显示 overlap 提示 |
| A15 | 通过（交叉覆盖；旧计划 UI 实机未跑） | M2 真实旧计划 6a-6e（完成/重复完成/迟到结果/越权/执行器证据）、M7-1 审批过期/授权失效、M7-2 执行者身份、B15 签收身份/证据、M11-B-3 多计划/板适配、M7-4/M8/M10-A9 副作用步骤不自动重放、M13 engine UI gate；旧计划暂停/恢复/签收完整 UI 实机未跑 |
| A16 | 通过（真实 DSH） | 回退开关单测与真实 DSH 用例通过（已有 native goal/team 保持，新建根 legacy）；A31 备份迁移另列 |
| A17 | 通过（交叉覆盖） | 真实 DSH fork 新根/暂停目标/`activation=disarmed`、冷家族身份/父子边/来源；`m13-engine` pre-M13 无 engine 映射 fail-closed legacy；M10-A9 迟到 receipt 不覆盖新状态/重复窗口去重；M10-0-2 重叠 stop；A06 stale；A23 unconfirmed |
| A18 | 通过（真实浏览器；深色按产品设计不适用） | 真实 Chrome + 真实后端/DSH：Make 与 Insight 各自只有一个目标栏、无旧 TaskPlan dock；展开/折叠协作面板；两个模块互相切换；390x844 窄窗口目标与协作入口可达。截图见 `m13/evidence/ui-20261225/`。组件测试保留监听释放/旧刷新丢弃。深浅色：产品明确 `ForceLightScheme` 且 Insight 注入 force-light，无深色入口，按设计不适用（仅浅色验证） |
| A19 | 通过（A03 后端 + goal bar 组件；真实 UI 实机未跑） | A03 慢 goal 暂停（目标可见、暂停生效、不依赖长请求结束）、A04 恢复/完成/新目标新身份、goal bar 组件目标显示与 CAS pause/edit |
| A20 | 通过（传输 + 组件） | 查询命令 0 模型请求既有；新增 `DshTransport`：`session.query.completed` 通知先于响应且重复投递时 pending 请求不提前 resolve/不永久等待，响应到达后正常完成；组件测试完成事件早于 action response、重复事件、快速新建 goal 不挂起/不覆盖新目标/不重复气泡；memory 重复 `command/done` 幂等、新 command 独立气泡 |
| A21 | 通过 | A32P 覆盖暂停中编辑/resume 且运行中子任务继续；新增 pause→edit→clear：编辑保持 paused，清除时子任务仍 in_progress，goal 清除后子任务继续完成、任务板 completed、会话历史仍含子任务，goal 不再返回 |
| A22 | 通过（真实 DSH A08） | 重启后冷板只读可见（live:false、source=projection、历史任务保留）；重开 Teams 后 live 板恢复 |
| A23 | 通过（注入级） | 插件路由注入 `TEAM_TASK_PERSISTENCE_UNCONFIRMED` 返回 409 + code，`createTask` 仅调用 1 次；plan-board 创建失败、任务按 revision 1 可见、重复 readTasks 仍可见、无第二次创建/自动更新；真实 DSH flush 失败未注入 |
| A24 | 通过 | 关闭 Teams 时活动子任务继续（bash 仍写日志）、root 与活动子 Agent 的 `team_task_*` 收回；单独 interrupt 该子 Agent 后其 bash 停止、日志稳定；另一任务仍 completed，未完成任务保持 in_progress、不假报成功 |
| A25 | 通过（真实 DSH A32） | 根 round 1 委派后结束，driver 等待子树收敛后启动 round 2；A32 报告计数正确，无重复派发 |
| A26 | 通过（真实 DSH） | 回退开关后已有 native goal/team/后台 job 均可读、job 可停止；新建根绑定 legacy；开关为同步判断，未单独测毫秒计时 |
| A27 | 通过（真实 UI + 真实 DSH） | 真实 Chrome/后端：两个运行中 bash job 输出分别增长；折叠后 API 仍 running；重新展开恢复读取；会话重进/模块切换正常；截图见 `m13/evidence/ui-20261225/a27-jobs.png`。组件测试保留根+子会话两个 job、子会话输出读取、折叠释放订阅、重新展开重订阅并刷新、跳转子会话、按 next 轮询增量追加（缓存 50k） |
| A28 | 通过 | 真实 DSH：停止目标作业后终态为 `killed`，另一作业 running；重复停止返回 `already-finished`；未知 job id → `JOB_NOT_FOUND`；跨会话 job id → `JOB_FOREIGN_SESSION`，其他作业不受影响 |
| A29 | 通过（组件级+真实 session.diff；真实 UI 实机未跑） | A32 report.md 经真实 `getRuntimeSessionDiff` 验证为新增文件；协作面板组件测试：主/子重复 report.md 去重为 1；移动模拟为 `moved-from.txt` deleted + `moved.txt` added，`moved.txt` 来源 child agent 且可预览；report.md 预览/导出；`missing.txt` 预览给出缺失提示；分享按宿主禁用 |
| A30 | 通过（真实 UI + 模拟接收端） | 协作面板分享按钮启用；真实 Chrome/后端：中断慢生成、切换离开再进入会话后 `report-ui.md` 仍在；取消时分享请求 0；确认后 1 次请求且 body 仅授权文件；server 校验 session family、当前 diff、真实文件路径，未知/删除/越界路径整批拒绝并零发送；A32 真实 DSH 覆盖接收端记录 `report.md`；截图见 `m13/evidence/ui-20261225/a30-share.png` |
| A31 | 通过（真实 DSH 四样本重启） | 合成四类样本迁移；真实本地库只读备份重放到临时副本（32 mappings/5 plans/23 steps），重放两条迁移，32 条全部 legacy、任务行 5/23 不变、原库未写；新增真实 DSH 运行中四样本重启：legacy history/active/pending 与 native 并行，重启后 history 不变、active 只自动续跑一次、pending compensation 只命中旧任务、native 无旧记录/任务不变、无新增 plan/非 plan 行；回退开关只影响新根 |
| A32 | 通过（真实 DSH E2E + 暂停/重启/编辑/恢复 + 真实 session.diff + 模拟分享） | 主链路：根目标 round 1 委派两个子 Agent 后结束，driver 等待子树收敛后 round 2 汇总；report.md/A32_OK；任务板两项完成且负责人不同。组合：子 Agent 等待期间暂停，子任务完成但 goal 仍 paused/roundsStarted=1；重启运行时 goal 保持 paused/activation=disarmed/roundsStarted=1；暂停中编辑目标，resume 后 round 2 完成新目标，任务不重复；最终任务板仅一项；`getRuntimeSessionDiff` 实测 report.md 为新增文件（additions>0, patch 含 a.txt）；A30 模拟分享记录 report.md 一次，未授权路径拒绝且零发送 |

## 测试环境备注

- 首轮全量 runtime 使用 `TMPDIR=<repo>/.tmp/tmp`，导致测试写入的 `fake-dsh.js` 继承仓库 `package.json` 的 `"type":"module"`，大量 `require` 测试报 ESM 错误（44 个失败中的多数）。这不是产品回归；改用 `/tmp/octo-m13-tmp` 后复跑。全量结果见下节/后续记录。
- 首轮全量还暴露：旧 TaskPlan 集成测试（M2/AT01 等）使用 `createRuntimeSession` 新建会话，而 M13 起新会话默认 native，旧计划工具被正确隐藏/拒绝，导致这些测试拿不到 planId。已让这些测试显式设置回退开关验证 legacy 路径；这是测试归属问题，不是旧路径功能回归。
- M13 测试中的引擎查询失败重试：全量并行负载下 `get_goal` 15s 内未出现，已增加 1.5s 重试（最多 20 次）与 `agent/disposed` 清理；需在全量复跑确认。

## 测试证据（本轮）

| 命令 | 结果 |
|---|---|
| `packages/opencode` `bun typecheck` | exit 0 |
| `packages/app` `bun typecheck` | exit 0 |
| `packages/ui` `bun typecheck` | exit 0 |
| `test/runtime/m13-engine.test.ts` | 5 pass / 0 fail（含 pre-M13 无 engine 回退 legacy） |
| 真实 DSH 0.3：`M13 binds a native engine...` | 1 pass / 0 fail |
| 真实 DSH 0.3：`M13 native /goal uses DSH's command plane...` | 1 pass / 0 fail |
| 真实 DSH 0.3：`M13 native goal auto-continues and stops at the round cap` | 1 pass / 0 fail |
| 真实 DSH 0.3：`M13 pausing a native goal takes effect while a goal round is in flight` | 1 pass / 0 fail；目标在长模型请求仍打开时变为 `paused`，暂停后无新轮次；模型 HTTP 请求的底层 abort 传播未确认 |
| `profile` + 读写桥 + `m11-b3-plan-board` + `routes` + `m13-engine` | 81 pass / 0 fail（另 routes M13 1 pass） |
| 真实 DSH 0.3：`exposes the essential DSH tool surface` | 1 pass / 0 fail（全局 49 个工具注册，含 4 个 team 工具） |
| 真实 DSH 0.3：全部 4 个 M13 用例 | 4 pass / 0 fail |
| `profile.test.ts`（0.2.2 保留 team 禁行；0.3 移除） | 5 pass / 0 fail |
| app `task-plan-card.test.tsx` + `i18n/parity.test.ts` | 14 pass / 0 fail |
| app `native-agent-text.test.ts` | 2 pass / 0 fail |
| app `native-agent-panel.test.tsx` | 2 pass / 0 fail（目标栏渲染 + 暂停 CAS ref；dispose 时 abort 订阅） |
| app `native-collab-panel.test.tsx` | 1 pass / 0 fail（团队/Jobs/交付件展示，输出/停止/预览/中断；根+子会话两个 job、子会话输出读取、折叠重订阅、跳转子会话、增量输出轮询；A29 去重/来源/移动模拟/预览/导出/缺失提示；A14 overlap 提示；A18 会话切换清空/旧刷新丢弃/监听释放；45 expects） |
| 真实 DSH 0.3（full-access harness，产品沙箱仍为 workspace-write）：M2 首例 `1+2+3+4+7` | 1 pass / 0 fail，28 expect |
| 真实 DSH 0.3：`M13 native Teams board writes and CAS ownership` | 1 pass / 0 fail |
| 真实 DSH 0.3：`M13 a fork is a new native root...` | 1 pass / 0 fail |
| 真实 DSH 0.3：`M11-B-5` 冷家族（停止后身份/父子边/来源） | 2 pass / 0 fail |
| 真实 DSH 0.3：`M13 native Teams: two real subagents...` | 1 pass / 0 fail（两个子 Agent 认领并完成两个共享任务） |
| 真实 DSH 0.3：`M13 native Goal lifecycle` | 3 pass / 0 fail（模型完成目标、完成后新目标新 id；暂停后重启仍 paused/activation=disarmed 且无新 goal round；暂停中编辑保持 paused、resume 后按新目标完成） |
| 真实 DSH 0.3：`M13 performance probe` | 1 pass / 0 fail（native 34-48（MCP 注册时序）/ legacy 54 每 Agent 工具；30 次短历史读取单独 44.3/55.7ms、全量内 27.5/29.5ms、`--parallel=4` 113.3/127.0ms、10.0/341.6ms、122.5/230.9ms、`--parallel=2` 156.5/214.5ms、4.2/659.8ms、最终 3.2/192.8ms、run 26 4.6/208.7ms、run 27 4.3/206.9ms、run 28 5.0/637.0ms、run 29 15.4/291.0ms（native 34 / legacy 54）、run 30 4.0/208.6ms、run 31 159.1/299.9ms、run 33 172.1/294.7ms（native 48 / legacy 54）；非 UI P95） |
| 真实 DSH 0.3：`M13 unified rollback switch` | 1 pass / 0 fail（A31：history/pending 的 runtime_task 行保留、active native goal/team/job 可读、新根 legacy；回退开关后 job 可停止） |
| 真实 DSH 0.3：`M13 A09/A31 four-sample running restart` | 1 pass / 0 fail（legacy history/active/pending 与 native 并行重启；旧补偿只命中 legacy、active 只续跑一次、native 无旧记录/任务不变；无新增 plan/非 plan 行） |
| 真实 DSH 0.3：`M13 A32 end-to-end` | 1 pass / 0 fail（Goal+Teams+两个真实子 Agent+report.md+bash 校验+交付件；driver 等待子树收敛后续轮；真实 session.diff report.md；A30 模拟分享记录 report.md 一次、未授权路径拒绝） |
| 真实 DSH 0.3：`M13 A32 pause/edit/resume` | 2 pass / 0 fail（子任务运行中暂停、暂停期间重启、暂停中编辑、resume 完成新目标，任务不重复；A21 pause→edit→clear：子任务继续完成、任务板 completed、历史仍含子任务） |
| 真实 DSH 0.3：`M13 Team close/restart/reopen` | 1 pass / 0 fail（冷板只读、重开恢复工具、历史任务不丢） |
| `m10-c4-s2-write-bridge` A23 | 1 pass / 0 fail（unconfirmed create 返回 409/code，不重试） |
| `m11-b3-plan-board` A23 | 1 pass / 0 fail（创建失败、任务可见、无第二次创建） |
| `m10-c4-s2-write-bridge` A11 | 1 pass / 0 fail（ETIMEDOUT 504/code，不重试） |
| `m11-b3-plan-board` A11 | 1 pass / 0 fail（超时失败、任务可见、无第二次创建） |
| `m13-migration.test.ts` | 1 pass / 0 fail（四类样本 engine/origin 迁移，任务行保留） |
| 真实本地库备份迁移（临时副本） | 32 mappings / 5 plans / 23 steps；重放后 32 条全 legacy，任务数不变 |
| 真实 DSH 0.3：`M13 native Jobs: two background bash jobs` | 1 pass / 0 fail（两个后台作业输出隔离、停止一个另一个仍 running；A28 重复停止 `already-finished`、未知 id `JOB_NOT_FOUND`、跨会话 id `JOB_FOREIGN_SESSION`，其他 job 不受影响） |
| 真实 DSH 0.3：`M13 A06 team task contention` | 1 pass / 0 fail（两子 Agent 竞争同一 task，恰好一个 stale，赢家完成依赖任务） |
| 全量 `test/runtime`（最终 run 33） | 805 pass / 9 skip / 0 fail（814 tests，116 files，1150.43s，`--parallel=2`）；8 个 provider matrix skip 按用户决定为范围外，1 个 M9-37 abort 仍为缺口 |
| 桌面重建 `.app` + `verify-packaged-runtime` + Electron smoke | 通过：DSH 0.3.0-rc.2 + Node 24.23.0；DMG 生成受当前宿主 `hdiutil` 限制 |

## 验证环境说明（必须带入最终验收报告）

- 本会话最初在嵌套 `workspace-write` 沙箱下运行，DSH 0.3 的 macOS `sandbox-exec` 无法启动，导致依赖真实 `bash` 的 M2/AT01/M3 等用例失败；错误为 `sandbox-exec: sandbox_apply: Operation not permitted`。
- 将 harness 权限切到 `danger-full-access` 后（**产品侧 DSH 的 `workspace-write` 预设保持不变**），M2 第一个委派用例通过：`1+2+3+4+7`，28 expect / 0 fail。说明产品沙箱在非嵌套宿主上可用；之前的失败是外层 harness 沙箱阻塞，不是产品把沙箱关掉。
- 全量 runtime 最终在 full-access harness、TMPDIR 仓库外下运行；产品侧 DSH `workspace-write` 预设保持不变。最终报告必须写明验证所用的 harness 权限和 DSH 沙箱状态，不能拿“已通过”掩盖嵌套环境下的失败。

## 全量 runtime 结果（full-access harness，TMPDIR 在仓库外）

- 首轮 full-access 全量：756 pass / 9 skip / 21 fail（786 tests，105 files，620.82s）。
- 21 个失败全部定位为**测试与 M12.1-3-2 / M12 title provider 的适配**或 M13 新增防线暴露的旧测试归属，不是 M13 原生路径回归：
  - `getRuntime()` 在 `stopRuntime()` 后隐式重启被 M12.1-3-2 拒绝：migrate-restart(3)、phase-e(2)、migrate-remigrate(2)、repro-recovery(2)、repro-session(1)、m11-b5(2)、m3(1)。测试改为 `explicit: true`，模拟真实提示/显式启动。
  - M12 `session-title-llm` 让每个首轮多一次标题请求，旧测试把标题请求算进对话请求数：m10-a1(4)、dual-workspace(1)、provider-routing(1)、m10-0-3b(1)。测试按标题提示词过滤，产品行为不变。
  - `M11-B-3 task-bridge` 旧计划测试新建会话默认 native，被 M13 的 native 禁旧计划防线正确拒绝；测试显式回退 legacy。
  - `M11-B-5` 冷实例：`getRuntimeAgentInstances` 在 operator 停止后应返回映射里的冷身份而不是抛错。已加冷路径（不启动进程）并在 live 时把 header 的 preset/parent 写回映射；待复跑确认。
- 第 3 次全量（上述修复后）：776 pass / 9 skip / 1 fail；唯一失败是 B04/B10 的 `workspaceB` 仍用隐式 `getRuntime(workspaceB)`，已改为显式启动；该文件定向复跑 3 pass / 0 fail。
- 第 5 次全量（历史，含 native Teams、Goal lifecycle 3、rollback、perf probe、A32、pre-M13 engine fallback）：**785 pass / 9 skip / 0 fail**（794 tests，110 files，843.94s，full-access harness，TMPDIR=/tmp/octo-m13-tmp）。
- 第 6 次全量（含 A06 竞争、真实 Jobs、四类样本迁移、A32 暂停/重启/编辑/恢复、goal ensure-live）：**789 pass / 9 skip / 1 fail**（799 tests，114 files，916.46s）。唯一失败是 `M10-A-1` 的 first prompt 在默认并行负载下偶发 `no assistant message`；该文件单独复跑 **4 pass / 0 fail**，正在以 `--parallel=4` 做最终复跑。
- 第 7 次全量（历史，queued-switch 修复后，`--parallel=4`）：**790 pass / 9 skip / 0 fail**（799 tests，114 files，663.83s）。
- 第 8 次全量（历史，A08/A26 后，`--parallel=4`）：**791 pass / 9 skip / 0 fail**（800 tests，115 files，629.71s）。
- 第 9 次全量（历史，A23 后，`--parallel=4`）：**793 pass / 9 skip / 0 fail**（802 tests，115 files，612.36s）。
- 第 10 次全量（历史，A11 + persona 修复后，`--parallel=2`）：**795 pass / 9 skip / 0 fail**（804 tests，115 files，1116.13s）。
- 第 11 次全量（历史，host model cancel 后，`--parallel=2`）：**799 pass / 9 skip / 0 fail**（808 tests，115 files，1056.80s）。
- 第 12 次全量（历史，A24 后，`--parallel=2`）：**800 pass / 9 skip / 1 fail**（810 tests，116 files，940.67s）。唯一失败是 P0-03 persona 的 `no assistant message`；产品 `promptRuntimeSession` 增加 projection 轮询后，该用例单独 **1 pass / 0 fail**。
- 第 13 次全量（历史，A24 + projection 轮询后，`--parallel=2`）：**801 pass / 9 skip / 0 fail**（810 tests，116 files，1048.68s）。
- 第 14 次全量（历史，A04 clear 后，`--parallel=2`）：**802 pass / 9 skip / 0 fail**（811 tests，116 files，1042.88s）。
- 第 15 次全量（历史，A28 后，`--parallel=2`）：**802 pass / 9 skip / 0 fail**（811 tests，116 files，1084.69s）。
- 第 16 次全量（历史，A21 后，`--parallel=2`）：**803 pass / 9 skip / 0 fail**（812 tests，116 files，1092.07s）。
- 第 17 次全量（历史，A07 后，`--parallel=2`）：**804 pass / 9 skip / 0 fail**（813 tests，116 files，1058.70s）。
- 第 18 次全量（最后全绿，A14 后，`--parallel=2`）：**805 pass / 9 skip / 0 fail**（814 tests，116 files，1092.90s）。
- 第 19 次全量（A31 rollback 新断言 + A18 app 修复后，`--parallel=2`）：**804 pass / 9 skip / 1 fail**（814 tests，116 files，978.34s）。唯一失败 `phase-e` cancel 在负载下得到 `turn.ended.completed`（期望 `aborted`）；该用例单独 **1 pass / 6 expect**；A31 rollback 用例在全量中通过，A18 app 组件 1 pass / 45 expects。
- 第 20 次全量（最终，phase-e 慢流延长到 30s 后，`--parallel=2`）：**805 pass / 9 skip / 0 fail**（814 tests，116 files，1150.43s）。
- 全量 9 个 skip 与上面相同，约为 8 个 provider matrix + 1 个 M9-37 abort。
- 9 个 skip：8 个 provider compatibility matrix（bridge 层，未启用）与 1 个 M9-37 端到端 abort 用例；它们不计为通过。
- 复跑命令：`TMPDIR=/tmp/octo-m13-tmp <bun-1.3.13> test test/runtime --timeout 600000`（默认并行）；最终复跑使用 `--parallel=4` 降低本机多 DSH 加载（full-access harness；产品 DSH preset 仍 workspace-write）。

## 2026-12-25 A09/A18/A20/A27/A30/A31 收口

- **A09/A31 真实运行中重启**：修复两处真实恢复缺口——启动时 board recovery 不能按新 runtime instance 过滤旧尝试（否则旧 board step 永不恢复）；恢复读取 cold board 时必须先 `ensureLiveSession`，否则旧会话重启后 board 仍是 `live:false`。真实 DSH 同一工作区并行 legacy（history/active/pending）与 native 重启用例通过：旧补偿只命中 legacy，active 只自动续跑一次，native 无旧记录/任务不变；stale old record 指向 native 时被单测拒绝触碰。
- **A18/A27/A30 真实浏览器**：用系统 Chrome、真实后端（DSH 0.3.0-rc.2 + 本地模型 stub）和真实会话验证。Make/Insight 各只有一套目标栏、无旧 TaskPlan dock；模块真实切换；390x844 窄窗口目标与协作入口可达；两个后台 bash job 输出独立增长，折叠后作业仍运行，重开可继续读取；中断慢生成、离开再进入会话后交付件仍在，取消分享 0 请求，确认分享 1 请求且只包含授权文件。截图见 `m13/evidence/ui-20261225/`。
- **A18 深浅色**：产品在 `octoapp/octo.tsx` 强制 `ForceLightScheme`，Insight 又注入 `oc-insight-force-light`；当前没有深色入口，按产品设计标为不适用，只验证浅色。若后续开放深色，需要重新执行 A18。
- **A20**：新增 `DshTransport` 通知先于响应/重复投递测试、goal bar 完成事件竞态与快速新目标组件测试、重复 command/done 投影测试；查询命令仍不产生模型请求。
- **A07**：子会话 transcript 现在显示 `agent-message` / `team-message`（user/inbox）消息，`goal` 等系统上下文仍隐藏；此前真实 DSH 模型请求和子会话新回合已证明收到消息。
- **A11/A12**：补齐 M13 goal 写超时、goal/team 外部提交崩溃、goal stale revision、foreign session 零执行注入；产品两栈新增 timeout 504、goal stale 409 和 native 写工作区校验。
- **测试**：`m13-a09-a31-restart.integration.test.ts`、`m13-a09-parallel-recovery.test.ts`、`m13-a12-native-scope.test.ts`、`m10-c4-s2-write-bridge.test.ts`、`m13-engine.test.ts`、`memory.test.ts`、`transport.test.ts`、`m11-b3-plan-board.test.ts` 共 79 pass；app 目标栏/协作面板/i18n 8 pass；`packages/opencode`、`packages/app` typecheck 通过。

## 已知缺口 / 待办

1. **A03 真实 provider 连接关闭确认（按用户决定不做）**：host model bridge per-session cancel 与 DSH root agent turn cancel 已实现；pause/no-new-round 与暂停中编辑/resume 已测；Bun 本地 stub 的最小复现显示 fetch abort 抛 AbortError 而 server res.close 不触发；真实 provider 连接关闭确认不再要求。
2. **重启/恢复授权（已关闭）**：真实 DSH 重启后 paused 目标保持 paused/`activation=disarmed`、冷会话可读、无新 goal round 已测；A32P 重启后编辑/resume 并完成新目标已测。
3. **Jobs/交付件链路**：本地模型 stub 驱动真实 DSH 的 native Teams 双 Agent、竞争、Jobs 与 A32 工具链；真实 LLM 按用户决定不做。Jobs 面板、交付件列表和模拟分享已在真实 Chrome + 真实后端/DSH 验证（A27/A30，截图见 `m13/evidence/ui-20261225/`）；交付件预览/导出按钮仍由组件测试和真实 `session.diff` 覆盖，未在真实 UI 单独点击；Make/Insight 页面截图已补。
4. **A32 分支组合（已关闭）**：主链路与暂停/重启/编辑/恢复组合均已通过。
5. **性能对照**：已记录普通 prompt 2 请求（turn + M12 标题 provider）、`/goal` 0 请求、Goal 每轮 1 请求、全局工具 49 个（JSON 摘要 1177 bytes）、native 34-48（MCP 注册时序）/ legacy 54 每 Agent 工具、30 次短历史读取单独 P50 44.3ms / P95 55.7ms、全量内 27.5/29.5ms、`--parallel=4` 113.3/127.0ms、10.0/341.6ms、122.5/230.9ms、`--parallel=2` 156.5/214.5ms、4.2/659.8ms、3.2/192.8ms、run 26 4.6/208.7ms、run 27 4.3/206.9ms、run 28 5.0/637.0ms、run 29 15.4/291.0ms、run 30 4.0/208.6ms、run 31 159.1/299.9ms、run 33 172.1/294.7ms（后端 API，非 UI 切换）；UI P95/主线程长任务/监听数/内存趋势/完整工具描述 token 与 M12.3 基线对照未完成。短历史读取 P95 抖动明显（29.5-659.8ms），需在 UI 对照时单独采样。最终样本 P50 3.2ms / P95 192.8ms。
6. **桌面打包/DMG（按用户决定不做）**：已重新构建 `.app` 并验证 packaged runtime（DSH 0.3.0-rc.2 + Node 24.23.0）与 Electron smoke；DMG 阶段因宿主 `hdiutil: create failed - 资源忙` 失败；不再重试。Make/Insight 页面截图已补（见第 3 项）。
7. **发布说明/回退演练**：已写草稿（`RELEASE_NOTES.md`、`ROLLBACK.md`）；真实 DSH 回退开关与四类样本迁移已测，完整备份恢复演练未做。
8. **Insight 子会话**：Insight 页面本身会把子会话路由重定向回根会话；M13 面板的“进入子会话”在 Insight 中改为打开 Make 会话视图，返回父级时回到 Make。是否允许 Insight 直接承载子会话需产品确认。
9. **全量并行稳定性**：默认并行 1 次 `M10-A-1` first prompt `no assistant message`；`--parallel=4` 1 次 queued switch 在 DSH idle/host marker 滞后时未应用，已修复；`--parallel=4` 再次出现 1 次 `B17` env-dump 等待超时（B17 单测 1 pass / 0 fail）；`--parallel=2` 出现 1 次 P0-03 persona 测试标题 provider 请求串入（测试按 prompt 过滤后单测 1 pass）。最终改用 `--parallel=2` 复跑。若回到默认并行，需观察本机多 DSH 加载或增加启动等待。`--parallel=2` 含 A32 session.diff 断言的全量另出现 1 次 `M10-A-9` receipt-window 3 kill 时序 flake，该文件单独 4 pass / 0 fail；并出现 1 次 M13 fork goal pause phase 竞态，测试在 fork 前等待源 goal paused 后该用例单独 1 pass / 0 fail；run 25 出现 1 次 P0-03 persona 的 `no assistant message`，`promptRuntimeSession` 已增加最多 2s 的 projection 轮询，该用例单独 1 pass / 0 fail；最终 run 26 在 A24 + projection 轮询后 0 fail；run 27 在 A04 clear 后 0 fail（802 pass / 9 skip，811 tests）；run 28 在 A28 后 0 fail（802 pass / 9 skip，811 tests）；run 29 在 A21 后 0 fail（803 pass / 9 skip，812 tests）；run 30 在 A07 后 0 fail（804 pass / 9 skip，813 tests）；run 31 在 A14 后 0 fail（805 pass / 9 skip，814 tests）；run 32 在 A31 新断言后 1 fail（phase-e cancel 负载竞态，该用例单测 1 pass，A31 rollback 通过）；phase-e 慢流从 2s 延长到 30s 并在断连时提前结束，run 33 在 A31 新断言后 0 fail（805 pass / 9 skip，814 tests）。

## 2026-12-25 增量修复（用户实测反馈）

用户实测新建会话执行 `/goal` 后目标栏不出现；同时首条用户气泡把命令直接输出（`Goal created / Status: ... / Commands: ...`）和“指令输入”标签混在一起，与用户发送的文本不一致。

- **目标栏不出现**：`useSessionEngine` 原先只在页面首次挂载时读取一次 `params.id`（新会话为空），且把尚未加载的 session slug 直接判为 `legacy`。新建会话后路由参数变化、或 session metadata 晚到时都不会重判，`<Show when={nativeEngine() === "native"}>` 因而一直隐藏目标栏。修复：引擎 hook 接收响应式 sessionID、等待 session metadata 就绪后再判定、路由切换时重读并防止旧请求回写；目标栏改为独立挂载，只有确认 legacy 时才挂载旧 TaskPlan dock；`NativeGoalBar` 在 runtime 元数据由无到有时也会立即重读目标。
- **首条消息内容不一致**：DSH 的命令输入与 `command/done` 直接输出被合并进同一个用户气泡。修复：按 DSH 命令记录语义，用户气泡只显示实际发送的命令文本（`/goal ...`）；直接输出改用独立、可折叠的 `CommandStatusRow`（运行中/完成/失败，多行可展开）。`packages/ui` 的通用消息组件与 Make 页共用同一 `readCommandMetadata` / `commandState` 与状态行组件；页面从 `command/done` 开始读取时，该行显示为命令状态行而不是用户输入。
- **定向验证**：`native-session-engine.test.tsx` 3 pass / 0 fail（metadata 晚到、路由切换、非 runtime 会话）；`native-agent-panel.test.tsx` 3 pass / 0 fail（含 metadata 晚到后目标栏出现）；`message-part-meta.test.ts` 8 pass / 0 fail（命令元数据与直接输出分离、状态映射）。`packages/app`、`packages/ui` typecheck 通过；`packages/desktop` `bun run build` 成功，dev `.app` 已重新生成（asar 已包含新 renderer）；zip/DMG 阶段在本机 `hdiutil` 限制下未完成（与既有记录一致），不影响已生成的 `.app`。
- **未完成**：修复后的目标栏与命令状态行尚未在真实窗口中截图复核（本轮由用户实测反馈驱动）；按现有约束，不以组件测试替代 A19 / 真实窗口验收。

## 2026-12-25 目标栏对齐 DSH（用户实测反馈）

用户截图对比：DSH 的目标栏是单行 36px dock（目标图标 + 阶段标签 + 截断目标 + 暂停/恢复、编辑、清除三个图标按钮）；Octo 原实现是两行、文字按钮、展开/收起、可见轮次，且 `{used}/{max}` 占位符被原样显示。按 DSH 重做：

- 阶段标签改为 `进行中的目标 / 待继续的目标 / 已暂停的目标 / 受阻的目标`（与 DSH 0.3.0 相同），无目标不占位；目标单行截断，完整内容在 title 中；轮次不再常显，只在阶段提示中保留。
- 操作改为图标按钮，顺序 `暂停/恢复 · 编辑 · 清除`（对齐当前 DSH 桌面端 0.2.1 截图；DSH 0.3.0 源码的按钮顺序不同，以用户截图为准），带 title/aria-label。编辑改为同一行的 textarea：Enter 保存、Shift+Enter 换行、Esc 取消，失败时保留草稿和编辑态；清除前确认仍保留（任务书 4.5「清除前说明影响」），仅在该操作后出现额外确认条，正常态为单行。
- 同时修正 M13 新增 `native.*` 文案的占位符语法：`language.t` 使用 `{{param}}`，原 `{reason}` / `{count}` / `{used}` 等会原样显示；已在 `parity.test.ts` 增加回归测试。
- `协作` 行不是 DSH 目标栏的一部分：它是 Octo `NativeCollabPanel` 的折叠入口，展开后展示 Agent Teams 共享任务板、子 Agent 成员、后台 Jobs 和交付件。现在只有探测到共享任务、子 Agent、后台 Jobs 或交付件时才渲染；折叠时不保持事件订阅，只做一次轻量探测。
- **定向验证**：`native-agent-panel.test.tsx` 3 pass、`native-collab-panel.test.tsx` 1 pass、`native-session-engine.test.tsx` 3 pass；`i18n/parity.test.ts` 3 pass；`packages/app`、`packages/ui` typecheck 通过。`packages/desktop` `bun run build` 成功，`electron-builder --dir` 已更新 `dist/mac/Octo Agent Dev.app`（未重做 zip/DMG）。尚未在真实窗口完成截图复核。

## 2026-12-25 长程任务运行中继续对话（用户实测反馈）

用户反馈：DSH 在长程任务/目标执行期间仍可在输入框继续对话，Octo 的 Make 页面当前不行。

- **直接原因**：Make 的 `handleSubmit` 入口用 `effectiveBusy()` 直接 early-return，且主按钮在所有 busy 状态下一律切换为 Stop；因此目标 round/原生会话正在运行时，输入框虽然可编辑，但回车和主按钮都不能发送，只能停止。Insight 已有本地排队，标准 Chat 走 `promptAsync`；Make 是缺的这一处。
- **DSH 队列语义**：本机 DSH 0.2.1 host 与仓库内 DSH 0.3.0 的 busy-Enter 默认都是 `queue`（源码注释：Default preserves Enter-as-Queue for running conversations）。Octo 的 runtime 路径 `promptAsync → submitRuntimePromptAsync → runtime.submit → SDK session/prompt` 最终调用 `agent.followup(message)`，本身就是进入 DSH 下一轮 inbox 的队列，不改变服务端协议。
- **修复**：新增 `pages/make/utils/composer-submit.ts` 计算主按钮动作：busy + 有草稿 + 未被 question/permission/model 阻塞 + native 引擎时，主按钮为 Send（标题提示排队），空草稿或阻塞时为 Stop；legacy 会话保持原来的 busy 行为。Make 的 `handleSubmit` 只对 legacy 的 busy 做 early-return，native busy 允许继续发送；仍用 `sending()` 防同一提交重入。两处 composer 共用同一判定，避免两套漂移。
- **目标驱动的配合行为**（DSH 侧，无需改动）：`agent.followup` 进入 `next-turn` inbox；目标驱动在 `agent/inbox/inserted` 观察 `nextTurn` 竞争者并标记 `competingQueued`；`readyToDrive` 要求 `agent.status === 'idle' && !competingQueued`。因此用户排队消息会优先于下一次自动 goal round 被处理，处理完后驱动再继续目标。
- **信息反馈**：后续【队列 Dock 与发送按钮对齐 DSH】节补齐了 Make 的队列 Dock、每项 steer 动作与发送按钮状态；主输入 Enter 仍按 DSH 默认 queue 语义（未实现 `session/prompt` 的 `mode: 'steer'` 发送模式）。
- **定向验证**：`composer-submit.test.ts` 7 pass / 0 fail（idle 发送、busy native 排队、空草稿 Stop、legacy 保持、阻塞保持 Stop、提交中禁用）；`i18n/parity.test.ts` 3 pass / 0 fail；`packages/app` `bun typecheck` 通过。已重建 `.app`；真实窗口尚未人工复核。

## 2026-12-25 队列 Dock 与发送按钮对齐 DSH（用户实测反馈）

用户反馈：能发送后，主按钮在「启动长程任务后」和「输入文本后」两个状态不符合 DSH；排队队列 UI 不一致；发送后消息列表里看不到。

- **发送按钮状态**：对齐 DSH 0.2.1 host 与 0.3.0 源（InputBar）：运行中且草稿为空 → 停止；运行中且 native 有草稿 → 发送箭头（label「排队发送」）；提交期间主按钮变为 spinner（「正在发送消息」）并按 DSH 额外显示停止按钮；空闲有草稿 → 「发送消息」，空闲空草稿 → 禁用。新增 `spinner` 图标与旋转/发送中样式；legacy 会话保持原 busy 行为。两处 Make composer 共用同一判定与 label。
- **队列 Dock**：新增 `NativeQueueDock`，挂在输入框上方，读取 DSH `inbox` projection 的 `next-turn`，只展示用户来源，过滤 goal 内部轮次消息；支持单行/多行折叠计数头、消息预览（与 transcript 同样剥离最后一个 `---` 前的产物/工作区上下文）、附件标签、编辑（多行 textarea，Enter 保存/Shift+Enter 换行/Esc 取消）、删除、插话发送。本地提交中的回执文本通过 `SubmitReceipts.start(..., text)` 立即显示为「发送中…」行，host 行到达后按文本去重；native 会话的 `SubmitReceiptStatus` 隐藏 submitting/queued 成功行，失败/对账/重试仍保留。
- **服务端**：新增 `POST /experimental/runtime/session/:sessionID/queue`（Hono 与 Effect HttpApi 两套栈）→ `updateRuntimeQueue` → control `/session/queue-action` → DSH `sessionController.updateQueue`，支持 `edit/remove/steer`；M9 的 remove-only `/session/update-queue` 保持不动。补齐 `session/queue-item-not-found` 404、`session/steer-unavailable` 409 等错误映射。
- **关于消息列表**：DSH 0.2.1 host 与 0.3.0 源码的 ChatView 都过滤 `placement === 'queued'` 的队列输入；队列消息只在输入框上方的 QueueDock 显示，等 Agent claim 后才作为 `user/message` 进入消息列表。本次按此语义实现，没有把 queued 行额外塞进 transcript。若产品希望在排队阶段也在消息列表显示 pending 气泡，那是 Octo 的额外增强，需要另行实现；当前用户可见位置是队列 Dock。
- **定向验证**：`native-queue-dock.test.tsx` 3 pass（队列行/goal 过滤、删除、本地 pending echo 与编辑）；`runtime-inbox.test.ts` 7 pass；`submit-receipt-status.test.tsx` 3 pass（含 native 隐藏 accepted 行）；`native-agent-panel/collab/session-engine` 及 `composer-submit/i18n/submit-receipt` 合计 43 pass / 0 fail；`packages/opencode` `m9-control-plane` 7 pass / 0 fail；两套 HTTP 栈的 queue-action 关闭开关回归 2 pass。`packages/app`、`packages/opencode`、`packages/ui` `bun typecheck` 通过；`packages/desktop` `bun run build`、`verify-runtime-resources`、`electron-builder --dir` 成功，更新 `dist/mac/Octo Agent Dev.app`（app.asar 含 queue dock 与 `session/queue-action`）。
- **未完成**：真实 DSH 窗口中的队列操作/按钮状态尚未人工截图复核；真实 DSH 下 inbox projection + queue action 的端到端集成用例未跑；附件缩略图（当前只显示名称标签）未实现。
10. **A11/A12 的 M13 专属注入（已关闭）**：A11 新增 M13 goal 写超时注入（504 + ETIMEDOUT，调用一次）；A12 新增 goal stale revision 409、post-commit crash 只调用一次、foreign session 零 native 执行，以及产品 Goal/Team 写前工作区校验。原有 Team task 写超时/未确认与 M7/M8/M10-A8 覆盖保留。
