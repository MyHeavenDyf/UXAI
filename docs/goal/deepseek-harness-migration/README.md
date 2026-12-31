# DeepSeek Harness 底座切换 · 长程任务文档

**任务书：** `docs/goal/OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书.md`（**V1.0**；任务书 V1.1 原文缺失，按 **D-017** 以「V1.0 + 本文档包」为规范基线）
**基线分支：** `exp/harness-base-switch`（基于 `origin/dev` @ `ea7f75d0a`）
**当前阶段：** 阶段 9（验收；唯一未闭环为 8h soak 复测，见 `FINAL_ACCEPTANCE.md` §5）
**验收 HEAD：** `exp/harness-base-switch`（见 `FINAL_ACCEPTANCE.md`）
**DSH 版本：** `@deepseek-ai/dsh@0.4.0-rc.2`（2026-12-31 升级，见 M16 验收记录第十三批；`0.3.0-rc.2` 降为回退基线，`0.2.2-rc.5` 为历史回归基线，详见 `m12.1/README.md`）

## 文档索引

| 文件 | 用途 | 责任阶段 |
|---|---|---|
| `EXECUTION_PROMPT.md` | 长程自主执行提示词（可直接粘贴给 Agent） | 全程 |
| `PROGRESS.md` | 阶段状态、当前 Git 状态、下一步 | 全程，每阶段更新 |
| `DECISIONS.md` | 架构决策日志（含待决策清单） | 全程 |
| `RISK_REGISTER.md` | 风险登记册（等级、触发信号、缓解、负责人） | 全程 |
| `IMPLEMENTATION_PLAN.md` | 阶段计划、依赖、门禁、状态 | 阶段 0 起 |
| `ARCHITECTURE.md` | 现状架构与目标架构 | 阶段 0、2 |
| `INTEGRATION_ADR.md` | 集成形态 ADR（四候选 + 能力矩阵） | 阶段 1 |
| `SPIKES.md` | S1–S6 spike 任务卡与结论 | 阶段 1 |
| `CAPABILITY_MAP.md` | DSH 能力映射与验证状态 | 阶段 0–1 |
| `CONTRACTS/` | 事件 schema、持久化语义、Adapter 契约、事件映射表 | 阶段 2–7 |
| `TEST_PLAN.md` | 测试计划、回归基线、故障注入清单 | 阶段 0、9 |
| `TEST_REPORT.md` | 测试执行结果、失败 triage、覆盖缺口 | 阶段 9 |
| `BENCHMARK/` | 60 项专项任务集、判分规则；`RESULTS.md` 启动/延迟/稳定性/质量门禁结果 | 阶段 5、9 |
| `MIGRATION_REPORT.md` | 历史数据迁移范围、映射、校验、回滚、结果 | 阶段 4、9 |
| `ROLLBACK.md` | 回滚指南：in-tree 开关、数据保全、清理与验证 | 阶段 4、9 |
| `FINAL_ACCEPTANCE.md` | 最终验收：范围、证据、能力矩阵、soak、未关闭风险 | 阶段 9 |
| `AGENT_TASK_UI_PLAN.md` | 长程任务 Product API/UI 计划（第八轮评审） | 阶段 9+ |
| `TELEMETRY.md` | 日志、运行时状态、事件追踪与 fetch-debug | 阶段 7–9 |
| `SECURITY_REVIEW.md` | 安全与数据治理评审（含阶段 9 复评） | 阶段 6、9 |
| `THIRD_PARTY_NOTICES.md` | 随包第三方许可与义务（LGPL/MPL/Node/DSH） | 阶段 9 |
| `THIRD_PARTY_PACKAGES.md` | 599 包许可证清单（生成物） | 阶段 9 |
| `RELEASE_CHECKLIST.md` | 发布前检查清单 | 阶段 9 |

## 使用规则

1. 每完成一个阶段，必须更新 `PROGRESS.md`（已完成、未完成、代码变更、测试结果、问题、修复、下一阶段、Git 状态、DSH 版本）。
2. 任何架构决策写入 `DECISIONS.md`，格式为「背景 / 候选 / 结论 / 影响 / 复审条件」。
3. 任何风险变化写入 `RISK_REGISTER.md`；风险关闭需注明证据。
4. 契约变更必须同步更新 `CONTRACTS/` 并在 `DECISIONS.md` 记录版本变化。
5. 不得仅完成设计文档就标记阶段完成（任务书 7 章）。
6. 遇到测试失败、编译失败、依赖冲突、API 不兼容、运行时异常、迁移失败、性能退化、历史功能回归，必须主动分析、修复并重新验证；不得跳过失败测试或降低标准。

## 阶段门禁

| 阶段 | 门禁 | 评审方式 |
|---|---|---|
| 0 | 现状盘点与基线完成、DSH 版本锁定 | 自主 |
| 1 | 集成形态 ADR + No-Go 评估 + S1–S6 结论 | **自主评审**（标注日期与结论） |
| 2 | 契约层与 Adapter 骨架、契约测试通过 | 自主 |
| 3 | 模型/工具/上下文迁移完成 | 自主 |
| 4 | 持久化与历史迁移方案 + 回滚方案 | **自主评审** |
| 5 | 压缩与 Memory 迁移、压缩 Benchmark | 自主 |
| 6 | 插件与安全机制 | **自主评审**（安全评审） |
| 7 | 多 Agent 与长程任务 | 自主 |
| 8 | 产品层契约兼容性 | **自主评审** |
| 9 | 发布评审 | **自主评审** |

> 任务书原文把 1/4/6/8/9 标为「人工评审」。本次长程执行按 `EXECUTION_PROMPT.md` 改为**自主评审**：由执行方完成评审并记录「自主评审」+ 日期 + 结论，不等待人工确认。**允许停下的只有三种情况**：附录 C 的终止判据成立、缺失不可获取的凭据/授权、或无可备份回滚的真实用户数据破坏。

任务书 13.3 的「必须人工决策」清单在本任务中一律改为自主决策，并按「背景 / 候选 / 结论 / 理由 / 影响 / 复审条件 / 证据」写入 `DECISIONS.md`。
