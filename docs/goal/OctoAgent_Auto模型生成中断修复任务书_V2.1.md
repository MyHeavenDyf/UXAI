# OctoAgent Auto 模型生成中断修复任务书（V2.1）

> **任务类型：** Auto 路由空闲超时修复（有效等待记账与关闭阶段分离）
> **评审对象：** 《OctoAgent Auto 模型生成中断修复方案 V2.0 · 轻量版》（2026-12-21）
> **代码基线：** UXAI `dev` @ `5322eaabb7876aa2490cc23132e775c987a8f49c`
> **实施分支：** `fix/auto-model-idle-timeout`
> **适用范围：** 仅 Auto 路由的 Watchdog、llm 尝试收尾、失败归因与统计
> **评审结论：** 方向合理，批准实施。按本任务书落实状态机语义、预算口径、关闭保护与健康度排除；不得通过整体上调阈值或放开已提交重放绕过验收。
> **文档关系：** V2.0 保留为设计背景；本任务书补充独立复评结论与实现约束，二者冲突时以本任务书为准。

---

## 0. 评审结论

### 0.1 总体判断

V2.0 的根因判断成立，最小改造方向正确，应保留：

1. **只累计真正等待上游的时间。** 下游消费、工具执行不计入模型空闲超时。
2. **保留剩余额度。** 暂停恢复后不无条件重置满额；只有非空增量与每间隔一次工具边界续期。
3. **保留提交后禁止重放。** 已提交内容、工具输入开始、工具调用、finish-step、finish 之后不得自动重试。
4. **保留现有配置与策略。** 60 秒默认值、15–600 秒自定义范围、最多 3 次发送、`min(3 × idleTimeoutMs, 600000)` 恢复预算、自动切换策略均不变。
5. **不新增配置、设置界面、SDK 字段、轮询或模型探测。**

### 0.2 本任务书必须落实的修正与澄清

1. **预算口径分离。** 空闲超时使用“有效等待”；跨尝试恢复预算使用墙钟时间。`spent/consumed` 与 `effectiveWaitMs` 必须是不同变量，禁止继续使用 `watchdog.waited || wall`。
2. **暂停不按事件清定时器。** 只有原定唤醒点触发且处于暂停时才清空句柄；恢复时再安排。每条增量都取消/重建 `setTimeout` 会抵消 V2.0 的调度优化。
3. **关闭保护从“等待关闭”开始。** finish 在 yield 前退出模型计时，但关闭保护计时只能在消费者处理完 finish、再次拉取等待关闭时开始；否则慢收尾会被误判为关闭超时。
4. **`CloseTimeout` 独立分类。** 不使用 `ETIMEDOUT` 或 timeout 文案；不重试、不记模型失败样本、不触发路由冷却、不判成功。
5. **取消必须能解除悬挂的 `next()`。** SDK 忽略 abort 时，外部取消仍须立即结束当前等待；每个尝试只挂一个 abort 监听，保留原始原因，清理时移除。
6. **`elapsedMs` 回归墙钟语义。** 另以 `effectiveWaitMs`、`pausedMs` 表达有效等待与暂停；0 是有效值，禁止用 `||` 回退。
7. **消费边界先验证。** 当前 Effect 消费链为拉取式；仍须用真实 SDK 与 Effect 验证下游慢消费不会触发模型超时，并记录任何上游缓冲假设。

### 0.3 能力边界

如果模型或网关在消费者持续等待期间确实连续超过阈值没有交付有效事件，默认 60 秒仍会中断。本次修复覆盖：

- 下游慢消费被计入模型超时；
- `tool-input-start` / 直接 `tool-call` 未续期；
- finish 后尾部等待被误判为模型无响应；
- 取消时悬挂 `next()` 无法解除；
- 本地等待、关闭异常污染健康度。

不承诺覆盖所有真实长静默。真实 60–180 秒静默是否可恢复，需后续受控长等待回放验证。

---

## 1. 代码事实（基线 `5322eaabb`）

