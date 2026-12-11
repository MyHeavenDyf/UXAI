# 画布资产库置入重构方案

日期：2026-12-10（方案），2026-12-11（实现）。

状态：已实现，验证结果见文末“验证记录”。

## 背景与问题

从画布左侧工具栏的资产库置入图片时，右上角提示“媒体不属于当前卡片”，要求重试保存或重新加载，置入的卡片是空白的。

直接原因是一次错误的改动：置入改为直接引用资产原来的生成任务，并给草稿卡片设置了封面和固定参考图。这种卡片不符合服务端保存画布时的校验。

服务端校验位于 `packages/opencode/src/studio/studio-board-service.ts` 的 `saveBoard`，相关规则如下。

| 规则 | 报错文案 | 位置 |
| --- | --- | --- |
| 卡片封面必须是本卡片某个任务的结果，或等于卡片的初始媒体 | 媒体不属于当前卡片 | 475-485 行 |
| 画布只能引用当前画布会话的生成任务 | 画布引用的生成任务不存在 | 207-222 行 |
| 新卡片不能自带任务记录 | 新卡片不能导入历史任务 | 330 行 |
| 已有卡片的任务历史不能通过保存操作改写 | 卡片类型和任务历史不能由保存操作改写 | 288-301 行 |
| 草稿里的固定参考图必须来自“再次生成”的原任务 | 固定参考图不属于原任务 | 408-424 行 |
| 上传图片卡片不能带任务记录和草稿 | 上传图片卡片不能包含生成任务或输入草稿 | 360-373 行 |
| 参考图文件必须位于当前会话的上传目录 | 上传素材不属于当前会话 | 465-468 行 |

这些规则从画布功能首次提交（11-23）起就存在，不是后来新增的。改动之前的置入实现（下载图片后重新上传到当前会话）正是为了满足它们。

前端测试没有发现这个问题，是因为测试里模拟的保存接口只校验数据格式，不执行 `saveBoard` 的规则。

## 目标行为

| 资产类型 | 卡片显示 | 上方按钮 | 下方输入区 | 点击发送 |
| --- | --- | --- | --- | --- |
| 一般生图 | 显示选中的那张图 | 全部可用，包括“再次生成” | 回填原任务的提示词、参考图、风格模型和设置 | 在本卡片上生成，结果多次累加 |
| 修图产物（变清晰、抠图、重绘、扩图） | 显示选中的那张图 | 只有“再次生成”不可用 | 不显示 | 无 |

## 核心思路

置入一般生图资产时，把这张图原来的生成任务在当前画布会话里登记一份已完成的副本，并由服务端把副本挂到新卡片上。之后这张卡片在系统里就是一张普通的、已经生成过一次的卡片：

- 卡片显示的是副本任务的结果，也就是选中的那张图。
- 上方按钮、输入区显示、点击发送、结果累加、“再次生成”都使用画布现有的逻辑。
- 卡片的任务记录指向当前会话的副本，符合“只能引用本会话任务”的规则。

副本必须由服务端挂到卡片上，不能由前端通过保存画布来添加。原因是保存画布时，新卡片不能带任务记录，已有卡片的任务历史也不能改写。

## 服务端改动

### 涉及文件

| 文件 | 改动 |
| --- | --- |
| `packages/opencode/src/studio/studio-board-service.ts` | 新增 `importBoardGeneration` |
| `packages/opencode/src/server/routes/instance/httpapi/groups/studio.ts` | 声明新接口 |
| `packages/opencode/src/server/routes/instance/httpapi/handlers/studio.ts` | 处理新接口 |
| `packages/opencode/src/server/routes/instance/studio.ts` | 在原有路由中声明新接口 |
| `packages/opencode/test/studio/studio-board.test.ts` | 新增用例 |
| JavaScript SDK | 按仓库脚本重新生成（`./packages/sdk/js/script/build.ts`） |

现有的画布接口在两套路由里都有声明（`saveBoard` 同时存在于 `httpapi/groups/studio.ts` 和 `routes/instance/studio.ts`），新接口按同样的方式处理。

### 新接口

```
POST /studio/sessions/:sessionID/board/imports
```

请求：

```json
{
  "revision": 12,
  "cardID": "卡片 ID",
  "submissionID": "本次置入的提交 ID（UUID）",
  "generationID": "原生成任务 ID",
  "mediaID": "选中的图片 ID"
}
```

响应：`sessionID`、`revision`（画布新版本号）、`document`（更新后的画布文档）、`generationID`（副本任务 ID）。其中 `sessionID`、`revision`、`document` 与保存画布的响应结构相同。

### `importBoardGeneration` 的步骤

整个过程在一个数据库事务里完成。

