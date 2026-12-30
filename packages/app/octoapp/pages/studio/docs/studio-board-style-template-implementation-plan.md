# Studio 画布卡片输入区风格模板接入方案

日期：2026-12-16。本文基于当前工作区代码分析，仅输出实现方案，不修改业务代码。

## 1. 目标与范围

在画布图片卡片的生成输入区接入普通对话已有的“风格模板”能力，复用列表、模板应用规则和生成语义。

画布与普通对话的差异限定如下：

| 能力 | 普通对话 | 画布卡片 |
| --- | --- | --- |
| 创意广场、我的模板两个 tab | 保持现状 | 相同 |
| 默认 tab、分页、加载态、空态、错误态 | 保持现状 | 相同 |
| 创建模板按钮 | 按现有权限展示 | 始终不展示 |
| 我的模板卡片管理 | 编辑、删除 | 隐藏全部管理操作，只能选择使用 |
| 风格模板、配方模板 | 均支持 | 均支持 |
| 应用、替换、移除模板 | 支持 | 相同 |
| 风格模板临时预设调整 | 支持 | 相同，仅修改当前卡片的使用草稿 |
| 提示词和参考图约束、模型选择规则 | 按模板配置 | 相同 |
| 模板入口显示条件 | Seedream 或千问（Qwen） | 相同，仅上述模型显示 |
| 已选模板后切换到不支持的模型 | 自动清理模板选择 | 相同，不保留隐藏的模板状态 |

“我的模板不支持编辑和修改，只能选择使用”按禁止模板管理理解，包含禁止删除。已选模板上的“预设调整”不写回原模板，按“其他都和普通对话一样”保留；界面继续说明调整仅影响本次使用。

仅接入普通 `image.generate` 卡片输入区。视频、变清晰、抠图、重绘、扩图保持各自能力边界；不扩展到首页创建画布的入口输入区。卡片中不存在的其他对话工具不因本需求一并引入。

## 2. 当前实现与关键缺口

### 2.1 普通对话链路

- `studio-composer.tsx`：模板入口、已选模板按钮、配方输入框、临时预设调整和模板菜单。`SelectedTemplateButton`、`StyleTemplatePresetEditor` 当前为文件内组件。
- `studio-style-template-menu.tsx`：列表请求、两个 tab、分页与模板卡片。`canCreateTemplate` 已能控制创建按钮，但“我的模板”的 `editable` 样式和编辑/删除按钮目前只判断 `section() === "mine"`，不能通过不传回调隐藏。
- `studio-style-template-utils.ts`：已有 `styleTemplateTargetModel`、`splitStyleTemplatePlayDescription`、`styleTemplateFinalPrompt`、`styleTemplatePromptPayload`。
- `studio-page.tsx`：`applyStyleTemplate`、`clearStyleTemplate`、`styleTemplateSubmitError`、`runStyleTemplateGeneration`，负责应用规则和最终生成参数；列表/详情请求也在页面内。

普通对话目前的提交语义为：

1. 风格模板：用户输入 + 有效风格描述 JSON；临时调整覆盖当前使用的风格描述。
2. 配方模板：固定前缀 + 主输入 + 固定后缀 + 补充输入。
3. 配方固定参考图排在用户参考图后面。
4. 提交带 `skipPromptRefine: true` 和 `extra.template: { id, prompt }`，其中 `prompt` 为结构化的模板使用信息。

### 2.2 画布链路

- `board/studio-board-composer.tsx` 为独立输入组件，目前只有模型、参数、引用参考等入口，没有模板状态和输入布局。
- `board/studio-board.tsx` 按卡片维护草稿、引用、保存和提交。`generate()` 存在图片提示词非空的提前返回，以及普通 `boardPrompt()` 构造流程。
- `packages/core/src/studio-board.ts` 的 `BoardDraft`、`BoardSnapshot` 目前不包含模板使用信息。只增加前端 signal 会在刷新、切换卡片、快照解析和恢复时丢失。
- `studio-board-service.ts` 的 `validateBoardSubmission()` 会根据已保存草稿重建普通提示词并与快照对比，模板拼接后的提示词不能直接通过现有校验。
- `studio-service.ts` 的 `createGenerationImpl()` 会依据 `board.snapshot` 重建 `referenceImages` 和 `extra`，当前不会保留客户端额外传入的 `extra.template`。
- 再次生成会从任务快照重建新卡片，服务端也校验重建草稿与历史快照的关系，必须同步支持模板。

