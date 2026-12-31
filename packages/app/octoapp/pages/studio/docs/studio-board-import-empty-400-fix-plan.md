# 画布资产导入异常：空体 400 与模板恢复失败修复方案

本文包含两项独立故障：首次导入成功但响应编码失败，以及模板资产因恢复数据契约不一致而被业务校验拒绝。以下第一部分记录空体 400，第二部分记录模板恢复失败。

## 问题表现

在 Studio 画布的资产库中点击部分图片后，首次 `/studio/sessions/:sessionID/board/imports` 请求返回 HTTP 400，响应体为空。前端显示 `Failed to execute 'json' on 'Response': Unexpected end of JSON input`。

关闭资产库后，画布提示“素材导入结果尚未确认，核对前已暂停编辑和保存”。点击“核对导入结果”后，同一提交请求返回 200，图片正常显示。

## 已确认的根因

首次导入已经成功提交数据库事务，失败发生在事务提交后的 HTTP 响应编码阶段。

证据来自桌面端日志 `2026-12-17T092007.log:397`，记录与故障请求的提交 ID `e8734fa5-cc74-4d13-bb5f-5b609651381e`、卡片 ID `76bfdfe2-4ac2-42e5-9e3e-32be86f8db98` 一致。日志错误为：

```text
HttpApiSchemaError: Body
SchemaError: Expected JSON value
```

响应对象中的画布版本已从请求的 36 更新为 37，新卡片的草稿和任务快照均含有 `styleTemplate: undefined`。

### 触发链路

1. `packages/opencode/src/studio/studio-board-service.ts` 中的 `importBoardGeneration()` 恢复原任务模板。普通无模板图片的 `usage` 为 `undefined`。
2. 构造草稿时显式传入 `styleTemplate: usage`，构造任务快照时显式传入 `styleTemplate: draft.styleTemplate`，使内存结果中保留值为 `undefined` 的属性。
3. 画布文档以 JSON 写入数据库，序列化会省略这些属性，事务正常提交。
4. 首次请求直接返回刚构造的内存对象。Effect HttpApi 的成功响应虽然声明为 `Schema.Unknown`，仍会经过 JSON 编码校验，不接受对象中的 `undefined`，因此产生 `HttpApiSchemaError: Body`。
5. 框架将该错误转换为空体 400。前端先调用 `response.json()`，空体解析失败，尚未来得及读取和分类 HTTP 状态。
6. 前端保留 `pendingImport` 并暂停编辑、保存，以防旧文档覆盖服务端已提交结果。
7. 核对请求复用原提交 ID，命中服务端幂等分支，从数据库读取文档。数据库中的 JSON 已省略未定义属性，响应编码成功，返回 200。

### 最小验证

使用项目安装的 Effect，对 `Schema.toCodecJson(Schema.Unknown)` 执行编码：

```ts
const fresh = { draft: { styleTemplate: undefined, prompt: "4324" } }
const persisted = JSON.parse(JSON.stringify(fresh))

// fresh：Expected JSON value
// persisted：编码成功
```

## 修复目标

- 无模板图片首次导入直接返回有效的 200 JSON 响应。
- 有模板图片保留完整模板输入与任务快照。
- 首次提交与幂等重放返回的文档保持一致。
- 不削弱结果未确认时的编辑、保存屏障，不产生重复卡片或任务。

## 推荐实施方案

### 1. 在构造导入结果时省略未定义的可选字段

修改 `packages/opencode/src/studio/studio-board-service.ts` 的 `importBoardGeneration()`。

无模板时，不创建 `styleTemplate` 属性；有模板时才加入。草稿和 `BoardSnapshot` 两处均需处理，例如：

```ts
const draft = BoardDraft.parse({
  ...(usage ? { styleTemplate: usage } : {}),
  // 其余字段沿用现有实现
})

BoardSnapshot.parse({
  ...(draft.styleTemplate ? { styleTemplate: draft.styleTemplate } : {}),
  // 其余字段沿用现有实现
})
```

检查解析后的实际对象，确认 schema 不会重新加入值为 `undefined` 的属性。同步检查导入响应中的其他可选嵌套字段，确保整个返回值可以通过当前 Effect 的 JSON 编码校验。

优先从对象构造处消除未定义属性。若还有来自复杂模板结构的未定义属性，应在明确的响应边界统一规范化，并验证规范化后的结果与数据库中的 JSON 表示一致。避免在多个调用点零散地添加 JSON 序列化往返。

### 2. 保留事务与幂等恢复机制

保留现有 `submissionID` 去重逻辑以及 `pendingImport` 备份、核对流程。

