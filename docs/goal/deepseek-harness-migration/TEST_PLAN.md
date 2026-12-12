# 测试计划

**状态：** 骨架，阶段 0 建立基线、阶段 9 完成验收。

## 1. 原则

- 新增测试必须落在现有 runner 与 CI 任务中（`turbo` 的 `test:ci` / `test:voice:ci` / `test:studio:ci`），禁止另起并行体系。
- 测试必须在各包目录内运行（根目录禁止跑测试）；使用仓库固定的 `bunx --bun bun@1.3.13 test ...`。
- 禁止通过删除测试、降低断言或绕开业务能力来通过测试。
- 必须提供 fake / replay LLM 适配器，使 TTFT、工具延迟、压缩行为在无网络波动下可复现。
- **基线执行形态（R-26）**：`packages/opencode` 全量 267 个文件无法在本机单进程跑完（SIGABRT / exit 134，31/267 后中止）。阶段 0 起基线采用「按 `test/<dir>` 分块、每块独立进程、junit 落盘」（`~/dsh-spikes/baseline/run-chunks.sh` + `aggregate.sh`）。阶段 9 前必须查清中止原因并给出 CI 可用的稳定运行方式；**禁止**以删测试、降低断言或缩小范围换取通过。

## 2. 既有回归基线（阶段 0 实测清点，2026-12-12）

| 包 | 测试文件数 | 说明 |
|---|---|---|
| `packages/opencode` | **267** | 含 `session/compaction.test.ts`（3894 行）、`revert-compact.test.ts`（759）、`prompt.test.ts`、`processor-effect.test.ts`、tool 24 个、server 43 个、session 27 个、cli 23 个、studio 18 个、plugin 17 个、util 15 个、config 10 个、provider 9 个 |
| `packages/app` | 236 | `src/**` 56 + `octoapp/**` 180 |
| `packages/core` | 16 | 含 `studio-board*.test.ts` |
| `packages/ui` | 7 | |
| `packages/desktop` | 20 | `src/main/*.test.ts` |
| E2E | 1 | Playwright `packages/app/e2e/todo.spec.ts` |
| Studio 画布验收 | NC-001…NC-120 | `packages/app/script/studio-canvas/` + `docs/testing/studio-canvas-*` |

### 2.1 CI 实际覆盖矩阵（`.github/workflows/test.yml:67` → `bun turbo test:ci test:voice:ci test:studio:ci`）

| turbo 任务 | 实际命令 | 覆盖范围 | 未覆盖 |
|---|---|---|---|
| `opencode#test:ci` | `bun test --timeout 30000`（单进程全量） | `packages/opencode/test/**` 全部 267 个文件 | — |
| `@opencode-ai/app#test:ci` | `bun test --preload ./happydom.ts ./src` | `packages/app/src/**`（56 个文件） | `octoapp/**` 180 个文件**不在 CI 中** |
| `@opencode-ai/app#test:voice:ci` | `bun test --conditions=browser --preload ./happydom.ts ./octoapp/pages/make/components/voice-input.test.ts` | 1 个文件 | — |
| `@opencode-ai/app#test:studio:ci` | `bun test --conditions=browser --preload ./happydom.ts ./octoapp/pages/studio/board ./octoapp/pages/studio/session-thumbnail.test.ts ./octoapp/pages/studio/studio-session-thumbnail.test.tsx ./octoapp/pages/studio/studio-session-sections.test.tsx ./octoapp/pages/studio/studio-sidebar-v2.test.tsx ./octoapp/pages/studio/studio-navigation.test.ts ./octoapp/pages/studio/studio-assets.test.tsx` | 7 个目标 | `octoapp/**` 其余 ~172 个文件**不在 CI 中** |
| `@opencode-ai/core#test:studio:ci` | `bun test ./test/studio-board.test.ts ./test/studio-board-edit.test.ts ./test/studio-board-thumbnail.test.ts` | 3 个文件 | `packages/core/test/**` 其余 13 个文件**不在 CI 中**（`core` 没有 `test:ci` 任务） |
| `@opencode-ai/ui#test:ci` | `bun test src` | 7 个文件 | — |
| `@octo-agent-ai/desktop` | **无 test 脚本** | — | 20 个文件**不在 CI 中** |
| E2E | `bun --cwd packages/app test:e2e:local`（`test.yml:145`） | 1 个 spec | — |

**结论（阶段 0 记录，不在本分支修复）：** CI 覆盖 ≠ 仓库测试总量；`packages/core`（13/16）、`packages/app/octoapp`（~172/180）、`packages/desktop`（20/20）不在 CI 回归内。阶段 9 的「全量回归通过」必须显式包含这些包，否则结论不成立。

### 2.2 阶段 0 基线结果（2026-12-12，详见 `PHASE0_REPORT.md` §5）

