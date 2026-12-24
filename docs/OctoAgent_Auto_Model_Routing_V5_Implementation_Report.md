# Auto 智能选模 V5.0：修改说明与实际测试结果

日期：2026-12-19。当前分支：`codex/auto-model-routing-v5`（基线 `876429e37f8f2a64c986a4f993246f8d4f53dc2b`）。


## 本轮补全与修正（2026-12-19）

- 模型选择器中的 Auto 文案改为「自动选择 (模型名)」：仅当当前会话 Auto 已真实调用模型后显示实际模型名，未实际调用时只显示「自动选择」；触发器和菜单选项保持一致。
- `modelRouting.enabled=false` 或没有可选模型时，已保存的 `auto/auto` 选择不再通过前端校验，自动回退到手动模型，避免继续发送到服务端后被拒绝。
- 补齐遗漏的 Auto 模型解析：记忆提取改用关联 assistant 消息的真实模型解析标题模型；分享同步跳过 `auto/auto` 并收集真实的 assistant 模型；本地文本附件展开与子任务选模复用真实候选范围，避免把 `auto` 直接传给 Provider。
- 标题任务在 Auto failover 后使用 assistant 消息上的实际模型；标题和压缩内部调用增加 `routingDisabled` 旁路，避免已解析真实模型后再次进入 Auto 选择或绕过标题重试配置。
- Auto 外层备选要求使用固定任务输出预算（1024）而不是首个模型的输出上限，避免误排除输出上限较低但满足实际请求的兼容模型。
- 确认灰色 `unknown` 模型不参与自动调用，移除不可达的 `tier 3`、`routingTrial` 试用租约代码，保持实现、测试和报告一致。
- Auto 尝试保留 processor 的逻辑 `modelRequest` 标识，失败候选继续按逻辑请求记录失败，最终成功/失败由同一 requestID 收敛；Auto 摘要日志补充实际模型 key。
- 连接重置修复补入报告范围，并修正真实 socket 集成测试中 HTTP keep-alive 复用导致的偶发重复发送。
- 清理本地 `.gitignore` 的宽泛忽略改动，不提交 `docs/*`、`.opencode/*` 等无关未跟踪文件。

自测结果：后端 `classify`、`manager`、`model-routing` 71 通过、0 失败；真实 SDK 集成 `model-routing-integration` 20 通过、1 个专用性能用例跳过、0 失败；前端模型选择器/标签页 DOM 测试 8 通过、0 失败；`packages/opencode` 与 `packages/app` 的 `bun typecheck` 均通过；`git diff --check` 通过。


## 最后一轮收敛（PR #1306 / ca9bb6b 之后）

- 速度排序：仍按健康层级优先；同一层级内，有速度数据的模型按 ECT 排序，缺速度数据的模型排在已测速模型之后，不再因单个模型缺数据导致整层退化为 modelKey 排序；当前模型亲和性只在其位于最高合格层且预计耗时不超过同层最快模型 1.2 倍（或整层均无速度数据）时生效。
- Auto 无响应超时（`IdleTimeout`）标记为 `ETIMEDOUT` 并复用 `ModelStatus.track.attemptFailed` 记录为 `REQUEST_TIMEOUT` 故障，进入现有健康状态与冷却闭环；用户取消、休眠/事件循环阻塞产生的 `LocalWaitError` 不记录为模型故障。Model Status 的失败去重改为按 `(requestID, modelKey)` 隔离，同一次 Auto 切换中不同候选模型的失败均能正确记录，同一候选重试仍只记一次。
- `candidates` 缺失规则改为 fail-closed：`rank` 直接返回空，`select` 明确报「Auto 缺少候选范围，请重新选择模型」；仅使用现有 Provider 目录权限/凭据/启用状态与客户端候选交集，不新增权限服务。命令压缩与命令模型路径从会话最近一次 Auto 用户消息继承既有候选范围，旧消息无候选时不扩大范围。
- 工具执行完成后恢复 Watchdog 计时（`tool()` 暂停、`execute` finally 中 `resume()`）；工具执行仍保持 `committed=true`，执行后模型流停滞触发超时也只停止当前调用，不自动切换、不重复执行工具。
- 空正文/空推理占位事件（`text-start`、`reasoning-start`、空 delta）不再标记已提交，也不延长超时；仅在真实非空正文/推理/tool 参数或工具调用出现后才提交并禁止自动切换。
- 新增测试：速度缺失与亲和性范围、候选缺失零发送、Auto 超时进入健康状态、工具完成后驻留超时恢复、空占位安全切换、小输出模型切换、长上下文 Auto 压缩、全部灰灯冷启动、多会话并发隔离、Auto 标签在未调用/已确认两态。
- 真实模型验证：使用本机已配置的 `deepseek/deepseek-v4-flash` 通过 Auto 选择路径实际发起请求，回调确认选中 `deepseek/deepseek-v4-flash`，返回文本 `pong`（临时项目隔离，未输出凭据）。
- 最新回归：model-status 全部 12 个测试文件 **189 通过 0 失败**；routing/classify/manager 单测 **74 通过 0 失败**；真实 SDK 集成 **24 通过 1 跳过 0 失败**；compaction **102 通过 0 失败**（其中包含新增 Auto 长上下文压缩用例）；前端模型选择器/变体/状态/标签页 DOM **54 通过 0 失败**；opencode 与 app `bun typecheck` 通过，`git diff --check` 通过。额外并入 `processor-effect.test.ts` 的联合运行出现 4 项既有 Harness 计时/上下文回归失败（retry backoff 中断计时、text-start 计时、缺失 usage 估算、上下文预算早停），均属于报告前文已记录的既有失败类型，与 Auto 分支路径无关。

### PR 描述建议

**标题**：Auto 智能选模 V5.0：健康感知、安全超时切换与候选边界收敛

**摘要**：
- 复用现有配置、Provider 目录与 Model Status，在 Insight/Design 模型选择器增加 Auto；严格健康分层，同层按可比速度排序，亲和性限幅生效，缺速度样本不再影响整层排序。
- Auto 调用支持首包/流式空闲超时（默认 60 秒，15–600 秒可配）、最多 3 次实际发送与统一恢复预算；工具执行暂停并恢复计时，已提交内容/工具副作用不重放；空正文/空推理占位可安全超时切换。
- Auto 超时记录到现有 Model Status（`REQUEST_TIMEOUT`），取消/休眠/本地阻塞不误判模型故障；`candidates` 缺失时 fail-closed，不扩大权限或数据边界。
- 复用 SessionStatus 显示两秒恢复提示，实际模型写入 assistant 消息；选择器仅在实际调用确认模型后显示「自动选择 (模型名)」，未调用时仅显示「自动选择」。
- 标题、压缩、记忆提取、分享同步、附件读取与子任务路径补齐 Auto 解析；不新增健康服务、数据库、轮询、SSE 连接或跨模型事务。

**验证**：model-status 189 pass；routing/classify/manager 74 pass；SDK 集成 24 pass / 1 skip；compaction 102 pass；前端 54 pass；opencode/app typecheck 通过；真实模型 `deepseek/deepseek-v4-flash` Auto 调用返回 `pong`；已知既有 Harness 计时类基线失败见实现报告。












## Auto 首次选模与会话稳定最终收敛（基于 c67c64c5）

