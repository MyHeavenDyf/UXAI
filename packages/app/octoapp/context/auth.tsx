import { createMemo, createSignal, type Accessor } from "solid-js"
import {
  getUiplusCookie,
  getUiplusToken,
  removeUiplusCookie,
  removeUiplusToken,
  setUiplusCookie,
  setUiplusToken,
} from "@/utils/uiplus-token"
import { bumpAuthGeneration, getAuthGeneration } from "@/utils/auth-generation"
import { invalidateModelsApiCache } from "@/network/models-api"
import { clearReauthPolicyCache } from "@/network/reauth-policy"

export type UserInfo = {
  uid: string | number
  userID?: string
  account?: string
  nickName?: string
  dept?: string[]
  deptCode?: string[]
  loginId?: number
  loginTime?: number
  expireTime?: number
  accessKey?: string
  roleID?: string
  roles?: number[]
  [key: string]: unknown
}

type AuthState = {
  token: string | null
  cookie: string | null
  user: UserInfo | null
  scopes: string[]
}

function storedUser() {
  const value = localStorage.getItem("userInfo")
  if (!value) return null
  try {
    const user = JSON.parse(value) as unknown
    if (!user || typeof user !== "object" || !("uid" in user)) return null
    return user as UserInfo
  } catch {
    return null
  }
}

function storedAuth(): AuthState {
  return {
    token: getUiplusToken() ?? null,
    cookie: getUiplusCookie() ?? null,
    user: storedUser(),
    scopes: [],
  }
}

const [authState, setAuthState] = createSignal(storedAuth())

export type AuthTransitionType = "sign-in" | "sign-out" | "refresh" | "account-switch"

export type AuthTransitionDetail = {
  type: AuthTransitionType
  reason?: string
  previous: { uid: string | number; account?: string; userID?: string } | null
  next: { uid: string | number; account?: string; userID?: string } | null
  tokenChanged: boolean
  generation: number
  previousGeneration: number
}

function identity(user: UserInfo | null) {
  if (!user) return null
  const value: { uid: string | number; account?: string; userID?: string } = { uid: user.uid }
  if (user.account) value.account = user.account
  if (user.userID) value.userID = user.userID
  return value
}

function sameIdentity(previous: UserInfo | null, next: UserInfo | null) {
  if (!previous || !next) return false
  if (previous.uid === next.uid) return true
  return !!previous.account && previous.account === next.account
}

function transitionType(
  previous: AuthState,
  next: AuthState,
  explicit?: AuthTransitionType,
): AuthTransitionType | undefined {
  if (explicit) return explicit
  if (previous.user && next.user && !sameIdentity(previous.user, next.user)) return "account-switch"
  if (!next.token && (previous.token || previous.user)) return "sign-out"
  if (next.token && previous.user && next.user && previous.token !== next.token) return "refresh"
  if (next.token && !previous.token) return "sign-in"
  if (next.token && previous.token && next.token !== previous.token) return "refresh"
  return undefined
}

function updateState(partial: Partial<AuthState>, explicit?: { type: AuthTransitionType; reason?: string }) {
  const previous = authState()
  // Snapshot before clearing token/user storage so legacy logged-in sessions keep a stable previous generation.
  const previousGeneration = getAuthGeneration()
  setAuthState((state) => ({ ...state, ...partial }))
  if (partial.token !== undefined) partial.token ? setUiplusToken(partial.token) : removeUiplusToken()
  if (partial.cookie !== undefined) partial.cookie ? setUiplusCookie(partial.cookie) : removeUiplusCookie()
  if (partial.user !== undefined) {
    partial.user
      ? localStorage.setItem("userInfo", JSON.stringify(partial.user))
      : localStorage.removeItem("userInfo")
  }
  const next = authState()
  window.dispatchEvent(new CustomEvent("octo:auth-changed", { detail: next.user }))
  const type = transitionType(previous, next, explicit?.type)
  if (!type) return
  // Token renewal stays inside the same login session; logout/login/account switch is a new generation.
  const generation = type === "refresh" ? previousGeneration : bumpAuthGeneration()
  window.dispatchEvent(
    new CustomEvent("octo:auth-transition", {
      detail: {
        type,
        reason: explicit?.reason,
        previous: identity(previous.user),
        next: identity(next.user),
        tokenChanged: previous.token !== next.token,
        generation,
        previousGeneration,
      } satisfies AuthTransitionDetail,
    }),
  )
}

export function getToken() {
  return authState().token
}

export function getCookie() {
  return authState().cookie
}

export function getUser() {
  return authState().user
}

export function getScopes() {
  return authState().scopes
}

export function isLoggedIn() {
  return !!authState().token
}

export function setAuth(partial: Partial<AuthState>) {
  updateState(partial)
}

export function clearAuth(reason = "manual") {
  updateState({ token: null, cookie: null, user: null, scopes: [] }, { type: "sign-out", reason })
  localStorage.removeItem("loginTimestamp")
  clearReauthPolicyCache(localStorage)
  invalidateModelsApiCache()
  ;(window as unknown as { api?: { stopTokenExpirationCheck?: () => void } }).api?.stopTokenExpirationCheck?.()
}

export function syncFromStorage() {
  setAuthState(storedAuth())
}

export function syncAuthFromLoginSuccess(uiplusToken: string, cookie: string, userInfo: UserInfo) {
  // A fresh login is a new session even for the same account: never reuse the old deadline/models.
  clearReauthPolicyCache(localStorage)
  invalidateModelsApiCache()
  updateState({ token: uiplusToken, cookie, user: userInfo, scopes: [] })
}

export function authIdentityKey() {
  const state = authState()
  if (!state.token || !state.user) return ""
  const timestamp = localStorage.getItem("loginTimestamp") ?? ""
  return `${state.user.uid ?? ""}:${state.user.account ?? ""}:${timestamp}`
}

export function useAuth(): Accessor<AuthState> {
  return authState
}

export function getUserAvatar(): Accessor<string | null> {
  return createMemo(() => {
    const account = authState().user?.account
    const base = import.meta.env.VITE_OCTO_AUTH_AVATAR_BASE_URL?.replace(/\/$/, "")
    if (!account || !base) return null
    const abbreviation = account.substring(1)
    if (!abbreviation) return null
    const url = new URL(`${base}/${encodeURIComponent(abbreviation)}/120`)
    url.searchParams.set("ts", String(Date.now()))
    return url.href
  })
}
