import { BrowserWindow, net, shell } from "electron"
// jk-j60099994-replace-with-c60096688-desktop-auth-login-1-start
// jk-j60099994-replace-with-c60096688-desktop-auth-login-1-end

export type LoginUserInfo = {
  uid: string | number
  [key: string]: unknown
}

export type StartLoginResult = {
  loginCode: string
  loginUrl: string
}

const loginRequired = import.meta.env.VITE_OCTO_LOGIN_REQUIRED === "true"
const authUrls = {
  loginCode: import.meta.env.OCTO_AUTH_LOGIN_CODE_URL,
  loginStatus: import.meta.env.OCTO_AUTH_LOGIN_STATUS_URL,
  loginPage: import.meta.env.OCTO_AUTH_LOGIN_PAGE_URL,
  tokenExpiration: import.meta.env.OCTO_AUTH_TOKEN_EXPIRATION_URL,
  tokenRefresh: import.meta.env.OCTO_AUTH_TOKEN_REFRESH_URL,
}
const pollingInterval = 2_000
const loginTimeout = 5 * 60 * 1_000
const tokenExpirationInterval = 10_000
const tokenRefreshInterval = 4 * 60 * 60 * 1_000

let pollingTimer: NodeJS.Timeout | undefined
let tokenExpirationTimer: NodeJS.Timeout | undefined
let tokenRefreshTimer: NodeJS.Timeout | undefined
let currentLoginCode: string | undefined
let loginAttempt = 0
let currentUiplusToken: string | undefined
let currentMainWindow: BrowserWindow | undefined
let checkingToken = false
let authGeneration = 0
let startupCheckSequence = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function authUrl(name: keyof typeof authUrls) {
  const value = authUrls[name]?.trim()
  if (!value || !URL.canParse(value)) throw new Error(`登录服务配置无效：${name}`)
  return value
}

function authConfigurationError() {
  const invalid = Object.entries(authUrls).find(([, value]) => !value?.trim() || !URL.canParse(value))
  if (!invalid) return
  return `登录服务配置缺失或无效：${invalid[0]}`
}

function responseCode(value: unknown) {
  if (!isRecord(value)) return
  return typeof value.errorCode === "number" ? value.errorCode : undefined
}

function responseMessage(value: unknown) {
  if (!isRecord(value)) return
  return typeof value.errorMessage === "string" ? value.errorMessage : undefined
}

function cookieValue(value: string | null) {
  if (!value) return ""
  return value
    .split(/,(?=\s*[^;,\s]+=)/)
    .map((item) => item.split(";")[0]?.trim())
    .filter((item): item is string => !!item)
    .join("; ")
}

async function getLoginCode() {
  const response = await net.fetch(authUrl("loginCode"), { headers: { accept: "application/json" } })
  if (!response.ok) throw new Error(`获取登录凭证失败（${response.status}）`)
  const result = await response.json() as unknown
  if (!isRecord(result) || typeof result.content !== "string" || !result.content) {
    throw new Error("获取登录凭证失败：接口未返回 loginCode")
  }
  return result.content
}

async function checkLoginStatus(loginCode: string) {
  const url = new URL(authUrl("loginStatus"))
  url.searchParams.set("loginCode", loginCode)
  const response = await net.fetch(url.href, {
    headers: { accept: "application/json" },
  })
  if (!response.ok) throw new Error(`查询登录状态失败（${response.status}）`)
  const result = await response.json() as unknown
  if (responseCode(result) !== 200) return
  if (!isRecord(result) || !isRecord(result.content) || !["string", "number"].includes(typeof result.content.uid)) {
    throw new Error("登录成功响应未返回有效用户信息")
  }
  const uiplusToken = response.headers.get("uiplustoken") ?? ""
  if (!uiplusToken) throw new Error("登录成功响应未返回 uiplustoken")
  return {
    uiplusToken,
    cookie: cookieValue(response.headers.get("set-cookie")),
    userInfo: result.content as LoginUserInfo,
  }
}

export function cancelLogin() {
  loginAttempt++
  pollingTimer && clearTimeout(pollingTimer)
  pollingTimer = undefined
  currentLoginCode = undefined
}

export function activeUiplusToken() {
  return currentUiplusToken
}

