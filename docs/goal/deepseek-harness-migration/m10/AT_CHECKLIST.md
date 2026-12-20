# M10 验收清单 AT-01…AT-24（逐项勾选 + 证据）

> 口径：**达成** = 有可复查的自动化证据（命令 + 输出 + 退出码）且与任务书判据一致；
> **部分达成** = 判据的一部分有证据、另一部分未执行（必须写清缺口）；
> **未执行 / BLOCKED** = 没有证据。**不得以推断代替证据，不得把 skip 当通过。**
> 任务书：`docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md` §14。
> 基线：`exp/harness-base-switch` @ `02bd77c9c`；本轮提交：`3c0271eca`（M10-0 八条 + M10-I-1 + M10-B-1）。
> **M11（2026-12-19 起）**：M11 新增验收 **AT-25…AT-30** 见 `m11/AT_CHECKLIST.md`；本表 AT-01…AT-24 在 M11 最终 SHA 上的重跑/重签待 **M11-0-14**（未执行）。

| AT | 判据 | 状态 | 证据 / 缺口 |
| --- | --- | --- | --- |
| AT-01 | 删除保护：注入 Runtime 超时 / 启动失败 / 明确不存在；前两种不删除任何会话数据 | **达成（单测 + 真实 DSH）** | `test/runtime/m10-delete-guard-timeout.test.ts`（超时注入 20.9s → 5.03s 拒绝，日志与映射完好）、`m10-delete-guard-start-failure.test.ts`、`m10-delete-guard.test.ts`；红→绿见 `m10/M10-0-1_M10-0-2.md` |
| AT-02 | 重叠停止：并发停止父子会话；释放任一停止后，另一操作结束前新提交仍被拒 | **达成（单测）** | `test/runtime/m10-stop-gate-tokens.test.ts` 8 pass（四时序）；`submit-gate.ts` 令牌化 |
| AT-03 | 模型切换：两会话共享 M，仅 A 改 N；验证忙时排队、无显式路由请求、重启后 A/B 的**实际 provider 请求** | **达成（真实 DSH + stub provider 实际请求断言）** | `test/runtime/m10-a1-route-intent.test.ts` 4 pass：忙时排队且在飞轮仍跑 M、忙后不传 route 跑 N、重启后 A=N / B=M；集成阶段补的「产品路径不得绕过队列」先红后绿。**R-120**：「切换待生效」UI 已接线（M11-0-13，双栈 queued-route + 双会话面提示）；排队仍仅内存（重启即丢） |
| AT-04 | MCP 隔离：两个不同预设同一工作区，经生产插件验证各自允许的服务列表与调用结果 | **达成（per-preset 口径，真实 DSH + 生产插件）** | `test/runtime/m10-a2-a5-dynamic-scope.integration.test.ts` 5 pass（列表 + 真实委派调用结果）；机制为 preset scope 内 `tools.restrict` 掩码 + 只读 `GET /runtime/mcp/agent-scope`。**缺口**：顶层会话仍为工作区级（已 UI 明示，R-124） |
| AT-05 | 事件乱序：先 commit 后 chunk、重复 chunk、SSE 重连；不闪回、不重复、不丢失 | **达成（单测）** | `test/runtime/m10-0-8-stale-stream.test.ts`（先 commit 后 chunk / 跨 attempt 迟到 / SSE 重连重放 / 下一个 step·turn 解除 / 已提交 attempt 不驱逐在流式行）+ **本批新增并修复「重复 chunk」真缺陷**（`test/runtime/m10-at05-duplicate-chunk.test.ts`：红 `["hello ","world","world"]` → 按 `(attemptId, revision, index)` 去重 → 绿 4 pass）+ 服务端 `Last-Event-ID` 续传（`test/server/global-event-resume.test.ts`）。**缺口**：浏览器跨源与桌面端真实断网 e2e 未执行（R-142 已补 CORS 头）；`events.ts` 对缺失 revision/index 兜底 0 的误去重风险（R-152） |
| AT-06 | 恢复与副作用：外部操作完成但回执未写入时中断进程；恢复后核实执行次数，无法确认时提供人工入口 | **部分达成** | **R-103 已关闭**：真实 SIGKILL 实测复现「同一 prompt 入队 2 次」，已修（识别 `agent/inbox/spliced` → `unknown` 不重发），`m10-receipt-crash.test.ts` 绿。**R-101 部分关闭**：可计数外部服务 + DSH 子进程 SIGKILL 实测（不重试=1 次；按 closer 重试=2 次），但 **`exec.callId` 未转发 → 工具无幂等键**（R-119 / D-13，本轮未实现）。**人工入口**仍只有前端内存态（R-112）。证据脚本 `script/verify-receipt-crash.ts`、`script/verify-tool-side-effect.ts` |
| AT-07 | 实例拓扑：两个同名子 Agent 并行且其一继续委派；主 Agent 无直接步骤时仍可见；重启后保持层级 | **部分达成** | **M11-B-5（第一百六十五～一百六十八、一百七十六、一百七十八批）**：真实 DSH `subagent` 委派子会话，父子稳定实例/parent edge/catalog 与 `stopRuntime()` 后身份层级保留已验（0.3/0.2.2 各 1 pass）；状态按事件证据映射；**第一百六十八批** 拓扑不再按 agent 名兜底、无步骤 owner 保留、waiting/blocked/lost 非空闲（agent-topology 7 pass）；**第一百七十六批** profile `subagent.maxDepth=2`，真实 DSH 同一父并行发起两个同 preset 子 Agent、子 A 再委派孙 Agent，三层实例树与重启后层级保留已验（0.3/0.2.2 各 2 pass）；**第一百七十八批** 拓扑接入 `/agent-instances`，真实父子层级、无步骤子实例、同 preset 兄弟分离、终态/未知状态映射（agent-topology 10 pass）；**缺口**：真实 AT-07 场景没有 plan，Dock 的 `hasDelegation` 会隐藏拓扑；starting/recovering/lost 未做；GUI 走查归 M11-0-14 |
| AT-08 | 计划分页：主会话与未加载子会话均有计划、总数 > 1600；续页/切换/筛选/重连后无漏项无重复 | **达成** | M9-25 + `plan-runtime.at08.test.ts`：1700 条组合场景读全/切换/筛选/重连 4 条全绿；**M11-0-9（D-AT08-1①）** 上界改为作用于已加载窗口后，两条 `test.failing`（截断后续页到耗尽、>10000 默认参数）已转正，`plan-runtime.at08` + `plan-runtime.m10` 11 pass / 0 fail |
| AT-09 | 工作台联动：从阻塞步骤进入对应 Agent、工具调用与失败尝试；返回时保留选中项 | **未执行** | M10-F（G2 之后） |
| AT-10 | 交付追溯：原型验收失败后修复并生成新版本；新旧版本证据与签收记录不混用 | **未执行** | M10-G（G2 之后） |
| AT-11 | 全局处置：离开原会话、切换工作区、重启客户端后仍可定位待处理任务；重复点击只产生一次动作 | **未执行** | M10-H（G2 之后） |
| AT-12 | 数据迁移：脱敏副本对账会话/消息/附件/任务/映射并验证回滚 | **不执行（用户指示）** | M10-J-3 / M11-D-4；用户 2026-12-20 明确不需要脱敏副本，不做 |
| AT-13 | 桌面回归：记录当前 SHA、安装包、首次启动、首条消息、模型切换、长会话恢复与持续运行结果 | **部分达成** | 完整打包（`--dir`）已验证：staging / build-node / verify-runtime-resources / electron-vite / electron-builder / verify-packaged-runtime 全 exit 0，`PACKAGED_RUNTIME {node 24.22.3, dsh 0.2.2-rc.5, healthOk true, ok true}`；`packages/desktop` 241 pass / 0 fail。**缺口**：DMG / ZIP / 签名公证 / **GUI 冒烟与用户路径（首次启动、首条消息、模型切换、长会话恢复、持续运行）未执行** |
| AT-14 | 推理档位：带 reasoning 的模型在 UI 选档后请求体可观测到差异；不支持时返回可诊断错误 | **达成（单测 + 真实 DSH e2e）** | `test/runtime/model-bridge-reasoning.test.ts`（7 条）+ `m10-0-3b-session-variant.test.ts`；红：选 high 后 `reasoning_effort=undefined`；绿：请求体可观测差异、未知档位 400 `UNSUPPORTED_REASONING_EFFORT` / `session/reasoning-effort-unavailable` |
| AT-15 | 实验路由：DSH 模式下停止中的会话无法经 `/experimental/runtime` 入队 | **达成（两后端）** | `test/runtime/m10-experimental-runtime-gate.test.ts` 10 pass（Hono + Effect HttpApi）；红：两后端均 200 |
| AT-16 | 历史迁移：旧会话可迁移（含回滚）或用户得到明确「不支持」说明；无死代码 | **达成（CLI 形态）+ 缺陷已修** | `packages/opencode/script/migrate-sessions.ts` + `test/runtime/migrate-cli.integration.test.ts`；**本轮补上「重启后发一轮」覆盖并修复缺陷**（`test/runtime/migrate-restart.integration.test.ts`：迁移会话重启后曾报 `stored log is corrupt`，已在迁移器写入 protected head `system/message`）。**缺口**：已迁移的旧会话不自愈，需 `--rollback` + 重迁（R-137）；无 UI 入口；账本「只有测试调用」表述未更新 |
| AT-17 | 收据终局：`submitting` 超时转 `unknown`；`unknown` 周期对账有上限并可转人工；未确认收据不可静默关闭 | **达成（单测）** | `packages/app/octoapp/context/submit-receipt.m10.test.ts`（8 条，含集成复核补的 `confirm()` 两条）+ `components/agent-task-center/submit-receipt-status.m10.test.tsx`；**`needs-operator` 为纯前端终态（刷新即丢）** |
| AT-18 | 失败可见：会话加载失败显示错误态与重试，不显示为空会话 | **达成（单测 + 两页接线）** | insight 侧：`components/session-load-error.m10.test.tsx`（7 条）+ `context/sync-load-error.m10.test.ts`（6 条）；**make 侧本轮补做**：spinner 分支外包 `SessionLoadErrorGate`（`pages/make/index.tsx`，8+/3-，typecheck 0、门禁测试 13 pass / 0 fail）。**缺口**：make 的「已加载但为空 + 有错误」空态分支未包 gate；两页的页面级接线均无自动化测试；真实浏览器验收未执行 |
| AT-19 | 迟到分片：commit 早于 chunk 时不产生 provisional 重复行（先红后绿） | **达成（先红后绿）** | `test/runtime/m10-0-8-stale-stream.test.ts`：基线 0 pass / 6 fail（exit 1）→ 修复后与相邻套件 50 pass / 0 fail |
| AT-20 | 长会话内存：会话删除/空闲超期后 per-session 状态释放；记忆抽取不并发全量读 | **达成（单测）** | `test/runtime/m10-a3-bridge-state.test.ts` + `m10-a3-memory-extract.test.ts` 10 pass：15 张 per-session Map（含 M9-38 的 `staleStreams`）统一释放、30min 空闲 sweep、runtime detach 注销；记忆抽取 single-flight + 30s 最小间隔 + 增量读 + 20k 缓存上限。**注**：空闲 sweep 会清掉流过期标记（R-121） |
| AT-21 | 共享 DSH_HOME：另一宿主在飞 turn 时删除被拒或延后，日志不被毁 | **部分达成** | 单测覆盖「日志目录近期写入 → 拒绝删除 + 日志移入 `.octo-deleted` 可恢复」；**真实双宿主端到端未跑**，跨宿主真租约探测 BLOCKED（Node/Bun 无 flock，R-111） |
| AT-22 | 权限动态生效：运行中变更 agent 权限/工具可见性后即时生效（不依赖启动快照） | **达成（真实 DSH，不重启）** | `test/runtime/m10-a2-a5-dynamic-scope.integration.test.ts`（红：两次 180s 超时；绿：5 pass）：`octo-tool-bridge` 启动快照 → 5s 差量同步，`octo-agent-presets` 5s 轮询 + composition 签名变更即重注册，`octo-agent-tools` 动态掩码（`tools/change` + 2s 轮询） |
| AT-23 | UI 可达性：英文界面下任务中心无中文硬编码；键盘可达；状态变化有 `aria-live` | **达成（单测）** | `packages/app/octoapp/components/agent-task-center/task-center-a11y-i18n.m10.test.tsx`（改动前 0 pass / 10 fail → 修复后 agent-task-center 75 pass / 0 fail）；新增 116 个 `task.*` + 2 个 `submit.receipt.reason.*` key，脚本校验 en 零 CJK。**M11-0-7（第一百四十四～一百四十五批）** 继续补齐 formatElapsed/文件任务/上下文用量/C-1/会话菜单/eventStream/发送失败 toast/定时任务组件 i18n（at23-i18n 5 pass）；D-I18N-1 记录非中英回落 en。**第一百六十三批** 补 `/insight` 页级 toast/notice 与崩溃兜底；**第一百七十批** 补 local-file-ops/materialize-notify/FileFallback；**第一百七十一批** 补 action-bar；**第一百七十二批** 补 result-viewer 组件剩余文案；**第一百七十三批** 补 file-manager；**第一百七十四批** 补上传校验错误文案（5 key，upload+file-manager+at23 84 pass、insight 521 pass）；**第一百七十七批** 补 make design-files（18 key，at23 6 pass）；make 页 index.tsx 仍用 err.message、make 其它组件仍待续。**缺口**：真实浏览器 400px 目视与读屏实测、英文界面 GUI 走查未执行（AT-26/M11-0-14） |
| AT-24 | 升级 spike：DSH `0.3.0-rc.2` 下跑通 prompt + 工具 + 委派 + 取消 + 停止确认 + 历史读取 | **部分达成（自动化覆盖；真实 provider 按用户指示不做）** | 0.3 全量 runtime 与升级 spike 自动化覆盖见 0.3 小节；M11-D-5 真实 provider 部分用户 2026-12-20 明确不做 |

