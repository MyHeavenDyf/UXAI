# M10 合入前安全复核：扫描汇总（截至 2026-12-18 第四十四批）

> 范围：`packages/opencode`（服务端）、`packages/desktop`（主进程/渲染进程/preload）、`packages/app`（渲染侧）。
> 方法：只读盘点 + 必要时的探针/单测；**未做**渗透测试、未做 GUI 端到端验证、未审计 120 个 IPC handler 的全量语义。
> 结论（第五十一批更新）：**已修 5 项**（R-150 / R-152 / R-154 / R-158① / R-163 的两项遍历修复），**登记待裁决 10 项**（R-155、R-156、R-157、R-158②、R-159、R-160、R-161、R-162、R-163 其余、R-164 → D-SEC-1…6），**已复核安全 20+ 项**。

## 1. 已修复（本会话内，先红后绿）

| 风险 | 问题 | 修复 | 证据 |
| --- | --- | --- | --- |
| R-150 | legacy instance 栈 CORS origin 用**子串匹配**（`includes("tauri")` / `includes("opencode.ai")` / `startsWith("http://localhost")`）→ 攻击者可注册域名绕过；服务端默认不鉴权 → 可跨域读取本机会话数据 | 统一为严格白名单 `isAllowedCorsOrigin`（+ 无端口 localhost 显式保留） | `m10/M10-CORS.md` 补做一；`test/server/m10-instance-cors-origin.test.ts` |
| R-152 / D-AT05-1 | 无 `revision` 的帧在 `adapter.ts` 去重键里兜底 `0` → 同 attempt 的后续帧**全部被丢**（基线即存在的数据丢失）；`events.ts` 同样兜底 | `streamFrameKey`（非数字 → 不去重）+ `asFrameNumber`（保留缺失值） | `m10/M10-AT-05_AT-08.md`；`test/runtime/m10-at05-missing-frame-id.test.ts` |
| R-154 | 桌面预览服务器（127.0.0.1:51856）对所有响应回 `ACAO: *`，同时提供 `/history/**`（用户上传文件）→ 任意网站可读；`entry.tsx` 托管判定用 `includes("opencode.ai")` | `previewAllowedOrigin` 白名单 + `Vary: Origin`；`isOpencodeHostedHostname` 严格判定 | `m10/M10-CORS.md` 补做二；两个新测试 |
| R-158① | mock API 开关读错来源（构建期 `import.meta.env.MOCK_API` 被忽略）→ `.env.beta` 的 `MOCK_API=false` 失效、正式包返回假数据 | `mockEnabled(buildValue, runtimeValue)`：运行期值 ?? 构建期值 | `m10/M10-SEC-3_mock-gate.md` §6；`mock-gate.test.ts` |
| R-163（部分） | `save-upload-image` 的 `sessionId` 未净化、`get-pattern-index` 的 `theme`/`category` 可 `../` 遍历读 | 新增 `ipc-path-guards.ts`（`sanitizeSessionSegment` 移入 + `isSafePathSegment`）并接入两处 | `m10/M10-SEC-6_ipc-file-primitives.md` §7；`ipc-path-guards.test.ts` |

## 2. 登记待裁决（**本轮均未改代码**）

