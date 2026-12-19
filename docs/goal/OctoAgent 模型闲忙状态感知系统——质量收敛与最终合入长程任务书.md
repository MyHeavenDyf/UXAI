# OctoAgent 模型闲忙状态感知系统——合入后质量收敛与后续提交评审长程任务书

> 任务类型：端到端自主开发、测试、修复、验收与交付。禁止仅修改文档或在阶段之间等待用户输入“继续”。
>
> 前提变更（2026-12-16 20:59 复核）：PR #1270 已以 `d97ea351` 合入 `dev`（merge commit `e0b2600b4`），本任务书由“合入前收敛”改为“**合入后收敛**”。所有修复以**新 PR** 提交；Agent 不得自行合并、不得直接改 `dev`、不得自行回滚已合入提交。

## 1. 背景与评审基线

> 基线时效说明：§1.1 是撰写本任务书时的取值，§1.2 是 2026-12-16 20:04 的复核结果，§1.3 是 2026-12-16 20:59 的复核结果（**PR 已合入，以 §1.3 为准**）。三者都会继续过期，执行时必须以重新 fetch 后的实测为准，不得直接引用本节数字作为验收依据。

### 1.1 原始评审快照（可能已过期）

- 仓库：[MyHeavenDyf/UXAI](https://github.com/MyHeavenDyf/UXAI)
- PR：[1270](https://github.com/MyHeavenDyf/UXAI/pull/1270)
- 工作分支：`feat/model-status-awareness`；目标：`dev`。
- 2026-12-16 本次查询 Head：`d97ea351d545d1be04aac1258963150d347d0b22`，与上一轮相同；分支比较返回 identical，未取得用户所述新提交。
- dev（当时）：`426aa2d144f8c636341e70e17e36125bf87c5a35`；当时 ahead 15 / behind 0。
- PR 累计 15 个提交、76 个文件、+7806/-141。GitHub mergeable=true 不代表质量通过。
- 开发者报告：代码提交 `2791796d4` 本地服务端 147 pass/0 fail，前端 16 pass/0 fail，两个包 typecheck 通过；并非本次独立实跑证据。
- 当时 CI：typecheck [queued](https://github.com/MyHeavenDyf/UXAI/actions/runs/49784283804)、unit+e2e [queued](https://github.com/MyHeavenDyf/UXAI/actions/runs/49784283817)、nix-eval [queued](https://github.com/MyHeavenDyf/UXAI/actions/runs/49784283888)、storybook [pending](https://github.com/MyHeavenDyf/UXAI/actions/runs/49784284148)。
- 静态功能完成度粗估 97%：这是评审者的主观估计，不是质量评分、测试通过率或验收指标，不得在任何报告中引用为完成度。当时结论为“暂不建议合入”（该结论已被 §1.3 的合入事实覆盖）。

### 1.2 复核结果（2026-12-16 20:04，仍需执行时再核）

- PR Head 仍为 `d97ea351d545d1be04aac1258963150d347d0b22`；`gh pr view 1270` 与 `git ls-remote` 一致，15 commits / 76 files / +7806 / −141 与 `git diff origin/dev...origin/feat/model-status-awareness` 一致。
- **dev 已前进**：`origin/dev` 现为 `ca6af31c7818efb52c67744766f14419a16a0898`，分支变为 **ahead 15 / behind 25**（已被 §1.3 覆盖：PR 随后合入 `dev`）。
- PR `mergeable` 现为 `UNKNOWN`（原为 true），需在同步最新 dev 后重新计算。
- CI 七个 job（unit linux/windows、e2e linux/windows、typecheck、nix-eval、storybook build）**全部 pending**，无一成功；run `49784283817` 同时包含 unit 与 e2e 四个 job。
- PR 描述仍写“106 pass / 0 fail”“11 pass”，与 `d97ea351` 提交信息中的 147/16 口径冲突，§10 需同步修正。
- 本任务书引用的“任务书 v2”（`docs/goal/OctoAgent 模型闲忙状态感知系统——长程开发任务书.md`）在 origin 所有分支的 `docs/` 下均不存在，本地工作区也没有；§2 与 S0 已改为不依赖它。

### 1.3 复核结果（2026-12-16 20:59，PR 已合入）

- **PR #1270 已 MERGED**：`mergedAt` 2026-12-16T12:17:32Z（20:17 +08），`mergedBy` Juncl，head `d97ea351`，merge commit `e0b2600b4`（= 当时 `origin/dev` tip）。即 T1/T4 两个 P1 尚未修复的状态已经进入 `dev`。
- **合入时 CI 未通过**：`d97ea351` 的 typecheck / test / nix-eval / storybook 四个 run 至今仍是 `queued` / `pending`，另有 `pr-standards` 为 `completed/startup_failure`；原门禁 B“queued / pending 不算成功”在合入时并未被遵守。
- **两个后续提交不在 `dev`、也不在已合入的 PR 内，且无任何 CI run**：
  - `490f02aa0` feat(model-status): 基于本地实测速度的颜色反馈（P1+P2+P3），17 文件 +697/−7
  - `17a2e493e` fix(model-status): 模型列表未命中时给出可操作的灰色提示（新增 `MODEL_NOT_LISTED`）
  - 分支 head 现为 `17a2e493e`；`git merge-base --is-ancestor` 确认两者均 NOT IN `origin/dev`。
- `origin/dev` 现为 `e0b2600b4`（含本次合入），分支 **ahead 2 / behind 26**。
- **T1–T7 在 `17a2e493e` 上一条都未关闭**（逐条复查）：T1 `nextHealth()` 在 `modelIds` 为 `undefined` 时仍返回 healthy（`17a2e493e` 只把“列表可解析但未命中”的 reason 由 `STATUS_UNKNOWN` 换成 `MODEL_NOT_LISTED`，核心缺陷未动）；T2 错误体仍是无上限 `response.text()`；T3 `health.ts` 仍 `consecutiveFailures + 1` 且 refresh 按墙钟比较 `retryAfter`；T4 前端 catch 仍无条件 `setConnected(false)`、无 generation / AbortController，store 仍无条件 `setStore("connected", true)`；T5 sequence 仍 `Number(...)` 未校验有限非负整数；T7 `subscribeProviderUpdated` 仍 `if (unsubscribers.has(ctx.directory)) return`。
- 新增的范围外功能（speed 反馈）见 T8。

本任务书以可见 SHA 为基准，执行时必须重新 fetch origin，记录真实 HEAD 和 dev SHA。若已有更新，逐项核验修复及测试，已满足验收的任务直接关闭，禁止重复重构。不得强制覆盖其他人的提交。

## 2. 最终 Goal 与边界

在保留现有四态圆点、真实请求采集、Provider 探测、多窗口同步和功能开关的前提下，于 `dev` 已合入 `d97ea351` 的基础上完成 T1–T7 的修复与回归、T8（speed 反馈）的评审与最小修正，保证状态可信、故障自愈、资源有界、原有核心业务无性能回归。产出以**新 PR** 提交并完成可独立执行的验证（门禁 A）；依赖 CI、Windows 实机与维护者决策的门禁（B）要么取得真实验证证据，要么由维护者署名豁免，要么如实标记为阻塞。

不新增推理请求、数据库表、独立 Server 或 IPC；不改变正常模型选择和调用策略，不以红色状态禁止用户选择模型。不扩大 L1/L2 探测范围，不进行无关架构重构。不输出凭据、请求正文或用户隐私到日志。

术语约定（v2 不可得时的本文件定义）：**L1** = 真实请求生命周期采集（`tracker` 的 begin / sent / first-token / end，不产生任何额外网络请求）；**L2** = Provider 轻量探测（仅对 `PROBEABLE_NPM` 白名单 SDK 发 `GET /models`，不发推理请求）。若执行环境能取得任务书 v2 且定义不同，以 v2 为准并在 `DECISIONS.md` 记录差异；取不到时按本约定执行，不得因术语歧义扩大探测范围。

契约边界：保持既有 SDK/HTTP 契约——既有字段的语义与形状不变；确需新增字段时必须是**向后兼容的可选字段**，旧 sidecar / 旧前端缺该字段时必须照常工作，同步重新生成 SDK，并在 `DECISIONS.md` 记录理由与兼容性说明（与 T4 的 epoch 决策一致）。

speed 反馈的范围约定：`490f02aa0` 新增的本地速度反馈属评审基线之后出现的**范围外功能**。本任务只做评审、缺陷修复与处置建议，**不为其扩展功能、不自行调整默认开关、不自行回退**；保留 / 默认关闭 / 回退由维护者决定并署名记录（见 T8）。

## 3. 已关闭或基本关闭的事项

逻辑 requestID 重试复用、探测任务先注册后执行、GlobalSDK 响应式连接状态、按 taskId 清理 checking、功能关闭隐藏圆点、模型列表逐模型核验、成功响应流式上限、403 非确定性错误不永久缓存、快照指数退避、Node crypto 替代 Bun 全局。不得把这些改进回退；但下述边界条件尚需闭环。

三点限定：

- **“同步 dev”已被合入事实取代**：PR #1270 已合入 `dev`（§1.3）。分支上剩余的两个提交（`490f02aa0`、`17a2e493e`）不在 `dev`，需走新 PR，并在最新 `dev` 上重新同步与回归。
- **“unknown 不计连续失败”只关闭了一半**：`manager.recordFailure()` 侧已修复，但 `health.nextHealth()` 侧对 unknown 仍累加 `consecutiveFailures`，属 T3 未闭环项，不得在报告中宣称已关闭。
- **已合入的缺陷对所有 `dev` 用户暴露**：`e0b2600b4` 之后 T1（弱探测假绿）与 T4（前端代次竞争）处于生效状态。是否需要临时缓解（例如建议关闭 `model_status.enabled`）只能作为**建议**提出，由维护者决定；Agent 不得自行改配置、发布或回滚。

## 4. 阶段计划与执行权重

| 阶段 | 权重 | 任务 | 退出标准 |
|---|---:|---|---|
| S0 | 5% | 最新代码与基线核验 | 固定 SHA、测试/性能基线与问题复现 |
| S1 | 20% | 探测证据与响应资源安全 | 所有误标绿和超限反例通过 |
| S2 | 25% | 前端状态同步与生命周期 | 目录切换、断连、卸载、乱序集成测试通过 |
| S3 | 25% | 鉴权一致性与多目录性能 | 鉴权 parity、资源有界、性能达标 |
| S4 | 20% | 全量回归及桌面验收 | 新 PR 候选 SHA 的 CI 与平台证据齐备 |
| S5 | 5% | 文档、回滚及交付 | 可复核的最终报告；阻塞项、扩展集未执行项与门禁豁免记录齐备 |

权重仅用于排期与进度管理，不代表当前 PR 实现比例，也不用于折算完成度百分比。完成度以 **T1–T8 八项任务为分母**，每项标记“已关闭 / 部分关闭 / 未关闭”并附证据；报告中同时给出 T 项矩阵与阶段进度。T8 横跨 S2（UI 语义）与 S3（开销 / 配置 / 生命周期），不单独增加阶段权重。S1/S2 可并行，S3 依赖 S0 与 S1 的协议确定（见 T4 的 epoch 决策）；S4 在修复提交（新 PR）就绪后执行，S5 最后完成。

## 5. S0：建立可复现基线

1. `git fetch origin`；核查工作区、HEAD、origin/dev、PR diff，保护未提交修改。选择合并或 rebase 时遵守团队约定，不擅自 force push。
2. 阅读 `docs/goal/model-status-awareness/` 全部文档，对照本文件的每项问题检查最新实现和测试。任务书 v2 在仓库中不存在：能取得则以它为准并在 `DECISIONS.md` 记录来源与差异；取不到不得阻塞，按本文件 + PR 描述 + `docs/goal/model-status-awareness/` 执行，并把“v2 不可得”记入 known-issues。
3. 建立 `dev`、原 PR HEAD、修复后 HEAD 三组可比较环境，同一硬件、同一配置、同一 mock Provider 数据、同一日志级别。记录 Node/Bun/Electron 版本和 OS。
4. 记录已知基线失败的测试名称及失败断言，不仅比较失败数量。新增失败一律阻塞。
5. 性能基线包含启动、目录关联、首个会话发送 hi、状态接口、SSE、日志增量、CPU/RSS 与网络探测数量。记录既有 Windows 卡顿现象，但不得预先认定本 PR 是根因。
6. `dev` 已领先本分支 26 个提交（含 PR #1270 的合入提交）：核验交叉改动（尤其 `provider/provider.ts` 的 stub provider 探测端点、`packages/sdk/js` 生成物、`packages/app` 共享组件），确认在新 PR 分支上同步后 typecheck 与相关回归仍通过。
7. 以 `dev` 合入点 `e0b2600b4` 为新基线：确认 `dev` 上 model-status 的实际行为与本任务书的证据一致（合入后 T1/T4 处于生效状态）；确认两个后续提交（`490f02aa0`、`17a2e493e`）是否已开新 PR、是否有 CI；把“PR 合入时 CI 未绿、`pr-standards` startup_failure”作为既成事实记录，并在报告中说明其影响与建议。

## 6. S1：探测准确性和资源安全

### T1 [P1] 不完整模型列表不能证明可用

证据：`packages/opencode/src/model-status/probe.ts` 中 HTTP 200 即返回 healthy，`readModelIds()` 在超限、解析失败、流读取失败时返回 undefined；`health.ts` 的 `nextHealth()` 在 modelIds 缺失时仍返回 healthy。反例：200 HTML 登录页、空对象、截断 JSON、响应体超限、headers 已返回但 body 超时。

修复：区分 endpoint reachable、model listed、真实 inference success；不可解析/超限/超时不能刷新绿色健康证据，缺少可信模型证据时显示 unknown；若已有未过期的真实推理证据，不得被弱探测无条件降级或延长其有效期。明确绿色含义为最近的可信观测，而非实时服务负载或保证推理成功。保留真实请求 active/queued 的既有优先级。

证据合并规则沿用 `engine.ts` 既有模型（`definitive` 标记、`healthConfidence`、`checkedAtMono` / `retryAfterMono` 单调新鲜度），不另起一套优先级；若确需调整，必须在 `DECISIONS.md` 说明与现有状态机的关系。

`isModelListed()` 虽已修复两侧不同 vendor 的尾段误匹配，但单侧前缀、大小写归一仍可能混淆模型。默认精确匹配真实 API ID；仅有 Provider 明确规则或受验证别名时才允许归一；歧义一律 unknown。

验收：200 HTML/{}、非法 JSON、超限、读取超时、同名不同 vendor、单侧前缀歧义、大小写敏感 ID、有效列表命中/未命中、真实推理成功后弱探测等测试通过。更新旧测试中“不可读列表保持绿色”的预期，并说明语义变更。

### T2 [P2，合入前] 统一限制成功与错误响应体

证据：`probe.ts` 成功体已流式限制 5 MiB；错误体仍调用 `response.text()`；读取成功体异常被吞成 undefined。HTTP headers 延迟不等同于整个探测完成时间。

修复：统一 bounded reader，成功体上限 5 MiB、错误体建议 64 KiB（可按现有配置调整并记录）；按实际字节计数，不信任 Content-Length。超限立即取消，不保存超限 chunk；读取超时明确归类，不把取消当成功；处理 reader lock、取消失败、外部 abort，避免等待取消无限挂起。对自定义 fetch/stream 不遵守 signal 的场景设置有界任务生命周期。脱敏后才允许输出有限诊断文本，不因截断泄露凭据。区分 TTFB 与总耗时。

验收：无 Content-Length、伪造长度、chunked、多字节、超大错误 HTML、body 永不结束、用户取消、超时、正常响应均有确定性测试；不产生额外推理；内存不随无限响应增长。

### T3 [P2] 保守处理未知错误与探测退避

证据：`health.ts` 的 `nextHealth()` 对未显式处理的 classification（含 unknown）仍增加 consecutiveFailures；refresh 仍按墙钟 retryAfter 比较。403 有证据才标红是正确方向；不确定 403 不应永久停探。

修复：unknown/ignore 不累计 Provider 故障，不覆盖更强证据；重试窗口使用单调时钟，404/405 永久缓存需有明确 endpoint 不支持依据，否则使用可恢复的 TTL 或配置变更失效；普通 403 不误标红。测试墙钟回拨/快进、无分类错误、临时 404 恢复、403 WAF/凭据失效。

同类问题已出现在新增的 speed 模块（样本 `at: Date.now()` 与 `staleMs` 按墙钟比较），一并纳入 T8。

## 7. S2：前端状态同步与生命周期

### T4 [P1] 快照请求 generation、目录与连接代次隔离

证据：`packages/app/octoapp/context/model-status.tsx` 的 `fetchSnapshot()` 只在成功路径用 ifVersion 校验，catch 无条件 setConnected(false) 和 scheduleRetry；卸载仅清 timer，不取消请求。目录 A 的旧失败可污染目录 B。成功路径已有 `ifVersion` 校验、且目录切换与断连都会 bump `store.version`，因此“旧成功覆盖新状态”多已被挡住——真正未防护的是两条路径：catch 路径无任何代次校验；`model-status-store.ts` 的 `applySnapshot` / `applyUpdate` 无条件 `setStore("connected", true)`，缓冲或迟到的 SSE 事件可把已断连的客户端重新置为已连接。重试定时器在切目录/卸载时会被清理，但已发出的请求不会被取消。初始/断连状态不能由迟到 HTTP 或缓冲 SSE 自行置为已连接。

修复：建立 directory + epoch + request generation；每次新代次取消旧请求，用 AbortController 或 SDK 支持的 signal，所有成功、失败、finally、重试回调都核验所属代次及 disposed。单飞快照，合并触发；断连暂停、重连立即恢复、退避带抖动并封顶。明确 transportConnected 与 snapshotReady/freshness 分离；不允许旧 HTTP/SSE 修改真实连接状态。清理所有定时器与订阅。

epoch 决策（避免与 §2 契约边界冲突）：默认 epoch 为**客户端连接代次**，服务端 wire 契约不变、不新增字段；仅当 S0 复现证明客户端代次不足以区分服务重启时，才允许新增**向后兼容的可选** epoch 字段，并同步重新生成 SDK、在 `DECISIONS.md` 记录理由与兼容性说明。禁止改变既有字段语义，禁止让缺字段的旧 sidecar / 旧前端失效。

基线协议：同一 epoch 内 sequence 不回退；新 epoch 允许归零；建立基线期间缓存有界增量，按序重放高于快照 sequence 的事件，溢出触发重拉；不能简单丢弃快照之前收到但实际更新的增量。避免持续事件导致 100ms 强制重试风暴。目录为空时不得混用各目录的状态。

验收（必须是 Context/GlobalSDK 集成测试，不仅 store 单测）：A 请求延迟失败/B 成功；A 延迟成功/B 成功；SSE 断开后旧 HTTP 成功；旧 SSE 缓冲；服务重启 sequence 归零；首屏 SSE 先于 HTTP；快照失败自动恢复；重试时切目录；组件卸载后迟到响应；连续切换目录；恶意畸形 sequence/availability。所有旧代次响应不得更新状态、checking 或安排 timer。

### T5 [P2] 功能开关、checking 与 UI 容错

检查 snapshot enabled 与实时配置关闭/恢复的一致性；关闭后不探测、不显示状态点/刷新，不影响选择模型。旧 sidecar 404 时识别不支持并停止高频重试。检查多个 taskId 并发、取消、丢失 completed、重连期间在飞任务的 checking 恢复；全局刷新避免重复请求。对 wire schema 严格校验合法状态和有限非负整数 sequence；事件异常不阻断全局 SSE。键盘导航、浅色/深色主题、长模型名、Tooltip 不回归。若触屏 Tooltip 保留缺口，在验收报告中明确，不宣称完成。

已知反例（必须先复现再修）：事件与快照的 sequence 用 `Number(properties.sequence ?? 0)` 转换，未校验有限非负整数，`NaN` 会写入 store 并使后续 `sequence <= store.sequence` 判断永久失效；功能关闭后重新开启时，新 checker 必须能重新订阅 `provider.updated`（现状见 T7）。

## 8. S3：鉴权一致性与性能优化

### T6 [P2，若证实错误凭据或跨账号污染则升 P1] 探测最终鉴权一致性

证据：`providers.ts` 在 `probeEndpoint()` 后执行 `chat.headers`，前者已生成 Octo-Authorization；插件可能覆盖 Authorization 或修改 model.headers（当前传副本，但删除字段不一定同步回最终 headers），虚拟 session/message 与真实调用有区别。按 Header 名存在判断凭据也可能接受空值。

修复：核对 `session/llm.ts`、`provider/provider.ts` 与 `plugin/model-headers.ts` 的真实 Header 构造顺序，复用最终鉴权归一函数，大小写无关覆盖、移除、非空凭据检查，最后生成 Octo-Authorization；插件不支持探测上下文时保守降级 unknown，不能静默假绿。不要用伪造真实用户 message/session 或共享全局临时凭据。明确安全的 probe-specific header hook 或共享纯函数，避免任意业务 chat hook 副作用。

检查探测 groupKey 是否包含最终有效 URL、SDK、凭据/租户指纹、fetch/dispatcher 身份；凭据变化立即失效旧结果。同 Provider 不同账号、端点、header 的 401/额度错误不得污染其他模型（检查 manager.recordFailure 的 providerID 级传播）。配置并发下保持目录/账号隔离。

验收：昇腾、Octo、自定义 OpenAI-compatible mock 捕获真实推理和探测的最终请求 Header（仅断言必要字段，不记录值）；插件覆盖/删除 Authorization、空头、不同账号、凭据刷新、插件异常、不同 fetch/dispatcher 测试通过。真实 Provider 仅经授权验证，不额外消耗 Token。

### T7 [P2，性能门禁] 多目录与插件调用开销

证据：`providers.ts` 的 `syncWith()` 每次查询执行 `listTargetsWith()`，逐模型串行解析端点及调用插件；`health.ts` 每目录独立 timer，启动分批 refresh 又反复扫描全部模型，可能放大已访问多目录场景的 CPU、网络及日志开销。该风险尚未实测确认。

实施要求：
- 状态读接口只读已注册状态/缓存；模型注册与探测目标解析解耦，不阻塞首屏和正常 LLM 链路。
- 在探测专用路径尽早过滤不支持 SDK；仍注册非白名单模型供真实调用采集。
- 按目录、配置版本、凭据版本及有效端点缓存；配置/Provider 变化失效，合并同一版本在飞扫描；禁止跨账号共享敏感缓存。
- 进程级有界并发与队列、必要时跨目录安全去重；取消等待任务不再发网络请求。控制周期任务数、后台无用目录清理、退避抖动和日志频率。
- 检查停止/销毁/重新开启后旧 checker 回调及订阅残留：`subscribeProviderUpdated` 以 `ctx.directory` 为键且 `if (unsubscribers.has(ctx.directory)) return`，而 `stopChecker()` 不退订——checker 被 stop/替换或功能关闭后重新开启时，**新 checker 永远收不到 `provider.updated` 失效通知**（配置改了也不再重探）；`stop()` 唤醒所有 waiter 后，`withSlot` 仍会进入 `probe()` 发出网络请求（`runGroup` 只在 probe 返回后才检查 `stopped`）；旧 finally 不得重建已销毁目录状态或清理新 task。每条先写复现用例再修。
- 核对 tracker 超时清扫与 failedRequests 清理，长任务不应仅因运行超过固定 TTL 被误认为结束；以真实生命周期/心跳区分活跃与孤儿请求。
- speed 模块的开销与生命周期（详见 T8）：`manager.speedInput()` 在每次状态合成与 `metrics()` 中调用 `SpeedTracker.evaluate()`，而 `evaluate()` 在 stale 时会改写内部状态并对窗口样本重新排序；`state.speed` / `state.probeSpeed` 按 modelKey 累积。需评估 100 模型 × 高频合成下的 CPU 开销、窗口是否真正有界、目录销毁与模型下线后是否清理。

性能实验矩阵（建议新增验收口径，执行时记录并固定）：

| 维度 | 场景 |
|---|---|
| 目录 | 1、10、30 个已关联目录；冷/热启动；有历史会话目录与新目录 |
| 会话 | 每目录 0、10、50 个历史会话；新目录首次发送 hi；连续新建 3 个会话 |
| 模型 | 10、50、100 个模型；不同端点与鉴权混合 |
| 网络 | 正常、慢响应、断网、403/429/500、超大响应 |
| 进程 | macOS/Windows Electron，单窗口/双窗口，feature flag on/off |

执行规模约束：上表全量组合在数百量级，不得要求一次跑完。**最小必测集（Agent 必须完成）**：目录 1 / 10（含冷启动与新目录首次 hi）、每目录 0 / 10 个历史会话、模型 10 / 50、网络正常 / 慢响应 / 断网 / 403、macOS 单窗口与双窗口、feature flag on / off。**扩展集（资源允许时执行，缺失须在报告中写明原因与影响）**：30 目录、50 会话、100 模型、429 / 500 / 超大响应、Windows 平台、60 分钟浸泡与多次目录切换。

采用固定 mock Provider 控制首 token 延迟；最小必测集每场景至少预热 5 次、正式采样 30 次，扩展集可降为预热 3 次、采样 10 次但必须记录实际次数；报告 P50/P95/max 与错误率，记录测量方法和原始数据。建议性能门禁（本任务新增建议，不是已实测结果）：热态状态查询 P95 ≤100ms；正常请求链路新增同步开销 <1ms（测完整采集路径，不仅 tracker 微基准；PR 描述中的 0.33µs 是 tracker 微基准，不可直接对照）；状态更新 P95 ≤1s；核心启动/新建会话/首条消息 P95 相比同环境 dev 增量不超过 max(5%,50ms)，超出必须定位并经明确验收；额外推理请求=0。全局探测并发不超过配置上限，重复相同有效探测组无重复在飞任务；最小必测集内无持续增长的 timer/订阅/在飞请求或内存泄漏迹象（60 分钟浸泡属扩展集）。日志记录聚合计数和耗时，不逐模型高频打印敏感内容。

证据落盘：原始数据写入 `docs/goal/model-status-awareness/perf/<YYYYMMDD>-<short-sha>/`（CSV/JSON + 复现命令 + 环境信息 + 采样次数），落盘前按 `src/model-status/redact.ts` 同等规则脱敏，不得包含凭据、请求正文或用户隐私。

重点观测：`session?directory`、`event` 首帧（不能把正常 SSE 长连接总时长当作慢请求）、`message?limit=800`、`/model-status`、首 token；区分 server、renderer 与 IPC 等待时间。不能仅凭状态接口 P95 证明主链路无回归。

### T8 [P1] speed 反馈（范围外新增功能）评审与处置

证据：`490f02aa0`（不在 `dev`、无 CI）新增 `src/model-status/speed.ts`、`config.model_status.speed`（默认 `enabled: true`）、schema / SDK 可选字段 `speed` / `speedDetail`、`engine.ts` 第 7 步 `speed.state === "slow"` → `emit("busy", "HIGH_LATENCY", "medium")`、`llm.ts` 成功收尾上报 `durationMs` / `outputTokens`、Tooltip 与 zh/en i18n、`ModelStatus.metrics()` 的 speed 统计。`17a2e493e` 另把“列表可解析但未命中”的 reason 改为 `MODEL_NOT_LISTED`。

处置原则：这是评审基线之后出现的范围外功能。本次只做**评审 + 最小缺陷修复 + 处置建议**，不扩展功能、不自行改默认开关、不自行回退；保留 / 默认关闭 / 回退由维护者决定并署名记录。

必查项（每项给出结论与证据）：

1. **语义冲突**：`slow` 被映射为 `busy`，而本系统的 busy 表示“本客户端正在占用 / 服务商忙”（`LOCAL_REQUEST_*`）。需决策：保持但 Tooltip 明确区分，或改为独立展示；并验证 in-use 优先级不被破坏（engine 步骤 4 先于步骤 7）、不覆盖 definitive / unavailable / degraded / stale。
2. **墙钟**：样本 `at: Date.now()` 与 `staleMs` 比较属 T3 同类问题；改单调时钟或明确接受并写明风险。
3. **读路径副作用与开销**：`evaluate()` 在 stale 时改写 `this.state`，且每次调用对窗口样本 `sort`；`speedInput()` 在每次合成与 `metrics()` 中调用。需评估是否需要缓存 / 惰性求值，以及对 T7 性能门禁的影响。
4. **`probe_fallback`**：把 `/models` 探测延迟当速度样本，与 T1 / T2“探测只代表可达性”冲突。必须保持默认关闭；开启需单独验收、文档与风险说明。
5. **配置面**：`slow_ratio` 在 `config/model-status.ts` 声明为 `PositiveInt`（整数），但默认值为 `1.6`——用户无法配置小数，需修正类型或默认值并加测试；其余阈值（`min_samples` / `window` / `consecutive_slow` / `recover_consecutive` / `stale_ms` / `probe_*`）需边界测试（0、极大值、`window < min_samples`）。
6. **契约与兼容**：`speed` / `speedDetail` 为可选字段，符合 §2 契约边界；需验证旧前端收到新字段时忽略、旧 sidecar 缺字段时新前端不显示速度行且不崩。
7. **回滚**：`model_status.speed.enabled` 是独立开关，但 `ROLLBACK.md` 未记录；需补齐并演练（关闭后无样本累积、无变慢提示、不影响 T1–T7 修复）。
8. **隐私与日志**：`model-status-speed:degraded` / `:recovered` 打点与 Tooltip 文案不得包含 prompt / 响应内容；`durationMs` / `outputTokens` 仅作计数。
9. **内存与生命周期**：`state.speed` / `state.probeSpeed` 按 modelKey 累积，需验证目录销毁时清理、模型下线后不残留、窗口上限真正有界。
10. **测试口径**：提交自报“163 pass / 0 fail”，属开发者自报，需独立复跑并记录；`17a2e493e` 的 `MODEL_NOT_LISTED` 需与 T1 验收用例对齐（仍不标红、不计失败）。

验收：上述十项均有结论与证据；处置建议（保留 / 默认关闭 / 回退）写入 `final-review.md` 供维护者决定，Agent 不得代为决定。

## 9. S4：测试与最终验收

### 自动化执行清单

在仓库对应包目录使用锁定版本和现有脚本：

```sh
# packages/opencode
bunx --bun bun@1.3.13 test --timeout 60000 test/model-status test/server/model-status-routes.test.ts
bun typecheck
# packages/app
bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/model-key.test.ts ./octoapp/context/model-status-store.test.ts
bun typecheck
```

同时纳入新增 Context/GlobalSDK 集成测试、provider-endpoint/headers parity、session/llm、processor-effect、prompt、compaction、agent、schedule、config、memory、httpapi-bridge 等相关回归；按实际脚本运行 Linux/Windows unit + E2E、Nix Eval、Storybook、TypeCheck。不要硬编码旧测试数量；记录每项命令、SHA、退出码、通过/失败数量和失败详情。SDK 重新生成后无非预期差异。

`packages/app` 的部分脚本带 `--conditions=browser`，按目标测试文件既有脚本选择参数，不要照抄本清单导致漏跑或误跑；`bun typecheck` 从包目录执行，不直接跑 `tsc`。

`test/model-status` 目录已包含新增的 `speed.test.ts`；两个后续提交自报“163 pass / 0 fail”，属开发者自报，需独立复跑并记录命令、退出码与失败详情。

### 桌面实机验收

- macOS 和 Windows Electron：冷/热启动、旧 sidecar 兼容、模型状态接口 404/500 不白屏，正常模型选择与发送 hi。
- 模型真实状态流转：unknown → available（可信证据）→ busy → available；多会话 active=2；取消、重试、长时间运行、限流、鉴权失败与恢复。
- 多窗口同步、断网/重连、服务重启、快速目录切换、退出清理。
- 功能开关关闭与重新开启、无额外推理、日志无密钥。
- Windows 关联数十目录后的首消息对比实验，提供原始性能数据。不可执行平台列为未验收，而不是通过；不得擅自伪造结果。
- speed 反馈（若保留）：本地变慢提示与“本客户端正在占用”的 busy 能被用户区分；关闭 `model_status.speed.enabled` 后无残留提示与样本；旧 sidecar 无 `speed` 字段时 UI 正常。

### 合入门禁（A/B 两类）

前提：PR #1270 已合入 `dev`（`e0b2600b4`）。本任务的修复以**新 PR** 提交，Agent 不得自行合并、不得直接改 `dev`、不得自行 revert 已合入提交。门禁分两类：A 由 Agent 独立完成，缺一不可；B 依赖外部资源或维护者签署，Agent 不得自行判定通过。

**A. Agent 必须独立完成**

- [ ] T1–T7 中所有 P1 与标记“合入前”的 P2 已通过回归测试，每项有复现用例与关闭依据；T8 十项必查均有结论与证据。
- [ ] 修复基于最新 `dev`（`e0b2600b4` 之后），交叉改动保留，新 PR 的候选 SHA 固定并写入报告。
- [ ] 本地可执行的 unit / typecheck / 相关回归在锁定版本（`bun@1.3.13`）下通过，命令、退出码、通过/失败数与失败详情齐全。
- [ ] 性能最小必测集达标，无新增核心业务回归、额外推理请求 = 0、无敏感日志。
- [ ] 功能开关与回滚演练成功（含 `model_status.speed.enabled` 独立开关），测试报告与实际 SHA 一致。
- [ ] 未解决风险、扩展集未执行项与阻塞项已明确记录；已合入 P1 缺陷的暴露风险与临时缓解**建议**已写入报告（仅建议，不自行执行）。

**B. 需外部资源或维护者签署**

- [ ] 新 PR 的 Linux/Windows unit、E2E、TypeCheck、Nix Eval、Storybook 与 `pr-standards` 全部成功；queued / pending / cancelled / startup_failure 一律不算成功。
- [ ] macOS 与 Windows 桌面关键场景有真实验证证据；无法执行的平台列为“未验收”，不得写成通过，也不得用 macOS 结果推断 Windows。
- [ ] T8 处置决定（保留 / 默认关闭 / 回退 speed 反馈）由维护者署名记录。
- [ ] 已合入 P1 缺陷的处置（hotfix / revert `e0b2600b4` / 临时关闭功能）由维护者决定并署名记录。
- [ ] 任何门禁放宽：由维护者在 `docs/goal/model-status-awareness/final-review.md` 的“门禁豁免”章节署名记录（豁免项、理由、残余风险、复验条件）。Agent 不得自行宣布豁免，不得合并 PR。

Goal 完成判定：A 全部通过，且 B 全部通过或已由维护者署名豁免。B 未完成时 Goal 状态为“阻塞”，并附可执行的验证命令与所需资源。

## 10. S5：交付与回滚

更新 `docs/goal/model-status-awareness/{test-report,acceptance-report,known-issues,progress,RISK_REGISTER,ROLLBACK,DECISIONS}.md`。PR #1270 已合入，其描述中的旧 106/11 数字（与 `d97ea351` 提交信息的 147/16 冲突）不再作为合入依据；**新 PR 的描述**必须使用最新实跑口径并标注 SHA。在同目录新增 `final-review.md`（含 T1–T8 关闭矩阵、门禁 A/B 状态与“门禁豁免”章节）与 `performance-report.md`，附脱敏原始结果、复现方法、前后对比、各任务关闭依据与 commit 链接。性能原始数据按 T7 的落盘约定存放。提供 CI 链接和候选 SHA。

同时核对这些文档与实现是否一致（不只更新数字）：`state-machine.md` 的绿色语义需与 T1 的“最近可信观测”一致，`known-issues.md` 需包含本任务书新发现的反例（sequence NaN、订阅残留、withSlot 取消后仍发请求）。

`ROLLBACK.md` 需补 `model_status.speed.enabled` 独立开关与演练结果；`final-review.md` 需记录 PR #1270 的合入事实（`e0b2600b4`）、合入时 CI 未绿与 `pr-standards` startup_failure、T8 处置建议，以及已合入 P1 的暴露风险与临时缓解建议。

回滚：验证 `OCTO_DISABLE_MODEL_STATUS=1` 和 `model_status.enabled:false` 按配置契约关闭后端采集/探测与前端 UI，清理资源且不改变正常模型调用。说明是否需要重启。必要时由维护者执行 revert，不擅自合入或回滚生产分支。

## 11. Agent 长程执行协议

以最终验收为唯一 Goal，自主执行“读取最新代码 → 核对任务 → 复现 → 最小修复 → 单测 → 集成 → 性能 → 回归 → 文档”。每阶段结束记录证据并继续下一阶段，不等待用户输入继续。每个可独立验证的改动形成小提交；失败则定位、修复、重跑，不通过删除断言、跳过测试或降低门槛掩盖问题。禁止将推测当实测。进度以 T1–T8 矩阵汇报，不用阶段权重折算百分比。修复提交走新 PR，不直接改 `dev`、不自行合并、不自行 revert 已合入提交。

如果环境缺少 Windows、凭据、CI 权限或无法访问最新提交，继续完成不依赖该资源的任务，将阻塞项明确列出并给出可执行验证命令；不要声称整个 Goal 完成。需要外部权限或维护者审批时仅请求必要操作。不得自行合并 PR。

最终输出：任务关闭矩阵（ID/状态/代码位置/测试/commit，含 T8）；实际功能与性能数据（含最小必测集与扩展集的执行情况）；最新 dev、新 PR 候选 SHA 与链接；CI 链接；门禁 A/B 状态与豁免记录；T8 处置建议与已合入 P1 的暴露风险及临时缓解建议；尚未完成的事项与原因；回滚方法；合入建议。只有门禁 A 全部通过且 B 通过或已署名豁免，才能标记 Goal 完成。

## 12. 启动提示词（可直接交给开发 Agent）

以本任务书为最终 Goal。PR #1270 已以 `d97ea351` 合入 `dev`（`e0b2600b4`），因此这是**合入后**的质量收敛：先 fetch 最新代码，基于最新 `dev` 复核 T1–T8，已有修复且有验收证据的任务直接关闭。优先修复 P1 状态误判与快照生命周期竞争，再处理响应资源限制、插件鉴权一致性、多目录性能，并完成 T8（speed 反馈）的评审与最小修正。所有修复以**新 PR** 提交，不直接改 `dev`、不自行合并、不自行 revert、不自行调整 speed 默认开关。严格保护原有 OctoAgent 的启动、新会话和首条消息链路。持续完成编码、测试、修复、性能对照、桌面验证和交付文档，直到门禁 A 全部通过；门禁 B 依赖 CI、Windows 实机与维护者决策，缺资源时如实列为阻塞并附验证命令。不要让我逐步输入继续，不扩大功能范围，不伪造测试结果。任务书 v2 在仓库中不可得，按本文件执行并把该情况记入 known-issues。

## 13. 固定版本参考

- [probe.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/probe.ts)
- [health.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/health.ts)
- [providers.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/providers.ts)
- [engine.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/engine.ts)
- [manager.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/manager.ts)
- [tracker.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/model-status/tracker.ts)
- [model-status.tsx](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/app/octoapp/context/model-status.tsx)
- [model-status-store.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/app/octoapp/context/model-status-store.ts)
- [provider.ts](https://github.com/MyHeavenDyf/UXAI/blob/d97ea351d545d1be04aac1258963150d347d0b22/packages/opencode/src/provider/provider.ts)
- [speed.ts](https://github.com/MyHeavenDyf/UXAI/blob/17a2e493e066a0df24e707f22377e7c68ad2b4af/packages/opencode/src/model-status/speed.ts)（T8，分支 head，不在 `dev`）
- [config/model-status.ts](https://github.com/MyHeavenDyf/UXAI/blob/17a2e493e066a0df24e707f22377e7c68ad2b4af/packages/opencode/src/config/model-status.ts)（speed 配置 schema，T8）

评审限制：本报告为静态代码评审及 GitHub 元数据核查，未独立运行代码、性能实验或实机测试。§1.2 的复核基于 2026-12-16 20:04 的 `d97ea351` 与 `origin/dev` = `ca6af31c`；§1.3 的复核基于 2026-12-16 20:59 的 `origin/dev` = `e0b2600b4` 与分支 head `17a2e493e`。PR 已合入，合入发生在本评审完成之前，T1–T7 的修复尚未开始；dev 与 CI 状态之后仍会变化。阶段权重、压力测试矩阵及新增性能预算是建议验收口径，应在 S0 固定并记录，不是当前实测数据；PR 描述中的性能数字（查询 P95 13.3ms、事件 133/235ms、链路 0.33µs）与两个后续提交自报的“163 pass / 0 fail”均为开发者自报，未经本次复测。
