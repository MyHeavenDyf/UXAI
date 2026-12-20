# M10-CORS — R-131 / R-142：CORS 静态 allowHeaders 补齐 + 同步两条陈旧 CORS 断言

- 执行人：`m10-cors`（子 agent）
- 分支：`exp/harness-base-switch`，基线 HEAD `ab3331b4b`（**未 commit / 未 push / 未切分支**）
- 依据：`m10/M10-J-4.md` §4.1（2 条 CORS 失败 triage + 建议补丁）、`m10/M10-D-9-server.md` §6.1 / §7 D-1、`RISK_REGISTER.md` R-131 / R-142
- 固定二进制：`/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`（bun 1.3.13），工作目录 `packages/opencode`
- 改动范围（**仅**）：`src/server/routes/instance/httpapi/server.ts`、`src/server/routes/instance/index.ts`、`test/server/httpapi-cors.test.ts`

---

## 1. 复核结论

### 1.1 两栈 CORS 配置（改动前）

| 栈 | 位置 | 静态 allowHeaders | 预检行为 |
|---|---|---|---|
| effect-httpapi | `src/server/routes/instance/httpapi/server.ts:108`（`cors()` 内，`createRoutes()` 以 `{ global: true }` 挂全局，覆盖 `/global/*`、`/path`、`/api/*` 等全部路由） | `["Content-Type","Authorization","x-opencode-directory","Accept","Origin"]` | `node_modules/effect/dist/unstable/http/HttpMiddleware.js`：`allowedHeaders.length > 0` → `access-control-allow-headers: allowedHeaders.join(",")`（**不回显**），OPTIONS 直接 204 |
| legacy Hono（实例路由） | `src/server/routes/instance/index.ts:74`（`InstanceRoutes` 内 `app.use("*", cors({...}))`） | 同上 5 个 | hono 4.10.7 `dist/middleware/cors/index.js:60-70`：`allowHeaders` 非空 → 静态 `join(",")` |

两处注释互相要求「保持一致」，本次补头后仍逐字一致（顺序也一致）。

### 1.2 三个缺失头（发送方证据）

| 头 | 发送方 / 读取方 | 改动前跨源浏览器预检 |
|---|---|---|
| `Last-Event-ID` | `src/server/routes/global.ts:55`、`src/server/routes/instance/httpapi/handlers/global.ts:115` 读取；`packages/app/octoapp/context/event-stream.ts` → `resume.headers()` 发送（M10-D-9） | **被拒**（不在静态列表） |
| `x-opencode-workspace` | `packages/sdk/js/src/v2/client.ts:66-71` 配置 `experimental_workspaceID` 时作为 client 级 header 发送；`rewrite()`（`:17`、`:41-42`）**只对 GET/HEAD 删头**，POST/PUT/DELETE 原样带出 | **被拒** |
| `x-opencode-idempotency-key` | `src/server/routes/instance/session.ts:1401,1490`、`.../runtime.ts:158`、`.../httpapi/handlers/session.ts:541,610`、`.../httpapi/handlers/runtime.ts:114` 读取 | **被拒** |

桌面端不受影响（`webSecurity: false`）；TUI/CLI 非浏览器 fetch 不受 CORS 约束。**本次只补请求头白名单，未改 `allowedOrigins` / `origin` / `credentials` / `exposeHeaders` / `maxAge`。**

### 1.3 两条失败用例复核（`test/server/httpapi-cors.test.ts`）

| 用例 | 行（改动前） | 断言 | 实收 |
|---|---|---|---|
| `allows browser preflight requests without credentials` | `:62` | `access-control-allow-headers` `toBe("authorization")` | `"Content-Type,Authorization,x-opencode-directory,Accept,Origin"` |
| `uses custom CORS origins passed to the server` | `:99` | 同上 | 同上 |

原因确认：断言的是 **hono `cors()` 的默认回显行为**，而两栈实现已改为静态白名单 → 属陈旧断言（J-4 §4.1 选项 3）。两条用例打到的都是 **effect 栈**（用例 1 = 进程内 `HttpRouter.serve(ExperimentalHttpApiServer.routes)`；用例 2 = `Server.listen()`，`Flag.OPENCODE_EXPERIMENTAL_HTTPAPI=true` → `backend.select()` 选 effect-httpapi）。

### 1.4 复核中发现的新事实（未改口径，见 §5 / §6）

