# 进度

> **DSH 0.4.0-rc.2 升级(2026-12-31)**:按 M16 第七批演练结论执行——三方向适配(compactionRetries 键删除/workflow 家族移除/测试版本钉)+ manifest 重签 + CI 与打包钉子,全部落在隔离层,双版本矩阵与实机冒烟通过;执行记录见 M16 验收记录第十三批。工作流编排能力缺口已登记待产品决策。

> **Agent 全量 E2E(2026-12-30 起)**:按 `docs/goal/OctoAgent_Agent功能全量E2E测试方案_V1.1.md` 推进(七能力域+会话操作+技能资产+配置+应用壳+连接面,~57 用例,三维度判定:UI/journal/SSE;V1.1 基线切 DSH 0.4、workflow 域改降级验证);已覆盖部分与缺陷修复见验收记录第十一/十二批(P0 导航崩溃、P0 侧栏死列表均已修+live 验证)。等待用户确认范围与优先级后开跑。

> **M16(2026-12-28 起)**:按 `docs/goal/OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md` 推进(用户裁决:DSH 零改动,只改隔离层);执行记录见 `docs/goal/OctoAgent_M16_能力分界契约与Plan原语验收记录_V1.md`。开发分支 `exp/m16-boundary-plan`(自 `exp/harness-base-switch` @ `0a5bd3334` 分叉)。

