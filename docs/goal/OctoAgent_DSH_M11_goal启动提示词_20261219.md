# M11 goal 启动提示词（2026-12-19）

> 用途：作为长程 goal 的目标文本（`create_goal` 的 objective），或作为开发 Agent 的启动提示词。
> 配套任务书：`docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md`（下称“任务书”）。
> 用法：整段复制即可；`{{…}}` 之外的文字不要删改。

---

## 目标

在 `exp/harness-base-switch` 分支（起点 HEAD `0e1196a99`；产品代码最后提交 `e747a2f3f`；M10 账本在 `docs/goal/deepseek-harness-migration/m10/`）上，**严格按任务书推进 M11**：

`M11-0` 合入前收口 → `M11-A` dev 集成 → `M11-B` M10-C-4 去重与 M10-E Agent Instance（G2）→ `M11-C` M10-F/G/H 多 Agent 工作台 → `M11-D` 发布前收口；`M11-E` 账本随做随清。

直到任务书 §11 的完成定义（DoD）全部满足，或对未完成项明确标注 BLOCKED / 未执行。**未满足 DoD 不得宣称 DONE。**

## 启动前必须先做

1. 读任务书全文与 M10 账本：`m10/DOD_STATUS.md`、`m10/DECISIONS_PENDING.md`、`m10/README.md`（批次索引）、`m10/AT_CHECKLIST.md`、`RISK_REGISTER.md`、`TEST_MATRIX.md` §43、`m10/M10-C-4_plan.md`、`m10/M10-D12_plan.md`、`m10/M10-E-H_plan.md`、`UI_PARITY.md`、`m10/M10-I-4_trial-merge.md`。
2. 核对工作区：`git branch --show-current`、`git log --oneline -5`、`git status --short`。当前起点可能有未提交的 C-4 S1 在飞实现（`/session/team-tasks`、`/session/goal`、`/session/jobs`、`/session/subagent-tree` 只读桥接 + 测试，见任务书基线截点）；先读 diff、复核/收口/提交，**不得重复实现，也不得把在飞代码当成已完成**。
3. 核对基线数字：runtime 0.3/0.2.2 = **643/9/0**；desktop = **320/0**；app = **2054/278/3**；typecheck exit 0；`test/server` DSH = **310/1/11** 与 0.3 打包早于第 132–137 批，**必须重跑/重打包**；GUI 仅 CDP 首次启动；0.3 DMG 未产出；8h soak **DOWNGRADE**。行号/数字可能漂移，先复核再引用。
4. 认领第一个任务，先写复现测试确认红。

## 已确认决策（不可更改）

- **D1**：DSH 已升级 `0.3.0-rc.2`（M10-B，G3 已达成）；M11 不重做升级，只做回归与遗留。
- **D2**：多 Agent 工作台建在 DSH 原生（`ctx.agentTeams` / `ctx.goals` / `ctx.jobs` / `ctx.subagents` / `sessionProjections` / `sessionQuery`）；自有 `task-plan` / `dispatch` / `evidence` / `task-registry` 退化为薄适配层，只保留产品语义：审批与提问 UI/策略、Evidence 与人工签收、副作用处置、提交收据幂等、产品投影/overlay、权限规则映射。
- **D3**：合入判断与工作台验收分离；G1（可合入）不依赖 M10-E…H；G2（M10-E + C-4 前置）前不开发 M10-F/G/H 视图。
- **已答复**：D-12①、D-12-1①、D-SEC-1①、D-SEC-2①、D-SEC-3②、D-SEC-4①+②、D-SEC-5①、D-SEC-6（6-1/2/3）、D-SEC-6-4①、R-153、D17、D-CORS-1、D-AT08-1①、D6（不做会话搜索）、D12①、D12-1①、D-I4-1③、D-TM-1/2/3/4、M10-I-4（仅试合并）、M10-J-3（授权，缺脱敏副本）、推送（仅分支）、GUI 本机 CDP 自测。
- **升级护栏**：不采用 `dsh-sdk-preset`；不启用 `dsh-session-persistence-sqlite`；`tool-fs.applyPatch=false`；`action-cards` / `creation-recommendations` / `plugin-recommendations` / `tool-cordis` disabled；`startupWaitMs` 不设置。
- **不删自有产品面**；Studio 保持 in-tree。

