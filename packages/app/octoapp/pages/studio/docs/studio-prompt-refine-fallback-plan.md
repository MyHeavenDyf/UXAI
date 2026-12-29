# Studio 普通对话提示词精炼优化方案

适用于普通对话中的图片和视频生成。

## 1. 目标与取舍

**只有 LLM 可以根据上一轮内容补全本轮描述。精炼失败时，直接用本轮用户输入生成。** 服务端不再自动拼接“延续上一轮画面”。这里的原文指普通请求的 `input.prompt.trim()`，保留内部换行、标点和用户自己写的“延续上一轮”等内容。

例如上一轮是“一只橘猫在草地上晒太阳”，本轮是“换成白色”。精炼成功时可以输出“一只白猫在草地上晒太阳”。精炼失败时只发送“换成白色”，接受主体信息可能不足的结果。如果本轮换成“一辆红色跑车”，失败时也只发送“一辆红色跑车”，避免把橘猫带入新主题。

本次优化上下文、精炼选模、LLM 输出协议与失败处理。不增加 LLM 重试，不修改最近成功记录的选择规则，不迁移历史数据，不调整标题生成、AI 推荐的业务策略或图片与视频供应商协议。

## 2. 现状与根因

前端 `studio-page.tsx` 通过 `buildStudioConversationContext` 从最近有图片结果的轮次提取摘要，写入 `extra.studioContext`。后端 `studio-service.ts` 还有独立的上下文来源。

1. 提交时，`submittingPromptRefine` 可能调用 `buildEffectivePrompt`，把摘要与本轮输入拼成“延续上一轮画面：…”。`createGenerationImpl` 在调用 LLM 前就把该值写入请求的 `refinedPrompt` 和 `effectivePrompt`。
2. 执行时，`runGenerationCreatePipeline` 从数据库读回请求。`refineStudioPrompt` 另行查询当前会话最近成功的任务，通过 `promptRefineInput.previousTurn` 把历史交给 LLM。这个过程不依赖前端摘要。
3. 请求报错、精炼超时或最终无法解析 JSON 时，`promptRefineFallback` 优先复用已经写入的字段。字段为空时，`buildEffectivePromptFromPrevious` 还可能再次拼接历史。`generationPrompt` 在最终字段为空时也会调用 `buildEffectivePrompt`。
4. JSON 可解析但精炼文本无意义时，`normalizeStudioPromptRefineResult` 已使用本轮原文。两类失败的处理结果不一致。

因此只删除一处前缀或只停发前端摘要都不够。需要同时处理提交、精炼失败与最终取值三个环节。

## 3. 目标行为

| 请求路径 | 是否调用提示词精炼 LLM | 供应商收到的提示词 |
| --- | --- | --- |
| 普通文生图、文生视频，精炼成功 | 是 | 本轮有效的 refinedPrompt，首轮没有 previousTurn |
| 普通纯文字，精炼失败 | 是，或在调用准备阶段失败 | 仅本轮原文，即使已有旧的 effectivePrompt 或 refinedPrompt |
| 图片参考图、视频参考图、视频首帧或尾帧 | 否 | 本轮显式执行提示词，未指定则用本轮 prompt |
| 涂鸦编辑 | 否 | 保留坐标的 editPrompt，展示字段仍是用户原文 |
| 再次生成、主动跳过精炼 | 否 | 复用明确指定的执行提示词，缺失时使用本轮 prompt |
| 画布、编辑工具、图层分离 | 否 | 保持现有透传规则 |
| 用户取消 | 停止处理 | 不因兜底而创建供应商任务 |

“再次生成”明确复用已保存的结果，可能包含历史版本生成的旧文本。本次不自动清洗已有记录，也不按关键词裁剪用户输入。

## 4. 文件与实施步骤

### 4.1 后端先行

修改 `packages/opencode/src/studio/studio-service.ts`。先让后端忽略旧客户端仍会发送的 `extra.studioContext`，再清理前端。

