# M10 执行台账（四向核对）

> 目的：避免再出现 M9-38 式的「任务书条目未执行且未登记遗留」。
> 规则：**每一条**任务书条目都必须在本表出现，且四向状态一致——
> ① 任务书条目　② 执行记录（`docs/goal/deepseek-harness-migration/m10/<ID>.md`）　③ 提交说明　④ 账本（`PROGRESS` / `TEST_MATRIX` / `TEST_REPORT` / `RISK_REGISTER` / `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `UI_PARITY`）。
> 未执行的条目必须写明 **未执行 / BLOCKED** 及原因，**不得留空**。

- 分支：`exp/harness-base-switch`　基线 HEAD：`02bd77c9c`
- 状态取值：`TODO` / `WIP` / `DONE` / `BLOCKED` / `未执行`
- **M11（2026-12-19 起）**：M11 执行记录与四向核对见 `m11/README.md`；本文件保留 M10 批次、索引与历史记录。

## 导航（先看这 6 个）

| 想知道 | 看这里 |
| --- | --- |
| **整体到哪一步了 / 能不能宣布完成** | `m10/DOD_STATUS.md`（§17 十一条 DoD 逐条状态）、`m10/STAGE_REPORT_G1.md`（G1 阶段报告） |
| **还卡在哪些决策上** | `m10/DECISIONS_PENDING.md`（A 阻塞级 D-12 / B 影响 G1 / C 影响后续 / D 最小答复集） |
| **AT-01…AT-24 逐项证据** | `m10/AT_CHECKLIST.md` |
| **账本是否自洽** | `scripts/m10-fourway-check.py`（10 类检查，CI `ledger` job 门禁；本文件末节有结果） |
| **硬约束是否守住** | `m10/CONSTRAINTS_CHECK.md`（不推送 / 不扩展自建层 / 不删产品面 / 升级护栏） |
| **下一步怎么执行** | `m10/M10-B-2_plan.md`（升级）、`m10/M10-E-H_plan.md`（工作台）、`m10/M10-J-1_dmg-plan.md`（DMG）、`m10/M10-C-1.md`（组合缺口排期） |

**批次结构**：本文件按批次记录（第一批 M10-0+I-1+B-1 → 第六批 CORS/漂移/SDK/AT → 第七批起为 soak 与核对/预案）。
各批的逐条执行记录在 `m10/M10-*.md`（每个条目一份，含红→绿命令与退出码）。

## M10-0（合入前 P0 复核与已失效能力修复）— 闸门 G1

| 条目 | 优先级 | 执行记录 | 代码 | 红→绿证据 | 提交说明 | 账本 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M10-0-1 删除保护四态 | P0 | `m10/M10-0-1_M10-0-2.md` | DONE | 红 1 pass/4 fail → 绿 5 pass；AT-01 启动失败/超时均拒删 | 本轮提交 | `RISK_REGISTER` R-108 状态更新 | 跨宿主真租约探测 BLOCKED（Node/Bun 无 flock），用 15s 近期写入窗口 + 可恢复移动替代；**真实双宿主 AT-21 未跑** |
| M10-0-2 重叠停止闸门令牌 | P0 | `m10/M10-0-1_M10-0-2.md` | DONE | 红 → 绿 8 pass（AT-02 四时序） | 本轮提交 | — | `endStop` 签名改为令牌，调用点已同步 |
| M10-0-3 推理档位 | P0 | `m10/M10-0-3.md` + `m10/M10-0-3b.md` | DONE | 红 2 pass/5 fail → 绿 35 pass；集成缺口先红后绿 | 本轮提交 | — | 宿主 400 `UNSUPPORTED_REASONING_EFFORT`；`session-view` 档位变化即下发、不支持档位抛 `session/reasoning-effort-unavailable`（D-04）；**新会话首轮不带档位**（D-03） |
| M10-0-4 `/experimental/runtime` 守卫 | P0 | `m10/M10-0-4.md` | DONE | 红 10 fail（两后端 200）→ 绿 10 pass | 本轮提交 | — | Hono + Effect HttpApi 两个后端都堵；`test/server` 15→10 fail（无新增，见下） |
| M10-0-5 提交收据终局 | P0 | `m10/M10-0-5.md`（含集成复核） | DONE | 红 1 pass/7 fail → 绿；集成复核再红 2 → 修 → 77 pass | 本轮提交 | — | 集成复核发现并修复 `confirm()` 永不发起确认的缺陷；`needs-operator` 目前是**纯前端终态**（无后端持久化） |
| M10-0-6 会话加载失败可见 | P1 | `m10/M10-0-6.md`（含集成复核 + §7 补做） | DONE（insight + make spinner） | 红 → 绿；集成复核重写测试后 13 pass + 全量无新增失败 | 本轮提交 | — | **`pages/make/index.tsx` 未接入**（最小改动已写在报告 §5，待裁决）；真实 Provider 的 DOM 覆盖因套件级 JSX 变换缓存限制改为 stub |
| M10-0-7 历史迁移产品化 | P1 | `m10/M10-0-7.md` | DONE（CLI） | 红 3 fail → 绿 3 pass（真实 DSH 迁移 + 回滚） | 本轮提交 | `MIGRATION_REPORT` 等「只有测试调用」的表述**未更新**（需授权） | D7 按建议走 CLI；设置页入口未做；无运行中应用互斥检测 |
| M10-0-8 M9-38 补做与补登 | P1 ▲ | `m10/M10-0-8.md` | DONE | 红 0 pass/6 fail → 绿 50 pass | 本轮提交 | **已补登**（`PROGRESS` / `TEST_MATRIX` / `RISK_REGISTER`） | 会话级流过期；commit 无 turn/step 时不置位（保 B13-1） |

## M10-I（与 dev 对齐，立即并行）

| 条目 | 执行记录 | 状态 | 备注 |
| --- | --- | --- | --- |
| M10-I-1 固定基线与节奏 | `m10/M10-I-1.md` | **DONE（2026-12-18）** | 283/195、399 文件（UI 183 / src 98）、重叠 79；重算脚本 + `dev-sync-history.tsv` + `DEV_SYNC_MATRIX.md` §7 |
| M10-I-2 `UI_PARITY.md` | `m10/M10-I-2_M10-I-3.md` + `UI_PARITY.md` | **DONE** | 双方 SHA `3c0271eca` / `4d1b78a07`；模块级差异 + 6 条编译/语义冲突；**全部实机验收未执行** |
| M10-I-3 R-88 五个取舍点 | `m10/M10-I-2_M10-I-3.md` | **DONE（待裁决）** | 五点均给出事实 + 选项 + 建议，未替用户拍板 |
| M10-B-6 **升级护栏决定**（2026-12-19） | `m10/M10-B-6_guardrails.md` | **五项全部定案** | ① 不采用 `dsh-sdk-preset`；② 不启用 `dsh-session-persistence-sqlite`；③ `tool-fs.applyPatch=false`（已实施）；④ action-cards/推荐/`tool-cordis` 全部 disabled（已实施）；⑤ **`startupWaitMs` 不设置（保持 0）**——0.3 实测启动时延中位 872ms、D-12① 由构造保证首条 prompt 不失败、设 5000 最多加 5s 时延 |
| M10-B-3 **升级 spike 结果**（2026-12-19） | `m10/M10-B-3_spike-result.md` | **spike 通过** | **0.3 与 0.2.2 均 640 pass / 9 skip / 0 fail**（649 / 94）；profile 0.3 分支（D-12①/D-12-1①）+ 3 处 API 适配；**已知未解决**：0.3 的 `dsh-api-settings-controller` 在我们 composition 里未激活（探针证据）→ 控制面自投影兜底（**M11-0-15 第一百六十四批已澄清：运行期激活，旧探针为启动早期假阴性**） |
| M10-I-4 **试合并**（2026-12-19 授权） | `m10/M10-I-4_trial-merge.md` | **DONE（仅试合并）** | 真实冲突 **30 文件 / 97 块**（估算 63/332 的 ~29%）；**`src/runtime` 0 冲突**；X-1 旧结论更正；X-6 合并后残留语义冲突；**10 个新冲突面**（N-1/N-2 高风险）；生成物须重新生成；新增 **D-I4-1…4** 待裁决 |
| M10-I-4 PR #1264 冲突文件 | `m10/M10-I-4_M10-I-5.md` | **预案完成（未集成）** | queue.ts 已无冲突；sync.tsx 语义冲突；instance-store 依赖本分支已删的 event-replay；perf-log 遥测默认值冲突 |
| M10-I-5 缺失文件与在收敛的线 | `m10/M10-I-4_M10-I-5.md` | **预案完成（未集成）** | model-status 62 个 dev 独有文件、默认 60s 外发探测、采集点需迁到 DSH `runtime/model-bridge.ts` |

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
| M10-A（10 条） | **已完成（第二批）** | 见下文「M10-A」表；R-101 部分关闭、R-103 / R-109 关闭、R-106 部分关闭 |
| M10-C（6 条） | **C-2/C-3（部分，preset 漂移已接线）/C-5/C-6 完成**；C-1 推迟到 G3 之后；C-4 去重受 G3 约束 |
| M10-D（10 条） | **基本完成（第三、四批）** | D-1…D-7、D-9（客户端）、D-10 完成；**D-8 待裁决**；D-9 服务端 `Last-Event-ID` 未实现 |
| M10-E（5 条） | 未执行 | **G3 之后**；完成即 G2 |
| M10-F/G/H | 未执行 | **G2 之后** |
| M10-J（6 条） | **J-4 / J-5 / J-6 完成（第三批）；J-2 分项复测完成（第四批）** | J-1 / J-2 的 8h soak / J-3 未执行（J-3 需授权） |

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

---

## 第二批（2026-12-18）：M10-A（10 条）+ M10-I-2 / M10-I-3

### M10-A（可靠性与安全补强）— 闸门 G1

| 条目 | 优先级 | 执行记录 | 代码 | 红→绿证据 | 备注 |
| --- | --- | --- | --- | --- | --- |
| M10-A-1 模型切换意图与实际 | P1 | `m10/M10-A-1_M10-A-3.md` | DONE | 红（`queuedPromptRoute is not a function`；重启后 A 实际请求是 M）→ 绿 4 pass（含集成补测） | 忙时排队 + 无 route 声明 + 重启按 recorded route；**排队仅内存、UI 未接线**（R-120） |
| M10-A-2 MCP per-session 作用域 | P1 | `m10/M10-A-2_M10-A-5.md` | DONE（per-preset） | 红（越权服务可见）→ 绿 5 pass（真实 DSH + 生产插件） | 0.2.2 `mcpManager.register` 无会话维度（已读源码）；改用 preset scope 掩码；顶层会话仍工作区级（R-124） |
| M10-A-3 长会话内存与记忆抽取 | P1 | `m10/M10-A-1_M10-A-3.md` | DONE | 红（并发 idle 读两条全量）→ 绿 10 pass | 15 张 Map 统一释放 + 30min sweep；single-flight + 30s 间隔 + 增量读；sweep 会清流过期标记（R-121） |
| M10-A-4 嵌套事务事件边界 | P1 | `m10/M10-A-4_M10-A-8.md` | DONE | 红（回滚后总线残留事件）→ 绿 4 pass | **任务书前提不成立**（`Database.transaction` 嵌套是 passthrough，不是保存点）；真实缺陷是内层事件早于最外层提交 → 改用 `Database.effect` |
| M10-A-5 工具清单与权限掩码动态化 | P1 | `m10/M10-A-2_M10-A-5.md` | DONE | 红（两次 180s 超时）→ 绿 5 pass | 工具桥 5s 差量同步 + preset 5s 轮询重注册 + 动态掩码 |
| M10-A-6 transport 与审批超时 | P1 | `m10/M10-A-6_M10-A-7.md` | DONE | transport 0/5 → 12/0；approval 2/3 → 12/0 | 行上限 64MiB、入站超时 30min、审批 10min 超时 + inflight 上限 64；**底座层「始终允许」BLOCKED**（R-122 / R-123） |
| M10-A-7 loopback 桥加固 | P2 | `m10/M10-A-6_M10-A-7.md` | DONE | 红 0/1 → 绿 13 pass | sha256 + `timingSafeEqual`、body 上限 413、host-id 原子写 |
| M10-A-8 路径与映射一致性 | P2 | `m10/M10-A-4_M10-A-8.md` | DONE | 红（跨工作区误判 / 未抛错）→ 绿 10 pass | 统一 realpath（含 `TaskPlan.list`，**超出任务书列举**）；`setRoute`/`setAgentPreset` 0 行抛错（全仓 3 个生产调用点均先校验 mapping，未改调用方） |
| M10-A-9 副作用去重与崩溃证据 | P1 | `m10/M10-A-9.md` | 部分 | R-103：实测重复入队 → 修复 → 5/5 绿；R-101：实测 1 次 / 2 次 | **`exec.callId` 未转发 → 无幂等键**（R-119 / D-13，未实现）；人工入口仍前端内存态（R-112） |
| M10-A-10 移除废弃插件 | P2 | `m10/M10-A-10.md` | DONE | 删除包 + 2 个既有测试改造（未删断言）→ `m8-reliability` 53/0、`repro-authz` 12 pass | **完整打包（`--dir`）验证通过**，安装包不含该包；DMG / 签名 / GUI 冒烟未执行 |

### 集成阶段（lead）修复

- **产品路径绕过忙时排队**：`selectRuntimeModel` 在 `runtimeForPrompt` 排队后仍对忙会话直发 `sessionSelectModel` RPC。
  先红（`issued` 实得 `["octo-a1/m-next"]`）→ 修复（存在排队路由时不再下发 RPC）→ 绿（`m10-a1-route-intent.test.ts` 4 pass / 0 fail，exit 0）。

### 本批测试证据（串行，固定二进制 bun 1.3.13，真实 DSH 0.2.2-rc.5）

| 项目 | 本分支 | 基线 `02bd77c9c` |
| --- | --- | --- |
| typecheck（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| `test/runtime`（真实 DSH） | **607 pass / 9 skip / 0 fail**（616 / 87，514s，exit 0） | 504 / 9 / 0（513 / 66） |
| `test/server` | 288 pass / 1 todo / 10 fail | 287 / 1 / 11 |
| `packages/app` 全量 `./octoapp` | 1943 pass / 278 fail / 3 errors | 1913 / 280 / 3 |
| `packages/desktop` | **241 pass / 0 fail** | 241 / 0 |
| 打包（`--dir`） | 全 exit 0；`PACKAGED_RUNTIME ok true`；安装包不含 `octo-task-bridge` | — |

### 本批新增决策点（需用户确认）

| 编号 | 决策 | 本轮采用 |
| --- | --- | --- |
| D-A1-1 | 无 route 且 recorded route 不可用时 | 抛错（不再静默回落工作区默认） |
| D-A2-1 | 顶层会话 MCP 作用域 | 接受 UI 明示「工作区级」；是否改走 `agent-preset/selected` 换 preset 待裁决 |
| D-A2-2 | 未知 `mcp__*` 工具是否 fail-closed | 见执行记录（待裁决） |
| D-A2-3 | `Config.update` 写 `<dir>/config.json` 而项目级只读 `opencode.json|octo.json` → 产品 `PATCH /config` 改 agent 权限可能不生效 | **未修**（旁证，单列缺陷待裁决） |
| D-A4-1 | 事件发布口径 | 仅最外层**事务**提交后发布（非仅最外层 `atomic`） |
| D-A8-1 | `TaskPlan.list({directory})` 一并改 realpath | 是（超出任务书列举） |
| D-A8-2 | `setRoute`/`setAgentPreset` 抛错 | 未发现预期内 no-op，直接抛错、未改调用方 |
| D-10 / D-11 / D-12 | 审批超时默认值、「始终允许」作用域、inflight 上限与超限行为 | 10min → rejected；产品层 `always: ["*"]`（deny 优先）；上限 64 超限直接拒 |
| D-13 | 副作用幂等键（`exec.callId` 转发）是否纳入 M10-A | **未实现**（R-119） |
| D-12（升级） | 0.3 每会话挂 agent preset 的处置 | **待裁决**，见 `m10/M10-B_decisions.md` |

---

## 第三批（2026-12-18）：M10-D（部分）+ M10-J-4 / J-5 / J-6

### M10-D（UI 体验与可达性补齐）

| 条目 | 优先级 | 执行记录 | 代码 | 状态 / 证据 |
| --- | --- | --- | --- | --- |
| M10-D-1 i18n | P1 | `m10/M10-D-1_D-2_D-4.md` | DONE | 改动前 101 行中文 UI 文案（93 片段）→ 新增 116 个 `task.*` + 2 个 `submit.receipt.reason.*` key（en/zh，en 零 CJK）；红 0 pass/10 fail → 绿 agent-task-center 75/0、i18n+context 252/0 |
| M10-D-2 可访问性 | P1 | 同上 | DONE | `aria-expanded/controls`、`aria-live`、label、步骤状态文字、焦点管理；AT-23 三判据达成（单测） |
| M10-D-4 窄屏 | P2 | 同上 | DONE | <400px 卡片按钮/处置输入/步骤区/收据条 |
| M10-D-6 定时任务 hook | P1 | `m10/M10-D-6_D-8_D-10.md` | DONE（主体） | 红 0 pass/6 fail → 绿 8 pass；按 directory 单例 + 引用计数 + 200ms 去抖 + 单飞 + 错误态；**去标题前缀 BLOCKED**（需改 `src/schedule/worker.ts`，决策点 D14） |
| M10-D-8 终端面板 | P2 | 同上 | **待裁决** | 零消费方 + 路由重定向仍成立；但**阻塞依据与实测不符**（in-tree `/pty` 已挂载、前端就位）→ 决策点 D12 |
| M10-D-10 死代码 | P2 | 同上 | 部分 | 删 `context.ts` `mergeSystemPrompts`（零调用方）与 `task-panel.tsx` 未使用 `onClose`；**未删** `read-model.ts:417 listProjections`（唯一调用方是测试断言，删则降断言，决策点 D13）与 `octo-runtime:336`（任务书所指实为 `:383` 会话搜索路由，属 M10-C-3） |
| M10-D-3 / D-5 / D-7 / D-9 | P1 | — | **未执行** | 骨架屏/loading、子会话恢复失败、`planOf` 透出 `ok`/`reason`、可靠性（SSE/Last-Event-ID/节流/虚拟化/plans 只增不减/收据 store 卸载/perf-log dispose/离线提示） |

### M10-J（发布验收与账本整改）

| 条目 | 执行记录 | 状态 | 要点 |
| --- | --- | --- | --- |
| M10-J-1 打包与平台 | — | 未执行 | 本轮只有 `--dir` 打包验证；DMG / 签名公证 / GUI 冒烟 / Windows 未执行 |
| M10-J-2 稳定性与性能复测 | — | 未执行 | 8h soak 与长历史分项复测 |
| M10-J-3 数据迁移 | — | **BLOCKED（需授权的脱敏副本）** | |
| M10-J-4 失败 triage | `m10/M10-J-4.md` | DONE | 10 条失败在干净基线与 dev 同样失败 → **本分支零引入**；已修 3 条陈旧测试（断言不降）；余 7 条待裁决（CORS ×2、UI fallback ×5）。**方法学更正**：worktree 须拷入 gitignored 的 `src/provider/models-snapshot.js`，否则出现伪失败 |
| M10-J-5 证据可信度 | `m10/M10-J-5.md` | DONE | `verify-delegation-provider.ts` 可失败（注入 → exit 1）+ `--self-test`；`electron-runtime-smoke` / `verify-packaged-runtime` 断言真实可失败（篡改 manifest → exit 1）；CI dsh-runtime **fail-not-skip** + 版本钉住 + skip 白名单门禁 + pass>0；`publish.yml` 新增 `verify-packaged` job。**两个 workflow 未实际运行验证** |
| M10-J-6 账本一致性 | `m10/M10-J-6.md` | DONE | 9 项点名问题全部处置（R-94 去重 → R-127、R-105 补 `planOf` 位置、TEST_REPORT / TEST_MATRIX 索引 / FINAL_ACCEPTANCE / RELEASE_CHECKLIST 口径警示、四向核对机制） |

### 本批测试证据（串行，固定二进制 bun 1.3.13，真实 DSH 0.2.2-rc.5）

| 项目 | 本分支 | 干净基线 `02bd77c9c` |
| --- | --- | --- |
| typecheck（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| `test/runtime`（真实 DSH） | **607 pass / 9 skip / 0 fail**（616 / 87，exit 0） | 504 / 9 / 0（513 / 66） |
| `test/server` | **291 pass / 1 todo / 7 fail** | 288 / 1 / 10 |
| `packages/app` 全量 `./octoapp` | **1960 pass / 278 fail / 3 errors**（2238 / 206） | 1913 / 278 / 3（2193 / 200） |
| `packages/desktop` | 241 pass / 0 fail | 241 / 0 |

### 本批新增决策点（需用户确认）

| 编号 | 决策 | 本轮采用 |
| --- | --- | --- |
| D12 | 终端面板是否提前接通（实测可能不依赖 G3） | **未接通未删除**，按闸门标注待裁决 |
| D13 | `read-model.ts:417 listProjections` 是否删除（唯一调用方是测试断言） | **保留**（删则降低断言） |
| D14 | 定时会话识别去标题前缀（需改 `src/schedule/worker.ts`，且会改变既有断言） | **未改** |
| D15 | 15 个非中英 locale 的 `task.*` 翻译 | **未补**（运行时回落中文） |
| D16 | 任务文案两份真相（`context/agent-task.ts` 硬编码 vs 组件 key 映射）是否授权统一 | **未统一**（该文件本轮禁改） |
| D17 | `test/server` 余 7 条：CORS 静态 allowHeaders 补两个头 / UI fallback 503 口径 | **未改**（待裁决） |
| D18 | CI `verify-packaged` 依赖仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN` | 需配置，否则阻断发布 |