| 观察 | 依据与结论 |
|---|---|
| 超时来源 | `packages/opencode/src/session/model-routing.ts` 的 `IdleTimeout` 文案为“模型无响应，生成已中断，请重试或手动选择模型”。 |
| 续期规则 | `isProgress` 只认非空 `text-delta`、`reasoning-delta`、`tool-input-delta`；`tool-input-start`、`tool-call`、`finish-step`、`finish` 不续期。 |
| 计时范围 | Watchdog 在 `yield` 期间不暂停；旧实现在每条非空增量 `reset()`，每次取消并重建定时器。 |
| 工具与暂停 | `llm.ts` 已包裹工具 `execute`；旧 `resume()` 直接重置满额，没有剩余额度概念。 |
| 提交与重放 | `stream-incomplete.ts` 将工具输入开始、`tool-call`、`finish-step`、`finish` 标为已提交；`llm.ts` 在 `committed` 后阻止重放。 |
| 预算裁剪 | `llm.ts` 用 `min(idleTimeoutMs, budget - spent)` 创建 Watchdog，最多 3 次发送。 |
| 本地处理 | `processor.ts` 的 `finish-step` 含快照、usage、DB 更新和差异处理。 |
| 配置范围 | `packages/opencode/src/config/model-routing.ts`：15–600 秒，默认 60 秒。 |

---

## 2. 实施要求

### 2.1 Watchdog 状态机（`model-routing.ts`）

保留现有 Watchdog、AbortController、可注入单调时钟、工具计数器与异步迭代器，新增：

- `remaining`：剩余有效等待额度。
- `runningSince`：当前运行区间起点；暂停时为 `undefined`。
- `inConsumer`：下游正在处理事件。
- `activeTools`：执行中的工具数量。
- `pausedSince` / `pausedMs`：暂停时长统计。
- `closePhase`：finish 后的关闭保护阶段。
- `usingFullTimeout`：是否已切换到原配置额度。
- `toolBoundaryRenewed`：自上次非空增量以来是否已使用工具边界续期。
- `lastEventType`、`phase`、`timeoutMs`：诊断字段。

#### 计时与暂停

- 开始尝试：`remaining = initialTimeout`，记录 `runningSince`，安排一次唤醒。
- `next()` 返回：结算自上次恢复以来的有效等待，进入下游暂停；处理 done、错误、进度后再 yield。
- 消费者再次拉取：清除下游暂停标记；若没有工具执行，从剩余额度恢复。
- 工具开始/结束：复用 `activeTools`；仅在整体从可计时变为暂停、或全部暂停解除时切换状态。
- 工具与下游暂停重叠时只扣除一次。
- 到达原定唤醒时间：核对代次、取消状态、暂停状态与最新剩余额度；暂停时清空句柄，恢复时再安排；仍有余额只安排剩余时间，并以当前时刻重新开始累计运行区间。
- 真正到期：按当前阶段生成一次终态；比较唤醒时刻与预期时刻，保留超过 5 秒的本地延迟保护。
- 取消或释放：幂等清理；旧回调、迟到增量和工具 finally 不得恢复已终止尝试。

#### 续期

- 非空 `text-delta`、`reasoning-delta`、`tool-input-delta`：恢复到原配置值，清除工具边界标记。
- `tool-input-start` 或直接 `tool-call`：本间隔首次出现时续期一次并置位。
- `tool-input-end`、`tool-result`、`tool-error`：不额外续期。
- `text-start`、`reasoning-start`、空增量、元数据、心跳：不续期。
- `finish-step`：记录提交状态，仍保留等待保护。
- `finish`：退出模型计时，进入关闭保护；重复 finish 或尾部元数据不刷新。

#### 终态与错误

- 首响超时：`IdleTimeout`，文案保持“模型无响应，生成已中断，请重试或手动选择模型”。
- 生成中有效等待耗尽：`IdleTimeout`，文案“等待新的生成内容超时，生成已中断，请重试。”
- finish 后未关闭：`CloseTimeout`，文案“已收到生成结束信号，但连接未正常关闭，请检查生成结果。”
- 本地延迟：`LocalWaitError`，文案保持“连接等待已中断，请重试”。
- `recoverable()`：`IdleTimeout` 为 true；`LocalWaitError`、`CloseTimeout` 明确为 false。

#### 取消

- 每个尝试只注册一个 `ctrl.signal` abort 监听。
- 取消时保留原始 `signal.reason`，拒绝等待，再清理定时器和监听。
- `Stream.ensuring` 必须先 `ctrl.abort()` 再 `watchdog.dispose()`。
- 不得给每条增量额外挂永久监听。

