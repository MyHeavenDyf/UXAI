# Studio 会话加载局部优化事项

更新日期：2026-12-01。

文档状态：已完成编码及本地自动验证，待桌面测试包回归。以下关键代码保留为设计说明，实际实现以对应 Studio 文件为准。

## 1. 背景与实施目标

Studio 专用会话目录已经跳过技能发现和加载。测试反馈表明，大部分消息和推荐接口已经恢复到几到十毫秒，首次切换时长期空白的情况很难出现。

本方案因此不再按“解决数秒卡顿”的假设实施大规模重构，而是完成以下四项局部优化：

1. 消息匹配建立索引，减少重复遍历和临时数组。
2. 协调消息快照请求，合并可安全合并的请求，取消过期读取，防止旧结果覆盖新状态。
3. 加载失败可见、可重试；短请求不闪加载提示，刷新失败保留已有内容。
4. 并行读取会话详情和消息，校验通过后提交快照。

预期收益是减少不必要计算和请求，提高快速切换、推荐恢复及异常网络下的稳定性。不能承诺把所有请求缩短固定毫秒数，也不能据此认定已经解决启动阶段 Design 与 Studio 任务重叠的问题。

## 2. 修改边界

### 2.1 允许修改的生产文件

以下路径以 `packages/app/octoapp/` 为基准。

| 文件                                                 | 修改位置与职责                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pages/studio/turns.ts`                              | `buildStudioTurns()`：建立消息索引，替换逐条查找                                                             |
| `pages/studio/studio-session-data.ts`                | `createStudioSessionData()`、`loadSessionMessages()`、路由 effect 和 cleanup：请求协调、并行读取、状态及重试 |
| `pages/studio/studio-prompt-recommendation.ts`       | `prepareMessageSync()`：识别主动取消，保留现有推荐版本去重和完整性校验                                       |
| `pages/studio-page.tsx`                              | Studio 页面集成：传入作用域、标注刷新原因、接入加载和错误展示                                                |
| `pages/studio/studio-session-load-state.tsx`（新增） | Studio 专用的延迟加载提示、失败提示及重试控件                                                                |
| `pages/studio/studio-02.css`                         | 仅增加有 Studio 专属类名的加载与错误样式                                                                     |

`studio-page.tsx` 虽然位于 `pages/` 下，但它是 Studio 自己的入口文件，属于本方案允许范围。其余修改均位于 `pages/studio/`。

### 2.2 测试与文档

| 文件                                                         | 修改内容                                 |
| ------------------------------------------------------------ | ---------------------------------------- |
| `pages/studio/turns.test.ts`                                 | 验证索引替换不改变轮次语义               |
| `pages/studio/studio-session-data.test.ts`                   | 验证请求复用、取消、顺序、失败和并行读取 |
| `pages/studio/studio-session-load-state.test.tsx`（新增）    | 验证延迟提示、缓存保留和重试行为         |
| `pages/studio/studio-session-refresh.test.tsx`（新增）       | 验证后台刷新保留输入节点和扩写编辑、推荐版本及写入保护 |
| `pages/studio/studio-prompt-recommendation.test.ts`          | 验证推荐写入后的刷新不会复用旧快照       |
| `pages/studio/studio-prompt-recommendation-recovery.test.ts` | 验证取消旧读取不会错误触发推荐恢复失败   |
| 本文档                                                       | 记录实施进度和验证结果                   |

### 2.3 禁止扩展的范围

- 不修改 `context/global-sync*`、`context/sync.tsx`、`context/models.tsx`、`hooks/use-providers.ts` 等公共状态和初始化流程。
- 不修改 `pages/directory-layout.tsx`、路由结构、Design/Make、Insight、Chat。
- 不修改 SDK、后端 Session 接口、数据库、Skill 服务或技能跳过策略。
- 不修改公共 UI 组件、公共消息模型和全局样式。
- 不增加消息分页、虚拟列表、跨模块请求缓存、持久化会话缓存或新的后端接口。
- 不修改侧栏缩略图探测链路；本轮请求协调只覆盖 Studio 正文快照的读取。
- 不恢复已移除的临时日志、计时响应头或 `studio-entry-timing.js`。

若实施中发现上述公共文件必须修改，应先重新分析 Studio 内的替代方案，不直接扩大本方案范围。

## 3. 事项一：消息匹配索引

### 3.1 当前问题

`turns.ts` 中存在两类不同的查找：

1. 隐藏引导判断：在原始 `input.messages` 顺序中查找该 user 的第一条 assistant。
2. 轮次构建：排序和过滤后，在 user 之后查找第一条匹配的 assistant。

第二类查找还会为每个 user 调用 `findIndex()` 和 `slice()`。消息匹配部分的最坏复杂度为 O(N²)。

不能直接用一个“排序后 parentID 对应第一条 assistant”的 Map 替换全部逻辑，否则原始顺序与排序顺序不同、多条 assistant 指向同一个 user 时，可能改变现有展示行为。

### 3.2 修改方式与关键代码

第一步，按原始输入建立首条 assistant 索引，用于现有隐藏引导判断：

```ts
type Assistant = Extract<Message, { role: "assistant" }>

