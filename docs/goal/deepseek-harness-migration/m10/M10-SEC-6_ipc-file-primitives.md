# R-163 / D-SEC-6：两个 IPC 处理器接受渲染进程提供的任意路径与 URL（任意文件读/写 + SSRF）

- 日期：2026-12-18（第四十六批）　执行者：lead（**只读盘点，未改代码**）
- 触发：上一批追「主进程无凭据 `net.fetch`」时顺着 `download-resource` 往下读，发现它与 `copy-file-to` 都**完全没有路径校验**。

## 1. 证据（实读）

`packages/desktop/src/main/ipc.ts`：

```ts
// :583-597
ipcMain.handle("download-resource", async (_event, url: string, destPath: string) => {
  const res = await net.fetch(url)…            // ← url 由渲染进程提供，无协议/主机校验（SSRF）
  …
  await mkdir(dirname(destPath), { recursive: true })
  await writeFile(destPath, buf)                // ← destPath 由渲染进程提供，无路径校验（任意写）
})

// :630-633
ipcMain.handle("copy-file-to", async (_event, srcPath: string, destPath: string) => {
  await mkdir(dirname(destPath), { recursive: true })
  await copyFile(srcPath, destPath)             // ← 任意读（srcPath）+ 任意写（destPath）
})
```

preload 直接暴露给渲染进程（`preload/index.ts:90`、`:94`）：

```ts
downloadResource: (url, destPath) => ipcRenderer.invoke("download-resource", url, destPath),
copyFileTo: (srcPath, destPath) => ipcRenderer.invoke("copy-file-to", srcPath, destPath),
```

**同一文件里的兄弟处理器已有校验可参照**：

- `copy-file-to-worktree`（`:643-655`）：`authorizeWorkspaceRoot(baseDir, authorizedRootsFile())` + 文件名净化（拒绝含分隔符/`..`）；
- `result-materialize`（`:958-975`）：落点由主进程推导（`join(baseDir, ".octo", …)` / `app.getPath("temp")`）+ `collisionFreePath`。

⇒ **不是能力缺失，而是这两个处理器漏掉了既有的校验约定**。

## 2. 影响链

1. **R-159**：预览内容与渲染进程同源且可执行脚本 → 可调用 `window.api.*`；
2. `copyFileTo("/etc/passwd", "<任意可写路径>")` → **任意文件读 + 任意文件写**（覆盖 `~/.zshrc`、应用自身资源等，可形成持久化）；
3. `downloadResource("http://169.254.169.254/latest/meta-data/…", "<任意路径>")` → **SSRF**（内网/云元数据/本机其他服务）+ 把响应写到任意路径；
4. 叠加 **R-157**（本地服务不鉴权）可进一步调用本地 opencode 服务（含 PTY ticket → shell）。

## 3. 建议修复方向（**未实施**）

- `destPath` / `srcPath`：复用 `authorizeWorkspaceRoot` 语义——只允许**已授权工作区根**与 `app.getPath("temp")` 之下；拒绝其它绝对路径与 `..`；
- `url`：至少拒绝 `file:`/非 `http(s):`，并对回环/链路本地/内网地址做策略（是否允许本机服务需产品确认）；
- 渲染侧调用方（`insight/utils/local-resource.ts:104-154` 用的是 `downloadResourceToTemp`，已有落点约束）——`download-resource`/`copy-file-to` 的**直接调用方**需一并梳理（本轮未穷举）。

## 4. 状态

- 登记 **R-163**（高）与决策点 **D-SEC-6**；**本轮未改代码**（允许的根目录与 URL 策略需产品确认；无 GUI 回归环境）。
- 顺带更新 **D-SEC-2** 的证据（见 `m10/M10-SEC-2_auth-paths.md` §3 修订）：**SDK 的 SSE 请求携带 client headers（含 Basic）**已核实。

---

## 5. 第四十七批：**这是系统性问题**——M9-27 只加固了 `list-directory`