- **首次可信速度优先**：新会话无当前模型时，正常绿色候选按健康可用性（绿色优先于黄色）、风险、速度证据层级排序；存在可信 ECT 候选时直接比较 ECT 选择预计最快模型，不再执行 5% 探索覆盖。未知速度候选不会覆盖可信快速候选；全部正常绿色候选均无 ECT/TTFT 兜底数据时才使用 sessionID 稳定哈希兜底。
- **健康/性能/速度排序边界**：健康排序只区分可用绿色与降级黄色，不再让 `healthConfidence` 来源差异导致明显慢速模型覆盖可信快速模型；性能样本缺失不等同服务健康异常。缺少 TPS 时保留 TTFT，且仅在无 ECT 候选时使用 TTFT 兜底比较，不与完整 ECT 混排。持续慢速/在途风险仍由现有 Model Status 判定。
- **会话亲和性**：当前实际 assistant 模型满足绿色可用、权限、能力、容量、冷却且无风险时优先保留；性能未知、轻微可信度变化或轻微速度波动不切换；仅双方均有可信可比 ECT 且候选降低 >20% 并节省 ≥2s 时切换；真正健康降级/持续慢速不阻止切换；多模态、容量、冷却与 60s 超时切换保持。
- **新增/调整测试**：首次可信 ECT 选择、未知速度不覆盖可信快速候选、全部无样本 sessionID 哈希兜底、健康来源可信度差异不影响 ECT 排序、TTFT 兜底不混排、同会话 20 轮稳定、多新会话分散、亲和性滞回、健康降级与持续慢速切换、文本转图片/容量/超时/取消/工具/权限/手动/压缩回归。
- **测试结果**：model-status + routing **281 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型状态/选择器 **67 通过、0 失败**；opencode/app typecheck 通过；真实模型 Auto 文本/图片调用成功。
- **同环境性能对比**（64 候选，每模型 5 可比样本，预热 100，采样 1000；修改前 `c67c64c53` 2 次、修改后 3 次）：
  - 修改前顺序：P50 0.580–0.592ms、P95 5.222–6.629ms、P99 15.995–24.701ms、最大 347.19–693.51ms；4 并发：P50 0.494–0.526ms、P95 1.733–2.369ms、P99 4.113–6.983ms、最大 10.39–105.93ms。
  - 修改后顺序：P50 0.545–0.563ms、P95 3.035–4.931ms、P99 15.949–28.628ms、最大 344.62–615.47ms；4 并发：P50 0.484–0.612ms、P95 1.808–2.474ms、P99 2.973–5.816ms、最大 9.96–160.36ms。
  - P95 全部通过 ≤10ms 门禁；P50 子毫秒稳定，P99/最大长尾在修改前后均存在且随运行波动，重复测试显示与 GC/事件循环抖动相关而非路由计算增长（4 并发 P95 仍 <2.5ms）；HTTP/状态事件增量 0。
- **剩余风险**：首次选模在无任何可比速度数据时依赖 sessionID 哈希，不能保证最快；极端 P99 受运行时 GC/事件循环影响；跨进程/重启不持久化性能样本，首轮可能回到哈希兜底。

## Auto 会话亲和性收敛（基于 cb151fbc6）

- **切换原因确认**：检查运行日志中的 `auto:selected` 与 Prompt/LLM 选模路径，确认同会话每轮切换来自 `seed=lastUser.id` 的消息级探索在亲和性排序后再次覆盖选择；标题/记忆等辅助任务另属独立调用。
- **会话级探索**：Prompt 新会话首次 Auto 选模使用 `sessionID` 作为稳定 seed，`runLoop` 内 `autoExplored` 保证同一 Agent 任务不重复探索；已有 assistant 模型的会话 seed 为空；`ModelRouting.requirements` 同步改为 sessionID；LLM pinned 失效回退重选显式清除 seed，探索不再覆盖会话亲和性。
- **会话亲和性与速度滞回**：当前 assistant 实际模型满足权限、能力、健康、容量、冷却且无 suspectedSlow/performanceSlow 时优先保留；仅当当前与候选均有可信可比 ECT、候选预计耗时降低超过 20% 且节省 ≥2 秒（内部常量，无用户配置）才因速度主动切换。性能未知、轻微波动、当前 ECT 缺失均保持当前模型；多模态能力变化、容量不足、健康异常、冷却与 60s 超时切换继续生效。
- **测试补充**：同会话 20 条普通文本无样本保持同一模型、多新会话仍分散选择、无样本不随机切换、轻微波动不切换、明确可信速度优势切换、文本转图片切换、容量/健康/多模态切换与亲和性失效场景，以及手动选模、权限、工具、压缩、超时回归。
- **最终验证**：model-status + routing **279 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型状态/选择器 **67 通过、0 失败**；路由基准（64 候选）顺序 **P50 0.573ms / P95 5.742ms / P99 26.422ms / 最大 713.945ms**，4 并发多会话 **P50 0.485ms / P95 1.524ms / P99 3.961ms / 最大 40.220ms**，P95 ≤10ms 门禁通过且 HTTP/状态事件 0；opencode/app typecheck 通过；真实模型 Auto 文本/图片调用成功。

### PR 描述补充

- Auto 选模改为会话级稳定探索：新会话使用 sessionID seed，已有有效会话模型不重复探索、不被探索覆盖；同 Agent 任务内最多探索一次。
- 会话亲和性优先：性能未知不切换；仅当前与候选都有可信可比速度且候选 ECT 降低 >20% 并节省 ≥2s 才主动切换；保留多模态、容量、健康、冷却与 60s 超时切换。
- 实测同会话 20 轮保持模型、多新会话分散选择；routing/model-status 279 pass / 1 skip，compaction 6 pass，frontend 67 pass；顺序 P95 5.742ms、4 并发 P95 1.524ms；全仓 typecheck 通过。

## 模型状态可信度最终边界修复（基于 3cbf36ddd）

- **探索风险排除**：`explore` 仅在无 `suspectedSlow`/`performanceSlow` 的绿色正常候选池内执行稳定哈希与 5% 探索；全部绿色候选存在风险或无可积累样本正常候选时回退现有正常排序，仍可兜底选择，不影响可用性。
- **性能可信度按有效成功样本**：`SpeedEvaluation` 增加 `successSamples`；失败样本仍驱动 slow/故障与 performanceSlow 判断，但 `performanceConfidence` 与 `performanceFresh` 要求有效成功样本数达到 `minSamples`，仅失败样本时保持 `unknown`，不显示高可信度。
- **可比性与在途隔离**：`RequestTracker.pendingWait(kind)` 同时过滤 `performanceEligible=false` 的长上下文/推理请求；成功/失败性能样本也要求 `performanceEligible` 有效且未执行工具；全局健康与 60s 超时机制保留。
- **新增专项测试**：探索排除风险候选、全风险正常兜底、全失败样本不产生 High 可信度、长上下文/推理在途等待不污染普通 text/vision 风险、历史 Text/Vision 隔离、手动选模、压缩与超时切换回归。
- **最终验证**：model-status + routing **274 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型状态/选择器 **67 通过、0 失败**；路由基准（64 候选）单独运行：顺序 **P50 0.553ms / P95 3.328ms / P99 12.217ms / 最大 37.754ms**，4 并发多会话 **P50 0.514ms / P95 1.317ms / P99 3.383ms / 最大 16.057ms**，P95 ≤10ms 门禁通过且 HTTP/状态事件为 0；opencode/app typecheck 通过；真实模型 Auto 文本轮 `deepseek/deepseek-v4-flash`、图片轮 `huoshan-2/deepseek-v4.1-flash` 正常，无性能样本状态为 available + performanceConfidence unknown + speed unknown。