> **M11（2026-12-19 起）**：按 `docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md` 推进；执行记录与四向核对见 `m11/README.md`。
> **范围调整（用户 2026-12-20）**：M11-D 整阶段不做；M11-D-4（缺脱敏副本）与 M11-0-5 的 D-R165-1（Studio board FK）不做；M11-A-7 正式集成不做（不合入 dev、不推送、不打 tag、不发布、不签名）。其余 M11-0/A/B/C/E 继续。
> **第一百四十批（`c26e95c27`）**：M11-0-1 安全裁决包（7 条按建议执行登记）、M11-0-2 R-166 修复（8 个处理器不持久登记 + URL 校验，desktop harness 39 pass）、
> M11-0-10 session-resolve header 形状修复（真实 DSH 集成通过）、M11-B-2 C-4 S1 只读桥接收口（在飞实现提交；真实 DSH 0.3 2 pass）。
> **第一百四十一批（`77f2e4781`）**：M11-0-3 R-164 `local:` 收敛（共享 file-access-roots，harness L1–L7）、M11-0-4 R-163 残留（list-directory/export-zip/html-to-pdf/run-pixso-build）+ R-159 7 处 iframe 严格沙箱；desktop 全量 338 pass / 0 fail，app preview-sandbox 6 pass，typecheck exit 0。
> **第一百四十二批（`afc1590d6`）**：M11-0-6 D12① 终端面板接通（/make 与 /insight 挂 TerminalProvider + TerminalPanel + 可见入口 + terminal.toggle/new 命令）；terminal-wiring 5 pass、terminal-panel 3 pass、pty ticket 9 pass、app typecheck exit 0；GUI 实机待 M11-0-14。
> **第一百四十三批（`c1c651b94`）**：M11-0-5 R-165① Studio 画布模式与创建幂等键（DSH 路径）已修（studio_mode 迁移 + 创建透传 + 确定性 id）；真实 DSH 0.3 专项测试 1 pass；其余 5 条与 D-R165-1（Studio board FK）已登记。
> **第一百四十四批（`b53ab8a19`）**：M11-0-7 AT-23 第一部分（formatElapsed/文件任务中心/上下文用量/C-1/会话菜单/eventStream/发送失败 toast 已 i18n）；at23-i18n 3 pass，相关 39 pass；定时任务组件、其余 toast、locale 策略与 GUI 待续。
> **第一百四十五批（`8b9bee76a`）**：M11-0-7 AT-23 定时任务组件 i18n（schedule-content/history/create-dialog，105 个 schedule.* key，日期按 locale 格式化）；at23-i18n 5 pass、schedule dialog 2 pass、sidebar 2 pass；D-I18N-1 回落策略登记。
> **第一百四十六批（`c5728fefc`）**：M11-0-9 D-AT08-1① plans 上界作用于已加载窗口（默认 merge 不再按 1000 截断；显式 max 仍可回报）；AT-08 两条 test.failing 转正，plan-runtime.at08+m10 11 pass、session-task-plan.m8 9 pass；R-151 关闭。
> **第一百四十七批（`90fdb918b`）**：M11-0-8 `/insight` 挂载 Task Plan Dock + 提交收据、`/make` 加 C-1 会话信息入口；C-1 空态区分「无法获取」/「无变更」并说明 DSH 无工具轮次；`Session.Event.Diff` 未接入已记录；m11-0-8 coverage 3 pass。
> **第一百四十八批（`439285102`）**：M11-0-11 宿主注入 `OCTO_RUNTIME_EXPOSED`（5 项产品开放集）+ 双栈 `/experimental/runtime/capabilities` 路由；真实 DSH 2 个测试 pass；R-143 关闭、R-144 记录不可替代、R-145 已解决。
> **第一百四十九批（`0c8eb6f4e`）**：M11-0-12 M10-D 收尾（D-6 worker 立即写 session_id + `schedule.run.session` 事件、hook 去标题前缀、sidebar/列表错误 UI；D-9 loadMore 防重、long-task/perf/reconciler dispose）；schedule worker 6 pass、D-9 相关 28 pass、long-task 1 pass；D-10/D-5/D-2/D-4 记录。
> **第一百五十批（`c53730e91`）**：M11-0-13 推理档位错误码专用 UI 映射（`reasoningEffortRefusalOf` + make/insight 专用 toast）；D05 保留纯前端、R-122/R-123 记录；忙时切换提示与 make 空态 gate 未做。
> **第一百五十一批（`f7a2ca639`）**：M11-0-15 M10-B-5 打包源固化（OCTO_DSH_SOURCE 必填、EXPECTED_DSH=0.3.0-rc.2、Node ^24.22.3 || >=26.13.1、supportsDshNode）；process.test 5 pass；settings-controller 未激活根因仍未定位（自投影兜底测试覆盖）。
> **第一百五十二批**：M11-A-1 试合并重跑（HEAD `efc75b205` vs `origin/dev` `876429e37`）→ 36 文件 / 133 块、`src/runtime` 0 冲突、重叠 87 文件；仅试合并，未提交/未合入。
> **第一百五十三批**：M11-0-16 账本重签（RELEASE_CHECKLIST §15、FINAL_ACCEPTANCE M11 口径、AT 主表/0.3 注、TEST_REPORT 指针、M10 README 顶部）；最终 SHA 全量复验仍待 M11-0-14。
> **第一百五十四批**：M11-B-1 裁决记录（D-C4-1…4 按建议：overlay/薄包装/一个 Team/apply_patch 不恢复）；M11-A-2 集成决策包记录（D-TM/D-I4/D-I5 口径冻结）。
> **第一百五十五批**：M11-0-10 测试按 DSH 版本断言 agentPreset（0.3 string / 0.2.2 undefined）；修复 0.2.2 全量 1 fail。
> **第一百五十六批**：Hono projection/log-export OpenAPI 参数对齐（SessionID.zod + query validator）；server DSH 0.3 全量 311/1/11（无新增失败，OpenAPI 用例转绿）。
> **第一百五十七批**：M11-0-14 重跑证据（runtime 0.3/0.2.2 673/9/0、server DSH 311/1/11、in-tree 317/1/5、app 2075/278/3、desktop 338/0、typecheck exit 0）；0.3 打包/GUI/最终 SHA 重签待补。
> **第一百五十八批**：M11-B-3 C-4 S2 原生任务板写桥（WIP）：create/update/setEnabled、冷会话 SESSION_NOT_LIVE、CAS 错误码映射；stub 5 pass、真实 DSH 0.3/0.2.2 各 1 pass；产品 task-plan 写路径尚未切换。
> **第一百五十九批**：M11-B-3 C-4 S2 goals 写桥：POST /session/goal（create/edit/pause/resume/complete/block/clear）、ref 强校验、Goal 错误码；stub 6 pass、真实 DSH 0.3/0.2.2 各 1 pass。
> **第一百六十批**：M11-0-13 /make 已加载但为空 + 有错误空态门控（sessionMessagesLoaded + SessionLoadErrorGate）；m11-0-8-coverage 4 pass。
> **第一百六十一批（`3e0b3cad0`）**：M11-0-13 忙时模型切换「待生效」提示（`getRuntimeQueuedRoute` + Hono/HttpApi 双栈 `queued-route`，/make 两处与 /insight composer 提示，en/zh key）；app queued-model-switch 5 pass、真实 DSH 0.3 m10-a1-route-intent 4 pass 与 m10-experimental-runtime-gate 12 pass；typecheck exit 0。
> **第一百六十二批（`cae401692`）**：M11-B-3 C-4 S2 写适配继续——任务板 create/update 写前调用 `agentTeams.setEnabled(root, true)`；CAS `TEAM_TASK_STALE_REVISION` 后重读任务板并把 `current` 任务交还调用方（不静默覆盖）；stub 7 pass，真实 DSH 0.3/0.2.2 各 2 pass；opencode typecheck exit 0。
> **第一百六十三批（`ccc9e5c9c`）**：M11-0-7 `/insight` 页附件/压缩/上下文 toast 与崩溃兜底 i18n（31 个 `toast.insight.*` / `insight.crash.*` key）；at23-i18n 6 pass；app typecheck exit 0。
> **第一百六十四批（`822dcb66e`）**：M11-0-15 澄清 `dsh-api-settings-controller` 在 0.3 运行期已激活（`/session/composition` 探针，0.2.2 不挂载）；DOD #3 / R-115 已知偏差关闭；真实 DSH 0.3/0.2.2 各 1 pass。
> **第一百六十五批（`0f1dfab83`）**：M11-B-5 M10-E Agent Instance 读取模型首片（E-1/E-2）——稳定 `dsh:<节点>` 实例、家族/父边、header/列表/映射 + subagentTiming/Catalog/goal/agentTeam 富化；`GET /experimental/runtime/session/:sessionID/agent-instances` 双栈；状态只报 running/queued/idle/unknown（冷会话 unknown）；单元 6 pass、真实 DSH 0.3/0.2.2 各 1 pass、双栈 parity 1 pass。
> **第一百六十六批（`b11e24c65`）**：M11-B-5 真实 DSH 父子实例 / catalog / 重启恢复测试（`subagent` 真实委派；父子身份、catalog、`stopRuntime()` 后身份/父边/preset 保留、冷实例 unknown）；0.3/0.2.2 各 1 pass。
> **第一百六十七批（`c1e4405f7`）**：M11-B-5 实例状态证据——事件桥记录开放 tool/待决 approval/DSH turn-end kind；状态映射 waiting_approval/waiting_agent/waiting_tool/running/queued/blocked/failed/cancelled/succeeded/idle/unknown；真实 DSH root idle/子 succeeded，0.3/0.2.2 各 1 pass。
> **第一百六十八批（`3cab268e1`）**：M10-E-3 Agent 拓扑改造——不按 agent 名兜底（step 节点）、无步骤 owner 保留、waiting/blocked/lost 不再显示为空闲；agent-topology 7 pass + i18n 17 pass；app typecheck exit 0。
> **第一百六十九批（文档）**：M11-B-5 E-5 原生底座核验——`jobController` 以进程内 `ctx.jobs` 路由替代（任务书允许）；C-4 S1 单元 24 pass、真实 DSH 0.3 2 pass；M11-B-3 真实 DSH 2 pass（任务板写入 + 首次写前启用 Agent Teams）；产品侧去重写仍待 S2。
> **第一百七十批（`fef68f6dd`）**：M11-0-7 本地文件操作/落盘失败提示 i18n——local-file-ops/materialize-notify 接受可选 translator，调用方传 `language.t`，FileFallback toast 一并处理；新增 21 个 en/zh key；local-file-ops 8 + materialize-notify 2 + at23 6 pass，insight 目录 519 pass；app typecheck exit 0。
> **第一百七十一批（`279e254f9`）**：M11-0-7 result-viewer action-bar i18n——按钮/tooltip/aria/复制/另存/下载失败/思维导图转换失败 toast/下载选项；新增 17 个 en/zh key；at23 6 pass，insight 目录 519 pass；app typecheck exit 0。
> **第一百七十二批（`eb95522fd`）**：M11-0-7 result-viewer 组件剩余文案 i18n——加载/失败/重试/复制链接/读取失败/无文件地址/打开中/定位中/保存中/空态；新增 16 个 en/zh key；at23 6 pass，insight 目录 519 pass；app typecheck exit 0。
> **第一百七十三批（`ecfe0ab5c`）**：M11-0-7 file-manager 组件 i18n——labels/toolbar/breadcrumb/标题/列头/菜单/toast/空态/确认弹框；新增 65 个 en/zh key；file-manager+at23 65 pass，insight 目录 519 pass；app typecheck exit 0。
> **第一百七十四批（`17eaf5d2f`）**：M11-0-7 上传校验错误文案 i18n——lib/upload 按错误码映射，insight 附件入口/file-manager/design-files 使用 translator；新增 5 个 uploadError.* key；upload+file-manager+at23 84 pass，insight 目录 521 pass；app typecheck exit 0。
> **第一百七十五批（`0cdfd8382`）**：M11-B-5 E-1 finishedAt——events 保留 turn/end durable time，event-bridge 记录 at，实例 finishedAt 取 lastTurnEnd.at / 非 active 的 timing.lastTurnEndedAt；真实 DSH root/子有值，重启后冷实例未知；单元 26 pass，真实 DSH 0.3/0.2.2 各 1 pass。
> **第一百七十六批（`64a1a317d`）**：M11-B-5 AT-07 后端——profile `subagent.maxDepth=2`；真实 DSH 父 Agent 并行委派两个同 preset 子 Agent，子 A 再委派孙 Agent，验证三层实例树与 stopRuntime 后层级保留；真实 DSH 0.3/0.2.2 各 2 pass，profile 4 pass，dynamic scope 5 pass，composition 1 pass。
> **第一百七十七批（`a3d9333fa`）**：M11-0-7 make 项目文件面板（design-files）i18n——panel/toolbar/preview 的删除/下载/打开/git/上传/空态/拖放/菜单/预览提示统一走 `language.t`；新增 18 个 `designFiles.*` key，复用 `fileManager.*`；时间显示改用本地 `labels.ts`；at23-i18n 6 pass，app typecheck exit 0。
> **第一百七十八批（`153974861`）**：M11-B-5 E-3 拓扑接入真实 Agent Instance 数据——`AgentTopology` 读取 `/agent-instances`，按真实父子边展示层级、无步骤子实例可见、同 preset 兄弟不合并、plan step 会话与实例按 productSessionID 合并；状态映射 running/waiting/blocked/lost/failed/cancelled/succeeded/unknown；agent-topology 10 pass、task-center-a11y-i18n 11 pass、app typecheck exit 0。
> **第一百七十九批（`1ee462a36`）**：M11-B-5 TeamProjection.failure 透出——Agent Instance 富化读取 `agentTeam.failure` 并原样返回，拓扑显示读取失败原因；不伪造任务；单元 11 pass、真实 DSH 0.3 1 pass、拓扑 11 pass、a11y 11 pass、app/opencode typecheck exit 0。
> **第一百八十批（`65501bfb8`）**：M11-B-6 工具面快照——真实 DSH 0.3 52 / 0.2.2 53 个工具；`team_task_*`/`goal_*`/`job_*`/`todo_write`/`subagent*` 模型可见，9 个 `octo_plan_*` 仍暴露；两版本各 1 pass / 19 expect；G2 其余验证未做。
> **M11-A-1 刷新（2026-12-20，HEAD `199aecf3d`）**：`origin/dev` `876429e37` 试合并 → **37 文件 / 134 块**；`src/runtime` 仍 0 冲突；新增 1 个冲突文件 `httpapi-bridge.test.ts`；仅试合并，未解决冲突、未提交、未推送、未合入。
> **app 全量刷新（2026-12-20，HEAD `199aecf3d`）**：**2095 pass / 278 fail / 3 errors**（2373 用例 / 225 文件，45.35s）；fail/errors 与上一次 2075/278/3 相同；工作区含并发未提交 app 改动。
> **第一百八十一批（`5ff53f82c`）**：M11-0-5 R-165②——DSH 会话 workspaceID 持久化：`runtime_session_map.workspace_id` + `Session.Info.workspaceID`；Hono/HttpApi 创建透传 `?workspace=`；in-tree/DSH 0.3 定向各 1 pass，session-map 6 pass，opencode typecheck exit 0。
> **R-165③ 定位（2026-12-20）**：配置测试 provider 后，lifecycle 测试在 `renameRuntimeSession` 失败：未物化的 DSH 会话 rename 返回 `session not found`；这是产品缺口（创建后尚未 prompt 的 DSH 会话生命周期），不是单纯测试环境问题。
> **第一百八十二批（`4702a212d`）**：M11-0-5 R-165③——未物化 DSH 会话生命周期：rename 404 时更新产品映射/标题锁；空会话 fork 生成新未物化会话并继承 agent/workspace/title；archive 保留调用方时间戳；单会话读取含归档。DSH 0.3/in-tree lifecycle 各 1 pass，真实 DSH archive service 1 pass，opencode typecheck exit 0。
> **server 全量尝试（2026-12-20）**：以 `test/test-model` 直跑 `test/server` 在 provider 依赖测试处挂起，已终止；未计入结果，待用有效 provider fixture 重跑。
> **第一百八十三批（`3994b59af`）**：M11-0-5 R-165④⑤——Hono/HttpApi 全局会话列表合并 DSH 会话时保留 `limit + 1`，修复 DSH 模式不返回 `x-next-cursor`；in-tree/DSH 全局列表与复合游标测试各 2 pass，opencode typecheck exit 0。R-165 仅剩 ⑥ prompt streaming。
> **R-165⑥ 定向验证（2026-12-20）**：真实 DSH 0.3 + fake LLM provider 下 `httpapi-sdk.test.ts -t "matches generated SDK prompt streaming through fake LLM across backends"` → 1 pass；需 `OPENCODE_RUNTIME_PROVIDER/MODEL` 选中测试 provider。R-165 6/6 定向验证通过；全量 server 待有效 provider fixture 重跑。
> **0.3 包验证（2026-12-20）**：现有 `packages/desktop/dist/mac-arm64/Octo Agent Dev.app` 为 DSH 0.3.0-rc.2 / Node 24.22.3；`verify-packaged-runtime` ok（usesPackagedNode/healthOk/rejectsMissingToken/dshVersionMatches 均 true）；`verify-runtime-resources` ok。当前 HEAD 重打包仍待做。
> **第一百八十四批（`7afd53e83`）**：M11-0-7 make 会话回合（insight-turn）i18n——状态、涉及文件、思考过程、复制/回退、压缩、任务状态、错误与慢响应等改走 `language.t`；新增 53 个 `insightTurn.*` key；at23-i18n 7 pass，app typecheck exit 0。
> **GUI 部分走查（2026-12-20）**：`ELECTRON_RUN_AS_NODE=` 启动 desktop dev，CDP 9222 可连；`/make` 停在项目选择 onboarding；英文 locale（`htmlLang=en`/`oc_locale=en`）下主壳/侧栏/onboarding 仍中文（`agent-sidebar.tsx`、`sidebar-shell.tsx`、`session-list.tsx`、`grouped-sidebar.tsx`、`project-info.tsx`、`dialog-project-onboarding/*` 硬编码，`make/index.tsx` 外部在飞）；已关闭启动的 Electron 并恢复 locale。AT-26 未达成；C-1 四入口等 GUI 全路径未完成。
> **第一百八十五批（`2b493673e`）**：M11-0-7 主壳/侧栏/onboarding i18n——导航、新建/定时/置顶/分组、空态/加载更多、会话菜单、折叠图标、项目版本、onboarding 项目/版本/本地文件夹/代码仓、删除会话弹窗全部改走 `language.t`；新增 51 个 `sidebar.*`/`onboarding.*`/`session.delete.*` key；at23 8 pass、schedule 2 pass、studio 13 pass、source 18 pass，app typecheck exit 0。GUI 发现的主壳/侧栏/onboarding 中文已补，待复走查；`make/index.tsx` 外部在飞、studio 侧栏自有中文仍在。
> **GUI 复走查（2026-12-20）**：英文 locale 下主壳/侧栏/onboarding 已英文（`Current version`/`New chat`/`Scheduled tasks`/`Groups`/`Select project & version`/`Local folder`/`Repository`/`Confirm`）；`make/index.tsx` 的副标题「描述需求，开始生成原型」与输入占位仍中文（外部在飞）；studio 侧栏自有中文仍在。截图 `/tmp/octo-gui-en-after.png`；未确认弹窗、未改用户数据；已关闭启动的 Electron 并恢复 locale。C-1 四入口仍受 onboarding gate 阻塞。
> **第一百八十六批（`8ac535f37`）**：M11-0-7 studio 侧栏/列表 i18n——空白画布、移出分组/新分组、画布/对话列表失败与重试、加载更多、区域调整 aria、加载中/暂无对话改走 `language.t`；新增 12 个 `studio.*` key；at23 9 pass、studio 13 pass，app typecheck exit 0。studio 侧栏自有中文已补；`make/index.tsx` 外部在飞仍在。
> **第一百八十七批（`3d8e9df63`）**：M11-B-3 C-4 S2 Phase 0——新增 `OPENCODE_RUNTIME_TASK_BOARD`（off/shadow/write，默认 off；in-tree 强制 off）、`task-board.ts` 纯映射（5→4 状态/create/依赖/CAS/link helper）、`PlanStep` optional `dshTaskId/dshRevision`；task-board-mapping 6 pass、task-plan/registry/m10-c4-s1/s2 70 pass，opencode typecheck exit 0。flag 默认 off，当前行为未变；Phase 1 异步 `plan-board` 写适配待做。
> **第一百八十八批（`0c93c98b3`）**：M11-B-3 C-4 S2 Phase 1——新增 `plan-board.ts`（create/claim/complete/fail 异步适配、DSH board 为 step 权威、CAS、claim 回滚、fail release/delete、boardSyncState/boardFailure）；`octo_plan_create/claim/complete/fail` 按 flag/source 路由；board plan 直接写被 `withBoardWrite` 守卫拒绝；PlanStatus 增加 source/boardSyncState/boardFailure。m11-b3-plan-board 8 pass、legacy 76 pass，opencode typecheck exit 0。flag 默认 off；`plan.step` 仍作 overlay/cache；status/ready 未实时合并 DSH；host 恢复/task-bridge/jobs/S3 未做。
> **第一百八十九批（`962f2bc02`）**：M11-B-3 C-4 S2 真实 DSH 集成——`service.integration.test.ts` 新增 board plan create/claim/complete，并校验 DSH 任务板状态；真实 DSH 0.3 与 0.2.2 的 M11-B-3 各 3 pass；opencode typecheck exit 0。fail/依赖真实 DSH、产品 API/host 恢复/task-bridge/jobs/S3 仍未做。
> **第一百九十批（`e538dcd59`）**：M11-B-3 C-4 S2 fail 依赖回退——DSH 删除仍被依赖的任务返回 `TEAM_TASK_HAS_DEPENDENTS`，`failBoardStep` 回退 `release` 保持依赖阻塞，产品 overlay 仍 failed；真实 DSH 0.3/0.2.2 的 M11-B-3 各 4 pass（新增依赖 blockedBy + fail→release→终态 fail）；stub plan-board 9 pass；opencode typecheck exit 0。cancel/终态 delete、产品 API/host 恢复/task-bridge/jobs/S3 仍未做。
> **第一百九十一批（`fc2ce898b`）**：M11-B-3 C-4 S2 board cancel——`cancelBoardPlan` 产品 cancel 后按依赖逆序删除 queued/running 的 DSH 任务，依赖拒绝时回退 release；Hono/HttpApi 产品 cancel 路由对 board plan 走 adapter；`TaskPlan.interrupt/resume/cancel/disposeStep` 增加 board 单写守卫；stub plan-board 10 pass、真实 DSH 0.3/0.2.2 M11-B-3 各 4 pass（含真实 cancel），opencode typecheck exit 0。pause/resume/dispose board-aware、产品 API 读/SSE、host 恢复/task-bridge/jobs/S3 仍未做。
> **第一百九十二批（`32fed472c`）**：M11-B-3 C-4 S2 board pause/resume——新增 `interruptBoardPlan`/`resumeBoardPlan`，产品 requeue 后对 running 的 DSH 任务 release；Hono/HttpApi 产品 continue/pause 路由对 board plan 走 adapter；stub plan-board 11 pass、真实 DSH 0.3/0.2.2 M11-B-3 各 4 pass（含 interrupt/resume），opencode typecheck exit 0。disposeStep board-aware、产品 API 读/SSE、host 恢复/task-bridge/jobs/S3 仍未做。
> **第一百九十三批（`b750172d8`）**：M11-B-3 C-4 S2 board dispose——新增 `disposeBoardStep`：completed 用 operator attestation 完成 DSH 任务，pending 先 claim 再 complete；terminated/retry 保持 board pending；Hono/HttpApi 产品 dispose 路由对 board plan 走 adapter；stub plan-board 13 pass、真实 DSH 0.3/0.2.2 M11-B-3 各 4 pass（含 dispose completed），opencode typecheck exit 0。产品 API 读/SSE、host 恢复/task-bridge/jobs/S3 仍未做。
> **第一百九十四批（`cf3a0d90f`）**：M11-B-3 C-4 S2 task-bridge 路由——create 在 flag=write 时走 `createBoardPlan`，claim/complete/fail 对 board plan 走 `PlanBoard`；真实 DSH 通过 task-bridge 创建并驱动 board plan；真实 DSH 0.3/0.2.2 M11-B-3 各 5 pass，stub plan-board 13 pass、m8-b05-bridges 25 pass，opencode typecheck exit 0。产品 API 读/SSE、host 恢复（service 侧）、jobs/S3 仍未做。
> **第一百九十五批（`f7e798d32`）**：M11-B-3 C-4 S2 host recovery——`recoverInterruptedPlans` 跳过 `source=board` 的计划，避免第二写入与 board 任务滞留 in_progress；board-aware host recovery 留待 Phase 3（先确认 board live 再 release）。stub plan-board 14 pass、task-plan 35 pass，opencode typecheck exit 0。产品 API 读/SSE、board-aware host recovery、jobs/S3 仍未做。
> **第一百九十六批（`e3c743585`）**：M11-B-3 C-4 S2 board-aware host recovery——`PlanBoardPort.readTasks`、`recoverInterruptedBoardPlans`（仅 board live 时恢复；in_progress 先 release、pending 直接 requeue、completed/deleted 不猜测；冷 board deferred）、`lostRunningSteps`、`recoverInterruptedPlans` planIds 显式恢复；service sweep/onExit/start 接入；stub plan-board 16 pass、task-plan + repro-recovery 45 pass/5 skip、真实 DSH 0.3 M11-B-3 5 pass，opencode typecheck exit 0。产品 API 读/SSE、jobs/S3 仍未做。
> **第一百九十七批（`b65f65910`）**：M11-B-3 C-4 S2 board read merge——新增 `statusBoardPlan`/`readyBoardPlan`，DSH board 状态映射到产品 view，重算 blocked/counts，不写回产品 cache；`boardRead`/`boardStatus` 暴露；`octo_plan_status`/`octo_plan_ready` 与 task-bridge GET status/ready 走合并读取；真实 DSH 测试验证原生 board 写后 read view 可见；stub plan-board 19 pass、真实 DSH 0.3/0.2.2 M11-B-3 各 5 pass，opencode typecheck exit 0。产品 API（UI 读/SSE）、jobs/S3 仍未做。
> **第一百九十八批（`ea2b60991`）**：M11-B-3 C-4 S2 产品 API detail/list read merge——Hono/HttpApi plan detail 与 list 对 board plan 走 `statusBoardPlan`；detail 沿用 ownership 校验；legacy 保持；agent-tasks 服务端 24 pass、plan-board 19 pass、read-bridge 24 pass，opencode typecheck exit 0。产品 API SSE、jobs/S3 仍未做。
> **第一百九十九批（`f34ae459a`）**：M11-B-3 C-4 S2 board SSE 轮询——board plan 的 SSE 每 2s 读 `statusBoardPlan`，按 `boardPlanSignature` 变化发布 `updated`；Hono 走 AgentTaskEvents，HttpApi 合并 board poll stream；legacy 保持；plan-board 20 pass、agent-tasks 服务端 24 pass，opencode typecheck exit 0。board SSE 为轮询、未做真实 DSH SSE e2e；jobs/S3 仍未做。
> **第二百批（验证，被测 HEAD `653ad9346`）**：M11-B-6 当前 HEAD runtime 全量——0.3 与 0.2.2 均 **728 pass / 9 skip / 0 fail**（737 tests / 101 files；718.19s / 545.90s，exit 0）；M11-B-6 文档补 S2 证据与当前 HEAD 结果；M11-0-14 补当前 HEAD runtime 证据。server DSH/in-tree、packages/app 当前 HEAD 全量、G2 报告、jobs/S3 仍未完成。
> **第二百零一批（验证，docs HEAD `8e93357e9`；code HEAD `653ad9346`）**：M11-B-6 当前 HEAD server/app/desktop 全量与 typecheck——server DSH **312/1/10**、in-tree **317/1/5**、app **2098/278/3**（fail/errors 与上一轮相同，工作区含并发未提交 app 改动）、desktop **338/0**、app/opencode/desktop typecheck exit 0；server 失败均为已知类别。G2 报告、jobs/S3、M11-0-14 重打包/GUI/最终 SHA 仍未完成。
> **第二百零二批（`cabe32575`）**：M11-B-3 C-4 S2 jobs read/kill bridge——in-process `ctx.jobs` `GET /session/jobs/read`（readAt）与 `POST /session/jobs/kill`（kill），沿用 live Agent 闸门，冷会话读 `live:false`、kill `SESSION_NOT_LIVE`；JOB_* 错误映射 404/409/501；control/session-view 增加 jobRead/killJob；测试 m10-c4-s2 11 pass、S1+S2 35 pass、opencode typecheck exit 0。仍非完整 dispatch→jobs 迁移，S3/`octo_plan_*` 收敛未做。
> **第二百零三批（M11-A-3 准备）**：M11-A-3 保护清单与当前试合并冲突快照——`git merge-tree` 只读快照（HEAD `e3fbb7f76` vs dev `876429e37`）39 个冲突文件、`src/runtime` 0；保护清单逐项定位实现/测试；app 保护集合 159 pass/0 fail（20 files）、desktop 46 pass/0 fail（5 files）；当前 39 个冲突未解决、A-7 未授权。新增 `m11/M11-A-3_conflicts.md`。
> **第二百零四批（M11-A-3 工作树）**：在 `/tmp/octo-m11-a3`（本地分支 `exp/m11-a3-trial`）启动 `origin/dev` merge；已解决 2/39 冲突（`windows.ts` import 并集；`ipc.ts` 保留安全加固 list-directory/authorize 处理器与 dev 非冲突改动），37 个待解；merge in progress，未生成合并提交、未推送、未合入 dev；工作树测试待 merge 完成后重跑。
> **第二百零五批（M11-A-3 工作树）**：继续解决 SSE/全局状态与壳层冲突，累计 12/39（剩余 27）；服务端 SSE 采用 dev `EventReplay`/`Last-Event-ID`（保留本分支 pending 询问重播），CORS 按 D-TM-2 取并集；客户端保留 `resume`/alerts/SubmitReceipts，接入 dev `connected`/perf identity；壳层合并 schedule error/loading、memory entry、i18n 与 `sidebar.memory` 新 key；`event-buffer.ts` 退出生产路由但模块/测试暂留；merge 仍 in progress。
> **第二百零六批（M11-A-3 工作树）**：继续解决定时任务前端冲突，累计 15/39（剩余 24）；`schedule-content` 保留本分支 i18n/listError 并接入 dev `runningTaskIds`/`now`/`openTaskDialog`/运行中禁用语义/新会话跳转，新增 `schedule.runNow.onceDone`/`running` 与 `schedule.toast.running*` i18n；`schedule-history` 保留 i18n 并接入 `wrapLongLabels`；`use-schedule-sessions` 保留本分支 D-6 共享索引；merge 仍 in progress。
> **第二百零七批（M11-A-3 工作树）**：继续解决工具函数/perf/配置与递归索引，累计 22/39（剩余 17）；long-task 保留默认关门控 + dev stop；child-session-restore 保留 M10-D-5 段；perf-log 按 D-I4-1 采用 dev API 并补 `perfLogEnabled`/兼容 dispose/旧签名；config 采用 `artifact.recursive_limit`；artifact-shared 采用 5000，artifact 两后端使用 `recursiveLimit`；merge 仍 in progress。
> **第二百零八批（M11-A-3 工作树）**：继续解决 Insight/Make 页面与定时任务服务端，累计 29/39（剩余 10）；侧栏保留 schedule error/loading；Insight index 保留 i18n notify + dev 早退；Make index 保留 M10-D-5 并接入 dev 模型桥/分页；schedule.ts 保留 P1-39；worker 合并 DSH runtime 主路径 + legacy 默认模型解析；merge 仍 in progress。
> **第二百零九批（M11-A-3 工作树）**：继续解决 schedule-create-dialog 与测试，累计 32/39（剩余 7）；dialog 采用 dev 附件/目的地/时间校验/模型 ID 切分 + 保留本分支 i18n，新增 schedule.form.* key；测试保留本分支 language/zh 桩与 D-6 断言，接入 dev 时间校验/分页 harness；merge 仍 in progress。
> **第二百一十批（M11-A-3 工作树）**：剩余 7 个冲突全部解决（39/39）；`bun.lock` 重装、SDK 重新生成；生成本地 trial merge commit `0f9721858`（`exp/m11-a3-trial`，未推送/未合入 dev）；opencode/app/sdk typecheck exit 0；desktop typecheck 仍失败（clean worktree 项目引用/app 源路径解析）；schedule app 测试 5/5；全量测试、perf/SSE 测试适配、A-4/A-5/A-6 待做。
> **第二百一十一批（M11-A-3 trial merge 验证）**：追加 `e39a48aeb`（perf 测试注入 `octo-perf-log=1`，D-I4-1 两侧测试保留）；定向测试：schedule app 5/0、opencode worker/httpapi-bridge 39/0、SSE event-buffer/global-event-resume/event-replay 30/0、perf-log 38/0；opencode/app/sdk typecheck exit 0；desktop typecheck 仍失败（项目引用/声明消费问题，已回退 paths 试验）；全量测试与 A-4/A-5/A-6 待做。
> **第二百一十二批（M11-A-5）**：trial merge `e39a48aeb` app 全量 2459 pass/365 fail/3 errors（2824 tests/246 files）；dev 基线 2187/360/3（2547/207），main 基线 2098/278/3（2376/225）；相对 dev 多 5 个失败均对应 main 既有失败，无合并新增，另修 7 个 dev 基线失败；core typecheck exit 0；opencode/server/desktop/runtime 全量未跑；desktop typecheck 项目引用问题待处理。
> **第二百一十三批（M11-A-5）**：trial merge `e39a48aeb` 的 server/desktop/dev 功能测试：dev 功能测试 187/0；server in-tree 345/1/5（仅已知 UI fallback，无新增）；server DSH 337/1/13（main 既有 + 3 个 dev Studio 用例；DSH 下 Studio board 未建 SQLite session 行，in-tree 通过）；desktop 350/1（与 dev 同一 `refreshSidecarSkills` 失败）；runtime 0.3/0.2.2 全量未跑；A-5 未达成。
> **第二百一十四批（M11-A-5）**：runtime 0.3 全量 731/9/1（741 tests/101 files）；唯一失败为 B-10 测试被 dev model-status 的 `model.status.snapshot` 干扰，已过滤无关事件并定向通过（`844458da4`）；D-R165-1 Studio FK 按用户指示不做，3 个 dev Studio 用例归入豁免；runtime 0.2.2 全量进行中；A-5 未达成。
> **第二百一十五批（M11-A-5）**：runtime 0.2.2 全量 **732 pass / 9 skip / 0 fail**（741 tests/101 files，556.60s，exit 0）；runtime 0.3 在 B-10 测试修复后重跑中；其余全量与 desktop typecheck 待收口。
> **第二百一十六批（M11-A-5）**：runtime 0.3 修复后全量 **732 pass / 9 skip / 0 fail**（741 tests/101 files，662.41s，exit 0）；0.3/0.2.2 均比 main 基线多 4 个测试且全部通过；D-R165-1 Studio FK 豁免；剩余 desktop typecheck 与 A-4/A-6。
> **第二百一十七批（M11-A-4）**：新增 dev 功能/依赖账（M11-A-4_dev-features.md）；model-status 套件 **190/0**（13 files）；更新 UI_PARITY 处置（model-status/Memory/fork/Studio/个人助手/分享/递归索引/perf）；A-6 实机与隐私结论待做；trial 未合入 dev。
> **第二百一十八批（M11-B-6）**：新增 `STAGE_REPORT_G2.md`；**G2 NOT ACHIEVED**；证据（S1/S2、实例、jobs、全量 653ad9346）与剩余项（完整 dispatch→jobs、S3、octo_plan_* 收敛、AT-07 Dock/GUI、最终全量重跑）明确；不开始 M11-C。
> **第二百一十九批（M11-A-6）**：CDP 实机走查：模型状态圆点/Tooltip/刷新/SSE、Memory 新增/搜索、Design 会话与分享、资产入口、定时任务手动创建、Insight、Studio 画布、个人助手默认关闭均通过；fork/接续自、资产预览、Desktop 专项未执行；无 P0；R-153 更新为部分缓解；A-6 仍 WIP。
> **第二百二十批（M11-A-5）**：desktop typecheck 修复（trial `ae354b187`）：desktop tsconfig 将 `@opencode-ai/app`/`@/*` 映射到 app `.ts-dist` 声明并保留 project reference；opencode/app/sdk/core/desktop typecheck 全部 exit 0；A-5 剩余 A-4/A-6。
> **第二百二十一批（M11-A-5）**：A-5 回归补测 37/0（child-session-restore/message-order/preview-sandbox）；A-5 DoD 逐项完成：五包 typecheck、runtime 0.3/0.2.2、server DSH/in-tree、app/desktop 全量、dev 功能/SSE/perf/schedule、基线对比；**A-5 DONE**（已知/豁免失败逐条说明，无新增未豁免失败）；A-4/A-6 仍 WIP；A-7 未授权。
> **第二百二十二批（M11-B-3）**：jobs start/complete 桥（`POST /session/jobs/start`、`POST /session/jobs/complete`）与宿主 startJob/completeJob；prompt job 走 `sessionController.prompt`（requestId 幂等），host-owned job 由 complete 结算；S1+S2 38/0、opencode typecheck exit 0；**仍非完整 dispatch→jobs**：dispatch 仍用产品队列/幂等/消息收据，job ID 未入 dispatch 记录。
> **第二百二十三批（M11-B-3）**：jobs get/wait 桥（`GET /session/jobs/get`、`GET /session/jobs/wait`，wait 上限 25s）与宿主 job/waitJob；S1 的 jobs.list/get/readAt 读取面补齐；S1+S2 40/0、opencode typecheck exit 0；完整 dispatch→jobs 仍待。
> **第二百二十三批（补）**：登记 D-C4-5（dispatch→`ctx.jobs` 迁移语义：建议混合——job 执行 prompt，产品 dispatch 保留消息收据/幂等账本）；未裁决前不替换 dispatch 事实源；G2 仍未达成。
> **第二百二十四批（M11-A-4）**：mention/persist 70/0、renderer-media 13/0；递归索引由 server in-tree 345/1/5 覆盖；登记 D-A4-1（个人助手默认关、get-mac-address 仅启用时可达、perf 默认关）；**A-4 DONE**；A-6 仍 WIP，A-7 未授权。
> **第二百二十五批（M11-B-3）**：按 D-C4-5 建议实现混合 dispatch job 路径（flag `OCTO_DISPATCH_JOBS=1`，默认 off）：prompt job 通过 session log 回报 `accepted:<messageId>[:reused]`，宿主 `submitAutoContinueViaJob` 失败回退产品 submit；S1+S2 42/0、opencode typecheck exit 0；真实 DSH 0.3 `m8-dispatch-crash` 7/0 + `m10-receipt-crash` 5/0（flag=1）；默认切换待 0.2.2/全量验证；G2 仍未达成。
> **第二百二十六批（M11-B-3）**：混合 dispatch job 路径**默认开启**（`OCTO_DISPATCH_JOBS=0` 可关闭）；runtime 0.3 全量 **739/9/0**、0.2.2 全量 **739/9/0**（各 748 tests/101 files）；默认开启 `m8-dispatch-crash` 7/0；S1+S2 42/0、opencode typecheck exit 0；G2 仍未达成（剩余 task-plan 写路径、S3、octo_plan_* 收敛、AT-07 Dock、最终全量重跑）。
> **第二百二十七批（M11-B-6）**：code HEAD `e6577e176` clean HEAD 全量：runtime 0.3/0.2.2 各 739/9/0（混合 dispatch 路径）；server DSH 312/1/10、in-tree 317/1/5（主工作树；clean 316/1/6 缺本地 provider fixture）；app 2094/278/3（同 278 fail/3 errors）；desktop 338/0；typecheck exit 0；默认开启 m8 crash 7/0；G2 仍未达成（S2 剩余 task-plan 写路径/octo_plan_* 收敛、S3、AT-07 Dock、G2 签署）。
> **第二百二十八批（M11-B-5）**：AT-07 标题栏独立实例入口 `AgentInstancesEntry`（无 plan 显示真实实例树；`AgentTopology` 支持无 plan 渲染）；`agent-topology` 12/0、app typecheck exit 0、app 全量 2095/278/3（同 278 fail/3 errors，+1 pass）；plan Dock `hasDelegation` 仍受外部保护文件约束；真实 DSH GUI 走查待 M11-0-14；G2 仍未达成。
> **第二百二十九批（M11-B-3 验证）**：`OPENCODE_RUNTIME_TASK_BOARD=write` 下 runtime 0.3 全量 **735/9/4**（mapping 默认断言 + M2 委派 6c + B06 task bridge 2 条）；登记 D-C4-6，**board 默认仍 off，不切换**；M11-B-3 文档收口；G2 仍未达成。
> **第二百三十批（M11-B-3）**：dispatch 记录新增 `runtime_dispatch.job_id`（迁移 `20261220180000_runtime_dispatch_job`）；`Dispatch.job` 按 owner fence 记录执行 attempt 的 DSH job；混合 dispatch 在 `startJob` 返回后写入 job ID；m8-reliability 54/0、S1+S2 42/0、m8 crash exit 0、opencode typecheck exit 0；G2 仍未达成（S2 其余项）。
> **第二百三十一批（M11-B-3 验证）**：默认 job 路径下 `m10-receipt-crash` **5/0**；accepted recovery 按 D-C4-5 继续以 durable message receipt 为准（job ID 为执行句柄），不重做收据恢复语义；G2 仍未达成。
> **第二百三十二批（M11-B-4）**：S3 启动——删除 `task-plan.ts` 已无调用方的 `pendingPlans`；不删测试/不降断言；task-plan 35/0、opencode typecheck exit 0；其余 S3 清理与旧表/写入路径迁移未做；G2 仍未达成。
> **第二百三十三批（M11-B-3）**：DSH 任务板模式默认从 `off` 切换为 `write`（in-tree 强制 off；`OCTO_RUNTIME_TASK_BOARD=off` 保留 legacy 回退）；B06 legacy mapping 显式 pin off，M2 6c 改用 board-aware `interruptBoardPlan`；runtime 0.3 **740/9/0**（749 tests/101 files，729.22s）、0.2.2 **740/9/0**（579.47s）；server DSH **312/1/10**（同基线）；opencode typecheck exit 0；D-C4-6 切换记录；G2 仍未达成（task-plan/task-registry 写路径、octo_plan_* 收敛、S3 未完成）。
> **第二百三十三批（补）**：AT-30 状态更新：dispatch→jobs 混合默认开启、board 默认 write（D-C4-6）、S3 仅删除 `pendingPlans`；`task-plan`/`task-registry` 写路径与 `octo_plan_*` 逐步下线未做，AT-30 仍未达成。
> **第二百三十四批（M11-B-4）**：S3 导出扫描——`src/runtime` 顶层导出中除已删 `pendingPlans` 外无新的无调用方编排导出；`session-view` bridge 包装按 S1/S2 宿主 API 保留，`toContentBlocks` 暂留待评估；S3 仍 WIP（旧表/写入路径迁移未做）。
> **第二百三十五批（M11-0-14）**：最新 HEAD `8c3e2d1d9` 记录——runtime 0.3/0.2.2 各 740/9/0、server DSH 312/1/10、app 2095/278/3、desktop 338/0、typecheck 0；重打包/GUI 全路径/C-1 四入口/最终 SHA 仍待补；M11-0-14 未完成。
> **第二百三十六批（M11-B-5）**：AT-07 标题栏入口拆出 `AgentInstancesEntryView`（接受 `instances` override）；新增 `agent-instances-entry.test.tsx`：有 4 个实例时显示计数与无 plan 实例树，无实例隐藏；定向 14/0、app typecheck 0；app 全量主工作树 2101/278/3（同 278 fail/3 errors）；真实 DSH GUI 走查与 Make Dock 仍待。
> **第二百三十七批（M11-A-6）**：trial app CDP 实机走查——Design「接续自」通过（点击“在新对话中继续”创建新会话「分支·mock」并显示接续自引用）；本地斜杠 `/preview` 打开；全局命令面板/fork UI 仍未打开；资产预览与 Desktop 专项未执行；A-6 仍 WIP。
> **第二百三十八批（M11-A-6 核对）**：make 页「在新对话中继续」源码即 fork 分支（`handleBranchToMessage` 调 `sdk.client.session.fork`），故 fork/接续自可触达 UI 已通过；通用 `useSessionCommands`/DialogFork 在 trial app 中没有调用点（`/make/:id` 不消费），命令面板 headless 未打开；资产预览与 Desktop 专项仍未执行。
> **第二百三十九批（M11-B-5）**：AT-07 真实 DSH GUI 走查（clean G2 app + DSH 0.3 backend + mock provider）——标题栏 `Agents 4`、四节点无 plan 实例树；修复 SyncProvider 外崩溃（optionalSync + 回归测试）、入口不刷新（2s 轮询）、app `instanceID`/backend `id` 契约（改用 `id`）；entry 3/0、topology 12/0、定向 15/0；app typecheck 0；app 全量 2102/278/3（同 278 fail/3 errors）；G2 仍未达成。
> **第二百四十批（M11-0-8）**：C-1 四入口 GUI 走查——`/make` 与 `/insight` 的会话信息弹窗、Usage/Outline/Changes 页签及 Markdown/ZIP 导出可达；实际下载 Markdown 1346 B 与 log ZIP 17772 B；Usage/Outline 因 DSH 不提供 `sessionStats`/`turnOutline` projection 显示真实空态；`Session.Event.Diff` 实时刷新仍未接入。
> **第二百四十一批（M11-0-6）**：D12 终端面板 GUI 部分走查（clean G2 app + DSH backend）——`Toggle terminal` 打开 `Terminal 1` 面板与 `Terminal input`，输入命令无可见输出；AT-25 未通过，待 in-tree/打包后 Electron 实机复验；不宣称 D12 GUI 完成。
> **第二百四十二批（M11-0-7）**：英文界面泄漏修复——make 文件管理页签、insight 文件管理面板标题、studio 画布标签改走 `fileManager.title`；voice 听写 tooltip/aria 改走新增 `voice.dictation`/`voice.stopDictation`；at23 9/0 + voice 14/0；app typecheck 0；app full 2102/278/3（同已知）；GUI `/make` 显示 `File manager` 与 `Dictation`；`make/index.tsx` 输入占位仍中文（外部在飞受保护文件），AT-26 仍未达成。
> **第二百四十三批（M11-0-6）**：D12 终端 CORS 修复——两套 CORS 栈 allowHeaders 补 `x-opencode-ticket`（origin 白名单不变、无 `*`）；`httpapi-cors` + `httpapi-listen` + `pty/ticket` 15/0；opencode typecheck 0；clean G2 app + DSH 0.3 下 AT-25 GUI 通过：shell 命令输出、新建/关闭、拖拽排序、尺寸拖拽、WebSocket 断线重连；打包后 Electron 复验仍待 M11-0-14。
> **第二百四十四批（M11-0-14）**：CORS 修复后 server 全量复验（code `409c02a2d`）——DSH 0.3 **312/1/10**（323 tests/54 files，86.75s）、in-tree **317/1/5**（323 tests/54 files，76.50s）；失败仍为已知 5 UI fallback + Studio board + 4 preset drift（DSH）/5 UI fallback（in-tree）；CORS 定向 15/0；opencode typecheck 0；无新增失败；M11-0-14 仍待重打包/最终 GUI/最终 SHA。
> **第二百四十五批（M11-0-7 / M11-0-6）**：Insight 英文泄漏修复（code `0d30049f3`）——工具标题改 app i18n、输入占位 `insight.composer.placeholder`、result-viewer 文件管理页签 `fileManager.title`；at23 9/0、app typecheck 0、app full 2102/278/3（同已知）；GUI `/insight` 显示 `File manager` 与 `Describe your needs...`，无 `文件管理`/`请描述您的需求`/`子任务分析`（UI 消息「展开」仍中文）。`/insight` 终端按钮与 shell 命令通过（`terminal-insight.png`）；headless Ctrl+Backquote 快捷键未打开，桌面菜单/真实键盘待复验。
> **第二百四十六批（M11-0-7）**：UI 包消息/代码展开收起 i18n（code `4cb77353a`）——CollapsibleBubble 用 `ui.message.expand`/`collapse`，markdown 代码块用新增 `ui.markdown.expandCode`/`collapseCode`；UI tests 37/0、markdown 13/0、at23 9/0；UI/app typecheck 0；app full 2102/278/3（同已知）；GUI `/insight` 正文无 `展开`/`收起`，显示 `Expand message`；`make/index.tsx` 占位仍中文（外部受保护文件），AT-26 仍未达成。
> **第二百四十七批（M11-0-7）**：UI reasoning 标题 i18n（code `48d556617`）——`深度思考/已深度思考/用时` 改走 `ui.messagePart.reasoning.thinking/thought/duration`；UI 37/0、at23 9/0；UI/app typecheck 0；app full 2102/278/3（同已知）；UI 组件扫描剩余中文仅注释/SVG id；当前 GUI 会话未出现 reasoning part；`make/index.tsx` 占位仍中文，AT-26 仍未达成。
> **第二百四十八批（M11-B-5 / AT-07）**：GUI 重启层级复验——clean G2 app + DSH 0.3 backend；实时会话（Agents 4、四节点）后停止/重启 backend，重载 app；标题栏仍 `Agents 4`，四节点父子层级/preset/会话 ID 保留；冷实例状态按口径 `Unknown · 0 steps`；证据 `evidence/b5/at07-restart.png`；重启后 resume 子会话仍未验证；`starting/recovering/lost` 与 plan Dock 条件仍待。
> **第二百四十九批（M11-0-14）**：D-SEC-2 server auth 复验（产品代码 `48d556617`）——clean G2 backend + DSH 0.3，`OPENCODE_SERVER_PASSWORD` 设置；`/config` 无凭据/错凭据 401、正确 Basic 200；`/session` 无凭据 401、正确 Basic 200 并返回会话列表；Desktop per-launch 密码/renderer 连接、D-SEC-1① 受影响面 B/C/F/H 仍待打包后 Electron 复验；证据 `evidence/m11-0-14/dsec2-auth-401-200.txt`。
> **第二百五十批（M11-0-14 / AT-13）**：模型切换 GUI 复验（产品代码 `48d556617`）——clean G2 app + DSH 0.3；临时配置增加第二个模型，`/provider` 返回两个模型；composer 模型选择器 → 模型子菜单同时显示 `AT07 Model`/`AT07 Model 2`，选择后者后按钮与子菜单当前值均为 `AT07 Model 2`；未发送新 turn，soak 未执行；证据 `evidence/m11-0-14/at13-model-switch.png`；测试配置已恢复。
> **第二百五十一批（M11-0-14 / AT-13）**：下一轮模型实际使用尝试（产品代码 `48d556617`）——临时第二模型 + 双模型 mock provider；backend `/provider` 返回两个模型；GUI 选择 `AT07 Model 2` 后发送 `at13-model-2-probe`，出现 `Submission unconfirmed, reconciling automatically…`，15 秒无新回复；prompt 消失；判断为 clean DSH agent/model bridge 未接受临时第二模型（测试夹具限制，不据此判定产品缺陷）；AT-13 UI 切换已验证、下一轮实际使用未证实；测试配置/mock 已恢复；证据 `evidence/m11-0-14/at13-model-turn-unconfirmed.png`。
> **第二百五十二批（M11-B-3）**：TaskRegistry 状态写单写守卫（code `07272aa64`）——`withBoardWrite` 移到共享 `task-board-write.ts`；`TaskRegistry.update` 对 board-backed plan/step 的 status 写入在守卫外拒绝（错误含 `board-backed`），adapter 的 payload 元数据仍可写；plan-board+task-plan **55/0**；in-tree runtime 全量 **574 pass / 240 skip / 0 fail**；真实 DSH 0.3/0.2.2 `M11-B-3` 各 **5/0**；opencode typecheck 0；字面只读索引/no-step-row、overlay 清理与 S3 仍未做。
> **第二百五十三批（M11-E-4）**：未执行/BLOCKED 清单建立——S2 字面只读/no-step-row 与 S3 **未执行**；AT-07 E-1 `starting` **BLOCKED**（DSH 0.3 无可靠信号；254/255 后 `lost`/`recovering` 已映射）；plan Dock 与 AT-26 make 占位 **BLOCKED**（外部受保护文件）；A-6 资产预览 **BLOCKED**（无产品资产/账号）、Desktop **未执行**；M11-0-14 重打包/最终 GUI/最终 SHA、D-SEC-2 Desktop、AT-13 下一轮/soak **未执行**；M11-C **BLOCKED**（G2 闸门）；G2 仍 **NOT ACHIEVED**。
> **第二百五十四批（M11-B-5 / E-1）**：`lost` 映射（code `cbd586b57`）——产品计划运行步骤 owner 进程退出（`ownerAlive=false`）时，仅将该步骤实际 worker session 的 Agent Instance 标为 `lost`；计划 owner 不误标；无计划会话仍按 DSH 证据 unknown；B-5 单测 13/0、in-tree runtime 575/240/0、真实 DSH 0.3/0.2.2 B-5 集成各 2/0、opencode typecheck 0；`starting` 仍无可靠证据（`recovering` 在 255 批映射）、未宣称 E-1 全状态完成。
> **第二百五十五批（M11-B-5 / E-1）**：`recovering` 映射（code `41fb1bcc7`）——产品计划步骤 `recovering`/`queued_after_interruption` 将实际 worker session 标 `planRecovering`；`lost` 优先，DSH live/terminal 证据优先；计划 owner 不误标；B-5 单测 13/0、in-tree runtime 575/240/0、真实 DSH 0.3/0.2.2 B-5 集成各 2/0、service B-5 各 1/0、typecheck 0；`starting` 仍无可靠证据、未宣称 E-1 全状态完成。
> **第二百五十六批（M11-B-6 / G2）**：当前 code HEAD `41fb1bcc7` 完整全量复验——runtime 0.3/0.2.2 各 **741/9/0**（750 tests/101 files；702.43s/520.46s）；server DSH **312/1/10**、in-tree **317/1/5**；app **2102/278/3**；desktop **338/0**；typecheck（opencode/app/ui/desktop）均 0；已知失败类别与基线相同，无新增；runtime 全量不全局设置 `OPENCODE_RUNTIME_DSH_BIN`（集成测试自设，避免 routes.test 未配置用例环境泄漏）；证据 `evidence/m11-b6/full-matrix-41fb1bcc7.txt`；**G2 仍 NOT ACHIEVED**（S2/S3、plan Dock 残余、最终代码全量、签署未做）。
> **第二百五十七批（M11-B-5 / E-1）**：`starting` 映射（code `dd6fcc542`）——live、非 seeded、有 parent catalog、且无 running/queued/currentTurn/currentStep/lastTurnEnd/timing 证据的 subagent 标 `starting`；root/seeded/turn-bearing/cold 不标；B-5 单测 14/0、in-tree runtime 576/240/0、真实 DSH 0.3/0.2.2 B-5 集成各 2/0、service B-5 各 1/0、typecheck 0；真实 DSH 启动瞬态未单独观察；完整全量测于 41fb1bcc7，最终代码需重跑。
> **第二百五十八批（M11-B-6 / G2）**：当前 code HEAD `dd6fcc542` 完整全量——runtime 0.3/0.2.2 各 **742/9/0**（751 tests/101 files；697.45s/524.06s）；server DSH **311/1/11**（已知 10 条 + 1 条 JSON parity 隔离 flake；隔离复跑 2/0）、in-tree **317/1/5**；app **2102/278/3**；desktop **338/0**；typecheck（opencode/app/ui/desktop）0；证据 `evidence/m11-b6/full-matrix-dd6fcc542.txt`；**G2 仍 NOT ACHIEVED**（S2/S3、plan Dock 残余、签署未做）。
> **第二百五十九批（M11-E-3 / 风险）**：登记 R-167——server DSH 全量 `HttpApi JSON parity` 隔离 flake（期望 2 会话、收到 4；隔离复跑 2/0；in-tree 317/1/5 无此失败；疑似测试并行/会话状态泄漏，未指向产品代码路径）；G2 最终矩阵记录该风险；未降低断言。
> **第二百六十批（M11-B-3/4 / D-C4-7）**：S2/S3 收口——按 D-C4-7 接受带 `withBoardWrite` 守卫的 overlay/cache 口径：DSH 任务板为 task/step 状态唯一权威，直接产品状态写被拒绝；字面 no-step-row/物理 overlay 表拆分后置为 G2 后优化；S3 无其他死编排、保留表 overlay/read-model、无需表迁移；G2 剩余 plan Dock 残余、R-167 隔离 flake、签署；M11-C 仍被 G2 闸门阻塞。
> **第二百六十一批（M11-B-6 / G2 签署）**：G2 **ACHIEVED**——按 D-C4-7 收口 S2/S3；AT-07 由标题栏/AgentTopology/重启层级证据满足；当前代码 `dd6fcc542` 完整全量（runtime 742/9/0、server DSH 311/1/11 含 R-167 隔离 flake、in-tree 317/1/5、app 2102/278/3、desktop 338/0、typecheck 0）；残余 plan Dock `hasDelegation` BLOCKED（受保护文件）、R-167 测试隔离 flake 开放；M11-C 尚未开始（G2 闸门解除）；M11-0-14/AT-26/A-6 仍未完成。
> **第二百六十二批（M11-C-2 / Inspector 后端首片）**：代码 `fd2bf5ff1`；新增 Hono/Effect 两栈 `GET /experimental/runtime/session/:sessionID/trace?fromSeq&limit`，返回真实 DSH 事件页（`events`/`eventState`/`nextFromSeq`/`hasMore`）与后端 `messages` 视图；支持产品/DSH session ID、503/404/501；真实 DSH 0.3/0.2.2 trace 测试各 1/0（22 expect），完整 gate 14/0、S1 26/0、runtime 全量 0.3/0.2.2 各 743/9/0、opencode typecheck 0；M11-C-2 仍 WIP（Inspector UI/Turn/Tool/Attempt/AT-09 未做）；其余 M11-C 未执行。
> **第二百六十三批（M11-C-2 / trace 结构化）**：代码 `c6d4d62fe`；新增 `trace-view.ts`，从真实 DSH `turn/start`/`step/start`/`assistant/message`/`tool/call`/`tool/result` 构建 `trace.turns`（steps/assistantSeqs/toolCallIds）与 `trace.toolCalls`；orphan result 保留空调用头、未知事件不伪造 Attempt；单测 3/0、真实 DSH 0.3/0.2.2 trace 各 1/0（30 expect）、gate 14/0、S1 26/0、typecheck 0；Attempt/Checkpoint/Evidence、Inspector UI、AT-09 未做；runtime 全量未重跑。
> **第二百六十四批（M11-C-2 / Inspector UI 首片）**：代码 `bdb9a0508`；titlebar Agent 拓扑节点在真实 traceFor 可用时显示「查看」，`AgentInspector` 展示身份/状态、turn/step、tool call（参数/输出/错误）与后端 messages；加载/错误/空态不伪造；app typecheck 0、entry+inspector 6/0、topology 12/0、i18n 11/0、app 全量 2105/278/3（2383 tests/227 files；已知 278 fail/3 errors 不变，+3 pass）；M11-C-2 仍 WIP（Attempt/Checkpoint/Evidence、当前目标/等待原因、AT-09、四视图未做）。
> **第二百六十五批（M11-C-2 / Inspector 元数据）**：代码 `bcb1da4f6`；Inspector 增加 provider/model、当前目标、当前任务、当前步骤、等待原因（waiting_tool/waiting_agent/waiting_approval）；未知值保持未知；app typecheck 0、entry+inspector 6/0（35 expect）、i18n 11/0（675 expect）、app 全量 2105/278/3（2383 tests/227 files，9800 expect；已知 278 fail/3 errors 不变）；M11-C-2 仍 WIP（Checkpoint/Evidence/Attempt、AT-09、四视图未做）。
> **第二百六十六批（M11-C-2 / Inspector 计划段）**：代码 `b2e385cef`；`RuntimeComposition.agentTasks` 读取 `/agent-tasks`，Inspector 按 `workerSessionID`/`runtimeInstanceID` 匹配计划步骤并展示 attempts/max、lastError、verification、evidence/evidenceId、checkpoints；无匹配步骤显式空态；app typecheck 0、entry+inspector 6/0（41 expect）、i18n 11/0（719 expect）、app 全量 2105/278/3（2383 tests/227 files，9850 expect；已知 278 fail/3 errors 不变）；M11-C-2 仍 WIP（每次 Attempt 历史、AT-09、四视图未做）。
> **第二百六十七批（M11-C-2 / DSH 每次 attempt）**：代码 `f1efc500f`；trace step 的 `attempts` 从每个真实 `assistant/message` 记录 `{seq, usage}`；Inspector 在 step 下逐个展示；未知事件不生成 attempt；opencode typecheck 0、trace-view 3/0、真实 DSH 0.3/0.2.2 trace 各 1/0（31 expect）、app typecheck 0、entry+inspector 6/0（43 expect）、i18n 11/0（727 expect）、app 全量 2105/278/3（2383 tests/227 files，9860 expect；已知 278 fail/3 errors 不变）；M11-C-2 仍 WIP（产品计划逐次 attempt 历史、AT-09、四视图未做）。
> **第二百六十八批（M11-C-3 / 时间线首片）**：代码 `f95492077`；`AgentTimeline` 展示真实 DSH 事件（type/seq/time/data 摘要），按 type 筛选；titlebar 工作台加入 Inspector/Timeline 双 tab 并保留选中实例；加载/错误/空态不合成事件；app typecheck 0、timeline+entry+inspector 8/0（58 expect）、i18n 11/0（759 expect）、app 全量 2107/278/3（2385 tests/228 files，9907 expect；已知 278 fail/3 errors 不变）；M11-C-3/C-4 仍 WIP（产品计划事件、Agent/步骤筛选、cursor/重连、完整四视图、AT-09 未做）。
> **第二百六十九批（M11-C-3 / 筛选与 cursor）**：代码 `d82e7d6c8`；时间线支持按事件 type 与真实 `turn:step` 筛选；按 `nextFromSeq` 加载更多并追加真实事件，加载中禁用、失败显示错误；app typecheck 0、timeline+entry 7/0（43 expect）、i18n 11/0（775 expect）、app 全量 2108/278/3（2386 tests/228 files，9931 expect；已知 278 fail/3 errors 不变）；M11-C-3 仍 WIP（产品计划事件、显式跨 Agent 选择器、断线重连、完整四视图、AT-09 未做）。
> **第二百七十批（M11-C-1 / DAG 首片）**：代码 `3937d32fb`；`AgentDag` 展示计划步骤节点与真实 `dependsOn` 边，显示 blocked/lost/lastError、dependents（影响范围），并按 `workerSessionID`/`runtimeInstanceID` 跳转到对应 Agent 实例；titlebar 工作台加入 DAG tab；app typecheck 0、DAG+entry 6/0（38 expect）、i18n 11/0（811 expect）、app 全量 2110/278/3（2388 tests/229 files，9977 expect；已知 278 fail/3 errors 不变）；M11-C-1/C-4 仍 WIP（虚拟化、泳道、关键路径、失败影响可视化、Deliverables 完整四视图、AT-09 未做）。
> **第二百七十一批（M11-C-5 / 交付验收首片）**：代码 `4b766469c`；`AgentDeliverables` 展示计划步骤 result、验收结论、evidence/evidenceId、approver 与 lastError；无结果/无计划显式空态；titlebar 加入 Deliverables tab；app typecheck 0、deliverables+entry 6/0（40 expect）、i18n 11/0（835 expect）、app 全量 2112/278/3（2390 tests/230 files，10012 expect；已知 278 fail/3 errors 不变）；M11-C-5/C-4 仍 WIP（文件/原型/版本交付物、自动 UI 验收、签收流程、合并入口、完整四视图、AT-09/AT-10 未做）。
> **第二百七十二批（M11-C-6 / 用量首片）**：代码 `583871be7`；`RuntimeComposition.usage` 读取真实 `/usage`，`AgentUsage` 展示 Input/Output/Cache read/Cache write、turns/steps/LLM/工具/TTFT/decode；Reasoning/Cost 显示未知不推算；titlebar 加入 Usage tab；app typecheck 0、usage+entry 6/0（53 expect）、i18n 11/0（903 expect）、app 全量 2114/278/3（2392 tests/231 files，10101 expect；已知 278 fail/3 errors 不变）；M11-C-6/C-4 仍 WIP（Goal 汇总、成功/重试/验收率、全局任务中心、完整四视图、AT-11 未做）。
> **第二百七十三批（M11-C-6 / usage DSH id 修复）**：代码 `e8d3ee8dc`；`/usage` 与 projection 路由解析 DSH session id，app 的 usage 读取从 productSessionID 改为 DSH id，避免真实会话 404；新增真实 `/usage` 两栈测试 0.3/0.2.2 各 1/0（10 expect）、完整 gate 15/0（205 expect）；app typecheck 0、usage+entry 6/0（54 expect）、i18n 11/0（903 expect）、app 全量 2114/278/3（2392 tests/231 files，10102 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP。
> **第二百七十四批（M11-C-6 / 家族用量聚合）**：代码 `079acf850`；家族每个实例读取 usage/stats，按 Goal 与 Agent 分组汇总 token 与耗时；任一成员缺失时合计显示未知；app typecheck 0、usage+entry 7/0（61 expect）、i18n 11/0（927 expect）、app 全量 2115/278/3（2393 tests/231 files，10133 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（成功/重试/验收率、Cost/Reasoning、全局任务中心、AT-11 未做）。
> **第二百七十五批（M11-C-7 / 真实 DSH GUI 部分走查）**：代码 `2372442f4`；真实 DSH 0.3 + AT-07 mock provider 走查 titlebar 工作台：4 Agent 家族 Inspector/Timeline/Usage 正常，计划会话通过 `octo_plan_create` 显示 DAG 节点/边与 Deliverables；发现 `/agent-tasks` 未传 workspace directory 导致非 server cwd 计划为空，已由根实例 cwd 传入修复；app typecheck 0、entry+DAG+deliverables 8/0（53 expect）、app 全量 2115/278/3（2393 tests/231 files，10133 expect；已知 278 fail/3 errors 不变）；C-7 仍 WIP（AT-09/10/11 完整路径、文件交付物、全局任务中心、性能/跨项目重启未做）。
> **第二百七十六批（M11-C-6 / 任务验收汇总）**：代码 `7ca7e65e2`；从真实计划统计 succeeded/failed、步骤重试、计划 acceptance（accepted/decided）、步骤验证通过率（passed/verified），无决定时显示未知；Usage tab 增加任务/验收段；app typecheck 0、usage+entry 8/0（68 expect）、i18n 11/0（959 expect）、app 全量 2116/278/3（2394 tests/231 files，10172 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（启动/运行/等待拆分、模型切换追溯、Cost/Reasoning、全局任务中心、AT-11 未做）。
> **第二百七十七批（M11-C-6 / 项目任务中心首片）**：代码 `350e00ad5`；titlebar 新增项目任务入口，读取真实 `/agent-tasks`（带 workspace directory），支持搜索、acceptance 筛选、最新/失败最多/待处理优先排序，汇总任务数/待验收/失败步骤/阻塞步骤，计划行显示 acceptance 与状态计数；app typecheck 0、global task 3/0（16 expect）、i18n 11/0（1019 expect）、app 全量 2119/278/3（2397 tests/232 files，10248 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（全局 Goal 总览/历史/批量、启动运行等待拆分、Cost/Reasoning、AT-11 未做；项目任务入口未做 GUI 走查）。
> **第二百七十八批（M11-C-6 / 项目任务中心 GUI 走查）**：代码 `350e00ad5`；真实 DSH 计划会话走查 titlebar Project tasks：显示 AT07 delivery plan、Tasks 1/Pending acceptance 1、失败/阻塞汇总；搜索不存在标题显示 no-match，搜索 AT07 恢复；acceptance 筛选与排序控件可见；组件测试/app 全量维持上一批（global task 3/0、i18n 11/0、app 2119/278/3）；H-2 仍 WIP（全局 Goal 总览/历史/批量/跨项目重启/AT-11 未做）。
> **第二百七十九批（M11-C / DAG 联动与交付文件）**：代码 `b88f99fc7`；DAG 步骤 Inspect 选中真实 Agent 并切换 Inspector tab；Deliverables 将 `step.result.files` 字符串路径列为交付文件；app typecheck 0、entry+DAG+deliverables 8/0（57 expect）、app 全量 2119/278/3（2397 tests/232 files，10252 expect；已知 278 fail/3 errors 不变）；M11-C-1/C-2/C-5 仍 WIP（AT-09/AT-10 完整路径、文件版本/下载/原型、签收等未做）。
> **第二百八十批（M11-C-6 / Inspector 模型请求追溯）**：代码 `d1f1dddaa`；Inspector 读取真实 `request/header` 事件，按 seq 列出 provider/model；相邻 provider/model 变化标记「切换」；缺失显示未知；app typecheck 0、inspector+entry 6/0（66 expect）、i18n 11/0（1027 expect）、app 全量 2119/278/3（2397 tests/232 files，10264 expect；已知 278 fail/3 errors 不变）；M11-C-2/C-6 仍 WIP（产品计划逐次 attempt 历史、重试/恢复完整追溯、AT-09/AT-11、完整四视图未做）。
> **第二百八十一批（M11-C-6 / 项目任务中心历史范围）**：代码 `7e1b7722d`；项目任务中心增加 all/active/history 范围（按真实 acceptance 与 cancelled phase 过滤），汇总随范围变化，与搜索/acceptance 筛选/排序组合；app typecheck 0、global task 3/0（19 expect）、i18n 11/0（1043 expect）、app 全量 2119/278/3（2397 tests/232 files，10283 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（批量操作、全局 Goal 总览、跨项目/重启、AT-11 未做）。
> **第二百八十二批（M11-C / 完成计划 GUI 与 tab 滚动）**：代码 `b4f252058`；真实 DSH 0.3 + mock provider 驱动完成计划（verify:false）：acceptance accepted、3/3 succeeded、Deliverables 显示 dist/research.md、dist/build.md、dist/review.md、Usage Tasks 显示 Plans 1/Succeeded 3/Acceptance 1/1/100%/Verified 0/0；469px 窗口下 Usage Tasks 被折叠，新增 50vh tab 内容滚动容器并移除 Inspector 内层 max-height，复测 Tasks 可达；app typecheck 0、inspector+entry 6/0（67 expect）、app 全量 2119/278/3（2397 tests/232 files，10284 expect；已知 278 fail/3 errors 不变）；M11-C-5/C-6/C-7 仍 WIP（verify verdict/人工签收、全局 Goal/批量、AT-09/10/11 完整路径未做）。
> **第二百八十三批（M11-C-5 / 成功步骤人工签收）**：代码 `99f2e1daa`；RuntimeComposition 支持 POST，新增 approveTaskStep；Deliverables 对 succeeded 且无 verification 的步骤显示签收按钮，签收中禁用、失败显示错误，成功后重新读取真实计划；app typecheck 0、deliverables+entry 6/0（51 expect）、i18n 11/0（1055 expect）、app 全量 2119/278/3（2397 tests/232 files，10298 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（GUI 签收、文件版本/下载/原型、自动 UI 验收/AT-10 未做）。
> **第二百八十四批（M11-C-5 / 人工签收 GUI 走查）**：代码 `99f2e1daa`；真实 DSH 完成计划会话走查 Deliverables：初始 3 个签收按钮；点击 Research 后 POST approve 成功，重新读取计划显示 Acceptance passed · manual / Signed off in workbench / Signed by local-operator:blue-zone-mac，按钮数 3→2，无错误；本轮未改代码（组件测试/app 全量维持上一批：deliverables+entry 6/0、i18n 11/0、app 2119/278/3）；M11-C-5 仍 WIP（签收表单/版本隔离、文件版本/下载/原型、自动 UI 验收/AT-10 未做）。
> **第二百八十五批（M11-C-5 / 签收表单）**：代码 `3304f59c8`；签收改为内联表单，填写说明后可确认签收（passed:true）或驳回（passed:false），POST 带 workspace directory，成功重新读取计划，签收中禁用、失败显示错误；app typecheck 0、deliverables+entry 6/0（55 expect）、i18n 11/0（1067 expect）、app 全量 2119/278/3（2397 tests/232 files，10314 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（表单/驳回 GUI、版本隔离、自动 UI 验收/AT-10 未做）。
> **第二百八十六批（M11-C-5 / 签收表单 GUI 走查）**：代码 `3304f59c8`；真实 DSH 完成计划会话走查：Build 填写 `build sign-off note` 后 Confirm -> Acceptance passed · manual，按钮 2→1；Review 填写 `review rejected` 后 Reject -> Acceptance failed · manual，按钮 1→0，无错误；plan acceptance 因 verify:false 保持 accepted；本轮未改代码（组件测试/app 全量维持上一批：deliverables+entry 6/0、i18n 11/0、app 2119/278/3）；M11-C-5 仍 WIP（版本隔离、文件版本/下载/原型、自动 UI 验收/AT-10 未做）。
> **第二百八十七批（M11-C-6 / 项目任务中心批量暂停取消）**：代码 `d319815e7`；项目任务中心增加计划勾选与已选计数，Pause/Cancel 调用真实 POST `/agent-tasks/:planId/pause|cancel`（带 workspace directory）；执行中禁用，成功后清空选择并刷新，失败显示错误；app typecheck 0、global task 4/0（25 expect）、i18n 11/0（1087 expect）、app 全量 2120/278/3（2398 tests/232 files，10340 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（GUI 批量走查、全局 Goal 总览、跨项目/重启、AT-11 未做）。
> **第二百八十八批（M11-C-6 / 批量暂停取消 GUI 走查）**：代码 `d319815e7`；真实 DSH 计划走查 Project tasks：选中 AT07 delivery plan 点 Pause，选中数归零/无错误，服务端 phase=paused；选中 AT07 completed plan 点 Cancel，选中数归零/无错误，服务端 acceptance=cancelled、phase=cancelled；本轮未改代码（组件测试/app 全量维持上一批：global task 4/0、i18n 11/0、app 2120/278/3）；M11-C-6 仍 WIP（全局 Goal 总览、跨项目/重启、AT-11 未做）。
> **第二百八十九批（M11-C-6 / 启动运行等待耗时拆）**：代码 `6a970d7c1`；Usage 使用真实实例 startedAt/finishedAt 与首 trace 事件：startup=实例→首事件、run=sessionStats LLM+工具、wait=实例墙钟-startup-run；缺少任一输入显示未知；app typecheck 0、usage+entry 9/0（76 expect）、i18n 11/0（1103 expect）、app 全量 2121/278/3（2399 tests/232 files，10360 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（GUI 走查、重试/恢复完整追溯、Cost/Reasoning、全局 Goal/跨项目重启、AT-11 未做）。
> **第二百九十批（M11-C-6 / Inspector 恢复与状态证据）**：代码 `52e2a557d`；Inspector 计划段显示 phase/recoveryEpoch/autoContinue/waiting/blocked，步骤显示真实 state/resumeBlocked/effectOutcome；app typecheck 0、inspector+entry 6/0（75 expect）、i18n 11/0（1135 expect）、app 全量 2121/278/3（2399 tests/232 files，10400 expect；已知 278 fail/3 errors 不变）；M11-C-2/C-6 仍 WIP（产品计划逐次 attempt 历史、Cost/Reasoning、全局 Goal/跨项目重启、AT-11 未做；恢复字段未做 GUI 走查）。
> **第二百九十一批（M11-C-3 / 时间戳产品计划事件）**：代码 `f48fb6162`；从真实计划读取带时间戳 milestone/step checkpoint/step claim，Timeline 新增 Product events 区按时间展示；无真实时间戳的事件不合成；app typecheck 0、timeline+entry 8/0（61 expect）、i18n 11/0（1151 expect）、app 全量 2122/278/3（2400 tests/232 files，10422 expect；已知 278 fail/3 errors 不变）；M11-C-3 仍 WIP（无时间戳计划事件/重连/完整四视图/AT-09 未做）。
> **第二百九十二批（M11-C-3 / Timeline cursor 轮询）**：代码 `d8302f245`；Timeline tab 可见且面板打开时每 2s 从真实 `nextFromSeq` 读取；成功推进 cursor，新增事件按 seq 去重，失败保持 cursor 下轮重试；load-more 与轮询互斥；app typecheck 0、timeline+entry 9/0（64 expect）、app 全量 2123/278/3（2401 tests/232 files，10425 expect；已知 278 fail/3 errors 不变）；M11-C-3 仍 WIP（轮询不是 SSE/Last-Event-ID，无时间戳计划事件/显式跨 Agent/完整四视图/AT-09 未做）。
> **第二百九十三批（M11-C-1 / DAG 关键路径）**：代码 `8a4e99371`；按真实 `spec.dependsOn` 计算依赖深度与后继高度，最长链步骤标记 critical 并显示路径长度；并行/独立步骤不标记；app typecheck 0、dag 2/0（14 expect）、i18n 11/0（1159 expect）、app 全量 2123/278/3（2401 tests/232 files，10438 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（泳道/虚拟化/失败影响可视化/AT-09 未做）。
> **第二百九十四批（M11-C-1 / DAG 传递失败影响）**：代码 `19fcafb4b`；failed/blocked/lost 步骤按真实 dependsOn 递归计算下游，标记 impacted 并显示数量/id；独立分支不标记；app typecheck 0、dag 2/0（21 expect）、i18n 11/0（1163 expect）、app 全量 2123/278/3（2401 tests/232 files，10449 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（泳道/分层/虚拟化/AT-09 未做）。
> **第二百九十五批（M11-C-4 / session 右侧工作台）**：代码 `01837dd9c`；session 右侧面板新增 Workbench 固定 tab，内联渲染完整 AgentInstancesEntry（embedded 跳过 titlebar popover/trigger，空会话显示空态）；titlebar 五 tab 保留；app typecheck 0、helpers+entry 18/0（77 expect）、i18n 11/0（1171 expect）、app 全量 2125/278/3（2403 tests/232 files，10464 expect；已知 278 fail/3 errors 不变）；M11-C-4 仍 WIP（GUI 走查/完整四视图布局/AT-09 未做）。
> **第二百九十六批（M11-C-4 / 可达性复验与 BLOCKED）**：代码 `01837dd9c`（未改）；设置 1400×900 并打开 review panel layout 后 CDP 走查 `/make/ses_d6b2fa3a5ffefrVwXQDczozNAJ`，页面仍无 Workbench tab、无 `[data-agent-instances-panel]`；确认 `SessionSidePanel` 仅被 legacy `src/pages/session.tsx` 引用，当前 MakePage 使用自己的 ResultViewer+VersionPanel，不挂载侧栏；因此 C-4 完整四视图 BLOCKED 于受保护 `pages/make/index.tsx`，已登记 R-168，不编辑保护文件；app 测试维持上一批（app 全量 2125/278/3，10464 expect）。
> **第二百九十七批（M11-C-1 / DAG 分层视图）**：代码 `1855a1b57`；按真实 dependsOn 依赖深度分层，默认 Layers 分组显示，可切 List；关键路径/失败影响/阻塞证据/Inspect 保留；app typecheck 0、dag 2/0（27 expect）、i18n 11/0（1183 expect）、app 全量 2125/278/3（2403 tests/232 files，10482 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（虚拟化/泳道列/AT-09 未做）。
> **第二百九十八批（M11-C-1/C-6 分层 DAG 与 Usage GUI 走查）**：代码 `1855a1b57`（未改）；真实 DSH 完成计划（titlebar Agents → Inspect → DAG）显示 3 节点/3 层/critical path 3，List→Layers 切换正常；Usage Input/Output/Cache 0、Reasoning/Cost/Goal Unknown，Timing Startup 1 ms、Run/Wait/Total Unknown（无 sessionStats/finishedAt，不编造）；Timeline 53 DSH 事件、0 时间戳产品事件；该会话无失败/阻塞步骤，AT-09 仍未完成；app 测试维持上一批（2125/278/3，10482 expect）。
> **第二百九十九批（M11-C-5 / 结果文件下载）**：代码 `f8625e2f6`；Deliverables 的 result 文件每条可下载（`/file/content` 认证读取，文本/二进制 Blob，失败显示错误）；容器传 workspace directory；app typecheck 0、deliverables 3/0（18 expect）、i18n 11/0（1195 expect）、app 全量 2126/278/3（2404 tests/232 files，10497 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（版本/原型/自动验收/合并/AT-10 未做）。
> **第三百批（M11-C-5 / 结果文件下载 GUI 走查）**：代码 `f8625e2f6`（未改）；真实 DSH 完成计划 Deliverables 显示 3 个下载按钮，无错误；首次工作区缺失 `dist/research.md` 时 `/file/content` 返回空 text，下载 0 字节且无错误；写入 31 字节真实文件后下载得到 31 字节且内容一致；新增 R-169（缺失 vs 空文件不可区分）；app 测试维持上一批（2126/278/3，10497 expect）。
> **第三百零一批（M11-C-1/C-2 / 阻塞计划失败路径 GUI）**：代码 `1855a1b57`（未改）；真实 DSH 计划 `task_mxw9ndj6_85530a28`（session `ses_d6af9a366ffe4kBJVh04FXhHdH`）：research failed、build blocked、review queued；DAG 3 节点/3 层/critical path 3，1 blocked/2 impacted，research `Failure impact 2: build, review`、build `Failure impact 1: review`；DAG Inspect research -> Inspector failed 1/1、State failed、lastError、phase running、autoContinue submitted、真实 turns/tools；AT-09 有失败路径证据仍未完成；app 测试维持上一批（2126/278/3，10497 expect）。
> **第三百零二批（M11-C-3 / Timeline 显式 Agent 选择器）**：代码 `2c2e3ed39`；Timeline 头部列出真实实例，选择后切换当前 Agent 并重读 trace/plans；app typecheck 0、timeline 5/0（22 expect）、i18n 11/0（1199 expect）、app 全量 2127/278/3（2405 tests/232 files，10503 expect；已知 278 fail/3 errors 不变）；M11-C-3 仍 WIP（无时间戳计划事件/SSE/AT-09 未做）。
> **第三百零三批（M11-C-5 / R-169 下载前文件校验）**：代码 `3b8be9ef3`；下载前用 `/file` 列父目录并校验同名 file 节点；缺失抛错，UI 显示 `Download failed: Error: file not found: dist/research.md`；存在文件下载 31 字节，删除后无 0 字节下载；app typecheck 0、app 全量 2127/278/3（2405 tests/232 files，10503 expect）；R-169 关闭；M11-C-5 仍 WIP（版本/原型/自动验收/合并/AT-10 未做）。
> **第三百零四批（M11-C-5 / HTML 与图片预览）**：代码 `fe2433476`；Deliverables 识别 .html/.htm 与图片结果文件，HTML 以 `sandbox="allow-scripts"` srcdoc iframe 内联，图片按 base64/text 内联；预览失败可显示、可关闭；app typecheck 0、deliverables 4/0（23 expect）、i18n 11/0（1215 expect）、app 全量 2128/278/3（2406 tests/232 files，10524 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（版本/源码/ZIP/自动验收/合并/AT-10 未做）。
> **第三百零五批（M11-C-5 / HTML 与图片预览 GUI）**：代码 `fe2433476`（未改）；真实 DSH 预览计划 `task_mxwa0pvc_5c9a6ae8`（session `ses_d6af03b78ffeQ9F605Q0qhij26`）：Deliverables 2 个预览按钮；HTML iframe srcdoc 为真实 index.html 内容，图片为真实 PNG base64 data URL，无错误；app 测试维持上一批（2128/278/3，10524 expect）；M11-C-5 仍 WIP（版本/源码/ZIP/自动验收/合并/AT-10 未做）。
> **第三百零六批（M11-C-1 / DAG 分层列布局）**：代码 `49414bf51`；Layers 视图将依赖层渲染为横向列并支持横向滚动；节点保留 critical/impact/blocked/lost/Inspect，List 仍为依赖列表；app typecheck 0、dag 2/0（28 expect）、app 全量 2128/278/3（2406 tests/232 files，10525 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（虚拟化/图形化连线/AT-09 未做）。
> **第三百零七批（M11-C-6 / Reasoning tokens）**：代码 `ee96ea4c4`；从真实 per-assistant trace attempt usage 汇总 reasoningTokens，provider 未上报保持 Unknown；选中 Agent Usage 显示真实值；app typecheck 0、runtime-composition+usage 12/0（56 expect）、app 全量 2130/278/3（2408 tests/232 files，10529 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（Cost/家族 Reasoning/逐次历史/全局 Goal/跨项目重启/AT-11 未做）。
> **第三百零八批（M11-C-1 / Agent 泳道）**：代码 `f4aa763c0`；Lanes 视图按真实 workerAgent/spec.agent 分组，无执行者落未分配，每泳道为横向列；Layers/List 保留，节点 critical/impact/blocked/lost/Inspect 保留；app typecheck 0、dag 2/0（33 expect）、i18n 11/0（1223 expect）、app 全量 2130/278/3（2408 tests/232 files，10542 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（虚拟化/图形化连线/AT-09 未做）。
> **第三百零九批（M11-C-5 / 全部结果 ZIP 下载）**：代码 `f4ea44e6f`；Deliverables 提供 Download all (ZIP)，通过认证 fileFor 读取每个结果文件并按相对路径打包；错误复用下载错误；app typecheck 0、deliverables 5/0（25 expect）、i18n 11/0（1227 expect）、app 全量 2131/278/3（2409 tests/232 files，10548 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（版本/源码/自动验收/合并/AT-10 未做）。
> **第三百一十批（M11-B-5 / session summary Goal）**：代码 `a45e557e8`；AgentInstanceFacts 读取 summary.goal.goal 的 objective/phase，缺失保持为空，live projection 仍可覆盖；opencode typecheck 0、agent-instance 14/0（66 expect）；Goal 数据更可用，但 M11-C-6 全局 Goal 总览 UI/跨项目重启仍未做。
> **第三百一十一批（M11-C-6 / 项目任务中心重启持久化）**：代码 `a45e557e8`（未改）；后端停止/重启前后 `/agent-tasks` 6 个计划 ID/标题/acceptance/phase 一致（diff exit 0），重启后 GUI Project tasks 计数仍为 pending acceptance 3、failed 1、blocked steps 1；证据 `m11c-restart-after.png`、`m11c-restart-tasks-{before,after}.txt`、walkthrough §13；跨项目切换、全局 Goal 总览与 AT-11 仍未完成。
> **第三百一十二批（M11-C-6 / Goal 总览首片）**：代码 `87d485aa5`；项目任务中心增加 Goals 开关，按需读取当前项目最多 20 个计划 session family 的真实 Agent Instance goals，按 instance id 去重并按 objective/phase 聚合；缺失显示空/加载/错误；app typecheck 0、global-task-center 5/0（30 expect）、i18n 11/0（1255 expect）、app 全量 2132/278/3（2410 tests/232 files，10581 expect；已知 278 fail/3 errors 不变）；跨项目/全局 Goal 总览、AT-11 仍未完成。
> **第三百一十三批（M11-C-6 / 家族 Reasoning）**：代码 `f9d00ae10`；family usage 为每个实例读取 trace 并汇总真实 reasoning，任一成员缺少时该 Goal/Agent 汇总显示 Unknown；选中 Agent 仍显示真实值；app typecheck 0、agent-usage 6/0（39 expect）、app 全量 2132/278/3（2410 tests/232 files，10583 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（Cost/逐次历史/跨项目/AT-11 未做）。
> **第三百一十四批（M11-C-1 / 返回 DAG 保留选中步骤）**：代码 `e59a8b96f`；DAG Inspect 同时传 stepId，视图保留 selectedStep 并在回到 DAG 时给出可见标记；app typecheck 0、dag 3/0（35 expect）、app 全量 2133/278/3（2411 tests/232 files，10585 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（虚拟化/图形化连线/AT-09 完整 GUI 路径未做）。
> **第三百一十五批（M11-C-1/C-2 / AT-09 阻塞步骤 Inspect）**：代码 `60aabbcd2`；blocked 步骤无 worker 时可 Inspect 其 failed/cancelled 依赖 Agent；真实 blocked plan GUI：build blocked -> research failed Agent，Inspector 显示 failed 1/1、lastError、真实 turns 与 octo_plan_create/claim/fail 工具调用，返回 DAG 后 build 保留选中；app typecheck 0、dag 4/0（37 expect）、app 全量 2134/278/3（2412 tests/232 files，10587 expect；已知 278 fail/3 errors 不变）；AT-09 核心路径已验证（C-4 滚动/过滤/四视图未验证）；AT-10/11 未完成。
> **第三百一十六批（M11-C-5 / 静态 UI 一致性检查）**：代码 `d18b0da32`；Deliverables 可对交付 HTML 做确定性静态检查（viewport/样式表/alt/doctype/h1/hover/focus/表单标签），按设计/功能/交互分类列出通过与未通过；app typecheck 0、ui-consistency+deliverables 8/0（34 expect）、i18n 11/0（1323 expect）、app 全量 2137/278/3（2415 tests/233 files，10664 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（设计系统/浏览器验收/文件版本/合并/AT-10 未做）。
> **第三百一十七批（M11-C-3 / SSE 触发 Timeline 刷新）**：代码 `33ed3bf7b`；RuntimeComposition 以认证头消费既有 DSH runtime SSE；收到事件后按 durable trace cursor 立即刷新 Timeline，2s 轮询保留为 fallback；离开/卸载时 abort；app typecheck 0、entry 7/0（55 expect）、app 全量 2138/278/3（2416 tests/233 files，10672 expect；已知 278 fail/3 errors 不变）；M11-C-3 仍 WIP（Last-Event-ID 回放/原始 SSE/跨 Agent/四视图未做）。
> **第三百一十八批（M11-C-1 / DAG 大规模有界渲染）**：代码 `3012d4fa5`；默认只渲染前 100 个步骤，Show more 每次加 100；Layers/Lanes/List 均受控，选中/Inspect 保持；边列表暂未虚拟化；app typecheck 0、dag 5/0（40 expect）、app 全量 2139/278/3（2417 tests/233 files，10679 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（真正虚拟化/图形化连线/性能测试未做）。
> **第三百一十九批（M11-C-1 / DAG 边窗口过滤）**：代码 `0670b925e`；visibleEdges 仅保留两端都在当前 100 节点窗口内的边，Show more 后随节点出现；app typecheck 0、dag 5/0（42 expect）、app 全量 2139/278/3（2417 tests/233 files，10681 expect；已知 278 fail/3 errors 不变）；M11-C-1 仍 WIP（真正虚拟化/图形化连线/性能测试未做）。
> **第三百二十批（M11-C-5 / 静态 UI 检查 GUI）**：代码 `0670b925e`（未改）；真实预览计划 `task_mxwa0pvc_5c9a6ae8`：Deliverables 点击 Check UI，显示 1 个 HTML、3 分类、8 项；viewport/stylesheet 未通过，alt/doctype/heading/hover/focus/labels 通过，无检查错误；证据 `m11c-uicheck.png`、walkthrough §15；静态源码检查不是设计系统/浏览器渲染验收，AT-10 未完成。
> **第三百二十一批（M11-C-6 / 全局 Goal 读取）**：代码 `9a4db0da0`；新增 Hono/Effect HttpApi `/experimental/runtime/goals`，一次读取已映射 DSH session summary 的持久 goal；项目任务中心 Goals 改用全局集合（移除 20 个计划 session 上限，标签 Global goals）；opencode typecheck 0、runtime gate 2/0（15 skip）、app typecheck 0、global-task-center 5/0、i18n 11/0（1327 expect）、app 全量 2139/278/3（2417 tests/233 files，10681 expect；已知 278 fail/3 errors 不变）；M11-C-6 仍 WIP（跨项目/全局 GUI、AT-11 未做）。
> **第三百二十二批（M11-B-5 / Goal 投影读取修复 + 全局 GUI）**：代码 `d3428ded1`；真实 DSH goal 位于 `summary.projections.values.goal`，修复 facts/live enrichment 读取后 `/experimental/runtime/goals` 返回真实 Goal；opencode typecheck 0、agent-instance 15/0（67 expect）；真实 `create_goal` 会话 `ses_d6ac8e1f9ffe7L9ULxdiioOPZM` 的 GUI Project tasks -> Global goals 显示 `Verify global Goal overview · blocked · 1 instances`；证据 `m11c-global-goals.png`、walkthrough §16；跨项目切换与 AT-11 完整路径未验证。
> **第三百二十三批（M11-C-5 / 签收文件版本）**：代码 `3b0a1864d`；人工签收前计算每个结果文件 SHA-256 前缀，Hono/HttpApi approve 接受并保存 Verification.files；Deliverables 显示已签收文件版本；app typecheck 0、opencode typecheck 0、file-version+deliverables 7/0（34 expect）、app 全量 2140/278/3（2418 tests/234 files，10689 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（当前版本比较/版本隔离/源码/合并/AT-10 未做）。
> **第三百二十四批（M11-C-5 / 签收文件版本变化标记）**：代码 `b265cb40a`；Deliverables 可重算当前结果文件 SHA-256 前缀，已签收文件行显示当前版本，变化时标 Changed/版本已变化；Check versions 与签收都会刷新当前版本；app typecheck 0、version+deliverables 8/0（38 expect）、app 全量 2141/278/3（2419 tests/234 files，10713 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（多版本证据隔离/源码/合并/AT-10 未做）。
> **第三百二十五批（M11-C-5 / 签收文件版本 GUI）**：代码 `b265cb40a`（未改）；真实预览计划 `task_mxwa0pvc_5c9a6ae8`：签收后显示 `dist/index.html @ 6321da3fcdb94533` 与 `dist/preview.png @ 431ced6916a2a21a` 当前匹配；修改 index.html 后 Check versions 显示 `Current 6e5f1573329713bb · Changed`，PNG 不变；证据 `m11c-version-{signed,changed}.png`、walkthrough §17；多版本证据隔离/历史/拒绝处置/合并与 AT-10 仍未完成。
> **第三百二十六批（M11-C-5 / 历史验收记录）**：代码 `e04b45a6b`；approveStep 将被替换的 Verification 移入 verificationHistory（保留 approver/detail/files），当前 verdict 独立；Deliverables 显示历史验收记录及文件版本；opencode typecheck 0、task-plan 35/0（180 expect）、app typecheck 0、app 全量 2141/278/3（2419 tests/234 files，10719 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（历史 GUI/拒绝处置/源码/合并/AT-10 未做）。
> **第三百二十七批（M11-C-6 / 跨工作区全局 Goal）**：代码 `e04b45a6b`（未改）；DSH home 中 `/tmp/octo-at07/workspace` 与 `workspace-b` 两个 session 的 Goal 均被 `/experimental/runtime/goals` 返回；GUI Global Goal overview 显示 `Verify global Goal overview · blocked · 2 instances`，当前项目任务仍为 6；证据 `m11c-global-goals-cross-project.png`、walkthrough §18；项目切换与 AT-11 完整路径仍未验证。
> **第三百二十八批（M11-C-3 / Last-Event-ID 回放）**：代码 `4dbc4796a`；Hono 与 Effect HttpApi 的 SSE 都带 durable seq id，支持 Last-Event-ID 回放并过滤重复；客户端事件读取重连时带 Last-Event-ID，Timeline 仍以 durable cursor 刷新；opencode typecheck 0、runtime gate 2/0（15 skip）、app typecheck 0、app 全量 2141/278/3（2419 tests/234 files，10719 expect；已知 278 fail/3 errors 不变）；curl 实测 Last-Event-ID=38 返回 39..42；M11-C-3 仍 WIP（原始 SSE/跨 Agent/四视图未做）。
> **第三百三十批（M11-C-2 / 计划尝试历史）**：代码 `0f12270d5`；complete/fail 将 fence/outcome/time（失败含 error）追加到 attemptHistory；Inspector 显示已结算计划尝试；opencode typecheck 0、task-plan 35/0（181 expect）、app typecheck 0、inspector 2/0（37 expect）、app 全量 2141/278/3（2419 tests/234 files，10725 expect；已知 278 fail/3 errors 不变）；逐次 checkpoint/evidence 关联、四视图与 GUI 未做。
> **第三百三十一批（M11-C-2 / 尝试证据）**：代码 `9165e7472`；complete/fail 的 attemptHistory 附带该 fence 的 host evidence（id/kind/command/exitCode），Inspector 显示；opencode typecheck 0、task-plan 35/0（182 expect）、app typecheck 0、inspector 2/0（38 expect）、app 全量 2141/278/3（2419 tests/234 files，10730 expect；已知 278 fail/3 errors 不变）；逐次 checkpoint 关联/四视图/GUI 未做。
> **第三百三十二批（M11-C-2 / 尝试 checkpoint 关联）**：代码 `b26ffc6ad`；checkpoint 记录 attempt fence，attemptHistory 记录该 fence 的 checkpoints；Inspector 显示每条尝试的 checkpoint 数；opencode typecheck 0、task-plan 35/0（183 expect）、app typecheck 0、inspector 2/0（39 expect）、app 全量 2141/278/3（2419 tests/234 files，10731 expect；已知 278 fail/3 errors 不变）；M11-C-2 仍 WIP（完整四视图/GUI 未做）。
> **第三百三十三批（M11-C-5 / 历史验收文件变化标记）**：代码 `37d4e71b7`；历史 verification 中的文件也显示当前版本，内容变化时标 Changed；app typecheck 0、deliverables 7/0（39 expect）、app 全量 2141/278/3（2419 tests/234 files，10733 expect；已知 278 fail/3 errors 不变）；M11-C-5 仍 WIP（拒绝处置/源码/合并/AT-10 未做）。
> **第三百三十四批（M11-C-5 / 重新签收与历史 GUI）**：代码 `68724a086`；已成功且有 verdict 的步骤显示 Re-sign，可替换当前签收并保留 verificationHistory；真实预览计划重签后当前文件版本为 `6e5f1573329713bb`，历史旧版本 `6321da3fcdb94533` 显示 Changed；证据 `m11c-verification-history.png`、walkthrough §20；app typecheck 0、deliverables 7/0（40 expect）、app 全量 2141/278/3（2419 tests/234 files，10738 expect；已知 278 fail/3 errors 不变）；拒绝处置/源码/合并/AT-10 未做。
> **第三百三十五批（M11-C-2 / 尝试历史 GUI）**：代码 `b26ffc6ad`（未改）；新 session `ses_d6aa9354cffeDMJ40lVxdPQdil` 的预览计划 `task_mxwcshg6_8fa11696` 在 Inspector 显示 `Plan attempt history #1 · Succeeded`（Attempts 0/1、Checkpoints 0）；证据 `m11c-attempt-history.png`、walkthrough §21；C-2 仍 WIP（完整四视图）；evidence/checkpoint 属单元测试覆盖。
> **第三百三十六批（M11-C-3 / 跨 Agent 合并时间线）**：代码 `542987eb2`；家族多实例时 Timeline 提供 All agents，合并各实例 trace，按 time/seq 排序并标注源 Agent；合并模式轮询家族快照；app typecheck 0、timeline 6/0（25 expect）、entry 8/0（60 expect）、app 全量 2143/278/3（2421 tests/234 files，10750 expect；已知 278 fail/3 errors 不变）；原始 SSE/四视图/合并 GUI 未做。
> **第三百三十七批（M11-C-3 / 合并时间线按 Agent 筛选）**：代码 `7ab613336`；合并模式新增源 Agent 过滤，可与 step/type 过滤叠加；app typecheck 0、timeline 6/0（30 expect）、app 全量 2143/278/3（2421 tests/234 files，10755 expect；已知 278 fail/3 errors 不变）；原始 SSE/四视图/合并 GUI 未做。
> **第三百三十八批（M11-C-4 / workbench 滚动保留）**：代码 `3ce48a169`；titlebar/embedded workbench 按 tab 记忆并恢复滚动，tab 切换、DAG inspect、关闭/重启都保留；选中 Agent/tab/步骤仍保留；app typecheck 0、entry 9/0（62 expect）、app 全量 2144/278/3（2422 tests/234 files，10757 expect；已知 278 fail/3 errors 不变）；完整 `/make` 四视图布局仍 BLOCKED 于受保护 `pages/make/index.tsx`（R-168）。
> **第三百三十九批（M11-C-3 / 计划创建与尝试/证据/验收事件）**：代码 `7d716e577`；PlanStatus 新增 createdAt，Verification 与 attempt evidence 带真实时间戳；Timeline 合并计划创建、步骤尝试、证据、verdict 事件并按时间排序；opencode typecheck 0、task-plan 35/0（186 expect）、app typecheck 0、timeline 7/0（31 expect）、app 全量 2145/278/3（2423 tests/234 files，10774 expect；已知 278 fail/3 errors 不变）；Goal/Agent/委派/暂停恢复产品事件、原始 SSE、四视图未做。
> **第三百四十批（M11-C-3 / 计划暂停恢复取消事件）**：代码 `e4ab74ab5`；plan payload 记录 paused/resumed/cancelled 时间戳，PlanStatus 暴露 lifecycle，Timeline 显示为产品事件；opencode typecheck 0、task-plan 35/0（188 expect）、app typecheck 0、timeline 7/0（31 expect）、app 全量 2145/278/3（2423 tests/234 files，10786 expect；已知 278 fail/3 errors 不变）；Goal/Agent/委派/接收事件、原始 SSE、四视图未做。
> **第三百四十一批（M11-C-5 / 交付 Agent 与尝试归属）**：代码 `9e300f3ad`；每个交付步骤显示对应 Agent 和最近尝试序号（无 attemptHistory 时显示 attempts/max）；app typecheck 0、deliverables 7/0（42 expect）、app 全量 2145/278/3（2423 tests/234 files，10796 expect；已知 278 fail/3 errors 不变）；源码包语义/拒绝处置/合并/AT-10 未做。
> **第三百四十二批（M11-C-6 / 待处置步骤聚合）**：代码 `3ecc929fc`；summarizeTaskCenter 统计 state=awaiting_disposition 步骤，Project Task Center 与 failed/blocked 并列显示；app typecheck 0、task-center 5/0（30 expect）、app 全量 2145/278/3（2423 tests/234 files，10800 expect；已知 278 fail/3 errors 不变）；submit-receipt needs-operator 聚合与完整 AT-11 未做。
> **第三百四十三批（M11-C-6 / needs-operator 回执聚合）**：代码 `8dee7e46f`；SubmitReceipts 增加响应式 needs-operator 计数，Project Task Center 与 awaiting_disposition 并列显示；app typecheck 0、task-center 6/0（31 expect）、app 全量 2146/278/3（2424 tests/234 files，10805 expect；已知 278 fail/3 errors 不变）；动作仍在 dock，统一处置中心与完整 AT-11 未做。
> **第三百四十四批（M11-C-6 / needs-operator 回执动作）**：代码 `01768612e`；Task Center 列出 needs-operator 回执（session/message/error），可重试（复用同 idempotency key）或放弃（清除）；app typecheck 0、task-center 6/0（34 expect）、app 全量 2146/278/3（2424 tests/234 files，10816 expect；已知 278 fail/3 errors 不变）；计划侧副作用处置动作仍在 plan card/dock，统一处置中心与完整 AT-11 未做。
> **第三百四十五批（M11-E-4 / 未执行与 BLOCKED 清单刷新）**：无代码；按当前实现更新 M11-E-4：C-1/C-2/C-3/C-5/C-6/C-7 仍 WIP 并列出各自残余；C-4 完整布局仍 BLOCKED 于受保护 `pages/make/index.tsx`（R-168）；plan Dock/R-167 开放；M11-D/M11-D-4/D-R165-1 按用户指示不执行；未满足 DoD 不得宣称 DONE。
> **第三百四十六批（M11-C-5 / 静态 UI 检查扩展）**：代码 `41849e462`；新增 html lang、title、重复 id、button type、prefers-reduced-motion 检查，保留 design/functional/interaction 分类与逐项 pass/fail；app typecheck 0、ui-consistency 2/0（4 expect）、app 全量 2146/278/3（2424 tests/234 files，10816 expect；已知 278 fail/3 errors 不变）；设计系统/浏览器渲染自动验收与 AT-10 未做。
> **第三百四十七批（M11-C-3 / 合并时间线 SSE 触发）**：代码 `b52a08471`；合并模式对每个家族 session 建立 SSE 订阅，收到事件即 refetch 合并快照，轮询保留为 fallback，离开/unmount 时按 session abort；app typecheck 0、entry 9/0（63 expect）、app 全量 2146/278/3（2424 tests/234 files，10817 expect；已知 278 fail/3 errors 不变）；原始 SSE 事件流、完整四视图与合并模式 GUI 未做。
> **第三百四十九批（M11-C-5 / 逐输入标签校验）**：代码 `4f26f8d33`；修正静态 UI 检查：每个 input 必须自身有 aria-label/aria-labelledby、label[for] 对应 id 或包裹在 label 内，不能一个 label 误判所有输入；app typecheck 0、ui-consistency 3/0（6 expect）、app 全量 2148/278/3（2426 tests/234 files，10827 expect；已知 278 fail/3 errors 不变）；浏览器/设计系统自动验收与 AT-10 未做。
> **第三百五十批（M11-C-5 / 沙箱渲染 DOM 检查）**：代码 `16d1e5a65`；新增 `renderHtmlChecks`：sandbox allow-same-origin、无脚本 srcdoc iframe 渲染 HTML，检查渲染正文、h1 可见性、控件可访问名称、横向溢出；Check UI 合并静态+渲染结果并本地化新检查项；app typecheck 0、ui-consistency 4/0（9 expect）、app 全量 2149/278/3（2427 tests/234 files，10866 expect；已知 278 fail/3 errors 不变）；设计系统专项、源码包/拒绝处置/合并与 AT-10 未做。
> **第三百五十一批（M11-C-5 / UI 检查 GUI）**：代码 `16d1e5a65`（未改）；完整原型 HTML 在真实 Deliverables Check UI 下 design/functional/interaction 共 17 项全部通过（含 Rendered heading/body/control names/Horizontal overflow）；证据 `m11c-render-ui-checks.png`、walkthrough §22；设计系统专项、源码包/拒绝处置/合并与 AT-10 未做。
> **第三百五十二批（M11-C-6 / 项目作用域 Task Center）**：代码 `16d1e5a65`（未改）；将持久项目选择切到 workspace-b 后，Project Task Center 只显示该 workspace 的 1 个计划 `AT07 preview plan`，不显示 workspace-A 的 6 个计划；全局 Goal 2 instances 已有 §18 证据；证据 `m11c-project-switch.png`、walkthrough §23；项目选择器按钮点击/完整 AT-11 未做。
> **第三百五十三批（M11-C-6 / 模型目录价格 Cost）**：代码 `5e8d57dfe`；usageCost 使用 model catalog 的 input/output/cache 价格（含 >200k 档）计算 selected 与按 Goal/Agent 汇总 Cost；缺 model/价格保持 Unknown，任一成员缺失则汇总 Unknown；app typecheck 0、agent-usage 7/0（44 expect）、app 全量 2150/278/3（2428 tests/234 files，10871 expect；已知 278 fail/3 errors 不变）；provider 实际账单折扣、完整 AT-11 未验证。
> **第三百五十四批（M11-C-5 / 交付类型分类）**：代码 `e3ebc70d7`；结果文件标为 prototype/image/ZIP-source/source/file（HTML 原型、图片、zip 源码包、源码扩展名）；app typecheck 0、deliverables 7/0（44 expect）、app 全量 2150/278/3（2428 tests/234 files，10893 expect；已知 278 fail/3 errors 不变）；源码包语义/拒绝处置/合并/AT-10 未做。
> **第三百五十五批（M11-C-5 / ZIP manifest）**：代码 `ac41b595a`；Download all ZIP 增加 `manifest.json`，记录计划/步骤/Agent/尝试/文件类型/签收版本与当前 verdict；app typecheck 0、deliverables 7/0（44 expect）、app 全量 2150/278/3（2428 tests/234 files，10893 expect；已知 278 fail/3 errors 不变）；真实源码包语义/拒绝处置/合并/AT-10 未做。
> **第三百五十六批（M11-C-1 / 图形 DAG 视图）**：代码 `8ce3d1a10`；新 Graph 视图按依赖层绝对定位节点并用 SVG line 绘制 dependsOn 边，仍受 visibleCount/visibleEdges 有界约束；app typecheck 0、DAG 6/0（47 expect）、app 全量 2151/278/3（2429 tests/234 files，10902 expect；已知 278 fail/3 errors 不变）；真正虚拟化/增量更新/性能测试未做。
> **第三百五十七批（M11-C-5 / 源码包下载）**：代码 `b1e1c1f4b`；新增 Download source，ZIP 包含非归档 source/prototype/image 文件，manifest 只列打包文件；Download all 仍包含全部结果文件；app typecheck 0、deliverables 8/0（46 expect）、app 全量 2152/278/3（2430 tests/234 files，10908 expect；已知 278 fail/3 errors 不变）；拒绝处置/AT-10 未做。
> **第三百五十八批（M11-C-5 / 签收时间）**：代码 `42ba01b4d`；当前 Verification 与历史验收记录显示真实时间戳，manifest 的 verification 记录 at；app typecheck 0、deliverables 8/0（48 expect）、app 全量 2152/278/3（2430 tests/234 files，10914 expect；已知 278 fail/3 errors 不变）；拒绝处置/AT-10 未做。
> **第三百五十九批（M11-C-3 / trace OpenAPI query）**：代码 `6e6e21f92`；Hono trace 补 fromSeq/limit query validator 与 Effect contract 对齐，route-parameter 1/0；server in-tree 317/1 todo/5 fail（UI fallback 503 基线）、opencode runtime in-tree 581/242 skip/0、desktop 338/0（816 expect），typecheck opencode/desktop 0；未重打包、未跑 server DSH 0.3；M11-0-14 仍未完成。
> **第三百六十批（M11-0-14 / server DSH 0.3 复验）**：代码 `6e6e21f92`（未改）；`test/server` DSH 0.3 全量（临时 DSH_HOME、node24）**317 pass / 1 todo / 5 fail**，5 条均为 UI fallback 503；此前 Studio board / preset drift 未复现；未重打包/最终 SHA GUI 未做。
> **第三百六十一批（M11-C-5 / AT-10 完成判定）**：代码 `42ba01b4d`（C-5 最后代码提交，未改）；G-1 交付物/版本、G-2 静态+渲染 UI 检查、G-3 人工签收/历史/版本隔离、G-4 统一处置中心均已落地；AT-10 标记达成，M11-C-5 标记 DONE；无新测试；C-4 仍因受保护路由 BLOCKED，C-6/C-7 等仍未完成。
> **第三百六十二批（M11-C-3 / Goal/Agent trace 标签）**：代码 `fedf25efa`；真实 DSH trace 的 goal/change、agent/inbox/spliced、subagent/descriptor、subagent/catalog 显示可读标签并保留 raw type/data；app typecheck 0、timeline 8/0（37 expect）、app 全量 2153/278/3（2431 tests/234 files，10936 expect；已知 278 fail/3 errors 不变）；原始 SSE 事件流/完整四视图仍未做。
> **第三百六十三批（M11-C-6 / AT-11 完成判定）**：代码 `6f23ee113`；H-1 真实 token/Reasoning/Cost/耗时/任务统计/双层汇总、H-2 三层任务中心/搜索筛选排序/批量/历史/统一处置均已完成；真实 token GUI（70103/1176/54784/0、Reasoning 632、Cost $0.000000）与项目选择器实际点击选中 workspace 后 Task Center 7 任务（walkthrough §24/§25）；app typecheck 0、agent-usage 7/0（45 expect）、app 全量 2153/278/3（2431 tests/234 files，10937 expect；已知 278 fail/3 errors 不变）；AT-11 标记达成，M11-C-6 标记 DONE；模型目录 Cost 的 provider 实际账单折扣未验证（真实 provider 按范围不做）。
> **第三百六十四批（M11-C-2 / AT-09 完成判定）**：代码 `fedf25efa`（C-2 最后相关代码，未改）；Inspector 真实事件页/结构化 turn/step/tool/attempt、计划 attemptHistory/checkpoint/evidence、模型请求序列均已实现；AT-09 核心联动（阻塞步骤→Agent→工具/失败尝试→返回保留选中）验证；AT-09 标记达成、M11-C-2 标记 DONE；完整四视图仍属 C-4（BLOCKED），C-3/C-7 等未完成。
> **第三百六十五批（M11-C-3 / 完成判定）**：代码 `fd093aebd`；Trajectory 增加真实 RuntimeAgentInstance startedAt/finishedAt 的 Agent 启动/完成事件；Goal/subagent/agent inbox 真实 trace 标签、计划事件、工具执行、类型/步骤/Agent 筛选、cursor/SSE/Last-Event-ID 均已具备；timeline 9/0（41 expect），app typecheck 0，app 全量 2154/278/3（2432 tests/234 files，10949 expect；已知 278 fail/3 errors 不变）；M11-C-3 标记 DONE；完整四视图仍属 C-4（BLOCKED）。
> **第三百六十六批（M11-C-1 / 列表虚拟化）**：代码 `3a9bac7af`；DAG list 视图使用 20 行滚动窗口，1000 步计划初始/滚动后均仅 20 个节点 DOM；layers/lanes/graph 仍按 visibleCount 有界；app typecheck 0、DAG 7/0（51 expect）、app 全量 2155/278/3（2433 tests/234 files，10953 expect；已知 278 fail/3 errors 不变）；层/图虚拟化与增量更新未做。
> **第三百六十七批（M11-C-1 / 增量更新测试）**：代码 `2bc7e6021`；1000 步列表窗口在追加新步骤后保持滚动偏移与选中步骤；app typecheck 0、DAG 8/0（56 expect）、app 全量 2156/278/3（2434 tests/234 files，10958 expect；已知 278 fail/3 errors 不变）；层/泳道/Graph 虚拟化仍未做。
> **第三百六十八批（M11-0-14 / runtime DSH 0.3 复验）**：代码 `2bc7e6021`（未改）；runtime DSH 0.3 全量 **749 pass / 9 skip / 0 fail**（758 tests/102 files，690.17s）；首次未设 OCTO_NODE_BIN 的失败为系统 Node 20 环境原因，重跑通过；未重打包/最终 GUI 未做。
> **第三百六十九批（M11-C-7 / 长 trace 性能测试）**：代码 `d687d8924`；Timeline 2000 事件合成长 trace 全部渲染并保留 type 筛选；app typecheck 0、timeline 10/0（43 expect）、app 全量 2157/278/3（2435 tests/234 files，10960 expect；已知 278 fail/3 errors 不变）；C-7 更新为 AT-09/10/11 已达成，剩余 C-4（BLOCKED）、AT-07 Dock、真实长会话与最终 SHA。
> **第三百七十批（M11-C-1 / 大计划自动虚拟列表）**：代码 `857cc8636`；>500 步计划默认使用 20 行列表虚拟窗口（Layers/Lanes/Graph 仅用于 <=500 步有界视图）；DAG 9/0（59 expect），app typecheck 0，app 全量 2158/278/3（2436 tests/234 files，10967 expect；已知 278 fail/3 errors 不变）；C-1 唯一剩余 Task Plan Dock/Card 联动受保护文件约束，标记 BLOCKED；C-4 另为 BLOCKED。
> **第三百七十一批（M11-C / 状态表收口）**：代码 `857cc8636`（未改）；README 状态表更新为 C-1 BLOCKED（Dock/Card 受保护文件）、C-2 DONE、C-3 DONE、C-4 BLOCKED、C-5 DONE、C-6 DONE、C-7 BLOCKED（C-4/AT-07 Dock）；C-7 报告标注 BLOCKED；无新测试；C 阶段剩余均为受保护文件/最终 SHA 阻塞或未执行。
> **第三百七十二批（M11-0-14 / runtime DSH 0.2.2 与 sdk typecheck）**：代码 `857cc8636`（未改）；runtime DSH 0.2.2 全量 **749 pass / 9 skip / 0 fail**（758 tests/102 files，517.09s）；packages/sdk/js typecheck exit 0；未重打包/最终 GUI 未做。
> **第三百七十三批（M11-0/A / 阻塞状态收口）**：代码 `857cc8636`（未改）；M11-0-14 标记 BLOCKED（最终 SHA 依赖 C-4/C-1/C-7，用户范围不做最终打包；当前重跑组已齐）；M11-0-16 标记 BLOCKED（最终复验依赖 M11-0-14）；M11-0-7 BLOCKED（受保护 make 中文占位）；M11-A-6 UNEXECUTED/BLOCKED（资产预览空库+Desktop 专项）；无新测试。
> **第三百七十四批（M11-C-1/C-4 / owner 解锁收口）**：代码 `0285188e3`；Task Plan Card 步骤新增 DAG 按钮，事件携带 planId/stepId 打开 titlebar Workbench DAG 并选中；owner 接受 titlebar 替代挂载，C-4 标记 DONE；C-1 标记 DONE；make 副标题/输入占位改用 i18n；app typecheck 0、linkage tests 22/0（129 expect）、app 全量 2160/278/3（2438 tests/234 files，10975 expect；已知 278 fail/3 errors 不变）；未打包/未发布。
> **第三百七十五批（M11-C-7 / 完成判定）**：代码 `0285188e3`（未改）；AT-07/09/10/11 达成，C-1…C-6 均 DONE；C-4 由 owner 接受 titlebar 替代挂载；DAG 1000 步/Timeline 2000 事件性能测试、真实 DSH GUI 与 runtime 0.3/0.2.2 全量 749/9/0 为证据；真实长会话 soak/最终打包发布按用户范围不做；M11-C-7 标记 DONE。
> **第三百七十六批（M11-0-7 / AT-26 英文界面）**：代码 `71230c986`；onboarding 产品选择器与面板 i18n；make 副标题/输入占位 i18n（`0285188e3`）；GUI 英文走查通过（walkthrough §26）；app typecheck 0、app 全量 2160/278/3（2438 tests/234 files，10975 expect）；M11-0-7 / AT-26 标记 DONE。
> **第三百七十七批（M11-A / 暂停与冲突收口）**：用户指示暂停 M11-A-6；M11-A-3 标记 DONE（39/39 冲突已解决、A-4/A-5 DONE、A-6 paused、A-7 未授权）；无代码/新测试。
> **第三百七十八批（M11-0-16 / 账本收口）**：代码 `71230c986`（未改）；M11-0-16 标记 DONE（四向审计 exit 0、账本/README/AT/TEST_REPORT 指针与 DOD/DECISIONS/RISK 已刷新、无静默漏登）；M11-0-14 仍 BLOCKED（最终 SHA 打包/发布按用户不做，打包后 GUI/Desktop per-launch 未执行）；无代码。
> **第三百七十九批（M11-0-14 / 当前 code 复验记录）**：代码 `71230c986`（未改）；在 §13 记录当前 code 的 runtime/server/desktop/app/typecheck 结果；最终打包/发布按用户范围不做，打包后 GUI/Desktop per-launch 未执行；M11-0-14 仍 BLOCKED；无代码。
> **第三百八十批（M11-0 / 状态表刷新）**：代码 `71230c986`（未改）；M11-0-7/AT-26 与 M11-0-14 行更新：AT-26 DONE；M11-0-14 保持 BLOCKED（打包后 GUI/Desktop per-launch 未执行，用户范围不做最终打包/发布）；无新测试。
> **第三百四十八批（M11-C-6 / Task Center 计划侧处置）**：代码 `10ef870c1`；composition 增加 disposeTaskStep，Task Center 列出 awaiting_disposition 步骤并支持 completed（需 detail）/terminated/retry；计划侧处置与 needs-operator 回执动作同处项目 Task Center；app typecheck 0、task-center 7/0（38 expect）、app 全量 2147/278/3（2425 tests/234 files，10825 expect；已知 278 fail/3 errors 不变）；Cost/历史归档/完整 AT-11 未做。
> **第二百三十批（补）**：G2 报告标注最新代码 HEAD `c26b1210f`；最后一次全量仍为 `e6577e176`；AT-07 入口（`1a7393717`）与 dispatch.job_id（`c26b1210f`）已定向验证，最终全量待 S2 收口后重跑。
> 其余 M11-0/A/B/C/D 条目见 `m11/README.md`（未执行项均已标注）。

