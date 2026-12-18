# M10 执行台账（四向核对）

> 目的：避免再出现 M9-38 式的「任务书条目未执行且未登记遗留」。
> 规则：**每一条**任务书条目都必须在本表出现，且四向状态一致——
> ① 任务书条目　② 执行记录（`docs/goal/deepseek-harness-migration/m10/<ID>.md`）　③ 提交说明　④ 账本（`PROGRESS` / `TEST_MATRIX` / `TEST_REPORT` / `RISK_REGISTER` / `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `UI_PARITY`）。
> 未执行的条目必须写明 **未执行 / BLOCKED** 及原因，**不得留空**。

- 分支：`exp/harness-base-switch`　基线 HEAD：`02bd77c9c`
- 本轮范围：M10-0（8 条）+ M10-I-1 + M10-B-1（spike）
- 状态取值：`TODO` / `WIP` / `DONE` / `BLOCKED` / `未执行`

## M10-0（合入前 P0 复核与已失效能力修复）— 闸门 G1

| 条目 | 优先级 | 执行记录 | 代码 | 红→绿证据 | 提交说明 | 账本 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M10-0-1 删除保护四态 | P0 | `m10/M10-0-1_M10-0-2.md` | DONE | 红 1 pass/4 fail → 绿 5 pass；AT-01 启动失败/超时均拒删 | 本轮提交 | `RISK_REGISTER` R-108 状态更新 | 跨宿主真租约探测 BLOCKED（Node/Bun 无 flock），用 15s 近期写入窗口 + 可恢复移动替代；**真实双宿主 AT-21 未跑** |
| M10-0-2 重叠停止闸门令牌 | P0 | `m10/M10-0-1_M10-0-2.md` | DONE | 红 → 绿 8 pass（AT-02 四时序） | 本轮提交 | — | `endStop` 签名改为令牌，调用点已同步 |
| M10-0-3 推理档位 | P0 | `m10/M10-0-3.md` + `m10/M10-0-3b.md` | DONE | 红 2 pass/5 fail → 绿 35 pass；集成缺口先红后绿 | 本轮提交 | — | 宿主 400 `UNSUPPORTED_REASONING_EFFORT`；`session-view` 档位变化即下发、不支持档位抛 `session/reasoning-effort-unavailable`（D-04）；**新会话首轮不带档位**（D-03） |
| M10-0-4 `/experimental/runtime` 守卫 | P0 | `m10/M10-0-4.md` | DONE | 红 10 fail（两后端 200）→ 绿 10 pass | 本轮提交 | — | Hono + Effect HttpApi 两个后端都堵；`test/server` 15→10 fail（无新增，见下） |
| M10-0-5 提交收据终局 | P0 | `m10/M10-0-5.md`（含集成复核） | DONE | 红 1 pass/7 fail → 绿；集成复核再红 2 → 修 → 77 pass | 本轮提交 | — | 集成复核发现并修复 `confirm()` 永不发起确认的缺陷；`needs-operator` 目前是**纯前端终态**（无后端持久化） |
| M10-0-6 会话加载失败可见 | P1 | `m10/M10-0-6.md`（含集成复核） | DONE（insight 侧） | 红 → 绿；集成复核重写测试后 13 pass + 全量无新增失败 | 本轮提交 | — | **`pages/make/index.tsx` 未接入**（最小改动已写在报告 §5，待裁决）；真实 Provider 的 DOM 覆盖因套件级 JSX 变换缓存限制改为 stub |
| M10-0-7 历史迁移产品化 | P1 | `m10/M10-0-7.md` | DONE（CLI） | 红 3 fail → 绿 3 pass（真实 DSH 迁移 + 回滚） | 本轮提交 | `MIGRATION_REPORT` 等「只有测试调用」的表述**未更新**（需授权） | D7 按建议走 CLI；设置页入口未做；无运行中应用互斥检测 |
| M10-0-8 M9-38 补做与补登 | P1 ▲ | `m10/M10-0-8.md` | DONE | 红 0 pass/6 fail → 绿 50 pass | 本轮提交 | **已补登**（`PROGRESS` / `TEST_MATRIX` / `RISK_REGISTER`） | 会话级流过期；commit 无 turn/step 时不置位（保 B13-1） |

## M10-I（与 dev 对齐，立即并行）

| 条目 | 执行记录 | 状态 | 备注 |
| --- | --- | --- | --- |
| M10-I-1 固定基线与节奏 | `m10/M10-I-1.md` | **DONE（2026-12-18）** | 283/195、399 文件（UI 183 / src 98）、重叠 79；重算脚本 + `dev-sync-history.tsv` + `DEV_SYNC_MATRIX.md` §7 |
| M10-I-2 `UI_PARITY.md` | — | 未执行 | |
| M10-I-3 R-88 五个取舍点 | — | 未执行 | |
| M10-I-4 PR #1264 冲突文件 | — | 未执行 | |
| M10-I-5 缺失文件与在收敛的线 | — | 未执行 | |

## M10-B（DSH 0.2.2-rc.5 → 0.3.0-rc.2 升级）— 闸门 G3

| 条目 | 执行记录 | 状态 | 备注 |
| --- | --- | --- | --- |
| M10-B-1 破坏性变更对照 + C.5 spike | `m10/M10-B-1.md` | **DONE（只读研究）** | C.5 八项全部给结论（1/2/3 实机，4–8 两侧源码逐字段）；**新发现 N1（阻断级）/ N2 / N3 + N4 / N5** |
| M10-B-2 调用点改造 | — | 未执行 | G3 前不启动 M10-C 去重与 M10-E |
| M10-B-3 升级 spike 验证 | — | 未执行 | AT-24 |
| M10-B-4 全量回归与 AT 重跑 | — | 未执行 | M10-0/A 的 AT 必须在 0.3 上重跑 |
| M10-B-5 打包源固化 | — | 未执行 | |
| M10-B-6 升级 ADR、回滚与护栏 | — | 未执行 | 护栏四项须有明确决定 |

### M10-B-1 的关键结论（下一轮输入）

- **N1（阻断级）**：0.3 的 SDK JSON-RPC 服务在**每个会话创建/恢复时挂载 agent preset**（0.2.2 明确不做）。
  OctoAgent 主会话将跑在 `agentPresets.default` 之下 → `octo-agent-persona`（`complete: true`，整段替换 system prompt）
  与 `octo-agent-tools` 工具掩码会作用到主会话；且 preset 由 `octo-agent-presets` 异步注册，
  **首条 prompt 早于注册完成会以 `agent-preset/not-found` 失败**。
- **N2**：`agent-preset-registry` 的 `default` 从「委派需要」变成「每会话必需」。
- **N3**：`restrict({deny})` 在 0.3 不再校验，`allow` 仍只接受继承名。
- **N4**：`imageRequestTarget` 是**运行时硬失败**（沿用 `maxBytes` → `INVALID_ATTACHMENT_REF`，图片降级为 placeholder）。
- **N5**：0.3 base 工具集已含 `apply_patch`（C.2-4 决策点成立）。
- C.5-1 实机：重复 row id = **后写者胜出、单实例、无告警**（仍建议改 patch）。

## M10-A / M10-C / M10-D / M10-E…H / M10-J

| 阶段 | 状态 | 备注 |
| --- | --- | --- |
| M10-A（10 条） | 未执行 | G1 |
| M10-C（6 条） | 未执行 | **G3 之后**才启动去重改造 |
| M10-D（10 条） | 未执行 | 与后端无耦合的 P0/P1 可在第一梯队 |
| M10-E（5 条） | 未执行 | **G3 之后**；完成即 G2 |
| M10-F/G/H | 未执行 | **G2 之后** |
| M10-J（6 条） | 随做随清 | J-6 已完成 M9-38 补登；其余未执行 |

## 本轮测试证据（2026-12-18，串行，固定二进制 bun 1.3.13）

> 环境：`OCTO_DSH_BIN=$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
> `OCTO_NODE_BIN=$PWD/../../.tmp/node24` `OPENCODE_RUNTIME=dsh` `OCTO_TOOL_BRIDGE_TEST=1`；
> 二进制 `/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`
> （并发 `bunx --bun bun@1.3.13` 会竞争并写坏 `$TMPDIR/bunx-501-bun@1.3.13`）。
> 基线树：`.tmp/m10-baseline`（`git worktree`，detached `02bd77c9c`）。