### 最终 PR 描述补充

- Auto 探索/哈希分散排除 suspectedSlow/performanceSlow 候选，全风险时保留正常兜底排序。
- 性能可信度仅由有效成功样本决定；失败样本仍参与慢速/故障判断但不虚增可信度。
- 长上下文、推理等 `performanceEligible=false` 请求不再污染普通 text/vision 的在途风险与性能窗口。
- 最终测试：routing/model-status 274 pass / 1 skip；compaction 6 pass；frontend 67 pass；顺序 P95 3.328ms、P99 12.217ms；4 并发 P95 1.317ms、P99 3.383ms；真实模型 text/vision Auto 正常；全仓 typecheck 通过。

## 模型状态可信度边界修复（基于 f678cb78）

- **Text/Vision 隔离**：全局 `state.speed` 仅承载 text 样本，vision 成功/失败样本只进入独立 `routingSpeed[vision]`；`routingSnapshot(kind)` 按请求类型读取对应窗口；`performanceSlow` 单独驱动同类型路由降级。全局健康状态仍保留，但当 status 仅因 `LOCAL_SPEED_SLOW` / `LOCAL_INFLIGHT_SLOW` 变黄且底层健康仍为 healthy 时，routingSnapshot 对任务路由恢复为 available，不再把任务专项性能等同于 Provider 整体健康异常。
- **在途风险任务过滤**：`RequestTracker.pendingWait(modelKey, now, speedKind)` 支持 text/vision 过滤；`routingSnapshot.suspectedSlow` 仅使用当前任务类型的在途首包等待；全局 60 秒 in-flight 状态机制保持不变。
- **短输出 TPS 有效性**：新增内部最小有效输出 `MIN_TPS_OUTPUT_TOKENS=10`；低于阈值的请求不计算/不参与绝对 TPS 慢速判断和基线更新，但 TTFT 仍正常进入判定；样本携带 outputTokens 元数据。
- **任务独立绝对阈值**：文本继续使用 5s TTFT / 10 TPS 初始配置；图片使用内部 `VISION_ABSOLUTE_TTFT_MS=10000`、`VISION_ABSOLUTE_TPS_MIN=5`、`VISION_ABSOLUTE_FLOOR_MS=2000`，不新增用户设置项；长上下文、reasoning、工具调用继续排除普通文本阈值。
- **故障归因**：仅 timeout / transient 进入性能负向样本；rate_limited/busy/网络连接异常（含 ECONNRESET/网关连接）/用户取消/上下文超限/辅助请求/工具等待均不污染模型推理速度；模型恢复后可经连续正常样本与健康成功恢复。
- **专项测试**：新增图片慢速不影响文本、文本慢速不影响图片、图片/文本在途等待互不污染、短输出 TPS 不误判但保留 TTFT、网络/取消/工具/上下文排除、失败负向样本恢复，以及 Auto suspectedSlow/performanceSlow 排序降级。
- **验证结果**：model-status + routing 单测/集成 **271 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型状态/选择器 **67 通过、0 失败**；路由基准单独运行 **P50 0.607ms / P95 4.229ms / 最大 567.092ms**，P95 ≤10ms 门禁通过；opencode/app typecheck 通过；真实模型 Auto 文本轮 `deepseek/deepseek-v4-flash`、图片轮 `huoshan-2/deepseek-v4.1-flash` 通过，无性能样本时状态仍正确为 available + performanceConfidence unknown + speed unknown。

## 模型状态数据可信度轻量化优化（基于 d9ff6ae）

- **绝对慢速判断**：复用 `SpeedTracker`，在相对基线/交叉验证之外独立增加 TTFT 绝对上限与 TPS 绝对下限（默认 `absoluteTtftMs=5000`、`absoluteTpsMin=10`，可通过现有 model_status 配置覆盖）；保留滑动窗口、连续慢样本、最低样本占比与恢复滞回。长期慢速模型即使基线已适应，也会因持续绝对慢速进入 slow。
- **在途首包风险**：复用 `RequestTracker.pendingWait`，按需计算 `routingSnapshot.suspectedSlow`（默认 `inflightRiskMs=15000`，独立于现有 60s 黄灯 `inflightSlowMs`）；Auto 对 suspectedSlow 模型临时降级同层排序，不改颜色、不中止当前任务，首 token 到达后风险自动消失。
- **服务健康与性能置信度分离**：`healthConfidence` 只反映健康来源/新鲜度；新增 `performanceConfidence`（`unknown/low/medium/high`）依据有效样本数、新鲜度与 `routingComparable` 判定。缺少性能样本时仍保持服务可用（绿色）并显示速度未知，不再把无性能样本描述为响应正常/降低服务健康置信度。
- **负向反馈与排除项**：Provider 侧 timeout / transient 失败通过现有 `attemptFailed` 反馈，同时为状态速度与对应 text/vision 路由窗口记录失败性能样本，避免只统计成功请求的幸存者偏差；用户取消、本地网络异常、已执行工具的请求、长上下文/推理等不可比请求、上下文超限及辅助请求均不进入性能统计。正常成功样本也仅在可比时进入状态与路由速度窗口。
- **多模态与可比性**：继续保持 text/vision 独立窗口与 `speedKind` 分类；超过 16K、reasoning、非文本/视觉模态不套用普通文本速度阈值，也不产生普通文本性能样本。
- **Auto 交互保持**：保留权限、能力、健康、容量、冷却过滤及 95% 速度优先/5% 探索、20% 亲和性、60s 超时切换；suspectedSlow 仅在绿色同层临时降低路由优先级。
- **真实数据校准**：本机真实模型短测样本（`deepseek/deepseek-v4-flash`、`huoshan-2/deepseek-v4.1-flash` 各 3 次）：TTFT 约 0.19–1.99s；有足够输出样本时 TPS 约 160–464 tokens/s。据此将保守初始阈值设为 TTFT 绝对慢 5s（约实测上界 2.5 倍）、TPS 绝对慢 10 tokens/s（远低于实测）、在途风险 15s（约实测 TTFT 上界 7.5 倍）；这些为可配置的初始校准值，不作为固定生产标准。
- **验证结果**：model-status + routing 单测/集成 **266 通过、1 跳过、0 失败**（覆盖绝对慢速、恢复滞回、在途风险降级、置信度分离、负向反馈排除项、text/vision 隔离、权限/Scope 隔离、Auto 探索/亲和性/超时等）；压缩协同专项 **6 通过、0 失败**；前端模型状态/选择器测试 **67 通过、0 失败**；处理器空占位 **1 通过**；路由基准单独运行 **P50 0.522ms / P95 3.221ms / 最大 642.068ms**，P95 ≤10ms 门禁通过；opencode/app typecheck 通过。真实 Auto 复测：文本轮 `deepseek/deepseek-v4-flash`、图片轮 `huoshan-2/deepseek-v4.1-flash` 均成功，状态返回 `availability=available, healthConfidence=medium, performanceConfidence=unknown, speed=unknown`（无性能样本时正确表达）。
- **轻量化约束**：未新增独立服务、数据库、HTTP 接口、主动推理测速、轮询、SSE、逐 Token 状态事件或额外 LLM 调用；复用现有 Model Status Manager、有界窗口与生命周期。