| 包 / 范围 | 执行方式 | 用例 | 失败 | 备注 |
|---|---|---|---|---|
| `packages/opencode` | 分块（每目录独立进程，junit 落盘） | 3383 | **142** | 267/267 文件覆盖；失败分类见 §5.3（A 模型目录离线 46 / B 宿主机配置 11 / C 双后端漂移 15 / D 测试隔离 20 / E fork 行为漂移 15 / F 时序敏感 10 / G 其它 25） |
| `packages/core` | 全量 `bun test --timeout 30000` | 207 | 2 | `observability`（fork 改了 `opencode.client` 来源）、`cross-spawn-spawner`（macOS `/var` 符号链接） |
| `packages/core` | CI 子集（3 个 studio-board 文件） | 42 | 0 | |
| `packages/ui` | `bun test src` | 32 | 0 | |
| `packages/app` | `test:ci`（`./src`） | 328 | 0 | |
| `packages/app` | `test:voice:ci` | 14 | 0 | |
| `packages/app` | `test:studio:ci` | 315 | 0 | |
| `packages/desktop` | 原始 `bun test`（无 `test` 脚本） | 205 | 0 | 20 个文件 |
| `packages/opencode` | **单进程全量** | — | — | **SIGABRT（exit 134）**，31/267 文件后中止，无汇总 → 不可作为基线形态（R-26） |
| E2E（Playwright） | **未执行** | — | — | 需 `packages/app` 的 `test:e2e:local` 与浏览器环境；阶段 9 执行 |

**阶段 9 的「无新增失败」判定规则**：以本表为对照；`packages/opencode` 必须用**同一分块形态**复跑（否则失败数不可比）。

## 3. 新增测试类别

| 类别 | 内容 | 责任阶段 |
|---|---|---|
| Runtime Contract 测试 | Adapter 接口、错误码、生命周期、取消、审批、事件游标重放 | 阶段 2 |
| 模型适配测试 | provider 兼容性矩阵：流式、reasoning、tool calling、多模态、usage、prompt cache | 阶段 3 |
| 工具测试 | 全部内置工具 + 幂等键 + 副作用不重复 | 阶段 3、6 |
| 持久化测试 | 耐久、单写者、崩溃修复、fork、格式演进、读模型 | 阶段 4 |
| 迁移测试 | 只读验证、迁移失败恢复、历史会话继续对话、分享/导入、回滚 | 阶段 4 |
| 压缩测试 | 现有 4.6k 行测试的等价语义 + 多轮压缩 + 超限恢复 | 阶段 5 |
| Memory 测试 | 提取、读取、隔离、无重复写入 | 阶段 5 |
| 插件测试 | Skill / MCP / 插件安装卸载、异常隔离、资源泄漏 | 阶段 6 |
| 多 Agent 测试 | 委派、汇总、取消、跨进程恢复、并发上限 | 阶段 7 |
| 产品层契约测试 | HTTP + SSE + 生成 SDK 契约不破坏；渲染层事件 reducer | 阶段 8 |

## 4. 故障注入清单（阶段 9，每个场景必须有可复现脚本与预期结果）

| 编号 | 场景 | 预期 |
|---|---|---|
| F-01 | 流式输出中杀进程 | 已 flush 事件零丢失；未结算 attempt 的行为符合 6.3 定义 |
| F-02 | turn 未闭合时杀进程 | interrupted turn closers；会话可继续对话 |
| F-03 | 工具执行中杀进程 | 不盲目重放；幂等键生效；外部副作用不重复 |
| F-04 | 审批等待中杀进程 | 行为符合 D-014 决策（恢复待审批 / 失败关闭），并有用户可见提示 |
| F-05 | 压缩过程中杀进程 | 孤儿压缩锁检测与恢复 |
| F-06 | 迁移过程中杀进程 | 迁移可重入、可回滚；原始数据未被破坏 |
| F-07 | 磁盘满 | 写入失败可捕获；不产生损坏日志；可恢复 |
| F-08 | DB 锁 / 单写者冲突 | `SessionAlreadyOwnedError` 可处理；不静默丢写 |
| F-09 | 网络断开（模型请求中） | 重试与错误语义符合定义；会话状态一致 |
| F-10 | 多会话并发时取消一个 | 其他会话不受影响（或符合降级方案并已记录） |
| F-11 | Runtime 进程反复崩溃 | 无资源泄漏；会话可恢复 |
| F-12 | 渲染层断线重连 | 事件游标补齐；UI 与日志最终一致 |
| F-13 | 长程任务跨进程重启 | 任务状态恢复；不重复执行已完成副作用 |
| F-14 | 8 小时连续运行 | 内存增长 ≤ 10%，无持续性泄漏 |

## 5. 性能测试要求

指标与阈值见任务书第 9 章。测量要求：冷启动 20 次取中位数与 P95；TTFT 与工具延迟 ≥ 200 次且使用 fake/replay 适配器；并发 ≥ 5 Session。

## 6. 测试报告

阶段 9 产出 `TEST_REPORT.md`：执行范围、通过率、失败清单与 triage、覆盖缺口、与基线对比。
