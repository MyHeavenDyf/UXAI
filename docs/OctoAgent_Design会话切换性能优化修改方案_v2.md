# OctoAgent Design 会话切换性能优化修改方案（v2 修订版）

> 修订依据：在 `dev` 分支逐条核对原方案的代码断言，并合并此前对「切换会话 10s」的 Network 分析与已落地改动（分支 `fix/make-session-switch-pagination`，commit `1d0f4a8a1`）。
> 性质：静态核对 + 已有实测线索；瀑布图中的具体毫秒数（793KB `file/content`、327ms / 587ms 空档、3 次 `GET /session`）来自用户现场截图，本文档标注为「待运行时确认」，不作为已证事实。

---

## 0. 相对原方案的修订摘要

| 原方案条目 | 核对结果 | 修订 |
| --- | --- | --- |
| P0 `annotatedHtmlCache` 写入未消费 | ✅ 成立（`html-renderer.tsx:98` 声明、`:873-877` 写入，全仓无读取点） | 保留，升为最优先（改动最小、收益确定） |
| P0 annotate 重复（effect + buildSrcdoc） | ✅ 成立（`srcdoc` memo `html-renderer.tsx:1225-1242` 传 `annotateElements: true`，`srcdoc-builder.ts:64-65` 内再 annotate） | 与上一条**合并为同一项**：删掉无用 effect 后重复自然消失，不需再拆「统一入口」 |
| P0 多 Tab 恢复串行 | ✅ 成立（`make/index.tsx:4333-4360` 逐 Tab `await`；`:3964` 以 `void` 调用，**不阻塞首屏**） | 保留，但降级为「完整恢复时间」问题，不作为首屏阻塞项 |
| P1 跨会话文件内容未复用 | ✅ 成立（make 直接 `fetch ${sdk.url}/file/content`；`context/file.tsx:158-195` 有 in-flight 去重 + LRU） | 保留，补充关键差异：`useFile().load()` 走 `sdk.client.file.read` → `GET /file`，与 make 用的 `GET /file/content` **不是同一端点**，复用缓存前必须先对齐响应结构 |
| P1 iframe「非激活 Tab 不创建」 | ⚠️ 部分已实现：`result-viewer/index.tsx:209-224` 已有 `MAX_MOUNTED_HTML_TABS = 5`（激活 Tab 始终挂载），`:838` 用 `<Show>` 控制 | 改为「缩小挂载上限 / 挂载策略再评估」，不重复提「不创建」 |
| P2 logger 响应慢 | ✅ 已确认**不阻塞**：`utils/tracker.ts:132-161` 为 `void sendInteraction(...)` fire-and-forget | 从优化范围移除，仅保留「不要 await」的约束 |
| P1 Session 列表重复请求 | ⚠️ 存在多个调用源（`global-sync.tsx:257 loadSessions`、`agent-sidebar.tsx:306` 自建 `session.list`），但「一次切换 3 次」需 Initiator 确认 | 保留为「先定位再合并」，不做盲目的 debounce |
| 埋点 / 测试 / 风险 / 不做清单 | ✅ 合理 | 保留并裁剪，埋点复用现有 `utils/perf-log.ts` |

**原方案缺失、但对「切换 10s」更关键的四项（本次补入）**

1. 每次切换 2 个 `recursive=true` 的 `/artifact/list`（@ 提及用，服务端递归扫描预算 5s / 2000 目录）；
2. 文件面板常驻挂载（仅 `display: none`），隐藏时仍发 2 个非递归 `/artifact/list`；
3. `session/:id/children` 无响应缓存，且每个子会话各触发一次 `message?limit=800`（1 + N 级联）；
4. 初始消息页 800 条整包（已在本分支改为 make 页 100 条 + 顶部「加载更多」入口）。

---

## 1. 核对明细（可复查）

### 1.1 成立且应优先处理

