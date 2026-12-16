# Model Status Awareness — 进度

**任务书：** `docs/goal/OctoAgent 模型闲忙状态感知系统——长程开发任务书.md`（v2）  
**分支：** `feat/model-status-awareness`（基于 `origin/dev` @ `90d05ab00`）  
**当前阶段：** P3 Provider 健康检测  
**最后更新：** 2026-12-16

## 基线信息

- 基线 commit：`90d05ab00dbca24c6021db223c318bdb9de3d98b`（`origin/dev`）
- 工作区：未跟踪的 `docs/goal/`、`packages/desktop/runtime/` 视为用户工作，不覆盖、不提交
- 测试工具链：`bunx --bun bun@1.3.13 test --timeout 30000 <path>`（在 `packages/opencode` 目录执行）

## 阶段状态

| 阶段 | 状态 | 完成度 |
|---|---|---|
| P0 架构调研与设计 | 完成 | 100% |
| P1 请求生命周期采集 | 完成 | 100% |
| P2 状态管理与状态机 | 完成 | 100% |
| P3 Provider 健康检测 | 进行中 | 0% |
| P4 前端 UI 与集成 | 未开始 | 0% |
| P5 测试与最终交付 | 未开始 | 0% |

## 已完成任务

### P0
- [x] 四路并行调研（请求生命周期 / Provider 层 / 路由与 SSE / 前端 src + octoapp）
- [x] 产出 `architecture-analysis.md`、`integration-points.md`、`model-status-design.md`、`test-plan.md`、`DECISIONS.md`
- [x] 关键决策：D-01 实例级单例、D-02 providerInstanceId=providerID、D-03 modelKey 算法、D-05 事件命名、D-06 普通模块单例、D-07/D-08 请求种类与重试、D-09 路由双写、D-11 前端改 octoapp

### P1 请求生命周期采集
- [x] `src/model-status/key.ts`（modelKey 生成/解析）+ 单测
- [x] `src/model-status/redact.ts`（脱敏）+ 单测
- [x] `src/model-status/classify.ts`（错误分类、retry-after 解析）+ 单测
- [x] `src/model-status/tracker.ts`（幂等请求追踪）+ 单测
- [x] `src/session/llm.ts` 采集点：begin / sent / first-token / 成功 / 失败 / 取消（scope finalizer 兜底）
- [x] `src/session/processor.ts`：逻辑 requestID、重试 `retrying`、cleanup 兜底 `end`
- [x] 非主请求种类：title/compaction/auxiliary 显式标注（prompt/compaction/memory/studio）

### P2 状态管理与状态机
- [x] `src/model-status/engine.ts`（二维合成 + reasonCode 顺序 + 过期/retryAfter）+ 单测
- [x] `src/model-status/manager.ts`（按 directory 单例、sequence、事件发布、过期清扫、feature flag、配置覆盖）
- [x] `src/model-status/schema.ts`（Effect Schema + 4 个 BusEvent）
- [x] `src/config/model-status.ts` + `config.ts` 挂载 `model_status`
- [x] `Flag.OCTO_DISABLE_MODEL_STATUS` 硬关
- [x] `src/project/bootstrap.ts` 按实例应用配置
- [x] manager 集成单测（20 例）

## 已修改文件

**新增**
- `packages/opencode/src/model-status/{key,redact,reason,classify,tracker,engine,schema,config,manager}.ts`
- `packages/opencode/src/config/model-status.ts`
- `packages/opencode/test/model-status/{key,redact,classify,tracker,engine,manager}.test.ts`

**修改**
- `packages/core/src/flag/flag.ts`（`OCTO_DISABLE_MODEL_STATUS`）
- `packages/opencode/src/id/id.ts`（`request` ID 前缀）
- `packages/opencode/src/config/config.ts`（`model_status` 配置段）
- `packages/opencode/src/project/bootstrap.ts`（按实例 configure）
- `packages/opencode/src/session/llm.ts`（采集点 + `modelRequest` / `modelRequestKind`）
- `packages/opencode/src/session/processor.ts`（逻辑请求 ID、重试、cleanup 兜底）
- `packages/opencode/src/session/compaction.ts`、`src/studio/prompt-expansion.ts`、`src/studio/studio-service.ts`（辅助请求种类）

## 测试执行结果

| 命令 | 结果 |
|---|---|
| `bunx --bun bun@1.3.13 test --timeout 30000 test/model-status` | **71 pass / 0 fail**（6 文件） |
| `bun typecheck`（packages/opencode） | 通过 |
| `test/session/llm.test.ts` | 9 pass / 5 fail —— 与基线（stash 后）**完全一致**，为既有失败 |
| `test/session/processor-effect.test.ts` | 17 pass / 2 fail —— 与基线**完全一致**，为既有失败 |

## 遇到的问题

1. `Redact` 头部正则先于 Bearer 规则执行导致 token 残留 → 调整顺序并让头部规则吞到行尾。
2. `classify` 只认 `aborted` 字段，未识别 `MessageAbortedError` 名称 → 补充名称判断。
3. processor 的 retry `set` 回调在内部 gen 之外，无法访问局部 `modelRequestID` → 改用 create 作用域的 `activeModelRequestID`。
4. Effect 内 `Instance.current`（ALS）不一定可用 → manager 所有公开函数接受显式 `InstanceContext`，llm/processor 通过 `InstanceState.context` 传入。

## 下一步执行计划

1. P3：`src/model-status/probe.ts`（端点/鉴权/代理解析与 `resolveSDK` 同源）+ `health.ts`（并发、任务复用、retryAfter 退避、启动分批）+ 单测。
2. P3：Hono + HttpApi 路由（`GET /model-status`、`GET /model-status/:modelKey`、`POST /model-status/refresh`），重新生成 SDK。
3. P4：octoapp `model-status` context + 模型选择器圆点/Tooltip/刷新 + i18n。
4. P5：集成/E2E/性能验证、文档与验收报告。