---

## 第四批（2026-12-18）：M10-D-3/5/7/9 + M10-J-2 分项复测 + 迁移重启缺陷 + M10-I-4/I-5 预案

### M10-D（剩余条目）

| 条目 | 执行记录 | 状态 | 红 → 绿 / 要点 |
| --- | --- | --- | --- |
| M10-D-3 骨架屏与操作 loading | `m10/M10-D-3_D-5_D-7.md` | DONE | 红 17 tests → 3 pass / 14 fail / 3 errors → 绿 145 pass / 0 fail；dock 骨架屏、切换指示、拒绝原因提示、卡片处置/签收 `aria-busy` |
| M10-D-5 子会话恢复失败 | 同上 | DONE | `failed` 唯一消费点在 `pages/make/index.tsx`（经 lead 授权最小改动）；`createChildRestoreFailures` 记录 + 单飞重试 + 持久错误提示；**页面接线无自动化测试** |
| M10-D-7 失败原因可见 | 同上 | DONE | `planOf` → `planMutationOf`（`{ok, plan, reason}`）+ `planNeedsOperator`；折叠态 waiting / autoContinue / needs-operator chip；R-105 部分完成、R-102 会话级补齐 |
| M10-D-9 可靠性 | `m10/M10-D-9.md` | DONE（客户端） | 红 2 pass / 10 fail / 2 errors → 绿 27 pass / 0 fail；SSE 告警状态机 + toast、offline/online 监听、`Last-Event-ID` 续传头、重连补拉 3s 去重、收据 store dispose、perf-log 引用计数 dispose。**服务端不支持 `Last-Event-ID`（R-138）**；计划 dock loadMore 节流、3 个 i18n key、long-task observer dispose 等 BLOCKED/越界 |

### M10-J-2 分项复测（同机同数据集，stub provider）

| 分项 | 结果 |
| --- | --- |
| runtime 启动 | 空 home 与 50k 历史 home p50 均 1,556ms、RSS ≈400MB → **启动不随历史变重** |
| 历史投影 | 冷全量 10k 91/302ms、50k 427/1,308ms；首页 50 条 14–18ms；增量 2ms |
| 首屏（服务端就绪） | 冷 10k 4.1s、50k 5.1s；热 ≈20ms（UI 绘制未执行） |
| 排队时间 | `turn.started − enqueue` p50 565ms / p95 802ms；入队接口 p50 4ms |
| 首 Token（stub） | 热 ≈60–67ms；**冷首轮 10k ≈4.7s、50k ≈7.9s（p95 8.4s）→ 十秒级卡顿的可解释来源** |

R-92 不变、R-93 不变、**R-94 建议修订表述**（详见 `m10/M10-J-2.md` §6）。8h soak 未执行。

### 新发现并修复：迁移会话重启后不可用

- 现象：迁移会话重启 runtime 后发一轮报 `stored log is corrupt: SessionFormatError: system/message requires a protected first surface head`（`[ok, 坏, 坏]`；产品会话 `[ok, ok, ok]`；不重启 15 轮全成功）。
- 根因：迁移器首个 surface 事件是 user/assistant message，从无 `system/message`；DSH 要求首个 surface 事件必须是 `system/message`（protected head，`session-format-v3-to-v4/src/relationships.ts:124-146`），且该校验只在读路径生效。
- 修复：`packages/octo-runtime/index.js` 在首个 turn 的 `step/start` 后写入空 `system/message` 占住 node 0；新测试红（1 pass / 2 fail）→ 绿（3 pass）。
- **已迁移的旧会话不自愈**（R-137），需 `--rollback` + 重迁。

### M10-I-4 / M10-I-5（预案，未集成）

见 `m10/M10-I-4_M10-I-5.md`：`queue.ts` 两侧 blob 已相同（无冲突）；`sync.tsx` 语义冲突（dev 内联乐观更新 vs 本分支纯函数 + M10-0-6）；`instance-store.ts` 的 dev 改动依赖本分支已删除的 `event-replay`（R-71）与不存在的 `util/perf`；`perf-log.ts` 遥测默认值冲突（R-88 B，dev 改为生产默认开）；model-status 62 个 dev 独有文件、默认 60s 外发探测、采集点需迁到 DSH `runtime/model-bridge.ts`。

### 集成阶段（lead）修复

1. `migrate-restart.integration.test.ts` 环境泄漏 → `routes.test.ts` 失败（全量 609 pass / 1 fail）→ 加快照还原 → **610 pass / 0 fail**（本轮第二次同类问题，R-135）。
2. app 套件级 JSX 变换缓存造成**实际回归**（`studio-prompt-expansion-preview.test.tsx` 6 条全失败，全量 283 fail）→ 把三组纯函数抽到 `.ts` 模块（`event-stream.ts` / `reconnect-resync.ts` / `session-load-error.ts`），provider import + `export *` → 全量回到 **278 fail（与基线同）**（R-136）。

### 本批测试证据（串行，固定二进制 bun 1.3.13，真实 DSH 0.2.2-rc.5）

| 项目 | 本分支 | 干净基线 `02bd77c9c` |
| --- | --- | --- |
| typecheck（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| `test/runtime`（真实 DSH） | **610 pass / 9 skip / 0 fail**（619 / 88，exit 0） | 504 / 9 / 0 |
| `test/server` | 291 pass / 1 todo / 7 fail | 288 / 1 / 10 |
| `packages/app` 全量 | **2020 pass / 278 fail / 3 errors**（2298 / 214） | 1913 / 278 / 3 |
| `packages/desktop` | 241 pass / 0 fail | 241 / 0 |

### 本批新增决策点

| 编号 | 决策 | 本轮采用 |
| --- | --- | --- |
| D-19 | D-5 是否授权改 `pages/make/index.tsx` | **已授权**（最小改动 + i18n + 幂等重试） |
| D-20 | 动作函数返回契约 `{ok, plan, reason?}` | 已改（所有调用方同步） |
| D-21 | `plans` 1000 上界（丢弃最旧） | 已加（与 AT-08 分页口径待对齐） |
| D-22 | `ok:false` 只提示不 replay | 已采用 |
| D-23 | 事件流提示落点用 toast（部分路由无 Toast.Region） | 已采用，待确认是否需常驻状态条 |
| D-I4-1…4 / D-I5-1…2 | 见 `m10/M10-I-4_M10-I-5.md` | 均未集成 |

---

## 第五批（2026-12-18）：M10-C（非去重条目）+ R-137 重迁入口 + R-138 服务端 Last-Event-ID

### M10-C（能力对齐与去重；**C-4 去重受 G3 约束，本轮未启动**）

| 条目 | 优先级 | 执行记录 | 状态 | 要点 |
| --- | --- | --- | --- | --- |
| **D12 终端面板接通**（2026-12-19 裁决①） | P2 | **`m10/M10-D12_plan.md`** | **现状复核完成，未改代码** | `TerminalPanel` 已完整实现但**未被任何文件引用**＝未接通；宿主 `/pty`（ticket+origin）与前端面板均就绪；**不需要 DSH 终端包** → 新决策点 **D12-1**（建议①不挂，尤其不挂模型可见的 `dsh-tool-terminal`） |
| **GUI 自测**（2026-12-19 授权「本机自测」） | P2 | **`m10/M10-GUI_self-test.md`** | **CDP 可用 → GUI 验证不再 BLOCKED** | `open -a` 启动 + `127.0.0.1:9222` CDP；**AT-13 首次启动实机达成**（会话/工具调用/预览均渲染）；预览 iframe 沙箱 = ② 过渡宽松；`hasTerminalPanel=false`（D12① 未接通）；**主进程是 04:04Z 旧包 → D-SEC-1①/5①/6④ 需重新打包后回归**；截图 `/tmp/octo-gui.png` |
| M10-C-4 **去重**（D2 路线 A） | P1 | **`m10/M10-C-4_plan.md`**（实施计划） | **G3 已达成 → 可启动；本批完成工具面基线实测 + 收敛映射 + 单一事实源声明** | 实测模型可见 **52 个工具**；**今天没有同名双份工具**（四对差异是跨后端命名，已由 `permission-alias.ts` 统一）；真正的双份是**我方 9 个 `octo_plan_*` 与 DSH goal/team_task/jobs/todo_write 并存** → 分 S0–S4 收敛 |
| M10-C-1 组合缺口 | P1 | `m10/M10-C-1.md` + **`m10/M10-C-1_plan.md`** | **✅ S1+S2 已落地（第一百三十七批）** | 四插件挂载（无版本分支、无模型可见工具）+ 投影/workspace-changes/log-export 控制面与 HTTP 双实现 + **`session.diff` 改 `supported`（基于真实数据）**、`session.summarize` 保持 `unsupported`；四个产品入口全部可达；整合后 runtime 双版本 **643/9/0**。**缺口**：无工具调用的 turn 不产生 `workspace/changes` 摘要；冷会话 `live:false`；`Session.Event.Diff` 发布无自动化断言；S3 性能未量化；GUI 未覆盖这四个入口 | 事实成立（profile 只挂 base+sdk-app；`session.summarize: unsupported`、`session.diff: overlay-empty`）；实施会与 M10-B-2 的 profile 改动撞同一批行，且 0.3 下这四个插件的 id/投影未核验 |
| M10-C-2 能力矩阵与 UI 对齐 | P1 | `m10/M10-C-2.md` | DONE | `capability.ts` 无漂移（未改）；sharePreview / shell 由「发必 501 请求」改为**解释限制**；share/unshare 隐藏；summarize 解释限制；回退面板与重新生成 tooltip 明示「仅影响显示层」；diff 为空改「当前无法获取变更」。**缺口**：diff 文案落在已下线 legacy 页（R-145）；判定依赖 `slug: dsh-` 前缀（R-144） |
| M10-C-3 不可达能力接线 | P1 | `m10/M10-C-3_C-6.md` | 部分 | 四项均存在、均无生产调用方、代码全保留：MCP OAuth 不接线、preset 漂移建议接线但越界、cwd 切换不接线、会话搜索明确不做；**修复真缺陷**：`/session/search` 漏传 `signal` → DSH 首句 `throwIfAborted()` → 必 500 |
| M10-C-5 审批/提问收敛 | P1 | `m10/M10-C-5.md` | DONE | 别名表实为四处；分歧路径 `[{webfetch:deny},{web_fetch:allow}]`（宿主拒、插件不掩码）→ **单一事实源** `src/runtime/permission-alias.ts` + **单侧判定**（插件经 `POST /runtime/tool/permission-mask` 转发宿主 deny），无双写 |
| M10-C-6 能力探测语义 | P2 | `m10/M10-C-3_C-6.md` | DONE | `/capabilities` **追加** `exposed` / `exposedDeclared`（8 个旧字段不变）；宿主声明注入越界未做 → 当前 `exposed` 恒 false（fail-closed，R-143） |