- **无效 annotate**：`html-renderer.tsx:873-877` 的 `createEffect(on(() => props.content, ...))` 每次内容变化都执行 `extractHtmlContent` + `annotateElementsWithIds`（`packages/core/src/bridge-scripts/annotate-browser.ts`：`DOMParser` 解析 → 全树 walk → `documentElement.outerHTML` 序列化），结果写入 `annotatedHtmlCache`（`:98`）后**无任何读取点**。Tab 内容恢复时必然触发一次，793KB 页面下属于可观的纯浪费。
- **必要 annotate 仍需保留**：`srcdoc` memo（`:1225-1242`）→ `buildSrcdoc(..., { annotateElements: true })` → `srcdoc-builder.ts:64-65`。删 effect 不影响编辑 / 批注 / 检查依赖的 `data-od-id`。
- **Tab 恢复串行**：`make/index.tsx:4333-4360` 逐 Tab `await fetch`，随后逐个 `await historyController.onTabOpen(tab)`；`:3964` `void hydrateRestoredTabs(...)` → 不阻塞首屏，但决定「完整恢复」时长与后台主线程占用。

### 1.2 需要修正的判断

- **iframe 挂载**：`result-viewer/index.tsx:209-224` 已限制最多挂载 5 个 HTML Tab（激活 Tab 恒挂载），`:838` `<Show when={mountedHtmlTabIds().has(tabId)}>`。原方案「非激活 Tab 不创建 iframe」大部分已实现，剩余可评估项是**上限值**与**恢复阶段是否仍为未挂载 Tab 预取内容**。
- **文件缓存复用**：`context/file.tsx:158-195` 的 `load()` 使用 `sdk.client.file.read`（SDK `GET /file`），make 恢复路径用 `GET /file/content`（SDK 另有 `/file/content` 两个方法）。端点不同 → 复用前需确认响应结构一致或加适配层，否则会出现「缓存命中但字段缺失」。
- **logger**：`utils/tracker.ts:155-161` 为 `void` 调用，UI 不等待，响应慢不构成阻塞。

### 1.3 待运行时确认

- 瀑布图中 793KB `file/content` 之后的 327ms / 587ms 空档是否对应主线程 JS（需 Performance 火焰图 / Long Task / User Timing）。
- 一次切换内 3 次相同 `GET /session?directory=...` 的发起方（Network Initiator / 调用栈）。
- 两张截图描述的是**不同场景**：早期截图（4 个 `artifact/list` + `children` + `message`）里没有 `/file/content`，说明那次切换没有 Tab 恢复；本方案必须按场景分别验收。

---

## 2. 修订后的优先级与方案

### P0-A 删除无效 annotate（`html-renderer.tsx`）

1. 全仓确认 `annotatedHtmlCache` / `setAnnotatedHtmlCache` 无间接或动态消费（当前 grep 结果：仅 `:98` 与 `:876`）。
2. 删除该 signal、写入 effect、以及仅为其服务的 import；**不动** `buildSrcdoc` 内的必要 annotate。
3. 回归：元素 ID、编辑定位、批注锚点、检查模式、快照、资源收集。
4. 埋点确认少一次 DOM 解析（`html_annotate` 计数）。

预期收益：每次 Tab 内容变化少一次 `DOMParser` + 全树遍历 + 序列化；793KB 页面量级下是最大的单项确定性收益。

### P0-B 切换时不再发递归 / 隐藏面板的产物列表请求

1. **@ 提及文件改按需加载**：`make/index.tsx:2013` 的 `artifactFiles` resource（key 含 `params.id`，每次切换 2 个 `recursive=true` 全量扫描）改为「消费方打开时 `ensure()` + 共享缓存」。注意 `artifactFilesMirror()` 有 6 个消费点（`:7168 / 7259 / 7652 / 7741 / 7918`，以及 `:5292`、`:5413`），必须覆盖 @ 面板、addon-menu、model-edit-area-dialog、prototype-property-editor、html-renderer，漏一个就会出现空态。
2. **隐藏面板不刷新**：`result-viewer/index.tsx:566-583` 只用 `display: none` 隐藏 `DesignFilesPanel`；给面板加 `visible` prop 并纳入 `design-files-panel.tsx:199-224` 的 `resourceKey`，`visible === false` 时跳过 `refresh()`（保留 store 数据，不卸载）。