| 风险 | 问题 | 决策点 | 建议 |
| --- | --- | --- | --- |
| R-155 | 主窗口会话级 `onHeadersReceived` **无 URL 过滤**，对所有响应回 `ACAO: *`；`onBeforeSendHeaders` 对匹配 URL 的 xhr/other/webSocket 注入 `uiplustoken` + `Cookie`；`local:` 响应也带 `ACAO: *` | D-SEC-1 | ①（恢复 `webSecurity` + 收紧）+ ②（过渡止血） |
| R-156 | 两个 BrowserWindow `webSecurity: false`（**根因**）+ `webviewTag: true`（app 内无 `<webview>` 使用） | D-SEC-1 | 同上 |
| R-157 | 桌面端 per-launch 随机密码**未接到鉴权**（`OCTO_SERVER_PASSWORD` 无消费方、`ListenOptions` 无 `password`、`AuthMiddleware` 只读 `OPENCODE_SERVER_PASSWORD`）→ 本地服务实际不鉴权 | D-SEC-2 | ①（env 映射）——证据已补齐（渲染进程链路完整），**需 GUI 冒烟** |
| R-158 | mock API 开关读错来源（构建期 `import.meta.env.MOCK_API` vs 运行时 `process.env.MOCK_API`），`.env.beta` 的 `false` 失效 → 正式包返回假数据 | D-SEC-3 | **① 已实施（第四十五批）**；②（默认值口径）待裁决 |
| R-159 | 原型预览 iframe 沙箱同时开 `allow-same-origin` + `allow-scripts`；另有 **5 处 iframe 完全无 sandbox**（含加载 `local://` 本地内容）→ 预览内容可读 `parent.api.awaitInitialization()` 的本地服务凭据 →（叠加 R-157）PTY ticket → shell | D-SEC-4 | ①（长期）+ ②（过渡），且 **D-SEC-2 先落地** |
| R-160 | `wslPath` 的 `sh -lc` 插值只转义 `"`（`$()`/反引号/`;`/`|` 未转义）→ Windows+WSL 命令注入；路径经 IPC 由渲染进程控制 | D-SEC-5 | ①（去 shell 插值）——需 Windows+WSL 验证 |
| R-161 | `open-link` 无协议校验（`shell.openExternal`）；`open-path` 的 `app` 参数可执行任意程序 | D-SEC-5 | ①（协议白名单 + `app` 白名单/去掉） |
| R-162 | ZIP 导入的 **Windows 分支** PowerShell 单引号插值（`ipc.ts:1848-1853`）；zip-slip 未实测 | D-SEC-5 | ①（`-Command` 传参或 .NET API） |
| R-164 | **`local:` 协议按设计全盘读**（`windows.ts:401-470`，仅拒绝 `..`；特权方案 + `ACAO: *`）→ 第三条任意读通道；修复属产品口径（是否限制在已授权工作区根） | D-SEC-6 | ①（限制到已授权工作区根，需评估预览功能影响） |
| R-163 | **IPC 文件/网络原语普遍缺校验（系统性）**：已读确认 **9 个**处理器接受渲染进程任意路径/URL 且无校验（`download-resource` / `copy-file-to` / `write-file-buffer` / `set-uploads-dir` / `save-prototype-image` / `read-file-buffer` / `stat-file` / `delete-file` / `rename-file`），另 `save-upload-image` 的 `sessionId` 未净化；**M9-27 已为 `list-directory` 建立可复用边界**（`authorize`：词法根 + realpath 根）→ 属漏加 | D-SEC-6 | ①（复用 M9-27 边界 + URL 策略） |

## 3. 已复核为安全（避免重复排查）

| 面 | 结论 |
| --- | --- |
| `AuthMiddleware` 两条旁路 | `isPublicUIPath`（精确集合 + 仅 GET）、`isPtyConnectPath`（锚定正则 + 需 ticket）→ 严格 |
| 根 `CorsMiddleware` / `httpapi` 栈 origin | 均用 `isAllowedCorsOrigin`（严格正则） |
| PTY WebSocket origin | `isAllowedRequestOrigin`（`sameHost` 或严格白名单） |
| PTY ticket | scope 绑定（ptyID + directory + workspaceID）+ 60s TTL |
| `previewMarkdown`（分享预览） | `renderer.html = () => ""` + image 转义 + link 只出文本；**探针实测**无 XSS |
| `highlightCode` | 无语法 `escapeHtml`、有语法交给 Prism → 转义 |
| 预览服务器路径穿越 | `decodeURIComponent` 后检查 `..`；`relative(dir, candidate).startsWith("..")` → 403 |
| git IPC 执行 | 参数白名单 + `GIT_ARGS_REJECTED` + `cwd` 必须 `isAbsolute` |
| `fastui-*` 的 spawn | 数组形式（不经 shell）；`taskkill`/`ps` 只用 pid |
| `curl` 代理诊断 | 数组参数（无 shell）+ 输出截断 + 凭据 `redact` |
| ZIP 导入（POSIX） | `zipPath` 来自**原生文件对话框**、`extractDir` 由主进程推导、`unzip` 数组形式 |
| 多数预览渲染器 | `sandbox="allow-scripts"`（7 处）/ `""`（1 处）→ 正确 |
| 20 个构建期注入键 | 仅 `MOCK_API` 一处读错来源（其余均有 `process.env.X ?? import.meta.env.X` 回退） |

## 4. 本轮新登记（第四十四批）

