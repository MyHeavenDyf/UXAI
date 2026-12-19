# M10 goal 启动提示词（2026-12-18）

> 用途：作为长程 goal 的目标文本（`create_goal` 的 objective），或作为开发 Agent 的启动提示词。
> 配套任务书：`docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md`（下称"任务书"）。
> 用法：整段复制即可；`{{…}}` 之外的文字不要删改。

---

## 目标

在 `exp/harness-base-switch` 分支（基线 HEAD `02bd77c9c`）上，**严格按任务书推进 M10**：先完成合入前复核与可靠性补强，再完成 DSH `0.2.2-rc.5 → 0.3.0-rc.2` 升级，再按 D2 把多 Agent 工作台建在 DSH 原生能力上，直到任务书 §17 的完成定义（DoD）全部满足，或对未完成项明确标注 BLOCKED / 未执行。**未满足 DoD 不得宣称 DONE。**

## 已确认决策（不可更改）

- **D1 = 升级 DSH 到 `0.3.0-rc.2`（必做）**。
- **D2 = 多 Agent 工作台建在 DSH 原生**（`ctx.agentTeams` / `ctx.goals` / `ctx.jobs` / `dsh-timeline` / workflow / deliverables）；自有 `task-plan` / `dispatch` / `evidence` / 四张投影表**退化为薄适配层**，只保留产品语义：审批与提问 UI/策略、Evidence 与人工签收、副作用处置、提交收据幂等、产品投影/overlay、权限规则映射。
- **D3 = 合入判断与工作台验收分离**：G1（底座合入）只看可靠性 / 安全 / 主线回归；**M10-E…M10-H 不作为合入前置**。

## 执行顺序与闸门

1. **第一梯队（0.2.2 上，可并行）**：`M10-0`（8 条）→ `M10-A`（10 条）；`M10-D` 中与后端无耦合的 P0/P1；`M10-I`（与 `origin/dev` 对齐，**立即并行**）。
2. **第二梯队**：`M10-B` 升级。**G3 = 升级完成；完成前不启动 `M10-C` 的去重改造与 `M10-E`**。
3. **第三梯队**：`M10-C`（收敛到原生）→ `M10-E`（Agent Instance）→ `M10-F` / `M10-G` / `M10-H`。
4. **全程**：`M10-J` 的账本一致性与证据可信度整改随做随清。
5. **G2 = `M10-E` 完成**（真实实例数据与事件查询就绪）之前，不开发 `M10-F/G/H` 的任何视图。

## 每一条的执行纪律

- 先复核任务书给出的行号与结论（行号可能已漂移），**写复现测试确认红 → 修 → 跑相邻套件**。
- **不删测试、不降低断言、不把 skip 当通过**。
- 真实 DSH 环境（`packages/opencode`）：`OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000`；记录 pass/fail/skip、命令、退出码与 SHA；**CI 缺 DSH 时 fail 而非 skip**。
- 两组 runtime 套件覆盖重叠，数字不得相加；真实 DSH 测试不能替代真实 provider 与桌面端用户路径验收。
- 未执行项明确标注 BLOCKED / 未执行，**不得以推断代替证据**。
- **账本四向核对**：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本（`PROGRESS` / `TEST_MATRIX` / `TEST_REPORT` / `RISK_REGISTER` / `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `UI_PARITY`），避免再出现 M9-38 式的静默漏做。

## 硬约束

- **不合入 `dev`、不推送、不灰度、不签名发布**（需用户显式授权；沿用既有决定）。
- 升级护栏：**不采用 `dsh-sdk-preset` bundle**；**本次不启用 `dsh-session-persistence-sqlite`**（旧库首开即升级且不可回退）；`tool-fs` 的 `applyPatch`、sdk-app 新增的 `action-cards` / 推荐 / `tool-cordis`（模型可见 `cordis_inspect`）、`startupWaitMs: 5000` 对首条 prompt 时延的影响——都要在 `M10-B-6` 给出明确决定。
- **不扩展自建编排层的新功能**（`task-plan.ts` / `dispatch.ts` / `evidence.ts` / 四张投影表只做向原生收敛的适配改造与缺陷修复）。
- 升级期间不引入与 0.3 无关的重构；不做 0.3 独有能力的全量接入（按任务书候选清单排期，优先 `agentTeams` / `goals` / `timeline` / `session-data`）。
- 不得删除 OctoAgent 自有产品面去对齐 DSH 原生 UI；Studio 保持 in-tree。

## 决策点处理

- **D4–D11 未获答复前，按任务书 §16 的"建议"执行并记录**；实现中发现结论不可行或出现新决策点，**先提出并停下相关项**，不静默改口径。
- **D9**（升级与合入评估先后）按建议：先在 0.2.2 上完成 `M10-0`/`M10-A` 并达到可合入状态，升级作为同一分支的后续批次；`M10-0`/`M10-A` 的 AT 清单在 0.3 上**必须重跑**。
- **D10**（原生缺口处置）：能用 DSH 原生扩展解决的不自建；确需自建的只做薄适配层并声明单一事实源，**禁止双写**。
- **D11**（goal 单例 vs 多任务）：多任务由任务板（`team/task`）承载，goal 只承载"当前长程目标"；需要并行多目标时按 session 拆分。

## 验收

- 任务书 §14 的 **AT-01…AT-24**（GPT 13 项 + 本方 11 项），逐项勾选并附证据。
- 每个阶段完成时输出：**逐项完成情况、实际测试命令与结果、最新 SHA、遗留风险、下一步建议**。
- 阶段退出标准以任务书 §2 的阶段总表为准；闸门 G1 / G2 / G3 不得跳过。

## 本轮首个里程碑（建议作为 goal 的第一轮范围）

1. `M10-0-1` 删除保护三态建模（`session-view.ts:1043-1044`、`:1537-1561`）
2. `M10-0-2` 重叠停止的闸门令牌（`submit-gate.ts:18-34,59-71`）
3. `M10-0-3` 推理档位静默失效（`model-bridge.ts:35` → `streamText`）
4. `M10-0-4` `/experimental/runtime` 守卫（`server/routes/instance/runtime.ts:72-128`）
5. `M10-0-5` 提交收据终局（`pages/make/index.tsx:4717-4747`、`submit-receipt-status.tsx`）
6. `M10-0-6` 会话加载失败可见（`context/sync.tsx:682`）
7. `M10-0-7` 历史迁移产品化或明确不做（`migrate-session.ts` / `migrate-batch.ts`）
8. `M10-0-8` M9-38 补做与补登（`event-bridge.ts:746-761`、`:490-497`）
9. 并行启动：`M10-I-1`（固定双方 SHA 并每次 fetch 后重算）与 `M10-B-1`（附录 C 已给出对照表，spike 需实机确认 C.5 的 8 项未验证项）

## 仓库约定（沿用 AGENTS.md）

- 默认分支 `dev`；本地 `main` 可能不存在，diff 用 `dev` / `origin/dev`。
- 测试从 package 目录运行（不能从仓库根）：`bunx --bun bun@1.3.13 test …`。
- 类型检查：`bun typecheck`（在 `packages/opencode`、`packages/app`、`packages/desktop` 等目录内），不要直接跑 `tsc`。
- SDK 重新生成：`./packages/sdk/js/script/build.ts`。
- 优先并行工具；`packages/opencode` 内遵守其 AGENTS.md（Effect / Drizzle / 模块形状约定）。
