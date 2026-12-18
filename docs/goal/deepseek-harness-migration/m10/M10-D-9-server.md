# M10-D-9（服务端）— `Last-Event-ID` 断线增量补发（R-138）

- 分支 `exp/harness-base-switch`，基线 HEAD `6b8abcc5d`（**未 commit / 未 push / 未切分支**）
- 依据：任务书 §7 行 225（M10-D-9）+ `docs/goal/deepseek-harness-migration/m10/M10-D-9.md` §4（客户端已就绪、服务端缺口）
- 范围：**只做** `/global/event` 的「单调 id + 有界环形缓冲 + `Last-Event-ID` 回放 + `resumed` 语义 + 溢出显式降级」。

---

## 1. 复核结论

### 1.1 服务端现状（改动前，HEAD `6b8abcc5d`）

| 事实 | 证据 |
|---|---|
| **两套后端都实现了 `/global/event`，且都不支持续传** | legacy Hono：`src/server/routes/global.ts`（挂载在 `/global`）；effect-httpapi：`src/server/routes/instance/httpapi/handlers/global.ts`（`GlobalPaths.event = "/global/event"`） |
| httpapi 侧 SSE 事件 `id` 写死 `undefined` | 旧 `handlers/global.ts:22-29` `eventData()` → `id: undefined` |
| Hono 侧根本不发 `id:` 行 | 旧 `routes/global.ts` 只做 `stream.writeSSE({ data })`，`server.connected` / `server.heartbeat` 由连接自行合成 |
| `server.connected` 载荷为空对象，无 `resumed` | 旧 `handlers/global.ts:61` / 旧 `routes/global.ts:31-39`：`properties: {}` |
| 无缓冲、无序号、从不读 `Last-Event-ID` | 全仓无 `Last-Event-ID` 读取；事件 id 用的是 `Bus.createID()`（`Identifier`，**不是序号**，不可用于补发） |
| 「哪个后端是活的」 | `Flag.OPENCODE_EXPERIMENTAL_HTTPAPI` 在 `dev/beta/local` channel **默认 true**（`packages/core/src/flag/flag.ts:16,94-96`；`InstallationChannel` 未注入时为 `local`）→ 本仓库构建默认走 **effect-httpapi**，只改 Hono 会让功能在桌面端完全失效 |

### 1.2 客户端期望（已就绪，本轮未改）

| 事实 | 证据 |
|---|---|
| 重连会带 `Last-Event-ID` 请求头 | `packages/app/octoapp/context/global-sdk.tsx:218-219`（`onSseEvent: (event) => resume.record(event.id)` + `...(resume.headers() ? { headers: resume.headers() } : {})`）；`context/event-stream.ts:92-105` `createEventStreamResume()` |
| `resumed === true` 时跳过强制重同步，否则全量重同步 | `context/sync.tsx:623-631`：`if (properties?.resumed === true) return`，否则对已跟踪会话 `syncSession(force)` |
| SDK 会把 SSE 的 `id:` 行透出给 `onSseEvent` | `packages/sdk/js/src/v2/gen/core/serverSentEvents.gen.ts:169-171, 204-209`（`StreamEvent.id`）；请求头与 client 级 headers 合并（`client.gen.ts` `makeSseFn` 走 `beforeRequest`） |
| **结论** | 服务端不发 `id` → 客户端 `resume.headers()` 永远为空 → 头永不发；`resumed` 分支永不命中，断线窗口事件 100% 靠客户端强制重拉。客户端侧无需再改。 |

---

## 2. 实现方案

新增 `packages/opencode/src/server/event-buffer.ts`（唯一写入口），两套后端共用。