## 最终验收边界收敛（基于 0bea50d）

- **最新 Requirements 复用**：最终发送前 `validate` 使用实际消息转换后的 Requirements 与输出预算；容量失效时 `RoutingInvalidated` 携带该最新 Requirements，外层重选仅在此失效路径更新 `req` 并使用 `safeOnly=true`，避免反复选回初选预算下看似安全、实际超限的小模型；普通 SDK 失败切换仍保留原请求预算与既有小输出模型兼容性。
- **rank/validate 一致性与自动压缩关闭**：`rank` 在 `compaction.auto=false` 时不再把不可压缩的容量不足绿色模型置于容量安全黄色模型之前；容量安全备用存在时 Prompt 预选与最终发送校验行为一致，并可在 pinned 失效后恢复到合法黄色备用。未关闭自动压缩时保持既有“可安全压缩绿色优先”的规则；全部候选不足仍保留健康层级。
- **真实长图文验证**：真实模型连续三轮（文本轮 `deepseek/deepseek-v4-flash` → 图片轮 `huoshan-2/deepseek-v4.1-flash` → 带历史图片的后续文本轮 `huoshan-2/deepseek-v4.1-flash`）均返回 `pong`，验证动态能力切换与图片上下文保留；本地 `compaction.test.ts` 的 Auto 长图文（80K 文本 + 图片附件 + 图片能力模型）压缩与续跑用例通过。
- **无回归确认**：完整的 model-status + routing 260 项测试中手动选模、用户取消、并行工具（Watchdog 计数与 SDK 工具副作用）、15s 实际超时切换、60s/120s/600s 假时钟 Watchdog 边界、凭证撤销与 scope 变更均通过。
- **dev 与 CI**：`origin/dev` 当前仍为 `876429e37`，与分支基线一致，无需额外合并；GitHub API 显示 PR #1306 在 `0bea50d` 上 checks 处于 queued（`mergeable_state=unstable`），本次推送后会触发新 commit 的 CI，本地已通过全仓 typecheck。
- **最新验证结果**：model-status + routing 单测/集成 **259 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型相关 DOM **54 通过、0 失败**；路由基准 **P50 0.512ms / P95 3.359ms / 最大 584.046ms**，P95 ≤10ms 门禁通过；opencode/app typecheck 通过。
- **轻量化约束**：未新增服务、数据库、HTTP 接口、主动测速、轮询、SSE 或额外 LLM 调用；未改变手动选模与既有超时安全切换。

### 最终 PR 描述

**标题**：feat: Auto model routing with health, context safety and multimodal failover

**摘要**：
- Insight/Design 模型选择器新增 Auto（未实际调用前仅显示「自动选择」，确认实际模型后显示模型名）；复用现有配置、Provider 权限、Model Status 与 SessionStatus。
- 严格健康/能力/权限/冷却/外发与容量安全约束；绿色优先、黄色备用；容量不足交由现有压缩机制，压缩后重选；最终发送强制实际输入输出硬上限，全部容量不足明确终止不派发。
- 健康分层 + 可比 text/vision 速度窗口 + 20% 亲和性，稳定消息哈希与 95/5 探索，长上下文/推理/不可比较任务不无效探索；实际发送预算（3 次）与本地重选预算分离；预选失效在原始授权 Scope 内恢复，权限/账号变化严格阻断。
- 空正文/推理占位事件延迟落库、工具并行计数 Watchdog 恢复、超时写入现有 Model Status、连接重置安全切换、真实长图文动态选模与长图文压缩续跑。

**测试证据**：
- model-status + routing：259 pass / 1 skip / 0 fail
- 压缩协同专项：6 pass
- 前端模型选择/状态/变体：54 pass
- 路由基准：P50 0.512ms / P95 3.359ms / max 584.046ms（≤10ms 门禁通过）
- 真实模型：文本轮 `deepseek/deepseek-v4-flash`、图片轮与带图后续轮 `huoshan-2/deepseek-v4.1-flash` 均返回 `pong`
- opencode / app typecheck 通过；origin/dev 基线一致（`876429e37`）；GitHub CI 状态以最新推送 commit 触发结果为准。

## 合入前边界收敛（基于 045746e）

- **健康与容量优先级**：容量筛选先在健康层级内处理：存在容量安全绿色候选时仅在绿色安全集合按既有层级/速度/亲和性排序；绿色全部需要压缩时不会因黄色模型容量充足而跳层，仍优先绿色（全部候选需要压缩时先按健康层级、同层再按可用容量兜底）。
- **最终发送容量硬校验**：Prompt 预选（`select`）仍可返回需要压缩的候选交给现有 Processor `preflight`；最终发送阶段 `validate` 严格要求 `capacitySafe`（输入/输出硬上限 + 压缩边界）。存在容量安全替代则 `RoutingInvalidated` 重选；全部容量不足时抛出明确 `RoutingCapacityExhausted` 并终止，不发送超限请求、也不误记模型故障。
- **发送与本地重选预算分离**：实际 SDK 发送由 `routingOnDispatched` 单独计数并保留最多 3 次上限；本地预选/发送前失效使用独立 `localRetries` 计数（上限 3 次），不再消耗实际发送预算，同时避免无限重选。
- **长上下文亲和性**：Prompt 传入上一轮实际 assistant 模型作为 `current`；超过 16K 且无速度数据时探索关闭，同层通过既有 20% 亲和性保留健康、能力匹配且容量安全的上一轮实际模型，避免退化为 modelKey 固定排序。
- **授权边界**：`select` 支持 expected scope 校验；`routingPinnedScope` 与首轮解析 scope 在后续本地重选中持续校验，账号/目录 Scope 变化严格返回 `RoutingBlocked`，不会跨授权代次发送。
- **压缩协同**：复用现有 Auto 压缩选择、摘要预算、Preflight 次数上限、compaction.auto=false、单条请求超限与长图文保留/续跑逻辑；Auto 压缩测试扩展为含图片附件与图片能力模型，验证长图文 Auto 压缩后可继续。
- **新增测试**：绿色容量不足优先于容量安全黄色、全部容量不足仍优先健康层级、长上下文保留上一轮模型、预选失效本地重选不占实际发送预算（3 次真实发送全部可用）、全部容量不足最终发送零派发、最终重选 Scope 校验、Auto 长图文压缩。
- **最新验证**：model-status + routing 单测/集成 **256 通过、1 跳过、0 失败**；压缩协同专项 **6 通过、0 失败**；前端模型相关 DOM **54 通过、0 失败**；路由基准单独运行 **P50 0.560ms / P95 4.847ms / 最大 364.161ms**，P95 ≤10ms 门禁通过；opencode/app typecheck 通过；真实模型 Auto 文本轮 `deepseek/deepseek-v4-flash`、图片轮 `huoshan-2/deepseek-v4.1-flash` 均返回 `pong`。
- **轻量化约束**：未新增服务、数据库、HTTP 接口、主动测速、轮询、SSE 或额外 LLM 分类调用；未改动手动选模和现有超时安全切换逻辑。

