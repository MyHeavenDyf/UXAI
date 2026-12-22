# Studio 画布模式：按卡片限制生成的修改方案

## 1. 目标与范围

当前画布中只要有一张卡片正在生成，其他卡片也无法提交生成。调整后：

- 正在提交、排队、生成或等待状态核对的卡片，禁止再次发送生成。
- 其他可生成的卡片可以正常发送，包括图片、视频和模板卡片。
- 失败卡片允许重新提交或重新生成，不受其他卡片的活动任务影响。
- 供应商的并发限制交由供应商接口返回；不在客户端新增“三个任务”等并发上限。
- 供应商明确拒绝创建任务时，将失败原因显示在对应卡片上，不影响其他任务。
- 本次仅调整画布模式，不改变普通会话模式的生成策略。

**范围约束：只有持久化会话的 `studio_mode === "board"` 才启用卡片级并行。普通对话、旧会话以及缺省模式继续按会话互斥；不能仅凭请求携带 `board` 或 `cardID` 就放开并发。**

生成入口还包括成功结果的“再次生成”、失败任务重启、变清晰、抠图、局部重绘、扩图和图生视频，应一并核对，避免只有主发送按钮放开。

## 2. 当前实现与结论

### 2.1 前端是画布级限制

文件：`packages/app/octoapp/pages/studio/board/studio-board.tsx`

`busy()` 汇总整个画布的上传、导入、派生卡片准备、卡片操作和活动 generation。主发送按钮的 `canGenerate`、`generate()`、`regenerate()`、失败重启和多个派生生成入口都依赖它。

已有 `locked(card)`，根据该卡片的 `operations.state[card.id]` 和当前 generation 判断锁定；已有 `editingBlocked(card)`，继续叠加退出、撤销、恢复和导入等状态。这些逻辑可作为按卡片判断的基础。

### 2.2 后端也有会话级限制

文件：`packages/opencode/src/studio/studio-board-service.ts`

- `validateBoardSubmission()` 查询整个 session 的 `creating / queued / running / abnormal` 任务，存在即拒绝提交。
- 它还会阻止 session 中存在任何 pending 重启操作时提交。
- `boardRebootOperation()` 同样按整个 session 检查活动任务及 pending 重启。

因此前后端必须一起修改。后端应继续独立保护同一卡片，不能只依赖按钮禁用。

### 2.3 生成执行已具备多任务基础

文件：`packages/opencode/src/studio/studio-service.ts`

`createGeneration()` 先登记 generation 并关联卡片，再异步启动供应商创建流程。创建控制器及 worker 活动集合按 generation ID 管理。

前端结果、轮询定时器和操作也分别按 generation ID 或 card ID 保存。无需为了本需求改成另一套任务模型。

### 2.4 供应商创建失败已有展示链路

已核对的代码链路：

```text
createTaskFailureMessage(response)
  → InternalCreateRejectedError
  → failGenerationCreationByID()
  → failGenerationCreation()
  → studio_generation.status = create_failed，error = 错误文案
  → generation 查询返回失败状态和 error
  → StudioBoardCardView
  → studioGenerationFailureMessage(current())
```

现有文案规则：

| 供应商响应 | 展示文案 |
| --- | --- |
| `resp_code = 5004` | 最多支持同时进行3个生成任务 |
| `resp_code = 5009` 且 `resp_msg` 非空 | 去除首尾空白后的 `resp_msg` |
| 其他创建失败 | 任务创建失败，请检查网络或稍后再试 |

画布卡片当前标题统一显示“生成失败”，原因区域显示实际错误。本需求无需额外修改标题或在前端重复解析错误码。

注意：网络超时、响应不完整等无法确定上游是否已受理的情况，现有逻辑可能进入 `abnormal`，显示待核对状态。应保持这种区别，避免重复向供应商创建同一卡片任务。

## 3. 涉及文件及具体修改项

