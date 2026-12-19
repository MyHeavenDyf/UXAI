# 测试报告

> **⚠️ 口径更新（2026-12-18，M10-J-6；2026-12-18 第五十四批修正）**：本报告是**阶段 9（2026-12-14）当时口径**的历史记录，
> 其中的 `172 pass / 8 skip`、`9/9`、`8 小时 soak` 等数字**不是当前口径**。
> **当前口径以 `TEST_MATRIX.md` 最新一节为准**（M10 各批见 §30–§37，最新在 **§37**）与 `m10/README.md`；
> **本节不再硬编码数字**——此前这里写的 `607 / 288 / 1943 / 241` 已落后于 §37（`636 / 316 / 2044 / 243`），
> 现由 `scripts/m10-fourway-check.py` 校验「本文件的『当前口径』块若出现四组数字，必须与 TEST_MATRIX 最新一致」。

> **M11（2026-12-19）**：M11 进行中；定向测试证据见 `m11/README.md` 与 `m11/AT_CHECKLIST.md`；**M11 最终 SHA 上的全量复验待 M11-0-14**（本报告不重复硬编码 M11 数字）。

**状态：** 阶段 9 完成并完成第八轮 P1 整改；R-56 为中风险跟踪项。
**日期：** 2026-12-14
**分支 / HEAD：** `exp/harness-base-switch`（功能验收 `c77535198`；打包 `d62494284`；文档签收 `4880292fb`）
**环境：** macOS 26.6.2 x64；私有 Bun 1.3.13（`~/dsh-spikes/bun-1.3.13/bun`）；DSH `0.2.2-rc.5`。
**约束：** 不读写真实用户 DB/会话/附件；真实 provider 凭据只经环境变量。

## 1. 执行范围

| 类别 | 命令 | 结果 |
|---|---|---|
| 根构建 | `bun turbo build --continue` | **9/9 successful** |
| 类型检查 | `packages/{opencode,app,desktop}` 的 `bun typecheck` | 通过 |
| Runtime 专项（真实 DSH） | `OCTO_DSH_BIN=… OCTO_TOOL_BRIDGE_TEST=1 bun test --timeout 300000 test/runtime` | **172 pass / 8 skip / 0 fail**（655 assert；4 个 tool-bridge 用例需 `OCTO_TOOL_BRIDGE_TEST=1`，否则 skip） |
| 历史迁移（真实 DSH） | `bun test test/runtime/migration.integration.test.ts` | **4 pass / 0 fail**（34 assert） |
| 无默认模型启动引导 | `bun test test/runtime/model-bootstrap.test.ts` | **2 pass / 0 fail**（列表降级 200；显式模型可启动 runtime） |
| 上下文注入过滤 | `bun test test/runtime/memory.test.ts` | **3 pass**（runtime/skill/time 注入不进入对话） |
| 实时流式 | 直连 AgentRuntime + 慢速 stub；`/global/event` 抓包 | `part.delta` 在 commit 前到达；全局流收到 delta×3 + provisional `message.removed`×1；`service.integration.test.ts` 通过（D-096） |
| 模型选择 | 两 provider 隔离集成（脚本探针） | 列表用 octo-a 启动，prompt octo-b → assistant `modelID=model-b`（D-097） |
| 分块回归 | `~/dsh-spikes/phase9g/run-chunks.sh`（私有 bun 1.3.13） | **43 块 / 3,549 用例 / 132 失败**（基线 3,441 / 138） |
| Electron UI E2E | `OCTO_E2E_PACKAGED=1 node ~/dsh-spikes/e2e/e2e.mjs`（随包资源 + 真实 provider） | **12/12 PASS**（2026-12-15，`.app/Contents/Resources`；流式/模型修复后 `e2e-final4.log`） |
| 打包 | `CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir` | `.app` / `.zip` / `.dmg`，随包 DSH 可启动 |
| 随包 runtime | `node scripts/verify-packaged-runtime.mjs` | **ok:true**（随包 Node 24.19.0 + DSH 0.2.2-rc.5 + octo-runtime；控制面握手/health/401；6 项许可资产） |
| 8h soak | `script/measure-runtime.ts --soak-minutes 480` | **完成：77,790 turn / 0 失败 / 518 重启**；R-56 降级为「中」（footprint 判定） |

## 2. 汇总