### 2.2 llm.ts 接线

- 创建 Watchdog 时同时传入首响裁剪值与完整配置值：`new Watchdog(min(timeout, budget - spent), ctrl, valid, scope, undefined, timeout)`。
- `elapsedMs` 使用墙钟 `performance.now() - started`；`spentMs` 使用墙钟累计。
- `fail()` 排除 `LocalWaitError`、`CloseTimeout`、路由失效与容量耗尽；`Stream.onExit` 同步排除。
- `auto:ended` 保留原字段与含义，补充 `requestID`、`phase`、`lastEventType`、`effectiveWaitMs`、`timeoutMs`、`configuredTimeoutMs`、`pausedMs`、`committed`。
- `auto:selected` 补充 `requestID`，便于按 sessionID + attempt 串联。
- 仅在失败时组装摘要，不记录正文、推理、参数和凭证。
- `recoverable()` 与路由释放逻辑保持：关闭异常和本地等待不触发冷却，真实首响超时仍记 `REQUEST_TIMEOUT`。

### 2.3 非目标

- 不新增配置项或设置界面。
- 不新增 SDK 字段、轮询、模型探测。
- 不整体上调 60 秒默认值，不把 15 秒改成 180 秒。
- 不做按工具 ID 的常驻 Map。
- 不放开已提交重放。
- 不改评分逻辑、切换提示或首 token 指标。

---

## 3. 测试与验收

### 3.1 必测场景

| 编号 | 场景 | 通过条件 |
|---|---|---|
| T01 | 正文后工具开始、参数随后到达 | 正常继续，使用原模型 |
| T02 | 重复工具开始/空包 | 仅首次工具边界续期，无其他进度时按剩余额度终止，禁止重放 |
| T03 | 暂停跨过旧唤醒点后恢复 | 恢复后只安排剩余时间，不误杀 |
| T04 | 下游慢消费 | 不产生模型超时 |
| T05 | 并行工具、异常与延迟完成 | 计数正确，副作用各一次 |
| T06 | finish-step 后挂起或继续 | 前者受保护，后者可继续，均不重放 |
| T07 | finish 后下游慢收尾再正常关闭 | 只交付一次 finish，usage 保留，不误报超时 |
| T08 | finish 后 next 永久挂起或 SDK 报错 | 前者有界退出为关闭异常，后者保留原错误，均不重放 |
| T09 | 首响超时、禁用切换、手动模型 | 原策略不变，首响失败统计不变 |
| T10 | 第二次尝试剩余预算不足 | 首响裁剪仍生效，已提交后使用完整额度，不增加尝试次数 |
| T11 | 真实静默与 15/600 秒配置 | 默认约 60 秒终止，自定义值生效，已提交不重放 |
| T12 | 暂停中取消、权限变更、晚到回调、系统休眠 | 原因保留，不误记健康度，无旧流写入或残留计时器 |
| T13 | 连续增量跨期限、10 秒 1 万条增量 | 长流按最后有效期限终止；短流单次安排且清理，任意时刻至多一个活跃计时器 |
| T14 | 缺 finish reason、正常结束、连续切换 | 保留原断流恢复逻辑，无重复工具执行或订阅累积 |

### 3.2 本次已补充的测试

`packages/opencode/test/session/model-routing.test.ts`：

- 下游处理时间不消耗空闲预算；
- `tool-input-start` 每间隔只续期一次并复用唤醒；
- finish 后关闭保护只在等待关闭时开始，且不因尾部事件刷新；
- finish 后慢下游处理与正常关闭不超时；
- 取消悬挂 `next()` 时以原始原因拒绝；
- 高频增量只安排一次唤醒并正常清理；
- `CloseTimeout` 为本地失败且不被分类为模型超时。

`packages/opencode/test/session/model-routing-integration.test.ts`：

- 真实 SDK + Effect 消费链下，下游慢消费不触发模型空闲超时。

### 3.3 自测命令

在 `packages/opencode` 下执行（使用仓库固定版本，不要从仓库根目录运行）：

```bash
bunx --bun bun@1.3.13 test test/session/model-routing.test.ts
bunx --bun bun@1.3.13 test test/session/model-routing-integration.test.ts
bun run typecheck
```

### 3.4 合入硬条件

