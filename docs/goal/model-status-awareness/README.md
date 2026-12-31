# Model Status Awareness

OctoAgent 原生模型状态感知：在模型选择器中用绿/黄/红/灰圆点展示「模型服务健康状态」与「近期响应性能」，
并把状态变化实时推送到所有窗口。本客户端的请求占用（`activeRequests` / `queuedRequests`）
只作为辅助信息展示（Tooltip + 圆点外环），不参与颜色决策（PR #1279 语义变更，见 `DECISIONS.md` D-19~D-24）。

- 任务书：`docs/goal/OctoAgent 模型闲忙状态感知系统——长程开发任务书.md`（v2）
- 分支：`feat/model-status-awareness`（基于 `origin/dev` @ `90d05ab00`）
- 进度：`progress.md`｜决策：`DECISIONS.md`｜风险：`RISK_REGISTER.md`｜回滚：`ROLLBACK.md`

## 文档索引

| 文档 | 内容 |
|---|---|
| `architecture-analysis.md` | P0 现状调研（进程模型、Provider 层、请求链路、路由/事件、前端、测试体系） |
| `integration-points.md` | 新增/修改文件清单与接入点 |
| `model-status-design.md` | 数据结构、合成规则、异常升级、参数、事件、接口 |
| `state-machine.md` | 状态机与 reasonCode 细则 |
| `provider-adapters.md` | 探测策略、端点解析、错误映射 |
| `api-specification.md` | HTTP 接口、事件、sequence 语义、SDK 用法 |
| `test-plan.md` | 测试计划 |
| `test-report.md` | **实际执行结果**（单测 / 集成 / 真机 E2E / 性能） |
| `known-issues.md` | 已知缺口与既有失败 |
| `acceptance-report.md` | 对照任务书 §12 的验收结论 |
| `progress.md` | 阶段进度与下一步 |
| `DECISIONS.md` | 与任务书不一致处的取舍记录 |

## 代码结构

```
packages/opencode/src/model-status/
├── key.ts        modelKey 生成/解析（providerID::encodeURIComponent(modelID)）
├── reason.ts     状态/原因/请求种类枚举
├── redact.ts     错误信息脱敏
├── classify.ts   错误分类 + Retry-After 解析
├── tracker.ts    请求生命周期追踪（幂等、计数按需派生）
├── engine.ts     纯函数状态合成（二维合成表）
├── schema.ts     Effect Schema + 4 个 BusEvent
├── config.ts     运行时默认值与覆盖解析
├── manager.ts    按 directory 的单例：聚合、sequence、事件、过期清扫、feature flag
├── probe.ts      Provider 探测（GET /models，端点/鉴权与 resolveSDK 同源）
├── health.ts     探测调度（并发、任务复用、retryAfter、手动刷新限频、启动分批）
└── providers.ts  注册模型 + 按实例确保 checker

packages/opencode/src/config/model-status.ts   配置段
packages/opencode/src/server/routes/instance/model-status.ts            Hono 路由
packages/opencode/src/server/routes/instance/httpapi/{groups,handlers}/model-status.ts  HttpApi

packages/app/octoapp/
├── utils/model-key.ts                 与服务端一致的 modelKey
├── utils/model-status-text.ts         圆点 / Tooltip 文案决策（纯函数）
├── context/model-status-store.ts      sequence 守卫的纯状态容器
├── context/model-status.tsx           快照 + 事件订阅 + 刷新
└── components/model-status-indicator.tsx  圆点 / Tooltip 行 / 刷新按钮 / 分组头
```

## 运行测试

```bash
# 服务端（必须在 packages/opencode 目录）
bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts
bun typecheck

# 前端（必须在 packages/app 目录）
bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils ./octoapp/context/model-status-store.test.ts
bun typecheck
```

## 开关

- 配置：`model_status.enabled: false`（或任意参数覆盖，见 `src/config/model-status.ts`）
- 环境变量硬关：`OCTO_DISABLE_MODEL_STATUS=1`（不创建状态、不采集、不探测、不发事件、UI 不渲染圆点）