预期收益：每次切换少 4 个请求，其中 2 个是服务端预算 5s 的递归扫描。

### P0-C Tab 恢复：当前优先 + 有界并发 + generation token

1. 先恢复 Tab 元数据 / 顺序 / activeTab / 视图模式，不等待内容。
2. 当前激活 Tab 优先；非激活 Tab 进入后台有界队列（初始并发 2）或打开时按需加载。
3. 每次会话切换生成 generation token；迟到结果丢弃，可取消则取消。
4. 失败 Tab 保留可重试状态，不得写成空内容并永久标记已加载；关闭 Tab 后迟到响应不得复活。
5. HTML 历史基线（`historyController.onTabOpen`）改为按需 / 低优先级。

### P1-A 消息与子会话（部分已落地）

- ✅ 已完成（分支 `fix/make-session-switch-pagination`）：`SyncProvider` 支持 `initialMessagePageSize`（默认 800 不变），make 页传 100；新增顶部「加载更多」入口（滚到顶自动 + 按钮兜底）、锚点保持、首轮与其余轮次统一为单个 `For`。
- 待做：`session/:id/children` 结果缓存（`child-session-restore.ts:189-199` 目前只有 in-flight 去重）；子会话消息按需加载，消除 `children` → 每子会话一次 `message?limit=800` 的 1 + N 级联。

### P1-B 文件内容缓存复用

- 复用 `context/file.tsx` + `context/file/content-cache.ts`（40 条 / 20MB LRU + in-flight 去重），**不要新建第二套缓存**。
- 先确认 `GET /file`（`sdk.client.file.read`）与 make 使用的 `GET /file/content` 响应结构是否一致；不一致则加适配层或统一到同一端点。
- Key 必须含 `directory` + 规范化路径 + 版本（mtime/size 或内容 hash）；无版本信息时用短 TTL + 保存 / 重命名 / 删除 / 外部变更事件失效；失败结果不缓存；单个调用方取消不得误取消共享请求。

### P1-C Session 列表重复请求

- 先用 Network Initiator 定位发起方（已知至少两处：`global-sync.tsx:257 loadSessions`、`agent-sidebar.tsx:306`），再按完整参数（directory / roots / scope / category / limit / cursor / order）生成 Key 合并；不得用 debounce 掩盖来源。

### P2（不列入本轮）

- logger：已确认 fire-and-forget，只需保持「不 await」。
- iframe 深度优化：先加 `iframe_load` / `iframe_ready` / 首次可见指标，再评估是否缩小 `MAX_MOUNTED_HTML_TABS`（当前 5）。
- srcdoc 缓存：若要做，Key 必须含内容 hash + 全部 Bridge 开关 + refreshKey，且有容量上限与 LRU。

---

## 3. 埋点（复用现有体系）

沿用 `utils/perf-log.ts` 的 `PERF_PREFIX` + `x-octo-trace-id`，新增 `design.session_restore.*` 事件，不新建上报通道：

`start` / `metadata` / `file_cache`(hit|miss|inflight-hit, bytes) / `file_fetch` / `json_parse` / `html_extract` / `html_annotate` / `srcdoc_build` / `iframe_load` / `iframe_ready` / `history` / `tab_update` / `stale_result` / `complete`。

约束：Long Task 用 `PerformanceObserver` + 特性检测；生产环境采样或开关；不记录 HTML 正文与敏感路径；`performance.mark/measure` 用完清理；iframe `load` ≠ 首次可见。

---

## 4. 测试与验收

**单元**：文件缓存（hit/miss/LRU/失效/目录隔离）、in-flight 去重、Tab 恢复（active 优先 / 延迟 / 失败重试）、A→B 竞态、annotate 幂等（已有 `data-od-id` 不重复生成）、srcdoc Key 失效。

