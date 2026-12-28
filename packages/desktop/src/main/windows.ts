import log from "electron-log/main.js"
import windowState from "electron-window-state"
import { app, BrowserWindow, net, nativeImage, nativeTheme, protocol, shell } from "electron"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readFile } from "node:fs/promises"
import { createReadStream, existsSync, statSync } from "node:fs"
import {
  injectSandboxShim,
  injectEditBridgeStyle,
  injectEditBridge,
  injectInspectStyleBridge,
  injectPickerBridge,
  injectCommentBridge,
  injectAssessmentBridge,
  injectResourceCollectorBridge,
  injectSnapshotBridge,
  injectCustomBridge,
  injectModelEditBridge,
  decodeHtmlBytes,
} from "@opencode-ai/core/bridge-scripts"
import { annotateElementsWithIds } from "./bridge-scripts/annotate-node"
import { extractSubtypeFromFilename } from "@opencode-ai/core/subtype-extractor"
import { getBridgeConfigForSubtype } from "./bridge-config"
import { getCustomBridge } from "./custom-bridge-registry"
import type { TitlebarTheme } from "../preload/types"
import { isApiPath, mockEnabled, handleMockApi } from "./mock"
import { CHANNEL } from "./constants"
import { dockIcons } from "./dock-icons"
import { insightDebugLog } from "./logging"
import { rendererMediaResponse } from "./renderer-media"

const root = dirname(fileURLToPath(import.meta.url))
const rendererRoot = join(root, "../renderer")
const rendererProtocol = "oc"
const rendererHost = "renderer"
const clipboardWritePermission = "clipboard-sanitized-write"
const rendererAllowedPermissions = new Set([clipboardWritePermission])

// media 仅放行音频采集(语音听写),不放开摄像头;Fail Closed:显式 audio 才允许
// request handler 带 mediaTypes(数组):要求全部为 audio;
// check handler 带 mediaType(单值,可能为 unknown):同样仅显式 audio 放行,未知类型一律拒绝
const isAllowedRendererPermission = (permission: string, details: unknown) => {
  if (rendererAllowedPermissions.has(permission)) return true
  if (permission !== "media") return false
  const media = details as { mediaTypes?: Array<"audio" | "video"> | null; mediaType?: "audio" | "video" | "unknown" }
  if (Array.isArray(media.mediaTypes)) return media.mediaTypes.length > 0 && media.mediaTypes.every((type) => type === "audio")
  return media.mediaType === "audio"
}
const apiBaseUrl = import.meta.env.VITE_OCTO_BASE_URL || process.env.VITE_OCTO_BASE_URL || "https://octo.hdesign.huawei.com"
const webRequestAuthUrlPatterns = getWebRequestAuthUrlPatterns()
// CCAE 资产页以同应用 iframe 嵌入;目标站点返回 CSP frame-ancestors 'none',
// 会阻止 Electron 将其渲染在 frame 中。仅对该来源的子框架响应剥离限制头。
// 该站点还依赖 Cookie 判断登录态,但跨站 iframe 下 SameSite 限制会导致 Cookie
// 无法回传,这里集中做 Cookie 桥接(见 captureCcaeResponseCookies / buildCcaeCookieHeader)。
const ccaeAssetsOrigin = "https://0tltlllo45.execute-api.us-east-2.amazonaws.com"
const ccaeAssetsCookies = new Map<string, string>()