**更新时间：** 2026-12-18（第十五轮 M10 **第一百零二批**：8 小时 soak 进行中（UTC 20:47Z 结束）+ 待裁决决策点汇总；
本轮为账本刷新批——此前头部停留在第七批）
**当前阶段：** **第十五轮 M10（进行中）** —— 依据 `docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md`。
第一批完成 **M10-0（8 条）**、**M10-I-1**、**M10-B-1**（只读 spike）；第二批完成 **M10-A（10 条）** 与 **M10-I-2 / M10-I-3**；第三批完成 **M10-D-1/D-2/D-4/D-6/D-10** 与 **M10-J-4 / J-5 / J-6**；第四批完成 **M10-D-3/D-5/D-7/D-9**、**M10-J-2 分项复测**、**M10-I-4/I-5 预案**，并修复**迁移会话重启后不可用**的缺陷；第五批完成 **M10-C-2/C-3/C-5/C-6**、**M10-C-1 排期决定**、**R-137 重迁入口**、**R-138 服务端 Last-Event-ID**；第六批完成 **CORS 补头（R-131/R-142）**、**preset 漂移接线（R-147）**、**SDK 重新生成（R-117）**、**AT-05 重复 chunk 缺陷修复** 与 **AT-08 组合场景**；第七批**启动 M10-J-2 的 8 小时 soak**（进行中，期间不跑其他重负载）并汇总待裁决决策点 `m10/DECISIONS_PENDING.md`。
逐条执行记录与四向核对见 `m10/README.md`，验收清单见 `m10/AT_CHECKLIST.md`，测试证据见 `TEST_MATRIX.md` §30–§31。
**M10-B-2…B-6（升级改造）待 D-12 裁决后启动**（N1 阻断项，见 `m10/M10-B_decisions.md`）；**M10-C-1 推迟到 G3 之后**（`m10/M10-C-1.md`）、**M10-C-4 去重受 G3 约束**；**M10-D-8（待裁决）未完成**，D-9 的服务端 `Last-Event-ID` 缺口未补；**M10-C / M10-E…H 未开始**（M10-C 去重与 M10-E 须等 G3 升级完成）。
**下方「阶段 0–9」「第十一轮」「第十三轮 M8」「第十四轮 M9」为历史记录，保留备查。**
当前基线见 `BASELINE.md`，主线同步见 `DEV_SYNC_MATRIX.md`（**§7.1 为最新重算口径**），试合并冲突见 `TRIAL_MERGE_CONFLICTS.md`。

