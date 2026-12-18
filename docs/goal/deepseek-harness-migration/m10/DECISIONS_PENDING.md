# M10 待裁决决策点汇总（截至 2026-12-18，第六批提交 `036b42c11`）

> 目的：把六批以来累积的决策点集中到一处，**按阻塞程度排序**，便于一次性答复。
> 纪律：未获答复前按任务书 §16「建议」执行并记录；**新决策点不静默改口径**（见各批报告）。
> 每条给出：选项、建议、**阻塞了什么**、证据位置。

## A. 阻塞级（不答复则后续阶段无法启动）

| 编号 | 决策 | 选项 | 建议 | 阻塞 | 证据 |
| --- | --- | --- | --- | --- | --- |
| **D-12** | DSH 0.3 在**每个会话创建/恢复时挂载 agent preset**，OctoAgent 主会话会被 `octo-agent-persona`（`complete:true`，整段替换 system prompt）与 `octo-agent-tools`（工具掩码）改写；且 preset 异步注册 → **首条 prompt 可能 `agent-preset/not-found`** | ① 主会话直通 preset（无 persona/无 tools）+ 注册完成前不放行首条 prompt；② 不挂 registry（放弃 `agent_preset` 委派，与 D2 冲突）；③ 接受默认 preset 作用于主会话 | **①** | **M10-B-2…B-6（升级）、G3、M10-C-1、M10-C-4、M10-E…H** | `m10/M10-B-1.md` §4 N1；`m10/M10-B_decisions.md`；**实施计划草案 `m10/M10-B-2_plan.md`（14 个调用点已盘到 file:line）** |

## B. 影响 G1（底座合入评估）

| 编号 | 决策 | 选项 | 建议 | 影响 | 证据 |
| --- | --- | --- | --- | --- | --- |
| D17 | `test/server` 余 **5 条 UI fallback** 失败：fork 已把 Cloudflare 代理注释掉改 503（baseline/HEAD/dev 三方一致），测试仍断言旧代理 | ① 更新测试为 503 语义（不降断言）；② 恢复代理 | **①**（产品口径确认后） | G1 的「主线回归」清洁度 | `m10/M10-J-4.md` |
| D-CORS-1 | legacy Hono 栈的实例静态白名单**不参与预检**（根 `CorsMiddleware` 短路并回显任意头），与 Effect 栈的 deny-by-default 不一致 | ① 让根中间件尊重实例白名单；② 统一两栈预检实现 | **②** | 跨源浏览器客户端的 CORS 语义一致性 | `m10/M10-CORS.md` |
| R-153 | `UI_PARITY.md` **实机验收环境 BLOCKED**（无 GUI / 无浏览器自动化） | ① 提供具备 GUI 的环境或人工走查；② 接受「静态 + 自动化」证据 | 需用户决定是否接受 ② | G1 的「`UI_PARITY.md` 无 P0 回归」 | `UI_PARITY.md` 末节 |

## C. 影响后续阶段（不阻塞当前批次）