protocol.registerSchemesAsPrivileged([
  {
    scheme: rendererProtocol,
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
  {
    scheme: "local",
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])

let backgroundColor: string | undefined
const titlebarThemes = new WeakMap<BrowserWindow, Partial<TitlebarTheme>>()
const titlebarHeight = 40
const titlebarOverlayHidden = new WeakSet<BrowserWindow>()

export function setBackgroundColor(color: string) {
  backgroundColor = color
}

export function getBackgroundColor(): string | undefined {
  return backgroundColor
}

// dev 与打包态都指向"已提交进 git 的渠道图标目录"：打包态由 electron-builder
// extraResources 把 icons/<channel>/ 落到 Contents/Resources/icons;dev 态直接读源码树。
// 不再依赖 gitignore 的生成目录 resources/icons。
function iconsDir() {
  return app.isPackaged ? join(process.resourcesPath, "icons") : join(root, `../../icons/${CHANNEL}`)
}

function iconPath() {
  const ext = process.platform === "win32" ? "ico" : "png"
  return join(iconsDir(), `icon.${ext}`)
}

function tone() {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light"
}

function overlay(theme: Partial<TitlebarTheme> = {}, zoom = 1) {
  const mode = theme.mode ?? tone()
  return {
    color: "#00000000",
    symbolColor: mode === "dark" ? "white" : "black",
    height: Math.max(titlebarHeight, Math.round(titlebarHeight * zoom)),
  }
}

export function setTitlebar(win: BrowserWindow, theme: Partial<TitlebarTheme> = {}) {
  titlebarThemes.set(win, theme)
  updateTitlebar(win)
}

export function updateTitlebar(win: BrowserWindow) {
  if (process.platform !== "win32") return
  const o = overlay(titlebarThemes.get(win), win.webContents.getZoomFactor())
  win.setTitleBarOverlay(titlebarOverlayHidden.has(win) ? { ...o, height: 0 } : o)
}

export function setTitlebarOverlayHidden(win: BrowserWindow, hidden: boolean) {
  if (hidden) {
    titlebarOverlayHidden.add(win)
  } else {
    titlebarOverlayHidden.delete(win)
  }
  updateTitlebar(win)
}

// 系统外观切换后 Dock 进程会异步用 bundle 的 icon.icns 回写图标,单次 setIcon 可能被覆盖
// (回写时机随 macOS 版本差异大)。切换后按梯度多次重设,保证最终生效。
const dockIconReapplyDelaysMs = [0, 300, 1000, 2500, 5000, 8000]
let dockIconTimers: ReturnType<typeof setTimeout>[] = []

export function setDockIcon() {
  if (process.platform !== "darwin") return
  dockIconTimers.forEach(clearTimeout)
  dockIconTimers = []
  const apply = () => {
    const dark = nativeTheme.shouldUseDarkColors
    const variantPath = join(iconsDir(), `dock-${dark ? "dark" : "light"}.png`)
    const candidates = [
      nativeImage.createFromPath(variantPath),
      nativeImage.createFromDataURL(dark ? dockIcons.dark : dockIcons.light),
      nativeImage.createFromPath(join(iconsDir(), "dock.png")),
    ]
    const icon = candidates.find((image) => !image.isEmpty()) ?? candidates[2]
    const info = { dark, variantPath, empty: icon.isEmpty(), hasDock: !!app.dock, iconsDir: iconsDir(), packaged: app.isPackaged }
    console.log("[dock] setDockIcon", JSON.stringify(info))
    log.info("[dock] setDockIcon", info)
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }
  dockIconTimers = dockIconReapplyDelaysMs.map((ms) => setTimeout(apply, ms))
}

export function createMainWindow() {
  const state = windowState({
    defaultWidth: 1280,
    defaultHeight: 800,
  })

  const mode = tone()
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 600,
    minHeight: 576,
    show: false,
    title: "Octo Agent",
    icon: iconPath(),
    backgroundColor,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: { x: 12, y: 14 },
        }
      : {}),
    ...(process.platform === "win32"
      ? {
          frame: false,
          titleBarStyle: "hidden" as const,
          titleBarOverlay: overlay({ mode }),
        }
      : {}),
    webPreferences: {
      preload: join(root, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      webSecurity: false
    },
  })

  allowClipboardWrite(win)

  // 任何 target="_blank" / window.open 都强制走系统默认浏览器。
  // 不拦截会创建一个新的 BrowserWindow，渲染进程协议不匹配外部 URL，
  // 用户点击 /insight webfetch 这种外部链接时会让整个应用卡死/崩溃。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: "deny" }
  })

  const requestUrlPatterns = [...webRequestAuthUrlPatterns, `${ccaeAssetsOrigin}/*`]
  win.webContents.session.webRequest.onBeforeSendHeaders({ urls: requestUrlPatterns }, (details, callback) => {
    const requestHeaders = details.requestHeaders
    if (isCcaeAssetsUrl(details.url)) {
      void buildCcaeCookieHeader(win).then(
        (cookie) => {
          if (cookie) upsertKeyValue(requestHeaders, "Cookie", cookie)
          callback({ requestHeaders })
        },
        () => callback({ requestHeaders }),
      )
      return
    }
    upsertKeyValue(requestHeaders, "Access-Control-Allow-Origin", ["*"])
    if (details.webContentsId !== win.webContents.id || !shouldInjectWebRequestAuth(details.resourceType)) {
      callback({ requestHeaders })
      return
    }
    upsertKeyValue(requestHeaders, "X-OCTO-AGENT", "1")
    void localStorageAuth(win).then(
      (auth) => {
        if (auth.uiplusToken) {
          upsertKeyValue(requestHeaders, "uiplustoken", auth.uiplusToken)
        } else {
          deleteKey(requestHeaders, "uiplustoken")
        }
        if (auth.uiplusCookie) {
          upsertKeyValue(requestHeaders, "Cookie", auth.uiplusCookie)
        } else {
          deleteKey(requestHeaders, "Cookie")
        }
        callback({ requestHeaders })
      },
      () => callback({ requestHeaders }),
    )
  })

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = details.responseHeaders ?? {}
    if (details.webContentsId === win.webContents.id && shouldInjectWebRequestAuth(details.resourceType)) {
      void writeLocalStorageAuth(win, responseAuth(responseHeaders)).then(undefined, () => {})
    }
    if (isCcaeAssetsUrl(details.url)) {
      captureCcaeResponseCookies(win, responseHeaders)
      rewriteCcaeSetCookieHeaders(responseHeaders)
    }
    if (details.resourceType === "subFrame" && isCcaeAssetsUrl(details.url)) {
      deleteKey(responseHeaders, "content-security-policy")
      deleteKey(responseHeaders, "x-frame-options")
    }
    upsertKeyValue(responseHeaders, "Access-Control-Allow-Origin", ["*"])
    upsertKeyValue(responseHeaders, "Access-Control-Allow-Headers", ["*"])
    // 本机 ICT Design Hub 以 iframe 嵌入主界面时可能触发 Private Network Access 预检。
    upsertKeyValue(responseHeaders, "Access-Control-Allow-Private-Network", ["true"])
    callback({ responseHeaders })
  })

  state.manage(win)
  loadWindow(win, "index.html")
  wireZoom(win)

  win.once("ready-to-show", () => {
    win.show()
  })

  win.webContents.on("before-input-event", (_event, input) => {
    if (input.key === "F12" && input.type === "keyDown") {
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools()
      } else {
        win.webContents.openDevTools()
      }
    }
  })

  // SPEC-INS-011 阶段3:把 renderer console 全量转发到 electron-log 文件(userData/logs,5MB 滚动),
  // 作"绝对不漏"兜底——偶现/崩溃前/结构化没捕获到的日志也落盘。level: 0=verbose 1=info 2=warning 3=error
  win.webContents.on("console-message", (_event, level: number, message: string) => {
    const fn = level >= 3 ? insightDebugLog.error : level === 2 ? insightDebugLog.warn : insightDebugLog.info
    fn(`[renderer] ${message}`)
  })

  return win
}