本次故障证明：HTTP 400 也可能发生在事务已经提交之后。不能仅根据状态码将所有空体 400 当作确定性业务拒绝，更不能直接解除屏障后保存旧画布。

### 3. 改善前端响应解析错误提示

涉及文件：`packages/app/octoapp/pages/studio/board/studio-board-api.ts`。

调整 `createBoardRequest()` 的响应读取与错误分类，避免直接暴露浏览器的 JSON 解析异常：

- 有效的结构化业务错误继续保留状态码与业务消息，按既有规则处理。
- 空响应或格式异常应保留 HTTP 状态信息，但不能仅凭 4xx 就认定事务未提交。
- 导入结果无法确认时，显示“导入响应异常，请核对导入结果”等可操作提示，并保留待核对状态。

应区分“明确的业务拒绝”和“响应不可解析”，避免只是把解析失败包装为现有 `BoardRequestError` 后，误触发清除 `pendingImport` 的分支。

该项属于配套体验与恢复处理，不能替代服务端响应编码修复。

## 验证要求

### 服务端真实 HTTP 回归

现有服务函数测试不足以覆盖本次故障：服务函数返回成功之后，HTTP 编码仍可能失败。

在 `packages/opencode/test/server` 中补充聚焦的 Effect HttpApi 回归测试；按该目录 `AGENTS.md` 的要求组织测试，并核对旧 Hono 路由行为一致性。

覆盖以下情况：

1. 无模板、无参考图的普通生图资产，首次导入返回 200，响应可解析，新卡片与任务快照不含未定义的模板属性。
2. 有模板的资产，首次导入返回 200，模板输入与快照完整。
3. 使用相同提交 ID 重放，返回相同生成任务与文档，不重复新增卡片，不再次增加版本。
4. 明确的业务拒绝返回约定的状态码及可解析错误 JSON，不生成卡片。

可在现有服务层测试中补充导入结果通过 Effect JSON 编码的断言，但不能用它替代真实 HTTP 回归。

### 前端恢复回归

若实施前端配套调整，验证：

1. 服务端已提交但响应为空时，保留 `pendingImport`、本地备份及编辑和保存屏障。
2. 点击核对复用原请求和提交 ID，成功后解除屏障，仅显示一张新增卡片。
3. 有效的结构化业务拒绝仍可正确解除待确认状态。
4. 用户看到可理解的异常提示，不再直接显示底层 `response.json()` 报错。

### 执行约束

- 从对应包目录运行检查，不能从仓库根目录运行测试。
- 测试使用仓库固定版本：`bunx --bun bun@1.3.13 test ...`。
- 类型检查从包目录运行 `bun typecheck`，不直接运行 `tsc`。
- 不重启现有应用或服务进程。

## 验收标准

- 原故障类型的图片首次置入成功，无需手动核对。
- 导入接口不再因 `styleTemplate: undefined` 返回空体 400。
- 模板资产导入、幂等重放及响应丢失恢复均通过回归验证。
- 仅当结果确实无法确认时暂停编辑和保存。

## 第二部分：模板资产导入返回业务 400

### 问题表现与证据

模板资产置入请求返回 HTTP 400，响应体为有效 JSON：

```json
{"name":"StudioBoardError","data":{"message":"原任务模板不可用，无法恢复模板输入"}}
```

本次定位对应的任务为 `studio_gen_283540046001NgyGCUfNBaUIrH`，提交 ID 为 `d94028f9-c587-4c53-a18d-e17f04c17c3e`。请求包含 `revision: 47`、`assets: []`，没有 `styleTemplate`。

桌面主进程日志 `logs/main.log` 中存在该任务记录。进一步读取本地数据库的临时副本，确认：

- 原任务使用模板 ID 1，模板元数据及用户输入保存在 `studio_generation.request.input.extra.template`。
- 原任务没有 `input.board`，因此没有可以直接恢复的画布模板定义快照。
- 生成结果的 `result.request` 是供应商请求结构，模板位于 `args.template`。
- 本次提交 ID 没有对应的 `studio_board_submission` 记录；此次为业务拒绝，与第一部分的“已经提交后响应失败”不同。

这些证据不能证明模板 ID 1 已删除或无权限。当前错误首先由前后端数据契约不一致触发，修复后仍应按真实模板详情处理权限、删除和配置变化。

### 已确认的根因

1. `studio-service.ts` 的 `buildGenerationResult()` 将供应商的 `output.request` 写入结果的 `request`。
2. `getGeneration()` 返回成功结果时合并 `record.result`，因此前端取得的是供应商请求，形如：

```ts
{
  user: { /* 供应商用户参数 */ },
  task_type: "txt2img_qwen",
  args: {
    template: { id: 1, prompt: { /* 模板输入 */ } },
  },
}
```