- 测试与类型检查通过；
- 无重复工具执行；
- 取消可立即解除悬挂等待；
- 关闭异常不污染健康度；
- 已提交内容不重放；
- 手动模型与禁用自动切换行为不变；
- 真实静默超过阈值仍按原策略中断，不宣称已解决所有长静默。

---

## 4. 交付

1. 分支：`fix/auto-model-idle-timeout`。
2. 提交内容：`model-routing.ts`、`llm.ts`、两个测试文件、本任务书。
3. 提交信息建议：`fix(session): count only effective Auto idle wait`。
4. 推送：`git push -u origin fix/auto-model-idle-timeout`。
5. 回滚：无配置迁移，直接回滚该分支或 revert 提交即可。
6. 上线观察：比较每千次 Auto 请求的生成中超时数、正常完成率、首响切换耗时；结合请求量解读，不能只看错误总数。

---

## 5. 后续决策条件

若上线后仍有大量真实静默超过阈值：

1. 用同输入、同模型的受控长等待回放，确认第 60–180 秒是否确有有效增量恢复；
2. 被 60 秒主动取消的线上请求本身无法回答该问题；
3. 只有在确认延长等待能挽回任务、并评估真断流延迟后，才考虑引入独立生成阈值；
4. 在此之前，不整体上调阈值，不把工具/推理/视觉等场景混入普通文本的简单规则。

---

## 6. V2.2 增量修复（PR #1317 评审后续）

> 评审基线：`2956ccbe7a3847820f59c0aad71bfc53bd1f9c37`
> 本轮结论：两条评审问题均成立，已按最小范围修复。

### 6.1 P1：旧定时器延迟误杀仍有额度的请求

**根因：** 单定时器复用后，`wakeAt` 可能早于最新有效截止时间；原实现先用 `now - expected > 5000` 判断本地延迟，导致仍有 `remaining` 时被误判为 `LocalWaitError`。

**修复：** `onWake()` 先保存 `deadline = runningSince + remaining`，再 `settle(now)`；`remaining > 0` 时只恢复 `runningSince` 并按剩余额度重新安排，不判断本地延迟、不 abort；只有 `remaining <= 0` 时才比较 `now - deadline > 5000`，真正耗尽后按阶段返回 `IdleTimeout`/`CloseTimeout`。

**验证：** 旧定时器延迟但仍有额度、多次续期后旧定时器延迟、暂停/工具重叠、首响裁剪后恢复完整额度。

### 6.2 P2：Promise.race 复用同一 pending Promise 导致回调累积

**根因：** `expired` 是单次创建、长期 pending 的 Promise；每轮 `Promise.race` 都向它注册 reaction，正常结束时 `ctrl.abort()` 触发其拒绝，历史 reaction 集中执行。

**修复：** 移除共享 `expired`；改为 `pending` 单等待者，每轮 `next()` 创建独立等待 Promise，`try/finally` 结束时用身份判断清理；`fail()`/`dispose()` 只拒绝当前等待者；取消/超时/迟到事件由 `settled`/`terminalError`/`assert()` 统一收口。

**验证：** 10,000/50,000 条增量，单 Promise reaction 最大值从 10,002 降至 2；10,000/50,000 条增量定时器安排次数均为 1；AbortSignal 监听器始终 1 个，结束后 0 个。

### 6.3 验证结果

| 项目 | 结果 |
|---|---|
| `test/session/model-routing.test.ts` | 75 pass / 0 fail |
| `test/session/model-routing-integration.test.ts` | 48 pass / 0 fail / 1 pre-existing skip |
| `test/session/retry.test.ts` + `stream-incomplete.test.ts` + `model-status/classify.test.ts` + `model-status/manager.test.ts` | 106 pass / 0 fail |
| `bun run typecheck` | 通过 |
| `test/session/llm.test.ts` | 10 pass / 5 fail，均为 `ProviderModelNotFoundError`，已在基线 `5322eaabb` 复现，与本轮改动无关 |

### 6.4 未解决风险

- 真实 60–180 秒静默仍按当前阈值中断；是否延长需按 §5 的受控回放条件决定。
- `CloseTimeout` 的健康度隔离已有单元测试覆盖；OpenAI-compatible 测试 provider 在流结束时才发 finish，难以通过该 provider 触发关闭阶段，实际请求统计链路仍依赖会先 finish 后关闭的 provider。
- `llm.test.ts` 的 5 个失败是既有模型目录环境问题，不是本轮引入。