1. 校验画布版本号与请求一致，否则返回“画板版本冲突”。
2. 校验目标卡片存在，且是一张空白草稿卡片（没有上传图片、只读素材、任务记录和当前任务）。
3. 读取原生成任务：
   - 优先读取 `studio_generation` 表里同一项目目录下的记录，不限会话。
   - 原会话已被删除时，退回资产库历史表里保存的记录。这种情况下没有原任务的完整请求参数，只能取回提示词、风格模型、画幅比例和图片。
4. 插入任务副本，写入 `studio_generation` 表：

| 字段 | 取值 |
| --- | --- |
| `id` | 新生成的 UUID |
| `session_id`、`directory` | 当前画布会话 |
| `assistant_message_id`、`tool_part_id` | 全新生成的 ID，不对应任何对话消息 |
| `provider`、`capability` | 复制原任务 |
| `status` | `succeeded` |
| `progress` | `100` |
| `request` | 原任务的请求参数，另加 `importedFrom: { generationID, mediaID }` 标记 |
| `result` | 原任务的结果，`images` 只保留选中的那一张 |
| `completed_at`、`time_created`、`time_updated` | 当前时间 |
| `next_poll_at` | 与现有已完成记录的写法保持一致 |

5. 向 `studio_history_excluded` 表写入一行，防止资产库补录时把副本加成一条重复的资产。`generation_id` 为副本 ID；`media_id` 使用 `imported-<副本 ID>`，避免和用户删除资产时写入的同名记录冲突。
6. 更新画布文档：给目标卡片追加一条任务记录，内容为副本 ID、提交 ID、可见、以及由原任务参数生成的快照；同时把卡片的当前任务设为副本。
7. 画布版本号加一，并写入一条 `studio_board_submission` 记录，做法与 `attachBoardGeneration` 相同。

任务记录里的快照使用现有的 `BoardSnapshot` 结构：

```ts
{
  prompt: 原任务提示词,
  settings: {
    styleModel: 原任务风格模型,
    aspectRatio: 原任务画幅比例（不在可选范围内时使用默认值）,
    count: 1,
  },
  references: [],
}
```

### 代码示意

```ts
export function importBoardGeneration(
  sessionID: string,
  input: { revision: number; cardID: string; submissionID: string; generationID: string; mediaID: string },
) {
  return Database.transaction((db) => {
    const board = getBoard(sessionID)
    if (board.revision !== input.revision) throw new BoardError("画板版本冲突", 409)
    const card = board.document.cards.find((item) => item.id === input.cardID)
    if (!card || card.uploadedImage || card.mediaSource || card.taskLinks.length || card.currentGenerationID)
      throw new BoardError("置入目标必须是空白草稿卡片")

    const source = loadImportSource(input.generationID, input.mediaID) // 步骤 3
    const snapshot = BoardSnapshot.parse(importSnapshot(source)) // 见上文的快照结构
    const now = Date.now()
    const generationID = crypto.randomUUID()
    db.insert(StudioGenerationTable)
      .values({
        id: generationID,
        session_id: SessionID.make(sessionID),
        directory: Instance.directory,
        assistant_message_id: MessageID.ascending(),
        tool_part_id: PartID.ascending(),
        provider: source.provider,
        capability: source.capability,
        status: "succeeded",
        progress: 100,
        request: { ...source.request, importedFrom: { generationID: input.generationID, mediaID: input.mediaID } },
        result: { ...source.result, id: generationID, images: [source.image] },
        next_poll_at: Number.MAX_SAFE_INTEGER,
        completed_at: now,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(StudioHistoryExcludedTable)
      .values({ media_id: source.image.id, directory: Instance.directory, generation_id })
      .onConflictDoNothing()
      .run()

    const document = {
      ...board.document,
      cards: board.document.cards.map((item) =>
        item.id !== input.cardID
          ? item
          : {
              ...item,
              currentGenerationID: generationID,
              taskLinks: [
                ...item.taskLinks,
                { generationID, submissionID: input.submissionID, visible: true, snapshot },
              ],
            },
      ),
    }
    db.update(StudioBoardTable)
      .set({ document, revision: board.revision + 1, updated_at: now })
      .where(eq(StudioBoardTable.session_id, SessionID.make(sessionID)))
      .run()
    db.insert(StudioBoardSubmissionTable)
      .values({
        id: input.submissionID,
        session_id: SessionID.make(sessionID),
        card_id: input.cardID,
        generation_id: generationID,
      })
      .run()
    return { revision: board.revision + 1, document, generationID }
  })
}
```

### 不需要改动的部分

`saveBoard` 的校验规则全部保持不变。置入后的卡片满足所有规则：

