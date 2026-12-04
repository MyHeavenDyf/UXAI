# 标题模型失败兜底切会话当前模型

## 问题描述

title agent 使用 `provider.getTitleModel()` 解析出的标题专用模型（`title_model`，来自 models API 远程目录）。当该模型临时不可用（500、网络错误等），AI SDK 把请求失败转成 fullStream 里的 `error` **事件**而非流失败，而 ensureTitle 的生成管道只过滤 `text-delta` 事件——失败被静默丢弃，得到空串、不落任何标题，也没有任何显式的失败处理。

期望行为（与用户确认）：第一步行为不变——仍优先使用 title_model，失败要显式报错不吞掉；报错后兜底改用会话当前模型重跑一次标题生成，仍失败才维持失败路径。

## 修改内容

### packages/opencode/src/session/prompt.ts（ensureTitle）

1. **生成函数模型参数化**：把标题生成的 `llm.stream` 调用抽为 `generate(m: Provider.Model)`，模型由参数传入（原逻辑只接收解析出的 title model，行为不变）。

2. **error 事件转回流失败**：生成管道头部增加 `Stream.mapEffect`——`type === "error"` 的事件转成 `Effect.fail`（对齐 processor.ts 主循环 `case "error": throw value.error` 的语义）。否则 streamText 的 RetryError 永远到不了 catch 层，兜底无从触发。

3. **失败兜底切会话模型**：`generate(mdl)` 外包 `Effect.catchCause`：
   - 先 `elog.error("title model failed", …)` 带完整上下文（sessionID、选中/标题模型、switched、原始错误）显式报错，不静默吞；
   - 标题模型即会话模型时无处可退——`Effect.failCause(cause)` 维持原失败路径（外层 fork 处 `Effect.ignore` 不变）；
   - 否则 `provider.getModel(input.providerID, input.modelID)` 取会话当前模型重跑 `generate(fallbackMdl)`，`console.info("[TitleModel] fallback to session model", …)` 留排查埋点；兜底再失败时 `Effect.tapCause` 记 `elog.error` 后继续传播。
   - 超长标题二次压缩 `compressTitle` 的模型由 `usedModel` 跟踪（兜底生效时用会话模型压缩，而非已失败的原模型）。

### packages/opencode/test/session/prompt.test.ts

新增回归测试 `title model failure falls back to the session model`：
- 用 `Bun.serve` 起一个 models API 目录（provider `test`，`title_model: ["test-model-2"]`，`api` 指向 TestLLMServer），`configureModelsApi({ url })` 注入；`Effect.addFinalizer` 里 `configureModelsApi({ source: "local" })` + `catalog.stop(true)` 清理模块级全局状态；
- `pushMatch` 给 `test-model-2` 排 3 个 `httpError(500)`（`retries: 2` → 3 次尝试全部失败）；
- 兜底的标题请求（会话模型 test-model）无匹配走 auto "ok"，轮询 `sessions.get` 直到标题非默认，断言 `"ok"`；
- 再断言 llm hits：test-model-2 的标题请求恰 3 次、存在会话模型的标题请求。

## 涉及文件

- `packages/opencode/src/session/prompt.ts`（ensureTitle：generate 参数化、error 事件转失败、catchCause 兜底）
- `packages/opencode/test/session/prompt.test.ts`（新增回归测试 + `httpError`/`configureModelsApi` 导入）

## 关联机制（不改动，仅背景）

- title_model 来源：models API 远程目录（`provider.ts` `syncRemoteProviders`/`getTitleModel`/`resolveTitleModelID`），opencode.json 配置不设置该字段；custom provider 直接用会话模型
- AI SDK 行为：请求失败（重试耗尽后抛 RetryError）被 streamText 管道 catch 成 `{ type: "error" }` fullStream 事件（ai/dist index.js streamText 的 `.catch` → `controller.enqueue({ type: "error", error })`）
- 主循环的同类处理：`processor.ts` `case "error": throw value.error`
- `Effect.ignore`（fork 处）维持不变：兜底也失败时标题仍缺失，但错误已显式记录

## 验证结果

- `bun run typecheck`（packages/opencode）通过
- `bun test test/session/prompt.test.ts -t "title model failure falls back"` 连续 4 次通过（含一次修复迭代：最初版本因 error 事件被过滤、兜底从未触发而超时失败，补 `Stream.mapEffect` 转失败后转绿）
- 全量 prompt.test.ts 的 26 个失败经基线对照（stash 修改后重跑）确认为环境性抖动（紧凑超时 + 机器负载），与本次改动无关：`loop sets status to busy then idle`、`cancel interrupts loop…` 在无改动基线上同样失败，`static loop returns assistant text…` 基线通过率与改动后一致（均约五成）
