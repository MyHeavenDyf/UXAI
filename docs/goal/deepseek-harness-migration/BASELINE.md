# BASELINE — DSH 底座切换分支基线与环境

> 建立时间：2026-12-16（北京时间）
> 依据：`docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` M0
> 性质：事实记录。所有数字来自本机实际执行，命令可复现。

## 1. 代码基线

| 项 | 值 |
|---|---|
| 开发分支 | `exp/harness-base-switch` |
| 分支 HEAD | `cfc4031debd8d84b7ed5336be3b7ed0b958f66d3`（2026-12-16 21:00:14 +0800，`fix(runtime): 未物化会话的历史读取降级为空页`） |
| 主线基线 | `origin/dev` = `e0b2600b407f1862f8b5d6fa01d6a4070348f06a`（2026-12-16 20:17:31 +0800） |
| merge-base | `aab55d6d88e9ed2ba8537ca394c9fbf941b05c84` |
| ahead / behind | 179 / 132（`git rev-list --left-right --count origin/dev...HEAD`） |
| 工作树 | 仅有未跟踪文件：`docs/` 下 4 个任务书/评审 md、`.tmp/`（试合并 worktree 与 DSH 运行时副本）；无未提交源码改动 |

复现命令：

```bash
git log -1 --format='%H %ad %s' --date=iso HEAD
git log -1 --format='%H %ad %s' --date=iso origin/dev
git merge-base origin/dev HEAD
git rev-list --left-right --count origin/dev...HEAD
git status --porcelain
```

注意：本地 `dev` 分支停在 2026-12-14（`3eea4b1cb`），相对 `origin/dev` 少 122 个提交。**一切主线对比必须使用 `origin/dev` 固定 SHA**，不得使用本地 `dev`。

## 2. 工具链与环境

| 项 | 值 |
|---|---|
| 操作系统 | macOS 26.5（Build 25F71），arm64 |
| 系统 Node | v20.20.2（`/usr/local/bin/node`） |
| 仓库 Bun | 1.3.14（`packageManager` 固定 `bun@1.3.13`） |
| 测试执行 | `bunx --bun bun@1.3.13 test`（遵循 AGENTS.md，避免 1.4+ 的 `jsxDEV` 误报） |
| DSH 运行时 | `@deepseek-ai/dsh@0.2.2-rc.5`（与 `DECISIONS.md` 锁定版本一致） |
| DSH Node | v24.22.3（满足 DSH `engines.node`；本机 DSH 应用自带，副本位于 `.tmp/node24`） |

### 2.1 DSH 运行时的获取方式（本机可复现）

DSH 包未随仓库安装，真实 DSH 测试默认 skip。本次在 `.tmp/`（仓库内未跟踪目录）准备：

```bash
mkdir -p .tmp/dsh && cd .tmp/dsh && npm init -y && npm i @deepseek-ai/dsh@0.2.2-rc.5
cp "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/node/bin/node" .tmp/node24
codesign --force --sign - .tmp/node24
codesign --force --sign - .tmp/dsh/node_modules/node-addon-require-builtin-darwin-arm64/prebuilt/darwin-arm64-napi-v9.node
```

**已解决的阻塞**：直接用 DSH 应用自带的 Node 启动 DSH 时，`node-addon-require-builtin` 原生模块 `dlopen` 失败，报 `mapping process and mapped file (non-platform) have different Team IDs`——宿主 Node 与 npm 下载的 `.node` 签名 Team ID 不一致。对 Node 副本与该 `.node` 重新做 ad-hoc 签名后加载正常。这是**本机环境问题，不是仓库缺陷**，但会阻塞所有真实 DSH 验证，必须在任何机器上先确认。

运行真实 DSH 测试所需环境变量：

```bash
export OCTO_DSH_BIN="$PWD/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN="$PWD/.tmp/node24"
```

## 3. 类型检查基线

| 命令 | 工作目录 | 结果 |
|---|---|---|
| `bun typecheck` | `packages/opencode` | **通过**（`tsgo --noEmit`，exit 0） |

## 4. 测试基线（packages/opencode/test/runtime）

| 配置 | 命令 | 结果 |
|---|---|---|
| 默认（无 DSH） | `bunx --bun bun@1.3.13 test test/runtime --timeout 30000` | 165 pass / 91 skip / 0 fail（42 文件，15.70s） |
| 真实 DSH | 上述 + `OCTO_DSH_BIN` + `OCTO_NODE_BIN` | **216 pass / 16 skip / 0 fail**（42 文件，95.54s） |
| + tool bridge（opt-in） | 追加 `OCTO_TOOL_BRIDGE_TEST=1` | 6 pass / 0 fail |
| + model matrix（opt-in） | 追加 `OCTO_MODEL_MATRIX_TEST=1` | 6 pass / 0 fail（stub OpenAI 兼容 provider，无真实凭据） |

结论：**当前 HEAD 的 runtime 套件在真实 DSH 下全绿**（228 pass / 0 fail，含两组 opt-in）。默认 91 个 skip 全部由缺少 `OCTO_DSH_BIN` 引起；剩余 16 个 skip 由 `OCTO_TOOL_BRIDGE_TEST` / `OCTO_MODEL_MATRIX_TEST` 未开启引起，均已验证可跑通。

真实 DSH 证据层级说明：上述属于「真实 DSH + stub provider」，**不等于真实 provider 验证**；真实模型矩阵仍属 L2 BLOCKED（无凭据）。

## 5. 试合并基线

在 worktree `.tmp/trial-merge`（detached HEAD `cfc4031de`）执行：

```bash
git worktree add --detach .tmp/trial-merge HEAD
cd .tmp/trial-merge && git merge --no-commit --no-ff origin/dev
```

结果：**23 个冲突文件、57 处冲突标记**，合并未完成、未提交。详见 `TRIAL_MERGE_CONFLICTS.md`。`packages/opencode/src/runtime/*`（DSH 适配层）**无冲突**，冲突集中在 server 路由、app 前端、schedule 与 SDK 生成物。

## 6. 已知环境限制（影响 L2）

| 项 | 状态 | 说明 |
|---|---|---|
| 真实 provider 模型矩阵 | BLOCKED | 需要 DeepSeek/GLM 等真实凭据；当前仅有 stub provider |
| Windows x64 打包与运行 | BLOCKED | 本机为 macOS arm64，无 Windows 环境 |
| macOS 桌面打包产物 | 可尝试 | 需在后续阶段验证，尚未执行 |
| ≥8h 长时 soak | 可尝试 | 需预留运行窗口，尚未执行 |
| 真实外部副作用测试 | 需授权 | 一律使用本地可撤销模拟目标 |