export function createLoadingWindow() {
  const mode = tone()
  const win = new BrowserWindow({
    width: 640,
    height: 480,
    resizable: false,
    center: true,
    show: true,
    icon: iconPath(),
    backgroundColor,
    ...(process.platform === "darwin" ? { titleBarStyle: "hidden" as const } : {}),
    ...(process.platform === "win32"
      ? {
          frame: false,
          titleBarStyle: "hidden" as const,
          titleBarOverlay: overlay({ mode }),
        }
      : {}),
    webPreferences: {
      preload: join(root, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      webSecurity: false
    },
  })

  allowClipboardWrite(win)

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: "deny" }
  })

  loadWindow(win, "loading.html")

  return win
}

export function registerRendererProtocol() {
  if (protocol.isProtocolHandled(rendererProtocol)) return

  protocol.handle(rendererProtocol, async (request) => {
    const url = new URL(request.url)
    if (url.host !== rendererHost) {
      return new Response("Not found", { status: 404 })
    }

    if (isApiPath(url.pathname)) {
      if (mockEnabled()) {
        const mockResponse = handleMockApi(url.pathname, url.search)
        if (mockResponse) return mockResponse
      }
      // baseUrl 从 VITE_OCTO_BASE_URL 读取, 支持内网 beta/prod 不同域名; 原硬编码只指向公网默认域名
      const realUrl = `${apiBaseUrl}${url.pathname}${url.search}`
      return net.fetch(realUrl, {
        method: request.method,
        headers: Object.fromEntries(request.headers.entries()),
      })
    }

    const file = resolve(rendererRoot, `.${decodeURIComponent(url.pathname)}`)
    const rel = relative(rendererRoot, file)
    if (rel.startsWith("..") || isAbsolute(rel)) {
      return new Response("Not found", { status: 404 })
    }

    // 静态媒体显式处理 Range，避免转为 file:// 时丢失播放器的分段请求。
    return (await rendererMediaResponse(request, file)) ?? net.fetch(pathToFileURL(file).toString())
  })
}