const firstAssistant = input.messages.reduce((index, message) => {
  if (message.role === "assistant" && !index.has(message.parentID)) {
    index.set(message.parentID, message)
  }
  return index
}, new Map<string, Assistant>())

const messages = sortMessages(input.messages).filter((message) => {
  if (message.role !== "user") return true
  const assistant = firstAssistant.get(message.id)
  return !(
    assistant &&
    (input.parts[assistant.id] ?? []).some((part) => {
      const metadata = promptMetadata(part)
      return metadata?.kind === "guide" && metadata.visible === false
    })
  )
})
```

第二步，反向扫描过滤后的消息，记录每个 user 之后最先出现的匹配 assistant：

```ts
const assistantForUser = new Map<string, Assistant>()

messages.reduceRight((nextAssistant, message) => {
  if (message.role === "assistant") {
    nextAssistant.set(message.parentID, message)
  }
  if (message.role === "user") {
    const assistant = nextAssistant.get(message.id)
    if (assistant) assistantForUser.set(message.id, assistant)
  }
  return nextAssistant
}, new Map<string, Assistant>())

const turns = messages
  .filter((message) => message.role === "user")
  .map((user) => {
    const assistant = assistantForUser.get(user.id)
    // 保留现有 part 提取、推荐、编辑入口和 buildResult 分支。
  })
```

同一 user 的文本 Part 可以过滤一次后复用，避免 `userText` 与 `hideUserBubble` 重复筛选。但不顺带重写结果解析、媒体处理或其他轮次分支。

### 3.3 必须保留的行为

- 排序仍使用 `time.created`，相同时按 ID 排序。
- 原始输入乱序、多条 assistant、assistant 排在 user 之前的情况，输出与原实现一致。
- 隐藏引导只隐藏原先应该隐藏的 user 轮次。
- 编辑入口、推荐流式预览、普通生成结果、失败结果、空用户气泡、fallback、`isLatest` 行为不变。
- 索引只在本次转换中使用，不保存到模块级，也不增加缓存失效机制。

完成后只能声称“消息关联查找改为线性扫描”；函数仍有排序及 Part/结果解析，不能将整个函数描述为 O(N)。

## 4. 事项二：Studio 消息请求协调

### 4.1 当前问题

`loadSessionMessages()` 有页面切换、推荐同步、编辑入口持久化、生成取消/刷新/重启等多个调用入口。

当前 `loadToken` 会阻止旧结果写入，但并不取消请求，也不能统一合并相同快照的重复读取。页面卸载后还需要显式禁止异步结果继续提交。

### 4.2 保持入口兼容，明确刷新原因

在 `studio-session-data.ts` 内增加 Studio 专属类型，保持返回值仍为 `Promise<void>`：

```ts
export type StudioSessionLoadReason = "visit" | "sync" | "recommendation" | "mutation" | "retry"

type LoadOptions = { reason?: StudioSessionLoadReason }