| 编号 | 决策 | 选项 | 建议 | 阻塞 | 证据 |
| --- | --- | --- | --- | --- | --- |
| D-C1-1 | M10-C-1（挂 `session-stats` / `turn-outline` / `log-export` / `workspace-changes`）是否推迟到 G3 之后 | ① 推迟；② 现在做（与升级 profile 改动撞同一批行） | **①** | `session.summarize` / `session.diff` 仍为 unsupported / overlay-empty | `m10/M10-C-1.md` |
| D-C3-1 | MCP OAuth 是否接线（产品侧已有 route + CLI `mcp auth`，app 无 UI） | ① 接线（含 app UI）；② 不接线 | 待裁决 | 能力可达性 | `m10/M10-C-3_C-6.md` |
| D-C3-2 | cwd 切换是否接线（DSH `set()` 不校验工作区边界、不改权限预设） | ① 接线并补边界校验；② 不接线 | **②**（安全口径） | 委派子会话的工作区语义 | 同上 |
| D-C3-3 | 会话搜索是否接线（base `openAt: never` 关闭内容搜索 + 权限口径未定） | ① 接线；② 明确不做 | **②** | — | 同上 |
| D-C6-1 | `/capabilities` 的 `exposed`（产品已开放）维度：宿主声明哪些能力算已开放 | 需产品口径 | 先声明再消费 | app 若改读能力端点（R-144） | 同上 |
| D-AT08-1 | `plans` 1000 上界与 AT-08 冲突（>10000 或游标不前进时「继续加载」永远到不了第 1001 条且 UI 无提示） | ① 上界改为作用于**已加载窗口**；② 与分页上限对齐（10000）；③ 丢弃时显式回报截断 | **① 或 ③** | AT-08 完全达成 | `m10/M10-AT-05_AT-08.md` |
| D-AT05-1 | `events.ts` 对缺失 `revision`/`index` 兜底 `0`，可能致**误去重丢帧** | ① 透传 `undefined`（缺失即不去重）；② 保持 | **①** | 重复 chunk 去重的安全性 | 同上 |
| D-DRIFT-1 | preset 漂移观测的 app 入口 | ① settings 新增「运行时诊断」节；② 不做 | **①**（只读诊断，对应 R-44） | 漂移可见性 | `m10/M10-C-3-drift.md` |
| D-R137-1 | 重迁 `--force` 有损（回滚删除迁移后在 DSH 跑过的轮次）/ 备份保留策略 / 运行中应用互斥 / 设置页入口 | 逐项 | 保留备份 + 强制「应用关闭后运行」提示 | 旧迁移会话的修复体验 | `m10/M10-migrate-remigrate.md` |
| D12 | 终端面板是否提前接通（实测显示 in-tree `/pty` 已挂载、前端就位，**可能不依赖 G3**） | ① 接通；② 继续按闸门推迟；③ 删除死代码 | **①**（不删自有产品面） | 终端可用性 | `m10/M10-D-6_D-8_D-10.md` |
| D13 | `read-model.ts:417 listProjections` 是否删除（唯一调用方是测试断言） | ① 保留待 M10-C-3 接线；② 测试内改查表后删除 | **①** | 死代码清理彻底性 | 同上 |
| D14 | 定时会话识别去标题前缀（需改 `src/schedule/worker.ts`，且会改变既有断言） | ① 事件载荷补 sessionID；② 保持前缀 | **①**（后续） | 侧栏分区准确性 | 同上 |
| D15 | 15 个非中英 locale 的 `task.*` 翻译 | ① 补翻译；② 明确「非中英回落中文」 | **②**（先明确口径） | i18n 完整性 | `m10/M10-D-1_D-2_D-4.md` |
| D16 | 任务文案两份真相（`context/agent-task.ts` 硬编码 vs 组件 key 映射）是否统一 | ① 统一到 i18n；② 保持 | **①** | 维护成本 | 同上 |
| D-I4-1 | `perf-log.ts` / `util/perf.ts` 遥测默认值（dev 改为生产默认开） | ① 生产默认关（保留本分支 opt-in）；② 采纳 dev | **①** | dev 集成 | `m10/M10-I-4_M10-I-5.md` |
| D-I4-2 | `sync.tsx` 合并策略（dev 内联乐观更新 vs 本分支纯函数 + M10-0-6） | ① 以 dev 性能写法为准 + 保留 `metaError`/`sessionLoadError`；② 保留本分支 | **①**（单一实现，禁止两套并存） | dev 集成 | 同上 |
| D-I4-4 | `instance-store.ts` 的 dev 改动依赖本分支已删除的 `event-replay`（R-71）与不存在的 `util/perf` | ① 只移植 `reason` + 触发来源语义；② 恢复 `event-replay` | **①** | dev 集成 | 同上 |
| D-I5-1 | 是否引入 model-status（62 个 dev 独有文件，默认 `enabled:true`、**每 60s 外发探测**） | ① 引入并把采集点迁到 DSH `runtime/model-bridge.ts`；② 不引入 | **先裁决再动**（隐私/成本） | 模型状态能力 | 同上 |
| D-I5-2 | `dialog-memory.tsx` 是否移植 | ① 核对 API 语义后移植；② 不移植 | **① 的前置是语义核对** | Memory 弹窗 | 同上 |
| D-20 / D-21 / D-22 / D-23 | 动作函数返回契约 `{ok, plan, reason?}`（已改）/ `plans` 1000 上界（已加）/ `ok:false` 只提示不 replay（已采用）/ 事件流提示落点 toast（已采用） | 已实现，待确认 | — | 需确认无外部消费方 | `m10/M10-D-3_D-5_D-7.md`、`M10-D-9.md` |

## D. 最小答复集（若只想回几条）

1. **D-12**（升级方案）——不答复则 M10-B/C-4/E…H 全部停摆；
2. **D17**（UI fallback 503 口径）——决定 `test/server` 能否全绿；
3. **D-CORS-1**（两栈预检口径）——决定跨源浏览器行为；
4. **R-153**（是否接受「静态 + 自动化」的 UI_PARITY 证据）——决定 G1 能否收口；
5. **D-AT08-1**（`plans` 上界）——决定 AT-08 能否达成。

## E. 本轮（第七批）状态

- **M10-J-2 的 8 小时 soak 已启动**（`measure-runtime.ts --soak-minutes 480` + `soak-monitor.sh sample`，产物 `/tmp/soak-m10-r7*`）；
  期间**不跑其他重负载**（避免污染内存曲线）。2 分钟冒烟已验证驱动可用（2211 turn / 0 失败 / 14 重启 / 峰值 RSS 574 MB）。
- 上述决策点**均未实现**，仅登记。