### R-137 / R-138

| 条目 | 执行记录 | 状态 | 要点 |
| --- | --- | --- | --- |
| R-137 重迁入口 | `m10/M10-migrate-remigrate.md` | DONE | `--remigrate [--session <id>] [--all --yes] [--force]`：只读检查 → 决策（健康跳过；DSH 侧有 in-tree 没有的消息则整批拒绝）→ 备份 → 回滚 → 重迁 → 读回验证 protected head；任何失败回滚到干净「未迁移」态。**有损**（回滚删除迁移后在 DSH 跑过的轮次）、需应用关闭后运行（R-146） |
| R-138 服务端 `Last-Event-ID` | `m10/M10-D-9-server.md` | DONE | 新增 `src/server/event-buffer.ts`（2000 条 / 8MiB / 单条 1MiB 墓碑；id=`<epoch>:<seq>`）；**两套后端**都接线；`resumed=true`；溢出/非法游标 → 零补发 + `resumed:false`（不静默丢事件）。未恢复 `event-replay.ts`（R-71）。CORS 缺该头（R-142） |

### 本批测试证据（串行，固定二进制 bun 1.3.13，真实 DSH 0.2.2-rc.5）

| 项目 | 本分支 | 干净基线 `02bd77c9c` |
| --- | --- | --- |
| typecheck（opencode / app / desktop） | exit 0 / 0 / 0 | — |
| `test/runtime`（真实 DSH） | **629 pass / 9 skip / 0 fail**（638 / 91，exit 0） | 504 / 9 / 0 |
| `test/server` | **306 pass / 1 todo / 7 fail** | 288 / 1 / 10 |
| `packages/app` 全量 | **2034 pass / 278 fail / 3 errors**（2312 / 215） | 1913 / 278 / 3 |
| `packages/desktop` | 241 pass / 0 fail | 241 / 0 |

### 本批新增决策点

| 编号 | 决策 | 本轮采用 |
| --- | --- | --- |
| D-C1-1 | M10-C-1 是否推迟到 G3 之后 | **推迟**（理由见 `M10-C-1.md`；可由用户推翻） |
| D-C3-1 | MCP OAuth 是否接线（产品侧已有 route + CLI，app 无 UI） | **不接线**，待裁决 |
| D-C3-2 | cwd 切换是否接线（DSH `set()` 不校验工作区边界、不改权限预设） | **不接线**，待裁决 |
| D-C3-3 | 会话搜索是否接线（base `openAt: never` + 权限口径未定） | **明确不做**，待裁决 |
| D-C6-1 | `exposed` 的宿主声明口径（哪些能力算「产品已开放」） | **未声明**（fail-closed），待裁决 |
| D-C2-1 | shell / sharePreview 选「解释限制」而非「隐藏」 | 已采用 |
| D-R137-1 | `--force` 有损是否可接受 / 备份保留策略 / 运行中应用互斥 / 设置页入口 | 待裁决 |
| D-R142-1 | CORS allowHeaders 补 `Last-Event-ID` + `x-opencode-workspace` + `x-opencode-idempotency-key`（并同步 2 条陈旧 CORS 断言） | **方向已批准，本轮未实施**（需与 J-4 留待裁决的 2 条 CORS 测试一起红→绿） |

---

## 第六批（2026-12-18）：CORS 补头、preset 漂移接线、SDK 重新生成、AT-05/AT-08 覆盖

| 条目 | 执行记录 | 状态 | 要点 |
| --- | --- | --- | --- |
| R-131 / R-142 CORS 补头 | `m10/M10-CORS.md` | DONE | 两栈静态 allowHeaders 追加 `Last-Event-ID` / `x-opencode-workspace` / `x-opencode-idempotency-key`（逐字同序）；两条陈旧 CORS 断言同步（用例 3→5、断言 8→37，含「未白名单头不得回显」）。红 2 pass / 3 fail → 绿 5 pass / 0 fail；**`test/server` CORS 失败清零**。**新发现 R-150**：legacy Hono 栈的实例白名单不参与预检（根 `CorsMiddleware` 短路并回显任意头） |
| R-147 preset 漂移接线 | `m10/M10-C-3-drift.md` | DONE | 新增只读 `GET /experimental/runtime/preset-drift`（两栈同语义；沿用 M10-0-4 守卫；**不拉起 DSH 进程**；控制面失败回固定文案 502，不回显 URL/token）；`control.tasks()` 删除（零调用方，实测 404）。红 0 pass / 4 fail → 绿 4 pass / 0 fail；真实 DSH 集成 3 pass / 0 fail。**app 入口未做** |
| R-117 SDK 重新生成 | `m10/M10-SDK-regen.md` | DONE | `./packages/sdk/js/script/build.ts` exit 0；`types.gen.ts`（+174/-93）+ `sdk.gen.ts`（+8/-4）：三类 `Runtime*Error` 与 prompt 200 的 `reused?`（预期）；`Event`/`GlobalEvent.payload` 80 个联合成员**仅顺序变化**（集合一致）；SDK / opencode / app typecheck 全 0；`httpapi-bridge` 25 pass / 0 fail |
| AT-05 重复 chunk | `m10/M10-AT-05_AT-08.md` | **真缺陷已修** | `part.delta` 无帧级去重 → 同一帧重复到达把文本追加两次（红 `["hello ","world","world"]`）→ 按 `(attemptId, revision, index)` 去重（两字段皆为数字才去重；per-session 有界 5000→2500，已登记 `perSession` 释放）→ 绿 4 pass / 0 fail。改了 `m10-0-8` 的 `chunk()` 夹具使其与真实帧一致，**断言一字未动** |
| AT-08 组合场景 | 同上 | 部分 | 1700 条（主 1020 + 未加载子会话 680）读全/切换/筛选/重连 4 条全绿；**续页红**（Expected 1700 / Received 1000）→ `mergePlanList` 1000 上界作用于**已见集合**并丢最旧 → 1600 < 总数 ≤ 10000 成立，**>10000 或游标不前进时不成立且 UI 无提示**（R-151；两条判据用例 `test.failing` 钉住） |
| `UI_PARITY.md` 实机验收 | `UI_PARITY.md` 末节 | **BLOCKED（环境）** | 无 GUI、无浏览器自动化（`agent-browser`/playwright/puppeteer 均未安装）→ 全部「实测」栏维持未执行；替代证据：app 全量无新增失败、app typecheck 0、desktop 241/0（R-153） |

### 本批测试证据（串行，固定二进制 bun 1.3.13，真实 DSH 0.2.2-rc.5）

| 项目 | 本分支 | 干净基线 `02bd77c9c` |
| --- | --- | --- |
| typecheck（opencode / app / desktop / sdk-js） | exit 0 / 0 / 0 / 0 | — |
| `test/runtime`（真实 DSH） | **636 pass / 9 skip / 0 fail**（645 / 93，exit 0） | 504 / 9 / 0 |
| `test/server` | **314 pass / 1 todo / 5 fail**（仅 UI fallback ×5） | 288 / 1 / 10 |
| `packages/app` 全量 | **2041 pass / 278 fail / 3 errors**（2319 / 216） | 1913 / 278 / 3 |
| `packages/desktop` | 241 pass / 0 fail | 241 / 0 |

### 本批新增决策点

| 编号 | 决策 | 本轮采用 |
| --- | --- | --- |
| D-CORS-1 | legacy Hono 栈预检被根 `CorsMiddleware` 短路（回显任意头），两栈口径不一致 | **未改**（越界 + 需口径裁决），登记 R-150 |
| D-AT08-1 | `plans` 1000 上界：改为作用于已加载窗口 / 与分页上限对齐(10000) / 丢弃须显式回报截断 | **已按 ① 实施（M11-0-9，第一百四十六批）**：默认 merge 不再按 1000 截断累计列表；AT-08 两条 `test.failing` 转正；R-151 关闭 |
| D-AT05-1 | `events.ts` 对缺失 `revision`/`index` 兜底 0 可能致误去重丢帧，建议透传 `undefined` | **未改**，登记 R-152 |
| D-DRIFT-1 | preset 漂移的 app 入口（建议 settings 新增「运行时诊断」节） | **未做** |

---

## 第七批（2026-12-18）：8 小时 soak 启动 + 待裁决决策点汇总

- **M10-J-2 的 8 小时 soak 已启动**（`measure-runtime.ts --soak-minutes 480` + `soak-monitor.sh sample 1 /tmp/soak-m10-r7c`，监控 pattern 锚定 bun 进程**且** DSH 只匹配 `--profile octo-measure`；**发现打包验证遗留的桌面 app 仍在运行**（`packages/desktop/runtime/... --profile octo-08f52eec`，约 4.5 小时，473 MB + 216 MB），已通过 pattern 排除其对采样的污染，**soak 结束后清理**；
  启动前 2 分钟冒烟：2211 turn / 0 失败 / 14 重启 / 峰值 RSS 574 MB，exit 0）。**期间不跑其他重负载**；
  判据用 `soak-acceptance.mjs`（R-56）。结论待 soak 结束后给出。
- 新增 `m10/DECISIONS_PENDING.md`：六批累积的决策点按阻塞程度汇总（A 阻塞级 D-12 / B 影响 G1 / C 影响后续阶段 /
  D 最小答复集 5 条）。**均未实现，仅登记**。
- 本批**代码改动为零**（仅文档），因此未重跑测试套件；上一批（第六批）的全量证据仍然有效
  （`test/runtime` 636 pass / 9 skip / 0 fail；`test/server` 314 pass / 1 todo / 5 fail；app 2041 / 278 / 3；desktop 241 / 0）。

---

## M10-E…M10-H：**未执行登记**（受 G3 / G2 闸门约束）

> 登记原因：四向核对脚本 `scripts/m10-fourway-check.py`（2026-12-18）发现 **11 个条目只出现在任务书里**，
> 执行记录与账本均无踪迹——正是 M9-38 式「静默漏登」的模式。本节把它们**显式登记为未执行**并写明闸门。
> 预案见 `m10/M10-E-H_plan.md`（G3 之后的落地路线）；**G3 之前不得启动 M10-E，G2 之前不得开发 M10-F/G/H 的任何视图**。

| 条目 | 任务书内容（摘要） | 状态 | 闸门 / 阻塞 |
| --- | --- | --- | --- |
| M10-E-1 | 实例模型：稳定 ID、preset、父实例、产品会话、runtime 实例、实际 provider/model、当前步骤、startedAt/finishedAt/heartbeatAt；状态枚举 ≥12 种 | **部分（M11-B-5 第一百六十五/一百六十七/一百七十五批）** | 稳定 ID/父子/preset/产品会话/runtime 实例/route/当前步骤/startedAt/finishedAt/heartbeatAt/updatedAt；finishedAt 取 turn/end durable time 或非 active 的 timing.lastTurnEndedAt；状态按事件证据映射 waiting_approval/waiting_agent/waiting_tool/running/queued/blocked/failed/cancelled/succeeded/idle/unknown；starting/recovering/lost 仍缺可靠证据（`m11/M11-B-5_agent-instance.md`） |
| M10-E-2 | 数据来源：session header（`parentSession`/`origin`/`delegationDepth`/`agentPreset`/`isSeeded`/`cwd`；列表项是 `parentSessionId`）+ `subagentCatalog` + `subagentTiming`（准活跃度）+ `agentTeam`/`goal` projection + `RuntimeInstances`；**缺失字段保持未知** | **部分（M11-B-5 第一百六十五批）** | header/列表/映射 + subagentTiming/Catalog/goal/agentTeam（ownerId 当前任务）+ RuntimeInstances/RuntimeTurns 已接入；普通 fork 不误入 Agent 树；缺失字段保持未知；真实 DSH 0.3/0.2.2 各 1 pass |
| M10-E-3 | 拓扑改造：`agent-topology.tsx:29-66` 不再按 agent 名兜底、不再过滤无步骤 owner、同名实例分离；等待/阻塞/失联不得显示为空闲 | **部分（M11-B-5 第一百六十八/一百七十八批）** | agent 名兜底改为 `step:<stepId>`、无步骤 owner 保留、waiting/blocked/lost 由步骤证据映射（agent-topology 7 pass）；**第一百七十八批** 接入 `/agent-instances`，按真实父子边展示层级、无步骤子实例可见、同 preset 兄弟不合并、实例状态映射为 running/waiting/blocked/lost/failed/cancelled/succeeded/unknown（agent-topology 10 pass）；**剩余**：plan Dock 的 `hasDelegation` 展示条件仍会隐藏无 plan 的真实实例树；GUI 走查待 M11-0-14 |
| M10-E-4 | 重启可恢复：身份与父子关系在 runtime 重启后可恢复（依赖 M9-15 映射扩展） | **部分（M11-B-5 第一百六十六/一百七十六批）** | 真实 DSH 0.3/0.2.2：`subagent` 委派子会话后 `stopRuntime()` 重读，实例 ID/父子边/preset 保留，冷实例 `unknown` 非 live；第一百七十六批验证三层父子层级重启后保留（`m11/M11-B-5_agent-instance.md`）；lost 状态与重启后 resume 未做 |
| M10-E-5 | 底座（D2 已定：DSH 原生）：映射到 `ctx.agentTeams` / `ctx.goals` / `ctx.subagents` / session header；OctoAgent 侧只保留产品语义；缺口按附录 D.9 决定「扩 DSH 插件」或「保留自建」，**不得默认双写** | **部分（M11-B-5 第一百六十九/一百七十六批）** | `agentTeams`/`goals`/`subagents`/session header/projections 由 C-4 S1 与 Agent Instance 使用；`jobController` 未单独挂载，采用任务书允许的进程内 `ctx.jobs` 路由；profile 补 `subagent.maxDepth=2`（DSH 默认 1），真实 DSH 验证三层实例树；C-4 S1 单元 24 + 真实 DSH 2 pass；M11-B-3 真实 DSH 2 pass（写入 + 首次写前 setEnabled）；**产品侧去重写路径仍待 M11-B-3 S2** |
| M10-F-1 | Agent Tree 与 DAG 同源：节点=步骤、连线=`dependsOn`、泳道=Agent；并行/关键路径/失败影响范围/阻塞原因；大规模虚拟化与增量更新 | **未执行** | **G2**（M10-E 完成） |
| M10-F-2 | Inspector：身份与模型、当前目标、执行状态与等待原因、对话过程、工具调用（时间线/参数摘要/结果）、错误、Checkpoint、Evidence、每次 Attempt 记录；**后端必须按 Agent Session/Turn/Tool Call/Attempt 提供真实事件查询，前端不得自行拼日志** | **未执行** | G2 |
| M10-F-3 | 协作事件时间线：Goal/Plan 创建、Agent 启动、委派、接收、工具执行、Checkpoint、完成、回传、Evidence、验收、失败重试、暂停恢复；按 Agent/步骤/类型筛选；断线重连不丢不重（事件游标） | **未执行** | G2 |
| M10-F-4 | 布局：保留左侧导航与会话列表、中间对话与轻量 Dock，右侧可展开详情区提供四视图；关闭后保留原会话/所选计划/滚动位置 | **未执行** | G2 |
| M10-G-1 | 交付物：文件、原型预览、图片、源码包、ZIP；文件版本；关联 Agent/步骤/执行尝试 | **未执行** | G2 |
| M10-G-2 | 自动验收：接入 UI 一致性检查后分别列出设计规范、功能完整性、交互状态覆盖与未通过项；**不得只显示「已完成」** | **未执行** | G2 |
| M10-G-3 | 人工签收：操作者、依据、时间、处置结果；文件变化时标明旧验收对应的版本，**新旧版本的证据与签收记录不得混用** | **未执行** | G2 |
| M10-G-4 | 合并入口：与 M10-0-5 的副作用处置、`needs-operator` 聚合入口合并为同一处置中心 | **未执行** | G2 |
| M10-H-1 | 用量与耗时：Input/Output/Cached/Reasoning、实际 Cost、启动/运行/等待时间、TTFT、工具耗时、成功/重试数、验收通过率；按 Agent 与 Goal 双层汇总；**缺失 usage 显示「未知」，不得推算** | **未执行** | G2 |
| M10-H-2 | 全局任务中心：三层结构（会话 Dock / 项目 Task Center / 全局 Goal 总览）；搜索、筛选、排序、失败与待确认聚合、历史归档、批量操作；复用现有会话与任务中心；**重复点击只产生一次动作** | **未执行** | G2 |