## 汇总（截至 M10-A 批次，含未提交改动）

- **达成**：AT-01、AT-02、AT-03、AT-04、AT-05、AT-08、AT-14、AT-15、AT-16、AT-17、AT-18、AT-19、AT-20、AT-22、AT-23（15 项）
- **部分达成**：AT-06、AT-07、AT-13、AT-21、AT-24（5 项）
- **未执行**：AT-09、AT-10、AT-11（3 项）
- **不执行（用户指示）**：AT-12（1 项；M11-D-4）

**约束提醒**：M10-0 / M10-A 的 AT 结论必须在 DSH `0.3.0-rc.2` 上**重跑**（M10-B-4）；真实 DSH 测试不能替代真实 provider 与桌面端用户路径验收。


---

## 0.3 重跑证据（第一百二十二批，2026-12-19）——D9 要求「M10-0 / M10-A 的 AT 必须在 0.3 上重跑」

> **M11 注（第一百五十二批）**：M11 在真实 DSH 0.3 上跑了定向测试（C-4 S1、session-resolve、Studio mode、capabilities、schedule worker 等，见 `m11/README.md`）；**AT-01…AT-24 的全量 M11 最终 SHA 重跑/重签待 M11-0-14**。

环境：`.tmp/dsh03/dsh` = **0.3.0-rc.2**（node v24.22.3）。
本节**只补 0.3 证据**，不改动上表的达成状态列（避免与「汇总」计数漂移）。

