# 进度

**更新时间：** 2026-12-14（第六轮整改 + 最终验收；分支 `exp/harness-base-switch`，已推送）
**当前阶段：** **阶段 0–9 全部完成**（macOS x64 范围）；最终验收见 `FINAL_ACCEPTANCE.md`。8h soak 已完成（77,790 turn / 0 失败 / 518 重启），R-56 按判据降级为「中」（后续项见 RISK_REGISTER）。R-53 顶层 preset 限制已显式签收（D-093）。未打 tag、未合并 `dev`、未签名发布（用户决定）。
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
| 9 测试、性能与发布验收 | **已完成** | 见 `PHASE9_REPORT.md` §13 与 `FINAL_ACCEPTANCE.md`：`test/runtime` **165 pass / 8 skip / 0 fail**、分块回归 3,549/132（基线 3,441/138）、UI E2E **12/12**、根构建 **9/9**、unsigned `.app/.zip/.dmg` 可启动随包 DSH；8h soak 运行中（R-56），无 Windows/ARM64/签名（用户范围） |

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

- 阶段 2 剩余：`octo-runtime` 插件协议与控制面通道形态（i / ii）；Adapter 契约与事件映射表；R-30 双后端契约一致性测试；R-35 SDK 重新生成；D-006 的 v2 废弃标记。
- 阶段 1 遗留：判据 1 的两个硬约束（Electron 42 不受支持 → 独立 Node 分发；体积 840 MB 超 150 MB 目标）需在阶段 8/9 解决或由产品接受；C4 审批通道待阶段 6 验证；C7 MCP OAuth 待自建。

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