按「文件/网络原语 + 是否有校验关键词」对 `ipc.ts` 的 **92 个**处理器做启发式分类：26 个「有原语且无任何校验关键词」；
逐个读其中最危险的 9 个，**全部确认为无校验**：

| 处理器 | 行 | 原语 | 后果 |
| --- | --- | --- | --- |
| `download-resource(url, destPath)` | 583 | `net.fetch` + `writeFile` | SSRF + 任意写 |
| `copy-file-to(srcPath, destPath)` | 630 | `copyFile` | 任意读 + 任意写 |
| `write-file-buffer(path, buffer)` | 997 | `mkdir` + `writeFile` | **任意写**（内容也由渲染进程给） |
| `set-uploads-dir(dir)` | 1002 | `mkdir` + 改全局 uploads 根 | 改变后续落点 |
| `save-prototype-image(buffer, dir)` | 1025 | `mkdir` + `writeFile` | `dir` 由渲染进程给 → 任意目录写图片 |
| `read-file-buffer(path, strict?)` | 1066 | `readFile` | **任意读**（如 `~/.ssh/id_rsa`，字节回传渲染进程） |
| `stat-file(path)` | 1079 | `stat` | 任意路径存在/大小探测 |
| `delete-file(path, strict?)` | 1152 | `unlink` | **任意删除** |
| `rename-file(srcPath, destPath)` | 1163 | `rename` | 任意移动/覆盖 |

另：`save-upload-image(buffer, sessionId)`（1009）用 `join(baseDir, sessionId, "uploads")`，
**`sessionId` 未净化**（同文件别处用 `sanitizeSessionSegment`）→ `../` 可把图片写到 uploads 根之外。

### 5.1 已有先例（说明这是「漏加」而非「无解」）

`packages/desktop/src/main/list-directory.ts` 是 **M9-27** 为同类问题建立的边界，注释写得很明确：

> 渲染进程不是安全边界：它可以传任意路径让主进程递归 walk，等于给了一个「全盘目录枚举器」（~/.ssh、~/.aws 都能列）。这里把边界收在主进程：① 白名单根（allowed roots）…

实现含 `authorize(dirPath, allowedRoots)`（**词法根 + `realpath` 根，符号链接感知**），
`ipc.ts:158-160` 维护「已授权工作区根」登记表。**修复只需把这套边界复用到你上表 9 个处理器**（或 `authorizeWorkspaceRoot`）。

### 5.2 影响（与 R-159 串联）

预览内容（AI 生成 / 分享导入）→ `window.api.readFileBuffer("/Users/<user>/.ssh/id_rsa")` 读走密钥、
`writeFileBuffer("/Users/<user>/.zshrc", …)` 持久化、`deleteFile`/`renameFile` 破坏、`downloadResource` 做 SSRF；
叠加 R-157（本地服务不鉴权）可进一步签发 PTY ticket。

### 5.3 审计覆盖度更新

- `ipc.ts` 处理器 **92 个**（按 `ipcMain.handle/on("name"` 统计；此前口述的 120 含多行写法）；
- **26 个**被启发式标记，**9 个**已逐个读确认无校验（含上一批的 2 个）；
- 其余 17 个**未逐个读**（可能用了我关键词之外的校验方式），**未审计**。

---

## 6. 第四十八批：把 26 个被标记的处理器**全部读完**（分类结论）