export function stopTokenExpirationCheck() {
  if (tokenExpirationTimer) clearInterval(tokenExpirationTimer)
  tokenExpirationTimer = undefined
}

export function stopTokenRefresh() {
  authGeneration++
  if (tokenRefreshTimer) clearInterval(tokenRefreshTimer)
  tokenRefreshTimer = undefined
  currentUiplusToken = undefined
  currentMainWindow = undefined
}

async function refreshToken() {
  const previousToken = currentUiplusToken
  const mainWindow = currentMainWindow
  const generation = authGeneration
  if (!previousToken || !mainWindow || mainWindow.isDestroyed()) return
  const response = await net.fetch(authUrl("tokenRefresh"), {
    headers: { accept: "application/json", uiplustoken: previousToken },
    signal: AbortSignal.timeout(8_000),
  })
  if (generation !== authGeneration || previousToken !== currentUiplusToken || mainWindow.isDestroyed()) return
  if (!response.ok) throw new Error(`刷新登录凭证失败（${response.status}）`)
  const token = response.headers.get("uiplustoken")
  if (!token) return
  currentUiplusToken = token
  // jk-j60099994-replace-with-c60096688-desktop-auth-login-2-start
  // jk-j60099994-replace-with-c60096688-desktop-auth-login-2-end
  mainWindow.webContents.send("auth:token-refreshed", { uiplusToken: token, previousToken })
}

function startTokenRefresh(uiplusToken: string, mainWindow: BrowserWindow) {
  stopTokenRefresh()
  currentUiplusToken = uiplusToken
  currentMainWindow = mainWindow
  tokenRefreshTimer = setInterval(() => {
    void refreshToken().catch((error) => console.error("[Auth] token refresh failed", error))
  }, tokenRefreshInterval)
}

function expireLogin(mainWindow: BrowserWindow, message: string, previousToken: string) {
  stopTokenExpirationCheck()
  stopTokenRefresh()
  mainWindow.webContents.send("auth:token-expired", { message, previousToken })
}

async function tokenExpirationMessage(token: string) {
  const response = await net.fetch(authUrl("tokenExpiration"), {
    headers: { accept: "application/json", uiplustoken: token },
    signal: AbortSignal.timeout(8_000),
  })
  if (response.status === 401 || response.status === 403) return "登录已过期，请重新登录"
  if (!response.ok && response.status !== 400) throw new Error(`登录校验请求失败（${response.status}）`)
  const result = await response.json() as unknown
  if (response.ok && responseCode(result) !== 400 && (!isRecord(result) || result.success !== false)) return
  return responseMessage(result) ?? "登录已过期，请重新登录"
}

async function checkTokenExpiration(mainWindow: BrowserWindow) {
  const token = currentUiplusToken
  const generation = authGeneration
  if (!token || checkingToken) return
  checkingToken = true
  try {
    const message = await tokenExpirationMessage(token)
    if (message && generation === authGeneration && currentUiplusToken === token && currentMainWindow === mainWindow && !mainWindow.isDestroyed()) {
      expireLogin(mainWindow, message, token)
    }
  } finally {
    checkingToken = false
  }
}

export function startTokenExpirationCheck(uiplusToken: string, mainWindow: BrowserWindow) {
  stopTokenExpirationCheck()
  currentUiplusToken = uiplusToken
  currentMainWindow = mainWindow
  tokenExpirationTimer = setInterval(() => {
    void checkTokenExpiration(mainWindow).catch((error) =>
      console.error("[Auth] token expiration check failed", error),
    )
  }, tokenExpirationInterval)
}