### 最新 PR 描述补充

- 健康层级优先于容量筛选：绿色模型即使需要压缩也不会被容量充足的黄色大窗口抢占；全部候选超容量时保持健康层级。
- 最终发送阶段强制实际输入输出硬上限与压缩边界，全量容量不足明确终止不派发；封装 `RoutingCapacityExhausted`。
- 实际 SDK 发送预算（3 次）与本地预选失效重选预算（3 次）分离；本地失效不消耗发送预算。
- 长上下文无速度数据时通过既有亲和性保留上一轮健康、能力匹配、容量安全模型；本地重选持续校验原始授权 Scope。
- 验证 Auto 压缩选择、摘要预算、关闭自动压缩、单条请求超限、长图文压缩续跑。回归：routing/model-status 256 pass / 1 skip，压缩专项 6 pass，前端 54 pass，benchmark P95 4.847ms，真实模型文本/图片 Auto 均返回 pong，前后端 typecheck 通过。

## 最终收敛：上下文容量与探索边界（基于 217c79f）

- **容量安全约束**：复用现有 `overflow.usable`（compaction.reserved 或既有 85% 界线）与 `isOverflow` 语义，不新增阈值体系；`evaluate` 将模型输入/输出上限及压缩边界标记为 `capacitySafe`，安全候选存在时仅在安全集合内按现有速度/层级/亲和性排序；容量不足时不把容量当作排序目标，不盲目按最大窗口排序。当前模型触发压缩边界时，安全候选自然切换到容量更大的健康且能力匹配模型。
- **容量不足走压缩**：容量检查不再在选模阶段直接丢弃全部候选；全部候选 `capacitySafe=false` 时返回可用的健康候选（按可用容量作为仅此场景的兜底排序），让现有 Processor `preflight` 返回 `compact` 进入安全压缩；压缩后 prompt loop 重新计算 `inputTokens` 并重新选模，沿用现有 `MAX_COMPACTION_ATTEMPTS` 防止无限压缩与重复恢复。
- **探索边界收紧**：保留 FNV 稳定哈希、95% 速度优先 + 5% 探索；仅对文本/视觉可积累样本（`speedKind` 存在、`inputTokens<=16000`、候选 `!reasoning`）执行。超过 16K 上下文、reasoning 模型或不可比较模态不再持续探索；探索池仍须通过权限、能力、健康、冷却与容量安全过滤。
- **预选失效恢复**：`routingPinned` 继续单次复用，新增 `routingPinnedScope` 随 Prompt 预选传递；发送前 `validate` 区分 `RoutingBlocked`（scope/账号/权限/授权范围变化，严格失败）与 `RoutingInvalidated`（容量、能力或健康变化），后者在原始 candidates 与 scope 内重新 `select`；最终发送前 `RoutingInvalidated` 也触发安全重选，不将本地失效误记为模型故障。`RoutingBlocked` 不重试。
- **生命周期清理**：routingSpeed 的 text/vision 隔离窗口接入现有 `invalidateHealth`、实例 dispose 与 reset 清理；新增测试验证两类窗口同时清空且状态被移除。
- **新增测试**：长文本/长图文（>16K + image 无探索）、小窗口→大窗口容量切换、全部候选容量不足仍可进入压缩路径、压缩后 token 降低重新选回快速模型、pinned 预选能力失效重选、pinned scope 变化严格失败、推理模型/长上下文探索关闭。
- **最新验证**：model-status + routing 单测/集成 **251 通过、1 跳过、0 失败**；处理器空占位专项 **1 通过**；前端模型相关 DOM **54 通过、0 失败**；路由基准单独运行 **P50 0.541ms / P95 3.109ms / 最大 330.678ms**，P95 ≤10ms 门禁通过且无额外 HTTP/状态事件；opencode/app typecheck 通过；真实模型 Auto 文本轮 `deepseek/deepseek-v4-flash`、图片轮 `huoshan-2/deepseek-v4.1-flash` 均返回 `pong`。
- **轻量化约束**：未新增服务、数据库、HTTP 接口、主动测速、轮询、SSE 或额外 LLM 分类调用；手动选模与现有超时安全切换路径未改动。

### 最新 PR 描述补充

- 复用现有 Harness 上下文预算与压缩边界做动态容量安全约束：容量不足时先进入既有压缩流程并在压缩后重选，不新增固定阈值或最大窗口排序。
- 收紧探索边界：稳定哈希与 95/5 探索仅用于可积累样本场景；长上下文、深度推理、不可比较模态不再无效探索。
- `routingPinned` 结合 `routingPinnedScope` 复用决策；预选因容量/能力/健康失效时在授权范围内安全重选，权限/scope 变化仍严格阻断。
- 验证 text/vision 速度窗口随既有 invalidate/dispose/reset 生命周期清理；补充容量、长图文、压缩重选、预选失效与探索边界测试。实测 routing/model-status 251 pass / 1 skip，前端 54 pass，benchmark P95 3.109ms，真实模型文本/图片 Auto 均返回 pong，前后端 typecheck 通过。

## 最后一轮轻量化优化（基于 f357dc5）

- **多模态动态选模与上下文**：每轮继续由实际 ModelMessage 的有效历史、工具结果与当前输入推导 `modalities/inputTokens/tools`；新增 `text -> image -> text` 完整集成测试，验证首轮文本选择纯文本模型、图片轮切换多模态模型、第三轮仍因历史保留图片上下文而选择多模态模型，用户保持 Auto。
- **消除固定模型偏置**：`rank` 支持基于用户消息 ID 的稳定 FNV 哈希：全部绿色候选缺少可比速度样本时按哈希分散；部分绿色候选缺少/过期样本时按确定性 95% 速度优先 + 5% 轻量探索，探索候选覆盖因性能子层级位于低层的绿色模型，但全部仍经过权限、能力、上下文、健康、冷却与外发过滤。新增单测验证哈希稳定分散、5% 探索分布及 95% 主体速度优先。
- **单一选模决策复用**：Prompt 首次新任务预选把 `routingPinned` 传入 Processor/LLM，正式请求直接验证并复用该模型；发送前校验改为 `ModelRouting.validate` 校验同 key/scope/能力/健康/冷却，不再二次排序或重复探索；工具循环续轮不触发探索。新增 pin 复用集成测试。
- **多模态速度反馈**：复用现有 SpeedTracker 与滑动窗口，新增 routingSpeed 的 text/vision 双隔离窗口（仅记录显式 comparable 样本）；LLM 按输入 modalities 记录 kind，工具调用请求与不可比样本不进入 routing 窗口；ECT 与 20% 亲和性容差保持不变。新增 manager 隔离测试、text/vision 选模差异集成测试、图片请求真实记录 vision 样本且不混入 text 的测试、工具请求不产生 routing 样本断言。
- **性能与回归**：路由基准（64 候选、每模型 5 个可比样本、预热 100、采样 1000、并发 1）单独运行 **P50 0.555ms / P95 3.522ms / 最大 593.049ms**，P95 通过 ≤10ms 门禁，HTTP/状态事件增量均为 0。model-status + routing 单测/集成 **245 通过、1 跳过、0 失败**；processor 空占位专项 **1 通过**；前端模型相关 DOM **54 通过、0 失败**；前后端 typecheck 通过。
- **真实模型验证**：本机真实配置验证 Auto 文本轮选择 `deepseek/deepseek-v4-flash` 返回 `pong`，图片轮自动切换 `huoshan-2/deepseek-v4.1-flash` 返回 `pong`（临时项目隔离，未输出凭据）。
- **轻量约束**：未新增服务、数据库、HTTP 接口、主动测速、额外 LLM 调用、轮询或 SSE 连接；手动选模与现有超时安全切换逻辑未改变。