```markdown
- 执行日期：2026-12-12 ~ 2026-12-14
- DSH 版本：0.2.2-rc.5（commit 9c2670d3bce5275e0d1610272958121af87787bb）
- Runtime 专项通过率：172 pass / 8 skip / 0 fail（8 skip 为需要真实 provider 或平台条件的用例；2026-12-16 第九轮评审 P1-34 注：CI 未设置 `OCTO_DSH_BIN`，这 12 个真实 DSH 套件在 CI 中整体 skip，CI 绿灯不代表 DSH 路径被覆盖；`test.yml` 新增受仓库变量控制的 `dsh-runtime` job）
- 分块回归：3,549 用例 / 132 失败（基线 3,441 / 138；无本分支引入的确定性失败）
- P0 缺陷：0 开放（P0-01…P0-06 已关闭，见 PHASE9_REPORT §12）
- P1 缺陷：R-53 顶层 preset 限制已显式签收（D-093）；R-56 已完成 8h soak 并降级为「中」（宿主无持续泄漏，DSH 重启峰值随历史增长）
- 与基线对比：真实修复 control-plane 16→10、format 1→0、mcp 8→7、tool 3→2；
  新增 +1 的 config/session/studio 已归因为并发/时序噪声（§3）
```

## 3. 失败清单与 triage

### 3.1 分块回归逐块对比（42 个可比块）

| 块 | 基线失败 | 本轮失败 | 归因 |
|---|---|---|---|
| `control-plane` | 16 | 10 | 本分支真实修复（同 34 用例） |
| `format` | 1 | 0 | 真实修复 |
| `mcp` | 8 | 7 | 真实修复 |
| `tool` | 3 | 2 | 真实修复 |
| `config` | 7 | 8 | 并发噪声：失败用例单跑 **3/3 通过**（`loads plural providers and plugins from project config with relative plugin paths`） |
| `studio` | 3 | 4 | 并发噪声：进程恢复用例单跑 **3/3 通过** |
| `session` | 14 | 15 | 时序噪声：5 条新增失败在**本分支未改动**的 `test/session/prompt.test.ts`（`git diff origin/dev` 为空）；`cancel interrupts` 3/3、`interrupt propagates` 2/2、`queued callers` 停 soak 后 5/5、`BusyError` 停 soak 后通过；`loop waits while shell runs` 在 load≈4 时可复现（50ms/200ms 断言） |
| `agent` | 2（63 用例） | 2（63 用例） | 与基线一致；并行分块时被 Bun/JUnit 报告器偶发 SIGILL（exit 134、0 用例），单独 JUnit 复跑 63/2 |
| `snapshot` | 0（exit 134） | 0（exit 134） | 基线与本轮都被报告器 SIGILL 中断，无数据（R-26/R-49） |
| `runtime` | — | 181 / 0 | 全部通过 |
| `server` | 12 | 12 | 与基线一致（R-23 既有失败，含 OAuth 超时等环境相关用例） |
| `schedule` | 新块 | 30 / 0 | 新增覆盖（后台入口） |
| 其余 30 块 | — | 0 | 与基线失败数一致 |

### 3.2 既有失败（基线同源，未在本分支新增）

`provider` 41、`session` 15、`server` 12、`skill` 11、`control-plane` 10、`config` 8、`mcp` 7、`file` 5、`share` 5、`studio` 4、`plugin` 3、`ide` 2、`project` 2、`tool` 2、`memory` 1、`cli` 1、`storage` 1。
主要类别：真实 provider/凭据与网络（provider、storage、session 流式）、宿主环境（skill 配置目录 R-28、IDE 变量 R-27）、既有基线失败（R-23/R-26/R-32）。逐条处理不在本次范围；以 phase9b 基线为对照，本分支**未新增确定性失败**。

## 4. 覆盖缺口

- **Windows / ARM64**：用户已把发布范围收窄为 macOS x64（R-33），未执行。
- **真实用户数据迁移**：按约束只做隔离夹具；上线前需在真实数据副本上做一次只读演练（MIGRATION_REPORT §6）。
- **Playwright `packages/app/e2e`**：未执行；替代为 Electron UI E2E（随包资源 + 真实模型，12/12）。
- **更大规模真实负载**：用户明确不要求；保留 8h soak + 分块回归。
- **附件/图片历史迁移**：未覆盖（R-09/R-21，MIGRATION_REPORT §6）。

## 5. 结论

- 任务书阶段 9 的 P0 测试全部通过；无可归因于本分支的 P0/P1 回归。
- 核心能力、真实 DSH 集成、UI E2E、打包产物均有可复现证据（见 `FINAL_ACCEPTANCE.md`）。
- 8h soak 已完成（77,790 turn / 0 失败 / 518 重启）；R-56 按预定义判据降级为「中」（宿主无持续泄漏，DSH 重启峰值随累计历史增长）。
- 是否满足任务书最终验收：**macOS x64 范围内满足**（R-56 为中风险后续项）。