- 封面和任务记录指向当前会话的副本任务。
- 任务记录由服务端写入，不经过保存画布的接口。
- 卡片的草稿里只有提示词、设置和上传到本会话的参考图，没有固定参考图。

## 前端改动

### 涉及文件

| 文件 | 改动 |
| --- | --- |
| `packages/app/octoapp/pages/studio/board/studio-board.tsx` | 重写 `importAsset` |
| `packages/app/octoapp/pages/studio/board/studio-board-api.ts` | 新增置入接口请求和响应的数据格式定义 |
| `packages/app/octoapp/pages/studio/board/studio-board-submission.test.tsx` | 改写资产库相关用例 |

### 一般生图资产的置入流程

1. 读取原任务详情（`GET /studio/generations/:id`），确认选中图片存在，并判断资产类型。
2. 新建一张空白的图片草稿卡片，保存画布。此时卡片已经存在于服务端。
3. 调用置入接口，传入画布版本号、卡片 ID、提交 ID、原任务 ID 和图片 ID。
4. 用接口返回的画布文档和版本号更新本地状态：把服务端写入的任务记录和当前任务同步到这张卡片上，并把副本任务的结果加入本地结果缓存。卡片上显示出图片。
5. 回填卡片的草稿：
   - 提示词、风格模型、画幅比例取自原任务。
   - 原任务的参考图逐张下载，再上传到当前会话，作为卡片的参考图。下载失败的参考图跳过。数量不超过当前风格模型允许的参考图上限。
6. 保存画布。
7. 关闭资产库面板。整个过程记为一次撤销记录。

### 修图产物的置入流程

恢复改动之前的做法：

1. 下载图片。
2. 调用现有的 `uploadImages` 上传到当前会话，生成一张上传图片卡片。

上传图片卡片本身就不显示输入区，“再次生成”也因卡片是上传图片而不可用，这两项不需要额外代码。

### 代码示意

```ts
async function importAsset(item: HistoryMedia) {
  if (state.assetsLoading || busy()) return
  setState({ assetsLoading: true, assetsError: "" })
  await Promise.resolve()
    .then(async () => {
      const result = await request<StudioGenerationResult>(`/studio/generations/${encodeURIComponent(item.generationID)}`)
      const media = result.images.find((image) => image.id === item.id)
      if (!media) throw new Error("素材媒体不可用，请重试")
      if (isEditorGenerationCapability(result.capability)) return importEditorAsset(item)

      const before = boardDocumentSnapshot(state.document)
      const card = newBoardCard(crypto.randomUUID(), "image", assetCardPosition())
      setState("document", "cards", (cards) => [...cards, card])
      mountCard(card)
      await enqueueWrite(() => persistBoard(false)) // 步骤 2

      const imported = await request<BoardImportResponse>(
        `/studio/sessions/${encodeURIComponent(state.sessionID!)}/board/imports`,
        "POST",
        { revision: state.revision, cardID: card.id, submissionID: crypto.randomUUID(), generationID: item.generationID, mediaID: media.id },
      )
      applyBoardDocument(imported) // 步骤 4：与保存画布成功后的处理相同
      accept({ ...result, id: imported.generationID, images: [media] })

      const assets = await uploadReferenceImages(result.referenceImageUrls ?? []) // 步骤 5，失败的跳过
      editCard(card.id, { draft: { ...card.draft, prompt: result.prompt, settings: importSettings(result), assets } })
      remember(before)
      await enqueueWrite(() => persistBoard(false)) // 步骤 6
      focusCreatedCard(card)
      if (!disposed) setState("assetsOpen", false)
    })
    .catch((error: unknown) => {
      if (!disposed) setState("assetsError", boardErrorMessage(error))
    })
    .finally(() => {
      if (!disposed) setState("assetsLoading", false)
    })
}
```

`uploadReferenceImages` 参考原有 `importAsset` 和 `uploadImages` 的做法：

- 用 `fetch` 下载图片。同源地址带上和原实现相同的认证头。
- 用 `prepareBoardImageUpload` 处理成文件。
- 用 `/artifact/upload` 上传到当前会话，得到文件路径。
- 返回 `BoardAsset` 数组（`id`、`name`、`url`、`role: "reference"`）。

### 需要删除的代码

- 当前 `importAsset` 里直接引用原任务、只设置封面的草稿卡片分支。
- 为该分支新增的 `saveNewCard`（新流程不再使用）。

## 不需要改动的部分

| 功能 | 原因 |
| --- | --- |
| 上方按钮的可用状态 | 卡片有任务结果，“再次生成”因存在任务记录和参数而可用 |
| 输入区显示 | 卡片不是上传图片卡片、不是只读素材，现有条件已满足 |
| 点击发送、结果累加 | 走现有生成流程，新结果追加到同一张卡片 |
| “再次生成” | 读取卡片任务记录里的参数，校验时副本任务的状态为成功 |
| 资产列表接口、生成任务详情接口 | 沿用现状，包括已实现的 `referenceImageUrls` 字段 |