function loadSessionMessages(sessionID: string, options: LoadOptions = {}) {
  // 返回该次实际读取/提交对应的 Promise<void>。
}
```

调用规则：

| 来源                                         | reason           | 合并规则                                            |
| -------------------------------------------- | ---------------- | --------------------------------------------------- |
| 路由进入会话                                 | `visit`          | 当前访问周期内，相同 scope、session、快照代际可复用 |
| 无写入发生的重复同步                         | `sync`           | 同上                                                |
| 推荐创建/提交/恢复要求的新快照               | `recommendation` | 不复用写入或状态变化之前启动的读取                  |
| 编辑入口、取消、刷新、重启等操作完成后的同步 | `mutation`       | 必须新读，不复用操作之前的读取                      |
| 用户点击重试                                 | `retry`          | 必须新读                                            |

默认调用按需要最新数据的刷新处理，避免漏改某个旧调用后错误复用陈旧快照。只有明确标记的 `visit`、`sync` 允许复用。不要依靠固定时间窗口判定快照相同。

### 4.3 作用域、访问周期与请求身份

复用已有 `recommendationScope()`，它已经包含服务器地址、Studio 目录和账号。仅把它作为 Studio 加载器的隔离标识，不改变现有 HTTP 目录路由：

```ts
const sessionData = createStudioSessionData({
  sessionID: () => params.id,
  scope: recommendationScope,
  globalSDK,
})
```

数据加载器内部维护：

- `scope`：服务器、目录、账号隔离。
- `visit`：每次路由会话或 scope 变化都递增；A → B → A 是两次不同的 A 访问。
- `epoch`：每次创建新请求递增；明确刷新会产生新代际。
- `active`：当前正文快照任务，包含 AbortController 和 Promise。
- `disposed`：组件卸载后禁止再提交。

关键结构：

```ts
type LoadTask = {
  scope: string
  sessionID: string
  visit: number
  epoch: number
  controller: AbortController
  promise: Promise<void>
}

const canReuse = (task: LoadTask, sessionID: string, reason?: StudioSessionLoadReason) =>
  (reason === "visit" || reason === "sync") &&
  !task.controller.signal.aborted &&
  task.scope === input.scope() &&
  task.sessionID === sessionID &&
  task.visit === visit &&
  task.epoch === epoch

const canCommit = (task: LoadTask) =>
  !disposed &&
  active === task &&
  !task.controller.signal.aborted &&
  task.scope === input.scope() &&
  task.sessionID === input.sessionID() &&
  task.visit === visit &&
  task.epoch === epoch &&
  !removedSessions.has(task.sessionID)
```

`canReuse`、`canCommit` 为同一闭包内辅助函数。其余业务不读取这些内部字段。

### 4.4 加载、取消和清理顺序

1. 检查卸载、scope 和目标会话，拒绝不再有效的读取。
2. 当前任务满足 `canReuse()` 时，直接返回原 Promise，不重复设置 loading 或递增 epoch。
3. 需要新读时，先使旧任务失效并 abort，再创建新代际、任务和延迟提示。
4. 并行读取详情与消息，完成后再次检查 `canCommit()`。
5. 通过会话类型和响应校验后，沿用原快照合并代码，最后设置完整快照标记。
6. 成功设置 ready；真实失败设置错误并向调用方 reject。
7. `finally` 只允许清理它自己对应的 active 任务和定时器，旧任务不能清掉新任务。

```ts
// 合并入口；其余分支创建新任务。
if (active && canReuse(active, sessionID, options.reason)) return active.promise

// 每个任务独立拥有延迟提示定时器。
task.promise = readFullSnapshot(sessionID, task.controller.signal)
  .then((snapshot) => {
    if (!canCommit(task)) throw new StudioSnapshotCancelled()
    applySnapshot(snapshot) // 保留现有消息、Part 与推荐增量合并语义。
    // 最后提交完整快照标记和 ready。
  })
  .catch((error) => {
    if (!canCommit(task)) throw new StudioSnapshotCancelled()
    // 主动取消另行识别；真实请求错误写入当前任务的 error 状态。
    throw error
  })
  .finally(() => {
    clearTimeout(taskLoadingTimer)
    if (active === task) active = undefined
  })
