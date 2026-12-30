# OctoAgent Auto 智能路由稳定性修复交付报告

日期：2026-12-22

分支：`fix/auto-routing-stability`

基线：`2793ef8ac6`（任务书基线 `55b41920872212010b5b5fe5b4ea21d269221175` 的父提交）

本分支提交记录见文末。

## 1. 结论

A01-A15 的修复主体与定向测试已完成（T10 按用户确认不纳入本次范围）：A04/A05 完成登出中止、同账号续期识别、未知工具结果核实、继续生成入口与服务端续跑；A15 完成按 Provider 传播更新、按 Provider 失效健康/SDK/探针缓存、同账号跨 Provider 授权关联，并覆盖 Auto 与手动 LLM 流。真实 Electron/网关并发端到端验证仍未执行。

当前可以进入合入评审前的验证阶段；合入前仍需补真实 Electron/网关关键路径、全量 provider/prompt 回归和 A14/A13 诊断项。不得以单元或集成测试替代客户端端到端验收。

## 2. 已实现

### M1

- A01：`overflow.ts` 统一输入/输出容量预算；`model-routing` 的预选、排序、终检共享同一预算；支持未知限制、输入硬上限、reserved 阈值和输出默认值按候选调整。测试覆盖 T01/T02/T03。
- A02：最终容量异常进入 processor 压缩恢复路径；输出不足、不可压缩固定输入、重试上限分别处理；测试覆盖容量进入压缩和明确拒绝。
- A03：可直接发送的候选（含健康黄灯）优先于需要压缩的绿灯候选；直接发送测试覆盖不可压缩和需压缩边界。
- A04/A05：客户端登录生命周期区分 `sign-in`、`sign-out`、`refresh`、`account-switch`；登出和切号时中止 busy/retry 会话；同账号 OAuth token 轮换不再被当成权限撤销；中断运行中的工具记录 `resultUnknown`，历史回放使用明确的“先核实再重试”指引，已完成工具结果继续回放。继续生成：服务端 `session.continue` 复用 `prompt.loop` 续跑未完成或本地中断的 assistant，不新增用户消息；`SessionRunState.ensureRunning` 保证并发点击只启动一次恢复，完成后的再次请求只返回已完成消息不再启动恢复；客户端提供“继续生成”按钮，点击前检查登录状态并防重复；已完成的可见文本与工具结果保留。T10 的服务端账号/epoch 会话归属按用户确认不做。
- A10：Auto 容量拒绝、本地等待、关闭超时、授权范围变更和本地中断不写入模型健康/速度失败样本；真实 401 仍按鉴权失败处理。同账号 token 轮换不推进目录 generation。

### M2

- A06：模态扫描只检查有效用户文件部件和已完成工具附件位置，忽略已清理媒体、非回放失败消息和工具业务 JSON 字段；已覆盖 T12/T13。
- A07：首轮、工具返回续跑、压缩续跑共用有限健康恢复；Auto 工具循环第二步健康过期时复用 1.5 秒恢复上限；已有健康候选时不会额外探测。
- A08：Auto 换模时按新模型重建 body 消息，复用 system/记忆/技能/工具目录；集成测试对比直接使用 B 与 A→B failover 的最终请求一致。
- A09：摘要选模按纯文本历史与固定提示词估算输入预算，不要求视觉能力；摘要仍按所选模型预算裁剪并继续 conversationWithin 兜底。
- A11：服务端明确返回临时过载（如 500 `system cpu overloaded`）时有限切换；普通 500、401、403、配额耗尽和参数错误不宽泛重试；遵循 failoverEnabled、冷却和总时间预算。
- A12：候选耗尽后保留最后一次真实 503、过载或超时错误；未发送时按候选范围、权限、能力、健康和已尝试原因区分提示；每个逻辑请求发送不超过 3 次。

### M3

- A13：当前模型缺少可信速度数据、其他候选有稳定同类样本时进行一次有限重评；20 轮固定样本切换次数为 1，后续维持亲和性，避免每条消息切换。
- A14：速度样本只在实际思考关闭（非推理模型，或模型确实支持并解析为 Off）且短上下文（估算输入 ≤ 16K）时记录；文本/视觉继续分桶；思考开启、无法确认 Off、长上下文不产生可用速度样本。
- A15：`provider.updated` 携带受影响 providerIDs；LLM Auto 和手动请求都只中止受影响 Provider 的请求；ModelStatus 只清理受影响 Provider 的健康/速度缓存；Provider SDK 缓存按 Provider 精确失效；健康检查器只重新探测受影响的 Provider；Auth 变更按 Provider 和账号关联影响请求；集成用例覆盖同账号跨 Provider 的账号登出中止。

## 3. 本轮验证结果

| 验证 | 结果 |
|---|---|
| `packages/opencode` `bun typecheck` | 通过 |
| `test/session/model-routing.test.ts` | 102 通过，0 失败 |
| `test/session/model-routing-integration.test.ts` | 59 通过，1 跳过，0 失败 |
| `test/session/prompt.test.ts -t "Auto"` | 39 通过，0 失败 |
| `test/auth/auth.test.ts` | 5 通过，0 失败 |
| `test/model-status/manager.test.ts` | 53 通过，0 失败 |
| `test/model-status/health.test.ts` | 33 通过，0 失败 |
| `test/session/message-v2.test.ts` | 37 通过，0 失败 |
| `test/server/httpapi-sdk.test.ts` | 20 通过，0 失败（含 continue parity、重复点击和并发恢复） |
| `test/server/httpapi-sdk.test.ts -t "session continue"`（补充重复点击覆盖后） | 1 通过，0 失败 |
| `packages/app` SessionTurn continue DOM 测试 | 3 通过，0 失败 |
| `packages/app` global-sync/auth 测试 | 78 通过，0 失败 |
| `packages/opencode` / `packages/app` / `packages/ui` / `packages/sdk/js` `bun typecheck` | 通过 |
| `test/plugin/model-headers.test.ts -t "same-account"` | 1 通过，0 失败 |
| `test/session/compaction.test.ts -t "session.compaction.summary sizing"` | 7 通过，0 失败 |
| `test/session/processor-effect.test.ts` 容量/工具中断定向用例 | 4 通过，0 失败 |
| `test/provider/provider.test.ts` 模型目录定向用例 | 4 通过，0 失败 |