| 项目 | 命令 | 本分支 | 基线 `02bd77c9c` |
| --- | --- | --- | --- |
| opencode typecheck | `bun typecheck`（`packages/opencode`） | exit 0 | — |
| app typecheck | `bun typecheck`（`packages/app`） | exit 0 | — |
| runtime（真实 DSH） | `… test test/runtime --timeout 300000` | **546 pass / 9 skip / 0 fail**（555 用例 / 75 文件，263s，exit 0） | 504 pass / 9 skip / 0 fail（513 / 66，243s，exit 0） |
| server | `… test test/server --timeout 300000` | 288 pass / 1 todo / **10 fail** | 287 pass / 1 todo / **11 fail** |
| app 全量 | `… test --conditions=browser --preload ./happydom.ts ./octoapp`（`packages/app`） | 1943 pass / 278 fail / 3 errors（2221 / 204） | 1913 pass / 280 fail / 3 errors（2193 / 200） |

- **runtime / server / app 三组均无新增失败**；app 与 server 各有 1–2 条基线失败在本分支通过。
- `test/server` 的 10 个失败为既有基线（任务书记 11 个，实测 10–15 随环境波动），属 M10-J-4 待 triage。
- app 全量 278 个失败为**基线既有**（同命令基线 280），根因之一是套件级 JSX 变换缓存（`React is not defined`）。
- **未执行**：`packages/desktop` 套件（本轮未触碰桌面代码）、8h soak、provider 兼容性矩阵（9 skip 即此）、
  真实 provider / 浏览器与打包态人工验收、DSH 0.3 上的重跑（M10-B-4）。