| 文件 | 具体修改项 |
| --- | --- |
| `packages/app/octoapp/pages/studio/board/studio-board.tsx` | 核心修改：生成相关按钮与执行函数改为按目标卡片判断；保留画布级状态判断的其他用途；保留写入队列及 revision 协调。 |
| `packages/opencode/src/studio/studio-board-service.ts` | 核心修改：普通提交和失败重启的活动任务、pending 重启检查缩小到目标卡片关联的任务。 |
| `packages/opencode/src/studio/prompt-recommendation-state.ts` | 请求锁支持可选卡片范围，且仅对数据库确认的画布会话生效；保持会话忙碌汇总供推荐、扩写和更新就绪判断使用。 |
| `packages/app/octoapp/pages/studio/board/studio-board-submission.test.tsx` | 增加多卡片提交、重复点击、失败展示、独立取消及重启的组件集成测试。 |
| `packages/opencode/test/studio/studio-board.test.ts` | 增加服务端跨卡片提交与重启测试；调整现有跨卡片 pending 重启互斥的预期。 |
| `packages/opencode/test/studio/studio-creation-recovery.test.ts` | 保留同卡片未知受理结果的防重保护；增加另一张卡片仍可提交、供应商拒绝不影响其他任务的覆盖。 |
| `packages/app/octoapp/pages/studio/board/studio-board-state.ts` | 复用现有 `boardBusy()`；仅在需要共享卡片活动判断时调整，不改变活动状态定义。 |
| `packages/app/octoapp/pages/studio/board/studio-board-operations.ts` | 复用按 card ID 保存操作的机制；一般无需修改。 |
| `packages/app/octoapp/pages/studio/board/studio-board-card.tsx` | 核对失败原因与重启按钮；已有错误展示，通常无需修改组件内部。 |
| `packages/app/octoapp/pages/studio/studio-shared.ts` | 复用 `studioGenerationFailureMessage()`；一般无需修改。 |
| `packages/opencode/src/studio/studio-service.ts` | 创建、刷新和重启请求传入所属卡片标识，交由已校验会话模式的请求锁决定范围；供应商执行和错误持久化沿用现有机制。 |
| `packages/opencode/src/tool/internel_image_generate.ts` | 保留 `createTaskFailureMessage()` 和错误分类；通常无需修改。 |
| `packages/opencode/test/tool/image-generate-inputs.test.ts` | 已有错误码文案测试，作为回归检查。 |

预期无需数据库迁移或 SDK 重新生成；若实施时实际改变公开接口或 schema，再按仓库要求处理。

### 3.1 前端生成准入

1. 保留 `busy()` 作为画布是否存在活动工作的汇总，不直接删除其中的任务判断。它还服务于撤销、导入、共享忙碌标记等用途。
2. 为生成入口统一使用卡片级准入判断，复用 `locked(card)`、`editingBlocked(card)`，并保留恢复、保存错误、退出、上传、导入等必要阻断。
3. 同步修改发送按钮的 `canGenerate` 和 `generate()` 的早返回条件，避免按钮可点但函数仍被全局 `busy()` 拦截。
4. 核对并调整 `regenerate()`、`retryDerived()`、`operate(..., "reboot")` 以及相关按钮的 blocked 属性。
5. 核对 `generateVideo()`、`generateDerived()`、局部重绘和扩图的打开及发送入口，以及工具栏、编辑器传入的 blocked 属性。
6. 对创建新卡片的派生操作，分别核对源卡片是否可用和新目标卡片是否已在提交；发送新卡片后，仅锁定对应目标卡片。不要把其他卡片正在生成作为阻断条件。
7. 在进入异步保存队列之前设置目标卡片操作锁；快速双击和快捷键重复触发必须被同一卡片锁拦住。
8. `abnormal`、提交结果未知、取消中和重启结果未知继续只锁定所属卡片，允许其他卡片工作。

不要全局替换所有 `busy()` 调用。撤销、素材导入、恢复和画板级操作是否可执行，应沿用各自现有规则。

### 3.2 后端提交与重启保护

1. `validateBoardSubmission()` 先定位目标卡片，再使用该卡片的关联 generation ID 检查活动任务，不再对整个 session 做生成互斥。
2. 保护范围应覆盖目标卡片仍关联的活动任务，不能只判断失败/成功的表面展示状态；复用现有卡片任务关联语义，避免遗漏历史活动关联。
3. pending 重启检查也应限定为目标卡片关联的 generation，其他卡片的 pending 重启不影响提交。
4. `boardRebootOperation()` 先定位 generation 对应的可见卡片关联，再对所属卡片执行活动任务及 pending 操作检查。若同一 generation 有多个可见卡片关联，应覆盖相关卡片，不能任取一张而漏掉保护。
5. 保留 submission ID 和 operation ID 的幂等重放；相同标识重试仍返回已有任务或操作结果，不重复调用供应商。
6. 保留 revision、卡片归属、引用快照、权限、模型可用性及失败替换校验。
7. 同一卡片使用新的 submission ID 重复提交时必须被拒绝；不要用删除原会话级检查代替卡片级保护。

