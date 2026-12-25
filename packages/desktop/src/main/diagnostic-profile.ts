import { app } from "electron"
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"

export const diagnosticMode = import.meta.env?.OCTO_DIAGNOSTIC === "1"
export const diagnosticID = "ai.octo.desktop.diagnostics"
export const started = new Date().toISOString()
export const events: { time: string; stage: string; code?: number }[] = []

export function mark(stage: string, code?: number) {
  if (!diagnosticMode) return
  if (events.length >= 128) events.shift()
  events.push({ time: new Date().toISOString(), stage, code })
}

// This module runs before the desktop's login and service modules read their settings.
// Do not read a .env from the working directory or an extracted executable's directory.
if (diagnosticMode) {
  const root = join(app.getPath("appData"), diagnosticID)
  for (const key of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR", "OPENCODE_AUTH_CONTENT"]) {
    delete process.env[key]
  }
  for (const area of ["data", "config", "cache", "state"]) {
    const dir = join(root, area)
    mkdirSync(dir, { recursive: true })
    process.env[`XDG_${area.toUpperCase()}_HOME`] = dir
  }
  process.env.OPENCODE_DB = join(root, "data", "opencode", "diagnostics.db")
  process.env.OCTO_DIAGNOSTICS_DIR = join(root, "diagnostics")
  mark("desktop.start")
  const file = join(root, "octo-debug.env")
  if (existsSync(file)) {
    try {
      if (statSync(file).size > 64 * 1024) throw new Error("configuration too large")
      const config = parseEnv(readFileSync(file, "utf8"))
      const accepted: Record<string, string> = {}
      for (const key of [
        "VITE_OCTO_BASE_URL", "VITE_OCTO_MODELS_API_URL", "OCTO_AUTH_LOGIN_CODE_URL",
        "OCTO_AUTH_LOGIN_STATUS_URL", "OCTO_AUTH_LOGIN_PAGE_URL", "OCTO_AUTH_TOKEN_EXPIRATION_URL",
        "OCTO_AUTH_TOKEN_REFRESH_URL", "OCTO_UPLOAD_ENDPOINT", "OCTO_KB_BASE_URL",
      ]) {
        const value = config[key]?.trim()
        if (!value) continue
        const url = new URL(value)
        if (url.protocol !== "https:" || url.username || url.password) throw new Error("invalid service URL")
        accepted[key] = value
      }
      if (config.VITE_OCTO_LOGIN_REQUIRED === "true") accepted.VITE_OCTO_LOGIN_REQUIRED = "true"
      Object.assign(process.env, accepted)
      mark("config.loaded")
    } catch {
      mark("config.invalid")
      app.whenReady().then(() => {
        void import("electron").then(({ dialog }) => dialog.showErrorBox("Octo 调试版", "octo-debug.env 配置无效，请检查服务地址后重新启动。"))
      })
    }
  }
  if (process.env.VITE_OCTO_MODELS_API_URL) mark("models.configured")
  if (process.env.VITE_OCTO_LOGIN_REQUIRED === "true") mark("login.required")
}