### 第十一轮现状（2026-12-17）

| 项 | 状态 | 证据 |
|---|---|---|
| M0 基线与同步矩阵 | 已完成 | `BASELINE.md` / `DEV_SYNC_MATRIX.md` / `TRIAL_MERGE_CONFLICTS.md` / `TEST_MATRIX.md` |
| M1 隔离与安全（B01/B03/B06/B14/B15/B17/B18） | 已完成 | 复现测试全部翻转 |
| M2 工具与证据（B05/B09 + 委派验收） | 已完成 | `m2-delegation.integration.test.ts` 7 例 |
| M3 计划生命周期（B02/B04/B08/B10 + dispatch） | 已完成 | `m3-recovery.integration.test.ts` 三次崩溃；AT19 等待态与连续等待上限 |
| M4 迁移与投影（B07/B12/B13） | 已完成 | 标题锁 + 竞态回归测试 |
| M5 读模型与面板（B11） | 已完成 | 前端四例翻转 + 步骤级中断状态显示 |
| M6 集成、性能、发布 | **收尾中** | 集成分支 `exp/harness-integration`；`test/runtime` 332 pass / 0 fail（**需带 `OCTO_DSH_BIN` 的环境**；本机无 DSH 时为 259 pass / 134 skip / 0 fail，见 `TEST_MATRIX.md` §27）；性能包线与恢复包线见 `TEST_MATRIX.md` §11–§17；产物已复验；**8h soak 未在本轮重跑（无发布计划）** |
| M7 生产可靠性加固 | **已完成** | `M7_RELIABILITY_TASKBOOK.md`；M7-1…M7-7 全部修复（R-95…R-100 + **R-127**（原误编为 R-94，2026-12-18 去重）/ D-116）；`test/runtime` 259 pass / 134 skip / 0 fail（55 文件）；`packages/app` 任务中心 14 pass；`bun typecheck`（opencode + app）通过 |
| 独立评审 | 三轮 | 必修 6 + 建议 20 项全部修复（`TEST_MATRIX.md` §18） |
| 文档 | 已就绪 | `RELEASE_CHECKLIST.md` §12、`FINAL_ACCEPTANCE.md` §7、`GRAY_RELEASE_ROLLBACK.md`（已演练）、`MERGE_RECOMMENDATION.md` |
**当前分支：** `exp/harness-base-switch`
**基线提交：** `ea7f75d0a`（= `origin/dev`；工作区对 tracked 文件**零改动**，仅新增 `docs/goal/`）
**DSH 版本：** `@deepseek-ai/dsh@0.2.2-rc.5` / tag `dsh-v0.2.2-rc.5` / commit `9c2670d3bce5275e0d1610272958121af87787bb`（D-018 已锁定）
**验证主机：** macOS `Darwin 25.6.0` **x86_64**（Intel i7-10700K，16 核 / 32 GiB），非 arm64、非 Windows（R-33）

