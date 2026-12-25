# OctoAgent Design 会话切换卡顿修复方案

> 范围：`packages/app/octoapp`（前端）为主；仅「阶段二 2.3」可选触及服务端缓存。
> 依据：当前 `dev` 分支代码 + 一次会话切换的 Network 截图（4 个 `artifact/list`、1 个 `session/:id/children`、1 个 `session/:id/message?limit=800`、2 个 `POST /log`、2 个 `global/health`）。
> 性质：静态分析结论，10 秒的实际分布尚未测量；阶段一不依赖测量即可实施，阶段二/三需先完成阶段零的测量。

---

## 0. 阶段零：先量（0.5 天，不写新埋点）

仓库已有可复用的测量能力，**不要新建 `switchTraceId` 体系**：

| 观测点 | 位置 | 能回答什么 |
| --- | --- | --- |
| `[OCTO-PERF][HTTP][message] request.complete`（`totalDurationMs` / `resultCount` / `limit`） | `context/sync.tsx:397-407`（>2000ms 会 `perf.warn`），经 `utils/perf-log.ts` 批量 `POST /log` 上报 | 消息请求是否 >2s、实际返回条数 |
| 服务端 `db.complete` / `hydrate.complete` | `packages/opencode/src/session/message-v2.ts:1124`、`:1134` | 慢在 SQLite 查询还是 Part 组装 |
| `[artifact-scan] recursive scan`（`fileCount` / `directoryCount` / `durationMs` / `truncated`） | `packages/opencode/src/server/routes/instance/artifact-shared.ts:351` | 递归扫描真实耗时 |
| DevTools Network（Duration / Size / TTFB 列） | — | 请求级耗时、响应体积、是否重复 |
| DevTools Performance（Long Task / JSON Parse / Recalculate Style） | — | 主线程是否被渲染与 Store 更新占满 |

### 判定表

| 现象 | 优先做 |
| --- | --- |
| `message?limit=800` 耗时 > 2s 或响应体积很大 | 阶段二 2.1 / 2.2 |
| `recursive scan` 的 `durationMs` 很大 | 阶段一 1.1（已确定会减少请求） |
| 消息请求快、页面仍卡 | 阶段三 3.1（渲染） |
| 首屏已出、整体仍慢 | 阶段三 3.2 / 3.3 + 阶段一 |
| 同一 sessionId 出现重复 message 请求 | 查 `make/index.tsx:817-828` 的完整性 `force` 分支 |

同时必须先确认一个事实：**10 秒是「首次打开未缓存会话」还是「已打开过再切回也慢」**（`sync.tsx:540-542` 缓存命中会直接 return）。这决定阶段二的优先级。

---

## 1. 阶段一：切换时少发 4 个请求（不依赖测量，优先做）

### 1.1 @ 提及 / 设计资产文件改为按需加载

**现状**：`pages/make/index.tsx:2013` 的 `artifactFiles` resource，source key 含 `params.id`，因此**每次切换会话都会发 2 个 `recursive=true` 的 `/artifact/list`**（generated + uploaded）。服务端递归扫描预算是深度 24 / 2000 目录 / **5000ms 时间上限**（`artifact-shared.ts:105-108`），而这些数据只服务于 @ 提及与资产选择，切换会话时用户根本看不到。

**改法**：把「随 sessionId 自动重拉」改为「消费方打开时 `ensure()` + 共享缓存」。

- 新增一个轻量缓存模块（如 `pages/make/utils/artifact-files-cache.ts`）：按 `artifactListResourceKey(...)`（`utils/artifact-file-api.ts:57-75`）缓存结果，保留现有 in-flight 去重；提供 `ensure()` 与失效方法。
- `make/index.tsx` 不再用 `createResource` 驱动，改为在**消费方真正打开时**调用 `ensure()`：
  - `mentionState()` 变为非空（@ 面板，`make/index.tsx:1972`）；
  - addon-menu 打开（`components/addon-menu/index.tsx:74` 消费 `props.artifactFiles`）；
  - `result-viewer/model-edit-area-dialog.tsx`、`prototype-property-editor.tsx`、`html-renderer.tsx` 的文件选择器打开时。