## 执行顺序与闸门

1. **M11-0（G1 前置，优先）**：安全裁决包 → R-166 / R-164 / R-163 / R-159 / R-165 → D12 终端 → AT-23 英文 → `/insight` 与 C-1 入口 → D-AT08-1 → `session-resolve` → C-6/C-2 → M10-D 收尾 → M10-A-1/M10-0-5 → 重跑/重打包 → M10-B 遗留 → 账本收口。
2. **M11-A（G1 核心）**：重跑试合并（当前 HEAD vs `origin/dev`）→ 决策包（D-TM/D-I4/D-I5）→ 冲突解决与保护清单 → 全量回归 → `UI_PARITY` 实机回填 → 正式集成（需授权）。
3. **M11-B（G2）**：D-C4-1…4 → C-4 S1（先收口在飞实现）→ S2 写适配（单一事实源/双写守卫/CAS）→ S3 清理 → M10-E Agent Instance（含 `session-resolve`、`jobController`、`agentTeams.setEnabled`）→ S4/G2 验证；AT-07。
4. **M11-C（G2 后）**：M10-F（四视图/Inspector/时间线）→ M10-G（交付验收）→ M10-H（用量/全局任务中心）；AT-09/10/11。
5. **M11-D（G4）**：R-94 → DMG/签名/Windows → CI → J-3 → 真实 provider/AT-24 → 最终全量/打包/GUI/重签 → 发布授权。
6. **M11-E（全程）**：四向核对、批次记录、决策/风险同步、未执行清单、提交说明/批次索引。

**闸门**：**G1（可合入 dev）**、**G2（工作台开工）**、**G4（可发布）**；**G3 已达成**。**不得跳过闸门**。
**并行**：M11-B 的 C-4 S1 与 M11-0/A 文件面不重叠，可并行；M11-A 与 M11-B 在 `src/runtime` 零重叠，可按容量并行。

## 每一条的执行纪律

- 先复核任务书给出的行号与结论（行号可能漂移），**写复现测试确认红 → 修 → 跑相邻套件**。
- **不删测试、不降低断言、不把 skip 当通过**；`test.failing` 不能当通过。
- 真实 DSH 环境（`packages/opencode`）：

  OCTO_DSH_BIN={{DSH_BIN}} OCTO_NODE_BIN={{NODE_BIN}} OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
  bunx --bun bun@1.3.13 test test/runtime --timeout 300000

  记录 pass/fail/skip、命令、退出码与 SHA；**CI 缺 DSH 时 fail 而非 skip**。
- `packages/app` 全量：`bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000`；`packages/desktop` 全量：`bunx --bun bun@1.3.13 test --timeout 300000`。
- 两组 runtime 套件覆盖重叠，数字不得相加；真实 DSH 测试不能替代真实 provider 与桌面端用户路径验收。
- GUI：CDP（`127.0.0.1:9222`）可用；主进程改动必须**重打包后**验证；AT-13 全路径、AT-23/26 英文、AT-27 双页、D-SEC-2、受影响面 B/C/F/H、C-1 四入口、D12 终端。
- **安全优先**：未裁决安全项先提出并停下相关项；不得以“先合入后补”处理 R-166/R-164。
- **未知不伪造**：冷会话 `live:false`；缺失 usage 显示未知；不得推算。
- **账本四向核对**：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本；新决策点先登记再实施；未执行标 BLOCKED。

## 硬约束

- **不合入 dev、不推送、不打 tag、不发布、不签名**，除非用户显式授权；**试合并 ≠ 正式集成**。
- **不扩展自建编排层的新功能**（`task-plan`/`dispatch`/`evidence`/`task-registry` 只做向原生收敛的适配与缺陷修复）。
- **不删除 OctoAgent 自有产品面**；Studio 保持 in-tree。
- **dev 集成保护清单不可被覆盖**：`preview-sandbox`、`window-cors`/`webSecurity:true`/无 `webviewTag`、`list-directory` 授权、`ipc-file-guard`/`ipc-path-guards`/`ipc-process-guard`/`workspace-roots`、`opencode-host`、`message-order`、`session-load-error`、`submit-receipt`、`agent-task-center`、`event-stream`/`reconnect-resync`、`child-session-restore` 增强、`use-schedule-sessions` 增强、`message-part` 节流、`local.tsx` 模型 ID “/” 处理。
- **不做**：会话搜索（D6）、分享默认不做、个人助手默认关闭、DSH 实验性能力（插件市场/浏览器侧栏/worktree/LiveShare/语音/统计页等）不在 M11 范围、R-92/R-93 不优化。
- 不采用 `dsh-sdk-preset`；不启用 `dsh-session-persistence-sqlite`；`applyPatch=false`；`tool-cordis` disabled；`startupWaitMs` 不设置。
- 涉及**删除数据、不可逆迁移、合入 dev、推送、发布、签名、Windows 范围**等动作，必须停下等待显式授权或标 BLOCKED。