**R-162（低-中，Windows）**：`ipc.ts:1848-1853` ZIP 导入的 **Windows 分支**用
`powershell -NoProfile -Command \`Expand-Archive -Path '${zipPath}' -DestinationPath '${extractDir}' -Force\``——
**单引号插值**，`zipPath` 含 `'` 即可逃逸（POSIX 分支用数组形式，安全）。
`zipPath` 来自原生文件对话框（用户自选），因此需要「用户选中一个带恶意文件名的 zip」才能触发；
但分享/下载的 zip 文件名可由他人控制 → 建议改为 `Expand-Archive -Path $args[0]` 形式（`-Command` 传参）或用 .NET API。
**zip-slip**：`unzip`/`Expand-Archive` 默认对 `..` 条目有防护，本轮**未实测**，列为未验证。

## 5. 未覆盖范围（明确声明）

- `packages/desktop/src/main/ipc.ts` 共 **92 个 IPC handler**：第一轮「原语+守卫关键词」标记 **26 个**并全部读完（A 确认无校验 9 / B 路径部分可控 4 / C 路径主进程推导 13）；第二轮**按签名参数补查**命中 8 个，**再发现 4 个有风险**（`write-file` 部分守卫的覆盖写、`file-exists` / `dir-exists` 任意探测、`add-skill` 任意复制进 skill 目录）→ 无/弱校验清单共 **13 个**；**第三轮**枚举 `ipc.ts` 之外的 IPC 处理器（共 3 个）→ **0 个**渲染进程可控路径/URL 参数（`asr-start` 的 `wssUrl` 来自主进程配置、签名不接受参数）；剩余处理器的**非路径类**语义未逐个审计；
- 未做渗透测试、未验证 DSH 0.3 的任何行为、未验证 GUI 端到端；
- 上述「待裁决」项的修复均需 **GUI 环境**（本环境无 GUI / 无浏览器自动化）。

---

## 6. 建议处置顺序（第五十一批）

| 阶段 | 内容 | 前置 |
| --- | --- | --- |
| **① 已实施**（无需裁决） | R-150、R-152、R-154、R-158①、R-163 两项遍历修复 | — |
| **② 需一次 GUI 全路径冒烟** | **D-SEC-2①**（把 per-launch 密码接到鉴权——**证据已充分**：渲染进程 SDK/SSE/任务客户端与主进程健康检查/skill-refresh/fastui-export/fetch 代理**全部已带 Basic**，残留 1 项待冒烟）；**D-SEC-3②**（mock 默认改为「仅显式 true 才开」） | GUI 环境 + 确认无内部用户依赖 mock 默认开启 |
| **③ 需产品口径** | **D-SEC-1**（`webSecurity` + 会话级 `ACAO`）、**D-SEC-4**（预览沙箱与内容来源分级）、**D-SEC-5**（`open-link` 协议白名单 / `open-path` 的 `app` / `wslPath` / PowerShell）、**D-SEC-6**（IPC 落点边界 + `local:` 协议根目录约束） | 产品确认窗口内容模型、合法落点与跨域取数清单 |
| **④ 需平台环境** | R-160（Windows+WSL）、R-162（Windows PowerShell） | 对应平台 |

**跨条目的关键依赖**：**D-SEC-2 应先落地**——它把「预览内容 → shell」链条的第 3 步从「无凭据即可调用本地服务」降级为「需要真实凭据」，
是 D-SEC-1 / D-SEC-4 / D-SEC-6 的共同前置。

## 7. 扫描方法与边界（**本轮扫描到此收口**）

- 方法：只读盘点（grep/实读）+ 必要时的探针与单测；**未做**渗透测试、**未做** GUI 端到端、**未验证** DSH 0.3 行为；
- 覆盖：server（`cors.ts` / `middleware.ts` / instance 路由 / auth 旁路 / PTY）、desktop main（窗口 `webPreferences`、会话 `webRequest`、
  sidecar 鉴权链、mock 开关、`local:`/`oc:` 协议、**92 个 IPC 处理器中的 26 个已全读**）、app（iframe 沙箱全量、markdown/highlight 汇点、a2ui `new Function`）；
- **未覆盖**：其余 66 个 IPC 处理器、`run-pixso-build` 外部脚本、`packages/app/mock`（dev-only，未核对是否进包）、DSH 内部实现。