**集成场景**：单 Tab 小 HTML / 单 Tab ~800KB / 5 Tab（激活为最大页）/ 两会话共享同一文件 / 两目录同名文件 / 快速 A→B→C / 切换中关闭 Tab / 外部修改后重切 / 读取失败重试 / iframe 脚本异常降级。

**性能对照**：每场景冷 / 热缓存各 ≥ 20 次，报 P50 / P95，指标含切换总耗时、激活 Tab 可见耗时、请求数与字节数、`JSON.parse` / annotate / srcdoc / iframe load+ready 耗时、Long Task 次数与最大时长、缓存命中率、内存变化。

**必须按场景分别验收**：有 Tab 恢复的会话（`/file/content` 路径）与无 Tab 恢复的会话（`artifact/list` + `children` + `message` 路径）不可混用同一基线。

---

## 5. 实施顺序

1. P0-A 删除无效 annotate（半天，收益确定、可独立回滚）。
2. P0-B 产物列表按需 / 隐藏面板不刷新（1~2 天）。
3. P0-C Tab 恢复调度（2~3 天，含 generation token 与失败重试）。
4. P1-A 剩余项（children 缓存、子会话消息按需）。
5. P1-B 文件缓存复用（先对齐端点）。
6. P1-C Session 列表去重（先定位）。
7. P2 仅在有实测收益时做。

---

## 6. 风险与「本轮不做」

风险：缓存一致性（保存 / 外部编辑 / 重命名 / 删除）、跨目录污染（Key 含 directory + 版本）、异步竞态（旧会话迟到结果）、内存增长（大 HTML + srcdoc + iframe）、功能回归（`data-od-id` 相关能力）、安全边界（不可信 HTML 不注入宿主 DOM，保留 iframe sandbox）、并发上限、指标误判（Network 空档 ≠ JS 耗时）、日志开销。

本轮不做：不重写 Session / Message 服务端接口；不因 logger 慢就认为它阻塞 UI；不把 HTML 处理整体搬进 Web Worker；不取消 Bridge / 元素 ID / 编辑 / 批注能力；不引入无容量上限的全局 HTML 缓存；不用 debounce 掩盖重复请求；不以「页面能打开」作为性能优化完成依据；不因本方案回退已落地的消息分页入口。

---

## 7. 实施状态（分支 `fix/make-session-switch-pagination`）

| 项 | 状态 | 提交 | 说明 |
| --- | --- | --- | --- |
| 消息分页入口 + make 首屏 100 条 | ✅ 已完成 | `1d0f4a8a1` | `SyncProvider initialMessagePageSize`（默认 800 不变）+ 顶部「加载更多」+ 锚点保持 + 首轮渲染统一 |
| P0-A 删除无效 annotate | ✅ 已完成 | `122f20df8` | 删除 `annotatedHtmlCache` 及写入 effect，保留 `buildSrcdoc` 内必要 annotate |
| P0-B1 递归索引按需加载 | ✅ 已完成 | `122f20df8` / `7ed0d14d6` | 新增 `utils/artifact-files-cache.ts`；触发点改为显式回调（@ 触发器激活、AddonMenu `onOpen`、模型编辑弹窗挂载），已移除 document 级兜底 |
| P0-B2 隐藏面板不刷新 | ✅ 已完成 | `122f20df8` | `DesignFilesPanel` 新增 `visible` 并纳入 `artifactRefreshKey` |
| P0-C Tab 恢复调度 | ✅ 已完成 | 本轮 | 激活 tab 优先（内容 + 基线）→ 其余有界并发 2 拉内容 → 其余基线低优先级串行后台；generation token 丢弃旧会话迟到结果；`baselinedTabs` 保证同一 session 每 tab 只建一次基线；激活 tab 时按需补齐内容/基线（失败可重试） |
| P1-A children 缓存 | ✅ 已完成 | 本轮 | `createChildrenResponseCache()`（5s TTL，只缓存 HTTP 结果；新建/复用子会话时立即失效）；子会话恢复让路首屏（主会话消息未就绪时最多等 2s） |
| P1-B 文件内容缓存 | ✅ 已完成 | 本轮 | 新增 `utils/tab-content-cache.ts`（in-flight 合并 + 5s TTL + 20 条上限 + 失效）。**修正原方案的一个判断**：`sdk.client.file.read` 就是 `GET /file/content`，与 make 的 raw fetch 同一端点；但 `FileProvider` 在 octoapp 内未挂载、`useFile()` 不可用，因此单独实现而不复用其 store |
| P1-C Session 列表去重 | ⏸ 暂缓 | — | 已定位到多个调用源：`agent-sidebar` 一次发 3 个**不同参数**的 list（recent / pinned / grouped）+ fallback 单个 list、`global-sync.loadSessions`（bootstrap / `layout.tsx:580,650`）、`memory-dialog-store`、`studio-board-header`。参数不同不能盲目合并，需 Network Initiator 确认现场那 3 次是否同参后再做 |
| P2 logger / iframe / srcdoc 缓存 | ⏸ 不做 | — | logger 已确认 fire-and-forget；iframe 与 srcdoc 需先有埋点数据 |