3. 画布 `importAsset()` 将 `result.request` 传入 `templateUsageMetadata()` 和 `restoreStyleTemplateUsage()`。这两个函数按内部生成请求结构读取 `input.extra.template`，无法识别 `args.template`。
4. 前端得到 `metadata === undefined`，误判为无模板任务，跳过模板详情请求及模板恢复检查，发送缺少 `styleTemplate` 的导入请求。
5. 服务端 `importSource()` 读取数据库中的内部 `request.input`，正确识别模板 ID 1。但原任务没有画布模板快照，导入请求也没有模板定义，无法恢复 usage，因此抛出上述 `BoardError`。

根本问题是同一个 `request` 字段被当成两种数据结构使用：供应商请求用于记录实际调用，内部生成输入用于恢复编辑。不能通过直接取消服务端模板完整性校验来修复。

### 推荐修复方案

#### 1. 为任务详情提供明确的恢复数据契约

优先新增专用的、可选的恢复字段，例如 `restorationInput`，从已持久化的内部生成输入构造。最终字段名称随实现确定，但字段含义必须明确，不能继续复用含义不一致的 `request`。

- 保留现有供应商 `request` 的语义，避免影响依赖它的详情展示或诊断功能。
- 恢复字段只提供恢复编辑所需的数据：模板元数据、已有模板快照、原始参考图及其顺序、相关输入参数。不要将完整内部记录无差别暴露给前端。
- 以服务端导入使用的原始输入为依据，明确与上传后参考图 URL 的映射，保持模板固定图和用户参考图的分界。
- 字段缺失表示缺少可恢复数据，不能将其等同于“确认没有模板”。仅有媒体历史快照的任务需要明确处理，不虚构已丢失的模板定义。
- 若使用专用 DTO，调整公共恢复辅助函数的参数或增加适配，避免为了满足旧函数形状而重新引入含糊的数据结构。

涉及文件包括：

- `packages/opencode/src/studio/studio-service.ts`：类型定义、任务详情恢复数据构造及历史回退行为。
- `packages/opencode/src/server/routes/instance/httpapi/groups/studio.ts`：任务详情响应 schema，确保新增字段不会被输出编码过滤。
- `packages/opencode/src/server/routes/instance/studio.ts`：核对旧 Hono 路由的公开行为与 Effect 路由一致。
- 相应共享类型或 SDK 定义：保持契约一致；若需要重新生成 JavaScript SDK，执行仓库规定的 `./packages/sdk/js/script/build.ts`。

#### 2. 画布使用恢复字段准备完整导入

修改 `packages/app/octoapp/pages/studio/board/studio-board.tsx` 的 `importAsset()`：

1. 从明确的恢复字段读取模板和原始参考图信息。
2. 有完整画布模板快照时，优先恢复快照。
3. 只有模板元数据时，按模板 ID 请求详情，恢复完整 usage，并校验 ID 和输入一致性。
4. 正确区分模板固定参考图与用户参考图，保留顺序和重复项，完成所需上传。
5. 在调用 `/board/imports` 前准备完整 `styleTemplate` 和 `assets`。
6. 模板确实不可用、权限不足或配置无法完整恢复时，显示明确错误，终止提交并解除本次加载状态。

不建议在前端只补一个 `args.template` 读取分支作为最终方案：供应商结构无法稳定保证包含全部内部恢复信息，不同供应商也可能有不同结构。

若需要兼容旧服务端，明确设置兼容读取顺序和失败行为；不能在恢复信息缺失时静默丢弃模板后提交。

#### 3. 保留服务端完整性校验

保留 `importBoardGeneration()` 对模板 ID、输入、最终提示词及参考图的校验。

服务端返回结构化 `StudioBoardError` 的明确业务拒绝时，前端应清除本次 `pendingImport`。仅有模板业务拒绝，不应让资产按钮持续置灰；如果仍置灰，需要进一步核对 `busy()` 的其他来源，不能直接归因为模板错误。

两项修复需要一起验证：模板恢复成功后构造的响应也必须符合第一部分的 JSON 编码要求，尤其是模板结构中的可选字段。

### 回归验证要求