| 类别 | 处理器 | 结论 |
| --- | --- | --- |
| **A. 确认无校验（9 个，R-163 主表）** | `download-resource` / `copy-file-to` / `write-file-buffer` / `set-uploads-dir` / `save-prototype-image` / `read-file-buffer` / `stat-file` / `delete-file` / `rename-file` | 渲染进程可控路径/URL，**任意读/写/删/移 + SSRF** |
| **B. 路径部分可控（4 个，本批新增）** | `save-upload-image`(1009)：`sessionId` 未净化 → `../` 逃逸 uploads 根 | 写入图片到 uploads 根之外 |
| | `get-pattern-index`(1650)：`patternDir = join(getOctoConfigPath(), "prototype", theme, "pattern", category)`，`theme`/`category` 由渲染进程给 → `../../..` **遍历读**（读 `<任意目录>/index.json` 并返回解析结果） | 遍历读（文件名固定为 `index.json`，内容须为 JSON） |
| | `export-zip`(1760+)：输出落点来自**原生保存对话框** ✅，但 `opts.files[].path` / `sourceDir` / `sourceDirs[].dir` 由渲染进程给 → **任意读**（打包进用户保存的 zip） | 任意读（需用户在保存对话框确认落点） |
| | `html-to-pdf`(1555)：`new BrowserWindow({ webPreferences: { offscreen: true } })` + `loadURL("data:text/html,…" + 渲染进程给的 html)` | 渲染进程控制的 HTML 在隐藏窗口执行；未显式设 `sandbox`/`contextIsolation`（依赖 Electron 默认值），**未验证** |
| **C. 路径由主进程推导（安全，13 个）** | `set-skills-config`(1325) / `set-skill-config`(1406) / `set-assets-config`(1356) / `ensure-skill-config`(1483)：写**固定** `skillConfigPath` 等，渲染进程只给 JSON 内容（可被配置投毒，但非任意路径） | ✅ 路径安全 |
| | `get-skills-config` / `get-skill-config` / `get-assets-config` / `get-skills-by-usage` / `get-skill-key-by-name` / `get-skill-content`(1316-1422)：读固定配置路径 | ✅ |
| | `open-skill-folder`(1491)、`get-design-systems`(1707)、`set-titlebar-overlay-hidden`(1218)：无渲染进程路径参数（启发式误报） | ✅ |
| | `import-zip`(1833)：`zipPath` 来自原生对话框、`extractDir` 主进程推导（Windows PowerShell 插值见 R-162） | ✅（除 R-162） |
| **D. 未深挖** | `run-pixso-build`(1736)：`import(build.js)` 后 `mod.default(input)`，`input` 由渲染进程给；dev 路径硬编码 `D:/Code/toPixso/build.js` | 外部脚本行为未知，**未深挖** |

**覆盖度**：92 个处理器 → 26 个被启发式标记 → **全部读完**（A 9 + B 4 + C 13）；其余 66 个未逐个审计。

---

## 7. 第四十九批：**两项不需要口径裁决的遍历修复已实施**

按「未获答复前按建议执行并记录」的纪律，只做**行为无歧义**的两项（其余仍待 D-SEC-6）：

1. **`save-upload-image`（`ipc.ts:1009`）**：`sessionId` 改走本文件既有约定 `sanitizeSessionSegment`
   （与另外 4 处会话目录一致），**返回的 `/history/<id>/uploads/<file>` URL 同步用净化后的片段**（否则预览服务器按原始 id 找不到文件）。