---

## 7. V2.3 第三轮增量修复：统一超时错误归因

> 评审基线：`5a37647c85ee0c8f23d62b26a18d5fb1fe335ee6`
> 本轮结论：评审问题成立，已用最小范围修改统一 `onWake()` 与 `ensureScheduled()` 的超时分类。

### 7.1 根因

`settle()` 在扣减有效等待额度时直接 `Math.max(0, remaining - elapsed)`，把已经超出有效截止时间的时长截断为 0，导致超期信息丢失。当本地事件循环阻塞后恢复，且空增量等无效事件先于定时器回调执行时，`ensureScheduled()` 只能看到 `remaining <= 0`，于是返回 `IdleTimeout`，与定时器先执行时返回 `LocalWaitError` 的分类不一致。

### 7.2 修复

- 新增 `overdueMs`，在 `settle()` 中保留 `max(0, elapsed - remaining)`，并用 `Math.max` 保留已产生的超期信息，避免后续零时长结算覆盖。
- 提取 `classifyTimeout()`：`overdueMs > 5000` 返回 `LocalWaitError`，否则返回当前阶段的 `timeoutError()`（`IdleTimeout` 或 `CloseTimeout`）。
- `onWake()` 与 `ensureScheduled()` 统一调用 `classifyTimeout()`。
- `start()`、`renew()`、进入 finish 关闭阶段时清除旧的 `overdueMs`；`remaining > 0` 时也清除，保证有效进度续期与关闭阶段不受旧超期状态影响。
- 暂停/工具执行期间不调用 `settle()`，因此下游与工具时间不会累计到 `overdueMs`。
- 保留 `finish`、`error`、`done` 的终态优先级；有效正文/推理增量仍优先续期并清除旧超期状态。
- 保留单定时器、单等待者、单 AbortSignal 监听器与现有性能优化。

### 7.3 回归测试

`test/session/model-routing.test.ts` 新增：

- T01：定时器先于无效事件，`LocalWaitError`、`recoverable=false`。
- T02：空 text-delta 先于定时器，修改前失败（`IdleTimeout`），修改后通过（`LocalWaitError`）。
- T03：空 reasoning-delta、空 tool-input-delta、text-start、reasoning-start、重复工具边界均不续期，统一 `LocalWaitError`。
- T04：60000/61000/64999/65000ms 为 `IdleTimeout`，65001ms 为 `LocalWaitError`，定时器先执行与无效事件先执行结果一致。
- T07：本地延迟后收到有效正文，清除旧超期状态，下一次正常超时返回 `IdleTimeout`。
- T08：已提交内容后的本地延迟返回 `LocalWaitError`，`recoverable=false`，保留已生成内容。
- T09：finish 清除生成阶段旧超期状态；关闭阶段本地延迟返回 `LocalWaitError`；尾部事件不刷新关闭额度；正常关闭超时仍为 `CloseTimeout`。

### 7.4 验证结果

| 项目 | 结果 |
|---|---|
| `test/session/model-routing.test.ts` | **85 pass / 0 fail** |
| `test/session/model-routing-integration.test.ts` | **48 pass / 0 fail / 1 pre-existing skip** |
| `retry.test.ts` + `stream-incomplete.test.ts` + `model-status/classify.test.ts` + `model-status/manager.test.ts` | **106 pass / 0 fail** |
| `bun run typecheck` | **通过** |
| `test/session/llm.test.ts` | 10 pass / 5 fail，均为既有 `ProviderModelNotFoundError`，已在基线 `5322eaabb` 复现 |

性能回归：10,000/50,000 条增量仍只安排 1 次唤醒；单 Promise reaction 峰值保持 2；AbortSignal 监听器始终 1 个、结束后 0 个。

### 7.5 剩余风险

- 真实 60–180 秒静默仍按当前阈值中断；是否延长需按 §5 的受控回放条件决定。
- `CloseTimeout` 的实际请求统计链路仍受测试 provider 限制，分类与健康度隔离已有单元测试覆盖。
- `llm.test.ts` 的 5 个失败是既有模型目录环境问题，不是本轮引入。