全量结果说明：

- `test/provider/provider.test.ts` 全量运行约 55 通过、35 失败。抽样失败项单独运行仍失败（如模型目录快照缺失）；`provider.list` 单独可通过、全量中超时。需要先做基线比对，暂不能判定为本次回归。
- `test/session/compaction.test.ts` 全量存在既有超时/失败类型；本轮只运行了摘要预算和容量定向用例。
- `test/session/prompt.test.ts` 只运行 Auto 子集，不是全量。
- `test/server/httpapi-sdk.test.ts` 全量 20 通过，0 失败；prompt streaming 和 continue 两个重用例分别约 38s、36s，已将 timeout 提升到 60s，避免全量负载下 30s 超时误杀。
- `test/server/httpapi-bridge.test.ts` 的 OpenAPI 路由键与请求体 parity 通过；路由参数对比仍有 `portable-share` / `portable-progress` 两处既有 schema 表达差异，与本次新增 continue 路由无关。
- 未运行真实 Electron/网关会话测试。

## 4. 性能对照

以 64 个候选、每个模型 5 个样本、1000 次热选模样本运行：

- P50：约 0.374 ms
- P95：约 0.569 ms（低于 10 ms 门槛）
- P99：约 4.475 ms
- 最大：约 13.48 ms
- 并发 4 的 P95：约 0.491 ms
- 期间 sends=0，无额外 HTTP/状态事件

该结果是本机进程内基准，不代表真实网络请求时延；主要验证热路径选择和缓存没有引入明显退化。

## 5. 待办与剩余风险

1. T09：“原账号重新登录后的继续生成”服务端与客户端入口已实现，定向测试验证了续跑、保留已完成内容、并发点击只启动一次；真实 Electron/网关端到端仍未执行。
2. T10：服务端 session/message 账号或 epoch 归属按用户确认不纳入本次范围。
3. T08/T09：没有真实 Electron/桌面客户端、真实网关闭环测试；客户端已有 SessionTurn DOM 测试与 global-sync abort helper 测试，仍不能替代真实客户端验收。
4. A15：真实网关上的并发账号登出/Provider 更新验证尚未执行，当前只有进程内集成用例。
5. A14：思考开启的 low/medium/high/max 档位目前统一不采样，以避免混用；如果验收要求各档位分别统计样本，还需扩展速度缓存 key。
6. T06/T19：真实网关上下文超限、已有输出/工具后过载的专用端到端用例未补齐；现有用例覆盖了部分相关保护。
7. A13 切换原因目前由测试记录，生产 `auto:selected` 日志尚未携带“因缺失速度重评”的原因字段。
8. 全量 `provider.test.ts` 失败项需要基线对比；全量 `prompt.test.ts`、完整 `compaction.test.ts` 和真实客户端回归仍未完成。

## 6. 合入建议

- 可先合入 M1/M2/M3 的容量、压缩、健康恢复、换模重建、摘要预算、overload、根因保留、Provider 隔离和 T09 继续生成提交；合入前保留全量回归与真实客户端验证说明。
- T10 已按用户确认排除；T09 已实现服务端与客户端入口，但不能以定向测试替代真实 Electron/网关验收。
- 合入前建议先把 `provider.test.ts` 全量失败与基线对齐，并补跑完整 `prompt.test.ts`、完整 `compaction.test.ts` 和 Electron/网关关键路径。

## 7. 提交列表

```text
3619ff220 test(server): stabilize SDK parity timing and cover repeated continue
13edd504b feat(ui): resume interrupted generation after auth recovery
7cb313a8d feat(session): continue interrupted assistant turns
d188ebfa4 test(session): cover account logout across provider-bound streams
bb08069db fix(session): abort manual streams on their own auth or provider change
5e3460291 docs: refresh report commit index
8259f2d65 docs: update report with scoped probe evidence
c35374fb2 fix(model-status): invalidate probes only for updated providers
fb9a710d7 docs: add Auto routing stability delivery report
842e46a20 fix(provider): scope SDK cache invalidation to updated providers
6d313577d fix(session): scope provider updates and separate comparable speed samples
c7fdc0a72 fix(session): re-evaluate Auto current models missing speed data
4e17f2ee5 fix(session): keep auth rotation and local interruptions out of model health
878bf44ba fix(session): preserve Auto root failures and explain no-send rejections
9036febc7 fix(session): switch only on explicit temporary overload
ea0122983 fix(session): select summary models by text-only input budget
fbdda82cd fix(session): rebuild model-specific messages after Auto failover
0c93a7393 fix(session): share bounded health recovery across Auto tool rounds
e6cc4f851 fix(session): scan only effective message modalities
537e97b1e fix(session): require verification for interrupted tool results
88e5c0f51 fix(auth): abort active sessions on logout and preserve token renewal
56be76ffa fix(session): unify Auto capacity budgets and compaction recovery
```