legacy Hono 栈的**实例级静态白名单实际上不参与预检**：根应用先挂 `CorsMiddleware`（`src/server/middleware.ts:79-93`，**未设 `allowHeaders`** → hono 回显 `Access-Control-Request-Headers`，`maxAge: 86_400`），OPTIONS 在到达 `InstanceRoutes` 之前即被短路返回 204。实测（临时探针，已删除）：

```
OPTIONS /path  (origin: http://localhost:3000, acrh: authorization,last-event-id,x-opencode-workspace,x-opencode-idempotency-key)
→ 204
access-control-allow-headers = authorization,last-event-id,x-opencode-workspace,x-opencode-idempotency-key   ← 回显
access-control-max-age      = 86400                                                                          ← 全局中间件（实例级是 600）
vary                        = Origin, Access-Control-Request-Headers
```

即：**legacy Hono 栈对跨源预检是回显（宽松），effect 栈是静态白名单（deny-by-default）**。`src/server/middleware.ts` 不在本次授权范围，**未改动**；`index.ts:74` 的静态列表仍按要求补齐（保持两栈配置一致，且在 `InstanceRoutes` 被单独挂载时语义正确）。

---

## 2. 红 → 绿证据

### 2.1 红（补头前；src 两处临时 `git checkout` 回退，仅本 agent 独占文件；测完后已恢复）

```
$ bun.exe test test/server/httpapi-cors.test.ts --timeout 300000      # /tmp/m10cors-red.log
(fail) HttpApi CORS > allows browser preflight requests without credentials
(fail) HttpApi CORS > allows the SSE resume preflight on the global event stream
(fail) HttpApi CORS > uses custom CORS origins passed to the server
(pass) HttpApi CORS > adds CORS headers to legacy unauthorized responses
(pass) HttpApi CORS > legacy Hono backend allows the SDK headers on a cross-origin preflight
 2 pass / 3 fail / 18 expect() calls / Ran 5 tests across 1 file
EXIT=1
```

关键断言输出（三条同因）：

```
expect(value).toBe(STATIC_ALLOWED_HEADERS.join(","))
Expected: "Content-Type,Authorization,x-opencode-directory,Accept,Origin,Last-Event-ID,x-opencode-workspace,x-opencode-idempotency-key"
Received: "Content-Type,Authorization,x-opencode-directory,Accept,Origin"
  at assertStaticAllowList (test/server/httpapi-cors.test.ts:43)
```

补头前预检结果 = 浏览器会因 `last-event-id` / `x-opencode-workspace` / `x-opencode-idempotency-key` 不在 `Access-Control-Allow-Headers` 而**拒绝**请求。

### 2.2 绿（补头后，同一组文件）

```
$ bun.exe test test/server/httpapi-cors.test.ts --timeout 300000      # /tmp/m10cors-green.log
(pass) HttpApi CORS > allows browser preflight requests without credentials [253.51ms]
(pass) HttpApi CORS > allows the SSE resume preflight on the global event stream [106.04ms]
(pass) HttpApi CORS > adds CORS headers to legacy unauthorized responses [99.96ms]
(pass) HttpApi CORS > uses custom CORS origins passed to the server [142.12ms]
(pass) HttpApi CORS > legacy Hono backend allows the SDK headers on a cross-origin preflight [12.07ms]
 5 pass / 0 fail / 37 expect() calls / Ran 5 tests across 1 file
EXIT=0
```

补头后预检结果：`Access-Control-Allow-Headers: Content-Type,Authorization,x-opencode-directory,Accept,Origin,Last-Event-ID,x-opencode-workspace,x-opencode-idempotency-key`（含全部 SDK 请求头，无 `*`，无未白名单头）。

### 2.3 类型检查

```
$ bun.exe run typecheck      # tsgo --noEmit
TYPECHECK_EXIT=0
```

### 2.4 全量 `test/server`

```
$ bun.exe test test/server --timeout 300000      # /tmp/m10cors-full.log
 310 pass
 1 todo
 5 fail
 1335 expect() calls
Ran 316 tests across 52 files. [89.92s]
EXIT=1
```

失败集合 = **仅** `HttpApi UI fallback` ×5（按指令未动，待裁决）；**CORS ×2 已红→绿**，无新增失败。
（对照 M10-D-9 §3.4 的 306 pass / 1 todo / 7 fail：+2 条新用例、−2 条 CORS 失败；其余差额来自并行 agent 的测试改动，未核。）

---