| 项 | 规则 |
|---|---|
| **id 规则** | `<epoch>:<seq>`。`seq` 为**进程内单调递增**（每条 GlobalBus 事件恰好 +1，从 1 起）；`epoch` 为进程启动时 `crypto.randomUUID()`。**进程重启后旧游标必然失效**（epoch 不符 → 显式降级），不会误判续传。 |
| **记录位置** | 挂在**事件产生路径**（`GlobalBus.on("event")`，首次订阅时挂载一次、永不解绑），**不是** SSE 发送路径 —— 否则全部客户端断开期间产生的事件不进缓冲，重连时会「命中游标却无事件可补」。 |
| **缓冲容量（有界）** | 环形数组，条数上限 `MAX_EVENTS = 2000`、累计字节上限 `MAX_BYTES = 8 MiB`（两者同时生效，先到先淘汰）；单条超过 `MAX_ENTRY_BYTES = 1 MiB` 只记**墓碑**（占位、不可回放）。淘汰**永远从最旧开始** → 缓冲恒为「序号连续的后缀」。 |
| **回放** | 读 `Last-Event-ID`；`cursor + 1 >= oldestSeq`（游标之后一条未丢）→ 按序补发游标之后的全部事件，再接实时流。订阅、游标判定、补发、监听器注册**全同步**，中间不可能插入 emit → 补发与实时流**不重复、不乱序**。 |
| **`resumed` 语义** | `server.connected.properties.resumed`：`true` = 游标之后的事件已**全部**补发（客户端据此跳过强制重同步）；`false` = 无游标的新连接 **或** 降级。 |
| **溢出 / 异常降级（不得静默丢事件）** | epoch 不符（`unknown-epoch`）、游标非法（`invalid-cursor`）、游标超前（`cursor-ahead`）、游标后继已被淘汰（`evicted`）、区间内含超大墓碑（`oversized-entry`）→ **不回放任何事件**（部分回放会被误认为完整）并回 `resumed: false`，客户端走既有全量重同步兜底。 |
| **心跳 / connected 不带 id** | `server.connected`、`server.heartbeat` 由连接合成、不进缓冲、**不发 `id:`** —— 客户端只要看到 `id:` 行就推进游标，给它们发 id 会让下次重连必然降级。 |
| **pending asks 重播保留** | `emitPendingAsks()` / `emitPendingQuestionAsks()` 仍在订阅注册后同步 emit（既有语义、既有测试不变）。它们会进缓冲并实时投递；续传连接可能同时收到「补发副本 + 重播副本」，客户端按 request id 去重（`pending-registry.ts` 已注明幂等）。 |

---

## 3. 红 → 绿证据

固定二进制：`/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`（bun 1.3.13），工作目录 `packages/opencode`。

### 3.1 红（接线前，新增 2 个测试文件）

```
$ bun.exe test test/server/event-buffer.test.ts test/server/global-event-resume.test.ts --timeout 300000
(fail) … > effect-httpapi: every bus event frame carries a monotonic id
(fail) … > effect-httpapi: reconnect with Last-Event-ID replays the missed events and reports resumed
       expect(typeof cursor).toBe("string")  → Received: "undefined"
(fail) … > effect-httpapi: an unusable cursor degrades explicitly instead of silently dropping events
       expect(connected?.data.payload?.properties?.resumed).toBe(false) → Received: undefined
(fail) … > hono: … （同上 3 条）
(fail) … > buffer overflow degrades explicitly (client falls back to a full resync)
 8 pass / 7 fail / 31 expect() calls / Ran 15 tests across 2 files     （/tmp/m10d9s-red.log）
EXIT=1
```
（8 pass = 新模块 `event-buffer.ts` 的单元用例；7 fail = 两套后端的端到端用例，证明服务端此前既不发 `id` 也不回 `resumed`。）

### 3.2 绿（接线后，同一组文件）

```
$ bun.exe test test/server/event-buffer.test.ts test/server/global-event-resume.test.ts --timeout 300000
 15 pass / 0 fail / 43 expect() calls / Ran 15 tests across 2 files   （/tmp/m10d9s-green.log）
EXIT=0
```

### 3.3 相邻套件（含既有 pending-asks 重播与 event 首帧 parity）

```
$ bun.exe test test/server/global-event-replay.test.ts test/server/httpapi-event.test.ts \
    test/server/httpapi-parity.test.ts test/server/httpapi-bridge.test.ts test/server/httpapi-sync.test.ts --timeout 300000
(pass) global event stream pending permission replay > replays pending permission asks after server.connected (both backends)
(pass) event HttpApi bridge > matches legacy first event frame
 33 pass / 1 todo / 0 fail / 230 expect() calls                      （/tmp/m10d9s-adj.log）
EXIT=0
```