| 位置 | 修改方式 |
| --- | --- |
| `submittingPromptRefine` | 保留画布和参考图的提前透传。普通待精炼请求用本轮原文初始化两个提示词字段。主动跳过精炼时保留显式传入的 effectivePrompt、refinedPrompt、prompt 的既有优先级。 |
| `refineStudioPrompt` | 先判断画布、编辑、参考图和主动跳过精炼。只有确实需要精炼时才查询 `lastSuccessfulGeneration`。保留原有再次生成的回复文案。 |
| `promptRefineFallback` | 将主动跳过与精炼异常分开。异常分支移除 previous 参数和 restoredPrompt 读取，直接使用本轮原文。不要复用会优先取 effectivePrompt 的 `promptPassthroughRefine`。 |
| `normalizeStudioPromptRefineResult` | 无意义的 refinedPrompt 与异常共用原文兜底逻辑，保留已有 raw 信息。仅 assistantText 无效时只替换回复文案，保留有效精炼结果。 |
| `generationPrompt` | 有最终 effectivePrompt 时照常使用，否则返回本轮原文。检查生成快照与供应商调用处都使用相同规则。 |
| `studioContext`、`buildEffectivePrompt`、`buildEffectivePromptFromPrevious` | 替换以上调用点后删除三个函数。保留 `previousEffectivePrompt`，它仍用于构造 LLM 的 previousTurn。 |
| `IMAGE_PROMPT_REFINE_SYSTEM`、`VIDEO_PROMPT_REFINE_SYSTEM` | 明确要求输出可独立使用的画面或镜头描述，将相关主体、动作、风格写完整，避免用“延续上一轮”等指代替代具体描述。 |

失败时统一写回 `refinedPrompt = effectivePrompt = input.prompt.trim()`，设置结果的 `fallback: true`，由现有流程写入 `promptRefineFallback`。保留错误日志、超时清理、取消信号及取消后的状态检查。主动跳过也可能带有 fallback 标记，不能仅凭该标记判断 LLM 是否报错。

### 4.2 前端与流程文档

以下路径相对于 `packages/app/octoapp/pages/`。

| 文件 | 修改方式 |
| --- | --- |
| `studio-page.tsx` | 删除 buildStudioConversationContext 导入、提交前摘要计算和 generationExtra 中的 studioContext。保留恢复输入、再次生成、参考图及涂鸦的执行与展示字段。 |
| `studio/turns.ts` | 删除失去调用方的 buildStudioConversationContext，确认无其他引用后删除 buildStudioTurnSummary。保留会话展示所用的 buildStudioTurns。 |
| `studio/turns.test.ts`、`studio/studio-prompt-state.test.ts` | 移除已删除函数的导入和摘要专属断言，保留轮次解析、失败记录及输入恢复相关断言。 |
| `studio/docs/studio-generation-flow.md` | 更新普通会话提交与上下文说明，记录后端查询历史、精炼失败直出和透传场景。 |

### 4.3 精炼选模优先纯文本，同类优先小模型

当前 `selectStudioSmallModel` 找到第一个可用小模型就返回，后面的纯文本小模型没有机会参与比较。普通精炼将上一轮图片地址序列化为文本，没有向 LLM 发送图片内容。文生图和文生视频因此共用以下顺序。这里沿用 AI 推荐的判断，纯文本候选指支持文本输入输出且不支持图片输入的模型。

| 优先级 | 候选 |
| --- | --- |
| 1 | 纯文本小模型 |
| 2 | 普通纯文本模型 |
| 3 | 多模态小模型 |
| 4 | 普通多模态模型 |

先过滤资格，再按表排序。只有全部纯文本候选均不可用时，才尝试多模态模型。即使当前会话或 `small_model` 指定了多模态小模型，也优先选择可用的普通纯文本模型。同档先选显式配置的小模型，再选当前会话模型，其余保持候选顺序。所有候选都只接收文本。