## 阶段状态

| 阶段 | 状态 | 结论 / 备注 |
|---|---|---|
| 0 代码审计与基线 | **已完成（自主评审通过）** | 交付物齐备（架构图、依赖图、定制点、能力映射、回归清单、性能基线、风险清单）；测试 3383 用例/142 既有失败；构建 7/9（两处既有缺陷）；性能基线（进程级）已测 |
| 1 可行性验证与集成形态 | **已完成（自主评审：降级继续）** | S1–S6 全部完成；D-007（方案 B）、D-008（JSONL 真相源）、D-009（octo-model）、D-010（octo-compaction）、D-011（独立 Node 分发）、D-013（取消语义）；No-Go：判据 2/3/4 不成立、5 待阶段 6、**1 未判定（Electron 42 不受支持 + 体积 840 MB）** |
| 2 契约层与 Runtime Adapter | **已完成** | D-005 ①–④（D-023）、双后端契约修复（D-024）、SDK 重新生成（R-35）、v2 废弃标记（D-006）、`octo-runtime` 插件 + Adapter + 契约测试（D-025/D-026） |
| 3 模型、工具与上下文 | **已完成** | 模型桥（D-009）、工具桥首版（D-027/D-029）、上下文对齐（D-030）、provider 兼容性矩阵 6 类（D-031）均已完成；剩余：token meter 对齐（阶段 5）、多模态图片内联 |
| 4 Session、Persistence 与历史迁移 | **已完成**（附件迁移为 R-21 遗留） | 历史迁移器（D-032）、影子会话映射、v2 错误隔离与导出校验、派生读模型、批量迁移与回滚；实测见 `MIGRATION_REPORT.md`（4 pass/34 断言）；附件/图片与旧分享包导入未迁移（R-09/R-21，MIGRATION_REPORT §6） |
| 5 Context、Compaction 与 Memory | **已完成** | 压缩链路（D-033）、策略映射（D-035）、Memory 物化 + idle 触发（D-037）、token meter 暴露；**D-053 收口**：收缩步骤由 base 的 `tool-result-pruner` + `image-offload` 覆盖（能力面已断言），摘要提示词与比例型预留不可等价 → 决定不自研引擎，登记 R-48 |
| 6 Skill、MCP、插件与安全 | **已完成** | 审批持久（D-038）、Skill 根映射（D-039）、MCP+OAuth（D-040）、插件映射（D-041）、沙箱与安全评审（D-042） |
| 7 多 Agent 与长程任务 | **已完成（stub + 真实 provider 均已验证）** | D-043（agent preset 委派 + 能力面）、D-044（跨进程 task registry + plan/checkpoint/milestone/验收/恢复/并行/验证/修复）、D-048（plan 工具接入 DSH，模型驱动执行）；**剩余**：端到端模型委派验证（R-44） |
| 8 产品层全面接入 | **已完成** | runtime 开关 + 双后端 HTTP/SSE（D-034）；DSH 会话接入 session 列表/消息视图（D-045/D-089）；UI E2E 12/12；Studio 保持 in-tree（用户决定） |
| 9 测试、性能与发布验收 | **已完成（2026-12-14 当时口径）** | 见 `PHASE9_REPORT.md` §13 与 `FINAL_ACCEPTANCE.md`：`test/runtime` **172 pass / 8 skip / 0 fail**（该数字为阶段 9 当时的套件规模，**不是**当前口径；当前口径见上文 M6/M7 行与 `TEST_MATRIX.md` §27）、分块回归 3,549/132（基线 3,441/138）、UI E2E **12/12**、根构建 **9/9**、unsigned `.app/.zip/.dmg` 可启动随包 DSH；8h soak 运行中（R-56），无 Windows/ARM64/签名（用户范围） |