### 3.3 保存与异步状态协调

- 保留 `enqueueWrite()`：串行完成画板保存、提交登记和关联读取，避免 revision 冲突。
- 不需要等待 A 的供应商任务完成才登记 B。现有后台创建流程允许登记后并行执行。
- 核对 A 提交期间编辑 B 后，`persistBoard()`、`mergeBoard()` 不会覆盖 B 的本地草稿或另一张卡片的任务关联。
- 同时取消、轮询、刷新和接收失败结果时，只更新所属 card/generation 的状态与操作锁。
- 保留 `assertCanGenerate()` 对提示词扩写等已有冲突的检查；它不等同于本次要取消的生成任务互斥。
- 对其他卡片的显式生成允许保存：若存在未确认提交，先读取服务端画板，仅合并能由原 submission ID 解释的任务关联变化，再保存新卡片。未知卡片仍保留原请求和锁；其他窗口的额外修改仍作为冲突处理。普通保存与自动保存继续保留原来的未知操作保护。

## 4. 测试重点

### P0：必须通过

| 场景 | 核心断言 |
| --- | --- |
| A 分别处于 creating、queued、running 时提交 B | B 按钮可用且实际请求成功登记；A 状态和关联不变。 |
| 同一卡片快速双击或连续调用生成 | 只登记一次任务、只发起一次供应商创建；排队等待本地保存时也不能重复提交。 |
| 绕过 UI，A 使用新 submission ID 再次提交 | 后端拒绝；使用原 submission ID 重试则返回原任务。 |
| 多张卡片快速连续提交 | 每张卡片任务独立，revision 顺序正确，无关联丢失或草稿覆盖。 |
| B 被供应商以 5004 拒绝 | 只有 B 进入 create_failed，卡片显示“最多支持同时进行3个生成任务”；A 继续生成。 |
| B 被供应商以 5009 拒绝 | B 展示供应商非空 resp_msg；空文案回退通用文案。 |
| 其他供应商创建失败码 | 展示通用创建失败原因，不出现空白错误区域。 |
| B 创建失败后刷新或离开再返回 | 失败状态与原因保留，并仍属于 B。 |
| A 是 abnormal 或提交结果未知，提交 B | A 保持待核对且禁止重复创建；B 可正常提交。 |
| A 有 pending 重启操作，提交或重启 B | B 不受影响；A 继续禁止新操作，原 operation ID 可幂等核对。 |
| A、B 同时运行，取消 A | 只取消 A；B 的请求、轮询和展示不受影响。 |
| A 运行时重新生成失败的 B | B 可重启；重复点击 B 不重复向供应商发送重启。 |

### P1：入口和回归覆盖

- 图片、视频、模板卡片均覆盖普通发送；成功卡片“再次生成”和创建失败后重新发送也可跨卡片执行。
- 变清晰、抠图、局部重绘、扩图、图生视频核对入口按钮与实际发送，避免存在残留的全局 busy 拦截。
- 多任务分别成功、创建失败、运行失败时，结果不会串卡；失败后的新提交只替换所属卡片的失败关联。
- 供应商超时、断网、缺失 task ID 等未知受理情况继续要求核对，不能自动重发创建请求。
- 正在生成的目标卡片仍不能修改输入、移除或进行会破坏任务关联的操作。
- 引用来源不可用、模型无权限、模型下架、保存失败、恢复未完成时，原校验仍生效。
- 页面刷新后恢复多个活动任务，各自轮询；提交或重启结果未知的备份按卡片恢复。
- 画布撤销、导入、退出和会话忙碌标记保持现有行为；普通会话模式回归。

### 现有测试需特别调整

`packages/opencode/test/studio/studio-board.test.ts` 中的测试：

```text
unresolved reboots block submissions and other-card reboots until definitively resolved
```

其“其他卡片也被阻止”的预期与新需求冲突，应拆为“同卡片继续阻止”和“其他卡片允许”两组断言，不能直接删除测试。

`studio-creation-recovery.test.ts` 中未知受理结果阻止再次创建的测试，应保留同卡片保护，并增加不同卡片允许提交的断言。

## 5. 建议验证命令

从 `packages/app` 执行：

