# Model Status Awareness — 进度

**任务书：** `docs/goal/OctoAgent 模型闲忙状态感知系统——长程开发任务书.md`（v2）  
**分支：** `feat/model-status-awareness`（基于 `origin/dev` @ `90d05ab00`）  
**当前阶段：** P5 收尾（代码与测试完成，文档已补齐，剩余 Windows 验证与提交）  
**最后更新：** 2026-12-16

## 基线信息

- 基线 commit：`90d05ab00dbca24c6021db223c318bdb9de3d98b`（`origin/dev`）
- 工作区：未跟踪的 `docs/goal/`（任务书与 `_archive`）、`packages/desktop/runtime/` 视为用户工作，不覆盖、不提交
- 测试工具链：`bunx --bun bun@1.3.13 test --timeout 60000 <path>`（在对应包目录执行）

## 阶段状态

| 阶段 | 状态 | 完成度 |
|---|---|---|
| P0 架构调研与设计 | 完成 | 100% |
| P1 请求生命周期采集 | 完成 | 100% |
| P2 状态管理与状态机 | 完成 | 100% |
| P3 Provider 健康检测 | 完成 | 100% |
| P4 前端 UI 与集成 | 完成 | 100% |
| P5 测试与最终交付 | 基本完成 | 80%（Windows / Electron E2E 未验证） |

## 提交记录

| commit | 内容 |
|---|---|
| `d3a3b7e5f` | P1/P2：采集点、tracker、engine、manager、config、flag、71 个单测 |
| `64459d012` | P3：probe、health、providers、Hono + HttpApi 路由、SDK 重新生成、29 个测试 |
| `e096fc381` | P4：octoapp modelKey、store、context、indicator、模型选择器接入、i18n |
| `2a3ba444b` | LLM 入口端到端状态流转测试 |
| （待提交） | 子菜单刷新入口、文档补齐 |

## 已完成任务

### P0
- [x] 四路并行调研（请求生命周期 / Provider 层 / 路由与 SSE / 前端 src + octoapp）
- [x] `architecture-analysis.md`、`integration-points.md`、`model-status-design.md`、`test-plan.md`、`DECISIONS.md`

### P1 请求生命周期采集
- [x] `key.ts` / `redact.ts` / `classify.ts` / `tracker.ts` + 单测
- [x] `llm.ts` 采集点：begin / sent / first-token / success / failed / cancelled（scope finalizer 兜底）
- [x] `processor.ts`：逻辑 requestID、重试 `retrying`、cleanup 兜底 `end`
- [x] 请求种类：primary / subagent / title / compaction / auxiliary（辅助不计入对外占用）

### P2 状态管理与状态机
- [x] `engine.ts`（二维合成、reasonCode 顺序、过期与 retryAfter）+ 单测
- [x] `manager.ts`（按 directory 单例、sequence、事件发布、过期清扫、generation 防旧覆盖、feature flag）
- [x] `schema.ts`（Effect Schema + 4 个 BusEvent）、`src/config/model-status.ts`、`Flag.OCTO_DISABLE_MODEL_STATUS`
- [x] `bootstrap.ts` 按实例应用配置

### P3 Provider 健康检测
- [x] `probe.ts`（白名单 SDK、端点/鉴权与 `resolveSDK` 同源、仅 `GET /models`）
- [x] `health.ts`（并发上限、任务复用、retryAfter 退避、手动刷新限频、启动分批）
- [x] `providers.ts`（注册模型 + 按实例确保 checker）
- [x] Hono + HttpApi 双路由、重新生成 SDK、bootstrap 后台启动

### P4 前端
- [x] `octoapp/utils/model-key.ts`、`context/model-status-store.ts`、`context/model-status.tsx`
- [x] `components/model-status-indicator.tsx`（圆点、Tooltip 行、刷新按钮、分组头；无 provider 时安全降级）
- [x] `dialog-select-model.tsx` 接入（含子菜单状态工具条）、`octo.tsx` 挂载、en/zh i18n

### P5
- [x] 服务端 106 个测试、相关前端测试、两个包 typecheck
- [x] 真机 E2E：busy→available、并发计数、SSE 事件、多窗口同步、刷新入口、截图
- [x] 性能实测（查询 P95、事件延迟、请求链路开销）
- [x] 回归核对（与 stash 基线对比）
- [x] 文档：README / api-specification / state-machine / provider-adapters / test-report / known-issues / acceptance-report / RISK_REGISTER / ROLLBACK
- [ ] Windows 实跑验证（需推送后由 CI 执行）
- [ ] Electron 壳层 E2E（无自动化，人工项）

## 已修改文件

**新增（服务端）**
- `packages/opencode/src/model-status/{key,reason,redact,classify,tracker,engine,schema,config,manager,probe,health,providers}.ts`
- `packages/opencode/src/config/model-status.ts`
- `packages/opencode/src/server/routes/instance/model-status.ts`
- `packages/opencode/src/server/routes/instance/httpapi/{groups,handlers}/model-status.ts`
- `packages/opencode/test/model-status/*.test.ts`（10 文件）、`test/server/model-status-routes.test.ts`

**新增（前端）**
- `packages/app/octoapp/utils/model-key.ts`（+ 测试）
- `packages/app/octoapp/context/model-status-store.ts`（+ 测试）、`context/model-status.tsx`
- `packages/app/octoapp/components/model-status-indicator.tsx`

**修改**
- `packages/core/src/flag/flag.ts`、`packages/opencode/src/id/id.ts`、`src/config/config.ts`、`src/project/bootstrap.ts`
- `packages/opencode/src/session/{llm,processor,compaction}.ts`、`src/studio/{prompt-expansion,studio-service}.ts`
- `packages/opencode/src/server/routes/instance/{index.ts,httpapi/api.ts,httpapi/server.ts}`
- `packages/sdk/js/src/v2/gen/{sdk.gen.ts,types.gen.ts}`（生成物）
- `packages/app/octoapp/{octo.tsx,components/dialog-select-model.tsx,i18n/en.ts,i18n/zh.ts}`

## 测试执行结果

| 命令 | 结果 |
|---|---|
| `bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts` | **106 pass / 0 fail** |
| `bun typecheck`（opencode / app） | 通过 |
| 前端 `model-key` / `model-status-store` / `i18n parity` | **11 pass / 0 fail**（相关目录 119 pass） |
| 真机 E2E（后端 + mock provider + 浏览器） | 通过（详见 `test-report.md`） |
| 性能 | 查询 P95 13.3ms；busy 事件 133ms；恢复 ~235ms；请求链路 0.33µs |

## 遇到的问题

见 `known-issues.md`（含已修复项与既有失败）。

## 下一步执行计划

1. 提交子菜单刷新入口与本轮文档。
2. 推送分支后由 CI 执行 Windows unit job，回填 `test-report.md` / `acceptance-report.md`。
3. Electron 壳层人工验证（窗口切换、退出清理）。
4. 可选后续：K-01（agent 旁路采集）、K-02（per-model 端点探测）、K-03（HttpApi 可选字段归一化）。