## 本阶段子任务（阶段 6）

| # | 子任务 | 状态 |
|---|---|---|
| 6.1 | 审批持久规则 + 跨重启恢复 | **已完成**（D-038，R-19 关闭） |
| 6.2 | Skill 根目录映射（`~/.config/octo/skill` + 项目技能） | **已完成**（D-039，profile 写入 `customSkillDirs`；集成测试断言注入上下文含项目技能） |
| 6.3 | MCP 映射（内置 + 配置）与 OAuth 自建 | **已完成**（D-040：`octo-mcp-bridge` 注册 + bearer 注入 + 授权 seam；3 单元 + 集成断言） |
| 6.4 | 插件体系映射 | **已完成**（D-041：tool.definition / tool.execute.before+after / chat.params / chat.headers 在桥边界应用） |
| 6.5 | 沙箱与安全评审 | **已完成**（D-042 + SECURITY_REVIEW §3：遥测强制关闭、移除 danger-full-access、审批兜底；有条件通过） |

## 本阶段子任务（阶段 7）

| # | 子任务 | 状态 |
|---|---|---|
| 7.1 | Subagent Provider | **已完成**（DSH `subagents` spawn/fork 已挂载；`GET /capabilities` 断言 `subagents: true`） |
| 7.2 | Agent Delegation | **已完成**（D-043：OctoAgent agent → DSH agent preset，`tool-subagent` 暴露 `allowedAgentPresets`；集成断言 preset 存在且无 `broken`） |
| 7.3 | Agent Teams | **已完成**（`agentTeams` 能力断言为 true；base 已挂 `agent-team` + `tool-agent-team`） |
| 7.4 | Task Registry | **已完成**（D-044：`runtime_task` 表 + compare-and-set `claim`） |
| 7.5 | Task Plan | **已完成**（依赖、环检测、ready/claim/complete/fail/status） |
| 7.6 | Milestone | **已完成**（plan 级持久里程碑） |
| 7.7 | Checkpoint | **已完成**（step 级持久检查点，跨重启可读） |
| 7.8 | Background Jobs | **已完成**（DSH `jobs` 能力断言；跨进程由 task registry 承载） |
| 7.9 | 任务恢复 | **已完成**（`resume`；副作用 step 重新排队但 `resumeBlocked`，需 `force`） |
| 7.10 | 并行执行 | **已完成**（`run({ concurrency })`，单元断言并发峰值） |
| 7.11 | 任务结果验证 | **已完成**（`verification`；不通过按失败处理并进入修复） |
| 7.12 | 任务失败修复 | **已完成**（`maxAttempts` 重试，保留 `lastError` 修复上下文） |
| 7.13 | step 自动执行器（plan step → DSH subagent） | **已完成**（D-048：`octo-task-bridge` 注册 10 个 `octo_plan_*` 工具，模型驱动 claim → subagent 委派 → complete/fail；R-45 关闭） |
| 7.14 | 端到端模型委派验证（真实 provider） | **部分完成**（D-049：stub provider 下 `subagent` + `agent_preset` 真实跑通，子会话创建且 persona 注入子 Agent 模型请求；**真实 provider 仍未验证**，allowlist 仍为静态快照） |

## 本阶段子任务（阶段 8，已完成部分）

| # | 子任务 | 状态 |
|---|---|---|
| 8.1 | runtime 开关（Flag + 按需启动服务） | **已完成** |
| 8.2 | 产品层实验性路由（status/sessions/messages/prompt/cancel/events SSE），双后端 | **已完成** |
| 8.3 | 双后端 OpenAPI parity（describeRoute + SessionID.zod） | **已完成** |
| 8.4 | DSH 会话接入既有 session 列表 / 消息视图 | **已完成**（D-045 投影；D-046 工具 part；D-050 分页 + 标准 prompt 契约；双后端同一实现；剩余见 R-46④⑤⑥） |
| 8.5 | Studio / 资产库 / Electron 适配 | **已完成**（Electron 主进程 runtime env D-046；资产库 D-051；Studio 历史 D-052；R-47 关闭。遗留：仅图片入历史、缩略图/宽高未填） |

## 本阶段子任务（阶段 5）

| # | 子任务 | 状态 |
|---|---|---|
| 5.1 | 压缩链路打通（`compaction-basic` + slash command） | **已完成**（1 pass / 7 断言，D-033） |
| 5.2 | `octo-compaction` | **策略映射已完成**（D-035，写入 profile 的 `compaction-basic` 配置）；自研 engine（摘要提示词/收缩步骤）待做 |
| 5.3 | 与现有 1684 行压缩实现的语义等价评审 | 待执行 |
| 5.4 | 工具结果裁剪 / 图片 offload 对齐 | 待执行 |
| 5.5 | Memory 适配 DSH 生命周期与事件 | **已实现**（`toWithParts` 物化 + 影子 sessions 服务 + Adapter `onSessionIdle` + service 挂载；2 单元 + 集成断言） |
| 5.6 | token meter 对齐 | **已完成暴露**（`readTokenUsage` + 双后端 `/usage` 路由 + 单元测试） |

## 本阶段子任务（阶段 4）

| # | 子任务 | 状态 |
|---|---|---|
| 4.1 | 历史导出（只读，`message`/`part` 为源） | **已完成**（`src/runtime/history-export.ts`） |
| 4.2 | 迁移写入（`ctx.sessionPersistence` create/append/flush） | **已完成**（`POST /migrate/session`） |
| 4.3 | v4 格式约束（surfaceOp / tool 广告 / settlement 字段） | **已实测并实现**（D-032） |
| 4.4 | 迁移端到端验证（重放 + persistence + resume） | **已完成**（4 pass / 34 断言，含读模型、批量与回滚） |
| 4.5 | 影子会话映射（DSH session ↔ OctoAgent session） | **已完成**（`runtime_session_map` 表 + 迁移 + 存储 + 编排，3 单元 + 集成断言） |
| 4.6 | 自建派生读模型 | **已完成首版**（会话投影 + 消息视图；搜索/洞察/分享预览待阶段 8） |
| 4.7 | 读取宽容化 + v2 错误隔离（D-005 阶段 4 项） | **已完成**（v2 逐行容错 + 导出校验 invalid 列表） |
| 4.8 | 附件资产层（内容寻址 + `FilePart.assetID`） | 待执行 |

## 本阶段子任务（阶段 3）

| # | 子任务 | 状态 |
|---|---|---|
| 3.1 | 模型适配：`octo-model-bridge` 插件 + loopback 桥 + AI SDK→StreamChunk 映射 | **已完成**（8 单元 + 1 端到端集成测试） |
| 3.2 | 模型目录 / 模态 / 上下文窗口 / reasoning 声明 | **已完成**（`/runtime/model/catalog`、`/runtime/model/resolve`） |
| 3.3 | 工具策略与缺口清单 | **已定 D-027**（DSH 内置 30 工具 + 专有工具走工具桥） |
| 3.4 | 工具桥（`ctx.tools` 代理工具 + `/runtime/tool/*`） | **已完成首版**（`packages/octo-tool-bridge` + `src/runtime/tool-bridge.ts`；4 个端点测试通过） |
| 3.5 | 上下文：系统提示词 / 记忆注入 | **已完成**（`src/runtime/context.ts` + 模型桥注入，D-030）；token meter 对齐待阶段 5 |
| 3.6 | provider 兼容性矩阵 | **已完成 6 类**（流式 / reasoning / tool call / length / usage / 错误，D-031）；多模态待图片内联 |

## 本阶段子任务（阶段 2）

| # | 子任务 | 状态 |
|---|---|---|
| 2.1 | D-005 ① 读取路径不做响应强校验 + 坏行隔离 + 上报 | **已完成**（`message-inspect.ts`，两套后端一致） |
| 2.2 | D-005 ② `HttpApiSchemaError` 显式识别与可观测 | **已完成**（Body→500 JSON；Query/Params→400 + 日志） |
| 2.3 | D-005 ③ 客户端失败页不再写成空会话 | **已完成**（`sync.tsx` 错误态 + `history.error()`） |
| 2.4 | D-005 ④ 回归测试 | **已完成**（4/4 通过；反向验证可复现原 400） |
| 2.5 | R-30 ③ 分页 `Access-Control-Expose-Headers` 双后端一致 | **已完成**（基线失败 15 → 14） |
| 2.6 | `octo-runtime` 插件与控制面 | **已完成**（`packages/octo-runtime` + 12 条路由 + SSE 实时流；D-025/D-026） |
| 2.7 | Adapter 契约 + 事件映射表（`CONTRACTS/`） | **已完成 v0.2**；Adapter 实现与契约测试已落地（16 pass） |
| 2.8 | R-30 双后端契约一致性（路由集合 / 参数 schema / 分页头） | **部分完成**（3 条基线失败已修复，D-024；CORS 预检与 UI fallback 等仍开放） |
| 2.9 | R-35 生成 SDK 重新生成并纳入提交 | **已完成**（仅新增 `memory.batch_tokens`，事件成员集合不变） |
| 2.10 | D-006：标记 in-tree v2 事件模型 deprecated | **已完成**（`src/v2/**` 全部模块加 @deprecated 横幅） |
| 2.11 | 测试基线更新 | **已完成**：`test/server` 242 pass / 12 fail（基线 251/15），无新增失败 |
| 2.12 | Adapter 契约测试（单元 + 真实 DSH 集成） | **已完成**：`test/runtime` 16 pass（含 5 个集成）；无 DSH 时 11 pass / 7 skip |

## 本阶段子任务（阶段 1）

| # | 子任务 | 状态 |
|---|---|---|
| 1.1 | S1 方案 A（`sdk` stdio）实跑 | **已完成**（`~/dsh-spikes/S1/a/run/probe.json`） |
| 1.2 | S1 方案 B（自建 profile + controller + 自建插件）实跑 | **已完成**（`~/dsh-spikes/S1/b/`） |
| 1.3 | S1 方案 C（`acp` stdio）实跑 | **已完成**（`~/dsh-spikes/S1/c/run/probe-c.json`） |
| 1.4 | `INTEGRATION_ADR.md` 能力矩阵 + 评估维度 + 结论 + No-Go | **已完成**（判据 2 不成立；1/3/4 待 S5/S2/S3） |
| 1.5 | D-007 决策 | **已定**（方案 B） |
| 1.6 | S2 持久化选型 | **已完成**（E1 耐久 / E2 崩溃修复 / E3 撕裂尾 / E4 单写者；**D-008 已定**） |
| 1.7 | S3 模型适配 | **已完成**（假适配器跑通完整 turn 与工具路径；**D-009 已定**） |
| 1.8 | S4 压缩实现 | **已完成**（seam 与事件生命周期已核验；**D-010 已定**） |
| 1.9 | S5 Electron 打包与分发 | **已完成**（Electron 42 不受支持 + 闭包 840 MB；**D-011 已定**） |
| 1.10 | S6 取消与恢复 | **已完成**（`cancel → accepted`，`turn/end{aborted,user}`，部分输出保留，inbox 保留；**D-013 已定**） |
| 1.11 | 阶段 1 自主评审与出口结论 | **已完成**：**降级继续**（判据 2/3/4 不成立，5 待阶段 6，1 未判定） |

## 本阶段子任务（阶段 0，已完成）

| # | 子任务 | 状态 |
|---|---|---|
| 0.1 | 复核 DSH 事实基线（npm + tarball 源码 + git tag） | 已完成（D-018/D-019/D-020） |
| 0.2 | 锁定 DSH 版本与 commit | 已完成（D-018） |
| 0.3 | 梳理 Agent Runtime 完整调用链（代码级证据） | 已完成（`PHASE0_REPORT.md` §3.2） |
| 0.4 | 模块归属与耦合点 | 已完成（§3.3、§3.4、§3.5） |
| 0.5 | 持久化数据结构与迁移目录 | 已完成（§4） |
| 0.6 | 可重复测试基线（各包目录内运行） | **已完成**：opencode 分块 267/267 文件（3383 用例 / 142 失败）；core 207/2、core CI 子集 42/0、ui 32/0、app 328+14+315/0、desktop 205/0 |
| 0.7 | 功能迁移清单 | 已完成（§7） |
| 0.8 | 性能基线 | **已完成（进程级）**：5 次隔离冷启动（冷启动中位数 5531 ms、ready RSS ≈457 MiB、请求后 RSS 791–1181 MiB、`/session` 12.2 ms、SSE 首字节 14.5 ms）；TTFT/吞吐/工具延迟/并发/8h 内存因无 provider 凭据**未执行**（§6.2） |
| 0.9 | 风险清单更新 | 已完成（R-18…R-36） |
| 0.10 | 阶段 0 报告 | **已完成**（§1–§9 全部填充） |
| 0.11 | D-005 附件资产改造是否并入本分支 | **已决策**（D-005：只并入读取容错最小修复，资产层放阶段 4） |
| 0.12 | 构建基线 | **已完成**：typecheck 12/12；`turbo build --continue` 7/9（console-app 缺 mp4、desktop 因任务顺序竞争）；desktop 单独顺序构建 exit 0（§5.4） |

## 已完成事项

- 创建基线分支 `exp/harness-base-switch`（基于 `origin/dev` @ `ea7f75d0a`）。
- 完成 DSH 底座事实调研与本仓库现状盘点。
- 产出任务书 V1.0；V1.1 原文缺失，按 D-017 处理。
- 建立本任务文档骨架与阶段 1 spike 任务卡（`SPIKES.md`），并按 D-020/D-021 修正 S1/S2/S4 检查项。
- **阶段 0（本次）**：DSH 版本锁定（D-018）、npm dist-tag 陷阱（D-019）、协议事实偏差（D-020）、DSH 源码级偏差与集成约束（D-021）、任务书 V1.1 缺失处理（D-017）、产品层契约不变确认（D-004）、四份代码审计、`bun turbo typecheck` 基线（12/12 包通过）、S1 spike 依赖安装验证（pnpm 11.28.5 成功、npm 失败）、**D-005 决策**（含「历史消息 400」缺陷的代码级根因复核）。
- 修正文档中的两处事实表述：`dshBin` 启动选项**存在**且 client 与 `@deepseek-ai/dsh` 要求**版本字符串完全相等**（此前「无 bundled-runtime resolution」措辞易被误读为无 `dshBin`）；协议方法数与 server→client 请求类型按 `protocol-0.2.2-rc.5-types.d.ts` 逐条对齐。

## 未完成事项

（本节原为阶段 0/1 的遗留清单，已被后续轮次取代；当前未完成项以本文件末尾「第十三轮 M8」与 `RISK_REGISTER.md` / `RELEASE_CHECKLIST.md` §13 为准。）

## 代码变更

- 无代码变更。`git diff origin/dev` 为空；工作区仅有未跟踪的 `docs/goal/`（按 **D-022** 只提交本任务产出，保留用户既有的 `docs/goal/统一附件资产管理与历史数据兼容改造.md` 为未跟踪）。

## 测试结果

- `test/runtime`（含真实 DSH 集成）：**91 pass / 8 skip / 0 fail**（矩阵与工具桥需独立进程，各 6 / 4 pass）
- `test/permission` + `permission-task`：**113 pass / 0 fail**（含新增的审批持久化回归）
- `test/server`：242 pass / 12 fail（基线 251/15，**无新增失败**）
- `packages/opencode` / `packages/app` typecheck：通过

- `bun turbo typecheck`（仓库根，12 个包）：**12 successful / 12 total，exit 0**（`~/dsh-spikes/baseline/turbo-typecheck.log`）。
- `packages/opencode` `bun typecheck`：无错误输出（`~/dsh-spikes/baseline/opencode-typecheck.log`）。
- `packages/opencode` 单进程全量 `bun test`：**SIGABRT（exit 134）**，31/267 文件后中止，无汇总（R-26）。
- `packages/opencode` **分块基线（267/267 文件，3383 用例，142 失败，0 error）**：失败分类 A 模型目录离线 46 / B 宿主机配置 11 / C 双后端契约漂移 15 / D 测试隔离缺陷 20 / E fork 行为漂移 15 / F 时序敏感 10 / G 其它 25。汇总：`~/dsh-spikes/baseline/chunks/aggregate.md`。
- 其他包：core 全量 207/2 失败、core CI 子集 42/0、ui 32/0、app `test:ci` 328/0、voice 14/0、studio 315/0、desktop 205/0（`~/dsh-spikes/baseline/other/summary.tsv`）。
- 全部失败均为 `origin/dev@ea7f75d0a` 既有失败（本分支对 tracked 文件零改动）。
- 构建基线：typecheck 12/12；`turbo build --continue` **7/9**（失败：console-app 缺 `opencode-min.mp4`、desktop 因 `turbo.json` `build.dependsOn: []` 与 `opencode#build` 的 `rm -rf dist` 竞争）；**desktop 单独顺序构建 exit 0**（§5.4、R-34/R-36）。SDK 生成物与 schema 不同步（缺 `memory.batch_tokens`），已还原（R-35）。
- 性能基线（`~/dsh-spikes/baseline/perf/results.tsv`，darwin-x64，5 次隔离冷启动）：冷启动 min 3546 / 中位 **5531** / max 5654 ms；ready RSS 中位 457 MiB；请求后 RSS 791–1181 MiB；`GET /session` 中位 12.2 ms；SSE 首字节中位 14.5 ms；空库 `opencode.db` 4 096 B + WAL ≈404 KB。TTFT/吞吐/工具延迟/并发/8h 内存**未执行**。

## 遇到的问题 / 修复情况

- `npm install` DSH 依赖失败（ERESOLVE）→ 改用 `corepack pnpm@11.28.5 install --ignore-scripts` 成功（599 包）。登记为 R-22。
- 任务书 V1.1 原文缺失 → D-017 决定以「V1.0 + 迁移文档包」为规范基线。
- 基线脚本缺陷：第一版 `run-chunks.sh` 的根目录块传入 `test`（会单进程重跑全量并再次 SIGABRT）→ 中止该脚本，改为 `run-chunks2.sh` 按路径显式传入根目录测试文件。
- 单进程全量与分块结果不一致（如 `test/file/watcher.test.ts` 全量 1 失败 / 分块 5 失败）→ 记录为时序敏感/不稳定用例，阶段 9 需单独 triage。
- `control-plane`/`prompt` 的 20 个 ENOENT 失败 → 用单文件复现 + 临时插桩定位为**测试隔离缺陷**（临时目录删除后后台 fiber 仍以其为 `cwd`）；插桩与临时文件已全部还原，`git status` 仅剩 `?? docs/goal/`（R-32）。
- `perf.sh` 第一版在 zsh `set -u` 下因单条 `local a=… b=$a` 报 `parameter not set`、且 `pkill` 清理不可靠导致挂起 → 重写为「启动前校验端口空闲 + 按监听 pid 确定性回收」，重跑得到干净数据。
- `turbo build` 副作用修改了 tracked 文件 `packages/sdk/js/src/v2/gen/types.gen.ts` → 已 `git checkout` 还原，并把「生成物与 schema 不同步」登记为 R-35。

## 下一阶段任务（阶段 1 剩余）

1. **S2 持久化**：基于 A-8 的 JSONL v4 + zstd + 单写者锁布局，实测耐久（`append` vs `flush` 边界）、单写者冲突、崩溃修复（`openTurnClosers` / `interruptedTurnClosers`）、fork（`inheritedEventCount`）、格式演进（v0→v4 迁移链）、回滚；给出 D-008 结论。
2. **S3 模型适配**：`LlmAdapter` + `ctx.llm.registerAdapter` 桥接 AI SDK v6；先覆盖快照内的 `w3`（OpenAI 兼容）与 config/插件来源，保留 `BUNDLED_PROVIDERS` 可激活；给出 D-009。
3. **S4 压缩**：读 `docs/subsystems/compaction.md` 与 `packages/compaction/*`，评估 octo `CompactionEngine` provider 包装现有 1684 行实现的等价性；给出 D-010。
4. **S5 Electron 打包**：Node/pnpm 随包、体积与冷启动增量、签名公证、原生模块；**必须写明 ARM64 与 Windows 只能靠 CI/专用机器**（R-33）；给出 D-011。
5. **S6 取消与恢复**：基于 `sessionController.cancel` + `subagents/interruptByUser` 实测取消语义（冷 session、子 session、保留 inbox），给出 D-013。
6. 阶段 1 自主评审 + 出口结论（通过 / 降级继续 / 终止）。

## Git 状态

```text
## exp/harness-base-switch...origin/dev  [ahead 1]
?? docs/goal/统一附件资产管理与历史数据兼容改造.md   # 用户既有未跟踪文档（D-022）
```

阶段 0 提交：`0e50a003e feat(harness): 阶段 0 — 代码审计与基线`

---

## 第十一轮生产交付（2026-12-16 起）

**任务书：** `docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md`
**分支 HEAD：** `cfc4031debd8d84b7ed5336be3b7ed0b958f66d3`（2026-12-16 21:00:14 +0800）
**主线基线：** `origin/dev` = `e0b2600b407f1862f8b5d6fa01d6a4070348f06a`；merge-base `aab55d6d88e9ed2ba8537ca394c9fbf941b05c84`；ahead 179 / behind 132
**验证主机：** macOS 26.5 **arm64**（与上一轮 x86_64 主机不同，性能数据不可直接对比）
**环境详情：** 见 `BASELINE.md`