```powershell
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/pages/studio/board/studio-board-submission.test.tsx ./octoapp/pages/studio/board/studio-board-state.test.ts ./octoapp/pages/studio/board/studio-board-operations.test.ts
bun typecheck
```

从 `packages/opencode` 执行：

```powershell
bunx --bun bun@1.3.13 test ./test/studio/studio-board.test.ts ./test/studio/studio-creation-recovery.test.ts ./test/studio/studio-generation-cancel.test.ts ./test/tool/image-generate-inputs.test.ts
bun typecheck
```

测试使用根目录 `packageManager` 固定的 Bun 版本；以上命令按当前 `bun@1.3.13` 编写。不得在仓库根目录运行测试，不直接运行 tsc，也不为验证而重启现有应用或服务。

## 6. 实施顺序与验收

1. 修改后端卡片级准入，并补充跨卡片与同卡片防重测试。
2. 修改前端普通发送、重新生成及派生生成入口，保留写入队列。
3. 补充多卡片状态隔离与供应商创建失败展示的集成测试。
4. 执行相关测试和两个包的 typecheck，再使用已有运行环境验证多卡片生成。

验收结果：A 正在生成时 B 可以发送；A 不能重复发送；供应商拒绝 B 时，B 显示可持久化的具体失败原因，A 和其他卡片继续正常工作。

## 7. 实施记录

已按方案完成前后端卡片级准入、画布专用请求锁及未知操作下的跨卡片提交协调。普通对话页面的发送逻辑未修改；新增 `board / conversation / 缺省模式` 隔离测试，验证只有画布可以使用不同卡片并行。

已新增真实本地供应商接口测试，验证两张画布卡片的创建请求确实重叠执行、同卡片防重、幂等重放、独立取消和并发拒绝后的错误持久化。前端覆盖多卡片连续发送、各活动状态、未知提交/重启、失败原因显示与重新加载，以及原有 revision 冲突保护。

验证结果：

| 检查 | 结果 |
| --- | --- |
| 画布提交、状态、操作和普通生成结果展示（本次最终重跑，4 个前端测试文件） | 333 通过，1 项上传退出测试失败；该测试的两个参数场景单独重跑均通过 |
| 修正后的引用参考弹窗测试 | 连续重跑 5 次，全部通过；完整回归中也通过 |
| 画布服务、创建恢复、取消阶段、供应商参数和普通生成服务（5 个后端测试文件） | 138 通过，0 失败 |
| 普通对话提示词推荐、扩写和更新就绪状态（上一轮，3 个后端测试文件） | 37 通过，0 失败 |
| app / opencode 的 `bun typecheck` | 均通过 |

回归中曾遇到的两项失败均属于测试设置问题，已修正，不能据此认定为业务功能错误：

- **引用参考弹窗测试**：初始化固定等待 30ms 并不能保证卡片节点已渲染，测试可能在点击卡片时找不到节点。已将该测试中的选卡步骤改为等待实际目标节点出现，最长等待 2 秒；超时会明确报告未渲染的卡片 ID，不会跳过测试断言。修正后连续执行 5 次，全部通过。
- **创建阶段取消测试**：原夹具仅写入 `status = creating`，遗漏 `creation.phase`，却期待任务可直接取消。实际生成登记时会同时写入 `creating` 和 `creation.phase = preparing`；向供应商发送创建请求时再切换为 `dispatching`。已补全阶段信息，并将测试拆为三个参数场景：`preparing` 时取消成功并持久化取消结果；`dispatching` 时拒绝直接取消；旧记录缺少阶段信息时也拒绝直接取消。后两种场景同时断言任务和消息内容没有被误改，三个场景均通过。

本次重跑还发现撤销上限测试有同类固定等待问题：一次创建 31 张卡片后仅等 50ms 就统计 DOM，可能只得到部分已渲染卡片。已改为等待实际卡片数量达到 31，并在每步撤销后等待对应数量就绪；保留最多撤销 30 步、最终剩余 1 张卡片的全部断言。

最终完整前端回归另外出现一次 `exit waits for every reference upload, including when one fails=%s` 失败：固定等待 30ms 后，预期的两个上传请求尚未被观察到。该测试的两个参数场景随后单独重跑均通过。此项不属于本次指定修正的两个测试，未修改其实现；完整回归仍有这一项不稳定结果，不能表述为全部通过。

此次修正仅涉及测试和本文档，未修改业务代码，也未放宽受理结果未知时的取消保护。取消阶段的 3 项测试现已计入上表后端 138 项通过结果。
