// Use Octo's Chromium for the shared toolkit checks; no external browser install.
import { BrowserWindow } from "electron"
import type { RenderBrowser } from "./design-system-store"

export function createRenderBrowser(): RenderBrowser {
  const windows = new Set<BrowserWindow>()
  return {
    async newPage(opts) {
      const viewport = (opts as { viewport?: { width: number; height: number } })?.viewport
      const win = new BrowserWindow({ show: false, width: viewport?.width ?? 800, height: viewport?.height ?? 600, webPreferences: { offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true } })
      windows.add(win)
      return {
        async setContent(html) { await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`) },
        evaluate: <T>(fn: () => T) => win.webContents.executeJavaScript(`(${fn.toString()})()`) as Promise<T>,
        async close() { if (!win.isDestroyed()) win.destroy(); windows.delete(win) },
      }
    },
    async close() { for (const win of windows) if (!win.isDestroyed()) win.destroy(); windows.clear() },
  }
}