因此，这次接入应覆盖“菜单 → 卡片草稿 → 提交快照 → 后端校验 → 生成参数 → 历史恢复”，不能只添加按钮。

## 3. 推荐实现结构

### 3.1 复用模板菜单，以明确能力控制管理入口

给 `StudioStyleTemplateMenu` 增加可选属性 `selectionOnly?: boolean`，默认 `false`，保持普通对话行为。

画布调用时传 `selectionOnly={true}`、`canCreateTemplate={false}`，不传创建、编辑、删除回调。将 `onCreateTemplate` 改为可选，组件内部安全调用，避免传空函数。

菜单内部同时处理：

- 创建按钮条件增加 `!props.selectionOnly`。
- `editable` 样式和管理操作容器统一使用 `section() === "mine" && !props.selectionOnly`。
- 选择按钮保持可用，创意广场和我的模板均调用选择回调。
- 禁止仅通过 CSS 隐藏，也不能只移除回调却留下可点击的管理按钮。

页面向 `StudioBoard` 传递现有列表请求和列表 revision，再转交卡片输入组件。无需创建新的模板列表接口。普通对话创建、更新、删除后，画布下次打开列表应读取最新数据；若菜单仍挂载，沿用 revision 刷新行为。

### 3.2 提取可共用的输入组件与规则

将已选模板按钮、临时预设调整面板提取到 `studio-style-template-parts.tsx`，普通对话和画布共用；配方固定文本及双输入布局也共用展示结构，输入编辑器保留各自适配。

将模板使用相关的纯规则放入 core 的新模块 `packages/core/src/studio-style-template.ts`：

- 模板使用配置的 Zod schema、提示词输入 schema。
- 风格/配方最终提示词构造和结构化 payload 构造。
- 提示词必填、用户参考图数量校验、固定参考图合并规则。

前端 `studio-style-template-utils.ts` 保留模型 UI 适配，转调或重导出公共纯函数；不要让 core 或后端依赖 app 的 TSX、菜单类型、模板创建组件类型。公共 schema 只包含使用所需字段，不把完整发布表单搬入画布。

模板支持判断统一使用模型标识：`isSeedreamStyleModel(value) || styleModelId(value) === "qwen"`，不要根据展示名称或单个 Seedream 型号字符串判断。建议提取 `supportsStyleTemplate(value)`，用于入口显示、模型切换、恢复和提交检查；模型是否有权限或已下架另走已有校验。

`styleTemplateTargetModel()` 是应用模板时的模型适配函数，不是入口显示条件，也不能用于用户主动切换模型后的自动回退。应用时可复用其现有逻辑：有权限的 Seedream 保留、Qwen 保留，已下架模型提示不可用。用户切换到其他模型时必须保留用户选择的新模型并清理模板，不能为保留模板而把模型切回 Seedream/Qwen。服务端继续执行现有模型权限校验。

## 4. 状态与快照设计

### 4.1 持久化卡片使用状态

建议给 `BoardDraft` 增加可选 `styleTemplate`，内容分为：

| 字段 | 用途 |
| --- | --- |
| `definition` | 选择时的模板使用配置快照：ID、标题、类型、输入约束、原始风格描述或配方描述、固定参考图 |
| `input` | `custom`、`mainPrompt`、`extraPrompt` 等用户输入 |
| `descriptionDraft` | 风格模板临时预设，未调整时使用原始描述 |
| `mentions` | 按可编辑字段保存画布引用标记；沿用 `BoardMention` 结构 |

保留原始风格描述，以支持字段恢复。定义和使用草稿分开，临时调整不修改列表对象、不调用更新接口。

模板启用时，`styleTemplate.input` 为输入真源，`draft.prompt` 不存拼接后的最终提示词；普通输入仍以 `draft.prompt` 为真源。切换、替换和移除时集中执行转换，避免两个输入源同时更新。

组件浮层是否打开仍属于 UI 状态，放在画布 `createStore` 中；卡片切换或关闭输入区时关闭，不持久化。

### 4.2 提交快照