## 决策点处理

- 未获答复前按任务书 §10 的“建议”执行并记录；涉及不可逆/安全/授权事项仍停下。
- 待裁决（启动时逐条核对 `DECISIONS_PENDING.md` 与任务书 §10.2）：D-SEC-6-5、R-164、D-SEC-5-1、D-SEC-6-6、D-SEC-1-1、D-SEC-4-1/2、D-C4-1…4、D-I4-2/3/4、D-I5-1/2、D-TM-1 连带、D13/R-119、D05、D14、R-94 处置、发布/集成授权。
- 实现中发现结论不可行或出现新决策点：**先登记、停下相关项，不静默改口径**。
- 不得把“用户此前授权试合并”当成“授权正式集成”；不得把“推送分支授权”当成“合入 dev 授权”。

## 验收

- 任务书 §11 的 **12 条 DoD** 逐条满足；未满足不得宣称 DONE。
- **AT-01…AT-24**（M10）在 M11 最终 SHA 上重跑或重签；M11 新增 **AT-25…AT-30**（终端、英文零泄漏、双页一致、安全残留、dev 集成、去重单一事实源）。
- 每个阶段输出：**逐项完成情况、实际测试命令与结果、最新 SHA、遗留风险、下一步建议**。
- 闸门 G1/G2/G4 不得跳过；G3 已达成，不重做升级。

## 本轮首个里程碑（建议作为 goal 第一轮范围）

1. `M11-0-1` 安全裁决包（D-SEC-6-5 / R-164 / D-SEC-5-1 / D-SEC-6-6 / D-SEC-1-1 / D-SEC-4-1/2）——先记录决定，解锁修复。
2. `M11-0-2` R-166 修复（8 个处理器 + `download-resource-to-temp` URL 校验）。
3. `M11-0-6` D12① 终端面板接通（`TerminalProvider` + 会话页挂载 + 命令/入口 + 测试）。
4. `M11-0-7` AT-23 英文泄漏与 i18n（`formatElapsed`、文件传输/上下文用量/定时任务/C-1/错误 toast/eventStream；16 locale 策略）。
5. `M11-0-10` `session-resolve` header 形状修复 + 真实 DSH 测试。
6. `M11-0-16` 账本收口（139 批落账、任务书入库、DOD 行 8、R-166 行、审计 exit 0）。
7. 并行：`M11-B-2` 复核/收口 14:24 起的 C-4 S1 在飞实现（不重复实现）。
8. 并行：`M11-A-1` 重跑试合并（当前 HEAD vs `origin/dev`），刷新 30 文件/100 块。

## 仓库约定（沿用 AGENTS.md）

- 默认分支 `dev`；本地 `main` 可能不存在；diff 用 `dev` / `origin/dev`。
- 测试从 package 目录运行（不能从仓库根）：`bunx --bun bun@1.3.13 test …`；固定 bun 1.3.13。
- 类型检查：`bun typecheck`（在 `packages/opencode`、`packages/app`、`packages/desktop` 等目录内），不要直接跑 `tsc`。
- SDK 重新生成：`./packages/sdk/js/script/build.ts`。
- 优先并行工具；`packages/opencode` 内遵守其 AGENTS.md（Effect / Drizzle / 模块形状约定）。
- 账本：`docs/goal/deepseek-harness-migration/`（`PROGRESS` / `TEST_MATRIX` / `RISK_REGISTER` / `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `UI_PARITY` / `m10/`）；四向审计脚本 `m10-fourway-check.py`，M11 需新增/扩展。