**验收对应**：AT-07（E）**部分达成**；AT-09（F）、AT-10（G）、AT-11（H）**未执行**（见 `m10/AT_CHECKLIST.md`）。

---

## 提交说明索引（条目 → 提交）

> 四向核对的「提交说明」轴以本索引为准（提交正文里常用 `C-2` / `D-1` 这类简写，脚本无法可靠还原）。
> 由 `scripts/m10-fourway-check.py` 读取 `commit-index` 标记之间的内容。

<!-- commit-index:start -->
- `3c0271eca` — M10-0-1…0-8、M10-I-1、M10-B-1
- `f64ae0e70` — M10-A-1…A-10、M10-I-2、M10-I-3
- `b91651632` — M10-D-1、M10-D-2、M10-D-4、M10-D-6、M10-D-10、M10-J-4、M10-J-5、M10-J-6
- `6b8abcc5d` — M10-D-3、M10-D-5、M10-D-7、M10-D-9、M10-J-2
- `ab3331b4b` — M10-C-1（排期决定）、M10-C-2、M10-C-3、M10-C-5、M10-C-6
- `036b42c11` — M10-C-3（preset 漂移接线，R-147）、R-131 / R-142（CORS）、R-117（SDK 重新生成）、AT-05 / AT-08 覆盖
- `509e09834` — M10-0-6 补做：make 页 spinner 分支接入 `SessionLoadErrorGate`（AT-18 由部分达成升为达成）
- （本批 docs）— R-156：两个 BrowserWindow `webSecurity: false` + `webviewTag: true`（并入 D-SEC-1）；IPC 120 个 handler 声明未审计
- （上一批 docs）— R-155 / D-SEC-1：桌面主窗口会话级 `ACAO: *` 与 token 注入范围（**未改，登记待裁决**）
- `c534846ef` — soak 判据前置清洗脚本 `script/soak-footprint-clean.mjs`（剔除 `1121K` 假峰值行；实测 ratio 2.047 → 1.222）
- `8ab6eebf0` — R-154：桌面预览服务器 `ACAO: *` 可让任意网站读取 `/history/**` + `entry.tsx` 托管判定收紧（新增两个白名单模块与测试）
- `b9f93b640` — R-150：legacy instance 栈 CORS origin 子串匹配可被绕过（可跨域读取本机会话数据）→ 统一为 `isAllowedCorsOrigin`
- `7da13cf0d` — R-151 最小缓解（选项③）：上界丢弃显式回报（`mergePlanListWithDropped` + `task.dock.listCapped`；边界口径 ①/② 仍待 D-AT08-1）
- `00435546f` — D-AT05-1：缺失 `revision`/`index` 的帧不得被误去重（`adapter.ts` 新增 `streamFrameKey` + `events.ts` 保留缺失值；R-152 关闭）
- `586cd849f` 起至本批的 `docs(M10)` / `ci(M10)` 提交 — **仅文档与门禁**（soak 启动与监控两次修正、DoD 追踪、发布清单重签、
  能力映射补充、M10-B-2 / M10-E…H / DMG 预案、四向核对脚本及其 CI 门禁）。**docs 提交不实现任务书条目，故不逐一登记**；
  由 `scripts/m10-fourway-check.py` 校验「基线以来的每个 `fix(` 实现类提交都已登记」。
