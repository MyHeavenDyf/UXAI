import { execFile, execFileSync } from "node:child_process"
import { access, readFile, readdir } from "node:fs/promises"
import { dirname, extname, join } from "node:path"
import util from "node:util"

const execFilePromise = util.promisify(execFile)

const exists = (path: string) =>
  access(path)
    .then(() => true)
    .catch(() => false)

export function checkAppExists(appName: string) {
  if (process.platform === "win32") return true
  if (process.platform === "linux") return true
  return checkMacosApp(appName)
}

export function resolveAppPath(appName: string) {
  if (process.platform !== "win32") return appName
  return resolveWindowsAppPath(appName)
}

/**
 * D-SEC-5①（R-160）：`wslPath` 去掉 shell 插值。
 *
 * 原实现对 `~/…` 拼 `wslpath -u "$HOME<suffix>"` 再交给 `wsl -e sh -lc`，只转义了 `"`，
 * `$()` / 反引号 / `;` / `|` / `&&` 全部未转义 → 渲染进程可控的 Windows+WSL 命令注入。
 * 现在：**用户输入只作为 `wslpath` 的单个 argv 元素**（数组形式、不经 shell），
 * `~` 展开在 JS 里用主进程单独取到的 `$HOME` 拼接（那条 `sh -lc` 的命令串是**常量**、不含用户输入）。
 *
 * ⚠️ 本机无 Windows+WSL：实机行为**未验证**，仅有参数构造的单测证据（apps.test.ts）。
 */
export function wslpathArgs(path: string, mode: "windows" | "linux" | null, home: string | null): string[] {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error(`WSL_PATH_REJECTED: ${String(path)}`)
  }
  // 以 - 开头会被 wslpath 当成开关（等价于参数注入），直接拒绝。
  if (path.startsWith("-")) {
    throw new Error(`WSL_PATH_REJECTED: ${path}`)
  }
  const flag = mode === "windows" ? "-w" : "-u"
  if (!path.startsWith("~")) return ["-e", "wslpath", flag, path]
  if (!home) {
    throw new Error(`WSL_PATH_REJECTED: 无法解析 WSL $HOME: ${path}`)
  }
  return ["-e", "wslpath", flag, home + path.slice(1)]
}

/** WSL 内的 `$HOME`；命令串是常量，不含任何用户输入。 */
function wslHome(): string {
  return execFileSync("wsl", ["-e", "sh", "-lc", 'printf %s "$HOME"']).toString().trim()
}

export function wslPath(path: string, mode: "windows" | "linux" | null): string {
  if (process.platform !== "win32") return path

  try {
    const output = execFileSync("wsl", wslpathArgs(path, mode, path.startsWith("~") ? wslHome() : null))
    return output.toString().trim()
  } catch (error) {
    throw new Error(`Failed to run wslpath: ${String(error)}`, { cause: error })
  }
}

async function checkMacosApp(appName: string) {
  const locations = [`/Applications/${appName}.app`, `/System/Applications/${appName}.app`]

  const home = process.env.HOME
  if (home) locations.push(`${home}/Applications/${appName}.app`)

  for (const location of locations) {
    if (await exists(location)) return true
  }

  return execFilePromise("which", [appName])
    .then(() => true)
    .catch(() => false)
}

async function resolveWindowsAppPath(appName: string): Promise<string | null> {
  let output: string
  try {
    output = execFilePromise("where", [appName]).toString()
  } catch {
    return null
  }

  const paths = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const hasExt = (path: string, ext: string) => extname(path).toLowerCase() === `.${ext}`

  const exe = paths.find((path) => hasExt(path, "exe"))
  if (exe) return exe

  const resolveCmd = async (path: string) => {
    const content = await readFile(path, "utf8")
    for (const token of content.split('"').map((value: string) => value.trim())) {
      const lower = token.toLowerCase()
      if (!lower.includes(".exe")) continue

      const index = lower.indexOf("%~dp0")
      if (index >= 0) {
        const base = dirname(path)
        const suffix = token.slice(index + 5)
        const resolved = suffix
          .replace(/\//g, "\\")
          .split("\\")
          .filter((part: string) => part && part !== ".")
          .reduce((current: string, part: string) => {
            if (part === "..") return dirname(current)
            return join(current, part)
          }, base)

        if (await exists(resolved)) return resolved
      }

      if (await exists(token)) return token
    }

    return null
  }

  for (const path of paths) {
    if (hasExt(path, "cmd") || hasExt(path, "bat")) {
      const resolved = await resolveCmd(path)
      if (resolved) return resolved
    }

    if (!extname(path)) {
      const cmd = `${path}.cmd`
      if (await exists(cmd)) {
        const resolved = await resolveCmd(cmd)
        if (resolved) return resolved
      }

      const bat = `${path}.bat`
      if (await exists(bat)) {
        const resolved = await resolveCmd(bat)
        if (resolved) return resolved
      }
    }
  }

  const key = appName
    .split("")
    .filter((value: string) => /[a-z0-9]/i.test(value))
    .map((value: string) => value.toLowerCase())
    .join("")

  if (key) {
    for (const path of paths) {
      const dirs = [dirname(path), dirname(dirname(path)), dirname(dirname(dirname(path)))]
      for (const dir of dirs) {
        try {
          for (const entry of await readdir(dir)) {
            const candidate = join(dir, entry)
            if (!hasExt(candidate, "exe")) continue
            const stem = entry.replace(/\.exe$/i, "")
            const name = stem
              .split("")
              .filter((value: string) => /[a-z0-9]/i.test(value))
              .map((value: string) => value.toLowerCase())
              .join("")
            if (name.includes(key) || key.includes(name)) return candidate
          }
        } catch {
          continue
        }
      }
    }
  }

  return paths[0] ?? null
}
