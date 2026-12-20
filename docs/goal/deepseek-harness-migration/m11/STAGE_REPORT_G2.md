# STAGE_REPORT_G2（M11-B / G2 验证报告）

- 日期：2026-12-20（第二百一十八批起）；2026-12-21（第二百六十一批签署）
- 分支：`exp/harness-base-switch`；产品代码 HEAD `dd6fcc542`（AT-07、D12 CORS、Insight/UI i18n、TaskRegistry 守卫、E-1 starting/lost/recovering 映射后）
- **结论：G2 达成（ACHIEVED）**，按 D-C4-7 收口 S2/S3；AT-07 由标题栏/AgentTopology 证据满足；残余 plan Dock（受保护文件，BLOCKED）与 R-167 测试隔离 flake（开放）；M11-C 在 G2 签署时尚未开始；第二百六十二批已开始 M11-C-2 后端 trace 首片，其余未执行。
- 说明：`exp/m11-a3-trial` 是独立的 A-3 试合并分支（39/39 冲突已解，未合入本分支/未合入 dev）；本报告只针对主分支的 M11-B / G2 证据，A-3 证据见 `M11-A-3_conflicts.md` / `M11-A-5_regression.md`。

## 1. G2 退出标准

任务书 §1.4：M11-B 完成（C-4 S1/S2 与 M10-E 完成，真实实例数据与事件查询就绪；AT-07）。§4 M11-B-6：`test/runtime`（0.3/0.2.2）全量、`packages/app` 全量、工具面快照、双写守卫/CAS/冷会话、`/capabilities` 与 `exposed`、G2 报告；验收为「G2 达成；证据入库」。

## 2. 已完成/已有证据

| 项 | 状态 | 证据 |
| --- | --- | --- |
| C-4 S1 只读桥（team-tasks/goal/jobs/subagent-tree） | 完成 | 24 单元 + 真实 DSH 2 pass |
| C-4 S2 任务板写适配 | 部分完成 | `plan-board.ts` create/claim/complete/fail/cancel/pause/resume/dispose；真实 DSH 0.3/0.2.2 各 5 pass；`plan-board` 20 pass |
| S2 单写守卫/CAS/冷会话 | 完成（产品侧 board plan） | board plan 直接写拒绝、`withBoardWrite`、CAS/Goal 错误码、冷会话 409 |
| S2 read merge | 完成 | `statusBoardPlan`/`readyBoardPlan`；产品 API detail/list 走 read merge |
| S2 board SSE | 部分完成（轮询） | 2s 轮询 `statusBoardPlan`，按 `boardPlanSignature` 发布 updated；未做真实 DSH SSE e2e |
| S2 jobs 控制 | 完成（混合 dispatch 默认开启；board 默认 write） | `GET /session/jobs` + read/kill/start/complete/get/wait 桥；第二百二十五～二百二十六批 D-C4-5 混合 dispatch job 路径默认开启（`OCTO_DISPATCH_JOBS=0` 可关闭）；第二百三十三批 DSH 任务板默认 `write`（in-tree off；`off` 可回退）；S1+S2 42 pass；runtime 0.3/0.2.2 全量各 **740/9/0**；默认开启 m8 crash 7/0；server DSH 312/1/10 |
| M10-E Agent Instance | 后端/实例证据完成；产品 GUI 走查通过（mock provider） | 稳定 `dsh:<节点>` 实例、家族/父边、投影/实例富化、双栈 `agent-instances` 路由；真实 DSH 父子/三层/catalog/stopRuntime 重启；AT-07 后端；标题栏 `Agents 4` 与四节点无 plan 实例树（第二百三十九批） |
| M10-E E-5 原生底座 | 基本完成 | agentTeams/goals/subagents/session header/projections；`ctx.jobs` list/read/kill 替代 jobController；`subagent.maxDepth=2` |
| M11-B-6 工具面 | 已有快照 | 0.3 52 / 0.2.2 53 工具；`team_task_*`/`goal_*`/`job_*`/`todo_write`/`subagent*` 模型可见；9 个 `octo_plan_*` 仍暴露 |
| 全量测试（code HEAD `e6577e176`） | 已跑 | runtime 0.3/0.2.2 各 739/9/0（混合 dispatch 路径）；server DSH 312/1/10、in-tree 317/1/5（主工作树；clean worktree 316/1/6 缺本地 `.opencode` fixture）；app 2094/278/3（clean HEAD；同 278 fail/3 errors）；desktop 338/0；typecheck exit 0；默认开启 m8 crash 7/0 |
| 双写守卫/CAS/冷会话 | 完成 | 见 M11-B-3 / M11-B-6 |