## 3. 两条陈旧 CORS 断言的修复方式与断言强度

统一改为共享断言 `assertStaticAllowList()`（`test/server/httpapi-cors.test.ts:42-49`）：

1. `expect(value).toBe(STATIC_ALLOWED_HEADERS.join(","))` —— 响应头**精确等于**两栈配置的完整静态列表（少一个头、多一个头、顺序变化都红）；
2. `for (const h of SDK_REQUEST_HEADERS) expect(allowed).toContain(h)` —— 所请求的 4 个头（`authorization` / `last-event-id` / `x-opencode-workspace` / `x-opencode-idempotency-key`）逐个必须在列表内（大小写不敏感）；
3. `expect(allowed).not.toContain("*")` —— 不得退化为通配；
4. `expect(allowed).not.toContain(DENIED_HEADER)` —— 预检请求里额外带一个**未白名单**头 `x-opencode-not-allowlisted`，响应**不得**回显它（守住 deny-by-default）。

强度对比：原断言只校验「回显了 `authorization`」；新断言校验「静态列表精确匹配 + 覆盖全部 SDK 头 + 无通配 + 未白名单头不被回显」，**只增不减**（原 `status 204` / `access-control-allow-origin` 断言原样保留）。未删测试、未 skip、未使用 `toContain` 之类弱化形式替代精确匹配。

### 新增用例（2 条）

| 用例 | 目的 |
|---|---|
| `allows the SSE resume preflight on the global event stream` | 直接覆盖 D-1 / R-142：对 `GlobalPaths.event` 发 OPTIONS + `access-control-request-headers: last-event-id`，断言 204 + 静态列表 + 含 `last-event-id`（补头前必红） |
| `legacy Hono backend allows the SDK headers on a cross-origin preflight` | 覆盖第二套栈（`Server.Legacy().app`）：断言 204 + `access-control-allow-origin` + 4 个 SDK 头全部放行 + 无 `*`。**只断言行为，不断言它是静态列表**（实测为回显，见 §1.4），并加注释说明短路来源 |

---

## 4. 改动清单

| 文件 | 改动 |
|---|---|
| `src/server/routes/instance/httpapi/server.ts` | `allowedHeaders` 追加 `Last-Event-ID`、`x-opencode-workspace`、`x-opencode-idempotency-key`（+ 注释标注 R-131/R-142 与发送方） |
| `src/server/routes/instance/index.ts` | `allowHeaders` 追加同样三个头（顺序与 effect 栈逐字一致） |
| `test/server/httpapi-cors.test.ts` | 引入 `STATIC_ALLOWED_HEADERS` / `SDK_REQUEST_HEADERS` / `DENIED_HEADER` / `assertStaticAllowList`；两条既有预检用例改用该断言并把请求头扩为 4 个 SDK 头 + 1 个未白名单头；新增 2 条用例（`/global/event` 预检、legacy 栈预检）。用例数 3 → 5，断言数 8 → 37 |

临时文件 `test/server/_cors-probe.test.ts`（§1.4 探针）已删除；`/tmp/cors-fix-*.ts` 为本地备份，不在仓库内。

---

## 5. 遗留风险

1. **两栈预检口径仍不一致**（先于本次存在）：effect 栈 deny-by-default 静态白名单；legacy Hono 栈因根 `CorsMiddleware` 回显而**对任意自定义头放行**。本次只让两栈的**静态列表配置**一致，未统一运行时口径（`src/server/middleware.ts` 越界）。
2. `assertStaticAllowList` 对**顺序**敏感（精确字符串相等）。若将来有人重排两栈列表而不同步测试会红 —— 有意为之（防止两栈漂移），但维护成本需知悉。
3. `x-opencode-workspace` 补进白名单后，跨源浏览器可发送该头；服务端 `src/server/workspace.ts:88` 在代理前删除该头、`src/server/proxy-util.ts:18` 转发时剥离，**未发现补头后仍不通的跨源路径**（GET/HEAD 由 SDK `rewrite()` 改写为 query，POST/PUT/DELETE 现可正常过预检）。
4. 仅 HTTP 层验证（真实 OPTIONS 响应头），**未做真实浏览器**（Chrome DevTools 跨源预检）端到端验收。
5. `HttpApi UI fallback` ×5 仍红（按指令未动，待裁决）。
6. 未改动 `allowedOrigins` / `credentials` / `exposeHeaders` / `maxAge`；`cors.ts` 的 origin 判定未触碰。