// 解析 HTTP Range 请求头:支持 "bytes=0-1023"、"bytes=0-"、"bytes=-1023"(后缀)。
// 返回 null 表示不是合法 Range 请求,调用方按普通 200 处理。
// 参考 RFC 7233 §2.1。
function parseRangeHeader(range: string | null, totalSize: number): { start: number; end: number } | null {
  if (!range || !range.startsWith("bytes=")) return null
  const spec = range.slice(6).trim()
  if (!spec) return null
  const dashIdx = spec.indexOf("-")
  if (dashIdx === -1) return null
  const startStr = spec.slice(0, dashIdx)
  const endStr = spec.slice(dashIdx + 1)

  let start: number
  let end: number
  if (startStr === "") {
    // 后缀范围 "bytes=-N":取最后 N 字节
    const suffixLen = parseInt(endStr, 10)
    if (Number.isNaN(suffixLen) || suffixLen <= 0) return null
    start = Math.max(0, totalSize - suffixLen)
    end = totalSize - 1
  } else {
    start = parseInt(startStr, 10)
    end = endStr === "" ? totalSize - 1 : parseInt(endStr, 10)
    if (Number.isNaN(start) || Number.isNaN(end)) return null
    if (start < 0 || end < 0 || start > end || end >= totalSize) return null
  }
  return { start, end }
}

// Windows 上新落盘文件可能被杀软实时扫描短暂持有(existsSync 通过但 open 返回
// EPERM/EBUSY),或撞上写端句柄释放的尾巴;对这类瞬时错误做短退避重试,
// 持续性拒绝(ACL)重试同样次数后原样抛出。
const TRANSIENT_FS_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"])

async function readFileWithRetry(path: string, attempts = 3, baseDelayMs = 150): Promise<Buffer> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await readFile(path)
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException).code
      if (!code || !TRANSIENT_FS_ERRORS.has(code)) throw err
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, baseDelayMs * (i + 1)))
    }
  }
  throw lastErr
}

