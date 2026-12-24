import { beforeEach, describe, expect, test } from "bun:test"
import {
  type AuthTransitionDetail,
  authIdentityKey,
  clearAuth,
  setAuth,
  syncAuthFromLoginSuccess,
  syncFromStorage,
} from "./auth"
import { getAuthGeneration } from "@/utils/auth-generation"
import { REAUTH_POLICY_STORAGE_KEY, writeReauthPolicyCache } from "../network/reauth-policy"
import { invalidateModelsApiCache, publishModelsApi, publishedModelsApi } from "../network/models-api"

beforeEach(() => {
  localStorage.clear()
  invalidateModelsApiCache()
  syncFromStorage()
})

describe("auth transitions", () => {
  test("distinguishes refresh, sign-out and account switch", () => {
    const events: AuthTransitionDetail[] = []
    const listener = (event: Event) => events.push((event as CustomEvent<AuthTransitionDetail>).detail)
    window.addEventListener("octo:auth-transition", listener)
    try {
      localStorage.setItem("uiplusToken", "token-1")
      localStorage.setItem("uiplusCookie", "cookie-1")
      localStorage.setItem("userInfo", JSON.stringify({ uid: "u1", account: "account-a" }))
      syncFromStorage()

      setAuth({ token: "token-2" })
      clearAuth("expired")
      syncAuthFromLoginSuccess("token-3", "cookie-2", { uid: "u1", account: "account-a" })
      syncAuthFromLoginSuccess("token-4", "cookie-3", { uid: "u2", account: "account-b" })

      expect(events.map((event) => event.type)).toEqual(["refresh", "sign-out", "sign-in", "account-switch"])
      expect(events[0]?.previous).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[0]?.next).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[0]?.tokenChanged).toBe(true)
      expect(events[1]?.reason).toBe("expired")
      expect(events[3]?.previous).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[3]?.next).toMatchObject({ uid: "u2", account: "account-b" })
    } finally {
      window.removeEventListener("octo:auth-transition", listener)
    }
  })

  test("initializes one stable generation for legacy logged-in storage, keeps it on refresh and advances on logout", () => {
    localStorage.clear()
    const events: AuthTransitionDetail[] = []
    const listener = (event: Event) => events.push((event as CustomEvent<AuthTransitionDetail>).detail)
    window.addEventListener("octo:auth-transition", listener)
    try {
      localStorage.setItem("uiplusToken", "legacy-token")
      localStorage.setItem("userInfo", JSON.stringify({ uid: "legacy", account: "account-a" }))
      syncFromStorage()
      expect(getAuthGeneration()).toBe(1)
      expect(getAuthGeneration()).toBe(1)
      syncFromStorage()
      expect(getAuthGeneration()).toBe(1)

      setAuth({ token: "renewed-token" })
      expect(getAuthGeneration()).toBe(1)
      expect(events.at(-1)?.type).toBe("refresh")

      clearAuth("manual")
      expect(getAuthGeneration()).toBe(2)
      expect(events.at(-1)?.type).toBe("sign-out")
      expect(events.at(-1)?.previousGeneration).toBe(1)
      expect(events.at(-1)?.generation).toBe(2)
    } finally {
      window.removeEventListener("octo:auth-transition", listener)
    }
  })
})

test("token renewal keeps the login timestamp, reauth cache and published models", () => {
  localStorage.setItem("loginTimestamp", "1000")
  syncAuthFromLoginSuccess("token-a", "cookie-a", { uid: "u1", account: "alice" })
  writeReauthPolicyCache(localStorage, {
    identity: "u1:alice",
    loginTimestamp: 1000,
    durationMs: 24,
    confirmedAt: 1500,
  })
  const identity = authIdentityKey()

  setAuth({ token: "token-b" })

  expect(localStorage.getItem("loginTimestamp")).toBe("1000")
  expect(localStorage.getItem(REAUTH_POLICY_STORAGE_KEY)).not.toBeNull()
  expect(normalize(localStorage.getItem(REAUTH_POLICY_STORAGE_KEY))?.loginTimestamp).toBe(1000)
  expect(authIdentityKey()).toBe(identity)
})

function normalize(value: string | null) {
  return value ? JSON.parse(value) as { loginTimestamp: number } : null
}

test("logout clears the login timestamp, reauth cache and model cache", async () => {
  localStorage.setItem("loginTimestamp", "1000")
  syncAuthFromLoginSuccess("token-a", "cookie-a", { uid: "u1", account: "alice" })
  writeReauthPolicyCache(localStorage, {
    identity: "u1:alice",
    loginTimestamp: 1000,
    durationMs: 24,
    confirmedAt: 1500,
  })
  await publishModelsApi({ w3: { models: { model: {} } } })
  expect(publishedModelsApi()).toBeDefined()

  clearAuth()

  expect(localStorage.getItem("loginTimestamp")).toBeNull()
  expect(localStorage.getItem(REAUTH_POLICY_STORAGE_KEY)).toBeNull()
  expect(publishedModelsApi()).toBeUndefined()
  expect(authIdentityKey()).toBe("")
})

test("a fresh login invalidates the previous session caches", () => {
  localStorage.setItem("loginTimestamp", "1000")
  syncAuthFromLoginSuccess("token-a", "cookie-a", { uid: "u1", account: "alice" })
  writeReauthPolicyCache(localStorage, {
    identity: "u1:alice",
    loginTimestamp: 1000,
    durationMs: 24,
    confirmedAt: 1500,
  })

  localStorage.setItem("loginTimestamp", "2000")
  syncAuthFromLoginSuccess("token-b", "cookie-b", { uid: "u1", account: "alice" })

  expect(localStorage.getItem(REAUTH_POLICY_STORAGE_KEY)).toBeNull()
  expect(authIdentityKey()).toContain(":2000")
})