export async function checkAuthOnStartup(mainWindow: BrowserWindow) {
  if (!loginRequired) return { loginRequired: false }
  const configurationError = authConfigurationError()
  if (configurationError) return { loginRequired: true, message: configurationError }
  const generation = authGeneration
  const check = ++startupCheckSequence
  const isCurrent = () => generation === authGeneration && check === startupCheckSequence && !mainWindow.isDestroyed()
  const readLogin = () => mainWindow.webContents.executeJavaScript(
    '({ token: localStorage.getItem("uiplusToken"), timestamp: localStorage.getItem("loginTimestamp") })',
  ) as Promise<{ token: string | null; timestamp: string | null }>
  const login = await readLogin()
  if (!isCurrent()) return { loginRequired: false }
  const token = login.token
  if (typeof token !== "string" || !token) {
    stopTokenExpirationCheck()
    stopTokenRefresh()
    return { loginRequired: true, message: "请先登录" }
  }

  const loginTimestamp = Number(login.timestamp)
  if (!Number.isSafeInteger(loginTimestamp) || loginTimestamp <= 0) {
    stopTokenExpirationCheck()
    stopTokenRefresh()
    return { loginRequired: true, message: "登录已过期，请重新登录" }
  }
  const sameLogin = async () => {
    if (!isCurrent()) return false
    const current = await readLogin()
    return isCurrent() && current.token === token && current.timestamp === login.timestamp
  }
  const message = await tokenExpirationMessage(token)
  if (!await sameLogin()) return { loginRequired: false }
  if (message) {
    stopTokenExpirationCheck()
    stopTokenRefresh()
    return { loginRequired: true, message }
  }

  const refresh = await net.fetch(authUrl("tokenRefresh"), {
    headers: { accept: "application/json", uiplustoken: token },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined)
  if (!await sameLogin()) return { loginRequired: false }
  const activeToken = refresh?.ok ? (refresh.headers.get("uiplustoken") ?? token) : token
  if (activeToken !== token) mainWindow.webContents.send("auth:token-refreshed", { uiplusToken: activeToken, previousToken: token })
  // jk-j60099994-replace-with-c60096688-desktop-auth-login-3-start
  // jk-j60099994-replace-with-c60096688-desktop-auth-login-3-end
  startTokenExpirationCheck(activeToken, mainWindow)
  startTokenRefresh(activeToken, mainWindow)
  return { loginRequired: false }
}

function pollLoginStatus(mainWindow: BrowserWindow, loginCode: string, startedAt: number, attempt: number) {
  const isCurrent = () => loginAttempt === attempt && currentLoginCode === loginCode && !mainWindow.isDestroyed()
  if (!isCurrent()) return
  pollingTimer = setTimeout(() => {
    if (!isCurrent()) return
    if (Date.now() - startedAt > loginTimeout) {
      cancelLogin()
      mainWindow.webContents.send("auth:login-timeout", { message: "登录已超时，请重试" })
      return
    }
    void checkLoginStatus(loginCode).then((result) => {
      if (!isCurrent()) return
      if (!result?.uiplusToken) {
        pollLoginStatus(mainWindow, loginCode, startedAt, attempt)
        return
      }
      cancelLogin()
      // jk-j60099994-replace-with-c60096688-desktop-auth-login-4-start
      // jk-j60099994-replace-with-c60096688-desktop-auth-login-4-end
      mainWindow.webContents.send("auth:login-success", { ...result, loginCode, loginTimestamp: Date.now() })
      startTokenExpirationCheck(result.uiplusToken, mainWindow)
      startTokenRefresh(result.uiplusToken, mainWindow)
    }).catch((error) => {
      if (!isCurrent()) return
      mainWindow.webContents.send("auth:login-poll-error", { message: errorMessage(error) })
      pollLoginStatus(mainWindow, loginCode, startedAt, attempt)
    })
  }, pollingInterval)
}

export async function startLogin(mainWindow: BrowserWindow): Promise<StartLoginResult> {
  authGeneration++
  cancelLogin()
  const attempt = loginAttempt
  const assertCurrent = () => {
    if (attempt !== loginAttempt || mainWindow.isDestroyed()) throw new Error("登录已取消")
  }
  const loginCode = await getLoginCode()
  assertCurrent()
  const loginUrl = new URL(authUrl("loginPage"))
  loginUrl.searchParams.set("model", loginCode)
  loginUrl.searchParams.set("root", "sketch")
  loginUrl.searchParams.set("tip", "请在Octo Agent客户端开始使用")
  currentLoginCode = loginCode
  await shell.openExternal(loginUrl.href)
  assertCurrent()
  mainWindow.webContents.send("auth:login-opened", { loginCode, loginUrl: loginUrl.href })
  pollLoginStatus(mainWindow, loginCode, Date.now(), attempt)
  return { loginCode, loginUrl: loginUrl.href }
}