### 本轮新增/修改文件

- 新增：`pages/make/utils/artifact-files-cache.ts`、`pages/make/utils/tab-content-cache.ts`
- 修改：`pages/make/index.tsx`、`pages/make/components/design-files/design-files-panel.tsx`、`pages/make/utils/artifact-refresh.ts`、`pages/make/components/result-viewer/{index,html-renderer,prototype-property-editor,model-edit-area-dialog}.tsx`、`utils/child-session-restore.ts`、`context/sync.tsx`

### 验证

- `bun typecheck`（packages/app）通过；`bun test ./octoapp/pages/make ./octoapp/context ./octoapp/utils`：660 pass / 14 skip / 0 fail。
- 未做 UI 实测：Tab 恢复调度、锚点、按需索引均需在真实会话上回归（见第 4 节场景）。

---

## 8. PR #1283 评审问题的修复（commit `fix/make-session-switch-pagination`）

| 评审项 | 修复 |
| --- | --- |
| P1-1 基线失败无法重试 / 单 Tab 异常中断整体 | `baselineTabHistory` 改为 in-flight Map 去重 + **成功后才写入 `baselinedTabs`** + 失败清理可重试 + 每 Tab `try/catch` 与日志；内容水合、Tab 激活 effect、`loadVersions` 均加异常隔离 |
| P1-2 缓存失效与 in-flight 竞态 | 两个缓存模块引入**失效代次（generation）**：失效时递增，请求返回时代次已变则**不回写缓存**；调用方（`hydrateTabContent` / `requestArtifactFiles`）比对代次后再写 store / UI 状态。Tab 缓存 Key 补 `serverUrl` + 路径规范化（反斜杠统一为 `/`），命中时更新访问顺序（LRU）+ 20MB 字节上限；索引缓存补条目上限 |
| P1-3 子会话未真正避让首屏 | plan/pattern 的 `scan` / `restore` / `ended` 六条路径统一走 `enqueueChildSync()` 队列：主会话消息就绪 + 一次 `requestAnimationFrame` + `requestIdleCallback`（无则 setTimeout）后才开始；活跃/刚结束子会话优先级更高；会话切换清空队列并作废在途任务；`restoreChildSessionsAfterFirstPaint` 同样改为「消息就绪 + 帧 + 空闲」 |
| P1-4 分页全局锁 / 异常吞噬 | 加载锁改为 `Map<sessionID, boolean>`（A 不阻塞 B）；`finally` 不再 `return`（不再吞异常），改为 `catch` 记录日志 + `historyLoadFailed` 提示、入口可点击重试；会话切换只跳过锚点修正 |
| P2-1/2/3 缓存容量与 Key | 见 P1-2 行（LRU 访问顺序、字节上限、条目上限、Key 含 serverUrl 与规范化路径） |
| 专项测试 | 新增 `tab-content-cache.test.ts`、`artifact-files-cache.test.ts`（真实 `Bun.serve`，覆盖 in-flight 合并、TTL、失效代次竞态、按 path 失效、Key 隔离、失败可重试、project scope） |

