# Model Status Awareness — 进度

**任务书：** `docs/goal/OctoAgent 模型闲忙状态感知系统——长程开发任务书.md`（v2）  
**分支：** `feat/model-status-awareness`（基于 `origin/dev` @ `90d05ab00`）  
**PR：** https://github.com/MyHeavenDyf/UXAI/pull/1270  
**当前阶段：** 评审轮修复完成，已推送，等待 CI（linux + windows）结果回填  
**最后更新：** 2026-12-16

## 阶段状态

| 阶段 | 状态 | 完成度 |
|---|---|---|
| P0 架构调研与设计 | 完成 | 100% |
| P1 请求生命周期采集 | 完成 | 100% |
| P2 状态管理与状态机 | 完成 | 100% |
| P3 Provider 健康检测 | 完成 | 100% |
| P4 前端 UI 与集成 | 完成 | 100% |
| P5 测试与最终交付 | 完成（Windows 依赖 CI） | 90% |

## 提交记录

| commit | 内容 |
|---|---|
| `d3a3b7e5f` | P1/P2：采集点、tracker、engine、manager、config、flag |
| `64459d012` | P3：probe、health、providers、Hono + HttpApi 路由、SDK 重新生成 |
| `e096fc381` | P4：octoapp modelKey、store、context、indicator、模型选择器接入、i18n |
| `2a3ba444b` | LLM 入口端到端状态流转测试 |
| `314e6c103` | 子菜单刷新入口 + 交付文档 |
| （评审轮） | P1 全部 5 项 + P2 1~6 项 |
| `8c0b4a472` | 综合评审修复：模型列表逐模型判定、探测任务注册时序、误标红、单调时钟、日志与指标、前端白屏与断连、SDK `enabled` |
| `235c41244` | 刷新入口改用刷新图标 |
| `8d7b9b41a` | 探测请求带上 `chat.headers` 插件 header（昇腾 / Octo 特殊鉴权头） |
| `2791796d4` | 模型 ID 严格匹配、403 分类、流式读取上限、快照失败退避重试；已合入 `origin/dev` @ `426aa2d14` |

## 评审轮（PR #1270）修复清单

**P1（全部关闭）**

1. **状态同步竞争**：服务端 `ModelStatus.snapshot()` 原子返回 models+sequence；前端丢弃落后快照，`force` 仅用于重连/服务重启重新基线。
2. **重试故障误判**：按逻辑 `requestID` 去重失败观测，一次逻辑请求最多计一次。
3. **断连状态失效**：前端 `availabilityOf()` 断连一律 `unknown`；`server.connected` 强制重拉。
4. **功能开关**：`enabled(ctx)` 显式上下文；探测前校验；`onDisabled` 停止该目录 checker。
5. **探测准确性**：`provider.ts` 抽出共享 `resolveEndpoint()`，`resolveSDK` 与新 `Provider.probeEndpoint` 共用（baseURL 优先级、varsLoaders、`${ENV}`、apiKey、headers、自定义 fetch、bypass dispatcher）。

**P2**

1. `provider.updated` → `invalidateHealth()` + `checker.invalidate()` 重新探测。
2. `stop()` abort 在飞探测、清空任务与等待队列。
3. 原子快照（同 P1-1）。
4. 客户端级请求聚合（进程级 tracker）+ 目录级健康隔离。
5. `agent.ts` 的 `streamObject`/`generateObject` 旁路接入采集。
6. 按解析后的端点分组探测，健康按模型存储。
7. 多端验证：macOS + 浏览器多窗口已实测；Windows 依赖 CI；Electron E2E 无自动化。

**过程中发现并修复的回归**：bootstrap 启动探测会抢占测试 mock server 的响应队列（`llm.test.ts` 5→7 fail），改为「启动只注册模型、首次查询状态时探测」（D-15）。

## 测试结果（最新）

| 命令 | 结果 |
|---|---|
| `bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts` | **147 pass / 0 fail**（12 文件） |
| 前端 `model-key` / `model-status-store` | **16 pass / 0 fail** |
| `bun typecheck`（opencode / app） | 通过 |

回归：`test/schedule/worker.test.ts` 6 pass / 0 fail；`test/server/httpapi-bridge.test.ts` 27 pass / 1 fail（既有差异：session 路由参数 parity，**不含** `/model-status`）。

## 下一步

1. 查看 PR #1270 的 CI（linux + windows unit、e2e、typecheck、nix-eval）并回填 `test-report.md` / `acceptance-report.md`。
2. Electron 壳层人工验证（窗口切换、退出清理）。
3. 可选后续：K-03（HttpApi 可选字段归一化）、L1/L2 探测。