---

## 6. 新决策点

- **D-1（需 lead 拍板，越界）**：是否把 `src/server/middleware.ts` 的 `CorsMiddleware` 也改成静态 `allowHeaders`（与两栈一致，收紧 legacy 栈的跨源预检）？当前 legacy 栈回显任意请求头，比 effect 栈宽松。**若收紧，须同步评估是否有客户端依赖回显**（本次未改、未评估）。
- **D-2**：`Last-Event-ID` / `x-opencode-workspace` / `x-opencode-idempotency-key` 进白名单后，是否需要在 `RISK_REGISTER.md` 关闭 R-131 / R-142（本次未改该文件，越界）？
- **D-3**：两栈静态列表是否应提取为单一常量（由 `httpapi/server.ts` 导出、`index.ts` 引用）以从结构上保证一致？本次选择「两处字面量 + 精确断言测试」，避免扩大改动面。

---

## 7. 未执行 / BLOCKED

- **BLOCKED（越界）**：`src/server/middleware.ts`（`CorsMiddleware` 静态化，D-1）；`RISK_REGISTER.md` 的 R-131 / R-142 状态更新（D-2）。
- **未执行**：真实浏览器跨源预检端到端验收（Chrome 预检 + 实际 SSE 续传）。
- **未执行**：`packages/app` / `packages/desktop` 侧是否实际发送这三个头的代码审计（仅核对了 SDK client 与服务端读取点）。
- **未执行**：commit / push / 切分支（按指令）；未触碰 `src/runtime/**`、`packages/octo-runtime/index.js`、`packages/app/**`、`packages/sdk/**`、`src/server/routes/global.ts`、`httpapi/handlers/global.ts` 及工作区其他 agent 的未提交改动。

## 8. 复现命令

```bash
cd packages/opencode
BUN=/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe
$BUN test test/server/httpapi-cors.test.ts --timeout 300000   # 5 pass / 0 fail，exit 0
$BUN test test/server --timeout 300000                         # 310 pass / 1 todo / 5 fail（仅 UI fallback），exit 1
$BUN run typecheck                                             # exit 0
```

---

## 补做：legacy instance 栈的 origin 白名单是**可利用的跨域读**（lead，2026-12-18 第二十六批）

复核 R-150 时发现：原先记录的「两栈预检口径不一致」只是表象，**真正的问题在 origin 白名单**。

**证据（红）**：`test/server/m10-instance-cors-origin.test.ts` 用 `InstanceRoutes(upgrade).request("/session", { Origin })` 实测：

```
expect(await allowOrigin("https://opencode.ai.attacker.example")).toBeNull()
Received: "https://opencode.ai.attacker.example"   ← 攻击者可注册的域名被原样回显
1 pass / 1 fail（exit 1）
```

原因（`src/server/routes/instance/index.ts`）：`origin.startsWith("http://localhost")`、
`origin.includes("tauri")`、`origin.includes("opencode.ai")` —— **子串匹配**。
叠加 `AuthMiddleware`（`server/middleware.ts:47-52`）：**未设置 `OPENCODE_SERVER_PASSWORD` 时直接 `return next()`（完全不鉴权）**，
因此任意站点（例如 `https://opencode.ai.<attacker>`）都能**跨域读取本机会话数据**。
另外两栈（根 `CorsMiddleware`、`httpapi`）用的是严格白名单 `isAllowedCorsOrigin`（正则 `^https://([a-z0-9-]+\.)*opencode\.ai$` 等），不存在该问题。

**修复**：改用共享白名单 `isAllowedCorsOrigin(origin, opts)`（同时获得 `opts.cors` 配置支持），
并显式保留无端口的 `http://localhost` / `http://127.0.0.1` 以免收紧造成回归。

**绿**：与 `cors-expose-headers.test.ts` / `httpapi-cors.test.ts` 合跑 **9 pass / 0 fail**（52 expect，exit 0）；
`packages/opencode` `bun typecheck` exit 0。合法 origin（`http://localhost:4096` / `http://127.0.0.1:4096` / `app://-` /
`tauri://localhost` / `https://app.opencode.ai`）仍放行。

**仍未做（仍待裁决）**：根 `CorsMiddleware` 未设 `allowHeaders` → Hono 会回显 `Access-Control-Request-Headers`
（`origin` 已是严格白名单且未开启 credentials，**非可利用**，仅为口径不一致）——是否统一为显式 `allowHeaders` 仍属 **D-CORS-1**。
**未做**：无鉴权默认值本身（`OPENCODE_SERVER_PASSWORD` 缺省不鉴权）是既有产品设计，本轮不动。