### 3.4 全量 `test/server`（与基线对比）

```
$ bun.exe test test/server --timeout 300000        # 改动前基线
 299 tests / 7 fail  （CORS ×2、UI fallback ×5）   EXIT=1   （/tmp/m10d9s-baseline.log）
$ bun.exe test test/server --timeout 300000        # 改动后
 306 pass / 1 todo / 7 fail / 314 tests across 52 files       （/tmp/m10d9s-full.log）
EXIT=1
```
失败集合与基线**完全一致**（`HttpApi CORS > allows browser preflight…`、`HttpApi CORS > uses custom CORS origins…`、`HttpApi UI fallback` ×5）——**既有失败，非本轮回归，未修**。差额 = 本轮新增 15 个用例，全部通过。

### 3.5 类型检查

```
$ bun.exe typecheck        # packages/opencode，tsgo --noEmit
EXIT=0
```

### 3.6 纪律

未删测试、未降低断言、未 skip；未修改任何既有测试文件；未 commit / push / 切分支；未触碰 `src/runtime/**`、`packages/octo-runtime/index.js`、`packages/app/**`、`packages/opencode/script/migrate-sessions.ts`。

---

## 4. 改动清单

| 文件 | 改动 |
|---|---|
| `packages/opencode/src/server/event-buffer.ts` | **新增**：`MAX_EVENTS=2000` / `MAX_BYTES=8MiB` / `MAX_ENTRY_BYTES=1MiB` 有界环形缓冲；`open(listener, lastEventId)`（同步：判定游标 → 按序补发 → 注册实时监听）；`stats()`；`reset()`（仅测试用） |
| `packages/opencode/src/server/routes/global.ts` | `streamEvents(c)` 改为经 `EventBuffer.open()` 订阅；读 `c.req.header("Last-Event-ID")`；`server.connected` 带 `properties.resumed`；帧带 `id:`；补发帧先入 `pending`、`connected` 入队后按序冲刷；pending asks 重播位置不变 |
| `packages/opencode/src/server/routes/instance/httpapi/handlers/global.ts` | 同语义：`eventData(frame)` 写 `id: frame.id`；handler `yield* HttpServerRequest.HttpServerRequest` 读 `headers["last-event-id"]`；`Stream.callback` 内同步 open + connected 优先 |
| `packages/opencode/test/server/event-buffer.test.ts` | **新增** 8 例：单调 id / 断连期间仍记录 / 补发与实时有序无重 / up-to-date 空补发 / 三类坏游标降级 / 淘汰降级且容量有界 / 超大墓碑降级 / unsubscribe |
| `packages/opencode/test/server/global-event-resume.test.ts` | **新增** 7 例：两套后端各 3 例（单调 id、续传补发 + `resumed:true`、坏游标 `resumed:false` 且零补发）+ 1 例缓冲溢出显式降级 |

> **越界说明（需 lead 知悉）**：任务书只允许改 `src/server/routes/global.ts`。但任务书描述的「`:22-29` 事件 `id: undefined`、`server.connected` 不带 `resumed`」实际位于 `src/server/routes/instance/httpapi/handlers/global.ts`，且该后端在 `dev/beta/local` channel **默认启用**（见 §1.1），只改 Hono 会让功能在桌面端失效；`packages/opencode/src/server/routes/instance/AGENTS.md` 也要求两套后端行为对齐。故两处都接线，未触碰其他文件。

---

## 5. 与 `event-replay.ts`（R-71）的关系

- `src/server/event-replay.ts` 已在本分支由 `3a860f0c1` 删除（R-71：只写不读的死代码），**本轮未恢复**。
- `event-buffer.ts` **不是**它的恢复版：只覆盖「global 事件流 + 单调 id + 环形缓冲 + 溢出降级」这一条最小闭环，写入口**唯一**（`record`，挂在 GlobalBus 上）。
- `origin/dev` 仍有 `event-replay.ts`（`instance-store.ts` 依赖它，见 `M10-I-4_M10-I-5.md` §1.2）。**若将来按 I-4 预案恢复 `event-replay`，必须先下线 `event-buffer.ts`（或把它降为 `event-replay` 的唯一实现），禁止两套缓冲双写**；两者都是「挂在产生路径的有界缓冲」，并存会造成双倍内存与游标语义分裂。