- 现有 `artifactFilesMirror()` 有多个消费点（`make/index.tsx:7168 / 7259 / 7652 / 7741 / 7918`，以及 `:5292`、`:5413`），**不能只在 `mentionState()` 时拉**，否则资产面板会显示空态。
- `:5413` 的图片压缩逻辑在 mirror 为空时会退化为 `statFile`，可接受。

**验收**：切换会话时 Network 不再出现 `recursive=true` 的 `artifact/list`；打开 @ 面板时只发一次（generated + uploaded 各 1）。

**风险**：低。失败可回退为当前 `createResource` 实现。

### 1.2 隐藏的文件面板不刷新

**现状**：`components/result-viewer/index.tsx:566-583` 只要有 `sessionId`（或 project scope）就挂载 `DesignFilesPanel`，非 files 视图只用 `display: none` 隐藏；`design-files-panel.tsx:199-224` 的 `resourceKey`（`utils/artifact-refresh.ts:14-22`）在 session scope 下含 `sessionId`，因此**面板不可见时也会发 2 个非递归 `artifact/list`**。

**改法**：给 `DesignFilesPanel` 增加 `visible` prop（`props.viewMode === "files"`），把 `visible` 纳入 `resourceKey`；`visible === false` 时跳过 `refresh()`（保留 store 现有数据，不卸载组件，避免丢排序/选择/预览状态）。

**验收**：非 files 视图下切换会话无 `artifact/list`；切到 files 视图时发一次。

**风险**：低。

### 1.3 `children` 结果缓存（可选，半天）

**现状**：`utils/child-session-restore.ts:189-199` 只有 in-flight 去重，**没有响应缓存**，A→B→A 会重新发 `session/:id/children`。

**改法**：按 `${directory}\n${sessionID}` 缓存结果，失效条件：收到子会话创建/更新事件、显式刷新、TTL（建议 30s）。

**验收**：A→B→A 不重复请求 `children`。

**风险**：低—中（需正确失效，否则新建子会话不显示）。

---

## 2. 阶段二：消息量与 1 + N 级联

### 2.1 消息分页：补 UI 入口 + 初始页 800 → 100~200

#### 2.1.0 现状结论：数据层已就绪，UI 层缺失

**已具备（无需改动）**

| 层 | 位置 | 能力 |
| --- | --- | --- |
| 服务端 | `session.ts:829-886` | `limit` + `before` 游标（`before` 必须配 `limit`），有下一页时返回 `X-Next-Cursor` / `Link` |
| 服务端 | `message-v2.ts:1097-1147` | `page()` 按 `time_created desc` 取 `limit + 1`，`more` 时给 cursor（指向本页最旧一条）；`older()`（`:771`）按 `(time_created, id)` 比较，游标稳定；`hydrate()`（`:774`）用 `inArray` 批量取 parts，无 N+1 |
| 前端 sync | `sync.tsx:386-395` | `fetchMessages` 已传 `before`、已读 `x-next-cursor` |
| 前端 sync | `sync.tsx:418-501` | `loadMessages` 支持 `mode: "prepend"` → `resolveMessagePage`（`:131-146`）走 `merge(existing, fetched)` |
| 前端 sync | `sync.tsx:478-487` | 维护 `meta.limit / cursor / complete / loading` |
| 前端 sync | `sync.tsx:702-736` | `sync.session.history.more() / loading() / loadMore(sessionID, count?)` 三个 API 齐备 |

**缺失**：全 `octoapp` 内**没有任何调用方**使用 `sync.session.history.*`；唯一需要它们的 `pages/session/use-session-hash-scroll.ts`（入参含 `loadMore` / `historyMore` / `historyLoading`）自身也没有任何组件使用，是死代码。

**当前真实行为**：一次拉最新 800 条，**更早的消息永远不加载**（超过 800 的历史被静默截断，用户无入口）。因此「只把 800 改小」= 把静默截断从 800 变成 100~200，属于功能回退，必须先补 UI 入口。

#### 2.1.1 UI 入口设计

**触发方式**：滚动到顶部自动加载（主）+ 顶部「加载更早」按钮（兜底 / 可访问性 / 键盘可达）。

**触发条件（全部满足才发请求）**