## 本轮新增/修改的决策点（需用户确认）

| 编号 | 决策 | 本轮采用 | 影响 |
| --- | --- | --- | --- |
| D-01 | 不支持的推理档位：显式报错 vs 降级 | **显式报错**（`session/reasoning-effort-unavailable` / 宿主 400） | 符合任务书「不得静默丢弃」；若要「降级 + UI 提示」需另做 app/i18n |
| D-03 | 新会话首轮不带档位 | 保持现状（会话懒创建 → `session/not-found`），第二条起生效 | 首轮档位不生效 |
| D-04 | 显式档位 + `session/model-unavailable` 不再静默回退专用 runtime | **抛错**；无档位调用方行为不变 | 口径变化 |
| D-05 | `needs-operator` 收据终态 | 纯前端（无后端持久化 / 人工队列，刷新即丢） | 跨刷新不可恢复 |
| D-06 | `missing` 收据仍映射 `unknown` | 未改语义 | 是否应直接映射 `retry` 待裁决 |
| D-07 | 未确认收据关闭策略 | **二次确认**（非禁止关闭） | |
| D-08 | 迁移入口形态 | **CLI**（`bun run migrate:sessions`），未做设置页 | 是否还需设置页、是否迁移 empty/archived 会话、是否强制互斥检测 |
| D-09 | 账本「只有测试调用」表述更新 | **未执行**（需授权改 `MIGRATION_REPORT` / `PROGRESS` / `DECISIONS`） | |
| D-10 | SDK 重新生成 | **未执行**（`/experimental/runtime` prompt 成功体新增可选 `reused?`） | 建议在 M10-B 一并重生成 |
| D-11 | `pages/make/index.tsx` 加载失败错误态 | **未接入**（最小改动见 `M10-0-6.md` §5） | |