### 最新 PR 描述补充

- 支持多模态按轮动态选模（文本/图片/后续上下文），新增完整会话序列集成测试。
- 修复固定模型选择偏置：稳定消息哈希分散 + 95/5 探索；探索不降低安全门槛且覆盖性能子层，首轮预选 pin 复用避免多次选模不一致。
- 复用 Model Status 速度窗口拆分 text/vision 可比样本，工具执行与不可比样本不参与；保持 ECT 与 20% 亲和性。
- 实测：routing/model-status 245 pass / 1 skip；前端 54 pass；benchmark P95 3.522ms；真实模型文本/图片 Auto 切换均返回 pong；前后端 typecheck 通过。

## 合入前最后一轮收敛（基于 d983a25 + eb8bdf630）

- **并行工具计时**：Watchdog 增加活动工具计数；`tool()` 递增并暂停计时，`resume()` 仅在最后一个并行工具完成后恢复。新增两个并行工具测试，验证首个工具完成后仍不超时、全部完成并再次停滞才触发 `IdleTimeout`，且 `committed` 保持为真不重放工具。
- **空占位事件清理**：Processor 不再在 `text-start` / `reasoning-start` 时立即落库空 part 或发出 v2 Started 事件；改为轻量内存占位，首个非空 delta 到达时才创建 part 并发出对应事件。attempt 切换 `start` 清理未落库占位，`cleanup` 跳过未落库空占位。新增处理器专项测试验证旧尝试的空 `text-start` / `reasoning-start` 切换后不会残留空 text/reasoning part，最终消息只含新内容且无错误。
- **数据转发边界**：复核现有 Provider 权限链：`Provider.routingModels` 已覆盖 Provider 启用/禁用、凭据与 Auth 版本、Models API 授权模型集合、目录黑白名单、废弃模型与受支持适配器；Auto 客户端候选继续取已连接且可见模型。对现有 `isExternal` 标记的外部模型，前端 `autoCandidates` 与服务端 `rank` 均排除，复用现有外网模型需手动确认的边界，未新增独立权限系统。
- **冷却过滤顺序**：`rank` 增加可选 `eligible` 前置谓词，`select` 在能力/健康/速度/亲和性计算前过滤 `ModelStatus.routingEligible` 冷却模型；新增单测验证被冷却模型不会影响同层最快速度与亲和性结果。
- **基线对照**：在独立 `dev` worktree（`876429e37`）复跑 4 项 Harness 回归失败：`compaction` 的 `stops quickly when aborted during retry backoff` 在 dev 3/3 失败、当前分支 3/3 失败；`processor-effect` 的 `preserve text start time`、`estimate context when provider usage is missing`、`stop before sending when the current request alone exceeds the context budget` 在 dev 0/3 通过（3 失败），当前分支同样 3 失败。确认均为 dev 既有失败，不是本轮引入。
- **最新验证**：model-status + routing 单测/真实 SDK 集成 **238 通过、1 跳过、0 失败**；processor 空占位专项 **1 通过**；Auto 长上下文压缩 **1 通过**；前端模型相关 DOM **54 通过、0 失败**；`packages/opencode` 与 `packages/app` `bun typecheck` 通过。路由基准（64 候选、每模型 5 个可比样本、预热 100、采样 1000、并发 1）单独运行：P50 **0.548ms**、P95 **7.078ms**、最大 **472.708ms**，新增 HTTP 0、状态 sequence 增量 0，P95 通过 ≤10ms 门禁；与两次 typecheck 并行时曾测得 P95 30.227ms（资源争用），已在无并行任务时单独复测通过。

### 最新 PR 描述补充（可直接更新 PR #1306）

- Watchdog 使用活动工具计数，支持并行工具全部结束后才恢复模型空闲计时；并行工具专项测试通过。
- Processor 将空 `text-start` / `reasoning-start` 改为占位暂存，首个有效内容才落库；超时切换/清理不残留旧空片段。
- 复核并复用现有 Provider 权限与 `isExternal` 外发边界；Auto 不自动转发外部标记模型，不新增权限服务。
- 冷却模型在速度与亲和性排序前过滤；补充对应单测。
- 已对照 `dev` 基线确认 4 项 Harness 失败均为既有问题；路由基准 P95 7.078ms；专项回归、前端 DOM 与前后端 typecheck 均通过。

## 发送图片 Auto 报错修复

根因：自定义 Provider 的 `baseURL` 可能配置为完整端点（如 `https://.../v1/chat/completions`）。`Provider.probeEndpoint` 直接拼接 `/models` 得到 `/v1/chat/completions/models`，返回 404 后被记为终端不可探测，模型状态长期停在 unknown；唯一声明支持图片输入的模型被健康过滤排除，导致发送图片时报「Auto 无符合权限、可见性、能力或健康要求的模型」。

修复：探测模型列表前先剥离 `baseURL` 末尾的 `/chat/completions`、`/completions`、`/responses`、`/messages` 端点后缀，再拼接 `/models`。实际本机 `huoshan-2/deepseek-v4.1-flash` 探测 URL 变为 `https://.../v1/models`，真实探测返回 healthy（36 个模型）；`Provider.probeEndpoint` 回归新增完整端点用例，并新增 Auto 图片输入仅选择图片能力候选的集成测试。相关验证：provider-endpoint + manager 48 通过 0 失败；图片输入/超时/冷启动定向集成 3 通过 0 失败。

## 实现范围

- 在 Insight 和 Design 共用的模型选择器中，将「自动选择模型」放在「刷新」下方，并在其下方增加细分割线，沿用会话及标签页选择持久化。默认选择规则不变，Auto 不显示独立状态灯。
- 通过现有 Config、Provider、模型目录与 model-status 读取候选。严格健康分层；可比较样本使用 TTFT P50 与 TPS EMA 估算耗时，同层保持当前任务模型亲和性；数据不足使用稳定 modelKey 顺序。
- 不新增健康服务、数据库、主动推理探测、HTTP 接口、额外 LLM 分类、并行竞速或事件连接。
- 复用现有速度窗口，增加内部样本可比性标识。未知、长上下文、多模态、推理及含工具执行的性能样本不用于可信速度排序；不改变原状态灯速度判定。
- Auto 每个逻辑调用最多三次实际 SDK 发送，关闭 SDK 重试，并关闭 Processor 对 Auto 的外层重试。手动模式保留原重试路径。
- 首包及流式空闲共用等待设置，默认 60 秒，允许 15–600 秒整数。只在模型发送时开始计时；正文、推理及工具参数的有效增量重置计时，工具执行暂停计时。
- 每次尝试使用独立 AbortController。超时、目录更新、凭据撤销和用户取消会阻止旧流继续提交内容、调用工具或修复工具调用。旧凭据请求及旧探测结果不能更新新作用域健康状态。
- 复用既有 SessionStatus，恢复超过两秒才显示「正在尝试其他可用模型…」，有效进展后清除。实际模型保存在原 assistant 消息字段中，原因和耗时记入摘要日志。
- Auto 的标题任务在首个主调用释放灰色试用许可后启动；标题、压缩均解析真实模型，避免将 `auto` 发送给 Provider 或写入真实模型最近使用记录。

