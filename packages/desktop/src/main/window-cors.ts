/**
 * R-155 / R-156 (D-SEC-1①): CORS 收紧的纯函数。
 *
 * 改动前 `windows.ts` 的 `onHeadersReceived` **无 URL 过滤**，对该窗口会话内**所有**响应回
 * `Access-Control-Allow-Origin: *` + `Access-Control-Allow-Headers: *`；`local:` 协议响应同样回 `*`。
 * 配合 `webSecurity: false`（R-156 根因），窗口内任何内容都能跨域读任意响应、已认证响应与本地文件。
 *
 * 这里只放可单测的纯逻辑：URL 匹配（与 webRequest 的 match pattern 同语义）、可信渲染进程 origin、
 * 响应头写入。`windows.ts` 负责接线。
 */

const schemeHostPath = /^(\*|https?|wss?):\/\/([^/]+)(\/.*)?$/i

const compiled = new Map<string, RegExp | null>()

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * 把 webRequest 的 match pattern（`<scheme>://<host><path>`）编译成正则。
 * - scheme `*` 覆盖 http/https/ws/wss；
 * - host `*` 匹配任意主机；`*.example.com` 同时匹配 `example.com` 与其子域（与 Chromium 一致）；
 * - path 中的 `*` 匹配任意字符序列。
 * 非法 pattern 返回 null（调用方按「不匹配」处理，Fail Closed）。
 */
export function urlPatternToRegExp(pattern: string): RegExp | null {
  const key = pattern.trim()
  const cached = compiled.get(key)
  if (cached !== undefined) return cached

  const matched = schemeHostPath.exec(key)
  if (!matched) {
    compiled.set(key, null)
    return null
  }

  const [, scheme, host, path = "/"] = matched
  const schemeSource = scheme === "*" ? "(?:https?|wss?)" : escapeRegExp(scheme.toLowerCase())
  const hostSource =
    host === "*"
      ? "[^/]+"
      : host.startsWith("*.")
        ? `(?:[^/]+\\.)?${escapeRegExp(host.slice(2))}`
        : escapeRegExp(host)
  const pathSource = escapeRegExp(path).replace(/\\\*/g, ".*")
  const regex = new RegExp(`^${schemeSource}://${hostSource}${pathSource}$`, "i")
  compiled.set(key, regex)
  return regex
}

/** URL 是否落在鉴权 URL 模式（`webRequestAuthUrlPatterns`）内。 */
export function isAuthUrl(url: string, patterns: readonly string[]) {
  return patterns.some((pattern) => urlPatternToRegExp(pattern)?.test(url) ?? false)
}

/**
 * 应用自身渲染进程的 origin：dev 态为 `ELECTRON_RENDERER_URL` 的 origin，打包态为 `oc://renderer`。
 * 这是唯一被回显 `Access-Control-Allow-Origin` 的 origin（不再回 `*`）。
 */
export function rendererOrigin(rendererProtocol: string, rendererHost: string, devRendererUrl?: string) {
  if (devRendererUrl && URL.canParse(devRendererUrl)) return new URL(devRendererUrl).origin
  return `${rendererProtocol}://${rendererHost}`
}

/**
 * 响应要不要回 CORS 头、回哪个 origin。
 * - 拿不到请求 Origin（Electron 的 `onHeadersReceived` 不带 requestHeaders）时回可信 origin；
 * - 带 Origin 且等于可信 origin 时回显它；
 * - 带 Origin 但不是可信 origin（含沙箱 iframe 的 `null`）时**不回**任何 CORS 头（Fail Closed）。
 */
export function corsOriginFor(requestOrigin: string | undefined | null, trustedOrigin: string) {
  if (requestOrigin === undefined) return trustedOrigin
  if (requestOrigin === trustedOrigin) return trustedOrigin
  return undefined
}

/**
 * `local:` 协议响应要不要带 CORS 头。
 * 与 `applyRendererCors` 不同：这里**拿得到**请求 Origin（`protocol.handle` 的 Request），
 * 因此严格按请求 Origin 判定——没有 Origin 头或不是可信 origin 一律不带（Fail Closed）。
 */
export function localCorsHeaders(requestOrigin: string | null, trustedOrigin: string) {
  if (requestOrigin !== trustedOrigin) return {} as Record<string, string>
  return { "Access-Control-Allow-Origin": trustedOrigin, Vary: "Origin" }
}

function findHeaderKey(headers: Record<string, string | string[]>, name: string) {
  return Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase())
}

function upsert(headers: Record<string, string | string[]>, name: string, value: string | string[]) {
  const key = findHeaderKey(headers, name)
  headers[key ?? name] = value
}

function deleteHeader(headers: Record<string, string | string[]>, name: string) {
  const key = findHeaderKey(headers, name)
  if (key) delete headers[key]
}

function appendVary(headers: Record<string, string | string[]>, value: string) {
  const key = findHeaderKey(headers, "Vary")
  const existing = key ? headers[key] : undefined
  const list = (Array.isArray(existing) ? existing : existing ? [existing] : [])
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter(Boolean)
  if (list.some((item) => item.toLowerCase() === value.toLowerCase())) return
  upsert(headers, "Vary", [...list, value].join(", "))
}

/**
 * 只在鉴权 URL 上、且只对可信 origin 回 CORS 头。
 * 返回 true 表示写了头；false 表示该响应必须**不带**我们注入的 CORS 头。
 */
export function applyRendererCors(
  headers: Record<string, string | string[]>,
  options: { url: string; authUrlPatterns: readonly string[]; trustedOrigin: string; requestOrigin?: string | undefined | null },
) {
  const origin = isAuthUrl(options.url, options.authUrlPatterns)
    ? corsOriginFor(options.requestOrigin, options.trustedOrigin)
    : undefined
  if (!origin) {
    deleteHeader(headers, "Access-Control-Allow-Origin")
    deleteHeader(headers, "Access-Control-Allow-Headers")
    return false
  }
  upsert(headers, "Access-Control-Allow-Origin", origin)
  // 保留宽松的允许头集合：鉴权请求要带 uiplustoken / X-OCTO-AGENT 等自定义头；
  // 作用域已收紧到鉴权 URL + 可信 origin。
  upsert(headers, "Access-Control-Allow-Headers", "*")
  appendVary(headers, "Origin")
  return true
}