### M0 基线与主线收敛（进行中）

| # | 子任务 | 状态 | 证据 |
|---|---|---|---|
| M0-1 | 记录基线（HEAD / origin-dev / merge-base / 工具链 / DSH 版本 / 测试命令） | **已完成** | `BASELINE.md` |
| M0-2 | 读取既有决策与风险账本 | **已完成** | 本文件 + `DECISIONS.md` / `RISK_REGISTER.md` |
| M0-3 | 分析 origin/dev 缺失的 132 个提交并分类 | **已完成** | `DEV_SYNC_MATRIX.md`（96 单亲 + 36 merge；67 个重叠文件，41 个分叉） |
| M0-4 | worktree 试合并，产出冲突清单 | **已完成** | `TRIAL_MERGE_CONFLICTS.md`（23 文件 / 57 冲突块） |
| M0-5 | 类型检查与测试失败基线 | **已完成** | typecheck exit 0；`test/runtime` 真实 DSH 下 **216 pass / 16 skip / 0 fail**；两组 opt-in 各 6 pass |
| M0-6 | 为 B01–B18 补充缺失复现用例 | **已完成** | 5 个 runtime 复现文件（46 pass / 0 fail）+ 前端 `session-task-plan.repro.test.tsx`（4 pass / 0 fail）；B01–B13、B15、B17 全部复现；B14 复现 7 例 + 2 例已满足；B13 升级为 blocking；新增 B18 |
| M0-7 | 输出 BASELINE / DEV_SYNC_MATRIX / TEST_MATRIX | **已完成** | `BASELINE.md`、`DEV_SYNC_MATRIX.md`、`TRIAL_MERGE_CONFLICTS.md`、`TEST_MATRIX.md` |

**M0 结论（2026-12-16）：完成。** 验收核对：每项主线差异有处理决定与证据（`DEV_SYNC_MATRIX.md`）；试合并结论与冲突清单已记录（`TRIAL_MERGE_CONFLICTS.md`）；未覆盖任何未提交用户代码（工作树仍仅有未跟踪的 `docs/` 与 `.tmp/`）；初始可复现失败已明确（`TEST_MATRIX.md` §2，全部以 `test.failing` 钉住）。

### M1 身份、权限与任务执行契约（已完成，待人工检查点确认）

设计：**D-114**。落地：plan 工具宿主化 + 统一授权 + 一次性确认授权 + 可信签收 + MCP 宿主代理 + DSH 侧权限规则。

| # | 步骤 | 缺陷 | 状态 | 证据 |
|---|---|---|---|---|
| M1-1 | 移除模型侧 `force`（工具 schema + bridge 路由，含 GET 查询串） | B01 | **已完成** | `repro-authz` 3 例已翻转为 `test` 并通过 |
| M1-2 | plan 工具迁到宿主 `ToolRegistry` 并经 tool bridge 暴露；DSH env 不再含 task bridge 坐标；五 bridge 独立 token；移除控制面 `/tasks/*` 往返 | B03 / B17 | **已完成** | `repro-authz` B17 两例翻转通过；集成测试改为「宿主工具已注册 + 宿主驱动计划」 |
| M1-3 | 统一授权判定（owner / 父链委派 / workspace / attempt+fence），未知映射 fail-closed | B03 | **已完成** | `repro-authz` B03 3 例翻转通过；`m1-authz.test.ts` 5 例通过 |
| M1-4 | plan 身份口径统一为产品 ID + DSH 映射（含历史记录） | B06 | **已完成** | `repro-session` B06 2 例翻转通过；采用**双向解析**而非数据重写（无需迁移，历史 DSH id 与新产品 id 均可解析，未映射 id fail-closed） |
| M1-5 | 签收身份可信化 + 模型侧路径强制宿主证据（Hono 与 Effect 双后端） | B15 | **已完成** | `repro-authz` B15 2 例翻转通过 |
| M1-6 | MCP bridge 宿主代理化（凭据不下发、withheld 判定、审计） | B18 | **已完成** | `mcp-bridge.test.ts` + `fix-b18-mcp-bridge.test.ts` 13 pass；DSH 集成用例通过 |
| M1-7 | session ruleset 接入 DSH 审批与 tool bridge、未知 agent fail-closed、alias deny 修正、`extract_document` 路径边界 | B14 | **已完成** | `repro-permission` 7 例翻转通过 + 2 例已满足 |
| M1-8 | M1 验收与阶段检查点 | — | **待用户确认** | 见下方验收核对 |

**M1 验收核对（任务书 M1）**

| 验收项 | 状态 | 证据 |
|---|---|---|
| 跨工作区、未知 session、非委派 child、旧 fence、伪造审批全部被拒绝 | ✅ | `repro-authz`（B03/B15/B17）、`m1-authz`（stranger / anonymous） |
| 合法子 Agent 可领取且只可处理自己的步骤 | ✅ | `m1-authz`：父链委派可 claim/checkpoint，resume/cancel 被拒；未委派会话全部被拒 |
| 不同 DSH/Octo ID 的 fork/native/历史计划仍可运行 | ✅ | `planOwner` 双向解析；`repro-session` B06 两例通过 |
| 一条授权只能消费一次 | ✅ | `forceGrant` 一次性 + 限时；`m1-authz` 两例通过 |
| 模型侧进程即使拿到任一 bridge token 也无法越权访问 task bridge | ✅ | task bridge 坐标不再下发；全部路由需可解析会话 + 授权判定 |
| 迁移可回滚 | ✅（本轮无数据重写） | 采用双向解析，历史记录零改写；新增列迁移 `20261216135839_runtime_session_map_parent` 为可空列，回滚即忽略 |

**M1 期间的行为变化（需知会）**

1. 模型侧不再有 `octo_plan_*` 直连插件；这些工具现在经 tool bridge 暴露，受 agent/session 规则与审批约束。
2. DSH 控制面的 `/tasks/*` 转发与 `control.ts` 的 `plan*` 方法已移除（宿主直接驱动计划）。
3. 模型侧完成任何需要验收的步骤都必须有宿主记录的 evidence（不再只限 sideEffect）；模型自述只能作为说明。
4. 人工签收的 approver 由宿主本机操作者身份生成，客户端字段被忽略。
5. 工作区外**不存在**的路径，`extract_document` 现在会先请求 `external_directory` 授权（之前直接回「未找到文件」）。

### M2 多 Agent 实际执行与 Evidence 闭环（进行中）

| # | 步骤 | 缺陷 | 状态 | 证据 |
|---|---|---|---|---|
| M2-1 | 工具事件保留 turn/step（归一化层不再丢弃关联键） | B05 | **已完成** | `src/runtime/events.ts` |
| M2-2 | 证据在 **tool call 开始时**绑定 attempt；调用缓存按 session 分区；映射晚到时按调用开始时间补绑 | B05 | **已完成** | `repro-evidence` B05 三例翻转通过 |
| M2-3 | claim 绑定 worker session / turn / step，并在属主与执行会话两侧登记；新增 `claimsForSession` | B05 | **已完成** | `src/runtime/task-plan.ts` |
| M2-4 | checkpoint 强制 fence；interrupt/resume/cancel 只清理本 plan 的 claim | B09 | **已完成** | `repro-recovery` B09 三例翻转通过 |
| M2-5 | 不合成 exitCode：只有真实退出码才是 command 证据；模型侧 manual/external 判定被拒 | M2 | **已完成** | 新增「M2 exit codes are never synthesized」两例 |
| M2-6 | 子会话按需补齐产品映射（tool bridge 首次调用时从 DSH 注册表解析，含父链） | M2 | **已完成** | `src/runtime/session-resolve.ts` + `service.ts` 注入 |
| M2-7 | 真实 DSH 双子代理并行委派验收测试 | M2 验收 | **已完成** | `test/runtime/m2-delegation.integration.test.ts` 7 例全绿 |
| M2-8 | 真实 DSH 暴露的三个缺陷修复（退出码读取 / kind 收敛 / turn-step 消歧） | M2 | **已完成** | 见提交 `6271bd9be`；证据按类型选取、控制类工具不自证 |

**M2 已落地行为**

- 证据归属不再靠「结果到达时的 activeClaim」猜测：调用开始即绑定，迟到结果仍归属旧 attempt；歧义（多 claim 且 turn/step 无法消歧）时不记录而不是猜。
- 任何需验收的步骤在模型侧都必须有宿主证据；声称命令验证时必须是真实 `exitCode=0` 的 command 证据；`manual`/`external` 只能走产品签收。
- checkpoint 属于单个 attempt（旧 fence 被拒）；暂停/恢复/取消不再影响同 session 的其它计划。

### M3 长程任务调度、暂停、恢复与幂等（进行中）

| # | 步骤 | 缺陷 | 状态 | 证据 |
|---|---|---|---|---|
| M3-1 | 暂停/继续必须等真实停止确认；plan 生命周期相位 | B02 | **已完成** | `abortAndConfirmSession`；Hono + Effect 双后端；`repro-recovery` B02 两例翻转 |
| M3-2 | 按 attempt 的租约、心跳与真实执行者；逐 attempt 恢复 | B04 | **已完成** | `runtime-registry` + claim 记录 executorPid/lease；checkpoint 续租；`repro-recovery` B04 三例翻转 |
| M3-3 | auto-continue 恢复代次；sweep 真正调度 | B08 | **已完成** | `recoveryEpoch` + 幂等键含代次；`repro-recovery` B08 一例翻转 |
| M3-4 | mutation 的 fence 与作用域 | B09 | **已完成** | 见 M2-4 |
| M3-5 | idle 记账按标记释放 | B10 | **已完成** | `markRuntimeIdle` 只在有标记时递减；`repro-recovery` B10 一例翻转 |
| M3-6 | 监督器触发：启动 / 周期（60s）/ runtime 退出 | M3 | **已完成** | `service.ts`：启动恢复、60s 扫描、DSH 退出即恢复并续跑 |
| M3-7 | 持久化 dispatch 记录、退避、可取消 | M3 | **已完成** | `runtime_dispatch` 表 + `Dispatch`；暂停/取消取消待发调度；扫描重试到期 dispatch |
| M3-7b | 会话 idle 触发续跑 | M3 | **已完成** | `onSessionIdle` 检查停滞计划并提交续跑（同代次只一次） |
| M3-7c | 网络/额度恢复触发 | M3 | **部分** | 提交失败按 30s→10m 退避由扫描重试；额度/网络错误的专门分类尚未做 |
| M3-8 | 步骤 interrupted/recovering 状态；连续三次崩溃恢复验证 | M3 | **已完成** | 步骤级 `state`（`recovering` / `queued_after_interruption` / `awaiting_confirmation`，M8 起另有 `awaiting_disposition`）已实现；连续三次崩溃恢复见 `m3-recovery.integration.test.ts`。（此前同一编号的两行状态互相矛盾，已合并。） |

**M3 已落地行为**

- 暂停/继续不再把「cancel 的 ACK」当成「真实退出」：未确认时 plan 停在 `pausing`/`resuming`，attempt 保持原状、不可重排、不可重新领取，响应返回 `stop-unconfirmed`。
- attempt 的存亡由「执行者进程 + 心跳租约」决定，宿主 pid 仅作诊断；checkpoint 即心跳。
- 恢复只动真正失联的 attempt；同计划里仍在执行的步骤不受影响。
- auto-continue 按恢复代次幂等：同代次去重，新代次可再次续跑。
- 恢复上界：租约 180s、扫描 60s、DSH 退出即时触发。

### M4 会话生命周期、历史及对话 UI 契约（进行中）

| # | 步骤 | 缺陷 | 状态 | 证据 |
|---|---|---|---|---|
| M4-1 | 删除会话只删会话，不停共享 Runtime；turn 取消需确认 | B07 | **已完成** | `repro-session` B07 三例翻转通过 |
| M4-2 | 模型迁移只重绑目标会话；旧 runtime 仅在无人使用时才停 | B07 | **已完成** | 同上（迁移用例） |
| M4-3 | 投影刷新容忍 DSH 已删除的会话（不再把 404 变成 500） | B07 | **已完成** | `read-model.ts` |
| M4-4 | 实时流式按 attempt 生效（每 turn 首个 step 之后不再被静音） | B13 | **已完成** | `repro-evidence` B13-1 翻转通过 |
| M4-5 | 历史与实时投影的 id/role/parentID/created 一致 | B13 | **已完成** | `repro-evidence` B13-2 翻转通过 |
| M4-6 | 已物化会话的历史丢失显性化（不再伪装成空页） | B12 | **已完成** | `repro-session` B12-1 翻转通过；`materialized` 列 + 迁移 |
| M4-7 | idle 记账、长任务续租与 LRU 保护 | B10 | **已完成** | 见 M3-5 |
| M4-8 | 模型 catalog（reasoning id/name、128k fallback、显式 limit、provider 认证与失败提示）复核 | — | **待做** | 需真实 provider 才能最终确认 |
| M4-9 | 长历史 25k/50k 分页与恢复、断线重连、GLM reasoning 真实回归 | — | **待做** | GLM 需真实凭据（BLOCKED） |

**M4 已落地行为**

- 删除会话 = 取消并确认该会话的 turn + 清理它自己的日志目录与产品引用；同 runtime 的其它会话不受影响，也不会被复活。
- 模型切换不再被「同进程其它会话忙碌」静默吞掉；旧进程只有在没有任何会话绑定且无在飞 turn 时才停。
- 实时流式按 attempt 记账：同一 turn 内后续 step 的回答同样实时出现。
- 实时与历史使用同一条投影边界（含 tool 事件的 durable 时间），同一段日志两边的 `created`/id 一致。
- 会话是否物化由宿主记录；已物化会话的日志缺失会抛出可诊断错误，而不是返回空历史。

### M6 主线最终集成、真实端到端验收及发布（进行中）

集成分支：`exp/harness-integration`（本地，未推送、未合入 dev）；合并提交 `e1b9dbfeb`（双父 `442c8650c` + `e0b2600b4`），决策见 **D-115**。

| # | 步骤 | 状态 | 证据 |
|---|---|---|---|
| M6-1 | 与 origin/dev 三方集成（23 冲突按能力合并） | **已完成** | 合并提交；`bun typecheck`（opencode + app）通过；`test/runtime` 300 pass / 0 fail |
| M6-2 | SDK 重新生成 | **已完成** | `./packages/sdk/js/script/build.ts`；保留 `ScheduleUpdatePayload.model?: … | null` |
| M6-3 | model-status 采集点迁移到 DSH 模型桥 | **已完成** | `runtime/model-bridge.ts` + `runtimeParentSessionForDSH` |
| M6-4 | 桌面打包（macOS arm64） | **已完成** | 修复 `afterPack` 架构比较缺陷后打包成功；`verify-packaged-runtime` 通过 |
| M6-5 | 随包 DSH 启动与退出验证 | **已完成** | Electron 42 冒烟：control plane 正常、`usesBundledNode=true`、`childExitsWhenParentCloses=true` |
| M6-6 | 全量套件回归对比 | **已完成** | 集成树 128 失败（基线 125）；差异中 4 个 HttpApi/1 个 provider 为既有不稳定用例，bus/perf-log/memory 单跑通过（bus 用例已按 dev 的快照事件更新） |
| M6-7 | 真实模型矩阵（DeepSeek/GLM 等） | **BLOCKED** | 需真实凭据 |
| M6-8 | Windows 打包与运行 | **BLOCKED** | 无 Windows 环境 |
| M6-9 | 性能包线与 dev A/B（p95、25k/50k 恢复、RSS） | **待做** | 需与 dev 同机对比 |
| M6-10 | CI 门禁检查、灰度/回滚手册、最终合入建议 | **待做** | 合入需用户授权 |

### 本轮新增环境事实

- **真实 DSH 运行时已在本机跑通**：`@deepseek-ai/dsh@0.2.2-rc.5` 安装于 `.tmp/dsh`，Node v24.22.3 取自本机 DSH 应用并复制到 `.tmp/node24`。
- **已解决阻塞**：宿主 Node 与 npm 下载的 `.node` 原生模块签名 Team ID 不一致，`dlopen` 报 `different Team IDs`；对两者做 ad-hoc 签名后正常。属本机环境问题，非仓库缺陷，但会阻塞所有真实 DSH 验证。
- 默认 `test/runtime` 的 91 个 skip 全部由缺少 `OCTO_DSH_BIN` 引起；剩余 16 个 skip 由 `OCTO_TOOL_BRIDGE_TEST` / `OCTO_MODEL_MATRIX_TEST` 未开启引起，两组均已验证可跑通且通过。

### 待人决策点（来自试合并分析，M6 集成前必须确认）

| # | 取舍 | 现状 |
|---|---|---|
| A | 定时任务模型是否必选 | dev 必选 + 预填；DSH 分支允许 `model: null` 清除覆盖 |
| B | perf 遥测生产默认值 | DSH 分支生产默认关；dev 仅 `=0` 关闭（默认全量上报） |
| C | 递归文件索引默认上限 | DSH 分支硬编码 500；dev 5000 + `artifact.recursive_limit` 可配置 |
| D | schedule 历史是否常驻拉取 | DSH 分支懒加载；dev 常驻并据此置灰「立即运行」防重复 |
| E | DSH runtime fork 是否支持 `title` | dev 服务层已支持；DSH 分支 runtime 路径未传 |

详细依据见 `TRIAL_MERGE_CONFLICTS.md` §高风险项与取舍点。

---

## 第十三轮 M8（2026-12-17）

**任务书：** `docs/goal/OctoAgent_DSH_M8代码评审与优化任务书_20261217.md`（逐阶段记录见其 §11）
**基线：** `87804189a`（`docs(M6): R-94 受控验证`）；**改动全部在工作区，未提交、未推送、未合入 dev。**
**环境：** macOS arm64；真实 DSH `0.2.2-rc.5`（`.tmp/dsh`）+ Node `24.22.3`（`.tmp/node24`）。

| 阶段 | 内容 | 状态 | 证据 |
|---|---|---|---|
| M8-0 | P0：B-01 越权、B-03 resume 重排、M8-01/02/03 Dispatch/Receipt 权威状态 | 已完成 | 任务书 §11；`test/runtime/m8-reliability.test.ts` |
| M8-A | B-02 父链、B-04 删除清理、B-05 bridge 健壮性、B-06 列表分页、B-10 事件串行 | 已完成 | 同上 + `m8-b05-bridges.test.ts` / `m8-b10-event-order.test.ts` |
| M8-B | M8-04 停止确认原语与 cancelling、M8-05 副作用人工处置 | 已完成 | `test/server/agent-tasks-stop.test.ts`；SDK 已重新生成 |
| M8-C | M8-06 实例身份、M8-07 持久化路由 | 已完成 | 迁移 `20261217143000_runtime_dispatch_reconciliations`、`20261217160000_runtime_session_map_route` |
| M8-D | B-07 打包、B-08 CI、B-09 分页；M8-08 真实 DSH 回归 + 六个 dispatch 窗口 SIGKILL + 多宿主 sweep | 已完成 | `TEST_MATRIX.md` §28；`script/verify-dispatch-crash.ts` |
| M8-E | UX-01 多计划、UX-02 Agent 拓扑、UX-07 操作体验 | 已完成 | `packages/app` 任务中心 26 pass / 0 fail |
| M8-F | 兼容矩阵、文档同步、范围内打包验证 | 收尾中 | `test/runtime/capability.test.ts`；`RELEASE_CHECKLIST.md` §13 |

**当前测试口径（2026-12-17，工作区）**：`test/runtime`（真实 DSH）444 pass / 8 skip / 0 fail（60 文件）；无 DSH 350 pass / 143 skip / 0 fail；`test/server` 277 pass / 11 fail（全部属于 HEAD 基线失败集合）；`packages/desktop` 217 pass / 0 fail；`packages/app` 任务中心 26 pass / 0 fail；opencode / desktop / app typecheck 通过。

**M8 遗留（未在本轮解决）**：工具级副作用去重（R-10）；占位符回执窗口（`begin` ↔ `commit`）的真实崩溃注入；`needs-operator` / `blocked` 与 M8-05 处置入口的产品 UI；UX-03/04/05/06（按 D-M8-02 移出本轮）；R-92 / R-93 性能预算（用户已决定不优化）；8h soak、签名公证、Windows（范围外）。

## 第十四轮 M9（2026-12-17，可靠性收口与多 Agent 工作台）

依据 `docs/goal/OctoAgent_DSH_M9可靠性收口与多Agent工作台任务书_20261217.md`（综合 GPT 评审与独立复核）。**M9-0…M9-E 与 M9-J 已完成；M9-F…M9-I（产品建设）未开始。**

| 阶段 | 内容 | 状态 | 证据 |
|---|---|---|---|
| M9-0 | P0：submit/stop 协调、停止确认、路由持久化、UI 危险入口 | 已完成 | `test/runtime/m9-submit-gate.test.ts`、`m9-stop-and-route.test.ts`、`test/server/m9-agent-tasks-ownership.test.ts` |
| M9-A | 恢复与状态机（accepted 恢复、unknown 对账、代次、已取消、agentAvailable、busy） | 已完成 | `test/runtime/m9-recovery.test.ts` + `m9-stop-and-route.test.ts` |
| M9-B | 模型切换与 DSH 模型目录、图片 | 已完成 | `m9-stop-and-route.test.ts`（M9-11）、`model-bridge-plugin.test.ts` / `model-bridge.integration.test.ts`（M9-12） |
| M9-C | 删除、模型侧 cancel、preset 权限、control-plane、归属一致 | 已完成 | `m9-preset-rules.test.ts`、`m9-control-plane.test.ts`、`m9-agent-tasks-ownership.test.ts`、`m9-stop-and-route.test.ts`（M9-13） |
| M9-D | 任务 UI 安全操作闭环（dispose、重试确认、幂等键、签收、异步状态、可见性） | 已完成 | `packages/app`（任务中心 + context）294 pass / 0 fail |
| M9-E | 归属、分页与 Desktop | 已完成 | `plan-runtime.m9.test.ts`、`session-task-plan.m9.test.tsx`、`packages/desktop` 241 pass / 0 fail |
| M9-F…M9-I | Agent Instance 数据模型、拓扑/DAG/Inspector/Timeline、交付中心、统计与全局任务中心 | **未开始** | 需 D-M9-02（工作台形态）确认后另行排期 |
| M9-J | 工程性与账本 | 已完成 | `m9-tool-bridge-abort.test.ts`、`m9-control-plane.test.ts`、`process.test.ts`、本节与 `TEST_MATRIX.md` §29 |

**当前测试口径（2026-12-17，工作区）**：`test/runtime`（真实 DSH）**504 pass / 9 skip / 0 fail**（66 文件）；无 DSH **394 pass / 162 skip / 0 fail**；`test/server` 287 pass / 11 fail（与 M8 HEAD 基线 275 pass / 13 fail 相比**无新增失败**，基线中的两个超时用例本次通过）；`packages/desktop` 241 pass / 0 fail；`packages/app`（任务中心 + context）294 pass / 0 fail；opencode / desktop / app typecheck 通过；SDK 已重新生成（`session.delete` 增加 409）。

**M9 遗留**：

- M9-F…M9-I（Agent Instance、四视图、交付中心、统计、全局任务中心）未开始；
- MCP 列表的 per-session 作用域在生产不生效（R-106）；
- 模型侧 cancel 只进入 `cancelling`，最终取消仍需产品确认（R-107）；
- 本机没有 runtime 服务该会话时仍允许删除（R-108）——**M10-0-1 已改**：查询失败（`unavailable`）与未确认（`unconfirmed`）一律拒绝删除，`no-runtime` 需磁盘证据且日志改移入 `<DSH_HOME>/.octo-deleted` 可恢复；跨宿主真租约探测仍 BLOCKED；
- `octo-task-bridge` 已标记废弃但仍在 staging 清单（R-109）；
- 工具桥取消信号在 Bun 测试运行器下无法端到端验证（R-110）；
- 既有遗留不变：R-92 / R-93 / R-94（长历史）、8h soak、签名公证、Windows、真实用户 DB 迁移演练。

### M9-38 补登（2026-12-18，M10-0-8）

**M9-38（实时流与 commit 竞争）在 M9 轮既未执行、也未登记为遗留** —— M9 任务书 §12（`:290`）要求
「改为记录该会话流已过期直到下一个 attempt/turn 开始」，代码中只有 `state?.attemptID ?? ""` 的空 attempt 标记；
M9 任务书 §19 执行记录、提交说明 `02bd77c9c`、`PROGRESS.md`、`TEST_MATRIX.md`、`RISK_REGISTER.md` 均未提及该条目。
**M10-0-8 已补做闭环**：`event-bridge.ts` 新增会话级流过期标记（assistant commit 抢先且无 live 行时置位，携带 commit 的
`seq` + `turn/step`；`part.delta` 命中即丢弃；由更晚 `seq` 的 `turn.started` / `step.started` 或 turn/step 严格更晚的
`attempt.start` 帧解除；commit 无 turn/step 时不置位以保住 B13-1），并把 per-attempt 抑制改为无条件。
证据：新增 `test/runtime/m10-0-8-stale-stream.test.ts` 6 条，基线 0 pass / 6 fail（exit 1）→ 修复后与相邻套件合跑
50 pass / 0 fail（exit 0）。详见 `m10/M10-0-8.md`。

## 第十五轮 M10（2026-12-18，进行中）

依据 `docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md`（D1 升级 DSH 0.3、D2 工作台建在原生、D3 合入与工作台验收分离）。

