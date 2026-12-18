# R-160 / R-161 / D-SEC-5：主进程 IPC 的外部程序与 shell 调用缺少输入校验

- 日期：2026-12-18（第四十三批）　执行者：lead（**只读盘点，未改代码**）
- 触发：桌面端扫描继续向下，枚举 `packages/desktop/src/main` 的 `spawn/exec/execFile` 调用点并检查输入来源。

## 1. R-160：`wslPath` 的 `sh -lc` 字符串插值（Windows + WSL 命令注入）

`packages/desktop/src/main/apps.ts:24-40`：

```ts
export function wslPath(path: string, mode: "windows" | "linux" | null): string {
  if (process.platform !== "win32") return path
  const flag = mode === "windows" ? "-w" : "-u"
  try {
    if (path.startsWith("~")) {
      const suffix = path.slice(1)
      const cmd = `wslpath ${flag} "$HOME${suffix.replace(/"/g, '\\"')}"`
      const output = execFileSync("wsl", ["-e", "sh", "-lc", cmd])
      ...
```

- 只转义了 `"`；**`$()`、反引号、`;`、`|`、`&&` 均未转义** → 形如 `~/$(touch /tmp/pwned)` 的路径会在 WSL 内执行任意命令；
- `wslPath` **经 IPC 暴露给渲染进程**（`ipc.ts:444` 的 handler、`index.ts:575`），即 `path` 可由渲染进程控制；
- 影响面：**Windows + 装有 WSL** 的机器；结合 R-159（预览内容与渲染进程同源且可执行脚本），渲染侧不可信内容可触达。

**建议修复方向**（未实施）：不要用 `sh -lc` 拼字符串——改为直接 `execFileSync("wsl", ["-e", "wslpath", flag, expanded])`，
或对插值做单引号包裹 + 单引号转义（`'` → `'\''`），并对 `path` 做白名单校验（禁止 `$`、反引号、`;`、`|`、`&`、换行）。

## 2. R-161：`open-link` 无协议校验、`open-path` 的 `app` 参数可执行任意程序

`packages/desktop/src/main/ipc.ts:533-543`：

```ts
ipcMain.on("open-link", (_event, url: string) => { void shell.openExternal(url) })

ipcMain.handle("open-path", async (_event, path: string, app?: string) => {
  if (!app) return shell.openPath(path)
  await new Promise<void>((resolve, reject) => {
    const [cmd, args] = process.platform === "darwin" ? (["open", ["-a", app, path]] as const) : ([app, [path]] as const)
    execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
  })
})
```

- `open-link`：**未校验协议**（对比 `windows.ts` 的 window-open handler 有 `^https?://` 校验）→ 渲染进程可 `openExternal` 任意协议/本地文件；
  渲染侧调用方包含 `components/terminal.tsx:340`（`platform.openLink(text)`，文本来自终端输出）与 `components/link.tsx:19`（链接 href）；
- `open-path`：`app` 参数**完全由渲染进程控制**——非 macOS 平台直接 `execFile(app, [path])`（**执行任意程序**），
  macOS 为 `open -a app`（启动任意应用）；调用方 `session/session-header.tsx:249` 传入 `openWith`。

**建议修复方向**（未实施）：`open-link` 加协议白名单（`http:`/`https:`，必要时 `mailto:`）；`open-path` 的 `app` 改为**枚举/白名单**
（只允许应用内已知的「打开方式」），或去掉渲染进程可控的 `app` 参数、只保留 `shell.openPath`。

## 3. 已复核为**安全**的调用点

- `ipc.ts:876-895` git 执行：**参数白名单**（`allowed` / `allowedCfg`、`-c` 成对校验、`GIT_ARGS_REJECTED`）+ `cwd` 必须 `isAbsolute`（`:873`）→ ✅
- `fastui-devserver.ts` / `fastui-export.ts` / `fastui-prepare.ts`：`spawn(bin, [args…])` **数组形式**（不经 shell）；`taskkill`/`ps` 只用 pid → ✅
- `ipc.ts:1850-1856` `unzip -o zipPath -d extractDir`：数组形式；`extractDir` 由主进程推导（需单独确认路径包含关系，本轮未深挖）→ ⚠️ 未深挖
- `ipc.ts:1945` `curl`：数组参数 + `input`（需确认 URL 来源，本轮未深挖）→ ⚠️ 未深挖

## 4. 状态

- 登记 **R-160**、**R-161** 与决策点 **D-SEC-5**（是否本轮修 + 校验口径）；**本轮未改代码**
  （`open-link`/`open-path` 的合法用法需产品确认；`wslPath` 需 Windows+WSL 环境验证）。