---

## 补做二：桌面预览服务器的 `ACAO: *` 可让任意网站读取 `/history/**`（lead，2026-12-18 第二十七批）

上一批修完 legacy instance 栈后，顺着「宽松 origin」这条线扫了全仓，另发现两处：

### 1. `packages/desktop/src/main/preview-server.ts`（**真实泄露面**）

- 该服务器监听 `127.0.0.1:51856`（仅回环 ✓），但对**所有**响应回
  `Access-Control-Allow-Origin: *` + `Access-Control-Allow-Headers: *`；
- 它同时提供 `/history/<session>/uploads/<file>`（`ipc.ts:1020` 写入的**用户上传/预览过的项目文件**）；
- 因此用户访问的**任意网站**都能跨域读取这些文件（回环 + `ACAO: *` 是经典的本地文件读取面）。

**修复**：新增 `src/main/preview-cors.ts` 的 `previewAllowedOrigin(origin)`——只放行 `app://*`、`file://`、
`http://localhost:*`、`http://127.0.0.1:*`；响应改为**回显该 origin 并加 `Vary: Origin`**，其余 origin 不发 CORS 头。

**红→绿**：`src/main/preview-cors.test.ts`（2 条 11 expect）——红：模块不存在（0 pass / 1 fail / 1 error）；
绿：2 pass / 0 fail；`packages/desktop` 全量 **243 pass / 0 fail**（24 文件 / 621 expect，exit 0）、
`bun typecheck` exit 0。覆盖：`evil.example` / `opencode.ai.attacker.example` / `localhost.attacker.example` /
`127.0.0.1.attacker.example` / `null` 一律拒绝；`app://-` / `file://` / `localhost:5173` / `127.0.0.1:4096` /
`127.0.0.1:51856` 仍放行。

### 2. `packages/app/octoapp/entry.tsx`（纵深防御）

`location.hostname.includes("opencode.ai")` 会把 `opencode.ai.<attacker>` 判为官方托管并把默认服务地址指向
`http://localhost:4096`——这正是上一批修复的「钓鱼站点 → 读本机会话数据」链条的**客户端一半**。
**修复**：新增 `utils/opencode-host.ts` 的 `isOpencodeHostedHostname(hostname)`（仅 apex 与其子域）并接入 `entry.tsx`；
`utils/opencode-host.test.ts`（2 条 6 expect）先红后绿；`packages/app` `bun typecheck` exit 0。

### 3. 复核未发现问题的面（记录以免重复排查）

`AuthMiddleware` 的两条旁路（`isPublicUIPath` 精确集合 + 仅 GET；`isPtyConnectPath` 锚定正则且要求 ticket）、
根 `CorsMiddleware` 与 `httpapi` 栈的 `isAllowedCorsOrigin`、PTY WebSocket 的 `isAllowedRequestOrigin`——**均为严格判定**。

**登记**：新风险 **R-154**（`RISK_REGISTER.md`）。本轮未改：无鉴权默认值（既有产品设计）、根中间件预检 `allowHeaders` 口径（D-CORS-1）。

---

## 补做三：桌面主窗口会话级 `ACAO: *`（**未改，登记为 R-155 / D-SEC-1**）

上一批的扫描继续往下查，发现 `packages/desktop/src/main/windows.ts`（**基线即存在**，非本轮引入）有三处与 origin 相关：

| 位置 | 行为 |
| --- | --- |
| `windows.ts:209-243` `session.webRequest.onBeforeSendHeaders({ urls: webRequestAuthUrlPatterns })` | 对匹配 URL 的 **xhr / other / webSocket** 请求注入 `X-OCTO-AGENT`、`uiplustoken`、`Cookie`（`shouldInjectWebRequestAuth`，`:628-630`）；同时往**请求头**里塞 `Access-Control-Allow-Origin: *`（无意义，疑为历史遗留） |
| `windows.ts:235-243` `session.webRequest.onHeadersReceived(...)` —— **没有任何 URL 过滤** | 对该窗口会话内**所有响应**回 `Access-Control-Allow-Origin: *` + `Access-Control-Allow-Headers: *` |
| `windows.ts:526 / 548 / 564` | `local:` / 渲染协议返回的**本地文件**响应也带 `Access-Control-Allow-Origin: *` |