- 普通会话使用模板生成的资产，没有画布快照，但数据库包含模板元数据：任务详情输出可恢复信息，前端按 ID 获取模板定义，导入 payload 包含完整 `styleTemplate`，首次响应 200。
- 覆盖 `extract_style` 和 `preset_recipe`，核对用户输入、模板定义、固定参考图与任务快照。
- 已有画布模板快照的资产优先使用快照，避免不必要地依赖当前模板详情。
- 无模板资产不触发模板详情请求，正常导入。
- 模板不存在、无权限、ID 不一致或配置无法恢复时，不提交不完整导入；不新增卡片，不留下本次未确认操作，加载状态解除。
- 对有效的结构化业务 400，确认清除本次待确认状态；对空体或不可解析响应，继续执行第一部分的结果核对机制。
- 核对参考图顺序、重复 URL 和固定图分界。不能仅凭 `assets: []` 推断原任务没有参考图。
- 覆盖仅有历史快照、恢复字段缺失的兼容路径，保证失败行为清晰且数据不被静默丢弃。
- 通过真实任务详情及导入 HTTP 接口验证响应 schema，防止只在函数级测试中通过。

### 验收标准

- 本次任务类型的资产不再因前后端请求格式差异被误判为无模板。
- 模板恢复所需信息在详情接口、前端准备与服务端校验之间保持一致。
- 成功导入后，模板输入和参考图完整，能够继续编辑与再次生成。
- 模板确实不可恢复时明确拒绝；不通过取消完整性校验实现表面成功。
- 无模板导入、幂等重放以及第一部分的响应编码修复均无回归。

## 范围与当前状态

### Review 后的兼容性调整

- 恢复用参考图以实际供应商请求 `task.request.args.ref_img_list` 的槽位为准：显式空数组表示没有提交参考图，不回退到可能被污染的输入列表。已存在槽位优先使用供应商 HTTP URL，缺少 URL 时按原位置回退到持久化输入。没有实际请求字段的旧记录才采用 `task.input.referenceImages`、原始 `input.referenceImages` 的兼容回退。保留顺序和重复项，不使用会去重的详情展示列表。
- 任务详情使用 `safeParse` 独立校验可选恢复数据。校验失败时仍返回可读取的任务详情与图片，并通过 `restorationError` 明确说明无法恢复；不再因恢复字段异常让整个详情请求失败。
- 画布收到 `restorationError` 后停止导入、解除本次加载状态，通过现有 `floating-notice` 组件提示。资产置入失败不再写入网格上方的 `assetsError`；未确认提交仍保留核对屏障。
- 新增回归覆盖供应商 URL 优先、无供应商 URL 时回退、重复 URL 保留、损坏恢复元数据下详情可读，以及 floating-notice 的实际渲染和无网格错误提示。

### 无参考图误带出结果图的后续修复

- `compactInputWithHistory()` 只遍历原始参考图槽位，按相同索引替换有效 URL；忽略历史接口多出的图片，部分 URL 缺失时保留原位置的输入，不先过滤再压缩列表。
- 新增共享的 `generationImageReferences()`，统一任务详情、参考图列表和服务端导入副本的恢复规则。已污染的源任务在读取和再次置入时依据实际请求纠正，导入副本不再继承错误参考图。
- 没有参考图字段时不构造 `referenceImages: undefined`，避免 Effect 的 `Schema.Unknown` JSON 编码再次返回空体 400。
- 补充供应商完整创建链路、污染历史记录、真实参考图恰好与结果图相同、重复参考图，以及无参考图详情→导入→副本详情的 Hono/Effect HTTP 回归。
- 补充画布用例，验证恢复字段为空或明确空列表时，均不上传参考图，置入后的输入区参考图列表为空。

两项修复已实施：导入文档在写库与返回前统一为 JSON 表示；任务详情新增 `restorationInput`，画布优先用它恢复模板与原始参考图，供应商 `request` 保持原有语义；无法解析的响应使用独立错误类型，保留导入核对屏障。

兼容行为：已有内部请求结构仍可恢复；只有供应商请求且没有恢复字段时，在提交前提示更新服务；仅有历史媒体快照的既有置入路径保留。模板详情 403/404 时不提交导入，并解除本次加载状态。

已完成的验证：

- 核心模板测试 19 项通过。
- 前端资产导入及 API 定向回归 23 项通过，覆盖空体 400、响应丢失、备份重开、两类模板、重复参考图、快照优先及模板不可访问。
- 导入服务定向回归 11 项通过。
- 生成任务详情与历史快照兼容回归 20 项通过。
- HTTP 回归覆盖 Hono 与 Effect 两条接口链路：无模板首次置入、两类普通会话模板资产、明确业务拒绝、同提交重放及公开路径兼容性均通过。
- app、core、opencode、JavaScript SDK 四个包的类型检查通过。
- 已执行 `packages/sdk/js/script/build.ts` 重新生成 JavaScript SDK。

测试使用 Bun 1.3.13；前端组件测试同时指定 `--conditions=browser`。上述为隔离自动化验证，尚未通过桌面界面重新操作用户的原始资产。

本文同时覆盖空体 400 与模板恢复业务 400。两者发生阶段不同，应分别修复并联合验证。