```

上述片段只展示控制边界；实现时需要补全任务创建、错误分类和状态提交，不能直接以空 `applySnapshot()` 替换原合并逻辑。

路由变化、会话删除、scope 变化和 `onCleanup()` 都要使当前任务失效并取消。即使 SDK/网络不响应 abort，`canCommit()` 也必须阻止晚到结果。

路由 effect 同时观察作用域与会话，不能只观察 sessionID：

```ts
createEffect(
  on(
    () => [input.scope(), input.sessionID()] as const,
    ([scope, sessionID]) => {
      // 递增 visit，使旧任务失效、取消旧读取、清理提示定时器。
      // scope 变化时清理该 hook 的消息、Part、快照与删除墓碑，防止跨账号展示。
      // 同 scope 的会话切换则沿用现有缓存规则。
      if (!sessionID) return
      void loadSessionMessages(sessionID, { reason: "visit" }).catch(handleSnapshotLoadError)
    },
  ),
)
```

这里的 scope 变化不创建跨账号缓存，也不修改公共登录或服务器切换机制。

只取消该加载器持有的 GET 快照请求。不取消生图 POST、推荐操作、后台任务、共享 SSE 或其他模块请求。客户端 abort 也不等于后端一定停止执行。

### 4.5 与推荐恢复的衔接

`studio-page.tsx` 将推荐的 reload 接到明确的新读入口：

```ts
reload: (sessionID) => loadSessionMessages(sessionID, {
  reason: "recommendation",
}),
```

保留 `studio-prompt-recommendation.ts` 已有的 `visit`、`messageVersion()`、`synchronized` 和 `messagesCurrent()` 判断，不复制第二套推荐协议。

在数据文件导出 Studio 专用取消错误识别函数，`prepareMessageSync()` 区分主动取消和真实失败：

```ts
const loaded = await input.reload(sessionID).then(
  () => true,
  (error) => (isStudioSnapshotCancelled(error) ? undefined : false),
)

if (loaded === undefined) return
// 此后保留现有 visit、operation、推荐版本、messagesCurrent 校验。
```

主动取消不能设置“扩写消息同步失败”，也不能冒充成功。真实错误继续走现有失败恢复逻辑。所有旧的页面调用点都应检查取消错误，避免快速切换时弹无意义错误或生成未处理的 Promise rejection。

快照合并仍必须保护已被 SSE 推进的推荐预览、结束状态和删除墓碑，不能因为本轮优化而直接用整包覆盖。任何因 stale/cancel 而未提交的读取，都不能把 `snapshotReady()` 设为 true。

## 5. 事项三：加载失败、重试与延迟提示

### 5.1 状态与完整快照分离

使用 `createStore` 维护当前访问周期的 UI 加载状态：

```ts
type SessionLoadState = {
  sessionID?: string
  phase: "idle" | "loading" | "ready" | "error"
  visibleLoading: boolean
  errorKind?: "request" | "not-found" | "invalid-session"
  errorMessage?: string
}
```

`phase` 表示当前加载过程；已有消息是否可以展示仍由已有内容判断。`snapshotReady()` 继续表示当前作用域和会话已经完成有效的完整快照读取，不由 `phase`、任意 SSE 消息或已存在的缓存数组推断。

实现中区分两个标记：

- `snapshotReady()` 表示当前读取已成功提交；每次新读取开始时清空，仍用于推荐自动同步。
- `hasLoadedSnapshot()` 表示本次访问曾成功提交完整有效快照；同会话刷新开始或网络失败时保留，切换会话/作用域、删除、404、无效会话时清空。即使会话缓存仍在，重新访问后也需要重新校验。

页面布局依据 `hasLoadedSnapshot()` 和实际内容决定，后台刷新不会把已加载空会话切换成对话布局。首页和对话布局分别使用同一个 Studio 状态组件及重试处理，错误提示不要求重建输入框。扩写编辑还校验当前推荐消息版本、任务占用和恢复状态，不能仅凭这个标记启用。

### 5.2 展示规则

| 情况                         | 中心对话区                 | 右侧工作区                       | 重试           |
| ---------------------------- | -------------------------- | -------------------------------- | -------------- |
| 空白新会话，无 sessionID     | 现有 Studio 首页           | 现有空白布局                     | 不出现         |
| 请求快于 250ms               | 不插入加载控件             | 保持原布局                       | 不出现         |
| 无可展示内容且超过 250ms     | 轻量“正在加载对话…”提示    | 保持占位，不重复放第二个 spinner | 不出现         |
| 已有内容，正在刷新           | 保留文字、卡片、选中结果   | 保留画布和交互上下文             | 不出现         |
| 无内容，真实请求失败         | 错误说明及按钮             | 不显示误导性首页                 | 显示           |
| 已有内容，刷新失败           | 保留内容，增加小型错误提示 | 保留已有工作区                   | 显示           |
| 会话已删除或不是 Studio 会话 | 明确不可用状态             | 不展示不相关会话内容             | 不反复自动重试 |
| 主动切换或卸载导致取消       | 不产生错误提示             | 不提交旧结果                     | 不出现         |

250ms 为本方案的初始交互阈值，可在验收时调整，不是人为延长请求或业务就绪的等待。

### 5.3 关键代码和接入点

延迟提示的定时器绑定当前任务身份：

```ts
const taskLoadingTimer = setTimeout(() => {
  if (!canCommit(task)) return
  setLoadState("visibleLoading", true)
}, 250)
```

结束、失败、取消、scope 变化与卸载都清理定时器。开始新的读取时重置当前访问的错误与 `visibleLoading`，不能清空可展示的已有消息或选择结果。

重试入口：

```ts
const retrySessionMessages = () => {
  const sessionID = input.sessionID()
  if (!sessionID) return Promise.resolve()
  return loadSessionMessages(sessionID, { reason: "retry" })
}
```

重试进行中禁用按钮，避免重复点击不断取消并重启请求。失败按钮只接管 GET 快照重读，不重新提交推荐或生图操作。

新增 `StudioSessionLoadState` 组件只接收状态和回调，不访问公共 Sync/GlobalSync：

```tsx
<StudioSessionLoadState
  state={sessionLoadState}
  onRetry={() => void retrySessionMessages().catch(handleSnapshotLoadError)}