未采纳 / 仍待办：
- **真实首屏绘制信号**：本轮用「消息就绪 + rAF + idle」近似，未引入 Core Ready 状态机。
- **分页边界**：服务端按消息分页，边界可能落在某一轮中间（不会丢消息，但最早一轮可能缺少上文）；`userMessages()` 只渲染可见 user 消息，需在长会话上确认观感。
- **P1-C Session 列表去重**：仍需 Network Initiator 确认现场 3 次请求是否同参。
- **children 缓存陈旧窗口**：仅在 `-create` / `-reuse` 来源失效，其它路径在 5s TTL 内可能读到旧列表。

---

## 9. 第二轮评审（commit `b8023b9`）问题的修复

| 评审项 | 修复 |
| --- | --- |
| P1-1 失效后新调用方复用旧 in-flight Promise | 两个缓存的 in-flight 项改为 `{ generation, promise }`，**仅当代次一致才允许 join**；失效后的新请求发新请求。补充发现并修复了更底层的同类问题：`fetchArtifactList` 自身也有 in-flight 去重，失效后重拉会 join 到旧请求 —— 新增 `bypassInflight` 选项，按需索引缓存调用时跳过（并发去重由外层按代次负责） |
| P1-2 子会话队列跨会话 drain 竞态 | 队列抽成 `utils/child-sync-queue.ts`：drain 状态**按会话代次（token）隔离**，旧会话 drain 不阻塞新会话；`finally` 中队列非空则重新调度；`reset()` 清空队列并作废所有在途 waiter / drain |
| P1-3 主会话 2s 超时后无条件继续 | `waitForMainSessionLoaded()` 返回 boolean；`probeMainSessionReady()` 超时返回 false；队列与 children 恢复都改为**退避重试（最多 5 次，间隔 1s）**，仍未就绪则本轮放弃并记录诊断日志，不再抢占主会话加载 |
| P2-1 children 缓存无容量上限 | 增加条目上限（默认 20）、`set` 时清理过期项、命中更新访问顺序（LRU），并暴露 `size()` |
| P2-2 A→B→A 重复建基线 | 会话切换**不再清空 `baselineInflight`**（清空不会取消在途的 `onTabOpen()`）；条目按 `${sessionID}\n${tabID}` 记录并自行按 identity 清理，切回 A 时直接复用仍在途的基线任务 |
| 缺失测试 | 新增 `child-sync-queue.test.ts`（就绪后 drain、优先级、未就绪重试与放弃、已加载不入队、**A 未完成时切 B 不被阻塞**、单任务失败隔离）；两个缓存补「R1 在途 → 失效 → R2 立即发起」的并发竞态测试与「同代次仍合并」测试；`child-session-restore.test.ts` 补 children 缓存 TTL / LRU / invalidate 测试 |

验证：`bun typecheck` 通过；`bun test ./octoapp/pages/make ./octoapp/context ./octoapp/utils`：683 pass / 14 skip / 0 fail。




---

## 10. 第三轮评审（commit `61054f8`）问题的修复