给 `BoardSnapshot` 增加可选 `styleTemplate`，冻结上述定义、实际输入、有效风格描述及引用信息。`snapshot.prompt` 继续表示最终提交提示词；由模板快照重建的结果必须与其一致。

`snapshot.references` 保持现有画布用户引用语义。配方固定图单独记录在模板定义快照中，在生成适配层合并；不要伪造 `sourceID` 或创建画布连线来表示固定图。

新字段均可选，旧画布、旧快照和旧备份按原逻辑读取。所有 `BoardDraft.parse()`、`BoardSnapshot.parse()` 以及手工重建草稿/快照的位置需要检查，防止新增字段被漏拷贝或被 Zod 剥离。原则上无需新增数据库列；仍需验证文档、任务快照和本地备份的序列化往返。

## 5. 画布交互与输入规则

### 5.1 入口与浮层

在普通图片卡片参数之后增加“风格模板”，仅当 `supportsStyleTemplate(card.draft.settings.styleModel)` 为 true 时显示。其他模型不显示入口，也不显示已选模板按钮；如存在工具栏溢出/“更多”收纳入口，同样使用此条件，不能从其他入口绕过。选中后展示模板标题、预设调整入口和移除按钮，交互复用普通对话。

模板菜单加入现有 `menuTab` 互斥机制，沿用 `menuButtons`、`elements.dropdown`、`updateDropdown()` 的锚点定位和边界限制。核对模板菜单宽高、滚动区域、z-index、窄屏和靠近画布四边时的定位；内容加载和分页后重新测量。点击菜单、滚动列表不能触发画布拖拽、缩放或取消选中。

### 5.2 选择、替换、移除

选择只更新当前卡片，关闭模板菜单和预设面板，不写入普通对话的 `selectedStyleTemplate`。

- 风格模板可沿用当前普通输入；配方模板或禁止提示词的模板按普通对话规则清空对应输入。
- 替换模板重置配方输入和临时预设，不串用上一模板的设置。
- 移除清理模板使用状态和配方输入；风格模板的普通用户输入按普通对话现有清理语义保留。
- Seedream 系列之间、Seedream 与千问之间切换时保留模板选择及临时预设，按目标模型同步规范化尺寸、参考图上限和引用标记；千问不保留 Seedream 专属 @ 引用能力。
- 已选模板后切换到非 Seedream、非千问模型时，必须在同一次状态更新中清理模板选择、临时风格描述、配方主/补充输入、普通提示词及用户参考图，关闭模板菜单和预设调整浮层。该清理范围对应普通对话 `selectStyleModel()` 的 `shouldClearStyleTemplate` 分支，不等同于用户手动移除模板的清理范围。
- 画布还需同步清理当前卡片的 assets、草稿 references、相关用户参考输入连线和各输入字段的 mention 标记，避免界面已清空但生成仍带旧引用。模板固定图随模板状态一起移除，不影响来源卡片或历史任务快照。
- 再切回 Seedream/千问时仅恢复入口，不自动恢复已清理的模板。切换发生于当前卡片，不影响其他卡片的选择。
- 模型更新统一经过上述状态转换；恢复或导入遇到“不支持模型 + 模板草稿”的不一致状态时也要规范化并提示。服务端拒绝不支持模型携带模板的新提交，避免只靠隐藏入口约束。
- 切换卡片、刷新、保存后重开、撤销/重做均恢复各自模板草稿。

### 5.3 提示词和配方输入

- `prompt_setting === "not_supported"`：不允许输入或插入引用，使用模板生成；不能被现有“图片提示词为空”提前返回拦截。
- `required`：校验当前模板的实际用户输入；配方按主输入与补充输入的合并结果判断，与普通对话一致。
- 配方固定前后缀不可编辑，主输入和补充输入分别持久化。
- Seedream 的 @ 引用保留画布身份标记机制，分别记录两个配方输入的引用范围；先按稳定引用列表解析用户字段，再拼接固定内容，避免前缀改变标记偏移。
- 规范化 effect、复制粘贴和引用失效检查不能继续只读取 `draft.prompt`，应覆盖启用模板后的实际输入字段。

### 5.4 参考图

