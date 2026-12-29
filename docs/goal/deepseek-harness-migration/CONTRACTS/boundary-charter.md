# DSH 边界宪章(boundary-charter)

**版本:** 1.1　**最后更新:** 2026-12-29　**责任阶段:** M16 起,全程有效

> 依据用户裁决(2026-12-28):**不改 DSH 任何代码,只修改隔离层**。本契约把该约束固化为可审计的边界;违反禁止清单任何一条即整改,无豁免。任务书:[OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md](../../OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md)。决策:D-122。

## 1. 定义

- **DSH**:`@deepseek-ai/dsh` pristine npm 安装(独立目录,如 `~/octo-dsh-runtime` 或 CI 固定安装),黑盒。升级 = 换包 + 重签 manifest(§5)+ 跑版本矩阵,不存在"先改 DSH"的路径。
- **隔离层**:全部为 OctoAgent 自有代码,分两侧:
  - host 侧:`packages/opencode/src/runtime/`(spawn 子进程、协议、投影、状态机);
  - DSH 侧:`packages/octo-*`(7 个插件包,经 profile symlink 挂进 DSH 进程,消费 cordis 注入)。

## 2. 允许的四个公开面(隔离层接触 DSH 的全部方式)

| # | 公开面 | 现有使用 | 依据 |
|---|---|---|---|
| ① | stdio JSON-RPC(SDK 协议,8 个 client→server 方法) | `src/runtime/transport.ts` | D-026 |
| ② | Profile 组合:`profile.yaml` + `cordis.patch.yml` 行(patch 的是**插件配置**,DSH 官方机制,非源码) | `src/runtime/profile.ts` / `profile-merge.ts` | D-007 |
| ③ | 插件注入:cordis `inject` / `ctx.get(...)` 声明的服务(插件 API 是公开扩展机制) | `packages/octo-runtime/index.js` | D-025 |
| ④ | 自有回环控制面:`octo-runtime` 在 DSH 进程内提供的 loopback HTTP + SSE | `src/runtime/control.ts` | D-025 |

## 3. 禁止清单(守护测试覆盖,见 §6)

1. 修改 DSH 安装目录(`node_modules/@deepseek-ai/**`)任何文件;
2. fork DSH、patch-package、源码级替换;
3. 隔离层(host 侧与 octo-*)对 `@deepseek-ai/*` 的**静态 import / require / 动态 import**;JSDoc 类型引用仅允许 `@deepseek-ai/cordis` 的 `Context`;octo-* 的 `package.json` 不得声明 `@deepseek-ai/*` 依赖;
4. 绕过 DSH API 直写其 storages / session 日志(数据文件由其 API 产生);
5. 依赖 DSH 内部文件布局:profile 生成器中的 `!!js` 路径解析必须命中白名单(当前仅 `@deepseek-ai/dsh-agent-preset`)。

## 4. 注入服务清单(公开面③的基线,D-123;M16-T4 机械全量复核)

octo-* 插件当前消费的 cordis 服务(**变更须先改本清单并跑版本矩阵**;由 `boundary-services.test.ts` 机械扫描冻结,含注入声明、`ctx.get(...)` 与 `ctx.<service>` 属性访问三种形式):

**octo-runtime**:`sessionController`、`sessions`、`sessionPersistence`、`agents`、`agentTeams`、`goals`、`jobs`、`subagents`、`pluginManager`、`pluginMarket`、`connection`、`modelController`、`settingsController`、`sessionProjections`、`commands`、`compaction`、`agentDefaultModel`、`attachments`、`tokenMeter`、`toolResultPruner`、`workspaceChanges`、`configEditor`、`settings`(v1.1,D-126:插件配置编辑——`settings` 读写字段的即时表单,`configEditor` 读写行的完整配置)
**octo-model-bridge**:`llm`　**octo-tool-bridge**:`tools`　**octo-mcp-bridge**:`mcpManager`　**octo-agent-presets**:`agentPresets`(及自有的 `octoAgentPresets`)　**octo-agent-persona**:`systemPrompt`　**octo-agent-tools**:`tools`

新增服务消费 = 契约变更(本文件递增版本、`DECISIONS.md` 登记,并更新 `boundary-services.test.ts` 的冻结集)。

## 5. DSH 安装完整性(manifest)

`docs/goal/deepseek-harness-migration/dsh-manifest.json` 记录当前 DSH 包的文件数与聚合哈希(排除点文件)。升级流程:

1. 新目录安装目标版本;
2. `OCTO_DSH_BIN=<新bin> OCTO_BOUNDARY_MANIFEST_UPDATE=1 bun test boundary-manifest` 重签;
3. 连同 manifest 提交,跑版本矩阵(0.3.0-rc.2 / 0.2.2-rc.5 基线扩列)。

## 6. 守护机制(可执行,进 CI)

`packages/opencode/test/runtime/`:

| 测试 | 断言 | 依赖 |
|---|---|---|
| `boundary-imports.test.ts` | octo-* 与 `src/runtime` 对 `@deepseek-ai/*` 的 import 类引用为 0(cordis JSDoc 类型白名单);octo-* package.json 无 `@deepseek-ai/*` 依赖 | 无 |
| `boundary-yaml-js.test.ts` | profile 生成器所有 `!!js` 行中的 `@deepseek-ai/*` 引用命中白名单 | 无 |
| `boundary-manifest.test.ts` | DSH 安装与 manifest 一致;不符即失败并提示重签流程 | `OCTO_DSH_BIN`(未设则 skip,与真实 DSH 测试同惯例) |
| `boundary-services.test.ts` | octo-* 消费的注入服务集与 §4 冻结清单一致(增删均为契约变更) | 无 |

**每个实现批次验收时复跑三件套**,作为边界零突破的持续证据。

## 7. 复审条件

- DSH 发布正式版或 protocol 变更时:重跑矩阵 + 复审禁止清单第 5 条白名单;
- 隔离层需要 DSH 尚不提供的能力(如 M16-T1 的 Plan 批准):**只能从四个公开面组合**,组合不出则隔离层合成(防腐层模式),不得要求改 DSH。