- `eb6864fce` — R-158 选项①：`mockEnabled()` 改为「运行期值 ?? 构建期值」（`.env.beta` 的 `MOCK_API=false` 生效；默认值口径 ② 仍待 D-SEC-3）
- `6ae3ae161` — R-163 两项无口径遍历修复：`save-upload-image` 的 `sessionId` 净化 + `get-pattern-index` 的 `theme`/`category` 拒绝（新增 `ipc-path-guards.ts` + 2 条单测）
- `35888ed0d` — soak 监控污染修复：新增 `script/soak-dsh-pid.sh`（只选被测 profile 的 DSH、排除包装 shell）+ `test/soak-dsh-pid.test.ts`（3 pass）；**尚未接入**运行中的监控（soak 结束后接入）
- `7e46b5b7e` — 审计脚本：孤儿报告纳入退出码（此前只打印不失败；反向验证注入孤儿 → exit 1）
- `2a2817dcc` — 审计脚本：取消批次检查的「仅 HEAD 记号跳过」例外（对所有记号一视同仁，消除补登尾巴）
- `a85587759` — 新增 `script/soak-postprocess.sh`（清洗 → 判据 → 打印判定与人工后续步骤；干跑 INSUFFICIENT/exit 2）
- `c8717d6e9` — soak 后处理脚本可从任意目录运行（自动切到包根；仓库根干跑 INSUFFICIENT/exit 2）
- `477eec980` — 审计脚本 10 个阻断项全量反向验证 + 加固 decision_missing（D11 / D-11 两种写法都算有记录）
- `29a3da8cc` — soak-dsh-pid.sh 保留最大 RSS 语义 + --all；单测 4 pass；接入片段定稿
- `3890799f9` — 审计新增第 11 个阻断项「有提交但账本未落账」（反向验证 exit 1；当前 0 条）
- `be1c174d5` — 把 11 项审计反向验证固化为可复现脚本 m10-fourway-selftest.py（实测 11/11、还原后 exit 0）
- `fe64dce9b` — 修掉 soak 清洗/判据的单位解析缺陷（单位归一 + 10MB 伪影下限；此前 DSH≥1GB 的样本被整行丢弃）
- `40338736c` — 为单位解析修复补回归测试 test/soak-footprint-units.test.ts（3 pass）
- `b7fdb5480` — 监控 dsh_pid() 接入 soak-dsh-pid.sh（补提交；第一百零九批漏 add）
- `aa21fa0d0` — D-SEC-2① + D-SEC-6 第一/二批落地（桌面端 271 pass / 0 fail；`ipc-file-guard.ts` 新增）
- `ffcdcf4ea` — DSH 0.3 升级 spike（profile 0.3 分支 + tools.getAll / imageRequestTarget / model catalog 自投影；双版本 640/9/0）
- `17cd69596` — D-SEC-1① / D-SEC-3② / D-SEC-4①+②（desktop 窗口安全 + mock 默认 + 预览沙箱）
- `0a237a3c7` — D-SEC-5① / D-SEC-6-4①（IPC 外部调用白名单 + 当前工作区根自动登记）
- `e747a2f3f` — M10-C-1 S1+S2（四插件挂载 + 投影/diff/导出 + 四个产品入口）
- `c26e95c27` — M11-0-2 R-166（8 个处理器不持久登记 + URL 校验）、M11-0-10 session-resolve header、M11-B-2 C-4 S1 只读桥接收口
- `77f2e4781` — M11-0-3 R-164 `local:` 收敛、M11-0-4 R-163/R-159 残留（desktop + 7 处 iframe 严格沙箱）
- `afc1590d6` — M11-0-6 D12① 终端面板接通（/make 与 /insight）
- `c1c651b94` — M11-0-5 R-165① Studio 画布模式与创建幂等键（DSH 路径）
- `b53ab8a19` — M11-0-7 AT-23 英文泄漏与 i18n（第一部分）
- `8b9bee76a` — M11-0-7 AT-23 定时任务组件 i18n
- `c5728fefc` — M11-0-9 D-AT08-1① plans 上界作用于已加载窗口（R-151 关闭）
- `90fdb918b` — M11-0-8 `/insight` 覆盖与 C-1 入口一致性
- `439285102` — M11-0-11 C-6 exposed 声明与 `/capabilities` 路由；C-2 记录
- `0c8eb6f4e` — M11-0-12 M10-D 收尾（D-6/D-9 实施）
- `c53730e91` — M11-0-13 推理档位错误码专用 UI 映射
- `f7a2ca639` — M11-0-15 M10-B-5 打包源固化与 Node 门槛对齐
- `999899849` — M11-0-10 测试按 DSH 版本断言 agentPreset
- `0c0ad907e` — Hono projection/log-export OpenAPI 参数对齐
- `251a79e95` — M11-B-3 C-4 S2 原生任务板写桥（WIP）
- `812ad34dd` — M11-B-3 C-4 S2 goals 写桥
- `e2cd1ab2d` — M11-0-13 /make 空态 gate
- `3e0b3cad0` — M11-0-13 忙时模型切换待生效提示（双栈 queued-route + 双会话面 composer）
- `cae401692` — M11-B-3 C-4 S2 写前启用 Team + CAS 冲突回读
- `ccc9e5c9c` — M11-0-7 insight 页 toast / 崩溃兜底 i18n
- `822dcb66e` — M11-0-15 settings-controller 运行期激活探针
- `0f1dfab83` — M11-B-5 M10-E Agent Instance 读取模型（E-1/E-2 首片）
- `b11e24c65` — M11-B-5 真实 DSH 父子实例 / 重启恢复测试
- `c1e4405f7` — M11-B-5 实例状态证据（事件桥活动跟踪）
- `3cab268e1` — M10-E-3 Agent 拓扑改造
- `fef68f6dd` — M11-0-7 本地文件操作/落盘失败提示 i18n
- `279e254f9` — M11-0-7 result-viewer action-bar i18n
- `eb95522fd` — M11-0-7 result-viewer 组件剩余文案 i18n
- `ecfe0ab5c` — M11-0-7 file-manager 组件 i18n
- `17eaf5d2f` — M11-0-7 上传校验错误文案 i18n
- `0cdfd8382` — M11-B-5 E-1 finishedAt 证据
- `64a1a317d` — M11-B-5 AT-07 原生嵌套委派与三层实例树
- `a3d9333fa` — M11-0-7 make 项目文件面板 i18n
- `153974861` — M11-B-5 E-3 拓扑接入真实 Agent Instance 数据
- `1ee462a36` — M11-B-5 TeamProjection.failure 透出到 Agent Instance/拓扑
- `65501bfb8` — M11-B-6 工具面快照与原生 multi-agent 工具可见性断言
- `5ff53f82c` — M11-0-5 R-165② DSH 会话持久化 workspaceID
- `4702a212d` — M11-0-5 R-165③ 未物化 DSH 会话生命周期
- `3994b59af` — M11-0-5 R-165④⑤ 全局会话列表与复合游标分页
- `7afd53e83` — M11-0-7 make 会话回合（insight-turn）i18n
- `2b493673e` — M11-0-7 主壳/侧栏/onboarding i18n
- `8ac535f37` — M11-0-7 studio 侧栏/列表 i18n
- `3d8e9df63` — M11-B-3 C-4 S2 Phase 0：任务板映射与开关
- `0c93c98b3` — M11-B-3 C-4 S2 Phase 1：board plan 写适配
- `962f2bc02` — M11-B-3 C-4 S2 board plan 真实 DSH 集成
- `e538dcd59` — M11-B-3 C-4 S2 fail 依赖回退与真实 DSH 验证
- `fc2ce898b` — M11-B-3 C-4 S2 board plan cancel 与单写守卫扩展
- `32fed472c` — M11-B-3 C-4 S2 board plan pause/resume 适配
- `b750172d8` — M11-B-3 C-4 S2 board plan dispose 适配
- `cf3a0d90f` — M11-B-3 C-4 S2 task-bridge 路由到 board plan
- `f7e798d32` — M11-B-3 C-4 S2 host recovery 跳过 board plan
- `e3c743585` — M11-B-3 C-4 S2 board-aware host recovery
- `b65f65910` — M11-B-3 C-4 S2 board read merge（status/ready）
- `ea2b60991` — M11-B-3 C-4 S2 产品 API detail/list read merge
- `f34ae459a` — M11-B-3 C-4 S2 board SSE 轮询（按 source）
- 第二百批（验证，被测 HEAD `653ad9346`）— M11-B-6 当前 HEAD runtime 0.3/0.2.2 全量 728/9/0
- 第二百零一批（验证，docs HEAD `8e93357e9`）— M11-B-6 当前 HEAD server/app/desktop 全量（DSH 312/1/10、in-tree 317/1/5、app 2098/278/3、desktop 338/0）
- `cabe32575` — M11-B-3 C-4 S2 jobs read/kill bridge（ctx.jobs）
- 第二百零三批（M11-A-3 准备，被测 HEAD `e3fbb7f76`）— 保护清单核对 + 试合并冲突快照（39 文件）
- 第二百零四批（M11-A-3 工作树）— `exp/m11-a3-trial` 合并中，2/39 冲突已解决
- 第二百零五批（M11-A-3 工作树）— SSE/全局状态/壳层冲突解决，12/39 已解决
- 第二百零六批（M11-A-3 工作树）— 定时任务前端冲突解决，15/39 已解决
- 第二百零七批（M11-A-3 工作树）— 工具函数/perf/配置/递归索引冲突解决，22/39 已解决
- 第二百零八批（M11-A-3 工作树）— Insight/Make 页面与定时任务服务端冲突解决，29/39 已解决
- 第二百零九批（M11-A-3 工作树）— schedule-create-dialog 与测试冲突解决，32/39 已解决
- 第二百一十批（M11-A-3 工作树）— 39/39 冲突解决 + 本地 trial merge `0f9721858`；验证 WIP
- 第二百一十一批（M11-A-3 trial merge 验证）— 定向 schedule/HTTP/SSE/perf 测试通过；全量 WIP
- 第二百一十二批（M11-A-5）— app 全量对比（trial vs dev vs main），无合并新增失败；其余全量 WIP
- 第二百一十三批（M11-A-5）— server/desktop/dev 功能测试；DSH 下 3 个 Studio 用例失败，runtime 全量 WIP
- 第二百一十四批（M11-A-5）— runtime 0.3 全量 731/9/1，B-10 测试适配；D-R165-1 豁免登记；0.2.2 WIP
- 第二百一十五批（M11-A-5）— runtime 0.2.2 全量 732/9/0；0.3 重跑中
- 第二百一十六批（M11-A-5）— runtime 0.3 修复后全量 732/9/0；runtime 完成
- 第二百一十七批（M11-A-4）— dev 功能/依赖账 + UI_PARITY 处置更新；model-status 190/0
- 第二百一十八批（M11-B-6）— G2 报告；G2 NOT ACHIEVED
- 第二百一十九批（M11-A-6）— CDP 实机走查（模型状态/Memory/Design/资产/定时任务/Insight/Studio/个人助手）；部分完成
- 第二百二十批（M11-A-5）— desktop typecheck 修复；五包 typecheck 全通过
- 第二百二十一批（M11-A-5）— 回归 37/0；A-5 DONE
- 第二百二十二批（M11-B-3）— jobs start/complete 桥；S1+S2 38/0；完整 dispatch→jobs 仍待
- 第二百二十三批（M11-B-3）— jobs get/wait 桥；S1+S2 40/0；完整 dispatch→jobs 仍待
- 第二百二十三批（补）— 登记 D-C4-5 dispatch→jobs 迁移语义；未裁决前不替换 dispatch 事实源
- 第二百二十四批（M11-A-4）— 补测 70/0 + renderer-media 13/0；D-A4-1；A-4 DONE
- 第二百二十五批（M11-B-3）— 混合 dispatch job 路径（flag 默认 off）；0.3 crash tests 7/0 + 5/0；S1+S2 42/0
- 第二百二十六批（M11-B-3）— 混合 dispatch job 默认开启；runtime 0.3/0.2.2 各 739/9/0；默认 m8 crash 7/0
- 第二百二十七批（M11-B-6）— clean HEAD 全量：runtime 739/9/0、server DSH 312/1/10、in-tree 317/1/5、app 2094/278/3、desktop 338/0
- 第二百二十八批（M11-B-5）— AT-07 标题栏独立实例入口；agent-topology 12/0；app 2095/278/3；GUI 走查待续
- 第二百二十九批（M11-B-3）— board write 全量 735/9/4；D-C4-6 保持 off；不切换默认
- 第二百三十批（M11-B-3）— dispatch.job_id 记录 + migration；m8-reliability 54/0；S1+S2 42/0
- 第二百三十批（补）— G2 报告标注最新 HEAD c26b1210f；全量仍为 e6577e176；最终全量待重跑
- 第二百三十一批（M11-B-3 验证）— 默认 job 路径 m10-receipt-crash 5/0；accepted recovery 说明收口
- 第二百三十二批（M11-B-4）— S3 启动：删除无调用方 pendingPlans；task-plan 35/0；其余未做
- 第二百三十三批（M11-B-3）— board 默认 write（DSH）；runtime 740/9/0；server DSH 312/1/10；D-C4-6 切换
- 第二百三十三批（补）— AT-30 状态更新；仍为部分达成
- 第二百三十四批（M11-B-4）— S3 导出扫描；仅 pendingPlans 为无调用方编排；bridge 包装保留
- 第二百三十五批（M11-0-14）— 最新 HEAD 记录；重打包/GUI/最终 SHA 待补
- 第二百三十六批（M11-B-5）— 标题栏入口视图 + 2 组件测试；无 plan 实例树；定向 14/0
- 第二百三十七批（M11-A-6）— trial CDP：「接续自」通过；斜杠 /preview 打开；fork UI 仍未触发
- 第二百三十八批（M11-A-6 核对）— make 页按钮即 fork 分支；通用 DialogFork 无调用点
- 第二百三十九批（M11-B-5）— 代码 d1eb65561；AT-07 真实 DSH GUI；SyncProvider/刷新/id 契约修复；Agents 4
- 第二百四十批（M11-0-8）— C-1 会话信息 GUI（/make、/insight）；页签/导出走查；Usage/Outline 真实空态
- 第二百四十一批（M11-0-6）— 终端面板打开但无可见 shell 输出；AT-25 未通过
- 第二百四十二批（M11-0-7）— 代码 20e49ac19；make 文件管理页签/voice 听写/insight/studio 标签 i18n；AT-23 GUI File manager/Dictation
- 第二百四十三批（M11-0-6）— 代码 409c02a2d；PTY ticket CORS 预检修复；AT-25 终端全套手势通过
- 第二百四十四批（M11-0-14）— CORS 修复后 server 全量复验：DSH 312/1/10、in-tree 317/1/5（同已知）
- 第二百四十五批（M11-0-7/0-6）— 代码 0d30049f3；Insight 工具标题/占位/文件管理页签 i18n；/insight 终端按钮通过
- 第二百四十六批（M11-0-7）— 代码 4cb77353a；UI 消息/代码展开收起 i18n；GUI Expand message
- 第二百四十七批（M11-0-7）— 代码 48d556617；UI reasoning 标题 i18n；UI 37/0、at23 9/0
- 第二百四十八批（M11-B-5）— GUI 重启后 Agents 4 与四节点层级保留；冷状态 Unknown
- 第二百四十九批（M11-0-14）— D-SEC-2 server Basic auth 401/200 复验
- 第二百五十批（M11-0-14）— AT-13 模型切换 GUI：选择 AT07 Model 2 成功
- 第二百五十一批（M11-0-14）— AT-13 下一轮尝试：Submission unconfirmed，实际使用未证实
- 第二百五十二批（M11-B-3）— 代码 07272aa64；TaskRegistry 状态写单写守卫；55/0、runtime 574/240/0、真实 DSH 5/5
- 第二百五十三批（M11-E-4）— 未执行/BLOCKED 清单建立（G2 仍未达成）
- 第二百五十四批（M11-B-5）— 代码 cbd586b57；E-1 lost 映射；B-5 13/0、runtime 575/240/0、真实 DSH 各 2/0
- 第二百五十五批（M11-B-5）— 代码 41fb1bcc7；E-1 recovering 映射；B-5 13/0、runtime 575/240/0、真实 DSH 各 2/0
- 第二百五十六批（M11-B-6）— 当前 HEAD 全量：runtime 741/9/0、server 312/1/10、in-tree 317/1/5、app 2102/278/3、desktop 338/0
- 第二百五十七批（M11-B-5）— 代码 dd6fcc542；E-1 starting 映射；B-5 14/0、in-tree runtime 576/240/0、真实 DSH B-5 各 2/0
- 第二百五十八批（M11-B-6）— 当前 HEAD 全量：runtime 742/9/0、server DSH 311/1/11（1 条隔离 flake）、in-tree 317/1/5、app 2102/278/3、desktop 338/0
- 第二百五十九批（M11-E-3）— R-167：server DSH JSON parity 隔离 flake 登记
- 第二百六十批（M11-B-3/4）— D-C4-7 收口 S2/S3（guarded overlay/cache；字面 no-step-row 后置）
- 第二百六十一批（M11-B-6）— G2 签署：D-C4-7 + AT-07 标题栏证据；残余 plan Dock/R-167；M11-C 尚未开始
- 第二百六十二批（M11-C-2）— 后端 trace 查询首片（cursor/eventState/messages；真实 DSH 0.3/0.2.2 各 1/0）；Inspector UI/AT-09 未做
- 第二百六十三批（M11-C-2）— trace 结构化 turns/steps/toolCalls（单测 3/0；真实 DSH 各 1/0；gate 14/0；S1 26/0）
- 第二百六十四批（M11-C-2）— Inspector UI 首片（titlebar 查看；app 全量 2105/278/3，+3 pass，已知 fail/errors 不变）
- 第二百六十五批（M11-C-2）— Inspector 元数据（模型/目标/任务/步骤/等待原因；app 全量 2105/278/3，9800 expect）
- 第二百六十六批（M11-C-2）— Inspector 计划段（attempts/checkpoints/evidence；app 全量 2105/278/3，9850 expect）
- 第二百六十七批（M11-C-2）— DSH assistant attempt（seq+usage；app 全量 2105/278/3，9860 expect）
- 第二百六十八批（M11-C-3）— DSH 事件时间线 + type 筛选 + Inspector/Timeline 双 tab（app 全量 2107/278/3，9907 expect）
- 第二百六十九批（M11-C-3）— type/step 筛选 + cursor 加载更多（app 全量 2108/278/3，9931 expect）
- 第二百七十批（M11-C-1）— 计划依赖 DAG 首片（app 全量 2110/278/3，9977 expect）
- 第二百七十一批（M11-C-5）— 交付/验收首片（app 全量 2112/278/3，10012 expect）
- 第二百七十二批（M11-C-6）— 用量/耗时段首片（app 全量 2114/278/3，10101 expect）
- 第二百七十三批（M11-C-6）— usage 读取 DSH id 修复（真实 usage 路由各 1/0、gate 15/0；app 全量 2114/278/3，10102 expect）
- 第二百七十四批（M11-C-6）— 家族用量 Goal/Agent 聚合（app 全量 2115/278/3，10133 expect）
- 第二百七十五批（M11-C-7）— 真实 DSH GUI 部分走查 + plan directory 修复（app 全量 2115/278/3，10133 expect）
- 第二百七十六批（M11-C-6）— 任务成功/重试/验收/验证汇总（app 全量 2116/278/3，10172 expect）
- 第二百七十七批（M11-C-6）— 项目任务中心首片（app 全量 2119/278/3，10248 expect）
- 第二百七十八批（M11-C-6）— 项目任务中心真实 DSH GUI 走查（搜索 no-match/AT07 恢复；无新增代码）
- 第二百七十九批（M11-C）— DAG Inspect 联动 Inspector + result.files 文件列表（app 全量 2119/278/3，10252 expect）
- 第二百八十批（M11-C-6）— Inspector 模型请求/切换追溯（app 全量 2119/278/3，10264 expect）
- 第二百八十一批（M11-C-6）— 项目任务中心 active/history 范围（app 全量 2119/278/3，10283 expect）
- 第二百八十二批（M11-C）— 完成计划 GUI（Deliverables/Usage Tasks）+ tab 内容滚动（app 全量 2119/278/3，10284 expect）
- 第二百八十三批（M11-C-5）— 成功步骤人工签收（app 全量 2119/278/3，10298 expect）
- 第二百八十四批（M11-C-5）— 人工签收真实 DSH GUI 走查（Research 签收/approver；无新增代码）
- 第二百八十五批（M11-C-5）— 签收表单 approve/reject + 说明（app 全量 2119/278/3，10314 expect）
- 第二百八十六批（M11-C-5）— 签收表单真实 DSH GUI 走查（Build Confirm/Review Reject；无新增代码）
- 第二百八十七批（M11-C-6）— 项目任务中心批量暂停/取消（app 全量 2120/278/3，10340 expect）
- 第二百八十八批（M11-C-6）— 批量暂停/取消真实 DSH GUI 走查（phase paused / acceptance cancelled；无新增代码）
- 第二百八十九批（M11-C-6）— 启动/运行/等待耗时拆首片（app 全量 2121/278/3，10360 expect）
- 第二百九十批（M11-C-6）— Inspector 计划/步骤恢复与状态证据（app 全量 2121/278/3，10400 expect）
- 第二百九十一批（M11-C-3）— 时间戳产品计划事件（app 全量 2122/278/3，10422 expect）
- 第二百九十二批（M11-C-3）— Timeline cursor 轮询首片（app 全量 2123/278/3，10425 expect）
- 第二百九十三批（M11-C-1）— DAG 关键路径（app 全量 2123/278/3，10438 expect）
- 第二百九十四批（M11-C-1）— DAG 传递失败影响（app 全量 2123/278/3，10449 expect）
- 第二百九十五批（M11-C-4）— session 右侧 Workbench tab（app 全量 2125/278/3，10464 expect）
- 第二百九十六批（M11-C-4）— 可达性复验：/make 不挂载 legacy 侧栏，完整四视图 BLOCKED（保护文件）；新增 R-168（无代码）
- 第二百九十七批（M11-C-1）— DAG 分层 Layers/List 视图（app 全量 2125/278/3，10482 expect）
- 第二百九十八批（M11-C-1/C-6）— 分层 DAG/Usage 真实 DSH GUI 走查（Time/Run/Wait Unknown；无代码）
- 第二百九十九批（M11-C-5）— Deliverables 结果文件下载（app 全量 2126/278/3，10497 expect）
- 第三百批（M11-C-5）— 结果文件下载真实 GUI 走查；新增 R-169（无代码）
- 第三百零一批（M11-C-1/C-2）— 阻塞计划 DAG/Inspector 失败路径 GUI（AT-09 仍缺口；无代码）
- 第三百零二批（M11-C-3）— Timeline 显式 Agent 选择器（app 全量 2127/278/3，10503 expect）
- 第三百零三批（M11-C-5）— R-169 下载前文件存在校验（app 全量 2127/278/3，10503 expect）
- 第三百零四批（M11-C-5）— HTML/图片结果预览（app 全量 2128/278/3，10524 expect）
- 第三百零五批（M11-C-5）— HTML/图片预览真实 DSH GUI 走查（无代码）
- 第三百零六批（M11-C-1）— DAG 分层列布局（app 全量 2128/278/3，10525 expect）
- 第三百零七批（M11-C-6）— Reasoning tokens（app 全量 2130/278/3，10529 expect）
- 第三百零八批（M11-C-1）— DAG Agent 泳道（app 全量 2130/278/3，10542 expect）
- 第三百零九批（M11-C-5）— 全部结果 ZIP 下载（app 全量 2131/278/3，10548 expect）
- 第三百一十批（M11-B-5）— session summary 持久 Goal 读取（opencode agent-instance 14/0）
- 第三百一十一批（M11-C-6）— 项目任务中心后端重启持久化 GUI 走查（无代码）
- 第三百一十二批（M11-C-6）— 项目任务中心按需 Goal 总览（app 全量 2132/278/3，10581 expect）
- 第三百一十三批（M11-C-6）— 家族 Reasoning 汇总（app 全量 2132/278/3，10583 expect）
- 第三百一十四批（M11-C-1）— DAG 返回保留选中步骤（app 全量 2133/278/3，10585 expect）
- 第三百一十五批（M11-C-1/C-2）— AT-09 阻塞步骤 Inspect 与真实 GUI 走查（app 全量 2134/278/3，10587 expect）
- 第三百一十六批（M11-C-5）— 静态 UI 一致性检查（app 全量 2137/278/3，10664 expect）
- 第三百一十七批（M11-C-3）— SSE 触发 Timeline 刷新（app 全量 2138/278/3，10672 expect）
- 第三百一十八批（M11-C-1）— DAG 大规模有界渲染（app 全量 2139/278/3，10679 expect）
- 第三百一十九批（M11-C-1）— DAG 边窗口过滤（app 全量 2139/278/3，10681 expect）
- 第三百二十批（M11-C-5）— 静态 UI 检查 GUI 走查（无代码）
- 第三百二十四批（M11-C-5）— 签收文件版本变化标记（app 全量 2141/278/3，10713 expect）
- 第三百二十五批（M11-C-5）— 签收文件版本与 Changed GUI 走查（无代码）
- 第三百二十六批（M11-C-5）— 历史验收记录（opencode task-plan 35/0；app 全量 2141/278/3，10719 expect）
- 第三百二十七批（M11-C-6）— 跨工作区 Global Goal overview GUI（无代码）
- 第三百二十八批（M11-C-3）— SSE Last-Event-ID 回放（runtime gate 2/0；app 全量 2141/278/3，10719 expect）
- 第三百三十批（M11-C-2）— 计划尝试历史（opencode task-plan 35/0；app 全量 2141/278/3，10725 expect）
- 第三百三十一批（M11-C-2）— 尝试证据（opencode task-plan 35/0；app 全量 2141/278/3，10730 expect）
- 第三百三十二批（M11-C-2）— 尝试 checkpoint 关联（opencode task-plan 35/0；app 全量 2141/278/3，10731 expect）
- 第三百三十三批（M11-C-5）— 历史验收文件变化标记（app 全量 2141/278/3，10733 expect）
- 第三百三十四批（M11-C-5）— 重新签收与历史 GUI（app 全量 2141/278/3，10738 expect）
- 第三百三十五批（M11-C-2）— 尝试历史 GUI（无代码）
- 第三百三十六批（M11-C-3）— 跨 Agent 合并时间线（app 全量 2143/278/3，10750 expect）
- 第三百三十七批（M11-C-3）— 合并时间线按 Agent 筛选（app 全量 2143/278/3，10755 expect）
- 第三百三十八批（M11-C-4）— workbench 滚动保留（app 全量 2144/278/3，10757 expect；完整布局仍 BLOCKED）
- 第三百三十九批（M11-C-3）— 计划创建/尝试/证据/验收事件（opencode task-plan 35/0；app 全量 2145/278/3，10774 expect）
- 第三百四十批（M11-C-3）— 暂停/恢复/取消生命周期事件（opencode task-plan 35/0；app 全量 2145/278/3，10786 expect）
- 第三百四十一批（M11-C-5）— 交付 Agent/尝试归属（app 全量 2145/278/3，10796 expect）
- 第三百四十二批（M11-C-6）— 待处置步骤聚合（app 全量 2145/278/3，10800 expect）
- 第三百四十三批（M11-C-6）— needs-operator 回执聚合（app 全量 2146/278/3，10805 expect）
- 第三百四十四批（M11-C-6）— needs-operator 回执重试/放弃动作（app 全量 2146/278/3，10816 expect）
- 第三百四十五批（M11-E-4）— 未执行/BLOCKED 清单刷新（无代码）
- 第三百四十六批（M11-C-5）— 静态 UI 检查扩展（app 全量 2146/278/3，10816 expect）
- 第三百四十七批（M11-C-3）— 合并时间线 SSE 触发（app 全量 2146/278/3，10817 expect）
- 第三百四十九批（M11-C-5）— 逐输入标签校验（app 全量 2148/278/3，10827 expect）
- 第三百五十批（M11-C-5）— 沙箱渲染 DOM 检查（app 全量 2149/278/3，10866 expect）
- 第三百五十一批（M11-C-5）— UI 检查 GUI（无代码）
- 第三百五十二批（M11-C-6）— 项目作用域 Task Center GUI（无代码）
- 第三百五十三批（M11-C-6）— 模型目录价格 Cost（app 全量 2150/278/3，10871 expect）
- 第三百五十四批（M11-C-5）— 交付类型分类（app 全量 2150/278/3，10893 expect）
- 第三百五十五批（M11-C-5）— ZIP manifest（app 全量 2150/278/3，10893 expect）
- 第三百五十六批（M11-C-1）— 图形 DAG 视图（app 全量 2151/278/3，10902 expect）
- 第三百五十七批（M11-C-5）— 源码包下载（app 全量 2152/278/3，10908 expect）
- 第三百五十八批（M11-C-5）— 签收时间（app 全量 2152/278/3，10914 expect）
- 第三百五十九批（M11-C-3）— trace OpenAPI query（server in-tree 317/1/5；runtime 581/242/0；desktop 338/0）
- 第三百六十批（M11-0-14）— server DSH 0.3 复验（317/1/5，UI fallback 503）
- 第三百六十一批（M11-C-5）— C-5 DONE / AT-10 达成（无代码）
- 第三百六十二批（M11-C-3）— Goal/Agent trace 标签（app 全量 2153/278/3，10936 expect）
- 第三百六十三批（M11-C-6）— C-6 DONE / AT-11 达成（app 全量 2153/278/3，10937 expect）
- 第三百六十四批（M11-C-2）— C-2 DONE / AT-09 达成（无代码）
- 第三百六十五批（M11-C-3）— C-3 DONE；Agent 启动/完成事件（app 全量 2154/278/3，10949 expect）
- 第三百六十六批（M11-C-1）— DAG 列表虚拟化（app 全量 2155/278/3，10953 expect）
- 第三百六十七批（M11-C-1）— 增量更新测试（app 全量 2156/278/3，10958 expect）
- 第三百六十八批（M11-0-14）— runtime DSH 0.3 全量 749/9/0
- 第三百六十九批（M11-C-7）— 2000 事件长 trace 测试（app 全量 2157/278/3，10960 expect）
- 第三百七十批（M11-C-1）— >500 步自动虚拟列表；C-1 BLOCKED（Dock/Card 受保护）（app 全量 2158/278/3，10967 expect）
- 第三百七十一批（M11-C）— C 状态表收口（C-1/C-4/C-7 BLOCKED；C-2/C-3/C-5/C-6 DONE）
- 第三百七十二批（M11-0-14）— runtime DSH 0.2.2 全量 749/9/0；sdk typecheck 0
- 第三百七十三批（M11-0/A）— 阻塞状态收口（M11-0-14/16/0-7、A-6）
- 第三百七十四批（M11-C-1/C-4）— owner 解锁：Dock/Card→DAG 联动、C-1/C-4 DONE（app 全量 2160/278/3，10975 expect）
- 第三百七十五批（M11-C-7）— C-7 DONE；M11-C 全项 DONE
- 第三百七十六批（M11-0-7）— AT-26 英文界面 DONE（app 全量 2160/278/3，10975 expect）
- 第三百七十七批（M11-A）— A-3 DONE；A-6 用户暂停
- 第三百七十八批（M11-0-16）— 账本收口 DONE；M11-0-14 最终打包/Desktop 未执行
- 第三百七十九批（M11-0-14）— 当前 code 复验记录；最终打包/发布不做
- 第三百八十批（M11-0）— 状态表刷新（AT-26 DONE；0-14 范围更新）
- 第三百四十八批（M11-C-6）— Task Center 计划侧处置（app 全量 2147/278/3，10825 expect）
- 第三百二十一批（M11-C-6）— 全局 Goal 读取（opencode runtime gate 2/0；app 全量 2139/278/3，10681 expect）
- 第三百二十二批（M11-B-5）— Goal 投影读取修复与全局 Goal GUI（agent-instance 15/0）
- 第三百二十三批（M11-C-5）— 签收文件版本（app 全量 2140/278/3，10689 expect）
- `e8d3ee8dc` — M11-C-6：usage/projection 读取使用 DSH session id；真实 `/usage` 两栈测试 0.3/0.2.2 各 1/0、gate 15/0
- `2372442f4` — M11-C：/agent-tasks 传入根实例 cwd 的 workspace directory（修复非 server cwd 计划为空）；真实 DSH GUI 走查 C-7 部分证据
- `b4f252058` — M11-C：titlebar 工作台 tab 内容 50vh 滚动（修复小窗口 Tasks/交付内容被裁切）；Inspector 移除内层 max-height
- `3b8be9ef3` — M11-C-5：下载前通过 `/file` 父目录校验结果文件存在（R-169 下载路径；缺失显示错误不产生 0 字节）
- `a45e557e8` — M11-B-5：AgentInstanceFacts 读取 session summary 持久 Goal（缺失保持为空）
- `0670b925e` — M11-C-1：DAG 有界渲染窗口外的边不显示
- `d3428ded1` — M11-B-5：从 session-list projections 读取 DSH Goal
- `4f26f8d33` — M11-C-5：静态 UI 检查逐输入标签校验（修正一个 label 覆盖全部 input 的误判）
- `6e6e21f92` — M11-C-3 trace Hono query contract（`fromSeq`/`limit`）
- `71230c986` — M11-0-7 onboarding product selector i18n
<!-- commit-index:end -->

