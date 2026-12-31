# OctoAgent 性能问题深度分析（exp/harness-base-switch）

- 分析日期：2026-12-30
- 分支：`exp/harness-base-switch`（以 DeepSeek Harness 为运行时底座）
- 分析范围：`packages/app/octoapp`（真实前端入口，**非** `packages/app/src/`）、`packages/ui`、`packages/opencode/src/{runtime,server,provider}`
- 方法：6 路并行静态分析 + CDP 接入运行中 Electron 实例实测 + 服务端 `[OCTO-PERF]` 埋点日志与 72 MB 真实日志取证
- 本文所有结论均带 `文件:行号` 证据；标注「已复核」的为二次代码验证确认
- **P0 已全部实施**，见文末 [十、已实施的 P0 改动](#十已实施的-p0-改动2026-12-30)

---

## 目录

1. [实测数据](#一实测数据)
2. [Top 10 问题](#二top-10-问题按投入产出比排序)
3. [首页 / 首屏加载](#三首页--首屏加载)
4. [会话加载](#四会话加载)
5. [会话切换](#五会话切换)
6. [长会话](#六长会话)
7. [DSH 底座引入的额外开销](#七dsh-底座引入的额外开销)
8. [修复路线图](#八修复路线图)
9. [历史文档对照](#九历史文档对照已修复--仍存在)

---

## 一、实测数据

| 指标 | 实测值 | 含义 |
|---|---|---|
| 入口 chunk `index-FyCCdrFY.js` | **2.49 MB raw / 0.73 MB gzip**，单文件 | 首屏无 vendor 分割 |
| 首屏 JS 总量（含 `/make` chunk 闭包） | **~5.1 MB raw / ~1.49 MB gzip**，两轮串行 | 入口执行完才发起第二轮 |
| shiki 语言 chunk | 425 个（懒加载，正确） | — |
| `dist` 总体积 | 104 MB（含 9.4 MB 单个 sourcemap） | 部署负担 |
| **服务端日志单行** | **1.8 MB**（`service=fetch-debug`） | 72 MB 日志中 **97%** 是模型请求全文 |
| 模型请求体处理 | 每请求 **3 次 JSON.parse + 2 次 JSON.stringify** 全量 body | 长会话单轮数 MB 级主线程阻塞 |
| 当前会话 DOM | 510 元素 / 堆 44.5 MB | 会话较小时的基线正常 |

取证命令（可复现）：

```bash
# 日志体积分布
cd ~/.local/share/opencode/log
awk 'length($0)>100000 {s+=length($0)} END {print s}' 2026-12-29T014729.log   # 69889 KB / 71923 KB
awk 'length($0)>500000 {print substr($0,1,600); exit}' 2026-12-29T014729.log

# 入口 chunk 体积
cd packages/app/dist/assets
gzip -c index-FyCCdrFY.js | wc -c        # 0.73 MB
grep -oE 'import\("\./[^"]+"\)' index-FyCCdrFY.js | sort -u | wc -l   # 410（其中 425 个 shiki 语言 chunk 为懒加载）
```

---

## 二、Top 10 问题（按投入产出比排序）

| # | 问题 | 位置 | 影响 |
|---|---|---|---|
| 1 | **模型请求体被全量 parse/stringify 5 次 + 全文落盘** | `provider.ts:2489,2503,2572` + `describeInit:172` + `log.ts:403` | 每次发消息主线程卡顿；日志 1.8 MB/行 |
| 2 | **单会话读退化成整目录列表重建** | `runtime/session-view.ts:596-603` | 打开 1 个会话 = N 个会话的全量投影刷新 |
| 3 | **消息分页每页固定读 ≥5000 事件并全量投影** | `session-view.ts:654`（`HISTORY_PAGE=5000`） | 只要 20 条也付 5000 事件代价 |
| 4 | **标题栏 Agent 实例每 2 秒无条件轮询全量会话列表** | `agent-instances-entry.tsx:1214` | 空闲时也每秒付全量代价 |
| 5 | **发消息前先拉 DSH 全量会话列表** | `adapter.ts:240-250` | 一个布尔判断 = O(全部会话) |
| 6 | **每个 token delta 一次同步 SQLite + 一次 Effect 运行时 + 2 次 stringify** | `event-bridge.ts:734,126-140` | 流式帧率直接杀手 |
| 7 | **同一份 delta 走两条 SSE 到浏览器** | `runtime.ts:871` + 全局总线 | 浏览器 parse 两次 |
| 8 | **`/insight` 时间线无虚拟化 + 800 条初始页** | `insight/index.tsx:3718` / `sync.tsx:218` | 长会话 DOM 与内存线性爆炸 |
| 9 | **每个 turn 对整条 message 数组做 O(n) 扫描** | `session-turn.tsx:218-375`、`insight-turn.tsx:221-333` | 一条消息更新 → 所有 turn 重算，O(n²) |
| 10 | **切换会话时同步写 2.5 MB localStorage** | `tab-state-store.ts:14-15,51-63` | 主线程同步阻塞数十 ms |

---

## 三、首页 / 首屏加载

**首屏关键路径**：

```
index.html（内联 1KB theme 脚本）
  → 入口 index-FyCCdrFY.js  2.49 MB raw / 0.73 MB gz   ← 单文件，无 modulepreload
      parse/exec：i18n(en+zh) + katex + shiki + pierre + effect + zod + luxon
                  + 3 个侧栏 + 全部设置弹窗 + MarkedProvider
  → router 命中 "/" → Navigate "/make" → lazy import
      index-DVnA-zSS.js 635 KB + skill-config 977 KB + intent-confirm-card 361 KB
      + icons 333 KB + voice-input 106 KB + IconHost 64 KB   ≈ 2.5 MB raw / 0.74 MB gz
  → Provider 树挂载 → global bootstrap：GET /config, /provider, /path（3）+ /project（1）
      + onMount(rAF)：SSE GET /event（长连）
      + ModelsProvider：250ms 轮询 token → GET 远端 models api.json（no-store）
                        → invalidate config + providers（再 2 个请求）
  → MakePage 挂载 —— 被 <Show when={projectDir()}> gate 住，等 /path 返回
  → /path 返回 → 侧栏 session.list(30) + session.list(pinned) + session.list(grouped, limit 9999)
      + schedule.list + schedule.history + fetchSessionGroupList ×2
      + ensureChild：3× persisted（同步 LS）+ path/mcp/lsp/providers（4）
      + bootstrapDirectory：waitForPaint(1~2 帧) + 13 个任务
      + layout effect：再一次 loadSessions
      + LocalProvider → POST /experimental/runtime/warm  ← 服务端 spawn DSH 子进程
  → 首屏可交互
```

### 严重

#### F1｜入口 chunk 无任何 vendor 分割

- 位置：`packages/app/vite.config.ts:63-66`（`build` 只有 `target`/`sourcemap`）、`packages/app/vite.js:36-73`（无 `rollupOptions.output.manualChunks`）
- 入口静态拖入：katex 594 KB、shiki 全家 ~300 KB、@pierre/diffs 344 KB、effect 579 KB、zod 444 KB、luxon 259 KB、sdk v2 gen 293 KB、@kobalte/core 235 KB、**两套 i18n 字典（en 144 KB + zh 139 KB）**、3 个侧栏、全部设置弹窗
- 根因链：
  - `octo.tsx:48,55,56,57,63` 静态 import `OctoSidebar` / `MakeSidebar` / `PatternSidebar` / `InsightSidebar` / `SidebarFooter`（页面本身却是 lazy 的，`octo.tsx:80-88`）
  - `pages/pattern/modules/sidebar/sidebar.tsx:16` 与 `octo.tsx:63` 的 `insight/components/sidebar-footer` 都 import `DialogSettings` → 把整套设置页拖进入口
  - `octo.tsx:6,619` 静态引入 `MarkedProvider`，`packages/ui/src/context/marked.tsx:1-8` 拉入 `marked` / `marked-katex-extension` / `marked-shiki` / `katex` / `highlight-client`(→shiki) / `@pierre/diffs`
  - `entry.tsx:13-14` 静态 import zh 字典，**只为一个 DEV-only 报错文案**（`entry.tsx:33-37,105-107`），直接废掉了 `context/language.tsx:102-119` 已有的字典懒加载
- 修复：
  1. `octo.tsx` 4 个侧栏 + `SidebarFooter` 改 `lazy()`，只在对应 `isXxxPage()` 分支渲染
  2. `DialogSettings` 及 `settings-*` 子页改 `lazy()`
  3. `vite.config.ts` 加 `manualChunks`：`vendor-markdown`(shiki/katex/marked/pierre)、`vendor-ui`(kobalte/floating)、`vendor-sdk`(effect/zod/sdk gen)、`i18n`
  4. 删掉 `entry.tsx:13-14` 的 zh 静态 import

#### F2｜整页被 `/path` 查询 gate 住

- 位置：`packages/app/octoapp/pages/make/index.tsx:321-337`

```tsx
<Show when={projectDir()} keyed>
  {(dir) => <SDKProvider ...><SyncProvider><LocalProvider><MakeContent/>...}
</Show>
```

- `projectDir` 来自 `packages/app/octoapp/hooks/use-project-dir.ts:24-41`：只有 `server.projects.last()`（localStorage）或 `globalSync.data.path.home`（**网络**）有值才非空
- 冷启动（localStorage 无 lastProject）时依赖 `loadPathQuery`（`context/global-sync/bootstrap.ts:242-247`）返回 → **在 `/path` 回来前 `/make` 一个像素都不渲染**，硬串行多 1 个 RTT
- 修复：目录未就绪也渲染骨架 + 内容区 placeholder，让 `SDKProvider` 接受空 directory

#### F3｜`/make` 首屏静态拖入 1.7 MB 用不到的重型依赖

- 位置：`packages/app/octoapp/pages/make/index.tsx`
  - `:5` `ProseMirrorEditor`、`:10` `voice-input`、`:70` `TerminalPanel`
  - `:131-138` `InsightTurn` / `SessionTaskPlanDock` / `NativeCollabPanel` / `NativeGoalBar` / `NativeWorkflowPanel` / `NativePermissionControl` / `DialogSettings` / `NativeQueueDock` / `SessionTodoPanel`
  - `:255` `IntentConfirmCard`、`:257` `pattern-resource`（`pages/pattern/utils/pattern-resource.ts:1` `import JSZip from "jszip"`）
- chunk 实证：
  - `skill-config-CnvUl9uY.js`（977 KB / gz 289 KB）：prosemirror-view 242 KB、prosemirror-model 122 KB、prosemirror-transform 82 KB、insight-turn 101 KB、native-agent-panel 81 KB、agent-task-center 97 KB
  - `intent-confirm-card-BwwLbRGE.js`（361 KB / gz 106 KB）：property-editor-popup 157 KB + lucide-icons 39 KB + ajv ~90 KB
  - `icons-BSqNUO7Y.js`（333 KB / gz 99 KB）：jszip.min.js 95 KB + message-part 85 KB + dialog-archive 52 KB
- 首页（新建会话、编辑器为空）根本不需要归档 / 属性编辑 / 意图确认卡片 / 任务面板
- 修复：上述组件改 `lazy()`（`<Show when={params.id}>` 或首次交互时加载）；`jszip` / `archive-*` 只在归档动作触发时 `await import()`

### 高

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| F4 | 会话列表首屏被拉 3 遍，其中一遍 `limit: 9999` | `pages/make/sidebar.tsx:54`、`context/global-sync/bootstrap.ts:309`、`context/layout.tsx:573-585` | 老用户几百上千会话时是几百 KB JSON + 服务端排序 + 客户端全量 reconcile |
| F5 | 首屏即建 SSE + `no-store` 拉模型目录 + 触发 2 个二次重取 | `global-sync.tsx:605-620`、`models.tsx:138-150`、`network/models-api.ts:311-318`、`models.tsx:68-72` → `global-sync.tsx:737-740` | 并发连接池被 SSE 长连 + no-store 大 JSON + 2 个补拉占满，与 13 个 bootstrap 请求争抢 |
| F6 | 首屏就 `POST /experimental/runtime/warm` | `context/local.tsx:334-337` → `utils/runtime-warm.ts:22-46` → `server/routes/instance/runtime.ts:221-255` → `runtime/service.ts:875-886` | 服务端在最忙的几十个请求期间 spawn DSH 子进程；`visibilitychange` 还会 force 再发一次（`local.tsx:339-347`） |
| F7 | `bootstrapDirectory` 发请求前强制 `waitForPaint()` | `context/global-sync/bootstrap.ts:40-57,440` | 13 个请求整体延后 1~2 帧；配合 F2 相当于关键路径白等一次 |
| F8 | 36 个 `persisted()` store 同步读 localStorage | `utils/persist.ts:612-743`；首屏路径调用点：`context/server.tsx:175`、`models.tsx:159`、`layout.tsx:247`、`settings.tsx:159`、`permission.tsx:65`、`notification.tsx:126`、`command.tsx:243`、`language.tsx:197`、`local.tsx:90`、`octo.tsx:159,222` + 每目录 3 个（`child-store.ts:145,155,164`） | 每个都要 `getItem` + `JSON.parse` + merge + `JSON.stringify`，且 `readCurrent` 在值变化时**同步写回**（`persist.ts:230`） |

### 中 / 低

- **M1** 分组列表被两个 hook 各拉一次无去重：`hooks/use-make-groups.ts:47` + `hooks/use-session-groups.ts:36`
- **M2** 侧栏 mount 时无条件拉全量 schedule history（无 limit）：`hooks/use-schedule-sessions.ts:71,118`
- **M3** 生产构建给 console 全量套 `JSON.stringify` 序列化器：`octo.tsx:53-54` → `pages/insight/lib/console-serialize.ts:23-40`；`utils/perf-log.ts:56,459` 每 2s `POST /log`
- **M4** 生产 `sourcemap: true`：`vite.config.ts:65`，入口 map 单个 9.4 MB；`public/vendor/vditor` 23 MB 随 dist 走（`vite.js:15-31`）
- **L1** `@sentry/solid` 静态进首屏（81 KB 源）但 `Sentry.init` 有 DSN 才执行：`entry.tsx:3,150-167`
- **L2** `OctoSidebarLayout` 是死代码但仍保留 import 与 `persisted()`：`octo.tsx:158-219`（定义）+ `:48`（import）+ `:532`（注释确认不再使用）
- **L3** `index.html` 无 `modulepreload`：`packages/app/index.html:16,21` → 入口 747 KB gzip 执行完才发起 `/make` 的第二轮下载，白白多 1 个 RTT
- **L4** `luxon` 259 KB 只被 `context/models.tsx:3`（算 release_date）用；`effect` 579 KB 只被 `octo.tsx:14`（health 循环）+ SDK 用

---

## 四、会话加载

### 严重

#### L1｜`GET /session/:id` 被放大成整目录列表 + 全量投影刷新

- 位置：`packages/opencode/src/runtime/session-view.ts:596-603`（**已复核**）

```ts
export async function getRuntimeSessionInfo(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const infos = await listRuntimeSessionInfos({ directory: mapping.directory, archived: true })
  return infos.find((info) => info.id === octoSessionID)
}
```

`listRuntimeSessionInfos`（`:335-553`）做了：
- `RuntimeSessionMap.list()` = `SELECT * FROM runtime_session_map` **两次全表扫描**（`:492,510`，`session-map.ts:127-129` 无 where 无 limit）
- `SessionMeta.list()` **全表**（`:528`，`session-meta.ts:30-32`）
- 每会话 3~4 次单点查询：`ensureMapping`→`RuntimeSessionMap.get`（`:417`）、`getProjection`（`:419`、`:455`、`:469`）、`byOctoSession`（`:531`）
- 每会话 2 次同步 `realpathSync`（`:418,493`）
- `pooled(now, 4, refresh)` **同步**刷新所有 stale 投影（`:453-458`），其余 `void refresh()` 后台再读一遍（`:459-466`）
- `resolveProjectID(directory)` 走 Effect `WithInstance.provide` + `AppRuntime.runPromise`（`:139-154`）→ git 子进程（`project/project.ts:201-275`）
- 排序 + limit 全在内存（`:545-552`）；`read-model.ts:453-457` 的 `listProjections(limit=200)` 存在但列表路径根本没用

> **N=100 会话时，打开一个会话 ≈ 400+ 次同步 SQLite 查询 + 最多 100 次事件日志尾部读。**
> `Database.use` 是同步的（`storage/db.ts:210-222`），并发请求会互相拖住事件循环（SSE 心跳、事件桥都被卡）。

调用点（全部每次点击都付整目录重建的代价）：`server/routes/instance/session.ts:424`；`server/routes/instance/httpapi/handlers/session.ts:271,487,518`；`session-view.ts:3001,3008,3021,3029,3037,3044`（archive / pin / sort / unrevert / children）

修复：`getRuntimeSessionInfo` 直接用 `mapping` + `getProjection(dshSessionID)` + `SessionMeta.get(dshSessionID)` 组装单条 `Session.Info`，**完全不调用 list**。

#### L2｜消息分页每页固定读 ≥5000 事件

- 位置：`packages/opencode/src/runtime/session-view.ts:654`（**已复核**）

```ts
let windowSize = Math.max(HISTORY_PAGE, input.limit * 8)   // HISTORY_PAGE = 5_000（event-log.ts:16）
```

- `limit=20` 时窗口仍是 5000 → `readSessionEvents(control, id, lastSeq - 5000, 5001)`（`:659`）
- `control.ts:341-346` 一次 HTTP 拉 5000+ 事件；`control.ts:239-245` 先 `response.text()` 再整串 `JSON.parse`
- 对整个窗口跑 `toWithParts`（`memory.ts:271-849`）+ `MessageOverlay.apply`（`:660-663`）
- 排序后只留最后 `limit` 条（`:676-678`）
- 循环条件 `rows.length > input.limit || from === 0`（`:664`）——尾部 5000 事件产出的消息数 ≤ limit 时窗口**翻倍**（5000→10000→20000…），消息稀疏（大量 tool 事件）的会话会一路读到 seq 0，即**读全量日志**
- 不传 limit 时（`:1639-1641`）走 `getRuntimeSessionMessages` → `collectRuntimeEvents`（`event-log.ts:61-78`）读**整个**日志
- 无任何请求级/会话级投影缓存

修复：窗口按 `limit` 动态起步（如 `limit*4`，下限 200）；翻倍循环加上界；理想是让 DSH 侧按 message 边界分页。

#### L3｜读历史会同步拉起 DSH 子进程

- 位置：`session-view.ts:615,638` → `runtime/service.ts:1517-1529` `runtimeForSession` → `getRuntime(directory, route)` → `startRuntime`（`service.ts:889-1030`：`readDshVersion`、`ensureProfile` 写 profile、5 个 bridge 服务、spawn + `initialize` 30s 超时）
- 列表路径 `session-view.ts:384-388` 也会 `await getRuntime(target)`；代码注释自述「实测 ~2s per list」「2.6 s when it was awaited」（`:373-395`）
- `runtime-warm.ts:22-45` 只在 composer 场景 fire-and-forget（30s 冷却），**不覆盖打开历史会话**

修复：读路径优先使用只读控制面或已有投影，后台预热 runtime 后再读。

#### L4｜`toWithParts` 存在 O(n²)

- 位置：`packages/opencode/src/runtime/memory.ts:671-680`（**已复核**）

```ts
const root = out.findLast(
  (row) =>
    row.info.role === "user" &&
    !row.parts.some(
      (part) => part.type === "text" && part.synthetic === true &&
        asRecord(part.metadata).continue_recovery === true,
    ),
)?.info.id
```

每遇到一个 `user/message` 事件就从尾部线性扫描 `out` 里所有已生成行，并对每行每个 part 做 `some(...)`（内含 `asRecord` 分配）。复杂度 O(用户消息数 × 已生成行数 × 每行 part 数)。此外 `:307-313` 还额外分配一个 `events.length` 的 `upcomingModels` 数组并做一次全量反向遍历。

修复：用一个变量增量维护「最近一个非 continue-recovery 用户行 id」，循环里更新，去掉 `findLast`。

### 高

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| L5 | 历史 payload 完全不裁剪 | `memory.ts:394-419`（`output: tool.result.output` 原样全量）、`memory.ts:144-191`（apply_patch 的 `metadata.files[{before,after}]` 整文件全文）、`server/routes/instance/message-inspect.ts:13,25-45`（整页逐条 Effect Schema encode）、`session.ts:1185`（再 `c.json` 序列化一遍） | 单页可达数 MB~数十 MB；同一条消息被 schema encode + JSON.stringify 各走一遍。好消息：图片不内联 base64（`memory.ts:97-118`），GET message 有 gzip（`middleware.ts:96-103`） |
| L6 | `/insight` 与后台补拉用 800 条初始页 | `octoapp/context/sync.tsx:218`（**已复核**，上游 `src/context/sync.tsx:184` 是 80）、`pages/insight/index.tsx:488`（`sync(id)` 不传 limit）、`pages/directory-layout.tsx:42`、`pages/make/index.tsx:4361,4422,4437` | Make 页已做（`MAKE_INITIAL_MESSAGE_PAGE = 20`，`:294`），Insight/Chat 与后台补拉仍是 800 |
| L7 | 只读历史请求被放在写路径上 | `session-view.ts:642-649`（每次都 `await refreshSessionProjection`）、`:3068-3075`（todos）、`:1759-1766`（workflow trace）→ `read-model.ts:243-350` `runRefresh`（`control.events` + `control.state` + `behavior:"immediate"` 写事务） | 只读翻页产生 WAL 写入与写锁；多标签页并发翻页互相排队；`storage/db.ts:121` `wal_autocheckpoint=256` |
| L8 | 零预取 | `octoapp/context/global-sync/session-prefetch.ts:46-63` `runSessionPrefetch` / `:12-22` `shouldSkipSessionPrefetch` **在 octoapp 下没有任何生产调用方**（只有测试）；上游实现 `src/pages/layout.tsx:765-857` 未被 `octo.tsx:46`（引的是 `@/pages/layoutnet`）使用 | `sync.tsx:516-522` 只写 prefetch 元数据、`:563-586` 读它，但 `evict()` 会 `clearSessionPrefetch`（`:354`），净效果为零 |
| L9 | `session.list` 的 limit 不下推 | `server/routes/instance/session.ts:180-209` → `session-view.ts:562-593` `mergeRuntimeSessions` → `:552` 先构造全部 runtime info（含投影刷新）**最后**才 slice | 前端 `loadSessions` 传 `limit = store.limit + 50`（`global-sync.tsx:374`） |

### 中

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| L10 | 缓存驱逐对 `store.part` 全量扫描 | `global-sync/session-cache.ts:23-41`（`Object.keys(store.part)` × 每条 `parts.some(...)`）、`event-reducer.ts:161-182` | 触发点：每次 `touch()`（`sync.tsx:366-382`）、**每个** `session.created`/`session.updated` 事件（`event-reducer.ts:218,253`）、每次 `loadSessions`（`global-sync.tsx:428`）。`store.part` 以 messageID 为键，100 会话 × 数百消息 ⇒ 数万键 |
| L11 | 缓存只有条数上限，没有字节上限 | `octoapp/context/global-sync/session-cache.ts:11` `SESSION_CACHE_LIMIT = 100`（**已复核**；`src/` 那份是 40 但不生效）× `types.ts:137-138` `MAX_DIR_STORES = 30` / `DIR_IDLE_TTL_MS = 20min` | 最坏 30 目录 × 100 会话 × 800 消息 × 全量 parts（含完整 tool output / diff 全文）→ **内存无上界** |
| L12 | 队列外 bootstrap 入口未收敛 | `child-store.ts:272-291`（`child()`/`peek()` 默认 `bootstrap:true`）、`:179-186`（`ensureChild` 的 4 个请求无视 `bootstrap:false`）、`global-sync.tsx:286-297`（活跃目录绕过队列直连 `bootstrapInstance`） | 历史冷启动文档 §3.3 未收敛 |
| L13 | `TaskPlan.list` 是 O(计划数 × 任务总数) | `task-plan.ts:699`（一次全表取所有 plan）、`:716`（每 plan 调 `status`）→ `:727` `stepTasks` → `:545` **又一次** `TaskRegistry.list()` 全表（`task-registry.ts:156-164` 无 where 无 limit，`created_at` 无索引）后用 `stepPayload(task).planId` 内存筛（planId 藏在 payload JSON 里，无列无索引）；`:690-697` 展开 session family 时 `RuntimeSessionMap.list()` 全表 + 每条 mapping 调 `ancestry()`（`session-map.ts:145-155` 每层一次 SELECT） | 调用点 `service.ts:1091` 是**每次 session idle 事件**。200 计划 × 2000 任务 = 40 万行/次 |
| L14 | 缺索引汇总 | `session-meta.sql.ts:9-15`（无 pinned/archived 索引）、`task-registry.sql.ts:27`（无 created_at）、`submit-receipt.sql.ts:20`（无 created_at）、`session-map.sql.ts:70`（只有 `octo_session_id`；**无 `directory` 索引**，而目录过滤在 JS 里 `realPath()` 比较） | — |
| L15 | 打开会话可能连发 2~4 次 message 请求 | `pages/make/index.tsx:982-993`（完整性兜底 `force:true` 重拉整页）、`:5406-5412`（视口未溢出时 `loadMore` 循环）、`sync.tsx:573-586`（`runInflight` 把并发调用**排队串行**） | 每次都重跑 5000 事件窗口 |
| L16 | per-session 面板 N+1 扇出与串行阶段 | `components/native-agent-panel.tsx:1237`（jobs × N 子会话）→ `:1259-1261`（`session.diff` × N，**在 jobs 之后串行**）、`:1150-1200`（折叠态四级串行 probe） | — |

---

## 五、会话切换

### 已做对的部分（不要回退）

- `/make/A → /make/B` **组件不卸载重挂**：`@solidjs/router` `routeStates` 在 `route.key` 相同时复用（`node_modules/@solidjs/router/dist/index.js:917-941`）；`make/index.tsx:322` `<Show when={projectDir()} keyed>` 只在目录变化时重挂；`octo.tsx:537-543` `MakeSidebarLayout` 不重挂；`context/terminal.tsx:420-453` 终端按 workspace 缓存
- 消息已分页：`make/index.tsx:294` `MAKE_INITIAL_MESSAGE_PAGE = 20` + `:5445-5465` `maybeLoadHistory` + `:5471-5494` `jumpToTop`
- **时间线已用 virtua 虚拟化**：`make/index.tsx:141` `import { Virtualizer } from "virtua/solid"`、`:4106-4132`（`timelineRows` + `WeakMap` 行缓存 + `keepMountedRows`）、`:9597-9603`（`overscan=8`、`itemSize=480`）、`:2404-2411` / `:9696-9700`（`scrollToIndex`）
- Tab 改为「激活才水合」：`make/index.tsx:6011-6040`
- 隐藏文件面板不再刷新：`make/components/result-viewer/index.tsx:613`（传 `visible`）+ `design-files/design-files-panel.tsx:211,237`
- 单循环重连 + 指数退避 + 全抖动 + 上限：`context/global-sdk.tsx:81-102,226-228`；`global-sync.tsx:530-555`（`resumed=true` 跳过全量补拉）；`sync.tsx:641-651`
- child session 加载竞态：`utils/child-session-restore.ts:110-137`
- `/skill/refresh` 补 directory + 窗口内合并：`context/global-sync.tsx:686-702`
- 递归扫描排除依赖目录：`server/routes/instance/artifact-shared.ts:91-101`

**一次切换实际发出的请求**（session-scope 工作区，未缓存目标会话）：
`message?limit=20`×1、`session.children`×2、子会话 `message?limit=800`×N、评审子会话 `message?limit=800` + 最多 20 页×2000、`artifact/list?recursive=true`×2、`runtime/session/:id/engine`、`.../commands`、`.../goal`、`.../projection?unit=plan`、`runtime/plugins/events`（重连）、`runtime/session/:id/events`（新连接）、侧栏 `session.get`（列表缺失时）

### 严重

#### W1｜切换触发 2 个 `recursive=true` 的 artifact 全量递归扫描

- 位置：`pages/make/index.tsx:3136-3166`（resource source 含 `sessionId`，`ready: resultViewerReady()`；切换后 `resultViewerReady` 在 2 个 rAF 后翻真，`:1870-1890`）
- `pages/make/utils/artifact-file-api.ts:57-139`：只有 in-flight 去重，**无响应缓存**；key 含 `recursive`，递归/非递归无法合并
- 服务端 `server/routes/instance/artifact-shared.ts:105-108,300-352`：深度 24 / 5000 文件 / 2000 目录 / **5000ms 时间上限**，且**每个条目一次 `fs.stat`**
- 这些数据只服务 @ 提及与资产选择，切换时用户看不到，但与消息首屏并发争抢连接与服务端 IO
- 修复：`artifact-file-api.ts` 加 3~5s TTL 缓存 + `file.edited` 失效；或改由消费方（`mentionState()` 打开、addon-menu、文件选择器）调用 `ensure()`。代码工作区已用 `scope=project` 规避，可作范式

#### W2｜子会话 / 评审子会话 1+N 级联

- `pages/make/index.tsx:1694-1727` `syncChildSessionOnce` **不传 limit** → 默认 800（`sync.tsx:218`）
- `:1683-1691` `ensureChildTurnAnchor` 最多 10 页 × **2000 条/页**串行
- `:2099-2103` `loadCriticHistory` 最多 **20 页 × 2000 条**串行；`:2125-2155` `restoreCriticSessionsFor` 对每个评审/修改子会话 `Promise.all(loadCriticRecord)`
- `:5789-5791` 每次切换 `resetCriticSessions()` 后重新 `restoreCriticSessionsFor`（评审子会话**没有** `_childSessionCache` 那样的切回缓存）
- 每页回来都要 `clean/sortParts` + `reconcile`（`sync.tsx:411-412,480-511`），主线程 JSON 解析与 store reconcile 成片长任务
- 修复：恢复阶段只拉 `children` + 子会话元数据，消息延后到轮次需要渲染时再 sync；评审历史改 200/页 + 并发 2~3；给 critic/fix 子会话加 loaded 标记缓存；`ensureChildTurnAnchor` 加 limit 上限 + `AbortController` 随 `params.id` 取消

#### W3｜`session.children` 每次切换重复发两次，A→B→A 也重发

- `pages/make/index.tsx:1737-1740`（`restoreChildSessionsFor.fetchChildren`）与 `:2130`（`restoreCriticSessionsFor`）——同一接口两个独立请求
- `utils/child-session-restore.ts:198-209` `createChildSessionRestorer` 只有 in-flight 去重，**无响应缓存**
- 修复：按 `${directory}\n${sessionID}` 缓存 children 响应（失效：子会话 created/updated 事件、显式刷新、TTL 30s），两处共用

### 高

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| W4 | 只读面板请求会 `startRuntime` 拉起新 DSH 子进程 | `service.ts:1517-1529` → `:835-868` → `:888-925`（按 `directory+provider+model` 建键，未命中即 spawn + `ensureProfile` + 挂 6 个 plugin；命中时仍执行 `:632-667` `reclaim`，`maxRuntimes=4` / `idleReclaimMs=10min`）；前端 `native-agent-panel.tsx:58-86,280-345,883-937,1147-1170,1208-1262`、`make/index.tsx:9195-9215,9787-9812`、`runtime-composition.ts:738-742,794-808,883-887`（全部无缓存） | 仅仅「打开查看」一个模型路由不同的会话就会 spawn DSH 进程；在 >4 个不同路由的会话间来回切换会反复 spawn/dispose → 「越用越卡」 |
| W5 | 切换重连 3 类 SSE | `make/index.tsx:3336-3345`（`pluginEvents` 依赖 `params.id`，其实与 session 无关）、`insight/index.tsx:816-825`、`runtime-composition.ts:815-878`（每次 `connect()` 新建 fetch）、`shared-event-stream.ts:30-81`（最后一个 listener 退出即 `abort()`）、`make/index.tsx:1208-1362`（session 作用域 `sdk.event.listen` 随 `params.id` 退订重订）；服务端 `runtime.ts:894-897` 每次重连回放 1000 条事件（DSH 侧要 `sessionPersistence.open(sessionId,'read')` 读盘） | 修复：`pluginEvents` 提到挂载时订阅一次；session events 复用 `last-event-id`；`shared-event-stream` 最后一个 listener 退出后延迟 5~10s 再 abort |
| W6 | 缓存命中仍全量重算 + 全量重建 DOM | `make/index.tsx:1840-1865`（`userMessages`：主会话 + 全部子会话逐条 `selectLogicalUserMessages` 读 parts，再 `sortMessages` 全排序）、`:4112-4127`（`timelineRows` 重建）、`:9598-9602`（Virtualizer `data` 变化 → 可见行全部卸载重建；`keepMounted` 只覆盖**同会话**展开行）、`:5540-5547`（`tabStore.reset()`，iframe/HTML 预览全卸载）、`:5621-5628`（切回 `restoreTabs`）、`:6011-6040`（再 `/file/content` 水合）、`make/components/insight-turn.tsx:1075`（每个挂载轮次对**整个会话** `sortMessagesByTime`） | A→B→A 即使数据全在内存也要重跑 markdown 解析、图片初始化、工具卡/产物卡挂载与 iframe 重新加载 |
| W7 | 切换路径同步写 2.5 MB localStorage | `make/index.tsx:5545`（切换时 `persistTabsFor(prevSid, true)`）、`:4668-4673`、`:4677`（卸载兜底）→ `tab-state-store.ts:14-15`（`MAX_PERSISTED_TABS=20` × `MAX_INLINE_CONTENT_CHARS=128KB`）、`:39-42`、`:51-63`（同步 `setItem`，失败再整份重序列化重试）、`:65-83` | **已实测确认无去抖，每次 tab mutation 都写**。`localStorage` 写入同步阻塞主线程 |
| W8 | 切换 effect 内 6+ 次 `setChildSessionIDs` 未 batch | `make/index.tsx:5642,5659,5668,5728,5743,5752`（各自 `new Set(prev)`）、`:1667`、`:1760-1769` | Solid 每次 `writeSignal` 独立 `runUpdates`，未包 `batch()` 时每次写入都触发一轮完整重算 → 6+ 轮 `userMessages()` 全量 + `timelineRows` + Virtualizer 重排 |

### 中

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| W9 | 切换时两次全量扫 `sync.data.session` | `make/index.tsx:5639-5648`（plan 子会话）、`:5725-5734`（pattern 子会话）；effect 依赖 `sync.data.session`（`:5501`） | 修复：建 `parentID → children` 索引 memo，或直接用 `session.children` 响应 |
| W10 | 模型桥水合对全部会话做校验 | `make/index.tsx:669-675` → `context/local.tsx:437-439` `validModel` → `context/models.tsx:243,254-265`（线性 `find`） | 任何 `session.updated` 事件都会重跑（`event-reducer.ts:242` 按索引写入也会被 `for...of` 追踪到） |
| W11 | 侧栏每次会话事件全量重排三个分区 + 额外 `session.get` | `components/agent-sidebar.tsx:352-376`（pinned/recent/scheduled 各自 `filter+sort`）、`:765-790`（整条对象替换）、`:825-845`、`:847-893`（每次事件 `bustSidebarCache` + 50ms flush）、`:992-1002`（`backfillActiveSession` 500ms 后）、`:195-204`（缓存 TTL 30s / 8 条）；`components/session-list.tsx:532` `<For>` 无虚拟化；`pages/make/sidebar.tsx:8,21-36`（30/页）、`:38-46`（置顶无 limit）、`:48-57`（**分组一次拉 9999 条**） | — |
| W12 | 完整性兜底整页 force 重拉 | `make/index.tsx:982-993` `sync(id, { force:true, limit:20 })` → `sync.tsx:474-511` 整页 `reconcile` 消息 + 全部 parts | 修复：先只重拉 page 元信息校验 |
| W13 | 无界容器随会话数增长 | `make/index.tsx:412` `messageTimingMap`、`:5580` `_childSessionCache`、`:5634` `_planChildSessionCache`、`:5723` `_patternSubChildCache`、`:1311` `toolCallMap`（仅 `tool.success` 删除，abort 会残留） | — |
| W14 | 切换仍重发 `/engine` `/commands` `/goal` `/projection` | `native-agent-panel.tsx:65-84,280-345,883-937`；`make/index.tsx:3323-3334`（`dshCommands` resource 直接以 `params.id` 为 source）；`insight/index.tsx:803-813` | 修复：按 sessionID 做 SWR 缓存 |

---

## 六、长会话

> ⚠️ **重要**：`/make`（当前主用页面）**已用 virtua 虚拟化**（**已复核**，`make/index.tsx:141,9597-9603`）。但 `/chat/:id`、`/session/:id`、`/cowork/:id` 全部重定向到 `/insight`（`octo.tsx:105-115`），而 **`/insight` 确实没有虚拟化** —— 这才是长会话的重灾区。

### 严重

#### C1｜`/insight` 时间线无虚拟化 + 800 条初始页

- `pages/insight/index.tsx:3718` `<For each={userMessageIDs()}>`（外层 `ScrollView`，`:3697-3745`）；每元素渲染 `InsightTurn`（`components/insight-turn.tsx:640-799`）→ `SessionTurn`（`ui/src/components/session-turn.tsx:380-570`）
- 无 virtua / solid-list / 窗口化，也无「加载更早」分页（`grep loadEarlier|before:|historyMore` 在 insight 内无命中）
- `sync.tsx:218` `initialMessagePageSize = 800`（**已复核**），一次拉 800 条并全部挂载
- `TurnAnchorNav` 已预留 `onAnchorClick` 虚拟化接口（`make/components/turn-anchor-nav.tsx:27-29,160-165`）但 insight 没传 → 走非虚拟化 fallback（`:167-186`），每帧 `querySelectorAll` + 逐个 `getBoundingClientRect`（`:44-53,66-112,118-124`）；`:169-176` 甚至专门写了「强制把 `contentVisibility` 置为 visible 再恢复」的补丁
- 修复：`insight/index.tsx:3718` 换 `<Virtualizer>` / `scrollToIndex`；`initialMessagePageSize` 调回 80 + 加「加载更早」；`TurnAnchorNav` 接上 `onAnchorClick`

#### C2｜每个 turn 对整条 message 数组做 O(n) 扫描 → O(n²)

- `ui/src/components/session-turn.tsx:129` `allMessages`、`:218-241` `assistantMessages`（for 遍历全部消息）、`:247` `turnAssistantParts`、`:259-265` `isLatestTurn`（倒序扫全部）、`:322-337` `showAssistantCopyPartID`（双重循环）、`:360-375` `assistantDerived`（遍历全部 part 并对 reasoning 跑 4 个正则）
- `insight-turn.tsx:221-234` `assistantMsg`（`findIndex` 全量）、`:236-252` `turnAssistantParts`（`findIndex` + 拼接）、`:323-333` `isLatestTurn`（全量扫）
- 机制：Solid store 下 `setStore("message", sid, index, reconcile(info))`（`event-reducer.ts:184-196`）替换数组元素 → 所有读过该元素的 memo 失效
- **n=800 时单次 `message.updated` ≈ 64 万次元素读取 + 800 个新数组分配**
- `insight/index.tsx:505` 注释已说明「生成回复时 `sync.data.message[id]` 每个 token 都会变」
- 修复：建 `Map<parentID, AssistantMessage[]>` 派生索引（sync 层或页面一次 memo 建好），`SessionTurn`/`InsightTurn` 只读自己的切片；`isLatestTurn` 改 `userMessageIDs().at(-1) === props.messageID`

#### C3｜流式 delta 无合批/节流

- `event-reducer.ts:260-283` `message.part.delta` → `setStore("part", messageID, produce(...))`，逐事件同步写入，**无 batch、无 rAF 合批**；`global-sync.tsx:505-586` SSE 监听直接逐事件调 `applyDirectoryEvent`
- `ui/src/components/message-part.tsx:1719` `const text = () => (part().text ?? "").trim()` —— 每个 delta 对**已累积全文** trim（O(len)/delta → 整体 O(n²)，并强制 V8 flatten cons-string）
- `:1720-1725` `isLastTextPart` 对该 message 所有 text part 做 `.trim()` 过滤，且**每个 TextPart 实例各有一份** → 每 delta O(part 数 × 全文长度)
- `insight/index.tsx:609-665` `taskCards` memo：复制+排序全部消息、遍历全部 part，每个 completed tool part 走 `readTaskInfo` → `parseCallToolResult` → `JSON.parse(state.output)`（`insight/utils/task-detect.ts:120-130`），MB 级 output 反复解析
- `:684-688` `contextMetrics`：每次 `[...messages]` 复制 + `sort` + `getSessionContextMetrics`
- `:3734` `taskCards={taskCardsByAnchor().get(msgID) ?? []}` 是 getter 表达式，每次读产生新数组 → 所有已完成轮次的 `outputCards` memo（`insight-turn.tsx:349`，内含 `scanFencedHtml` 正则、`findResourceLinks`、`findWriteCards`、JSON.parse）都会重跑
- 修复：SSE 层按 rAF/16ms 合批 delta 再写 store；`text()` 去掉 trim；`isLastTextPart` 读一次索引；`taskCards`/`contextMetrics` 加 `equals` 或按 part 增量维护；`taskCards` prop 传稳定引用（`?? EMPTY` 常量 + 按 anchor 缓存）

### 高

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| C4 | Markdown 每次内容变化全量重解析 + 全量高亮 + morphdom，流式下 O(n²)，LRU 命中率≈0 | `ui/src/components/markdown.tsx:496-533`（`createResource`）、`:508` `base = src.key ?? checksum(src.text)`、`:511` `hash = checksum(block.raw)`、`:540-590`（`temp.innerHTML = content` → `decorate` → `morphdom` → `updateCodeExpandState`）、`:413-427`（每个代码块读 `pre.scrollHeight` 强制同步布局）、`:15-16,447-456` LRU（`max = 200`） | 缓存 key 是 `${base}:${index}:${mode}`，校验用 `checksum(block.raw)`（FNV 全串，`core/src/util/encode.ts:22-30`）；流式时 `raw` 每帧都变 → 每帧 cache miss → 整段 marked 解析 + 每代码块一次 shiki RPC（`highlight-client.ts` 无高亮缓存；`marked.tsx:96-103` 每次都调 `highlightCodeWithLang`）+ katex + DOMPurify + morphdom 全量 diff。`message-part.tsx:296-310` 注释已自认「one frame costs O(length) … a long answer is O(n²) over the stream」，本分支只把节奏从 24ms 放宽到最多 120ms，**没改变复杂度** |
| C5 | 大 tool output 无截断，离屏 Markdown 也立刻把整段文本灌进 DOM | `markdown.tsx:532` `{ initialValue: fallback(local.text) }`、`:61-63` `fallback`（全串 escape + `\n`→`<br>`）、`:540-556`（effect 无条件 `temp.innerHTML = content` + morphdom）；`message-part.tsx:1916,1940,1967` `<Markdown text={props.output!} />`（list/glob/grep 无 `cacheKey` 无长度上限）、`:2144-2146` bash `stripAnsi` 后整段塞进 `<pre><code>` | IntersectionObserver（`:479-493`）只推迟**解析**，不推迟 DOM 写入。MB 级 output → MB 级文本节点 + 每行一个 `<br>`，每次 text 变化都重跑 `escape`（5 个正则 replace） |
| C6 | `content-visibility: auto` 没配 `contain-intrinsic-size` | `ui/src/components/message-part.css:1-8`（**已复核**）；对照死代码 `octoapp/pages/session/message-timeline.tsx` 给每轮 wrapper 显式写了 `contain-intrinsic-size: auto 500px` | 离屏轮次高度按 0 参与布局 → `scrollHeight` 远小于真实值 → `create-auto-scroll.tsx:33-35` 的 `distanceFromBottom` 判断错误、`TurnAnchorNav.updateActive` 选中项错乱、滚动条跳动 |
| C7 | base64 图片永久驻留 store 且全量同时解码 | `insight/index.tsx:238-240`（「图片走 base64 落库+每轮重发」）、`:1906`（历史轮用持久化 `data:` URL）；`insight-turn.tsx:282-296` `inputImages` + `:664-672` `<img src={img.url}>`；`ui/src/components/message-file.ts:4` `attached()` 判 `url.startsWith("data:")` | 单图上限 1 MB（base64 后 ~1.33 MB），每轮最多 10 张，永久驻留 `sync.data.part[messageID][].url`；叠加 C1 全量挂载 → 全部图片同时解码成位图 |
| C8 | 每个 turn 各建一个 auto-scroll 实例 | `ui/src/components/session-turn.tsx:387-390` `createAutoScroll({ working, ... })`（每轮一个）+ `ui/src/hooks/create-auto-scroll.tsx:171-190` `createResizeObserver` + `:210` wheel 监听；insight 给**所有**轮传 `active={isBusy()}`（`insight/index.tsx:3724` → `insight-turn.tsx:693`），`working = status().type !== "idle" && active()`（`session-turn.tsx:283`） | N 轮 = N 个 ResizeObserver + N 个 wheel 监听；流式期间每次尺寸变化 N 个 observer 全部回调并各自读 `scrollHeight/clientHeight/scrollTop` |

### 中 / 低

- **C9** 每次 store 更新全量 filter + sort：`insight/index.tsx:502-527`（`userMessages`）、`:609-620`、`:684-688`，O(n log n) × 每事件（`:514-519` 注释说明因旧 48-bit ID 与 `Identifier.ascending()` 不兼容才被迫排序）
- **C10** `tool.result` 每次重投影整个 turn 的全部工具事件（O(n²)）：`runtime/event-bridge.ts:867-902`（`:889` `toWithParts([assistantEvent, ...list])`，`list` 在 `:856-864,872-881` 不断 push）；`:700-707` `command/run|done` 每次 `list.slice(-500)` 整表重投影。50 个工具调用的 turn = 50 次完整投影
- **C11** Markdown LRU 只按条数不按字节：`markdown.tsx:15-16,447-456`，200 条 × 大块字符串常驻
- **C12** `insight` 侧每轮两个 Proxy + 一个 DataProvider/I18nProvider：`insight-turn.tsx:216-218,677-682`
- **C13** 死代码里的监听泄漏：`octoapp/pages/session/message-timeline.tsx`（chat 已下线，无 import）`ref` 回调里 `mq.addEventListener("change", update)` 从未移除；`createTimelineStaging`（`:130-210`）用 rAF 每次 +3 轮渐进挂载，是「全量挂载」的缓解补丁

---

## 七、DSH 底座引入的额外开销

分支保留了 `OPENCODE_RUNTIME=in-tree` 回滚开关（`service.ts:674-686`），in-tree 循环（`src/session/llm.ts`、`src/session/prompt.ts`）仍在，可直接对比：

| 环节 | in-tree 直连 | DSH 底座 |
|---|---|---|
| 发一条消息 | 宿主内直接调 provider | 宿主 → stdio JSON-RPC → DSH 子进程 → **loopback HTTP** → model bridge → provider；发消息前还要 1 次 **DSH 全量会话列表** |
| 一个 token delta | provider → bus → 1 次 SSE | DSH 内 deep copy/freeze/校验 → 宿主 parse → **同步 SQLite 查询** → Effect 运行时 → **2 次 stringify** → 浏览器 **2 条流各 parse 一次** |
| 工具结果 | 增量更新 part | 每条结果**重投影整个 turn** |
| 会话列表 | SQLite 索引查询 | DSH 全量列表（每会话 projection snapshot）+ O(N) 同步 SQL + 3 次全表扫描 |
| 历史读取 | SQLite 分页 | 打开 JSONL 读盘 + 全量 `toWithParts` |
| 面板刷新 | 无 | **2s 无条件轮询全量列表** + 300ms 探测含最多 500 次 HTTP |

### 严重

#### D1｜标题栏 Agent 实例每 2 秒无条件轮询

- `components/agent-task-center/agent-instances-entry.tsx:1214-1218`（**已复核**，仅 `visibilityState === "hidden"` 时跳过）→ `:1221-1238` `createResource` → `composition.agentInstances(source.id)`
- `runtime/session-view.ts:1943-1951`：`Promise.all([runtime.control.persistence(), runtime.control.listAllSessions()])` + `RuntimeSessionMap.list()`
- `:1965-1970` `TaskRegistry.list()` 后对每个 plan 调 `TaskPlan.status(task.id)`；`:1981-2001` 对 family 每个 live 成员再发 2 次控制面请求（`projection` + `state`）
- DSH 侧：`dsh-session-persistence-jsonl/src/index.ts:522-564`（`list()` = 目录遍历 + 每 artifact 一次 `stat`）；`dsh-api-session-controller/src/list.ts:145-178` + `:125-138`（`list()` 无分页，对每个会话调 `summaryFor` → `sessionProjections.snapshot`，注释明写「首次调用会对其整个内存日志计算投影」）
- **只要入口挂载就每 2s 付一次全量代价，与是否有事发生无关**
- 修复：改为「仅存在 running 实例时轮询」（用 `runtimeSessionActivity` / status 信号驱动），或退到 10~30s + 事件驱动；`getRuntimeAgentInstances` 对 `persistence()`/`listAllSessions()` 加进程内 1~2s TTL 单飞缓存；`TaskPlan.status` 批量化为一次查询

#### D2｜模型调用绕回宿主：每轮整段历史重新序列化，每个 chunk 再序列化一次

- `runtime/model-bridge.ts:408-627`（`POST /runtime/model/stream` 整个处理体）、`:180-204` `readBody` 整 body 读入 + `JSON.parse`、`:256-331` `toModelMessages` 把 DSH `RequestMessage[]` 全量重建成 AI SDK `ModelMessage[]`、`:341-350` `toTools` 每次重建全部 tool schema、`:579-610` 每个 chunk `JSON.stringify(chunk) + "\n"` 走 NDJSON 写回
- `:435-447` 每次请求重新 `WithInstance.provide` + `Provider.getModel/getLanguage`；`:478-482` 每次跑 `buildRuntimeContext`（`runtime/context.ts:36-83`：agent/config/instruction/skills/**memory** 全部重算）
- 桥地址注入：`service.ts:1044-1054`
- 长会话（十万 token 级）单轮数 MB 序列化/反序列化 + 一次额外 HTTP 往返
- 修复：`buildRuntimeContext` 结果按 `(directory, agent, model)` 带失效缓存（一轮 turn 内不变）；`toTools` 缓存 jsonSchema 包装；流式侧按 4~8ms 或 32KB 批量 write

### 高

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| D3 | 发消息前先拉全量会话列表 | `runtime/adapter.ts:400-419` `enqueue` → `:405` `await this.ensureLive(sessionId)` → `:240-250` `ensureLive` = `this.control.listAllSessions()` + 线性 `find`（**已复核**）；`runtime/control.ts:265-277` `listAllSessions` 跟随 cursor 拉全量；模型切换路径 `service.ts:1460` → `adapter.ts:232-238` `hasLiveAgent` 同样 | 一个布尔判断 = O(全部会话)。修复：加「已知 live 集合」缓存，prompt 成功后记入；或改用已有的 `control.state(sessionId)`（`control.ts:300-308`） |
| D4 | 事件桥热路径同步 SQL | `event-bridge.ts:734`（`part.delta` 分支第一件事就是 `RuntimeSessionMap.get(event.sessionId)`，`session-map.ts:113-118` 是**无缓存同步 drizzle 查询**）；同类 `:612,674,694,882,978,1024`；`:470-476` `bindCall` 每个 `tool.called` 再查；`publish`（`:126-140`）每次 `WithInstance.provide` + `AppRuntime.runPromise`（`project/with-instance.ts:5-10` 每次跑 Effect 去 `store.load`）；`:42-58` `enqueuePublish` 按 directory 串行排队，**无长度上限、无去重、无合并** | 一条 N 个 delta 的回答 = N 次同步 SQLite + N 次 Effect 运行时 + 2N 次 stringify，全部在同一 directory 队列里串行。这些回调由 `transport.ts:89-141` 的 stdout `data` 回调同步触发，同步 SQL 直接阻塞 DSH 子进程管道读取（反压到子进程） |
| D5 | 同一份 delta 走两条 SSE 到浏览器 | 服务端 `server/routes/instance/runtime.ts:871-909`（每事件 `stream.writeSSE({ data: JSON.stringify(event) })`）、`:894-897` 重连回放 1000 条；`runtime/events.ts:140-152` 确认 delta 会进 `RuntimeEvent`；前端 `runtime-composition.ts:672-734,801-807`；6 处订阅点：`native-agent-panel.tsx:335,927,1069,1414`、`native-queue-dock.tsx:158`、`native-workflow-panel.tsx:113`、`native-permission-control.tsx:90`、`agent-instances-entry.tsx:1153` | 浏览器对同一个 token parse 两次；面板挂载/卸载让 shared hub 连接 abort+重建，每次重建触发 1000 事件回放（DSH 侧要读盘） |
| D6 | 冷会话 projection 每次全量扫 JSONL | `packages/octo-runtime/index.js:1300-1335`（`session === undefined` 时 `sessionPersistence.open(sessionId,'read')`，然后 `handle.read(from, 5000)` 循环到日志末尾，只为算 `plan` / `goal`）；前端每次会话打开与每次事件刷新都请求（`runtime-composition.ts:738-742`；`native-agent-panel.tsx:285,681,1154`） | 10 万事件的会话每次请求都是这个代价，且多个面板各发各的 |
| D7 | 折叠态面板每 300ms 探测，含最多 500 次 HTTP | `native-agent-panel.tsx:1146-1205`（`probe()` = teamTasks + agentInstances + jobs + `sdk.client.session.diff`）、`:1406-1414`（非 delta 事件 300ms 去抖）、`:1380-1389`（status 变化触发）、`:1442-1446`（展开态输出 1s 轮询）；服务端 `session-view.ts:1814-1830`（冷会话 team-tasks 回落 `listAllSessions()`）、`runtime/workspace-diff.ts:12`（`MAX_DIFF_FILES = 500`）、`:54-89`（1 次 `workspaceChanges` + 最多 500 次 `workspaceDiff`，pooled 8，每次取全文 hunks 并在宿主拼 unified patch） | 忙碌会话约 3 次/秒探测；`session.diff` 每次把全部改动文件的完整 diff 重新取一遍（无缓存）；event-bridge 侧每个 `workspace/changes` 事件也跑一次同样的 `readSessionDiff`（`event-bridge.ts:181-188`） |

### 中

| 编号 | 问题 | 位置 | 说明 |
|---|---|---|---|
| D8 | 事件产生路径双序列化双解析 + 每连接重复序列化与重复 parse | 产生：`bus/index.ts:113` `EventReplay.record('instance:'+dir, JSON.stringify(payload))` → `server/event-replay.ts:129` `record()` 里 `parse(data)`（只为取 id/type）；`bus/global.ts:23` 对整个 envelope 再 stringify + record 内再 parse。发送：`server/routes/instance/event.ts:69` 每连接各自 `JSON.stringify(event)`；`:96` 与 `:99` **两次**调 `EventReplay.idOf(data)` 各做一次完整 `JSON.parse`（`event-replay.ts:91-120`）；`server/routes/global.ts:175` 同样 | part.delta 风暴时总 CPU ≈ 事件数 ×（2 stringify + 2 parse + 连接数 ×（1 stringify + 2 parse）） |
| D9 | 超大事件成「洞」→ 所有重连客户端被迫全量重同步 | `server/event-replay.ts:11-13`（`MAX_REPLAY 500` / `MAX_REPLAY_BYTES 4MB` / **`MAX_ENTRY_BYTES 512KB`**）、`:136-152`（>512KB 记为 hole）、`:172-175`（有 hole 则 `since()` 返回空）、`:188-195`（`has()=false` → 客户端必须全量 bootstrap）；`runtime/workspace-diff.ts:54-89` + `event-bridge.ts:181-188` 把**最多 500 个文件的完整 unified patch 作为单个 SSE 事件**发布 | 大会话的 diff 事件几乎必然 >512KB → 成为 hole → 之后任何重连（游标在它之前）都拿不到增量、被迫全量重同步。**这正是「切会话后重连卡顿」的直接诱因之一** |
| D10 | SSE 无背压 + 出队 O(n) | `server/routes/instance/event.ts:45-101`（`AsyncQueue` 无上限 push，`for await` 逐条 `await stream.writeSSE`）；`util/queue.ts:12` `this.queue.shift()` 每次 O(n) | 慢客户端 → 队列无界增长 + O(n²) 出队 |
| D11 | `readTokenUsage` 每次拉全量会话列表 | `runtime/read-model.ts:366-380`（`control.listAllSessions()` 后线性 find 单个）；调用点 `server/routes/instance/runtime.ts:303` | 修复：改用 `control.projection(sessionId)` 或 DSH 单会话接口 |
| D12 | `submit_receipt.prune` 每次提交全表扫描 + 逐行独立事务删除 | `runtime/submit-receipt.ts:315-343`（`WHERE created_at < cutoff` 无索引；每行一个独立 `Database.use` DELETE）；`submit-receipt.sql.ts:11-21` 只有 `(session_id, key)` 主键 | 调用点 `runtime/adapter.ts:330`（每次成功提交）、`submit-receipt.ts:259`（每次 begin） |
| D13 | `revert` 先读整个事件日志再逐条 upsert | `session-view.ts:2987-3002`（`getRuntimeSessionMessages` 全量日志 + 全量投影，只为算出要隐藏的 id 列表）→ `runtime/overlay.ts:68-70` 循环逐条 `upsert`，每次 `Database.use` 独立语句/事务 | — |
| D14 | 单条消息查询走全量日志 | `session-view.ts:2757-2760` `getRuntimeMessage` → `getRuntimeSessionMessages`（全量读 + 全量投影）后 `find` 一条；其他全量读调用点 `runtime/portable.ts:22`、`schedule/worker.ts:311` | 修复：按 message id 定位 seq 窗口再读 |
| D15 | per-session 命令队列把整轮 turn 锁在里面（head-of-line blocking） | `runtime/session-run-queue.ts:6-25` + `session-view.ts:796,804-823`（队列本意只串行化 setContext/setTurnContext/clear，但 `run()` 被包在锁内）；调用点 `server/routes/instance/session.ts:1805-1809`、`httpapi/handlers/session.ts:930`，`run()` = `promptRuntimeSession`（内部 `runtime.wait()` 等整轮结束，`session-view.ts:988`，`WAIT_TIMEOUT_MS = 30 分钟`） | 同一 session 的第二个命令/提示要排在一整轮之后 |
| D16 | transport 逐行 slice 造成 O(n²) 缓冲复制 | `runtime/transport.ts:89-141`（每解析一行 `this.buffer = this.buffer.slice(index + 1)`，每行 `Buffer.byteLength(line)` 在 `:99,136` 两次）；单帧上限 64 MB（`:11`） | k 帧/块时复制量 O(chunk²) |
| D17 | `resolveProjectID` 每目录跑 git 子进程且循环里串行 await | `session-view.ts:139-154`（`WithInstance.provide` + `Project.fromDirectory`）、`:475,498,515`；`project/project.ts:201-275`（git rev-list / toplevel） | 全局列表跨多目录时每请求多次 spawn |
| D18 | `session-resolve` 无缓存；preset 未知时每次工具调用都拉全量持久化快照 | `runtime/session-resolve.ts:41-61`（`resolveAgentPreset` → `runtime.control.persistence()` 全量快照 + 线性 find）、`:85-89`（已有映射但 `agentPreset === undefined` 且未探过 → 每次都再探）、`:96-97`（未知会话 → `listAllSessions()`）；调用频率：`service.ts:1014` 作为 tool bridge 的 `resolveSession`，`runtime/tool-bridge.ts:310` 每次 host 工具调用走一遍；`runtime/engine.ts:44-54` `engineOfMapping` 沿父链逐层 `RuntimeSessionMap.get` | — |
| D19 | 同步 prompt 路径在 turn 结束后最多 20 次重读日志 + 重投影 | `session-view.ts:998-1016`（`readRows()` 在 `for (attempt < 20)` 里每次 `collectRuntimeEvents(..., since)` + `toWithParts`，间隔 100ms） | 修复：等 `assistant/message` committed 事件再读一次，或上限降到 3 次 + 指数退避 |
| D20 | 启动成本：每个 (directory, provider, model) 一个 DSH 子进程 + 5 个 bridge HTTP server | `service.ts:926-1062`（`ensureProfileOnce` 写 profile、`startModelBridge`/`startToolBridge`/`startMcpBridge`/`startAgentBridge`/`startTaskBridge` 各起一个 HTTP server、`AgentRuntime.start`）、`:937` `readDshVersion`、`:186` `assertNodeRuntime` 额外 spawn 一次 node 探测版本（`runtime/process.ts:131-156`） | 前端 30s 冷却预热把成本从「第一条消息」挪到「打开 composer」；多工作区 × 多模型会成倍放大 |
| D21 | 能力/组合探测路由可能拉起 DSH 子进程 | `session-view.ts:1796-1805`（`getRuntimeComposition` / `getRuntimeCapabilities` 都调 `getRuntime(directory)`） | 当前前端未调用这两条路由，属潜在风险。`experimental.ts:520` 已有「仅观察已有 runtime」的同类做法 |

### DSH 自身的每事件固定开销（宿主改不了，只能减少事件量）

- 每事件 deep copy + deepFreeze + 校验：`@deepseek-ai/dsh-session/src/index.ts:521-545`（`snapshotJsonValue` + `deepFreeze` + `validateSessionEventData`）
- 每事件一次 JSON-RPC notify（stdio）：`@deepseek-ai/dsh-sdk-jsonrpc-server/src/server.ts:164-172`
- 每批持久化 `open('a')` + `stat` + `writeFile` + **`sync()` (fsync)** + `close`：`@deepseek-ai/dsh-session-persistence-jsonl/src/index.ts:1413-1440`

### 死代码 / 误导项

- **`server/event-buffer.ts` 是死代码**（**已复核**）：生产代码零 import，只有测试引用（`test/server/event-buffer.test.ts`、`test/server/global-event-resume.test.ts`）；注释还写着「与已删除的 event-replay.ts…禁止两套缓冲双写」，而 `event-replay.ts` 才是唯一在用的那套（`bus/index.ts:113`、`bus/global.ts:23`、`server/routes/instance/event.ts:9`、`httpapi/event.ts:10`、`httpapi/handlers/global.ts:20`、`server/routes/global.ts:24`、`project/instance-store.ts:2`）
- **`octoapp/pages/session/message-timeline.tsx` 是死代码**：chat 已下线，无 import
- **`OctoSidebarLayout` 是死代码**：`octo.tsx:158-219`
- **`virtua` 依赖已装但 `/insight` 没用**

---

## 八、修复路线图

### P0（一周内，改动局部、收益最大）

| # | 改动 | 文件 | 预期收益 |
|---|---|---|---|
| 1 | fetch-debug 诊断整块下线或加 env 开关；删掉 `describeInit` 的 `body_preview` 全文落盘与 `caller_stack` | `provider.ts:2441-2716`、`:161-208`、`:2462` | 日志 72 MB → 2 MB；每请求省 1 次全量 parse + 1 次全量 stringify |
| 2 | 去掉两次无谓的 body parse/stringify（`modelRequestBody` 只是加 2 个字段） | `provider.ts:2484-2513`、`plugin/model-headers.ts:404-411` | 每请求省 1 parse + 1 stringify |
| 3 | `getRuntimeSessionInfo` 改单行读，**完全不调用 list** | `session-view.ts:596-603` | 打开会话从 400+ 次同步 SQL 降到 ~3 次；同时修掉 archive/pin/sort/unrevert/children 5 个接口 |
| 4 | 分页窗口按 limit 动态化 + 翻倍加上界 | `session-view.ts:654-666` | 打开会话从 5000 事件降到 ~200 事件 |
| 5 | 去掉无条件 2s 轮询 | `agent-instances-entry.tsx:1214-1218` | 空闲时省掉每 2s 一次全量列表 |
| 6 | `ensureLive` 改用 live 集合缓存 | `adapter.ts:240-250` | 每条消息省一次 DSH 全量列表 |
| 7 | 切换路径 localStorage 只存元数据 / 异步写 | `tab-state-store.ts:14-15,39-63` | 切换关键帧不再同步阻塞数十 ms |

### P1（两周，决定流式体感与长会话）

| # | 改动 | 文件 |
|---|---|---|
| 8 | delta 走批量通道（8~16ms 窗口合并）；`RuntimeSessionMap.get` 加进程内 Map 缓存；`EventReplay.record` 对 `message.part.delta` 跳过 | `event-bridge.ts:42-58,126-140,734`、`session-map.ts:113-118`、`bus/index.ts:113` |
| 9 | 每会话 SSE 默认不下发 `part.delta`（event type 白名单） | `server/routes/instance/runtime.ts:871` |
| 10 | `tool.result` 改增量更新，不重放整表 | `event-bridge.ts:867-902` |
| 11 | `/insight` 接 virtua；`initialMessagePageSize` 800 → 80；加「加载更早」；`TurnAnchorNav` 传 `onAnchorClick` | `insight/index.tsx:3718,488`、`sync.tsx:218`、`turn-anchor-nav.tsx` |
| 12 | 建 `parentID → assistant messages` 派生索引；`isLatestTurn` 改 `.at(-1)` | `session-turn.tsx:218-375`、`insight-turn.tsx:221-333` |
| 13 | SSE 层 rAF/16ms 合批 delta 再写 store；`text()` 去掉 trim | `event-reducer.ts:260-283`、`message-part.tsx:1719-1725` |
| 14 | diff 事件只发摘要（文件列表 + 增删行数），完整 patch 走独立 REST | `workspace-diff.ts:54-89`、`event-bridge.ts:181-188`、`event-replay.ts:11-13` |
| 15 | 读路径与 live runtime 解耦；`runtimeForSession` 拆 read-only 分支不 `startRuntime` | `session-view.ts:615,638`、`service.ts:1517-1529` |

### P2（结构性优化）

| # | 改动 | 文件 |
|---|---|---|
| 16 | `read-model` 层加列表查询：LEFT JOIN map + meta，SQL 里完成 directory 过滤 / ORDER BY updated_at DESC / LIMIT；`realPath` per-request Map 缓存 | `read-model.sql.ts:34-35`、`session-view.ts:335-553` |
| 17 | 索引补齐：`runtime_task.created_at`、`runtime_task.plan_id`（从 payload 提成真列）、`submit_receipt.created_at`、`runtime_session_meta(pinned, archived)`、`runtime_session_map.directory` | `task-registry.sql.ts:27`、`submit-receipt.sql.ts:20`、`session-meta.sql.ts:9-15`、`session-map.sql.ts:70` |
| 18 | `toWithParts` 去掉 `findLast`，改增量变量 | `memory.ts:671-680` |
| 19 | 历史 payload 裁剪：`state.output` 与 `metadata.files[].before/after` 截断 + 摘要，全文按需单条拉取；`inspectMessages` 只在 debug/采样下跑 | `memory.ts:394-419,144-191`、`message-inspect.ts:25-45` |
| 20 | `stepTasks` 改 `WHERE plan_id = ?`；`ancestry` 用内存父链 Map 或递归 CTE | `task-plan.ts:544-548,699,716`、`session-map.ts:145-155` |
| 21 | 首屏分割：4 个侧栏 + `SidebarFooter` + `DialogSettings` 改 `lazy()`；`manualChunks`；删 `entry.tsx:13-14` zh 静态 import；`/make` 重型组件改 `lazy()`；`index.html` 加 `modulepreload` | `octo.tsx:48-63`、`vite.config.ts:63-66`、`entry.tsx:13-14`、`make/index.tsx:131-138,255,257`、`index.html` |
| 22 | 去掉 `/path` gate，目录未就绪也渲染骨架 | `make/index.tsx:321-337` |
| 23 | 前端缓存补齐：`artifact-file-api.ts` 3~5s TTL、`child-session-restore.ts` 30s TTL、`runtime-composition.ts` 按 sessionID SWR；接上 `session-prefetch.ts` hover 预取；`store.part` 加 `messageID → sessionID` 反向索引；缓存加字节上限 | 多处 |
| 24 | 切会话 `batch()` 化 | `make/index.tsx:5642-5752` |
| 25 | 删除死代码：`server/event-buffer.ts`、`octoapp/pages/session/message-timeline.tsx`、`octo.tsx:158-219` | — |

---

## 九、历史文档对照（已修复 / 仍存在）

对照 `docs/OctoAgent_Design会话切换卡顿修复方案.md` 与 `docs/OctoAgent_用户侧卡顿专项修复任务书_20261215_修订版.md`：

| 项 | 状态 | 证据 |
|---|---|---|
| 消息分页 + 顶部加载入口 + 锚点 | ✅ 已修 | `make/index.tsx:294`、`:5445-5465`、`:5471-5494` |
| 时间线虚拟化（`/make`） | ✅ 已修 | `make/index.tsx:4106-4132,9597-9603` |
| Tab 串行水合 → 激活才水合 | ✅ 已修 | `make/index.tsx:6011-6040` |
| 隐藏文件面板仍刷新 | ✅ 已修 | `result-viewer/index.tsx:613`、`design-files-panel.tsx:211,237` |
| 双层重连 / 无限重试 / 重连全量 bootstrap | ✅ 已修 | `global-sdk.tsx:81-102,226-228`、`global-sync.tsx:530-555`、`sync.tsx:641-651` |
| Instance 冷启动在关键路径 | ✅ 已修 | `project/bootstrap.ts:76-88,111-182`（但 `plugin.init()` 仍串行在 critical 链，`:87`） |
| child session 加载竞态 | ✅ 已修 | `utils/child-session-restore.ts:110-137` |
| `/skill/refresh` 缺 directory | ✅ 已修 | `global-sync.tsx:686-702` |
| 递归扫描扫进依赖目录 | ✅ 已修 | `artifact-shared.ts:91-101` |
| @ 提及/资产递归扫描随会话重拉 | ❌ 仍存在 | W1 |
| `children` 无缓存 | ❌ 仍存在 | W3 |
| 子会话 1+N 级联 | ❌ 仍存在 | W2 |
| 递归/非递归重复扫描、无缓存 | ❌ 仍存在 | `artifact-file-api.ts:57-139` |
| 切换中断与任务隔离 | ⚠️ 部分 | `isCurrent()` 守卫已有；critic/子会话恢复未统一 `AbortController`；`pluginEvents` 重订阅无守卫 |
| 实例抖动（runtime 侧） | ❌ 仍存在 | W4 |
| 服务端实例常驻无上限 | ❌ 仍存在 | `project/instance-store.ts:56` 仅 `reload/dispose/disposeAll` 清理，无 TTL/上限 |

**文档未覆盖的新增严重项**：

1. fetch-debug 全文落盘 + 请求体 5 次全量序列化（`provider.ts`）
2. `getRuntimeSessionInfo` 整目录重建（`session-view.ts:596-603`）
3. 消息分页固定 5000 事件窗口（`session-view.ts:654`）
4. 2s 无条件全量轮询（`agent-instances-entry.tsx:1214`）
5. `/insight` 无虚拟化（`insight/index.tsx:3718`）
6. diff 大事件成 hole 强制全量重同步（`event-replay.ts` + `workspace-diff.ts`）

---

## 附：分析过程中的一处自我修正

初判「时间线完全没有虚拟化」不准确。复核 `make/index.tsx:141` 确认 `/make` 已 `import { Virtualizer } from "virtua/solid"` 并在 `:9597-9603` 使用（`overscan=8`、`itemSize=480`、`WeakMap` 行缓存、`keepMounted`）。该结论仅对 `/insight` 成立（`grep Virtualizer` 在 `insight/index.tsx` 无命中），而 `/chat`、`/session`、`/cowork` 三个旧入口全部重定向到 `/insight`（`octo.tsx:105-115`）。

---

## 十、已实施的 P0 改动（2026-12-30）

P0 七项全部落地，改动集中在 7 个文件，`bun typecheck`（`packages/opencode` 与 `packages/app`）均无错误，相关单测 115 pass / 0 fail。

### 1｜fetch-debug 默认关闭 + 请求体不再全文落盘

`packages/opencode/src/provider/provider.ts`

- 新增 `FETCH_DEBUG_ENABLED = process.env.OPENCODE_FETCH_DEBUG === "1"`；`fetchDebug` 在关闭时是空实现（`{debug(){},info(){},warn(){},error(){}}`），所有调用点零改动
- `describeInit` 删除 `body_preview = safe`（不再输出任何 body value，因此也不再需要脱敏分支），只保留 `body_summary = {kind, length}` + `body_keys`；非 JSON body 的 `catch` 分支由 `v.slice(0,200)` 改为只记长度
- `callerStack`（`new Error().stack`）只在诊断打开时捕获
- 诊断 start 块整块包进 `if (FETCH_DEBUG_ENABLED)`：关闭时不再 `attachSourceListener` / `describeInit`（不再 `JSON.parse(body)`）/ `sanitizeHeaders` / `describeRequest`；`wrapSSE` 内 5 处日志同样加门禁
- `wrapBodyForDebug`（`OPENCODE_FETCH_BODY_DEBUG`）与 `consumeForDebug` 未改动

**被关闭的诊断能力**：`fetch #N` 的 request headers / start（含 init、caller_stack）/ source-signal aborted / fetchFn threw / response headers / done / wrapped SSE / SSE chunk timeout、body read failed、stream ended、enqueue failed、consumer cancelled。
**重新打开**：`OPENCODE_FETCH_DEBUG=1`（打开后 body 仍只输出摘要，不再全量落盘）；响应体 tee 仍是独立的 `OPENCODE_FETCH_BODY_DEBUG=1`。

### 2｜去掉请求体的两次无谓全量 parse/stringify

`packages/opencode/src/provider/provider.ts` + `packages/opencode/src/plugin/model-headers.ts`

- openai/azure 分支：先 `filter` 扫描真正带 `id` 的 item，**一个都没有就不重新 stringify**（body 原样）；确实删了 id 时才 stringify，并顺带把网关字段一起注入，省掉第二次往返
- 第二段不再 parse+stringify：新增导出 `modelRequestBodyString(body, isExternal)`，只在 JSON 对象 body 尾部拼接顶层字段（O(1) 解析成本）；非 string / 首字符非 `{` / 找不到结尾 `}` 时原样返回；body 中已出现 `"isExternal"` / `"w3Account"` 时回退 parse+stringify，保持「注入字段覆盖已有字段」语义；不抛新异常
- `log.info("model request body metadata", ...)` 保留，body 字段改用新的 `modelRequestBodyMetadata(isExternal)`，不再依赖解析结果
- 线上 body 与改动前**逐字节等价**（`isExternal` / `w3Account` 始终注入）

> 取舍说明：已核查 AI SDK provider 工厂（`createOpenAI` / `createOpenAICompatible` / `createAzure`）没有通用 `extraBody` / `providerOptions` 注入位，body 由模型类在调用点序列化，providerOptions 只能在 session 调用点设置，因此选了「字符串拼接 + 异常形态回退」而非 SDK 层注入。

### 3｜`getRuntimeSessionInfo` 改单行读

`packages/opencode/src/runtime/session-view.ts`

不再调用 `listRuntimeSessionInfos`。DB 访问从「2 次 map 全表 + meta 全表 + 每会话 3~4 次查询」降为 `byOctoSession` + `getProjection`（+1 刷新后重读）+ `SessionMeta.get` + `resolveProjectID`，即 O(1) 行读。

字段一致性按 list 的两个分支逐字段复刻（`buildSessionInfo` 本身未改）：live 分支用 DSH `updatedAt`（与投影 `Math.max`）、`item.parentSessionId`、`ensureMapping` 持久化父链、`"DeepSeek Harness session"` title fallback；mapping-only 分支用存储投影、`"New session"` fallback、不传 `parentDSH`；`pinned` / `sort_order` / `time.archived` 来自 `SessionMeta.get`（与 `list()` 共用同一 `toMeta`）；归档过滤保持关闭。

刷新语义对齐：与 list 相同的 stale 判定（无投影 / `refreshedAt === 0` 未读 / 超出 `LIST_REFRESH_WINDOW_MS` 且落后 DSH `updatedAt`）刷新**这一个**投影；list 的 `deferred` 情况（窗口内新鲜但落后 DSH）同样后台追平。

**有意的行为差异**（已写进注释）：list 路径在没有活 runtime 时会 `await getRuntime(directory)` 拉起子进程，单行读**不会**（也不调 `warmRuntime`）—— `buildSessionInfo` 只用 mapping + projection + DSH item，不依赖 runtime，一次点击不应 spawn 子进程。此时用过期的存储投影回答，由下一次 list 或消息读追平。`listAllSessions()` 失败时降级为 mapping-only 行而不是让整次读取 500。

### 4｜消息分页窗口动态化

`packages/opencode/src/runtime/session-view.ts`

```ts
const MIN_PAGE_WINDOW = 200
const MAX_PAGE_WINDOW_EVENTS = 100_000

let windowSize =
  input.before === undefined ? Math.max(MIN_PAGE_WINDOW, input.limit * 4) : Math.max(HISTORY_PAGE, input.limit * 8)
```

- **首页**（无 `before`，即「打开会话」的热点路径）：`limit=20` → 200 事件，原来固定读 5001 条
- **游标页**（有 `before`）保持 `max(HISTORY_PAGE, limit*8)` 不变：首页窗口缩小后其 cursor 可能落在缩小后的窗口之外，游标页若也缩小，`older` 过滤会得到空集并对仍有历史的会话误答「没有更早的消息」。保持原窗口保证游标页窗口不小于改动前、也不小于产生该 cursor 的首页窗口
- 翻倍循环加事件总量上限 `MAX_PAGE_WINDOW_EVENTS`（100k）取代无界翻倍；返回值契约、`more` 判定、排序比较器、cursor 编码一行未动

> **实施中修正的一处风险**：最初按「最多翻倍 4 次」实现（首页上界 3200 事件），复核发现工具密集会话（单 turn 200+ 事件）会在上界处返回 `more=false`，**静默截断历史**。改为按总事件数封顶 100k：持久化日志不含 token delta（那是 live `agent/assistant-stream` 帧），一个 turn 最多 `limit` 个，`limit` 页即使每 turn 200 次工具调用也不超过 100k 事件，因此实际上不会截断。

### 5｜去掉标题栏 Agent 实例的 2 秒无条件轮询

`packages/app/octoapp/components/agent-task-center/agent-instances-entry.tsx`

- 新增 `INSTANCES_FALLBACK_POLL_MS = 15_000`（原 2000），保留 hidden 时跳过
- 新增 `visibilitychange` 监听：从隐藏恢复可见时立即刷新一次（避免隐藏期间漏掉的轮询造成最多一个间隔的陈旧树），`onCleanup` 一并移除
- 新增 `familyBusy` memo + **边沿触发** effect：把「当前 sessionID + 已加载实例的 `productSessionID`」放进全局 `session_status` 查，任一非 `idle` 即 busy；只在 idle↔busy **翻转**时 `setTick(+1)` 触发一次立即读
- 新增可选 prop `instancesPollMs?: number`（纯增量，不改契约）

**刷新时机**：① 挂载首读；② 家族任一成员 idle↔busy 翻转（立即）；③ 页面从隐藏恢复可见（立即）；④ 兜底轮询 15s（hidden 跳过）；⑤ `onRetryLoad` 手动重试。**未新增任何订阅/SSE 连接**（该组件自身不订阅 `composition.events()`，为避免在无其他订阅者时新开一条 SSE，改用状态边沿触发）。标题栏无 SyncProvider 时 `familyBusy` 返回 `undefined`，自动退化为「首读 + 15s + hidden 暂停」。

### 6｜`ensureLive` 改用 live 集合缓存

`packages/opencode/src/runtime/adapter.ts`

- 新增 `private readonly liveSessions = new Set<string>()`；`ensureLive` 开头命中即返回，**跳过 `control.listAllSessions()`**
- `resume()` 成功加入、失败删除；`enqueue()` 的两条成功路径（直接 / `already exists` 回退重试）加入，**任何失败都删除**（下一次重新问控制面）；`query()` 同样成功加入 / 失败删除
- 子进程 `exit` 与 `dispose()` 时 `liveSessions.clear()`

**语义**：每个 runtime 实例的**首次** prompt 仍问控制面，之后跳过。DSH 的 `list` 无分页且每会话做 projection snapshot，原来一个布尔判断在每条消息的热路径上付 O(全部会话)。陈旧性由既有回退覆盖 —— prompt 答 `already exists` 仍会 resume + 重试，其它失败会丢弃缓存项让下次重新检查。

> `hasLiveAgent`（模型切换路径 `service.ts:1460`）**未改**：它决定「冷会话不得通过控制面打开」，误判方向不安全，保持每次实读。

### 7｜切换路径 localStorage 写减负

`packages/app/octoapp/pages/make/utils/tab-state-store.ts` + `packages/app/octoapp/pages/make/index.tsx`

- `persist()`：单次 `setItem`，捕获配额异常后只 `console.warn` 跳过本次 —— **去掉了「失败后整份去 content 再序列化重试」**（失败路径再付一次全量 stringify 正是要消除的开销）
- `writeState()`：内联总量 ≤ `SYNC_WRITE_MAX_INLINE_CHARS = 64KB` → 同步写（小存档亚毫秒，且保证同 tick `save→load` 读回完整）；超过 → **同步写一份去 content 的元数据保底**（tab 列表 / activeId 不丢）+ 完整 state 放进 `pendingWrites`，用 `requestIdleCallback(…, {timeout: 1000})`（无则 `setTimeout(0)`）补写
- 新增导出 `flushPendingTabWrites()`；模块级 `window.addEventListener("pagehide", …)` 覆盖 `onCleanup` 不执行的浏览器刷新
- `loadSessionTabs` 优先读 `pendingWrites`（同进程内最新真相）；`clearSessionTabs` 同步丢弃该 session 的挂起写入（否则空闲帧会把刚清掉的 key 写回来）
- `make/index.tsx` 的 `onCleanup` 改为 `persistTabsFor(params.id, true); flushPendingTabWrites()` —— 卸载路径同步 flush，不与延后写入竞争

**`MAX_INLINE_CONTENT_CHARS` 保持 128KB 未降**：无 `filePath` 的纯内存 tab（react-component / diagram）没有任何异步水合来源（tab 激活水合 effect 对无 filePath 的 tab 直接 return），内联内容不落盘就是静默丢数据；降到 16KB 会让超过它的内存 tab 在切换会话后变空白。收益改由延后写入覆盖。

> 代价：浏览器在空闲帧补写发生前崩溃，会丢失大存档的内联内容（元数据已保底）。`pagehide` 覆盖了正常刷新/关闭路径。

### 验证

```
packages/opencode  bun typecheck          → tsgo --noEmit，0 error
packages/app       bun typecheck          → tsgo -b，0 error

packages/opencode  bun test test/runtime/{session-view,read-model,projection-refresh,
                  session-map,overlay}.test.ts test/plugin/model-headers.test.ts
                  test/provider/response-processing.test.ts
                  → 89 pass / 0 fail / 277 expect()
packages/opencode  bun test test/runtime/{submit-cache,submit-receipt,tool-bridge,
                  session-run-queue}.test.ts
                  → 19 pass / 8 skip / 0 fail

packages/app       bun test --conditions=browser --preload ./happydom.ts
                  --preload ./solid.preload.ts
                  ./octoapp/pages/make/utils/tab-state-store.test.ts
                  ./octoapp/components/agent-task-center/agent-instances-entry.test.tsx
                  → 26 pass / 0 fail / 121 expect()
```

**未验证的部分**：`test/runtime/service.integration.test.ts` 与 `two-workspaces.integration.test.ts` 覆盖 `getRuntimeSessionInfo` / `pageRuntimeSessionMessages`，但需要真实 DSH runtime（`OCTO_DSH_BIN`），本次要求不启动任何进程，52 个用例全部 skip。字段一致性与游标语义按源码逐条推演，**没有实跑证据**，建议在有 DSH 的环境补跑这两个文件。

**测试环境偏差**：仓库钉住的 `bun@1.3.13` 在本机无法解析（`could not determine executable to run for package bun`，registry 不可达），实际用本机 `bun 1.3.14` 运行（非 1.4+，不触发 jsxDEV 误报，`.tsx` 用例全部真实执行）。未修改任何 lockfile / 依赖。

**测试改动**：`tab-state-store.test.ts` 中「配额不足：首次写失败 → 降级去内容重试成功」用例断言的正是被移除的行为，改为「只告警跳过本次」；另新增一条「大存档：同步只写元数据保底，flush 后补写完整内容」覆盖延后路径。

### 尚未实施

P1（8~15）与 P2（16~25）见 [八、修复路线图](#八修复路线图)。其中收益最高的三项：

1. **P1-8** delta 批量通道 + `RuntimeSessionMap.get` 进程内缓存（`event-bridge.ts:734` 每个 token 一次同步 SQL）
2. **P1-11** `/insight` 接 virtua + `initialMessagePageSize` 800 → 80
3. **P1-14** diff 事件只发摘要（消掉 >512KB 的 hole → 重连不再被迫全量重同步）