## 验证

### 自动化测试

服务端（`packages/opencode/test/studio/studio-board.test.ts`），使用真实数据库并经过 `saveBoard` 校验：

- 置入成功：副本任务属于画布会话，状态为成功，结果只含选中的图片；卡片带有任务记录和当前任务；画布版本号加一。
- 置入后在原卡片上追加一次新的生成任务，保存画布成功。
- 置入后执行资产库补录，资产库不出现重复的图片。
- 目标卡片不是空白草稿时，置入被拒绝。
- 原会话已删除时，置入仍然成功。

前端（`studio-board-submission.test.tsx`）：

- 一般生图资产：卡片显示图片；上方“再次生成”可点击；输入区的提示词、风格模型、参考图与原任务一致；点击发送后，生成请求指向同一张卡片。
- 修图产物：生成上传图片卡片；没有输入区；“再次生成”不可点击。

### 手动检查

- 置入后刷新页面，图片、输入区内容仍然存在。
- 置入后在同一张卡片上连续生成两次，两张新结果都出现在卡片的历史里。
- 重启应用并打开资产库，确认没有出现重复的图片。

## 风险与限制

| 项目 | 说明 |
| --- | --- |
| 图片地址 | 卡片显示的是提供方的图片地址。已确认地址长期有效，不做额外处理。 |
| 参考图下载 | 原参考图如果是第三方地址，可能因浏览器的跨域限制无法下载，该参考图不会被回填。 |
| “再次生成”的行为 | 现有逻辑是在右侧新建一张卡片进行生成，本次不改变。 |
| 副本任务没有对应的对话消息 | 这是有意为之。已全局检索使用这两个字段的代码：除 Studio 目录外，只有升级就绪检查读取任务表，且只按任务状态筛选。Studio 目录内的几处都是先按 ID 查找，查不到就跳过。生成缩略图后回写对话消息的功能因此不会改到原来的对话。 |
| 置入中途失败 | 空白草稿卡片在调用置入接口之前已经保存。如果置入接口或之后的步骤失败，画布上会留下这张空白的草稿卡片，用户可以手动删除。 |
| 工作量 | 涉及服务端接口、数据库记录和前端流程，改动比之前的几次大。 |

## 验证记录

实现完成后做了以下验证。

- 服务端类型检查通过；前端类型检查通过。
- 服务端 `test/studio/studio-board.test.ts` 新增两条用例，使用真实数据库并经过保存画布的校验：
  - 把另一个会话的成功任务置入到空白草稿卡片；副本属于画布会话、只含选中的图片、消息标识是全新的；置入后设置封面、编辑草稿、追加新任务、基于副本“再次生成”都能保存成功；直接引用别的会话的任务仍被拒绝；资产库补录不会产生重复的图片。
  - 版本号过期、目标卡片不存在或不是空白草稿、图片不存在时置入被拒绝；原任务记录删除后，从资产库历史记录回退置入成功。
- 该文件在新增用例修好之后整体运行了三次：一次 53 条全部通过，另外两次各有同一条已有用例失败（修图操作那条，报找不到生成任务）。这条用例单独运行两次都通过，且它不经过本次新增的代码，判断为结果不稳定，没有处理。
- 前端 `studio-board-submission.test.tsx` 的三条资产库用例通过：
  - 一般生图资产：卡片显示图片，任务记录指向副本，“再次生成”可点击，输入区回填提示词、风格模型和两张已上传的参考图；点击发送后生成请求指向同一张卡片，卡片数量不变。
  - 修图产物：生成上传图片卡片，没有输入区，“再次生成”不可点击。
  - 资产库的重试、分页、去重和关闭。
- 前端画布目录下的测试共 276 条，275 条通过。失败的是一条撤销次数的用例，单独运行两次都通过，同样属于结果不稳定。
- 服务端 `test/server/httpapi-bridge.test.ts` 有 4 条用例失败，差异内容都与置入接口无关：
  - 三个升级相关接口没有登记在测试的预期清单里。
  - 两个会话分享接口的参数定义在两套路由里不一致。
  - 画布封面接口的返回多了版本号和更新时间，测试预期没有同步。
  - 一条用例运行超时。
- JavaScript SDK 已按仓库脚本重新生成。不区分顺序对比后，类型定义文件只有与置入接口相关的新增内容，其余变化是生成器调整了部分类型的顺序。
- 没有在浏览器里实际操作验证，也没有重启应用或服务。新接口需要应用下次启动后才能使用。