export function registerLocalProtocol() {
  if (protocol.isProtocolHandled("local")) return

  protocol.handle("local", async (request) => {
    const url = new URL(request.url)
    const host = url.host
    const pathname = decodeURIComponent(url.pathname)

    let filePath = pathname
    if (host && /^[A-Za-z]$/.test(host)) {
      // Windows: C:/Users/... → C:\Users\...
      filePath = `${host}:${pathname}`
    } else if (host) {
      // MacOS/Linux: local://Users/... → /Users/...
      filePath = `/${host}${pathname}`
    }

    if (!filePath || filePath.includes("..")) {
      return new Response("Invalid path", { status: 400 })
    }

    let absolutePath: string
    if (process.platform === "win32") {
      absolutePath = filePath.replace(/^[\/\\]+/, "").replace(/\//g, "\\")
    } else {
      // MacOS/Linux: normalize multiple leading slashes to single /
      absolutePath = filePath.replace(/^\/+/, "/")
    }

    if (!existsSync(absolutePath)) {
      return new Response("File not found", { status: 404 })
    }

    const ext = absolutePath.toLowerCase().split(".").pop()
    const mimeTypes: Record<string, string> = {
      html: "text/html",
      htm: "text/html",
      css: "text/css",
      js: "application/javascript",
      json: "application/json",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      svg: "image/svg+xml",
      ico: "image/x-icon",
      woff: "font/woff",
      woff2: "font/woff2",
      ttf: "font/ttf",
      eot: "application/vnd.ms-fontobject",
      pdf: "application/pdf",
      mp4: "video/mp4",
      webm: "video/webm",
      mp3: "audio/mpeg",
      wav: "audio/wav",
    }
    const mimeType = mimeTypes[ext || ""] || "application/octet-stream"

    try {
      // HTML 需读内容做 bridge 注入;其余文件走 net.fetch 流式(pathToFileURL → ReadableStream body),
      // 避免 readFile 整份读 2.5GB OOM 主进程。渲染端 fetch('local://...').blob() 拿真字节 Blob,
      // postMessage 结构化克隆只传 blob 引用不拷字节,iframe 拿到 size=2.5GB 的真 File。
      if (mimeType === "text/html" || mimeType === "text/htm") {
        const content = await readFileWithRetry(absolutePath)
        let htmlStr = decodeHtmlBytes(content)

        const filename = absolutePath.split(/[/\\]/).pop() || ''
        const subtype = extractSubtypeFromFilename(filename)
        const bridgeConfig = getBridgeConfigForSubtype(subtype)

        if (bridgeConfig.injectSandbox) {
          htmlStr = injectSandboxShim(htmlStr)
        }
        
        if (bridgeConfig.injectAnnotate) {
          htmlStr = annotateElementsWithIds(htmlStr)
        }

        if (bridgeConfig.injectPicker) {
          htmlStr = injectPickerBridge(htmlStr)
        }

        if (bridgeConfig.injectInspect) {
          htmlStr = injectInspectStyleBridge(htmlStr)
        }

        if (bridgeConfig.injectEdit) {
          htmlStr = injectEditBridgeStyle(htmlStr)
          htmlStr = injectEditBridge(htmlStr)
        }

        if (bridgeConfig.injectModelEdit) {
          htmlStr = injectModelEditBridge(htmlStr)
        }

        if (bridgeConfig.injectComment) {
          htmlStr = injectCommentBridge(htmlStr)
        }

        // 评估 pins bridge:无数据时完全惰性(仅 message 监听),不经 subtype 配置门控
        htmlStr = injectAssessmentBridge(htmlStr)

        if (bridgeConfig.injectSnapshot) {
          htmlStr = injectSnapshotBridge(htmlStr)
        }

        if (bridgeConfig.injectResourceCollector) {
          htmlStr = injectResourceCollectorBridge(htmlStr)
        }

        for (const bridgeId of bridgeConfig.customBridges) {
          const customBridge = getCustomBridge(bridgeId)
          if (customBridge) {
            htmlStr = injectCustomBridge(htmlStr, customBridge.script, {
              style: customBridge.style,
              position: customBridge.position
            })
          } else {
            console.warn(`[LocalProtocol] Custom bridge "${bridgeId}" not found`)
          }
        }

        return new Response(new TextEncoder().encode(htmlStr), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        })
      }

      // 媒体(<video>/<audio>)播放需要 Range 支持:Chromium 媒体管道会发
      // Range: bytes=start-end,服务器必须返回 206 + Content-Range/Content-Length/Accept-Ranges。
      // file:// 经 net.fetch 透传不带这些头,mp4/webm/mp3 无法播放(也无法 seek)。
      // 这里手动解析 Range + createReadStream 读字节范围,大文件不爆内存。
      const stat = statSync(absolutePath)
      const range = parseRangeHeader(request.headers.get("Range"), stat.size)

      if (range) {
        const stream = createReadStream(absolutePath, { start: range.start, end: range.end })
        return new Response(stream as unknown as BodyInit, {
          status: 206,
          headers: {
            "Content-Type": mimeType,
            "Content-Length": String(range.end - range.start + 1),
            "Content-Range": `bytes ${range.start}-${range.end}/${stat.size}`,
            "Accept-Ranges": "bytes",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        })
      }

      const upstream = await net.fetch(pathToFileURL(absolutePath).toString())
      // 不透传 upstream.status:file:// 在某些 opaque 场景返回 status:0,
      // new Response(body, { status: 0 }) 会抛 TypeError(status 必须 200–599)。
      // 省略 status(默认 200),与原 readFile 路径行为一致。
      // 加 Content-Length/Accept-Ranges 让客户端知道可以发 Range 请求(媒体 / 大文件流式)。
      return new Response(upstream.body, {
        headers: {
          "Content-Type": mimeType,
          "Content-Length": String(stat.size),
          "Accept-Ranges": "bytes",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        },
      })
    } catch (err) {
      console.error(`[LocalProtocol] read failed: ${absolutePath}`, err)
      return new Response(`Read error: ${err}`, { status: 500 })
    }
  })
}

function loadWindow(win: BrowserWindow, html: string) {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    const url = new URL(html, devUrl)
    void win.loadURL(url.toString())
    return
  }

  void win.loadURL(`${rendererProtocol}://${rendererHost}/${html}`)
}