- 用户图数量上限取模型上限与模板 `reference_image_count` 的较小值。
- `not_supported`：选择时清理用户有效引用，并关闭上传、粘贴、拖放和连线接入；同时处理 assets、草稿引用、draftEdges 和引用标记。
- `fixed`：用户有效引用数量必须等于配置值；`optional`：不超过配置值。连线图、上传图、恢复引用均计入校验。
- 配方 `fixed_reference_images` 作为模板内置图，与用户图分开统计；提交顺序保持用户图在前、固定图在后，并生成相同顺序的名称。
- 合并后还需校验实际供应商模型承载上限。若模板配置与模型上限冲突，给出不可提交原因，不静默截断固定图或必要用户图。
- 上传、连接、批量导入、模型切换和服务端提交使用同一套限制，避免只约束上传按钮。

## 6. 提交与后端改动

### 6.1 前端

`generate()` 在普通图片分支内识别模板状态：先检查模型权限与模板规则，解析用户引用，构造最终提示词和完整模板快照，再交给现有 `sendGeneration()`。

发送按钮、快捷键和真实提交共用校验结果。模板允许空用户输入时仍可发送；模板无效、必填缺失或引用不足时显示对应原因。提交前冻结状态，排队期间改动其他卡片不改变已提交快照。

继续使用现有保存、revision、submissionID、pending、重试和恢复机制，不另建模板生成通道。

### 6.2 服务端

`studio-board-service.ts` 的模板分支必须：

1. 校验模板仅用于普通图片生成卡片，不能与图片派生 operation 或视频混用。
2. 对比已保存草稿的模板定义和使用输入与提交快照，防止只篡改快照。
3. 仍从画布草稿和连线重建用户引用，保留现有引用来源一致性检查。
4. 使用公共规则校验提示词、参考图数量和设置，并重建最终提示词与 `snapshot.prompt` 比较。
5. 普通图片无模板时保留现有 `boardPrompt()` 及历史标记兼容校验。

`studio-service.ts` 从已校验模板快照生成参数：

- `prompt` 使用最终模板提示词；保留 `skipPromptRefine: true`。
- `referenceImages` 为用户图 + 模板固定图，名称按同序构造。
- `extra.template` 使用模板 ID 和公共函数生成的结构化 payload。
- `mentionImages` 根据有效用户字段引用生成，固定图不会改变用户 @ 引用映射。
- 面向用户的标题/详情使用用户输入或模板标题兜底，最终提示词保留用于执行与追溯。

这里必须修改快照到请求的适配逻辑；单独在前端传 `extra.template` 会被当前 `extra` 重建逻辑丢弃。

无需新增模板 CRUD 或专用生成 API。若公共请求 schema 变更进入 SDK 生成范围，按仓库要求运行 `./packages/sdk/js/script/build.ts` 并检查生成差异。

## 7. 历史恢复、再次生成与异常

- 再次生成从历史快照还原模板定义、使用输入、临时预设和固定图，不能把已拼接的最终 prompt 当成用户输入再拼一次。
- 更新 `regenerate()` 和服务端 regeneration 一致性检查，模板任务按模板草稿与历史快照重建关系校验。
- 更新画布历史导入和从普通对话导入路径：有完整模板快照时恢复使用态；只有旧 `args.template` 时可请求详情并结合 payload 恢复。恢复失败明确提示，保留原任务，不伪造可编辑模板。
- 已提交任务的执行和失败重试使用冻结快照，不因后续模板修改而改变。新选择从列表读取最新定义。
- 模板列表请求失败使用已有错误态；异步详情恢复必须绑定会话和卡片 ID，用户切换卡片后不得回填到其他卡片。
- 菜单 selection-only 是画布功能限制，不改变普通对话已有模板管理权限及接口。

## 8. 文件改动清单

以下路径相对于仓库根目录，新增文件名为建议值。

