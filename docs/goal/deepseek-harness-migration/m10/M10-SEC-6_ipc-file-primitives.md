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