1. `params.id` 存在且 `sessionMessagesLoaded()`（`make/index.tsx:775`）；
2. `sync.session.history.more(params.id)` 为 true —— 包成 `createMemo`（`history.more` 内部读 `store.message[sid]`、`meta.limit/cursor/complete`，在响应式作用域内可追踪）；
3. `!sync.session.history.loading(params.id)`（`loadMore` 内部也有 `meta.loading` 闸门，UI 侧再挡一层避免重复触发）；
4. `chatViewportEl().scrollTop <= TOP_THRESHOLD`（建议 120px）；
5. `autoScroll.userScrolled()` 为 true —— 排除首屏挂载与自动滚底时的误触发。

**顶部三态**：`加载中`（spinner，禁用按钮）/ `可加载`（按钮）/ `已到顶`（`more() === false`，显示「已加载全部」或直接隐藏）。

**步长**：`loadMore(id, count)` **显式传 50~100**，不要用默认值（`count ?? historyMessagePageSize`，`sync.tsx:721`，默认 2000，一次 prepend 2000 条会直接卡死主线程）。`historyMessagePageSize` 保留给「跳转到指定消息」类场景。

#### 2.1.2 滚动锚点保持

**首选：CSS `overflow-anchor`**。`createAutoScroll`（`packages/ui/src/hooks/create-auto-scroll.tsx:162-176`）在 `userScrolled` 为 true 时把 viewport 的 `overflow-anchor` 设为 `auto`；prepend 只在顶部插入新节点，浏览器会自动保持视口位置。

**必须配合的两点**

- 加载前调用 `autoScroll.pause()`，加载完成后**不要** `resume()`：否则 `contentRef` 的 ResizeObserver（`create-auto-scroll.tsx:178-195`）会把视口拉回底部。
- 注意 `handleScroll`（`:130-152`）在 `distanceFromBottom < threshold` 时会把 `userScrolled` 复位为 false；加载后内容变高、用户仍在顶部，需确认不会被误判为「回到底部」。

**兜底：手动锚点**（CSS 锚定失效时启用，例如锚点节点被重建）

1. 加载前：取 `chatContentEl()` 中第一条可见 turn 的 DOM（按 `data-message-id` 或 turn 根节点），记录 `rect.top - viewportRect.top`；
2. `await loadMore()`；
3. 在同一帧（`requestAnimationFrame`）内重新测量该 turn 的 `rect.top`，用差值修正 `viewport.scrollTop`；
4. 用 `params.id` 作为 token，切换会话后丢弃未完成的修正。

#### 2.1.3 渲染稳定性（必须一起改，否则 prepend 会抖动）

**问题**：首轮是独立渲染（`make/index.tsx:7393-7440`），其余在 `<For each={userMessages().slice(1)}>`（`:7441`）。prepend 后 `userMessages()[0]` 变成更早的一条，原第 0 条从独立块「搬进」`For` → 该 turn 重新挂载（重跑工具卡片 / HTML 预览 / 图片初始化）并产生布局抖动，同时会破坏 CSS 滚动锚定。

**改法**：统一为一个 `<For each={userMessages()}>`，由 `InsightTurn` 按 `index() === 0`（或外层 keyed `<Show keyed>`）区分首轮 props，保证 prepend 时已有 turn 的 DOM 不被重建。

**依赖前提（已核对）**：sync 层 prepend 用 `merge(existing, fetched)`（`sync.tsx:48-52`，保留已有 message 对象引用），再 `reconcile(message, { key: "id" })`（`sync.tsx:447`）写回 → 已有条目引用不变 → `<For>` 不会重建旧节点。回归时用 Performance 确认 prepend 只新增节点、不重建旧节点。

#### 2.1.4 状态与边界

- **会话切换**：切换时重置锚点状态与 pending 标记；`loadMore` 内 `touch()` 参与 LRU（`sync.tsx:719`），结果由 `tracked()`（`sync.tsx:433`）丢弃过期写入。
- **子会话**：`userMessages()` 合并了子会话消息（`make/index.tsx:1569-1583`），但 `history.loadMore` 只针对主会话。UI 入口先只管主会话，子会话历史交给 2.2。
- **排序**：sync 层按 id 合并（`sync.tsx:51`），make 页再按 `time.created` + id 排序（`make/index.tsx:1548-1553`），与服务端游标 `(time_created, id)` 一致，prepend 不会错序。
- **force 重拉不丢历史**：完整性检查（`make/index.tsx:817-828`）与 SSE 重连（`sync.tsx:575-584`）走 `force`，`limit = Math.max(meta.limit[key] ?? 0, initialMessagePageSize)`（`sync.tsx:545`），而 `meta.limit` 每次加载后被设为**已加载总数**（`sync.tsx:478`）→ 服务端返回最新 N 条 = 全部已加载，不会丢掉 prepend 的历史。需回归验证（`resolveMessagePage` 在 replace 模式下是整体替换，`sync.tsx:145`）。
- **busy 保护**：prepend 期间会话仍在流式输出时，parts 有 merge 保护（`sync.tsx:448-476`），需回归。