## 四向核对脚本与本轮结果

- 脚本：`docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py`（只读；`--json` 输出机器可读结果）。
- 口径：任务书里出现的每个 `M10-x-y` 必须在**执行记录**（`m10/*.md`）或**账本**（PROGRESS / TEST_MATRIX /
  RISK_REGISTER / UI_PARITY / RELEASE_CHECKLIST / CAPABILITY_MAP）中出现；两者皆无 = **静默漏登**，脚本以非 0 退出。
  「提交说明」轴以本文件「提交说明索引」为准（脚本会展开 `M10-A-1…A-10`、`M10-D-3/5/7/9` 这类简写）。
- **2026-12-18 首次运行发现 11 个静默漏登条目**（已登记，见上）；同轮自查还发现**任务书 §16 的 D4–D11 没有「按建议执行」的落账**，
  已在 `m10/DECISIONS_PENDING.md` 新增「§0 任务书 §16 决策点 D1–D11 的执行记录」（含 **D6 的偏离**：建议「优先会话搜索」，
  本轮结论为「明确不做」，需用户确认）。脚本随后扩展为同时检查 **AT 覆盖（24/24）** 与 **决策点记录（D1…D11）**，
  并把「提交说明」轴限定为 `fix(` 开头的实现类提交（`docs(` 里的条目只是未执行登记，不算实现）。
- 2026-12-18 首次运行发现 11 个静默漏登条目（`M10-E-1…E-5`、`M10-F-1`、`M10-F-3`、`M10-F-4`、`M10-G-1…G-3`）——
  与 M9-38 同型（任务书有、既未执行也未登记）。已在本文件「M10-E…M10-H：未执行登记」逐条登记（含闸门与阻塞原因），
  并在 `PROGRESS.md` 同步。
- 2026-12-18 第三轮扩展：⑤ 执行记录提到的 `R-xxx` 必须在 `RISK_REGISTER.md` 登记；⑥ `PROGRESS.md`「当前测试口径」四组数字必须与 `TEST_MATRIX.md` 最新一节一致（按行提取、取最新）。
  **⑥ 当场发现真实漂移**：`TEST_MATRIX.md` 顶部的口径注释仍停留在第三批的 `607 pass / 9 skip / 0 fail`，与 §35 的 `636 / 9 / 0` 不符 → 已改为**不再硬编码数字**、指向最新节并由脚本自动比对。
- 2026-12-18 第四轮扩展：⑦ 账本 / README / 报告之间引用的 `m10/*.md` 断链检查；⑧ `m10/` 下孤儿报告检查。
  首次运行发现 2 个孤儿报告（`M10-B-2_plan.md`、`M10-J-1_dmg-plan.md` 只在对话与决策表里被提到，README 无索引）
  → README 新增「预案索引」段落，并把报告互引纳入检查范围。
- 2026-12-18 第五轮扩展：⑨ 提交索引完整性——基线以来的每个**实现类**提交（`fix(`）必须出现在「提交说明索引」里
  （`docs(` 提交不实现条目，不逐一登记）。首次运行发现索引漏登 10 个提交（全部是第 11–19 批的 `docs(M10)`），
  已把索引改为「docs 提交不逐一登记 + 由脚本校验 fix 提交完整性」。
- 2026-12-18 第五十四批（**对照分支评审文档 `docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md` §5 交叉核对**）：
  ① `RISK_REGISTER` 重复 R-94 **已无重复**（1 条）；② `verify-delegation-provider.ts` **已非恒 exit 0**（`exitCode = failures.length ? 1 : 0`）；
  ③ **`TEST_REPORT.md` 的「当前口径」指针已漂移**（写着 607/288/1943/241，落后于 §37 的 636/316/2044/243）→ 已改为**不再硬编码数字**；
  ④ **审计脚本新增第 11 类检查**：`TEST_REPORT.md` 的「当前口径」块若出现四组数字，必须与 `TEST_MATRIX.md` 最新一致（已做**反向验证**：注入 999 pass → 审计报漂移并 exit 1；还原后 exit 0）。
- **当前结果**：静默漏登 0｜AT 24/24｜决策点 D1…D11 11/11｜风险登记缺项 0｜数字漂移 0（含 TEST_REPORT）｜AT 汇总漂移 0｜断链 0｜孤儿报告 0｜提交索引缺失 0｜提交说明未出现 15 条 = 恰为 M10-E…M10-H 未执行条目（符合预期）。

- `m10/REMAINING_WORK.md` —— **剩余工作量与建议顺序**（阻塞项一览 / 拿到授权后的建议顺序 / 实测规模 / 未执行·BLOCKED 清单；**供裁决参考**）。

## 对照分支评审的交叉核对

- `m10/M10-REVIEW_crosscheck.md`（第五十五批）：以未跟踪的 `docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md` §5「账本与证据可信度欠账」
  为输入逐条核对——**9 项中 8 项已整改、1 项本轮修正**（`TEST_REPORT.md` 口径指针漂移 + 新增第 11 类审计检查）；
  残留：`dsh-runtime` / `verify-packaged` 两个 CI job **依赖仓库变量且从未实跑**（变量缺失时按设计 fail 而非 skip）。

## 阶段报告

- `m10/STAGE_REPORT_G1.md`（第二十一批）：G1 相关阶段（M10-0 / M10-A / M10-D / M10-C 非去重 / M10-I）的**逐项完成情况、
  实际测试命令与结果（含基线对照与退出码）、G1 判据逐条核对、遗留风险与下一步**。结论：G1 的代码与自动化侧已达成，
  **尚不能宣布通过**（缺口：`UI_PARITY` 实机验收环境 BLOCKED、UI fallback ×5 与 CORS 两栈口径待裁决、8h soak 进行中）。

## 硬约束合规自查

- `m10/CONSTRAINTS_CHECK.md`（第二十批）：不合入 dev / 不推送（远端分支仍指向基线 `02bd77c9c`，24 个 M10 提交全部只在本地）、
  不扩展自建编排层（`task-plan.ts` 净减 11 行，`dispatch`/`evidence`/8 张 SQL 表零改动）、不删自有产品面（唯一删除是任务书要求移除的
  `octo-task-bridge`）、Studio 未动、升级护栏（无 `dsh-sdk-preset` / 无 `session-persistence-sqlite`）——**全部满足且有可复查命令**。

## 预案索引（G3 / soak 之后执行，均未实施）

- `m10/M10-B-2_plan.md` —— DSH 0.2.2 → 0.3 升级实施计划（14 个调用点盘到 file:line；§6–§12 为 0.3 源码/目录核验；待 **D-12** 裁决）。
- `m10/M10-B-3_spike-runbook.md` —— **升级 spike 运行手册**（环境、profile 最小改动表、必须实机的 4 项 + B-1 的 V1–V5 + AT-24、记录要求与回滚；**未执行**）。
- `m10/M10-E-H_plan.md` —— 多 Agent 工作台落地路线（单一事实源声明 + 附录 D.10 八步；G3 之后）。
- `m10/M10-J-1_dmg-plan.md` —— DMG 打包重试方案（soak 结束后执行，含 hdiutil 兜底与产物现状）。
- `m10/M10-C-1.md` —— 组合缺口推迟到 G3 之后的理由与最小清单。
- `m10/M10-D-8_spike.md` —— 终端面板只读可行性 spike（能力齐备、不依赖 G3；**安全前置未满足**，D12 待裁决）。
- `m10/M10-D-8_spike.md` §6 —— **R-157 / D-SEC-2**：桌面端 per-launch 随机密码未接到鉴权（五步证据链；最小修复方向与回归前提）。
- `m10/M10-SEC-2_auth-paths.md` —— D-SEC-2 前置证据：渲染进程取数路径**已具备**带 Basic 的能力（7 条实读证据 + 5 项待 GUI 确认）。
- `m10/M10-SEC-3_mock-gate.md` —— **R-158 / D-SEC-3**：桌面端 mock API 开关读错来源（构建期注入 vs 运行时读取），正式包可能返回假数据（8 条证据链）。
- `eb6864fce` — R-158 选项①：`mockEnabled()` 改为「运行期值 ?? 构建期值」（`.env.beta` 的 `MOCK_API=false` 生效；默认值口径 ② 仍待裁决）
- `m10/M10-SEC-6_fix-design.md` —— **R-163 修复设计稿**（允许根定义、13 个处理器的逐类修法、分批与验证、3 个未决问题；**未实施**，等 D-SEC-6）。
- `m10/M10-SEC-6_ipc-file-primitives.md` —— **R-163 / D-SEC-6**：`download-resource` / `copy-file-to` 两个 IPC 处理器缺路径与 URL 校验（任意文件读/写 + SSRF；兄弟处理器已有校验约定）。
- `m10/M10-SEC_sweep-summary.md` —— **合入前安全复核扫描汇总**（已修 3 / 待裁决 8 / 已复核安全 12 / 未覆盖范围声明；含 R-162）。
- `m10/M10-SEC-5_ipc-process-calls.md` —— **R-160 / R-161 / D-SEC-5**：`wslPath` shell 插值、`open-link` 无协议校验、`open-path` 的 `app` 可执行任意程序（含 4 项已复核安全/未深挖调用点）。
- `m10/M10-SEC-4_preview-sandbox.md` —— **R-159 / D-SEC-4**：原型预览 iframe 沙箱同时开 `allow-same-origin` + `allow-scripts`（攻击链到本机 shell；含 3 项已复核安全项）。

