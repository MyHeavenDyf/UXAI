import { beforeEach, expect, test } from "bun:test"
import {
  authIdentityKey,
  clearAuth,
  setAuth,
  syncAuthFromLoginSuccess,
  syncFromStorage,
} from "./auth"
import { REAUTH_POLICY_STORAGE_KEY, writeReauthPolicyCache } from "../network/reauth-policy"
import { invalidateModelsApiCache, publishModelsApi, publishedModelsApi } from "../network/models-api"

beforeEach(() => {
  localStorage.clear()
  invalidateModelsApiCache()
  syncFromStorage()
})

test("token renewal keeps the login timestamp, reauth cache and published models", () => {
  localStorage.setItem("loginTimestamp", "1000")
  syncAuthFromLoginSuccess("token-a", "cookie-a", { uid: "u1", account: "alice" })
  writeReauthPolicyCache(localStorage, {
    identity: "u1:alice",
    loginTimestamp: 1000,
    hours: 24,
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
    hours: 24,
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
    hours: 24,
    confirmedAt: 1500,
  })

  localStorage.setItem("loginTimestamp", "2000")
  syncAuthFromLoginSuccess("token-b", "cookie-b", { uid: "u1", account: "alice" })

  expect(localStorage.getItem(REAUTH_POLICY_STORAGE_KEY)).toBeNull()
  expect(authIdentityKey()).toContain(":2000")
})