2. **`get-pattern-index`（`ipc.ts:1650`）**：`theme` / `category` 先过 `isSafePathSegment`（拒绝 `/`、`\`、`..`、`~`、空），
   不安全则返回 `null`（与该处理器「找不到就返回 null」的既有行为一致）。
   —— **不能改写**：主题名如 `ICT3.1` 含 `.`，改写会破坏合法查找路径，故只拒绝。

**新增纯函数模块** `packages/desktop/src/main/ipc-path-guards.ts`（`sanitizeSessionSegment` 移入 + 新增 `isSafePathSegment`），
`ipc.ts` 改为 import（原局部函数删除），使守卫可单测。

**红→绿**：`src/main/ipc-path-guards.test.ts`（2 条 11 expect）——红：模块不存在（0 pass / 1 fail / 1 error）；
绿 2 pass / 0 fail；`packages/desktop` 全量 **248 pass / 0 fail**（26 文件 / 637 expect，exit 0）、`bun typecheck` exit 0。

**仍未修**（需 D-SEC-6 裁决）：A 类 9 个处理器的落点边界（复用 `list-directory.ts` 的 `authorize`）、
`export-zip` 的源路径、`html-to-pdf` 的沙箱显式化、`run-pixso-build` 外部脚本。

---

## 8. 第五十批：同类原语还有 `local:` 协议——**按设计**提供全盘文件读取（R-164）

`packages/desktop/src/main/windows.ts:401-470` 的 `protocol.handle("local", …)`：

```ts
const url = new URL(request.url)
const host = url.host
const pathname = decodeURIComponent(url.pathname)
let filePath = pathname
if (host && /^[A-Za-z]$/.test(host)) filePath = `${host}:${pathname}`      // Windows: C:/Users/…
else if (host) filePath = `/${host}${pathname}`                             // macOS/Linux: /Users/…
if (!filePath || filePath.includes("..")) return new Response("Invalid path", { status: 400 })
…
if (!existsSync(absolutePath)) return new Response("File not found", { status: 404 })
```

- **没有根目录约束**——`local://Users/<user>/.ssh/id_rsa` 即可读取（这是预览功能按设计的行为，只拒绝 `..`）；
- `local` 协议注册为特权方案（`windows.ts:62-69`：`standard` / `secure` / `corsEnabled: true`），
  且响应带 `Access-Control-Allow-Origin: *`（`:526` / `:548` / `:564`）；
- ⇒ 渲染侧任意内容 `fetch("local:///…")` 即可读任意本地文件；叠加 **R-156**（`webSecurity: false`）与
  **R-159**（预览内容同源可执行脚本），这是**第三条任意读通道**（另两条是 IPC `read-file-buffer` / `copy-file-to`）。

**与 R-163 的区别**：R-163 是「漏加校验」，本条是**架构设计**——预览需要按绝对路径加载项目文件，
因此修复不是「补一个校验」，而是**产品口径**：是否把 `local:` 限制在「已授权工作区根」（M9-27 已有的概念）内，
以及预览功能能否承受该限制（跨项目引用、临时目录、历史产物目录等）。

**登记**：新风险 **R-164**；处置并入 **D-SEC-6**（同一套「已授权工作区根」边界）。**本轮未改代码**。

---

## 9. 第五十三批：渲染侧调用面统计（决定 D-SEC-6① 的影响范围）

| preload API | 渲染侧调用处 | 说明 |
| --- | --- | --- |
| `readFileBuffer` | **57** | 应用读取项目文件的主路径 |
| `writeFileBuffer` | **53** | 写回项目文件的主路径 |
| `deleteFile` | 16 | |
| `copyFileTo` | 8 | |
| `statFile` | 2 | |
| `downloadResource` | 1 | 唯一调用方 `pages/insight/components/result-viewer/action-bar.tsx:167-173`：`destPath` 来自 `api.saveFilePicker`（**原生保存对话框**）、`url` 为 `tab.uri`（**远端资源**）→ 合法用途是「另存为」，**不指向 sidecar** |
| `renameFile` | 1 | |

**结论**：
- 这些处理器是应用文件 I/O 的**主路径**（合计约 138 处调用），因此 D-SEC-6① 的边界**必须覆盖**项目目录、临时目录、uploads、worktree、`.octo` outputs 等，否则会打断主流程——这正是「需产品确认合法落点」的原因；
- `download-resource` / `result-materialize` 的 `net.fetch` 目标是**远端资源**，**不受服务端鉴权影响**（`result-materialize` 在 `preload/index.ts` 未找到暴露，可能不可达或走通用通道）；
- ⇒ **D-SEC-2 的残留未知只剩 1 项**（内嵌/第三方页面是否有直接取数）。

---

## 11. 第七十批：**第二轮筛查**（按签名参数补查）——再发现 4 个