1. 在 `packages/opencode/src/studio/studio-text-model.ts` 新增公共能力。从同目录 `prompt-expansion.ts` 提取去重、远程目录能力修正与文本能力过滤。区分缺省值和显式 false，不修改全局模型对象。保留 AI 推荐有图时必须支持图片输入、无图时优先纯文本的原有排序。
2. 在 `studio-service.ts` 的精炼路径保留 `promptRefineModels` 传入顺序。只考虑已连接、未禁用、支持文本输入输出的模型。显式空列表代表没有可用模型，未传列表的旧客户端从已连接目录构造候选。所有来源都执行相同过滤，包括会话模型和配置的小模型。
3. `packages/opencode/src/provider/provider.ts` 的 `getSmallModel` 每个供应商至多返回一个模型，配置 `small_model` 后各次查询还可能返回同一项。为覆盖同一供应商的多个小模型，仅在 Studio 的 `studio-text-model.ts` 内枚举候选，不改公共 Provider，保留原有区域限制、供应商特例和其他调用方的首选结果。显式配置与自动识别的小模型取并集，配置失效不影响其他小模型的排序。按实际 providerID 与 modelID 去重，禁止按模型名称自行猜测大小。
4. 依次预检 `getModel` 与 `getLanguage`，使用修正过能力声明的模型实例。预检失败换下一个候选，取消立即停止。全部不可用则本轮原文直出。实际精炼请求发出后不再切换模型重试。
5. 仅普通对话精炼采用新排序。详情标题也调用现有 `selectStudioTextModel`，保留标题原路径，避免影响标题延迟和成本。

### 4.4 标签输出与流式解析

修改 `studio-service.ts` 的图片和视频系统提示词，移除只允许 JSON 的要求，保留各自创作规则和长度限制。LLM 输入仍是包含 userPrompt 和 previousTurn 的结构化文本。输出要求正文在前，回复在后，不加 Markdown 围栏、属性或解释。

```xml
<refinedPrompt>雨夜街道上，一块写着“欢迎光临”的招牌映在积水中。</refinedPrompt>
<assistantText>我会突出雨夜街道上的灯光和倒影。</assistantText>
```

- 新增 `packages/opencode/src/studio/studio-prompt-refine-parser.ts`。复用同目录 `prompt-expansion-context.ts` 对推理、引用和示例的隔离能力。只解析约定的文本标签，不把输出渲染为 HTML。识别大小写和标签边界空白，保留正文中的引号、换行和特殊字符。
- 优先最后一个完整有效的 refinedPrompt。没有完整候选时，仅在流正常结束且可由下一同级字段等明确边界确定正文时恢复缺失闭合标签。嵌套、边界不明或只有解释文字时不猜测正文。只匹配同一组的 assistantText，缺失、损坏或无意义时使用默认回复，不丢弃有效正文。
- 保留旧 JSON 和原有 JSON 围栏兼容。仅接受完整的单个对象或由标准 JSON 代码围栏包裹的单个对象，拒绝数组、前后夹杂说明的对象和嵌套示例，避免把 JSON 字符串中的示例标签识别为答案。旧格式同样仅要求 refinedPrompt 有效。两种协议均无法取得有效正文时使用本轮原文。
- 调整 `readPromptRefineLLMStream`，只累计正文增量，流正常结束后统一解析。移除首次可解析即退出的 `StudioPromptRefineParsed` 控制流。即使前面已有完整正文，后续报错、超时或明确截断仍按失败处理。用户取消优先于任何兜底。
- 记录候选数量、选模档位、模型 ID、解析协议、恢复方式、默认回复使用情况、失败阶段和耗时。区分无可用模型、请求失败、流不完整、输出超限、协议解析失败、正文无意义与超时。移除解析异常中的原始响应预览。比较优化前后的解析失败率、原文兜底率和精炼耗时，单独统计主动透传。标签能否改善成功率以实测为准。

## 5. 测试与验收

### 后端自动化

新增 `packages/opencode/test/studio/studio-prompt-refine-fallback.test.ts`。复用现有测试实例、数据库和本地 HTTP 接口，控制精炼响应并捕获实际生成请求。优先用同一会话的成功历史记录与不同的前端摘要作为两个可区分的历史来源。对图片、视频分别执行下列用例。