function allowClipboardWrite(win: BrowserWindow) {
  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      isAllowedRendererPermission(permission, details) &&
        isTrustedRendererUrl(details.requestingUrl) &&
        webContents.id === win.webContents.id,
    )
  })
  win.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (!isAllowedRendererPermission(permission, details)) return false
    if (webContents && webContents.id !== win.webContents.id) return false
    return isTrustedRendererUrl(details.requestingUrl) || isTrustedRendererUrl(requestingOrigin)
  })
}

function isTrustedRendererUrl(value?: string) {
  if (!value || !URL.canParse(value)) return false
  const url = new URL(value)
  if (url.protocol === `${rendererProtocol}:` && url.host === rendererHost) return true
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!devUrl || !URL.canParse(devUrl)) return false
  return url.origin === new URL(devUrl).origin
}

function wireZoom(win: BrowserWindow) {
  win.webContents.setZoomFactor(1)
  win.webContents.on("zoom-changed", () => {
    win.webContents.setZoomFactor(1)
    updateTitlebar(win)
  })
}

function getWebRequestAuthUrlPatterns() {
  const configured = String(process.env.OCTO_AUTH_INJECT_URLS || import.meta.env.VITE_OCTO_AUTH_INJECT_URLS || "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  if (configured.length > 0) return configured
  if (!URL.canParse(apiBaseUrl)) return ["http://*/*", "https://*/*"]
  return [`http://*.${new URL(apiBaseUrl).host.split('.').slice(1).join('.')}/*`, `https://*.${new URL(apiBaseUrl).host.split('.').slice(1).join('.')}/*`]
}

function shouldInjectWebRequestAuth(resourceType: string) {
  return resourceType === "xhr" || resourceType === "other" || resourceType === "webSocket"
}

function isCcaeAssetsUrl(value: string) {
  return URL.canParse(value) && new URL(value).origin === ccaeAssetsOrigin
}

function captureCcaeResponseCookies(win: BrowserWindow, headers: Record<string, string | string[]>) {
  for (const raw of headerValues(headers, "set-cookie")) {
    const pair = raw.split(";")[0]?.trim()
    const separator = pair?.indexOf("=") ?? -1
    if (!pair || separator <= 0) continue
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1).trim()
    const maxAgeMatch = /(?:^|;)\s*max-age\s*=\s*(-?\d+)/i.exec(raw)
    if (maxAgeMatch && Number(maxAgeMatch[1]) <= 0) {
      ccaeAssetsCookies.delete(name)
      void win.webContents.session.cookies.remove(`${ccaeAssetsOrigin}/`, name)
      continue
    }
    ccaeAssetsCookies.set(name, value)
    const expiresMatch = /(?:^|;)\s*expires\s*=\s*([^;]+)/i.exec(raw)
    const expirationDate = maxAgeMatch
      ? Date.now() / 1000 + Number(maxAgeMatch[1])
      : expiresMatch
        ? Date.parse(expiresMatch[1]) / 1000
        : undefined
    void win.webContents.session.cookies.set({
      url: `${ccaeAssetsOrigin}/`,
      name,
      value,
      path: "/",
      secure: true,
      httpOnly: /\bhttponly\b/i.test(raw),
      sameSite: "no_restriction",
      ...(expirationDate && Number.isFinite(expirationDate) ? { expirationDate } : {}),
    })
  }
}