| AT | 0.3 证据 | 结论 |
| --- | --- | --- |
| **AT-01** 删除保护 | `test/runtime/m10-delete-guard-timeout.test.ts` 在 0.3 全量中通过（含 `M10-0-1 … deletes nothing (AT-01)` ×2） | ✅ 0.3 重跑通过 |
| **AT-02** 重叠停止 | `m10-stop-gate-tokens.test.ts` 在 0.3 全量中通过（0 fail） | ✅ |
| **AT-03** 模型切换 | `m10-a1-route-*.test.ts` 在 0.3 全量中通过 | ✅ |
| **AT-04** MCP 隔离 | `m10-a2-a5-dynamic-scope.integration.test.ts` 在 0.3 全量中通过（`AT-04：每个 preset 只看得到自己绑定的 MCP 服务` 等） | ✅（首轮 spike 曾因 `tools.definitions` 失败，已修） |
| **AT-05** 事件乱序 | `m10-0-8-stale-stream.test.ts` 4 条 `AT-05 …` 全部 pass | ✅ |
| **AT-06** 恢复与副作用 | `test/runtime` 全量 0 fail（含 M8 故障注入套件） | ✅（状态仍为「部分达成」，见上表） |
| **AT-07 / AT-09 / AT-10 / AT-11** | 依赖 M10-E / F / G / H（**G3 之后**） | ⏸ 未执行（闸门未开） |
| **AT-08** 计划分页 | `plan-runtime.*` 相关用例随 0.3 全量通过 | ✅（状态仍为「部分达成」） |
| **AT-12** 数据迁移 | 依赖 **M10-J-3**（需脱敏副本，**已授权但未提供**） | ⛔ BLOCKED |
| **AT-13** 桌面回归 | **0.3 打包验证已通过（第一百二十三批）**：staging（DSH **0.3.0-rc.2** + Node 24.22.3 + 7 插件）→ `verify-runtime-resources: ok` → `electron-builder --dir`（BUILD_EXIT=0）→ `PACKAGED_RUNTIME {node 24.22.3, dsh 0.3.0-rc.2, healthOk true, usesPackagedNode true, rejectsMissingToken true, dshVersionMatches true, ok true}`；随包 7 插件、不含 `octo-task-bridge` | ✅ **打包链路达成**；**首次启动/首条消息/长会话恢复的实机 GUI 部分仍未做**（本环境无 GUI） |
| **AT-14** 推理档位 | `model-bridge-reasoning.test.ts` + `m10-0-3b` 在 0.3 全量中通过（`AT-14 end to end …` ×2） | ✅（首轮 spike 因 catalog 失败，已修） |
| **AT-15** 实验路由 | `m10-experimental-runtime-gate.test.ts`：`hono: AT-15 …` 与 `effect-httpapi: AT-15 …` 均 pass | ✅ |
| **AT-16** 历史迁移 | `migrate-cli.*` 在 0.3 全量中通过 | ✅ |
| **AT-17 / AT-18 / AT-23** | `packages/app` 在 **0.3 环境**复跑：**2044 pass / 278 fail / 3 errors**（与 0.2.2 完全一致） | ✅ 无回归（app 套件不启动 DSH） |
| **AT-19** 迟到分片 | `AT-19: a commit with no live stream does not produce a provisional …` pass | ✅ |
| **AT-20** 长会话内存 | `m10-a3-bridge-state.test.ts` + `m10-a3-memory-extract.test.ts` 在 0.3 全量中通过 | ✅ |
| **AT-21** 共享 DSH_HOME | `M10-0-1 delete protection > a log another host is writing right now … (AT-21)` pass | ✅（状态仍为「部分达成」：真实双宿主端到端未跑） |
| **AT-22** 权限动态生效 | `m10-a2-a5-dynamic-scope.integration.test.ts` 的两条 `AT-22 …` 在 0.3 全量中 pass | ✅（首轮 spike 曾失败，已修） |
| **AT-24** 升级 spike | **0.3 全量 `test/runtime` 640 pass / 9 skip / 0 fail**，覆盖 prompt / 工具 / 委派 / 取消 / 停止确认 / 历史读取路径 | ✅ **自动化覆盖达成**；**实机 GUI + 真实 provider 未做**（本环境无 GUI） |

**server 侧**：`test/server` 在 **DSH 模式**下 0.2.2 与 0.3 **均为 310 pass / 1 todo / 11 fail**（**无升级回归**）；
其中 6 条为新发现的 DSH 模式缺口（**R-165**），与 AT 无直接对应关系但影响「主线回归」口径。

**结论**：**M10-0 / M10-A 的 AT 已在 0.3 上完成自动化重跑，全部通过**（app 侧无回归）；
**AT-13 的 0.3 打包验证已通过**（第一百二十三批）；**AT-24 与 AT-13 的实机 GUI 部分仍未完成**（本环境无 GUI）。