## 3. G2 达成与残余

1. **C-4 S2 已按 D-C4-7 收口**：DSH 任务板是 task/step 状态唯一权威；`task-plan`/`task-registry` 为 guarded overlay/cache，直接产品状态写被拒绝；dispatch→`ctx.jobs` 混合路径与 board 默认 `write` 已开启；runtime 0.3/0.2.2 当前全量各 **742/9/0**（第二百五十八批）；server DSH **311/1/11**（含 R-167 JSON parity 隔离 flake；隔离复跑 2/0）、in-tree **317/1/5**；`octo_plan_*` 薄包装满足 D-C4-2；字面 no-step-row/物理 overlay 表拆分后置为 G2 后优化，不作为 G2 阻塞。
2. **C-4 S3 已按 D-C4-7 收口**：`pendingPlans` 已删除；导出扫描无其他死编排；bridge 包装与 `toContentBlocks` 为保留 API；保留表按 overlay/read-model 记录，无需表迁移；详见 `M11-B-4_s3-cleanup.md`。
3. **`octo_plan_*` 按 D-C4-2 收口**：9 个工具薄包装已落地；逐步下线后置，不作为 G2 阻塞。
4. **M11-B-5 AT-07 已达成，残余 Dock 条件**：服务端/实例证据与标题栏独立实例入口已加（第二百二十八批），入口视图与 2 条组件测试已补（第二百三十六批）；真实 DSH GUI 走查已通过（第二百三十九批；mock provider；标题栏 `Agents 4`、四节点无 plan 实例树），并修复 SyncProvider 崩溃、入口不刷新、`id`/`instanceID` 契约三个产品问题；第二百四十八批补 GUI 重启层级截图（backend stop/start 后 `Agents 4` 与四节点父子关系保留，冷状态 Unknown）；`starting` 已由 live、非 seeded、有 parent catalog 且无 turn 证据的 subagent 映射（第二百五十七批；真实 DSH 启动瞬态未单独观察）；`lost`/`recovering` 已由产品计划运行步骤状态映射（第二百五十四/二百五十五批；仅计划 worker，DSH live/terminal 证据优先）；AT-07 的可见性由标题栏 `Agents 4`/四节点/重启层级证据满足；plan Dock 的 `hasDelegation` 残余 BLOCKED（外部保护文件，不作为 AT-07 阻塞）；重启后 resume 子会话未验证（非 AT-07 必需项）。
5. **M11-B-6 G2 报告/签署**：G2 已签署（第二百六十一批），基于 D-C4-7、AT-07 标题栏证据与当前代码 `dd6fcc542` 全量；server DSH 有 1 条 JSON parity 隔离 flake（R-167，隔离复跑 2/0），in-tree 到已知基线；plan Dock 残余 BLOCKED；M11-C 签署时尚未开始；第二百六十二批已开始 M11-C-2 后端 trace 首片。
6. **全量矩阵口径**：最后一次完整 runtime/server/app/desktop 全量在 code HEAD `e6577e176`：runtime 0.3/0.2.2 各 739/9/0（混合 dispatch 路径，`OCTO_DISPATCH_JOBS=1` 于 `417d03c72`；默认开启 m8 crash 7/0 于 `e6577e176`）；server DSH 312/1/10、in-tree 317/1/5（主工作树含本地 fixture；clean worktree 316/1/6 仅缺 `prompt no-reply` provider fixture，已验证主工作树通过）；app 2094/278/3（clean HEAD，同 278 fail/3 errors；先前主工作树 2098 含未提交 app 测试）；desktop 338/0；typecheck exit 0。之后 AT-07 标题栏入口（`1a7393717`；app 2095/278/3）与 board 默认 `write`（`8c3e2d1d9`）已定向验证：runtime 0.3/0.2.2 各 **740/9/0**（749 tests/101 files）、server DSH **312/1/10**；app/desktop 未在 `8c3e2d1d9` 重跑（代码未变）；此后标题栏入口视图与 2 条组件测试（`ae2497b0e`）已加，app 全量主工作树 **2101/278/3**（同 278 fail/3 errors；clean worktree 未重跑）；第二百三十九批 AT-07 修复（`d1eb65561`）后 app 全量主工作树 **2102/278/3**（同 278 fail/3 errors）；第二百五十四批（`cbd586b57`）新增 E-1 lost 映射、第二百五十五批（`41fb1bcc7`）新增 E-1 recovering 映射：in-tree runtime 全量 575/240/0、真实 DSH 0.3/0.2.2 B-5 集成各 2/0、typecheck 0。第二百五十六批在 code HEAD `41fb1bcc7` 完成完整全量：runtime 0.3/0.2.2 各 **741/9/0**（750 tests/101 files；702.43s/520.46s），server DSH **312/1/10**、in-tree **317/1/5**，app **2102/278/3**、desktop **338/0**，typecheck（opencode/app/ui/desktop）均 exit 0；已知失败类别与基线相同，无新增。证据 `evidence/m11-b6/full-matrix-41fb1bcc7.txt`。runtime 全量不全局设置 `OPENCODE_RUNTIME_DSH_BIN`（集成测试自行设置；`routes.test.ts` 未配置用例要求其未设置）。第二百五十七批（`dd6fcc542`）在 41fb1bcc7 之后新增 E-1 starting 映射，定向验证：B-5 单元 14/0、in-tree runtime 576/240/0、真实 DSH B-5 各 2/0、service B-5 各 1/0、typecheck 0。第二百五十八批在 `dd6fcc542` 完成完整全量：runtime 0.3/0.2.2 各 **742/9/0**（751 tests/101 files；697.45s/524.06s）；server DSH **311/1/11**（323 tests/54 files，83.27s/83.51s；已知 10 条 + 1 条 JSON parity 隔离 flake（R-167）；隔离复跑 2/0），in-tree **317/1/5**；app **2102/278/3**；desktop **338/0**；typecheck（opencode/app/ui/desktop）0。证据 `evidence/m11-b6/full-matrix-dd6fcc542.txt`。S2/S3 按 D-C4-7 收口；G2 已签署（第二百六十一批）；当前代码 `dd6fcc542` 全量见上；R-167 作为开放测试隔离风险保留，若有代码变化需重跑。
7. **A-3 试合并未集成**：`exp/m11-a3-trial` 的 39/39 冲突解决与定向/全量测试是 A 的证据，不改变主分支 G2 签署状态；A-7 正式集成未授权。

## 4. 结论与下一步

- **G2 已达成并签署（第二百六十一批）；M11-B 按 D-C4-7 与 AT-07 标题栏证据完成；M11-C-2 后端首片已开始（第二百六十二批），其余 M11-C 未执行；残余 plan Dock BLOCKED、R-167 测试隔离 flake 开放。**
- 下一步（按任务书）：
  1. M11-C-2 后端 trace 首片已开始（第二百六十二批）；继续 Inspector UI 与其余 M11-C；
  2. 处理 M11-0-14 重打包/GUI 全路径/最终 SHA、M11-0-7 AT-26 与 M11-A-6 剩余项；
  3. 跟进 R-167 server DSH JSON parity 测试隔离 flake；
  4. 如外部受保护文件解锁，补 plan Dock `hasDelegation` 残余。