**影响链**：窗口内任何页面/脚本都可以 `fetch()` 任意跨域地址并**读到响应**（SOP 对该会话实际失效）；
对 `webRequestAuthUrlPatterns` 匹配的地址还会被主进程注入 `uiplustoken` + `Cookie`，因此窗口内的内容可读取这些域的**已认证响应**；
`local:` 协议的 `ACAO: *` 让窗口内内容可以读取本地文件。

**当前默认范围**：`apiBaseUrl` 默认 `https://octo.hdesign.huawei.com`（`windows.ts:49`）→ 注入范围为 `http(s)://*.hdesign.huawei.com/*`（**不是全网**）；
但若 `apiBaseUrl` 无法解析，或设置了 `OCTO_AUTH_INJECT_URLS` / `VITE_OCTO_AUTH_INJECT_URLS`，范围可被放大（`getWebRequestAuthUrlPatterns`，`:618-626`；无法解析时退化为 `http://*/*` + `https://*/*`）。

**为什么本轮不改**：
1. 修复方向依赖产品事实——**该窗口是否会渲染不可信内容**（原型预览、insight 的 webfetch 预览、远端脚本/iframe）；我不知道答案，也不能凭空收紧；
2. 收紧 `onHeadersReceived` 可能直接打断应用自身的跨域取数（insight 等），而**本环境无 GUI、无法验证回归**；
3. 按纪律：出现新决策点应**先提出并停下相关项**，不静默改口径。

**登记**：新风险 **R-155**；新决策点 **D-SEC-1**（`DECISIONS_PENDING.md` E 节，三个选项）。

---

## 补做四：Electron 安全开关扫描（**未改，登记为 R-156，并入 D-SEC-1**）

顺着 R-155 继续看窗口的 `webPreferences`：

| 位置 | 设置 | 评价 |
| --- | --- | --- |
| `windows.ts:186-194`、`:296-304`（两个 BrowserWindow） | `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` | ✅ 正确 |
| 同上 | **`webSecurity: false`** | ❌ **关闭同源策略**：这两个窗口内的任何内容都能跨域读取响应（含带凭据的），R-155 的 `ACAO: *` 注入因此是**冗余**的——真正的根因在这里 |
| 同上 | `webviewTag: true` | ⚠️ 允许 `<webview>`；在 `webSecurity: false` 下，`<webview>` 内的内容同样享有跨域读取能力 |
| `page-capture.ts:237-239`、`ipc.ts:1601-1603` | `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` | ✅ 正确（未设 `webSecurity`，取默认 true） |
| `windows.ts:587-598` 权限处理 | `isAllowedRendererPermission` + `isTrustedRendererUrl` + 窗口 id 校验 | ✅ 纪律良好 |

以上均为**基线即存在**（`git show 02bd77c9c:packages/desktop/src/main/windows.ts` 同位置）。

**为什么本轮不改**：与 R-155 同因——恢复 `webSecurity: true` 会让应用现有的跨域取数（insight、原型预览、`oc://`/`local:` 协议读取本地文件）全部失效，
而**本环境无 GUI 无法验证回归**；且「窗口是否渲染不可信内容」是产品事实，需用户确认。

**登记**：新风险 **R-156**；**D-SEC-1** 的选项更新为以「恢复 `webSecurity: true` + 受控 CORS 白名单」为主线（见 `DECISIONS_PENDING.md` E 节）。

**范围声明（未审计）**：`packages/desktop/src/main/ipc.ts` 共 **120 个 IPC handler**，本轮**未逐个审计**；
抽样可见部分路径校验（`isAbsolute`、`tempRoot` 包含、git cwd 校验），但全量审计属范围外，建议单独立项。

## M11-0-6 后续（第二百四十三批）

D12 终端的 `connect-token` 请求携带 `x-opencode-ticket`，原先两套 CORS 栈的静态 `allowHeaders` 都未包含它，跨源渲染器预检被拒（终端空白）。第二百四十三批（`409c02a2d`）在两套栈的 `allowHeaders` 末尾加入该头；origin 白名单与 deny-by-default 断言不变。`httpapi-cors` 的静态列表精确断言与 SDK_REQUEST_HEADERS 已同步；`httpapi-cors` + `httpapi-listen` + `pty/ticket` 15/0。详细证据见 `m11/M11-0-6_D12-terminal.md`。