/>
```

在 `studio-page.tsx` 的中心内容和右侧工作区两个 `fallback` 分支接入：中心区负责展示控件，右侧只保持一致的空/错状态。已有 `displayTurns()`、pending 生成或 SSE 内容存在时，不用错误组件替换它们；刷新失败提示作为非遮挡内容展示。

不要只用 `visitedSessionIds` 判断“已经加载成功”。它在会话切换过程中就会写入，不能替代加载状态。也不要把任意 `dataStore.message[id]` 存在等同于完整快照成功，因为消息可能先由 SSE 到达。

为组件补 `role="status"` / `role="alert"`、可访问的重试按钮名称和 Studio 专属样式。与当前 Studio 文案方式保持一致，不修改公共语言资源或通用 Toast 行为。

## 6. 事项四：并行读取详情与消息

### 6.1 调整位置

将 `studio-session-data.ts` 中现有的 `session.get().then(() => session.messages())` 替换为同一任务下的并行读取。

使用现有 SDK 请求选项传入 `signal` 和 `throwOnError`，不修改生成的 SDK 文件、不新增接口，也不改变原有请求的 directory/workspace 参数语义。

### 6.2 关键代码

```ts
async function readFullSnapshot(sessionID: string, signal: AbortSignal) {
  const client = input.globalSDK.client
  const siblings = new AbortController()
  const options = {
    signal: AbortSignal.any([signal, siblings.signal]),
    throwOnError: true as const,
  }

  try {
    const [detail, messages] = await Promise.all([
      client.session.get({ sessionID }, options),
      client.session.messages({ sessionID }, options),
    ])

    if (!detail.data || detail.data.agent !== "octo_studio") {
      throw new InvalidStudioSession()
    }

    // 校验响应数据形状；data: [] 是成功的空消息列表，缺失/错误响应不是。
    return { session: detail.data, items: messages.data }
  } finally {
    siblings.abort()
  }
}
```

这里用独立 `siblings` controller：某一个请求失败时终止另一个请求，但保留原始错误。不能在真实失败时 abort 父任务 controller，再把这次失败错误归类成“用户主动取消”。

还需要满足：

- 两个请求在任意一个返回之前都已经发出。
- 即使消息先返回，也不能在会话类型验证之前展示。
- 详情验证通过后，可以保留现有详情记录的提前提交，供菜单使用；必须先经过任务身份校验，且不能提前设置完整快照就绪。
- 任意请求失败时，不能把缺失消息响应默认为 `[]` 并当作成功。
- 快照最终提交仍经过 `canCommit()` 和原有 SSE/推荐合并规则。
- `readFullSnapshot()` 的原始异常被调用方处理，主动取消则由任务身份和取消标记识别。

并行后的网络等待近似由 `T详情 + T消息` 变为 `max(T详情, T消息)`；实际收益受接口耗时和调度影响。两者本来都很快时，这一项不会产生显著的秒级改善。

## 7. 测试与验收

### 7.1 消息转换回归

扩展 `turns.test.ts`，调用实际 `buildStudioTurns()`：

- 常规 user/assistant 配对、缺少 assistant、多条 assistant、乱序输入及相同时间戳。
- assistant 位于 user 之前；原始输入顺序与时间排序顺序不同。
- 隐藏推荐引导、流式扩写、完成和取消状态。
- 编辑入口、多图/视频结果、失败结果、fallback 和最后轮次标记。

使用明确的期望结果和已有业务测试，不在测试里复制一份旧转换算法充当实现。可增加较长消息集验证输出，但不将本机耗时阈值写成易波动的单元测试。

### 7.2 请求与状态回归

扩展 `studio-session-data.test.ts`，用受控 Promise/测试传输层驱动真实 hook：

1. 同一次访问、同一 scope/session 的 `visit` 与 `sync` 只发一组请求，并复用同一 Promise。
2. 正在读取旧快照时发生推荐写入，`recommendation` 创建新读取；旧结果后到也不覆盖。
3. 生成取消/刷新/重启、编辑入口写入后，`mutation` 取得新快照。
4. A → B → A 时，第一次 A 的晚到结果不能提交到第二次 A 访问。
5. scope 或账号切换、离开 Studio、会话删除后，旧结果和加载定时器全部失效。
6. 一个请求失败时终止兄弟读取，错误仍被记录为真实失败。
7. 模拟传输层不响应 abort，旧结果仍被身份校验拦截。
8. 无效会话、404、空消息列表分别进入正确状态。
9. 消息先到、详情未校验时，不展示未验证内容。
10. 原有推荐预览保护、终态保护和删除墓碑测试继续通过。

为取消、切换、失败增加相应测试，不只测试新辅助函数或复制内部判断。

### 7.3 推荐集成回归

- 原有推荐版本去重保留，不引入同版本的额外自动加载循环。
- 快照被新任务替代属于主动取消，不产生“推荐状态/消息同步失败”误报。
- 旧消息快照不能让新推荐操作误判同步成功。
- `snapshotReady()` 只有完整、有效、新任务提交成功后才为 true。
- 推荐失败恢复、重新同步和扩写确认行为不变。

### 7.4 UI 回归

- 小于 250ms 的请求不闪加载提示；超过阈值后有轻量状态。
- 未缓存读取失败可重试；重试中的按钮禁用。
- 缓存刷新失败保留文字、卡片和工作区；不闪回首页。
- 进入默认空白首页不显示加载失败或无效 spinner。
- 同一错误只出现一处主提示；无持续的重复 Toast。
- 错误和取消不破坏选图、画布、视频、滚动位置以及推荐输入区。

### 7.5 校验命令

从 `packages/app` 目录执行，不从仓库根目录跑测试：

```sh
bun --conditions=browser test --preload ./happydom.ts ./octoapp/pages/studio/turns.test.ts ./octoapp/pages/studio/studio-session-data.test.ts ./octoapp/pages/studio/studio-session-load-state.test.tsx ./octoapp/pages/studio/studio-session-refresh.test.tsx ./octoapp/pages/studio/studio-prompt-recommendation.test.ts ./octoapp/pages/studio/studio-prompt-recommendation-recovery.test.ts ./octoapp/pages/studio/studio-prompt-state.test.ts ./octoapp/pages/studio/studio-prompt-expansion-review.test.ts ./octoapp/pages/studio/studio-prompt-expansion-review-view.test.tsx ./octoapp/pages/studio/studio-recommendation-mode.test.ts ./octoapp/pages/studio/studio-turn-anchor-nav.test.tsx
bun typecheck
```

TSX 测试沿用仓库现有 Studio DOM 测试的编译和测试设置，不为本轮修改公共测试配置。`--conditions=browser` 确保 Solid 的 effect 在测试中实际执行。

涉及 `createEffect` 的测试必须确认使用客户端 Solid 运行时，并断言 effect 已发起预期请求，避免 SSR 运行时不执行 effect 却让取消/切换测试假通过。必要设置放在 Studio 测试文件内，参照现有 Studio DOM 测试，不改公共配置。

最终检查：

```sh
git diff --check
git diff --name-only
```

文件清单必须符合第 2 节；不额外改公共初始化、SDK、后端或其他模块。共享实现没有修改，也仍需在测试包中确认 Design/Insight/Chat 正常进入和切换。

## 8. 实施批次与完成清单

建议分三批，方便独立审查和定位回归：

1. 只提交消息索引优化与转换测试。
2. 提交请求协调、并行读取、推荐刷新衔接及数据/恢复测试。
3. 提交延迟加载、失败与重试 UI，以及对应测试。

事项二与事项四共享同一读取任务，放在同批实现，避免两套取消和状态逻辑。

- [x] `buildStudioTurns()` 消除关联匹配中的重复全表查找，业务输出不变。
- [x] 普通读取可安全复用，明确刷新能取得新的完整快照。
- [x] 快速切换、卸载与删除时，旧请求不提交、不误报。
- [x] 详情与消息并行读取，类型校验和快照提交顺序正确。
- [x] 推荐恢复、流式预览、删除保护及完整快照语义保留。
- [x] 慢加载有轻量提示，真实失败可重试，已有内容保留。
- [x] 相关测试、类型检查和差异范围检查通过。
- [ ] 测试包完成 Studio 以及其他模块基本回归。

### 8.1 本地验证记录（2026-11-30）

- 上述 9 个测试文件：214 项通过，0 项失败。
- 在 `packages/app` 执行 `bun typecheck`：通过。
- `git diff --check`：通过；变更仅涉及第 2 节列出的 Studio 文件、测试和本文档。
- `turns.test.ts` 原有 fixture 将多轮 assistant 的 `parentID` 固定为 `msg_0`，与对应 user 不匹配；已先用原实现确认同样的 32 项失败，再修正 fixture 的父消息关联。原有业务断言保持不变。
- 推荐初始化集成测试实际连接推荐 hook 和会话数据 hook，验证写入期间的旧请求被取消、写入后的引导消息成功提交、忽略 abort 的旧响应不能覆盖结果。
- 未重启应用或后端，也未在本机运行 Windows 安装包。首次启动立即切换 Studio、真实网络失败、画布/选图/滚动保留及其他模块切换仍需测试包人工验收。

### 8.2 Review 回归修复（2026-12-01）

本次生产代码只调整 `studio-session-data.ts` 和 `studio-page.tsx`：

1. 增加本次访问有效快照标记，保持空会话后台刷新时的页面布局；首页接入刷新错误及重试，复用统一重试处理。
2. 扩写编辑使用已验证快照，并校验当前推荐所需的消息版本、任务占用和恢复状态。同版本刷新失败保留编辑和确认能力；新版本消息缺失或推荐写入中保持禁用。
3. 路由重新进入删除墓碑对应的会话时，恢复 `not-found` 错误，不发请求，不停留在无提示的 idle 状态。
4. 右侧空工作区也依据 `hasLoadedSnapshot()` 保留占位内容，同会话后台刷新或网络刷新失败不会清空；首次读取尚未完成、会话删除或无效时继续隐藏。

验证结果：

- 第 7.5 节的 11 个测试文件：234 项通过，0 项失败；`bun typecheck` 和 `git diff --check` 通过。
- 数据测试覆盖有效快照保留、重新访问与账号切换重置、404/无效会话清理、删除后返回不再请求。
- 新增集成测试使用实际 SDK、会话/推荐/扩写 hook 和真实状态/扩写视图组件；以受控传输响应驱动刷新，验证普通输入节点、焦点、选区和引用节点保持，以及扩写草稿、确认按钮与版本/写入保护。
- DOM 测试使用最小页面组装及 contenteditable 输入节点，并非整个 `StudioPage` 或真实 `StudioComposer` 的端到端测试。完整输入框及 Windows 桌面包交互仍需人工回归。
- 本次未修改公共初始化、SDK、后端或其他模块，也未重启应用或服务器。

本轮不实施分页、虚拟列表、长期缓存或 Turn 增量缓存。后续只有出现明确的长会话、响应体或渲染瓶颈时，再单独立项。