| 文件 | 改动 |
| --- | --- |
| `packages/core/src/studio-style-template.ts`（新增） | 模板使用 schema、公共构造及校验规则 |
| `packages/core/src/studio-board.ts` | 草稿/快照模板字段、模板感知的生成校验 |
| `packages/app/octoapp/pages/studio/studio-style-template-menu.tsx` | selection-only 模式，隐藏创建及管理操作 |
| `packages/app/octoapp/pages/studio/studio-style-template-parts.tsx`（新增） | 共用已选按钮、临时预设面板、配方布局 |
| `packages/app/octoapp/pages/studio/studio-style-template-utils.ts` | 复用 core 规则，保留前端模型适配 |
| `packages/app/octoapp/pages/studio/studio-composer.tsx` | 使用提取组件，保持普通对话行为 |
| `packages/app/octoapp/pages/studio-page.tsx` | 向画布传列表请求/revision，普通对话调用公共规则 |
| `packages/app/octoapp/pages/studio/board/studio-board-composer.tsx` | 模板入口、菜单、配方输入、约束与已选态 |
| `packages/app/octoapp/pages/studio/board/studio-board.tsx` | 卡片状态转换、引用限制、提交、再次生成和导入恢复 |
| `packages/app/octoapp/pages/studio/board/studio-board-api.ts` | 核对新增字段在请求、备份解析中的保留 |
| `packages/app/octoapp/pages/studio/board/studio-board.css` | 画布输入布局和浮层尺寸适配，优先复用现有模板样式 |
| `packages/opencode/src/studio/studio-board-service.ts` | 模板提交一致性、regeneration 和导入恢复 |
| `packages/opencode/src/studio/studio-service.ts` | 模板快照到真实生成请求的转换 |

## 9. 实施顺序

1. 提取公共使用 schema 和纯规则，普通对话接入并验证行为一致。
2. 菜单增加仅选择模式，提取共用展示组件。
3. 扩展画布草稿和快照，先验证旧数据兼容及保存恢复。
4. 接入卡片菜单、输入、预设和引用限制。
5. 联通服务端校验和生成参数转换，完成真实生成闭环。
6. 补齐历史导入、再次生成、失败重试、备份恢复及回归验证。

## 10. 验证与验收

应测试实际构造函数、组件及提交服务，避免在测试里复制一套模板规则。

| 范围 | 关键场景 |
| --- | --- |
| 菜单 | 两个 tab 可选；画布不存在创建、编辑、删除节点；普通对话管理入口保持；分页/空态/错误态正常 |
| 模型入口 | Seedream 各支持型号及千问显示；其他模型隐藏，主入口、更多入口和浮层保持一致 |
| 模型切换保留 | Seedream 型号互切、Seedream ↔ 千问保留模板及预设，引用和尺寸符合目标模型约束 |
| 模型切换清理 | 两类模板切换到不支持模型后，选择、临时预设、所有输入及用户引用清理，菜单关闭；切回不自动恢复，其他卡片和历史快照不变 |
| 不一致状态 | 恢复/导入不支持模型携带模板时正确规范化；服务端拒绝此类新提交 |
| 卡片隔离 | A/B 卡片选择不同模板，切换、刷新、保存恢复后互不影响 |
| 提示词 | 两种模板、三种输入配置、配方主/补充输入、固定前后缀、空用户输入、临时预设及字段恢复 |
| 参考图 | 不支持、固定数量、可选数量；上传/粘贴/拖放/连线同样约束；固定图顺序与总上限 |
| 引用 | Seedream 普通及配方双输入的 @ 标记；删除引用、换模型、模板替换后不串图 |
| 提交服务 | 草稿与快照一致时接受；篡改 prompt、模板输入或引用时拒绝；真实参数保留 template payload、固定图和 skipPromptRefine |
| 恢复 | 老画布无模板兼容；新草稿备份往返；超时重试 submissionID 不重复建任务；再次生成不重复拼接 |
| 其他能力 | 视频及派生工具不出现模板入口；普通对话模板创建/编辑/删除与生成不回归 |
| 布局 | 靠近四边、窄屏、画布缩放、异步加载及滚动列表，菜单可见且不误触画布 |

建议扩展现有 `studio-board-submission.test.tsx`、`studio-board-api.test.ts`、core 的 `studio-board.test.ts`、后端 `test/studio/studio-board.test.ts`，并补充菜单和公共模板规则测试。

测试从包目录执行，使用固定 Bun 版本。例如在 `packages/app` 运行：

```powershell
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/pages/studio/board
bun typecheck
```

core 和 opencode 的相关测试分别从各自包目录运行；类型检查统一执行 `bun typecheck`，不直接调用 tsc。以上为实施阶段检查计划，本次文档分析未执行业务测试。

完成标准：画布图片卡片可选择并正确使用与普通对话相同的模板；没有任何模板创建或管理入口；模板状态可持久化、可恢复；生成请求、历史任务和重试始终使用同一份模板使用快照。