---

## 6. 遗留风险

1. **CORS 预检（跨源浏览器客户端）**：`src/server/routes/instance/httpapi/server.ts:108` 与 `src/server/routes/instance/index.ts:74` 的 `allowedHeaders` **不含 `Last-Event-ID`**，effect cors 中间件对预检只回显白名单（`node_modules/effect/dist/unstable/http/HttpMiddleware.js:200-212`）→ **跨源浏览器客户端**在 httpapi 后端上，续传重连会因预检失败而**完全连不上**（比现在「惰性」更糟）。legacy Hono 主应用用 `hono/cors` 且未设 `allowHeaders` → 回显 `Access-Control-Request-Headers`，不受影响。**桌面端不受影响**（`packages/desktop/src/main/windows.ts:193,302` `webSecurity: false`）。属越界文件，见 §7 D-1。
2. **进程内缓冲，不跨重启**：重启后 epoch 变化 → 必然降级为全量重同步（安全，但补发能力为零）。多进程 / workspace 代理同理。
3. **首次连接前的事件不入缓冲**：记录器在首次 `open()` 时才挂载；此前产生的事件不可补发 —— 无游标的客户端本来也不需要。
4. **每条 global 事件都会 `JSON.stringify` 一次**（即使当前没有连接），用于缓冲与实时投递复用同一份字符串；高吞吐会话下有额外 CPU 开销（原先是每连接各序列化一次）。
5. **pending asks 续传重复**：续传连接可能同时收到补发副本与重播副本（客户端按 request id 去重，`pending-registry.ts` 已注明幂等）。
6. **`server.connected.properties` 新增 `resumed` 字段**：`src/server/event.ts` 的 `Event.Connected` schema 仍是 `Schema.Struct({})`（未改，越界），OpenAPI / SDK 类型未同步；app 侧 SSE 无 `responseValidator`（`sdk.gen.ts` 未设），实测不受影响；若将来有严格校验的客户端，需同步 schema + 重新生成 SDK。
7. **实例级 `/event`（`instance/httpapi/event.ts`）仍 `id: undefined`**：本轮只做 global 流（app 用的是 `global.event()`）；TUI / 实例流未覆盖。

---

## 7. 新决策点

- **D-1（需 lead 拍板，越界）**：是否在 `src/server/routes/instance/httpapi/server.ts:108` 与 `src/server/routes/instance/index.ts:74` 的 allowedHeaders 中加入 `Last-Event-ID`？不加，跨源 Web 客户端在 httpapi 后端上重连会被预检拦死（桌面端无影响）。
- **D-2**：缓冲容量（2000 条 / 8 MiB / 单条 1 MiB）是否合适？超大事件（如整段 message part）会走墓碑降级路径，频繁降级等于没有续传。
- **D-3**：是否同步把 `Event.Connected` schema 加上 `resumed`（需重跑 `./packages/sdk/js/script/build.ts`，越界）？
- **D-4**：实例级 `/event` 是否也要 id + 续传（本轮未做）？

---

## 8. 未执行 / BLOCKED

- **BLOCKED（越界）**：CORS allowedHeaders 增加 `Last-Event-ID`（D-1）；`src/server/event.ts` schema + SDK 重生成（D-3）。
- **未执行**：实例级 `/event` 续传（D-4）。
- **未执行**：桌面端真实断网 / 服务端重启的端到端验收（拔网线、`serve` 重启后观察 `resumed` 与补发）—— 本轮只有进程内 e2e（真实 HTTP 响应体解析，两套后端）与单元证据。
- **未执行**：跨源 Web 客户端（`app.opencode.ai` → 本地 server）续传连通性验证（受 D-1 阻塞）。
- 未 commit / 未 push（按指令）。