| 阶段 | 内容 | 状态 | 证据 |
|---|---|---|---|
| M10-0 | 合入前 P0 复核与已失效能力修复（8 条） | **已完成** | `m10/M10-0-1_M10-0-2.md`、`M10-0-3.md`、`M10-0-3b.md`、`M10-0-4.md`、`M10-0-5.md`、`M10-0-6.md`、`M10-0-7.md`、`M10-0-8.md`；四向核对见 `m10/README.md` |
| M10-A | 可靠性与安全补强（10 条） | **已完成** | `m10/M10-A-1_M10-A-3.md`、`M10-A-2_M10-A-5.md`、`M10-A-4_M10-A-8.md`、`M10-A-6_M10-A-7.md`、`M10-A-9.md`、`M10-A-10.md`；R-101 部分关闭、R-103 / R-109 关闭、R-106 部分关闭 |
| M10-B | DSH 0.2.2-rc.5 → 0.3.0-rc.2 升级 | **B-1 已完成（只读 spike）**；B-2…B-6 未开始 | `m10/M10-B-1.md`（C.5 八项结论 + N1…N5）；**决策点草案 `m10/M10-B_decisions.md`（D-12 阻断项待裁决）** |
| M10-C | 能力对齐与去重（收敛到 DSH 原生） | **C-2 / C-3（部分，preset 漂移已接线）/ C-5 / C-6 已完成**；**C-1 推迟到 G3 之后**；**C-4 去重受 G3 约束** | `m10/M10-C-1.md`、`M10-C-2.md`、`M10-C-3_C-6.md`、`M10-C-3-drift.md`、`M10-C-5.md`、`M10-CORS.md` |
| M10-D | UI 体验与可达性补齐（10 条） | **D-1…D-7、D-9、D-10 已完成**（D-9 的服务端 `Last-Event-ID` 本轮补齐）；**D-8 终端面板待裁决** | `m10/M10-D-1_D-2_D-4.md`、`M10-D-3_D-5_D-7.md`、`M10-D-6_D-8_D-10.md`、`M10-D-9.md`、`M10-D-9-server.md`；AT-23 达成（单测） |
| M10-E…M10-H | Agent Instance / 四视图 / 交付中心 / 统计与任务中心 | **未执行（已逐条登记）** | **G3 → G2 之后**；15 个条目的未执行登记见 `m10/README.md`「M10-E…M10-H：未执行登记」，预案见 `m10/M10-E-H_plan.md` |
| M10-I | 与 dev 对齐 | **I-1 / I-2 / I-3 已完成**；**I-4 / I-5 已出预案（未集成）** | `m10/M10-I-1.md`、`M10-I-2_M10-I-3.md`、**`UI_PARITY.md`**、`m10/M10-I-4_M10-I-5.md`、`DEV_SYNC_MATRIX.md` §7–§7.1、`dev-sync-history.tsv` |
| M10-J | 发布验收与账本整改（6 条） | **J-4 / J-5 / J-6 已完成**；**J-2 分项复测已完成，8h soak 已启动（进行中）**；J-1（DMG/签名/GUI/Windows）、J-3（脱敏副本对账，**需授权**）未执行 | `m10/M10-J-2.md`、`M10-J-4.md`、`M10-J-5.md`、`M10-J-6.md`、`M10-migrate-restart.md`、`M10-migrate-remigrate.md`；`TEST_MATRIX.md` §32–§36 |

**当前测试口径（2026-12-18，串行，含 M10-A + M10-D + M10-C 部分 + J-4；第一百一十八批升级 spike 后刷新）**：`test/runtime`（真实 DSH）**643 pass / 9 skip / 0 fail**
（652 用例 / 94 文件；**exit 0**；**0.2.2-rc.5 与 0.3.0-rc.2 数字相同**；第一百三十五～一百三十七批整合后重跑，见 `TEST_MATRIX` §43；此前记录 640 / 649 → 升级 spike 时 639 / 648）；基线树 `02bd77c9c` 同命令 504 pass / 9 skip / 0 fail（513 / 66）。`test/server` **310 pass / 1 todo / 11 fail**（**DSH 模式口径**，第一百一十九批首次测量；0.2.2 与 0.3 **数字相同**；5 条为已知 UI fallback，**另 6 条为新发现的 DSH 模式缺口**（含 Studio 画布丢 `studio_mode`/幂等键，见 R-165）；**in-tree 口径仍为 316 pass / 1 todo / 5 fail**，第三十二批复跑，含新增 2 条 CORS origin 用例，**无新增失败**）
（**干净基线 288 / 1 / 10**，无新增失败且净修 3 条；注：此前记录的基线 287/1/11 含 worktree 缺 `models-snapshot.js` 造成的伪失败）；
`packages/app` 全量 `./octoapp` **2054 pass / 278 fail / 3 errors**（2332 用例 / 219 文件；**fail 与 errors 与基线一致**；pass 2044 → 2054 = `sec-win` +5（预览沙箱）+ `c1-impl` +5（runtime-composition）；第一百三十五～一百三十七批整合后重跑）；
`packages/desktop` **320 pass / 0 fail**（31 文件 / 798 expect；**第一百三十五～一百三十六批** D-SEC-1①/3②/4①+②/5①/6-4① 落地后整合重跑；此前 271 / 27 / 664 → 243 / 26 / 637）；opencode / app / desktop / **sdk-js** `bun typecheck` 全部通过；
**注（第三十二批）**：近几批改过 adapter/events/instance CORS/make/plan-runtime/entry/i18n/preview-server，已复跑 **server 全量 316/1/5、desktop 全量 243/0、app 全量 2044/278/3（失败数与基线一致）、agent-task-center 目录 100/0、事件定向套件 24/0、三个包 typecheck 全绿**；**唯一未重跑的是全量 `test/runtime`（会拉起真实 DSH，soak 期间不跑）——636/9/0 仍是第六批数字，待 soak 结束后重跑刷新**（见 `TEST_MATRIX.md` §37）；
**完整打包（`--dir`）验证通过**（`PACKAGED_RUNTIME ok true`，安装包不含 `octo-task-bridge`）。

**M10 本轮遗留与未执行**：

- M10-0-1：跨宿主真租约探测 BLOCKED（Node/Bun 无 flock），以 15s 近期写入窗口 + 可恢复移动替代；**真实双宿主 AT-21 未跑**；
- M10-0-5：`needs-operator` 为纯前端终态（无后端持久化 / 人工队列，刷新即丢）；`missing` 仍映射 `unknown`；
- M10-0-6：make 页 spinner 分支**已接入**错误态（第二十三批，AT-18 升为达成）；「已加载但为空 + 有错误」空态分支未包 gate；页面级接线无自动化测试；
- M10-0-7：账本中「迁移器只有测试调用」的表述未更新（需授权）；未做设置页入口与运行中应用互斥检测；
- M10-A-1：忙时切换排队**仅内存**（重启丢意图）；「切换待生效」**UI 未接线**（R-120）；
- M10-A-2：顶层会话 MCP 可见范围仍为工作区级（已 UI 明示，R-124）；
- M10-A-6：底座层「始终允许」BLOCKED（DSH 0.2.2 只有一次性授权），产品层 `always` 作用域待裁决（R-122 / R-123）；
- M10-A-9：**`exec.callId` 未转发**，副作用工具拿不到幂等键（R-119，决策点 D-13，本轮未实现）；AT-06 的人工入口仍只有前端内存态（R-112）；
- M10-B-1：**N1 阻断级**（0.3 每个会话都挂 agent preset，主会话 prompt/工具掩码被改写，且首条 prompt 可能 `agent-preset/not-found`）——**M10-B-2 待 D-12 裁决**；
- M10-I-2：dev 侧 6 条编译/语义冲突（含 dev 删除 `question.ask({id})` 而本分支依赖）待 M10-I-4/I-5 处置（R-125）；
- ~~SDK 未重新生成~~ → **已重新生成**（R-117 关闭）；遗留：`/capabilities`（DSH 插件端点）与 `Last-Event-ID` header 不在 HttpApi 契约 → SDK 类型不含；
- **M10-B-3 / B-5 / B-6 / D-2 / D-4 / D-5 / D-10 账本补登（第九十八批）**：这 7 条此前只有执行记录与提交、**未在 PROGRESS 落账**（四向核对只要求「执行记录或账本」，故未报错）；本批按各自报告结论补登：
  - **M10-B-3 升级 spike（AT-24）**：**未执行**（等 D-12 / D-12-1）；手册 `m10/M10-B-3_spike-runbook.md` 已就绪；
  - **M10-B-5 打包源固化**：**未执行**（属升级批次）；Node 门槛已核实为 `^24.22.3 || >=26.13.1`（0.3 `package.json`）；
  - **M10-B-6 升级 ADR / 回滚 / 护栏**：**未执行**（等升级）；护栏相关事实已核验（`applyPatch` 默认注册、`action-cards`/推荐/`tool-cordis` 默认 insert、`startupWaitMs: 5000`、会话格式仍 v4）；
  - **M10-D-2 可访问性（P1）**：**已达成**（AT-23 三项判据：英文界面无中文硬编码 / 键盘可达 / 状态变化 `aria-live`）；**未执行**：真实浏览器 400px 目视验收与屏幕阅读器实测；
  - **M10-D-4 窄屏（P2）**：DOM 级断言已完成；**未执行**：真实浏览器 400px 视口目视验收；
  - **M10-D-5 子会话恢复失败（P1）**：可测部分已有 **9 个单测**（报告 / 幂等重试 / 失败保留）；**页面接线无自动化测试**（`pages/make/index.tsx` 无法在 happydom 挂载，只经 typecheck 与代码复核）；
  - **M10-D-10 死代码清理（P2）**：**2 项已删**（`context.ts:86 mergeSystemPrompts`、`task-panel.tsx` 未使用 `onClose`）；**2 项未执行**（`read-model.ts:417 listProjections` 仅测试调用方、删除需删断言 → 违反纪律；`octo-runtime/index.js:336` 实为 `GET /session/search` 路由，属 M10-C-3）。
- M10-D：D-8 终端面板**待裁决**——第三十五批只读 spike（`m10/M10-D-8_spike.md`）已澄清：DSH 0.2.2 与 0.3.0-rc.2 **都**带 `dsh-terminal`/`dsh-terminal-panel`/`dsh-api-terminal-controller`/`dsh-client-ui-sidebar-terminal`/`dsh-tool-terminal`（0.3 另有 `node-pty`），宿主侧已有 `src/pty/*` + `PtyRoutes`（ticket + origin 校验）→ **不依赖 G3**；但**安全前置未满足**（服务端默认不鉴权、ticket 签发端点同样无鉴权、R-155/R-156 开放）→ 建议在鉴权默认值与 D-SEC-1 有结论前不开放；**R-157（第三十六批，未改）**：桌面端 per-launch 随机密码**没有接到鉴权上**（`OCTO_SERVER_PASSWORD` 无消费方、`ListenOptions` 无 `password`、`AuthMiddleware` 只读 `OPENCODE_SERVER_PASSWORD`）→ 桌面端本地服务实际不鉴权；最小修复是 env 映射，但需 GUI 回归 → **D-SEC-2**；**第三十七批补充证据**（`m10/M10-SEC-2_auth-paths.md`）：渲染进程认证链路已完整（连接带 password → SDK/任务客户端自动加 Basic），选项①可行性显著提高，仍需 GUI 全路径冒烟；**R-158（第三十八批，未改）**：桌面端 mock API 开关读错来源（`electron.vite.config.ts:113-114` 注入 `import.meta.env.MOCK_API`，`mock.ts:181-183` 却读运行时 `process.env.MOCK_API`；`.env.beta:3` 的 `MOCK_API=false` 失效）→ 打包后 `/pipeline/rest.root/workflow/*` 返回假数据 → **D-SEC-3**；**R-159（第四十一批，未改）**：原型预览 iframe 沙箱同时开 `allow-same-origin` + `allow-scripts`（`html-renderer.tsx:1434-1441`）→ 预览内容可读 `parent.api.awaitInitialization()` 的本地服务凭据 → 叠加 R-157 → PTY ticket → shell → **D-SEC-4**（建议 ①+②，且 D-SEC-2 先落地）；同批复核 `previewMarkdown`/`highlightCode` **安全**；**第四十二批补全 iframe 沙箱清单**：多数渲染器已用 `allow-scripts`/`""`（正确），`html-renderer` 动态放宽（R-159），另有 **5 处 iframe 无 sandbox**（含 `index.tsx:895` 加载 local:// 本地内容）；`webviewTag: true` 而 app 内无 `<webview>` 使用；**R-160 / R-161（第四十三批，未改）**：主进程 IPC 外部调用缺校验——`apps.ts:24-40` `wslPath` 的 `sh -lc` 插值未转义（Windows+WSL 注入，路径经 IPC 由渲染进程控制）；`ipc.ts:533-543` `open-link` 无协议校验、`open-path` 的 `app` 参数可执行任意程序 → **D-SEC-5**（git 调用点已复核为白名单安全）；**第四十四批**：补完 `unzip`/`curl` 两处未深挖调用点（POSIX 安全；**R-162** = Windows PowerShell 单引号插值，zip-slip 未实测），并产出**扫描汇总** `m10/M10-SEC_sweep-summary.md`（已修 3 / 待裁决 8 / 已复核安全 12 / 未覆盖范围）；**第四十五批**：R-158 **选项①已实施**（`mockEnabled(buildValue = import.meta.env.MOCK_API, runtimeValue = process.env.MOCK_API)`，`.env.beta` 的 `MOCK_API=false` 现生效；3 条单测先红后绿，desktop 全量 246 pass / 0 fail）；选项②（默认值口径）仍待 D-SEC-3；**R-163（第四十六批，未改）**：`ipc.ts:583-597 download-resource(url, destPath)` 与 `:630-633 copy-file-to(srcPath, destPath)` **无路径与 URL 校验**（preload 直接暴露）→ 任意文件读/写 + SSRF；同文件兄弟处理器已有 `authorizeWorkspaceRoot` 约定（属漏加）→ **D-SEC-6**；同批核实 **SDK 的 SSE 请求携带 client headers（含 Basic）**（`client.gen.ts:39,239-242`），D-SEC-2 未验证项由 5 项降为 3 项；**第四十七批**：按「原语 + 校验关键词」对 92 个 IPC 处理器做启发式分类（26 个被标记），逐个读确认 **9 个**无校验（`download-resource`/`copy-file-to`/`write-file-buffer`/`set-uploads-dir`/`save-prototype-image`/`read-file-buffer`/`stat-file`/`delete-file`/`rename-file`），另 `save-upload-image` 的 `sessionId` 未净化 → **R-163 升级为系统性问题**；**M9-27 已为 `list-directory` 建立可复用边界**（`authorize`：词法根 + realpath 根）→ 属漏加；**第四十八批**把 26 个被标记处理器全部读完：B 类「路径部分可控」再增 4 个（`save-upload-image` 的 sessionId 未净化、`get-pattern-index` 的 theme/category 遍历读、`export-zip` 的任意读、`html-to-pdf` 隐藏窗口执行渲染进程 HTML），C 类 13 个确认路径由主进程推导（安全），`run-pixso-build` 外部脚本未深挖；**第四十九批实施两项无口径的遍历修复**（`save-upload-image` 的 `sessionId` 走 `sanitizeSessionSegment`、`get-pattern-index` 的 `theme`/`category` 过 `isSafePathSegment`；新增 `ipc-path-guards.ts` + 2 条单测先红后绿，desktop 248 pass / 0 fail）；A 类 9 个处理器的落点边界等仍待 D-SEC-6；**R-164（第五十批，未改）**：`local:` 协议（`windows.ts:401-470`）按设计无根目录约束（仅拒绝 `..`）、特权方案 + 响应 `ACAO: *` → 渲染侧 `fetch("local:///…")` 可读任意本地文件 = **第三条任意读通道**；与 R-163 不同，属架构设计（预览需按绝对路径加载项目文件）→ 修复是产品口径，并入 D-SEC-6；D-9 的服务端 `Last-Event-ID` **本轮已补齐**（两套后端），但 CORS allowHeaders 缺该头（跨源浏览器预检会被拒，R-142）；D-5 页面接线**无自动化测试**；D-6 去标题前缀 **BLOCKED**（需改 `src/schedule/worker.ts`）；D-1 的 15 个非中英 locale 无 `task.*` key（运行时回落中文）；D-7 动作函数返回契约由 `plan` 改为 `{ok, plan, reason}`（对外契约变更）；`plans` 列表加了 1000 上界（丢弃最旧条目，「继续加载」找不回）；
  **第五十二批**：D-SEC-2 的第 1、2 项未知全部核实——SSE 携带 client headers ✅；主进程 `skill-refresh.ts:33-35` / `fastui-export.ts:71-73` / 健康检查 / fetch 代理均带 Basic ✅、`fastui-prepare`/`fastui-devserver` 不访问 sidecar ✅ → **选项①可行性已充分确认，**第五十三批**又排除一项（`download-resource` 唯一调用方 `action-bar.tsx:167-173` 是「另存为」：destPath 来自原生保存对话框、url 为远端资源；`result-materialize` 未在 preload 暴露）→ **残留 1 项待 GUI 冒烟**（内嵌/第三方页面直接取数）；同批统计渲染侧调用面：`readFileBuffer` 57 / `writeFileBuffer` 53 / `deleteFile` 16 / `copyFileTo` 8 / `statFile` 2 / `downloadResource` 1 / `renameFile` 1（合计约 138 处）→ D-SEC-6① 的边界必须覆盖项目目录/临时目录/uploads/worktree/.octo outputs，否则打断主流程；`download-resource`/`result-materialize` 是否指向 sidecar）
  **第三十九批（补登）**：R-158 / D-SEC-3——桌面端 mock API 开关读错来源（构建期注入 `import.meta.env.MOCK_API`，代码读运行时 `process.env.MOCK_API`），`.env.beta` 的 `MOCK_API=false` 失效 → 正式包对 `/pipeline/rest.root/workflow/*` 返回假数据（8 条证据链）。
  **第四十批（补登）**：`DECISIONS_PENDING` 的「最小答复集」重排为四组（阻塞级 / 影响 G1 / 桌面端安全与开关 / 产品口径），并消除重复的 E 节编号。
  **第五十一批（补登）**：安全复核扫描收口（`m10/M10-SEC_sweep-summary.md`：计数校正 + 建议处置顺序 + 方法与边界声明）。
  **第五十四批（补登）**：`TEST_REPORT.md` 的「当前口径」指针漂移（607/288/1943/241 落后于 §37 的 636/316/2044/243）→ 改为不再硬编码数字；审计脚本**新增第 11 类检查**（反向验证：注入 999 → exit 1）。
  **第五十五批**完成对照评审文档 §5 的全部 9 项核对（`m10/M10-REVIEW_crosscheck.md`）：文档「未提交」表述、TEST_MATRIX 口径、R-94 重复、TEST_REPORT（本轮修正）、verify-delegation-provider 恒 exit 0、CI 12 套件 skip（`dsh-runtime` 无 if 门控、缺 DSH 即 exit 1、意外 skip 即失败）、electron-runtime-smoke 恒真断言、publish.yml 绕过 verify、test/server 11 失败 triage → **8 项已整改 + 1 项本轮修正**；残留：`dsh-runtime` / `verify-packaged` 依赖仓库变量且**从未实跑**（变量缺失时按设计 fail）；
- M10-J-4：余 **7 条 `test/server` 失败待裁决**（CORS ×2 静态 allowHeaders 缺 `x-opencode-workspace` / `x-opencode-idempotency-key`；UI fallback ×5 已改 503）；
- M10-J-5：CI 两个 workflow **未实际运行验证**；`verify-packaged` job 需仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN`，未配置会阻断发布；unit job 仍无 DSH（只 warning）；
- **迁移会话重启缺陷**：已修（迁移器写入 protected head `system/message`）；**已迁移旧会话不自愈**，本轮已提供 `--remigrate` 入口（备份 → 回滚 → 重迁 → 验证 protected head，失败回滚到干净态）；`--force` 有损、需应用关闭后运行、备份保留策略待定（R-146）；
- M10-C：C-1 推迟到 G3 之后；C-3 四项中 MCP OAuth / cwd 切换 / 会话搜索**不接线**（安全与产品口径待裁决，R-149）、preset 漂移接线越界（R-147）；C-6 的 `exposed` 维度宿主未声明（恒 false，fail-closed，R-143）；C-2 的 diff 文案不可达（R-145）、判定依赖 `slug: dsh-` 前缀（R-144）；
- M10-J-2：**8h soak 未跑**；真实 provider TTFT、UI 首屏绘制、dev 侧 A/B、真实脱敏会话复核均未执行；R-94 表述建议修订（「每次启动越来越重」本轮未证实）；
- M10-I-4/I-5：仅预案，**未集成任何 dev 代码**；`instance-store.ts` 的 dev 改动依赖本分支已删除的 `event-replay`（R-71）与不存在的 `util/perf`；`perf-log.ts` 遥测默认值冲突（R-88 B）；
- 测试基础设施：**测试文件污染进程环境**（已两次出现，均已修）与 **app 套件级 JSX 变换缓存**（已造成回归并修复，根治需 preload 统一注册 Solid 变换）；
- **`UI_PARITY.md` 实机验收环境 BLOCKED**（无 GUI / 无浏览器自动化）→ G1 的「无 P0 回归」目前只有静态 + 自动化证据（R-153）；
- CORS：~~legacy Hono 栈预检被根 `CorsMiddleware` 短路~~ → **第二十六批发现并修复更严重的问题**：legacy instance 栈的 origin 白名单是子串匹配，攻击者可注册域名绕过、且服务端默认不鉴权 → **可跨域读取本机会话数据**（R-150 严重度上调为「高」并已修）；预检 `allowHeaders` 口径仍待 D-CORS-1；**R-154（第二十七批）**：桌面预览服务器 `ACAO: *` + `/history/**` 可被任意网站读取 → 已改为 origin 白名单；`entry.tsx` 托管判定改严格；**R-155（第二十八批，未改）**：桌面主窗口会话级 `ACAO: *` + token 注入范围（基线即存在）→ 登记为待裁决 **D-SEC-1**（需产品确认窗口内容模型 + GUI 回归）；**R-156（第二十九批，未改）**：两个 BrowserWindow `webSecurity: false` + `webviewTag: true`（根因）→ 并入 D-SEC-1；IPC 表面 120 个 handler 声明未审计；`plans` 1000 上界与 AT-08 >10000 冲突（R-151，**已实施选项③最小缓解**：丢弃显式回报；边界口径 ①/② 仍待 D-AT08-1）；~~重复 chunk 去重的兜底风险~~ → **已修**（`adapter.ts` `streamFrameKey` + `events.ts` 保留缺失值，R-152 关闭）；
- 未执行：provider 兼容性矩阵（9 skip）、DMG / ZIP / 签名公证 / GUI 冒烟 / Windows、真实 provider 与浏览器（400px 目视、读屏）验收、DSH 0.3 上的 AT 重跑。


---

## 闸门 **G3 = 升级完成**（第一百二十四批，2026-12-19）——**达成（含 2 项已知偏差/未执行）**

**达成证据**：

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 升级 spike（D-12①/D-12-1①） | **通过** | 0.3 与 0.2.2 的 `test/runtime` 全量**均 640 pass / 9 skip / 0 fail**（649 / 94，exit 0）；`m10/M10-B-3_spike-result.md` |
| `test/server`（DSH 模式） | **无回归** | 0.2.2 与 0.3 **均 310 / 1 / 11**（两版本数字相同）；`TEST_MATRIX` §40 |
| `packages/app`（0.3 环境） | **无回归** | **2044 / 278 / 3**（与 0.2.2 完全一致）；`TEST_MATRIX` §41 |
| **AT 清单（D9 要求）** | **M10-0 / M10-A 全部重跑通过** | `m10/AT_CHECKLIST.md` 的「0.3 重跑证据」小节 |
| **AT-13 打包** | **0.3 打包链路通过** | staging 0.3.0-rc.2 → `verify-runtime-resources ok` → `electron-builder --dir` → `PACKAGED_RUNTIME ok`（7 插件、无 `octo-task-bridge`）；`TEST_MATRIX` §42 |
| **M10-B-6 护栏** | **五项全部定案** | `m10/M10-B-6_guardrails.md`（含 `startupWaitMs` 不设置的实测依据） |
| typecheck | exit 0 | `packages/opencode`、`packages/desktop` |

**已知偏差 / 未执行（按纪律标注，不以推断代替）**：

1. **0.3 的 `dsh-api-settings-controller` 在我们 composition 里未激活**（`settingsController`/`modelController`/`credentialsController` 均未注册，
   而 `llm`/`agentDefaultModel`/`typertGateway` 都在；链接进 profile `node_modules` 并改用 web-app 行 id 亦然）——
   控制面 `GET /session/model-catalog` 靠**自投影兜底**（形状同 DSH `buildModelCatalog`，测试通过）；
   **根因未定位**，该 profile 行当前**惰性**。
2. **实机 GUI 验收未做**（本环境无 GUI）：AT-13 的首次启动/首条消息/模型切换/长会话恢复/持续运行，
   以及 AT-24 的真实 provider 路径；**0.3 的 DMG 未重打**（现有 DMG 为 0.2.2 产物）。

**结论**：**G3 达成** → 允许启动 **M10-C 的去重改造（M10-C-1 / M10-C-4）** 与 **M10-E（Agent Instance）**；
**G2（M10-E 完成）之前不开发 M10-F/G/H 的任何视图**。