第一轮用「原语 + 无校验关键词」启发式标记 26 个并全读；本轮改用**签名参数筛查**（在剩余处理器里找签名含
`path|dir|file|folder|src|dest|url` 的），命中 **8 个**，其中 4 个此前未分类、且**确有风险**（第一轮漏掉它们的原因是
其代码块里含有守卫关键词，启发式被误判为「有校验」）：

| 处理器 | 行 | 校验现状 | 后果 |
| --- | --- | --- | --- |
| **`write-file`** | 1044-1063 | **部分守卫**：白名单 = insight worktree / `.octo/downloads` / `<temp>/octo`；**白名单外只要求「目标已存在且为普通文件（非符号链接）」即可写** | **任意已存在文件的覆盖写**（不能新建、不能写符号链接，但可覆盖 `~/.zshrc`、`~/.ssh/authorized_keys` 等 → 持久化向量） |
| **`file-exists`** | 1135-1141 | **无** | 任意路径存在性/类型探测（信息泄露，较低） |
| **`dir-exists`** | 1144-1150 | **无** | 同上 |
| **`add-skill`** | 1457-1480 | **无**：`sourcePath` 由渲染进程给 → `cpSync(sourcePath, join(~/.config/octo/skill, basename(sourcePath)), { recursive: true })`，随后 `regenerateSkillConfig()` + `SkillRefresh.refreshSidecarSkills()` | **任意目录/文件复制进 skill 目录**，且新 skill 会被扫描并进入模型可见范围（**提示注入向量**） |

另 4 个命中项已覆盖或低风险：`wsl-path`（= R-160 的 `wslPath` 包装）、`set-default-server-url`（用户自配的默认服务地址）、
`fastui-resolve`（`projectDir`）、`get-topixso-dir`。

**方法学结论**：**签名参数筛查比「原语 + 守卫关键词」更可靠**——后者会被块内无关的守卫关键词误导。
建议后续 IPC 审计以「签名含路径/URL 参数」为主筛，再逐个读实现。

⇒ R-163 的「无/弱校验」清单由 9 个扩到 **13 个**（9 + `write-file` 部分守卫 + `file-exists` + `dir-exists` + `add-skill`）。

---

## 12. 第七十一批：第三轮筛查——`ipc.ts` **之外**的 IPC 处理器（结果：干净）

前两轮只覆盖 `ipc.ts`（92 个处理器）。本轮枚举 `packages/desktop/src/main/*.ts`（除 `ipc.ts` 与测试外）里的全部 `ipcMain.handle/on`：

- 共 **3 个**处理器，其中**只有 1 个**的代码块里出现路径/URL 变量：`asr.ts:181 asr-start`（`srcLang` / `wssUrl`）；
- **核实无风险**：`asr-start` 的签名是 `(event) => …`，**不接受渲染进程参数**（preload `index.ts:73` 的 `startAsr: () => ipcRenderer.invoke("asr-start")` 也不传参）；
  `wssUrl` 来自 `asrConfig()` → `envValue("ASR_WSS_URL") ?? CHANNEL_ENDPOINTS[asrChannel()].wssUrl`，是**主进程配置**；
  凭证由 `resolveCredential(event.sender)` 解析后放进 `Authorization` 头。
- 另 2 个处理器无路径/URL 参数。

⇒ **IPC 面的路径/URL 审计到此基本完成**：

| 范围 | 数量 | 结论 |
| --- | --- | --- |
| `ipc.ts` 处理器 | 92 | 第一轮启发式 26 个（全读）+ 第二轮签名筛查 8 个 → **无/弱校验 13 个**（R-163） |
| 其它 main 文件的处理器 | 3 | **0 个**渲染进程可控路径/URL 参数 |
| 未审计 | — | 剩余处理器的**非路径类**语义（如 `shell.openExternal` 之外的窗口/会话操作）未逐个审计 |