## 必须说明的安全边界

按用户最新要求，不再要求配置 `modelRouting.allowedModels`。Insight / Design 在请求中自动携带当前已连接、可见、可手动选择的模型 ID，作为当前调用的候选范围；服务端将其与已有 Provider 目录权限、凭据、启用状态和能力要求取交集。初选、发送前校验、备用切换及压缩均沿用该范围，客户端提供的候选不能扩大服务端权限。`candidates` 缺失时 fail-closed（零候选），不会回退为服务端全量模型；仅命令压缩等内部路径会继承同一会话既有 Auto 候选范围。

复用既有状态灯结果：绿色模型优先，未受阻断的黄色模型可作为次选；红色、未知灰色及冷却中的模型不自动调用。首次初始化路由作用域复用当前健康状态，后续凭据或目录作用域变更仍清理旧健康样本。已在模型管理中显式显示的默认隐藏模型可以参与候选，无需二次配置。

可选的配置仍只有启用开关、超时切换开关及等待时间，全部可使用默认值：

```json
{
  "modelRouting": {
    "enabled": true,
    "failoverEnabled": true,
    "idleTimeoutMs": 60000
  }
}
```

关闭 `enabled` 后隐藏入口，历史 Auto 选择提示手动选模。列表为空时禁用入口并提示连接模型，不要求配置候选名单。

当前 Harness 会即时持久化推理、正文及工具参数，没有可证明安全的片段替换事务。因此本版只在尚未提交内容、未开始工具执行时恢复；已经提交的推理、正文、未完成工具参数均保留并停止，不透明删除或重放。已执行工具的当前调用不会自动切换，正常下一 Step 沿用原 Harness 生命周期。

401、额度耗尽、安全拒绝、403、400、离线及未知本地错误不自动绕过。429 遵守 Retry-After；502/503/504 和无响应超时只在安全边界内恢复。未知灰色模型不参与自动调用，失败候选短暂冷却。未验证适配器及自定义 fetch 不参与 Auto；首版备用模型要求相同 SDK 协议，避免复用不兼容的预处理上下文。

## 首条消息发送后消息区空白：修复与真实页面验证

根因是 Design 已有渐进挂载窗口的时序：空会话先完成首屏加载时 `mountedCount=0`，首条用户消息随后通过 SSE 到达，但挂载 effect 只依赖会话 ID 与加载状态，不再初始化窗口；数据库已存有用户消息及正常结束的模型回复，页面却不挂载任何轮次。Auto 准备阶段的异步等待暴露了这个窗口。

本次只修改 Make 页该 effect：增加可见消息数量依赖，在同一会话从空内容变为有可见消息且窗口仍为 0 时重新初始化；保留非零窗口的既有行为、首屏 8 轮和后台回填 10 轮限制。没有改动模型路由、权限、健康判断、后端调用，也没有增加生产网络请求或定时器。

在用户现有 Electron Dev 应用中通过 agent-browser/CDP 验证，不启动、重启或关闭应用：先只读确认数据库已有消息；在原空白页面触发现有滚动处理后立即显示用户消息与回复，验证挂载窗口问题；热更新修复后，新建测试会话、保持「自动选择模型」并发送一条 `hi`，无需额外滚动即可显示用户气泡及真实上游回复。随后切回原会话，内容也正常显示。截图保存在本地 `artifacts/auto-model-routing-v5/first-message-verified.png`，未随代码上传。

现有消息可见性、SSE reducer、选模、标签页回归 **46 项通过，0 失败**；app 包内 `bun typecheck` 通过，`git diff --check` 通过。本次没有重新测量后端选模耗时或完成长历史页面性能基准，原挂载上限保持不变。

## “无符合要求的模型”修复与实际验证

修复三个可复现的兼容问题：

1. Insight / Design 路由没有 `:dir`，状态灯原先读取服务默认目录，而会话使用用户当前项目目录。现复用 `useProjectDir()` 对齐健康状态快照、刷新及 SSE 过滤；切换项目会清除旧目录状态。其他带 `:dir` 路由保留原规则。
2. 远程目录缺少 modalities 时，前端按文本模型显示，服务端却将文本输入/输出能力设为 false；缺少限额时的 `0` 又被 Router 当作硬上限。现与既有手动调用对齐：缺省仅补文本能力，未知限额沿用现有输出预算规则，明确声明的输入/输出/上下文限额与多模态能力仍严格检查。
3. Models API 的 60 秒刷新缓存过期，不等于已有 Provider 权限撤销。Router 现复用同一账号/配置代次内已接受的 Provider 目录，不新增 HTTP 请求；账号或配置代次变化后拒绝旧目录，新鲜目录中的权限限制仍生效。

本地实际验证：后端 103 通过、1 个独立性能用例跳过、0 失败；前端 6 个真实组件/上下文 DOM 测试和 48 项选模、变体、健康状态及标签页回归全部通过。新增真实 SDK 本地集成测试验证远程目录省略 modalities/limit 时成功发送，并验证刷新 TTL 过期后仍能选模、选模不触发目录 HTTP、账号切换后旧目录零发送。两种页面均验证了健康状态目录跟随当前项目切换。app / opencode 包内 `bun typecheck` 均通过。

独立 64 模型缓存选模基准：预热 100 次、1000 次采样、每模型 5 个可比样本、并发 1；P50 **0.491ms**、P95 **2.635ms**、最大 **490.875ms**，新增 HTTP 0、状态 sequence 增量 0。日志以 `no-candidate-` 开头保存。没有调用真实业务上游或重启应用/服务，实际用户环境仍需更新代码后复验。

## 本轮简化候选与菜单调整：实际测试

- 后端功能、安全、健康状态、计时与真实 SDK 本地集成：100 通过，1 个专用性能用例跳过，0 失败。覆盖无候选名单配置、可见范围内的备用切换、空范围零发送、灰灯零发送，以及权限错误、取消、超时、工具副作用等既有门禁。
- 前端：4 项真实组件 DOM 测试和 36 项选模/变体/标签页回归通过。验证「刷新」区域在入口上方、入口下方存在分割线、「自动选择模型」名称、选中状态、切回手动模型，以及 Insight / Design 的选择保存与恢复。
- app / opencode 包内 `bun typecheck` 通过；重新执行 `./packages/sdk/js/script/build.ts` 生成候选范围的可选请求类型，并移除旧候选名单配置类型。
- 单独性能回归：64 个健康候选，每模型 5 个可比样本，自动携带 64 个可见模型 ID，预热 100 次、采样 1000 次、并发 1；P50 **0.470ms**、P95 **2.731ms**、最大 **543.577ms**。新增 HTTP 请求 0，状态 sequence 增量 0。仅测服务端缓存选模，不代表真实上游或完整页面性能。