| 评审项 | 修复 |
| --- | --- |
| P1-1 重试耗尽后任务永久停留 | 队列新增 `resume()`；give-up 后任务保留在队列，**同一 id 再次 enqueue 会重新调度**（不再因 existing 命中直接 return）；同一 token 只保留一个就绪探测 waiter（`waitingToken`）；页面在「主会话未就绪 → 就绪」跳变时调用 `childSyncQueue.resume()`；`restoreChildSessionsAfterFirstPaint` 放弃时标记 `childRestoreGaveUp`，就绪后重跑 `runChildRestore`（`runChildRestore` 从会话切换 effect 抽出，可重入） |
| P2-1 A→B→A 基线成功状态丢失 | 新增 `utils/tab-baseline-tracker.ts`：成功状态按 `${sessionID}\n${tabID}` 保留（**不再随会话切换清空**）、同 key 并发共享在途任务、失败不记录可重试、LRU 有界（默认 200）；已切走的会话不再发起新基线任务，在途任务允许完成并记录成功 |
| P2-2 `sync()` 返回 false 被忽略 | 队列 `sync` 契约改为 `Promise<boolean>`；失败按 `maxSyncRetries`（默认 2）退避重试，最终失败记录 `onSyncFailed` 日志并丢弃（可被后续 enqueue / resume 重新入队）；单个任务失败不阻塞后续任务 |
| 缺失测试 | `child-sync-queue.test.ts` 补：give-up → `resume()` 自动执行、放弃后同 id 再 enqueue 重新调度、单 waiter、`sync` 返回 false 的重试与最终丢弃、抛异常重试；新增 `tab-baseline-tracker.test.ts`：同 key 并发只跑一次、A→B→A 完成态不重复、在途态复用、失败可重试、跨 session/tab 隔离、LRU 淘汰 |

验证：`bun typecheck` 通过；`bun test ./octoapp/pages/make ./octoapp/context ./octoapp/utils`：693 pass / 14 skip / 0 fail。

仍待办：真实首屏绘制信号（目前为「消息就绪 + rAF + idle」近似）、分页边界观感、Session 列表重复请求的 Initiator 定位、真实 Design 页面冷/热缓存 P50/P95 回归。

---

## 11. 第四轮评审（commit `2a11fcd`）问题的修复

| 评审项 | 修复 |
| --- | --- |
| P1-1 `childRestoreGaveUp` 晚设置导致错过 ready 事件 | 抽出 `utils/child-restore-controller.ts`，改为**状态驱动**：`request(sid)` 记录 pending，pump **每次尝试都重新读取 `isMainReady()`**（不再依赖一次性 `false→true` 跳变）；单飞 `running` 锁 + 运行中 `notifyReady()` / `request()` 置 `rerun` 补跑，因此「最后一次等待期间就绪」不会丢事件；放弃后 pending 保留，`notifyReady()` / 新 `request()` 可再试，`maxCycles` 防无限循环；`reset()` 随会话切换丢弃旧 pending |
| P2-1 最终失败任务 `resume()` 无法恢复 | 队列引入 `failed` 表与任务 `attempts`：本轮重试耗尽后保留在 `failed`，**`resume()` 会重新入队**（跳过 `isLoaded`）；累计尝试达 `maxTotalAttempts`（默认 6）后彻底丢弃并回调 `onSyncDropped`；修正模块注释与实现一致 |
| P2-2 children API 失败无恢复状态 | `runChildRestore` 返回 `boolean`（children 请求抛错 → `false` + `reason=children-fetch-failed` 日志），由状态机按 `restore-failed` 有限轮重跑，不再与「主会话未就绪」混用同一个标记 |
| 日志字段歧义 | `onSyncFailed` / `onSyncDropped` 改为 `{ mainSessionID, childSessionID, source, attempt, final }` |
| 缺失测试 | 新增 `child-restore-controller.test.ts`：就绪即恢复、未就绪放弃后 pending 保留、**最后一次等待期间就绪仍恢复**、children 失败有限轮重跑与再试、会话切换 reset、单飞；`child-sync-queue.test.ts` 补：最终失败入 `failed` 且 `resume()` 重跑、累计上限丢弃、`resume` 跳过已加载任务 |

验证：`bun typecheck` 通过；`bun test ./octoapp/pages/make ./octoapp/context ./octoapp/utils`：702 pass / 14 skip / 0 fail。

仍待办：真实首屏绘制信号（目前为「消息就绪 + rAF + idle」近似）、分页边界观感、Session 列表重复请求的 Initiator 定位、基线 tracker 200 条 LRU 淘汰后的重复基线（`onTabOpen` 内部 `listVersions` 已提供幂等保护）、真实 Design 页面冷/热缓存 P50/P95 回归。