#### 2.1.5 回归清单

1. 切换会话后上滚加载、连续加载到顶、`more() === false` 时入口消失；
2. 加载中切换会话 / 加载中发送新消息 / 加载中 SSE 追加；
3. prepend 后视口不跳动（CSS 锚定与手动兜底各验证一次）；
4. prepend 后旧 turn 的 DOM 未重建（Performance 面板确认）；
5. `force` 重拉（完整性检查、SSE 重连）后已 prepend 的历史仍在；
6. revert 后加载、turn-anchor-nav 定位、快速来回滚动不重复请求；
7. 同一 sessionId 无重复 message 请求。

#### 2.1.6 两步上线

- **Step A（先修 bug，行为不变）**：只加 UI 入口 + 锚点 + 首轮渲染统一，`initialMessagePageSize` 保持 800。风险低，顺带修复「超过 800 条历史看不到」。
- **Step B（性能优化）**：把 `initialMessagePageSize` 降到 100~200（常量开关，长会话灰度），回归 2.1.5 全部项。

**验收**：Step A 后历史可完整加载且视口稳定；Step B 后未缓存长会话首屏可见 ≤ 1.5s。

**风险**：Step A 低—中；Step B 中（首屏页变小后更容易触发完整性 `force` 分支，需确认不产生重复请求风暴）。

### 2.2 子会话消息按需加载（消除 1 + N 级联）

**现状**：`make/index.tsx:1519-1546` 的 `restoreChildSessionsFor` 在拿到 `children` 后，对每个子会话调用 `sync.session.sync(childID)`，**每个子会话各发一次 `message?limit=800`**；`child-session-restore.ts:131-151` 已有并发上限 3 与 `isCurrent()` 中断。

**改法**：恢复阶段只拉 `children` + 子会话 session 元数据；子会话消息延后到对应轮次需要渲染/展开时再同步（`make/index.tsx:1490-1514` 的 `syncChildSessionOnce` 已是按需入口）。

**验收**：切换会话时 message 请求数从 `1 + N` 降到 `1`（或 `1 + 活跃子会话数`）。

**风险**：中（plan / pattern 卡片依赖子会话消息）。**先做 2.1 再评估**。

### 2.3 同一目录树被扫两遍（递归 + 非递归）

**现状**：`artifact-file-api.ts:57-75` 的 in-flight 去重 key 含 `recursive`，递归与非递归请求无法合并，同一棵目录树在一次切换中被扫两遍。

**改法**：前端加短 TTL 缓存（按 key，3~5s，文件变更事件失效），或服务端按目录 mtime / ETag 缓存。

**优先级低**：完成 1.1 + 1.2 后，切换会话时已经没有递归请求。

---

## 3. 阶段三：渲染与恢复（首屏已出但整体仍慢）

### 3.1 `InsightTurn` 列表虚拟化 / 渐进渲染

`make/index.tsx:7441` 是 `<For each={userMessages().slice(1)}>` 全量渲染，无虚拟列表；`InsightTurn` 内含工具调用、产物卡片、图片、HTML 预览。长会话下组件数量与主线程开销是 P0 验证项（阶段零的 Performance 录制确认后再做）。

### 3.2 Tab 水合：激活 Tab 优先 + 有限并发

`make/index.tsx:4333-4360` 的 `hydrateRestoredTabs` 逐 Tab 串行 `await /file/content`，随后逐个 `await historyController.onTabOpen(tab)`；调用点是 `void`（`make/index.tsx:3964`），**不阻塞首屏**，属后台开销。

改法：先水合当前激活 Tab，其余并发 2~3；HTML 版本历史延迟到该 Tab 真正激活时。

### 3.3 切换中断与任务隔离

统一用 `isCurrent()` + `AbortController` 覆盖：Tab 水合、artifact 刷新、子会话恢复。`design-files-panel.tsx:208` 已有 `createArtifactRequestVersion`（`utils/artifact-refresh.ts:31-42`）可作为范式复用。