本轮日志以 `simplified-` 为前缀保存在原日志目录。重型类型检查与计时用例并行时曾出现 3 项失败及 2 个跨用例错误（包含超时和取消时序）；保留在 `simplified-functional-contention.log`。取消测试已改为确认 SDK 请求实际到达后再取消，避免固定 150ms 假设。上述最终 100 通过的结果来自类型检查结束后的单独重跑。首次初始化路由作用域复用绿灯的回归也已通过。

没有启动或重启应用/服务，没有调用真实业务上游，也没有完成整页浏览器验收。本轮按用户新要求取代旧的额外候选授权名单规则；以下为前几轮实现的历史测试记录。

## 首轮实现测试（历史记录）

所有测试从包目录执行，测试运行时为仓库固定的 `bun@1.3.13`。类型检查使用包内 `bun typecheck`。

| 检查 | 实际结果 |
|---|---|
| 后端功能、安全、假时钟、速度窗口、请求跟踪及 SDK 集成 | 97 通过，1 个专用性能用例在功能套件中跳过；0 失败 |
| 最后补充的旧作用域结果隔离及 RequestTracker 回归 | 54 通过，0 失败 |
| 前端选模、变体、模型状态、目录、会话及标签页回归 | 73 通过，0 失败 |
| 专用路由性能用例 | 1 通过，0 失败；绿色候选完整路径 P95 9.528ms |
| opencode / app 类型检查 | 包内 `bun typecheck` 通过；输出保存在日志目录 |
| SDK | 已执行 `./packages/sdk/js/script/build.ts`，生成 Config 中的 modelRouting 类型 |
| 差异检查 | `git diff --check` 通过 |

### Insight / Design 入口调整补测（首次入口调整，历史结果）

实际执行共 39 项，全部通过：4 项真实 Solid/Kobalte 组件 DOM 测试，以及 35 项选模、变体、排序和标签页回归。验证 Auto 位于具体模型列表之前、点击后的逻辑模型及回调、输入框名称、选中勾选、切回手动模型、未授权时禁用、feature flag 隐藏及 Provider 限定；分别验证 Insight 与 Design（内部标签名 make）的 Auto 选择持久化和新对话恢复。`bun typecheck` 通过。前端 DOM 测试注入模型状态和语言上下文，没有调用真实上游或完成整页浏览器端到端验收。

日志为 `auto-entry-dom.log`、`auto-entry-regression.log` 和 `auto-entry-typecheck.log`。本次入口调整只复用配置与本地状态读取，不增加网络请求、轮询或计时器；没有重跑后端性能基准。

本地集成使用 `Bun.serve` 及真实 Provider SDK，不替换 `streamText` 或工具执行实现。已实际验证：503 合法备用、429 冷却、三次发送上限、未授权零发送、不兼容图片零发送、403/400 零绕过、手动模式不切换、15 秒首包超时、已有正文后停止且保留正文、取消后无备用发送、未知模型并发门控、凭据撤销、工具副作用只执行一次，以及两秒恢复提示的出现和清除。

假单调时钟验证 15/60/120/600 秒边界及休眠唤醒保护。短周期流测试验证持续有效输出延长等待、空增量不重置、迟到内容隔离、取消后工具调度被拒绝。图片、嵌套截图、工具协议、上下文及输出预算、健康分层、性能过期和配置非法值均有确定性测试。

### 既有回归并未全绿

首次扩大回归执行 324 项：282 通过、42 失败，其中两项插件配置用例涉及依赖安装并长时间阻塞。对比时排除这两项，其余相同的 322 项使用相同依赖及生成的 `models-snapshot.js`：

| 版本 | 通过 | 失败 |
|---|---:|---:|
| 修改前 HEAD | 279 | 43 |
| 当前版本 | 281 | 41 |

失败名称集合对比没有发现当前版本独有的失败。HEAD 额外的两个 Harness 失败涉及中断/时序，不能据此宣称本次修复或性能提升。共同失败主要涉及旧模型目录夹具与现有 Provider/LLM 用例，以及 Harness 计时/上下文用例。完整失败名称和日志随报告保存。

最初导出的 HEAD 缺少 Git 忽略的生成模型快照，出现不可比结果；已同步同一快照重跑，以上采用同步后的结果。不能把这次“未发现新增失败”表述为全量回归通过。

## 性能测量与限制

环境：macOS Darwin 22.6.0，x64，Intel i5-7360U 2.30GHz，4 个逻辑 CPU，8 GiB 内存。测量对象是服务端内存缓存 Selector，不含 Provider 初始化或上游网络。64 个候选，预热 100 次，采样 1000 次，并发 1；固定文本上下文，无额外 HTTP/LLM 调用。

早期未知健康候选的单独测量：P50 **0.344ms**、P95 **1.143ms**、最大 **265.698ms**；选模阶段新增 HTTP 请求 **0**、状态 sequence 增量 **0**。最大值体现宿主调度长尾，不能从 P95 推导最大延迟保证。

同时运行 HEAD/当前完整回归和类型检查时，同一未知健康候选测量曾出现 P95 **50.230ms**、最大 **1946.999ms**。这一失败结果保留在日志中。专用性能测试通过 `OCTO_ROUTING_BENCH=1` 单独运行，避免把重型检查争用误当成普通功能测试失败。

最终另以 **64 个绿色候选、每模型五个可比性能样本** 验证完整排序路径，预热及采样数量相同：P50 **0.575ms**、P95 **9.528ms**、最大 **974.548ms**，新增 HTTP 请求 **0**、状态 sequence 增量 **0**。P95 通过 10ms 门禁，但接近阈值；该主机存在明显调度长尾，不能据此承诺其他负载与设备的性能。原始结果在 `performance.log`。

没有完成真实获授权上游服务的至少 30 次可比任务评测、端到端耗时/质量 Benchmark、Renderer 帧率与 SSE 全链路性能测量，也没有进行完整产品界面人工点击验收。本次不宣称任务耗时降低 20%、恢复率达到 95%、切换开销 P95 达到 500ms 或真实服务发布验收通过。

## 日志与复现

原始结果位于 `artifacts/auto-model-routing-v5/`，包含功能、安全、前端、性能、类型检查、HEAD/当前回归及失败名称对比。测试数据为本地测试模型与固定短文本，未调用真实业务模型。

```bash
# packages/opencode
bunx --bun bun@1.3.13 test --timeout 30000 \
  test/session/model-routing.test.ts test/session/model-routing-integration.test.ts \
  test/model-status/manager.test.ts test/model-status/speed.test.ts test/model-status/tracker.test.ts
bunx --bun bun@1.3.13 test --timeout 30000 \
  test/model-status/manager.test.ts test/model-status/tracker.test.ts
OCTO_ROUTING_BENCH=1 bunx --bun bun@1.3.13 test --timeout 30000 \
  --test-name-pattern 'warm cached routing' test/session/model-routing-integration.test.ts
bun typecheck
```

发布前仍需解决或确认既有回归失败，完成真实模型质量与全链路性能验收，再按 V5.0 进行主动选择 Auto 的内部灰度。回滚可关闭 `modelRouting.enabled`，保留手动选模和历史消息。