| 编号 | 构造条件 | 预期结果 |
| --- | --- | --- |
| 01 | 首轮纯文字，精炼成功 | LLM 输入无 previousTurn，供应商收到精炼结果 |
| 02 | 已有成功轮次，随后有失败轮次，本轮继续或切换主题 | previousTurn 指向最近成功轮次，userPrompt 只有本轮输入，供应商收到受控的有效精炼结果 |
| 03 | 请求异常、精炼超时、流结束仍无合法 JSON、缺少必填字段 | 各自回退到本轮原文，继续创建一次生成任务 |
| 04 | refinedPrompt 无意义，或仅 assistantText 无意义 | 前者原文直出，后者保留有效的 refinedPrompt |
| 05 | 旧客户端传 studioContext，或待处理记录的两个提示词字段已带旧前缀，精炼失败 | 提交新任务不拼摘要，失败时不复用旧字段，最终值严格等于本轮原文 |
| 06 | 连续两轮精炼失败，第二轮主动输入“延续上一轮，改成夜景” | 各轮仅发送各自输入，第二轮原文保留，不叠加前缀 |
| 07 | 再次生成指定已保存提示词，或 skipPromptRefine 未指定执行提示词 | 不调用精炼，分别使用已保存值或本轮原文 |
| 08 | 精炼期间取消 | 任务保持取消状态，供应商创建请求为零 |

失败用例同时核对数据库最终请求、会话工具输入、生成详情和供应商请求体。对实际发送的提示词做完整相等断言，不能只检查是否缺少某个前缀。若接口同时包含 prompt 和 customer_prompt，两个字段都要核对。区分提示词精炼与标题生成的模型调用。

### 新增选模与解析测试

以下测试位于 `packages/opencode/test/`。

| 文件 | 用例与预期 |
| --- | --- |
| `studio/studio-text-model.test.ts` | 打乱四档候选顺序，依次使高优先级候选不可用，验证选择顺序为纯文本小模型 → 普通纯文本模型 → 多模态小模型 → 普通多模态模型。仅有普通纯文本模型和多模态小模型时，即使后者是会话模型或配置的小模型，也选前者。同档优先显式配置，再优先会话模型。 |
| `studio/studio-text-model.test.ts` | 覆盖禁用、不可见、缺失文本能力、远程缺省与显式 false、空列表与未传列表、预检失败切换、无候选原文直出。 |
| `studio/studio-text-model.test.ts` | 同一供应商多个小模型可枚举，配置指定模型时去重，区域和供应商特例保持有效，原 getSmallModel 首选结果不变。 |
| `studio/studio-prompt-refine-parser.test.ts` | 覆盖跨增量拆分标签、引号和换行、大小写、重复正文、缺失闭合、辅助字段损坏、示例与推理隔离、旧 JSON 兼容、拒绝裸文本及歧义正文。 |
| `studio/studio-prompt-refine-fallback.test.ts` | 先出现完整正文再输出修正版，采用最后有效正文。先出现完整正文再报错或截断，使用原文。仅缺回复时保留精炼正文。确认每次最多发起一次精炼请求。 |
| `studio/prompt-expansion.test.ts` | 回归 AI 推荐有图和无图选模、标签解析及原有纠错流程。另核对详情标题仍走原策略。 |

### 既有路径回归

- `packages/opencode/test/studio/studio-doodle-edit-prompt.test.ts` 保留普通参考图和仅 effectivePrompt 带坐标的用例。补充连续参考图、视频参考图、仅首帧、仅尾帧及首尾帧组合，确认不调用精炼，引用媒体保持不变。
- `packages/opencode/test/studio/studio-board.test.ts` 与 `studio-generation-cancel.test.ts` 回归画布透传及取消行为。
- 前端核对普通提交不再携带 studioContext。涂鸦提交仍包含 bbox 坐标，会话气泡与详情仍显示用户可读原文。再次生成继续使用已保存的执行提示词。

### 实施后执行

在 `packages/opencode` 目录执行

```powershell
bunx --bun bun@1.3.13 test ./test/studio/studio-text-model.test.ts ./test/studio/studio-prompt-refine-parser.test.ts ./test/studio/prompt-expansion.test.ts
bunx --bun bun@1.3.13 test ./test/studio/studio-prompt-refine-fallback.test.ts ./test/studio/studio-doodle-edit-prompt.test.ts ./test/studio/studio-board.test.ts ./test/studio/studio-generation-cancel.test.ts
bun typecheck
```

在 `packages/app` 目录执行

```powershell
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/pages/studio/turns.test.ts ./octoapp/pages/studio/studio-prompt-state.test.ts
bun typecheck
```

最后在普通会话分别手验图片和视频。先成功生成一轮，再让精炼接口返回非法 JSON，核对本轮原文与供应商实收内容一致。恢复精炼后再发一轮，确认历史仍可供 LLM 使用。