function rewriteCcaeSetCookieHeaders(headers: Record<string, string | string[]>) {
  const key = Object.keys(headers).find((item) => item.toLowerCase() === "set-cookie")
  if (!key) return
  const values = Array.isArray(headers[key]) ? headers[key] : [headers[key]]
  headers[key] = values.map((raw) => {
    const withoutSameSite = raw.replace(/;\s*sameSite\s*=[^;]*/gi, "")
    const withSameSite = `${withoutSameSite}; SameSite=None`
    return /;\s*secure\b/i.test(withSameSite) ? withSameSite : `${withSameSite}; Secure`
  })
}

async function buildCcaeCookieHeader(win: BrowserWindow) {
  const stored = await win.webContents.session.cookies.get({ url: `${ccaeAssetsOrigin}/` })
  const merged = new Map(stored.map((cookie) => [cookie.name, cookie.value] as const))
  ccaeAssetsCookies.forEach((value, name) => merged.set(name, value))
  return Array.from(merged, ([name, value]) => `${name}=${value}`).join("; ")
}

export async function localStorageAuth(win: BrowserWindow) {
  const value = await win.webContents.executeJavaScript(
    `({
      uiplusToken: localStorage.getItem("uiplusToken"),
      uiplusCookie: localStorage.getItem("uiplusCookie"),
    })`,
    true,
  )
  if (!isLocalStorageAuth(value)) return { uiplusToken: null, uiplusCookie: null }
  return {
    uiplusToken: value.uiplusToken?.trim() || null,
    uiplusCookie: value.uiplusCookie?.trim() || null,
  }
}

function isLocalStorageAuth(value: unknown): value is { uiplusToken?: string | null; uiplusCookie?: string | null } {
  if (!value || typeof value !== "object") return false
  const auth = value as Record<string, unknown>
  return (
    (typeof auth.uiplusToken === "string" || auth.uiplusToken === null || auth.uiplusToken === undefined) &&
    (typeof auth.uiplusCookie === "string" || auth.uiplusCookie === null || auth.uiplusCookie === undefined)
  )
}

function responseAuth(headers: Record<string, string | string[]>) {
  return {
    uiplusToken: firstHeaderValue(headers, "uiplusToken")?.trim() || null,
    uiplusCookie: cookieHeaderValue(headers, "set-cookie"),
  }
}

async function writeLocalStorageAuth(win: BrowserWindow, auth: { uiplusToken: string | null; uiplusCookie: string | null }) {
  if (!auth.uiplusToken && !auth.uiplusCookie) return
  await win.webContents.executeJavaScript(
    `{
      ${auth.uiplusToken ? `localStorage.setItem("uiplusToken", ${JSON.stringify(auth.uiplusToken)});` : ""}
      ${(auth.uiplusCookie && auth.uiplusCookie.indexOf("ucd.designcloud") !== -1) ? `localStorage.setItem("uiplusCookie", ${JSON.stringify(auth.uiplusCookie)});` : ""}
    }`,
    true,
  )
}

function firstHeaderValue(headers: Record<string, string | string[]>, name: string) {
  return headerValues(headers, name)[0] ?? null
}

function cookieHeaderValue(headers: Record<string, string | string[]>, name: string) {
  return headerValues(headers, name)
    .flatMap((item) => item.split(/,(?=\s*[^;,\s]+=)/))
    .map((item) => item.split(";")[0]?.trim())
    .filter((item) => item)
    .join("; ")
}

function headerValues(headers: Record<string, string | string[]>, name: string) {
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase())
  if (!key) return []
  return (Array.isArray(headers[key]) ? headers[key] : [headers[key]])
    .flatMap((item) => expandHeaderValue(item))
}

function expandHeaderValue(value: string) {
  const trimmed = value.trim()
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [value]
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!Array.isArray(parsed)) return [value]
    return parsed.filter((item): item is string => typeof item === "string")
  } catch {
    return [value]
  }
}

function upsertKeyValue(obj: Record<string, any>, keyToChange: string, value: any) {
  const keyToChangeLower = keyToChange.toLowerCase()
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === keyToChangeLower) {
      // Reassign old key
      obj[key] = value
      // Done
      return
    }
  }
  // Insert at end instead
  obj[keyToChange] = value
}

function deleteKey(obj: Record<string, any>, keyToDelete: string) {
  const keyToDeleteLower = keyToDelete.toLowerCase()
  Object.keys(obj)
    .filter((key) => key.toLowerCase() === keyToDeleteLower)
    .forEach((key) => delete obj[key])
}