## 批次索引（提交 ↔ 批次，第五十六批生成）

> 由 `git log 02bd77c9c..HEAD` 中 subject 含 `(M10)` 且带「第N批」的提交生成；
> 审计脚本校验「每个批次记号必须出现在 PROGRESS 或本文件」。

| 批次 | 提交 | 摘要 |
| --- | --- | --- |
| 第一百四十批（M11） | `c26e95c27` | M11-0-1 安全裁决包（7 条按建议执行登记）、M11-0-2 R-166 修复、M11-0-10 session-resolve header 形状、M11-B-2 C-4 S1 只读桥接收口（见 `m11/README.md`） |
| 第一百四十一批（M11） | `77f2e4781` | M11-0-3 R-164 `local:` 收敛（共享 file-access-roots）、M11-0-4 R-163 残留 + R-159 7 处 iframe 严格沙箱（见 `m11/README.md`） |
| 第一百四十二批（M11） | `afc1590d6` | M11-0-6 D12① 终端面板接通（见 `m11/README.md`） |
| 第一百四十三批（M11） | `c1c651b94` | M11-0-5 R-165① Studio 画布模式与创建幂等键（DSH 路径）（见 `m11/README.md`） |
| 第一百四十四批（M11） | `b53ab8a19` | M11-0-7 AT-23 英文泄漏与 i18n（第一部分）（见 `m11/README.md`） |
| 第一百四十五批（M11） | `8b9bee76a` | M11-0-7 AT-23 定时任务组件 i18n（见 `m11/README.md`） |
| 第一百四十六批（M11） | `c5728fefc` | M11-0-9 D-AT08-1① plans 上界作用于已加载窗口（见 `m11/README.md`） |
| 第一百四十七批（M11） | `90fdb918b` | M11-0-8 `/insight` 覆盖与 C-1 入口一致性（见 `m11/README.md`） |
| 第一百四十八批（M11） | `439285102` | M11-0-11 C-6 exposed 声明与 `/capabilities` 路由；C-2 记录（见 `m11/README.md`） |
| 第一百四十九批（M11） | `0c8eb6f4e` | M11-0-12 M10-D 收尾（D-6/D-9 实施）（见 `m11/README.md`） |
| 第一百五十批（M11） | `c53730e91` | M11-0-13 推理档位错误码专用 UI 映射（见 `m11/README.md`） |
| 第一百五十一批（M11） | `f7a2ca639` | M11-0-15 M10-B-5 打包源固化与 Node 门槛对齐（见 `m11/README.md`） |
| 第一百三十九批 | `0e1196a99` | DoD 状态刷新（#3 达成 / #10 部分 / #6 实机 BLOCKED 解除 / #4 补 C-1 与 C-4 进展） |
| 第一百三十八批（补） | (本提交) | M10-C-4 **S2 设计草案**：DSH 任务板模型实读（TeamTaskView/Action/CAS、agentTeam 投影、看板只在 Lead Session）+ 我方计划模型映射（更细状态落 overlay）+ 迁移期守卫（单一事实源/双写检测/CAS 冲突/冷会话 live:false/failure 透出）+ 4 个待裁决点 D-C4-1…4 |
| 第一百三十八批 | (本提交) | M10-C-4 S1 前置：0.3 原生 API 实读核验（agents.get / agentTeams / goals / jobs / subagents 的方法、Agent-scoped 约束、revision CAS、冷会话 live:false 口径、注入依赖均已在 base）；明确 S1 只读且不做 UI（G2 闸门）、任务板当前很可能为空 |
| 第一百三十五批 | `17cd69596` | D-SEC-1① / D-SEC-3② / D-SEC-4①+② 落地（desktop 窗口安全 + mock 默认 + 预览沙箱） |
| 第一百三十六批 | `0a237a3c7` | D-SEC-5① / D-SEC-6-4① 落地（IPC 白名单 + 当前工作区根自动登记） |
| 第一百三十七批 | `e747a2f3f` | M10-C-1 S1+S2 落地；整合后全量重跑：runtime 双版本 643/9/0、desktop 320/0、app 2054/278/3（fail 一致） |
| 第一百三十四批 | (本提交) | 用户第三批裁决落账（D12-1=①、D-I4-1=③、D-TM-1/2/3=拉取 dev 新代码、GUI 本机自测）；**GUI 自测经 CDP 成功**：AT-13 首次启动实机达成，附截图与 DOM 证据；含 D-TM-2 单侧覆盖的头丢失风险提示 |
| 第一百三十三批 | (本提交) | D-SEC-6-4①（工作区根自动登记，fail-closed、拒绝家目录/系统目录、不写盘）+ D-SEC-5①（open-link 白名单 / open-path 白名单 / wslPath 去插值 / ZIP PowerShell 参数化）落地：desktop **320/0/798/31**；**新发现 R-166（7 个处理器把渲染进程可控目录持久写入已授权根登记表）** + 3 个新决策点 |
| 第一百三十二批 | (本提交) | D-SEC-1①/D-SEC-3②/D-SEC-4①+② 落地（desktop 285/0/28 文件、app 2054/278/3 fail 未增加）；R-155/156/158/159 状态更新；新增受影响面文档与 3 个新决策点（D-SEC-1-1 / D-SEC-4-1 / D-SEC-4-2） |
| 第一百三十一批 | (本提交) | 试合并重跑（新基线 dev=876429e37）：**30 文件 / 100 块**、文件集合零变化、`src/runtime` 仍 0 冲突；X/N 全部仍成立；**X-3/R-88-B 成本显著升级**（dev 重写 perf-log + 约 1000 行新测试）→ 建议重新裁决；N-9 降级为平凡可解 |
| 第一百三十批 | (本提交) | D12① 终端面板接通：现状复核（`TerminalPanel` 已实现但未被引用＝未接通；宿主 `/pty` 就绪）+ 实施计划 + 新决策点 **D12-1**（是否挂 DSH 终端包，建议①不挂） |
| 第一百二十九批 | (本提交) | 推送完成（22 提交 → `4b4b0453c`，`dev` 未动）；**发现 `origin/dev` 已前进 8 提交（bd3b92db2→876429e37）**，试合并基线过期，已按 M10-I-1 纪律重跑 |
| 第一百二十七批 | `1e684b924` | 更正决策编号冲突：试合并新增项 D-I4-1…4 → **D-TM-1…4**（与既有 dev 集成决策撞号）；R-88-B 归回既有 D-I4-1 |
| 第一百二十八批 | (本提交) | 用户第二批裁决落账：推送授权、D-SEC-6-4=①、D-SEC-1=①、D-SEC-3②=②、D-SEC-4=①+②、D-SEC-5=①、D-TM-4=本分支、D12=①；D-TM-1/2/3 留空（保持待裁决，不擅自执行） |
| 第一百二十六批 | (本提交) | M10-C-4 去重实施计划：工具面基线实测（52 个工具，真实 DSH 0.3）+ 收敛映射（goal/任务板/jobs/todo_write）+ 单一事实源声明 + S0–S4 分阶段；**未改产品代码** |
| 第一百二十五批 | (本提交) | M10-C-1 实施计划（G3 已达成）：四个插件在 0.2.2/0.3 均存在且无模型可见工具；inject 全部可满足（base 提供 sessionProjections/commands/subprocess/fs，sdk-app 提供 connection）；分 S0–S3 阶段，硬要求「每挂一项都要有产品入口」 |
| 第一百二十四批 | (本提交) | **闸门 G3 达成**（含 2 项已知偏差：settings-controller 未激活→自投影兜底；实机 GUI 未做）→ 允许启动 M10-C-1/C-4 与 M10-E |
| 第一百二十三批 | (本提交) | 0.3 打包验证通过（AT-13）：staging 0.3.0-rc.2 → verify-runtime-resources ok → electron-builder --dir → PACKAGED_RUNTIME ok（7 插件、无 octo-task-bridge）；desktop/runtime 现暂存 0.3 |
| 第一百二十二批 | (本提交) | D9 要求的 AT 清单在 0.3 上重跑：M10-0/M10-A 的 AT 自动化全部通过（AT-01/02/03/04/05/14/15/16/19/20/21/22 + app 侧 17/18/23 无回归）；AT-13（0.3 打包）与 AT-24 实机部分仍待做 |
| 第一百二十一批 | (本提交) | packages/app 在 0.3 环境下复跑：2044/278/3（与 0.2.2 完全一致）；TEST_MATRIX §41；G3 剩余项收窄为 AT 清单重跑 + 0.3 打包验证 + settings-controller 处置 |
| 第一百二十批 | (本提交) | M10-B-6 护栏五项决定落账（含 startupWaitMs 不设置的实测依据：0.3 启动时延中位 872ms）；README 索引同步 |
| 第一百一十九批 | (本提交) | DSH 模式 server 基线首次测量：0.2.2 与 0.3 均 310/1/11（升级无回归）；账本 316/1/5 实为 in-tree 口径（证据缺口）；新增 R-165（6 条 DSH 模式缺口，含 Studio 画布丢 studio_mode/幂等键） |
| 第一百一十八批 | (本提交) | 升级 spike 结果落账：0.3 与 0.2.2 均 640/9/0（649/94）；PROGRESS/TEST_MATRIX §39 刷新（含 desktop 271/0）；README 索引与提交索引同步 |
| 第一百一十七批 | (本提交) | D-SEC-2① + D-SEC-6 第一/二批落地（desktop 271 pass / 0 fail、typecheck 0）；R-157/R-163 状态更新；新增决策点 D-SEC-6-4（110 处调用点回归面） |
| 第一百一十六批 | (本提交) | M10-I-4 试合并报告落账：30 文件/97 块、runtime 零冲突、X-1 旧结论更正、X-6 合并后残留语义冲突、10 个新冲突面（N-1/N-2 高风险）、新增 D-I4-1…4 待裁决 |
| 第一百一十五批 | (本提交) | 用户裁决落账：D-12=①、D-12-1=①、D-SEC-2=①、D-SEC-6 按设计稿（6-1/2/3）、D-AT08-1=①、R-153/D17/D-CORS-1 接受、D6 确认不做、M10-I-4 授权试合并、M10-J-3 授权；仍未裁决 D-SEC-1/3②/4/5、D12 |
| 第一百一十四批 | (本提交) | REMAINING_WORK 更新：post-soak 6 步全部完成（机器时间阻塞解除），剩余全部为用户裁决与 GUI 环境 |
| 第一百一十三批 | (本提交) | 补提交监控 dsh_pid() 接入（第一百零九批的提交说明声称已改但实际漏 add）；工作区现仅剩会话前的 1 处改动 |
| 第一百一十二批 | (本提交) | soak 后重跑：runtime 639/9/0（648 用例/94 文件，exit 0）、app 2044/278/3（与此前一致）；已刷新 PROGRESS 与 TEST_MATRIX §38 |
| 第一百一十一批 | (本提交) | DOD_STATUS #8 更新：J-1 完成（hdiutil 兜底产出并验证）；正在重跑全量 test/runtime 以刷新口径 |
| 第一百一十批 | (本提交) | DMG 重试结果：标准 electron-builder 失败（与 R-58 同因 errno 28，本机 1.7TiB 可用仍复现）；hdiutil 兜底成功并验证（PACKAGED_RUNTIME ok、7 插件、无 octo-task-bridge） |
| 第一百零九批 | (本提交) | post-soak 步骤：监控已接入 soak-dsh-pid.sh（7 测试全绿）、遗留打包 app 已清理（6 进程 / ~1.5GB）、DOD_STATUS #8 更新为 J-2 终判；DMG 重试进行中 |
| 第一百零八批 | (本提交) | soak 终判 DOWNGRADE：8 完整小时、DSH 中位 584.1→1433.6 MB（×2.454）、峰值比 1.688、宿主 ×1.004 持平；已更新 R-56/R-94、TEST_MATRIX §37、M10-J-2 §9 |
| 第一百零七批 | (本提交) | 为单位解析修复补回归测试 test/soak-footprint-units.test.ts（3 pass：G 归一 / 伪影按幅度剔除 / 判据把 1.2G 读成 1228.8MB） |
| 第一百零六批 | (本提交) | 修掉单位解析缺陷（清洗只认 M、判据把 1.2G 读成 1.2）：改为单位归一 + 10MB 伪影下限；修正后 DSH 584→768→962→1075→1126 MB、host ×0.996、completeHours 5 |
| 第一百零五批 | (本提交) | 实跑验证 post-soak 拼接取数命令（r7c+r7e → 清洗 → 判据），结果与此前读数一致；命令已写入 §8.9 |
| 第一百零四批 | (本提交) | 中途更换监控：伪影率升至 25%（包装 shell 被选中）→ 用已单测的 soak-dsh-pid.sh 补丁副本重启监控（r7e），验证无伪影；post-soak 拼接 r7c+r7e |
| 第一百零三批 | (本提交) | 第 3 个完整小时：DSH 中位 584→768→928 MB（约 +170MB/h），host ×1.001 持平；判据 1 通过、判据 2 持续超限 |
| 第一百零二批 | (本提交) | 账本陈旧项扫描：刷新 CONSTRAINTS_CHECK 的未推送计数（24 → 138）与 UI_PARITY 的双侧 pin（HEAD cf2501cd9 / dev bd3b92db2 / 差异 412） |
| 第一百零一批 | (本提交) | 刷新 DOD_STATUS（头部批次/HEAD 过期）：#3 补静态核验与手册、#5 细化 D-10 部分与 D-2/D-4 目视未执行、#8 补后处理与污染修复、#9 补 11 项反向验证 |
| 第一百批 | (本提交) | 把 11 项反向验证固化为可复现脚本 scripts/m10-fourway-selftest.py（实测 11/11 通过、还原后审计 exit 0） |
| 第九十九批 | (本提交) | 审计新增第 11 个阻断项「有提交但账本未落账」（当前 0 条；反向验证 exit 1） |
| 第九十八批 | (本提交) | 账本补登 7 条「有执行记录与提交但未落 PROGRESS」的条目（M10-B-3/B-5/B-6、D-2/D-4/D-5/D-10），逐条按报告结论标注已达成/未执行/BLOCKED |
| 第九十七批 | (本提交) | REMAINING_WORK 同步第九十六批结论：dev 集成与升级可并行（runtime 零重叠），仅需避免与 R-163 同时改 packages/app；建议拆 backend → frontend 两批 |
| 第九十六批 | (本提交) | 集成重叠的区域分布：app 前端 39 文件/227 区间、server 12/59；**runtime 零重叠** → 升级与 dev 集成互不干扰、可并行 |
| 第九十五批 | (本提交) | 新增 REMAINING_WORK.md：阻塞项一览、建议顺序、实测规模（升级 14 项 / R-163 13 个 / dev 集成 332 重叠区间）、未执行·BLOCKED 清单 |
| 第九十四批 | (本提交) | 集成成本精确估算：两侧都改 83 文件、63 个有 hunk 重叠、重叠区间 332（make/index.tsx 56 居首）；types.gen.ts 应重新生成；未做试合并 |
| 第九十三批 | (本提交) | M10-I-1 重算：dev 前进到 bd3b92db2（落后 218 / 差异 412 文件）；6 条交叉冲突未受影响；make/index.tsx 新增为重叠面 |
| 第九十二批 | (本提交) | soak-dsh-pid.sh 默认取最大 RSS 的被测 DSH（保留监控原语义）+ --all；单测扩到 4 pass；接入片段定稿 |
| 第九十一批 | (本提交) | 审计脚本 10 个阻断项全量反向验证（全部 exit 1）；并加固 decision_missing 使 D11 / D-11 两种写法都算有记录 |
| 第九十批 | (本提交) | 时间口径更正：soak 实际 UTC 结束时间 20:47Z（本地次日 04:47）；此前「04:47Z / 约 2.3 小时」为本地时间误标，剩余实为约 6 小时 |
| 第八十九批 | (本提交) | 定位 soak 压缩不触发的根因（stub 无 limit → contextWindow=128k、无真实 token 计量）→ +134MB/h 主要反映「无压缩」最坏情形，不应当作生产速率 |
| 第八十八批 | (本提交) | 核实压缩比例的测试覆盖：profile.test.ts 只验证写入器入参，未锁定生产常量 OCTO_COMPACTION_POLICY → 改比例不会让测试失败 |
| 第八十七批 | (本提交) | 我们的压缩策略放大 R-94：thresholdRatio 0.85（默认 0.8）+ retainRatio 0.25（默认 0.16）→ 压缩后历史更大；建议改用 0.3 的 retainTokens 绝对预算 |
| 第八十六批 | (本提交) | 0.3 不缓解 R-94（投影缓存配置与 v4 会话格式均未变）；检查点不构成启动成本上限 → 增长来自启动时全量加载会话日志 |
| 第八十五批 | (本提交) | R-94 根因证据：三个 soak 会话文件各 27MB（zstd）且增长 → 历史无界、压缩未触发 → DSH 重启加载成本线性上升 |
| 第八十四批 | (本提交) | 第 2 个完整小时落桶：host ×1.012（持平）、DSH ×1.285（+28.5%）；判据 1 通过、判据 2 持续超限 |
| 第八十三批 | (本提交) | R-94 归因细化：增长在 DSH 侧（比值 1.456，+134MB/h），host 侧基本持平（1.078）→ 增量来自 DSH 启动加载的持久化状态 |
| 第八十二批 | (本提交) | R-94 阶段性量化：DSH 实例峰值中位随时间单调上升（547.6 → 797.4 MB，比值 1.456，+134 MB/小时）→ 非采样噪声 |
| 第八十一批 | (本提交) | soak 后处理脚本可从任意目录运行（自动切到包根；仓库根干跑验证） |
| 第八十批 | (本提交) | 新增 soak 后处理脚本（清洗 → 判据 → 打印判定与 5 条人工后续步骤；干跑 INSUFFICIENT） |
| 第七十九批 | (本提交) | 取消批次检查的「仅 HEAD 记号跳过」例外：所有记号一视同仁（含 HEAD），消除每批一次的补登尾巴 |
| 第七十七批 | `ad7554a13` | 审计脚本 docstring 补全 ⑦/⑧ 检查说明与退出码口径（10 项阻断 + no_commit 为信息性输出） |
| 第七十八批 | (本提交) | 抽查 11 处关键账本改动是否真的落盘（全部命中），并更正 M10-REVIEW_crosscheck 结论行的计数（7/6 → 9/8，与 9 行表格一致） |
| 第七十六批 | (本提交) | 孤儿报告纳入审计退出码（反向验证：注入孤儿 → exit 1，删除 → exit 0） |
| 第七十五批 | (本提交) | R-163 修复设计稿（允许根定义、13 个处理器的逐类修法、分批与验证、3 个未决问题；未实施） |
| 第七十三批 | (本提交) | 新增 script/soak-dsh-pid.sh + test/soak-dsh-pid.test.ts（3 pass）：只选被测 profile 的 DSH、排除包装 shell；实时核验复现旧模式污染；soak 后接入 |
| 第七十二批 | (本提交) | 采样完整性核验：遗留打包 app（6510/91040 + 4 个 Electron，~1.5GB/18.7%CPU）未污染采样（本次用带 profile 的 DSH_PATTERN）；但监控默认模式会匹配它 → dsh_pid() 修复必须锚定 profile；清理清单补全；中途不清理以免判据 1 偏差 |
| 第七十一批 | (本提交) | IPC 第三轮筛查：ipc.ts 之外仅 3 个处理器，0 个渲染进程可控路径/URL 参数（asr-start 的 wssUrl 来自主进程配置） |
| 第七十批 | (本提交) | IPC 第二轮筛查（按签名参数）：再发现 4 个有风险处理器（write-file 覆盖写 / file-exists / dir-exists / add-skill），清单扩到 13 个 |
| 第六十九批 | (本提交) | DECISIONS_PENDING 顶部新增「现在只差这两个答复」决策卡（D-12 / D-12-1），并更新头部批次信息 |
| 第六十八批 | (本提交) | 核验驱动会输出 SOAK {json}（measure-runtime.ts:193）且当前日志无 MEASURE_FAILED → 判据管线三段全部核实 |
| 第六十七批 | (本提交) | hdiutil 兜底路径预检：本机 create/attach/detach 全部 exit 0，历史「环境限制」在本机不成立 |
| 第六十六批 | (本提交) | M10-B-3 升级 spike 运行手册（环境 / profile 最小改动 / 必须实机 4 项 + V1–V5 + AT-24 / 回滚；未执行） |
| 第六十五批 | (本提交) | B-1 的 N1–N5 全部静态证实（含 0.2.2↔0.3 restrict 源码 diff） |
| 第六十四批 | (本提交) | D-12 选项①的机制可行性全部静态证实（PresetDefinition 空 plugins 类型合法 / registry config.default 字段名未变 / no-default / recordComposition 自动补记 / selectable 投影） |
| 第六十三批 | `589daf70e` | 核验 M10-C-1 组合缺口的 0.3 包名与默认挂载，并修正 E-H 计划的交付物/timeline 表述 |
| 第六十二批 | `4f0eaea24` | 对照 0.3 API 目录核验 M10-E…H 路线图的服务与方法（两处修正 + 新增可用能力） |
| 第六十一批 | `224694148` | tool-cordis 默认挂载（D-15 依据）与 tool-subagent 兼容性核验（无影响） |
| 第六十批 | `e082aad78` | N1 机制与 system-prompt 前缀的源码核实（新增子决策 D-12-1） |
| 第五十九批 | `3c4b3fffb` | docs(M10): 批次索引补登第五十九批（HEAD 跳过逻辑修正后的最后一次手工补登） |
| 第五十九批 | `6c2e16651` | 审计脚本跳过「仅出现在 HEAD 的批次记号」（索引在 HEAD 之前生成），消除每批一次的补登提交 |
| 第五十八批 | `773ea57c1` | profile 行冲突逐条核验（0.3 cordis.patch.yml）：14 项中 11 项已静态证实 |
| 第五十八批 | `9484416cc` | docs(M10): 批次索引补登第五十八批 |
| 第五十七批 | `91ec91101` | 用 0.3 机器可读 API 目录逐条核验 M10-B-2 改造面（7/14 项已证实） |
| 第五十六批 | `b3d149aa1` | 新增「批次索引」（59 行）与第 12 类审计检查（批次记号落账校验） |
| 第五十六批 | `c48fbbdaa` | docs(M10): 批次索引补登本批（第五十六批） |
| 第五十五批 | `41a048abb` | 完成对照分支评审 §5 的全部 9 项账本欠账核对（8 项已整改 + 1 项本轮修正） |
| 第五十五批 | `503ae5b5f` | docs(M10): PROGRESS 补登缺失批次记录（第三十九/四十/五十一/五十四批）并把误插入表格的第五十五批说明移到 M10 遗留区 |
| 第五十五批 | `e73e5cab0` | docs(M10): 补登第五十五批的 PROGRESS 记录（评审 §5 九项核对结论） |
| 第五十四批 | `a636fd255` | 对照分支评审文档交叉核对账本欠账；修正 TEST_REPORT 口径漂移并新增第 11 类审计检查 |
| 第五十三批 | `114cd6cac` | docs(M10): 补登第五十三批的 PROGRESS 记录（残留降至 1 项 + 渲染侧调用面 138 处） |
| 第五十三批 | `25ad0907a` | 渲染侧调用面统计（138 处）与 D-SEC-2 残留降至 1 项 |
| 第五十二批 | `893b01ea6` | docs(M10): 补登第五十二批的 PROGRESS 记录（上一提交因锚点断言只落了三处账本） |
| 第五十二批 | `c343f1590` | D-SEC-2 的第 1、2 项未知全部核实：选项①可行性已充分确认 |
| 第五十一批 | `e80f6c927` | 安全复核扫描汇总收口（计数校正 + 建议处置顺序 + 方法与边界声明） |
| 第五十批 | `e61bb3508` | R-164：`local:` 协议按设计提供全盘文件读取（第三条任意读通道，未改） |
| 第四十九批 | `6ae3ae161` | R-163 的两项无口径遍历修复（sessionId 净化 + pattern 片段拒绝） |
| 第四十八批 | `06323d8d3` | 把 26 个被标记的 IPC 处理器全部读完并分类（覆盖度 92 → 26 全读） |
| 第四十七批 | `8a3aa2fde` | R-163 升级为系统性问题：9 个 IPC 处理器无路径/URL 校验（M9-27 已有可复用边界，属漏加） |
| 第四十六批 | `d5480f740` | R-163 / D-SEC-6：两个 IPC 处理器缺路径与 URL 校验（任意文件读/写 + SSRF，未改） |
| 第四十五批 | `eb6864fce` | R-158 选项①：mock API 开关让构建期值生效（.env.beta 的 MOCK_API=false 不再失效） |
| 第四十四批 | `9a0368720` | 补完 unzip/curl 两处调用点（新登记 R-162）并产出安全复核扫描汇总 |
| 第四十三批 | `fbe6a2bce` | R-160 / R-161 / D-SEC-5：主进程 IPC 的外部程序与 shell 调用缺输入校验（未改） |
| 第四十二批 | `562cca109` | 补全 iframe 沙箱清单：5 处无 sandbox（含 local:// 本地内容），姿态不一致 |
| 第四十一批 | `c3cac84aa` | R-159 / D-SEC-4：原型预览 iframe 沙箱同时开 allow-same-origin + allow-scripts（未改） |
| 第四十批 | `f6d3d921f` | DECISIONS_PENDING 更新最小答复集（10 条，四组）与头部信息，并消除重复的 E 节 |
| 第三十九批 | `e7f859ee7` | R-158 同类问题全量排查：20 个注入键中仅 MOCK_API 一处不一致 |
| 第三十八批 | `e3d9a381c` | R-158 / D-SEC-3：桌面端 mock API 开关读错来源，正式包可能返回假数据（未改） |
| 第三十七批 | `27b0bdc4a` | D-SEC-2 前置证据：渲染进程取数路径已具备带 Basic 的能力（只读） |
| 第三十六批 | `23893afad` | R-157 / D-SEC-2：桌面端 per-launch 随机密码没有接到鉴权上（未改，待裁决） |
| 第三十五批 | `75b0fcfa1` | M10-D-8 终端面板只读可行性 spike（技术半已澄清，安全前置未满足） |
| 第三十四批 | `e537842aa` | 补跑 adapter 关联套件（13 pass / 1 skip / 0 fail，skip 为 DSH 依赖不算通过） |
| 第三十三批 | `67a3deab1` | app 全量复跑刷新口径（2044 pass / 278 fail / 3 errors，失败数与基线一致） |
| 第三十二批 | `9efe23ffa` | 近几批修复后的分项复跑证据（TEST_MATRIX §37 + PROGRESS 口径更新） |
| 第三十一批 | `6434ce449` | M10-J-2 记录 soak 结束后的三项待办（清洗判据、修监控脚本的 dsh_pid、清理与 DMG） |
| 第三十批 | `c534846ef` | soak 判据前置清洗脚本（剔除 1121K 假峰值行，实测 ratio 2.047 → 1.222） |
| 第二十九批 | `8d4025461` | Electron 安全开关扫描：两个 BrowserWindow webSecurity:false + webviewTag:true（R-156，并入 D-SEC-1） |
| 第二十八批 | `b6db4ef99` | 登记 R-155 / D-SEC-1：桌面主窗口会话级 ACAO:* 与 token 注入范围（未改，待裁决） |
| 第二十七批 | `8ab6eebf0` | 桌面预览服务器 ACAO:* 可让任意网站读取 /history/**（R-154） |
| 第二十六批 | `b9f93b640` | legacy instance 栈 CORS origin 子串匹配可被绕过（可跨域读取本机会话数据，R-150） |
| 第二十五批 | `7da13cf0d` | R-151 最小缓解：计划列表上界丢弃改为显式回报（选项③） |
| 第二十四批 | `00435546f` | 缺失 revision/index 的帧不得被误去重（D-AT05-1，R-152 关闭） |
| 第二十三批 | `509e09834` | M10-0-6 补做：make 页会话加载失败可见（AT-18 升为达成） |
| 第二十二批 | `334e3ccb4` | m10/README.md 增加导航（6 个入口）与批次结构说明 |
| 第二十一批 | `72b5c8e0a` | G1 阶段报告（逐项完成情况 / 测试命令与结果 / 判据核对 / 风险 / 下一步） |
| 第二十批 | `57ba8432b` | 硬约束合规自查（可复查证据） |
| 第十九批 | `413abfbd4` | 四向核对新增提交索引完整性检查（共 10 类），并修正索引口径 |
| 第十八批 | `3212a97ab` | 四向核对新增断链与孤儿报告检查，并补 README 预案索引 |
| 第十七批 | `459c034e8` | soak 判据管线预演与采样频率结论 |
| 第十六批 | `bf0b6b49b` | 核验 soak 判据脚本的三个前提并固化结论命令 |
| 第十五批 | `13d932d32` | M10-J-1 的 DMG 重试方案（soak 后执行，含产物现状与兜底命令） |
| 第十四批 | `d484e0512` | 账本四向核对加入 CI 门禁，并新增 AT 汇总计数一致性检查 |
| 第十三批 | `b254b952e` | 四向核对扩展到风险登记与测试数字漂移，并修复一处真实漂移 |
| 第十二批 | `278e87ccf` | 补登任务书 §16 决策点 D1–D11 的执行记录，并扩展四向核对脚本 |
| 第十一批 | `3e362c254` | 四向核对脚本与 M10-E…M10-H 未执行登记（消除 11 条静默漏登） |
| 第十批 | `07ab9fbeb` | M10-E…M10-H 多 Agent 工作台落地路线预案（G3 之后，未实施） |
| 第九批 | `3a373a88d` | M10-B-2 升级实施计划草案（14 个调用点盘到 file:line，未实施） |
| 第八批 | `68cb16fb6` | DoD 状态追踪、发布清单条目级重签与能力映射补充 |
| 第七批 | `586cd849f` | 启动 M10-J-2 的 8 小时 soak 并汇总待裁决决策点 |
| 第六批 | `036b42c11` | CORS 补头、preset 漂移接线、SDK 重新生成与 AT-05/AT-08 覆盖 |
| 第五批 | `ab3331b4b` | 能力对齐（M10-C 非去重条目）、重迁入口与服务端 Last-Event-ID |
| 第四批 | `6b8abcc5d` | M10-D 剩余条目、M10-J-2 分项复测与迁移重启缺陷修复 |
| 第三批 | `b91651632` | UI 可达性补齐（M10-D 部分）与证据可信度整改（M10-J-4/J-5/J-6） |
| 第二批 | `f64ae0e70` | 可靠性与安全补强（M10-A-1…A-10、M10-I-2/I-3） |
| 第一批 | `3c0271eca` | 合入前 P0 复核与已失效能力修复（M10-0-1…0-8、M10-I-1、M10-B-1） |
