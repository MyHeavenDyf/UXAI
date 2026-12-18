# M10-B-3 升级 spike 运行手册（**D-12 裁决后执行；本文件仅为手册，未执行**）

- 日期：2026-12-18（第六十六批）　执行者：lead
- 前置：**D-12 裁决**（建议方案①：主会话直通 preset + 注册完成前不放行首条 prompt）与 **D-12-1**（`system-prompt.personaPrefix` 处置）
- 目标：在 **DSH 0.3.0-rc.2** 上跑通「prompt + 工具 + 委派 + 取消 + 停止确认 + 历史读取 + 附件/图片」，并记录 **AT-24** 证据
- 本手册的**静态依据**已全部核实：`M10-B-2_plan.md` §6（API 目录）、§7（profile 行）、§8（N1 机制）、§9（tool-cordis/tool-subagent）、§11（选项①机制）、§12（B-1 的 N1–N5）

## 0. 环境（0.3 已在本地）

```bash
cd packages/opencode
export OCTO_DSH_BIN="$PWD/../../.tmp/dsh03/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN="$PWD/../../.tmp/node24"
export OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1
# 固定 bun 二进制（并发 bunx 会写坏共享缓存）
BUN=~/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe
node -p "require('$OCTO_DSH_BIN/../../package.json').version"   # 期望 0.3.0-rc.2
```

## 1. profile 临时改动（spike 用，最小集）

| 行 | 改动 | 依据 |
| --- | --- | --- |
| `mcp-manager` | `insert` → **patch**（id 冲突） | §7（sdk-app `:131-134` 已 insert 同 id） |
| `agent-preset-registry` | `insert` → **patch** + `disabled: false` + `config.default` | §7（base `:185-187` 为 `disabled: true`） |
| `skill-filesystem` | patch 的 `customSkillDirs` **并入 sdk-app 注入的 dsh-doc 目录** | §7（sdk-app `:73-80`） |
| 新增 `dsh-api-settings-controller` | 必须自行挂载（不在 sdk-app） | §6（包存在、client 引用） |
| `tool-fs` | `config: { applyPatch: false }`（0.3 默认注册 `apply_patch`） | §7 / D-14 |
| `action-cards` / `creation-recommendations` / `plugin-recommendations` / `tool-cordis` | `disabled: true` | §9（sdk-app 默认 insert）/ D-15 |
| `system-prompt` | 按 **D-12-1** 处置 `personaPrefix`（patch 为 `''` / 产品前缀 / 接受默认） | §8.2 |
| **直通 preset** | 注册 `PresetDefinition { id: "<passthrough>", plugins: [] }` 并设为 `default` | §11.1（空 plugins 类型合法，**mount 行为需本 spike 确认**） |

## 2. 验证清单（逐项记录命令 / 退出码 / 观察）

### 2.1 必须实机的 4 项（静态无法判定）

1. **空 plugins 的直通 preset 能否 mount**（§11.1）；失败时的错误与 roster 可见性；
2. **注册竞态**：`register` 异步且失败可见于 roster —— 首条 prompt 前 default 是否已就绪（否则 `agent-preset/no-default` / `not-found`）；
3. **升级前会话**（`presetForSession` 为 `null`）恢复时的行为 + `recordComposition` 自动补记 `agent-preset/selected`（§11.3）→ 复核 `memory.ts:453-457` 的 agent 归属；
4. **`startupWaitMs: 5000`** 对首条 prompt 时延的实际影响（§9 / D-16）。

### 2.2 B-1 的 V1–V5（实机效果）

- V1 主会话在 0.3 下实际挂载 default preset 的效果（**方案①下应为直通**：system prompt 不被 persona 整段替换、工具不被掩码）；
- V2 首条 prompt 的 `system/message` 与工具面；
- V3 委派（`tool-subagent` + `composeFrom` 继承父 revision；是否需显式传 `agentPreset`）；
- V4 取消 / 停止确认 / 队列；
- V5 历史读取与附件/图片（`imageRequestTarget` 的 `maxImageBytes`/`imageTargetBytes` 生效）。

### 2.3 AT-24 与回归

- **AT-24**：0.3 上跑通 prompt + 工具 + 委派 + 取消 + 停止确认 + 历史读取 + 附件/图片（任务书 §14）；
- **M10-0 / M10-A 的 AT 清单必须在 0.3 上重跑**（D9）；
- 跑 `test/runtime`（真实 DSH 0.3）与 `test/server`，记录 pass/fail/skip、命令、退出码与 SHA（**两组 runtime 套件覆盖重叠，数字不得相加**）。

## 3. 记录要求

- 每项：命令、退出码、关键观察（必要时贴日志片段）、结论（通过 / 失败 + 原因）；
- 失败项**不得以推断代替证据**；无法执行项标 **BLOCKED / 未执行**；
- 结论写入**执行时新建**的 B-3 报告（文件名 `M10-B-3.md`，放在本 `m10/` 目录；执行前不存在，故此处不写成 `m10/…` 链接以免被断链检查误报），并更新 `M10-B-2_plan.md` 的「仍未核验」清单、`AT_CHECKLIST.md` 的 AT-24、`TEST_MATRIX.md` 新一节。

## 4. 回滚

- profile 改动全部在 `packages/opencode/src/runtime/profile.ts`（及 spike 专用 preset 注册），**spike 结束后还原**；
- 运行时切回：`OCTO_DSH_BIN` 指回 `.tmp/dsh`（0.2.2-rc.5）或 `OPENCODE_RUNTIME=in-tree`；
- **不启用** `dsh-session-persistence-sqlite`（护栏）；会话格式仍 v4，**数据无需迁移**。

## 5. 状态

**本手册未执行**（等 D-12 / D-12-1 裁决）；本轮未改任何产品代码。