---

## 4. 改动清单

| # | 问题 | 改动点 | 预期收益 | 风险 | 验证 |
| --- | --- | --- | --- | --- | --- |
| 1.1 | 每次切换 2 个递归全量扫描 | `pages/make/index.tsx:2013` + 新增缓存模块 | 切换少 2 个重请求；消除服务端 5s 预算风险 | 低 | 切换时无 `recursive=true` list |
| 1.2 | 隐藏面板仍刷新 | `components/result-viewer/index.tsx:566-583`、`design-files-panel.tsx:199-224` | 切换少 2 个请求 | 低 | 非 files 视图无 list |
| 1.3 | `children` 无缓存 | `utils/child-session-restore.ts:189-199` | A→B→A 少 1 个请求 | 低—中 | 重复切换无 `children` |
| 2.1a | 历史无加载入口（>800 条被静默截断） | `make/index.tsx`（顶部入口 + 锚点）、`context/sync.tsx:702-736` 接入 | 历史可完整加载；视口稳定 | 低—中 | 上滚可加载、视口不跳、无重复请求 |
| 2.1b | prepend 会重建首轮 turn | `make/index.tsx:7393-7441`（统一 `For`） | 避免抖动与 CSS 锚定失效 | 低 | Performance 确认旧节点未重建 |
| 2.1c | 首屏 800 条消息 | `context/sync.tsx:221`、`:545` | 未缓存会话首屏显著变快 | 中 | 首屏 ≤1.5s、force 重拉不丢历史 |
| 2.2 | 子会话 1 + N 次 message | `make/index.tsx:1519-1546` | message 请求数下降 | 中 | 请求数 = 1 + 活跃子会话 |
| 2.3 | 递归/非递归重复扫描 | `utils/artifact-file-api.ts:57-75` | 减少重复 IO | 低 | 同目录短时间只扫一次 |
| 3.1 | 历史全量渲染 | `make/index.tsx:7441` | 主线程 Long Task 下降 | 中—高 | Performance 无长任务 |
| 3.2 | Tab 串行水合 | `make/index.tsx:4333-4360` | 完整恢复时间下降 | 低 | 多 Tab 会话恢复更快 |
| 3.3 | 旧任务未取消 | Tab 水合 / artifact / 子会话恢复 | 快速切换不串数据 | 低 | 连续快速切换无脏数据 |

---

## 5. 实施顺序与验收

1. 阶段零测量（0.5 天），确认 10 秒分布与「首开 / 切回」差异。
2. 阶段一 1.1 + 1.2（1~2 天），纯前端、可独立回滚，**不依赖测量结论**。
3. 阶段二 2.1 Step A（2 天）：补 UI 分页入口 + 锚点 + 首轮渲染统一，`initialMessagePageSize` 不动（顺带修掉「>800 条历史看不到」）。
4. 阶段二 2.1 Step B（1~2 天）：初始页降到 100~200（常量开关 + 长会话灰度），跑完 2.1.5 回归清单。
5. 阶段二 2.2（评估后再定）。
6. 阶段三按测量结果决定是否做。

### 验收指标（建议目标，非当前实测）

| 指标 | 目标 |
| --- | --- |
| 已缓存会话切换至首屏可见 | ≤ 500ms |
| 未缓存会话首屏可见 | ≤ 1.5s |
| 未缓存会话主要交互可用 | ≤ 2s |
| 完整状态恢复 | ≤ 5s |
| 一次切换的请求数 | 无 `recursive=true` 的 `artifact/list`；message 请求数 = 1 + 活跃子会话数 |

### 回归场景（每类 ≥ 5 次，记录 P50 / P95）

短会话 / 长会话（数百轮）/ 多子会话（多个 Plan、Pattern）/ 多 Tab（多个 HTML）/ 大量图片与产物卡片 / 首次打开未缓存 / 已打开再切回 / 连续快速切换 / 切换中再次切换 / macOS 与 Windows 分别验收。

### 明确不做

- 不重构 `session.get`、`event`（SSE）、服务端 `artifact/list` 接口；
- 不新建埋点体系（复用 `utils/perf-log.ts` 的 `PERF_PREFIX` + `x-octo-trace-id`）；
- 每项改动都用常量或独立模块隔离，保证可单独回滚。
