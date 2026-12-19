/**
 * D-SEC-5①（R-160 / R-161 / R-162）：主进程 IPC 的外部程序与 shell 调用守卫。
 *
 * 渲染进程不是安全边界 —— 它能传任意 URL 让 `shell.openExternal` 打开（`file:` / 自定义协议），
 * 也能给 `open-path` 传任意 `app` 让主进程 `execFile` 执行。这里把边界收在主进程：
 *
 *   · `open-link` —— 协议白名单（http / https / mailto）。`file:` 会变成「本地任意读 / 本地程序启动」，
 *     自定义协议（`smb:` / `javascript:` / `data:` / 应用私有 scheme）同样不接受；
 *   · `open-path` —— `app` 只能是应用内已知的「打开方式」枚举（渲染端 session-header 的固定清单），
 *     不再能执行任意程序；目标路径必须是绝对路径；
 *   · ZIP 导入（Windows 分支）—— PowerShell 命令串**不含任何插值**，路径只经环境变量传入
 *     （单引号 / 分号 / 反引号都不会进命令串）。
 *
 * 与 `ipc-file-guard.ts` 同一分层：纯函数、无 I/O，处理器调用它并在拒绝时抛 `IpcProcessDenied`。
 */
import { isAbsolute } from "node:path"

export class IpcProcessDenied extends Error {
  constructor(message: string) {
    super(message)
    this.name = "IpcProcessDenied"
  }
}

/** `shell.openExternal` 只允许这三类协议。 */
const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"])

/** 返回规范化后的 URL；协议不在白名单内一律拒绝。 */
export function assertExternalLinkUrl(raw: string): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new IpcProcessDenied(`拒绝打开链接(空 URL)`)
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new IpcProcessDenied(`拒绝打开链接(非法 URL): ${raw}`)
  }
  if (!ALLOWED_LINK_PROTOCOLS.has(url.protocol)) {
    throw new IpcProcessDenied(`拒绝打开链接(仅允许 http/https/mailto): ${url.protocol}`)
  }
  return url.toString()
}

/**
 * `open-path` 允许的「打开方式」—— 渲染端 `session-header.tsx` 的固定清单（macOS 应用名 / 跨平台命令名）。
 * 任何不在表内的字符串（含路径、shell 元字符、换行）一律拒绝：主进程不再执行任意程序。
 */
export const ALLOWED_OPEN_APPS: ReadonlySet<string> = new Set([
  // macOS（`open -a <name>`）
  "Visual Studio Code",
  "Cursor",
  "Zed",
  "textmate",
  "TextMate",
  "Antigravity",
  "Terminal",
  "iTerm",
  "Ghostty",
  "Warp",
  "Xcode",
  "Android Studio",
  "Sublime Text",
  // Windows / Linux（`execFile(<cmd>, [path])`，数组形式不经 shell）
  "code",
  "cursor",
  "zed",
  "powershell",
  "sublime_text",
])

export function assertAllowedOpenApp(app: string): string {
  if (typeof app !== "string" || !ALLOWED_OPEN_APPS.has(app)) {
    throw new IpcProcessDenied(`拒绝打开方式(不在白名单内): ${String(app)}`)
  }
  return app
}

/** `open-path` 的目标必须是绝对路径（相对路径会按主进程 cwd 解析，等于把落点交给 cwd）。 */
export function assertOpenPathTarget(path: string): string {
  if (typeof path !== "string" || path.length === 0 || path.includes("\u0000") || !isAbsolute(path)) {
    throw new IpcProcessDenied(`拒绝打开路径(必须为绝对路径): ${String(path)}`)
  }
  return path
}

/**
 * ZIP 导入（Windows 分支）的 PowerShell 命令串 —— **常量**，路径只经环境变量传入，
 * 因此 `'` / `;` / 反引号 / `$(…)` 都不可能进入命令串（R-162）。
 * 用 `-LiteralPath` 而非 `-Path`：后者会把 `[` `]` 当通配符。
 */
export const POWERSHELL_EXPAND_ARCHIVE_COMMAND =
  "Expand-Archive -LiteralPath $env:OCTO_IMPORT_ZIP -DestinationPath $env:OCTO_IMPORT_DIR -Force"

export function powershellExpandArchiveEnv(zipPath: string, extractDir: string): Record<string, string> {
  return { OCTO_IMPORT_ZIP: zipPath, OCTO_IMPORT_DIR: extractDir }
}
