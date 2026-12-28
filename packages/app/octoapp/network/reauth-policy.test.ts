import { expect, test } from "bun:test"
import {
  clearReauthPolicyCache,
  REAUTH_POLICY_STORAGE_KEY,
  readReauthPolicyCache,
  reauthDeadline,
  reauthDurationMs,
  reauthPolicy,
  writeReauthPolicyCache,
} from "./reauth-policy"

const catalog = {
  a: { reauth_after_ms: 24, models: { first: {} } },
  b: { reauth_after_ms: 72, models: { first: {}, second: {} } },
}

const availableA = { providerId: "a", modelId: "first", availability: "available" }
const unknownB = { providerId: "b", modelId: "first", availability: "unknown", reasonCode: "MODEL_NOT_LISTED" }

test("excludes providers whose models are all grey, including missing statuses", () => {
  expect(reauthDurationMs(catalog, [])).toBeUndefined()
  expect(reauthDurationMs(catalog, [availableA, unknownB])).toBe(24)
  expect(reauthDurationMs(catalog, [availableA, unknownB, { ...unknownB, modelId: "second" }])).toBe(24)
  expect(reauthDurationMs(catalog, [availableA, unknownB, { ...unknownB, modelId: "removed", availability: "available" }])).toBe(24)
})

test("takes the shortest eligible duration", () => {
  expect(reauthPolicy({ ...catalog, a: { ...catalog.a, name: "Octo" } }, [
    availableA,
    { ...unknownB, availability: "available" },
  ])).toEqual({ kind: "confirmed", durationMs: 24, providerName: "Octo" })
  expect(reauthDurationMs(catalog, [
    availableA,
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "PROVIDER_UNAVAILABLE" },
    { providerId: "b", modelId: "second", availability: "unknown", reasonCode: "MODEL_NOT_LISTED" },
  ])).toBe(24)
  expect(reauthDurationMs(catalog, [
    { ...availableA, availability: "unknown" },
    { ...unknownB, availability: "available" },
  ])).toBe(72)
  expect(reauthDurationMs({ ...catalog, b: { ...catalog.b, reauth_after_ms: Infinity } }, [
    availableA,
    { ...unknownB, availability: "busy" },
  ])).toBe(24)
})

test("excludes confirmed account failures or providers whose models are all blocked", () => {
  expect(reauthDurationMs(catalog, [
    availableA,
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
  ])).toBe(24)
  expect(reauthDurationMs(catalog, [
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "second", availability: "available" },
  ])).toBe(72)
  const denied = { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "MODEL_ACCESS_DENIED" }
  expect(reauthDurationMs(catalog, [denied])).toBe(72)
  expect(reauthDurationMs(catalog, [availableA, denied, { ...denied, modelId: "second" }])).toBe(24)
})

test("adds the configured milliseconds directly to the login timestamp", () => {
  expect(reauthDeadline(100_000, reauthDurationMs({}, []))).toBeUndefined()
  expect(reauthDeadline(100_000, 72)).toBe(100_072)
  expect(reauthDeadline(100_000, 24_000)).toBe(124_000)
})

test("distinguishes missing health evidence from authoritative cancellation", () => {
  expect(reauthPolicy(catalog, [])).toEqual({ kind: "unknown" })
  expect(reauthPolicy({}, [])).toEqual({ kind: "disabled" })
  expect(reauthPolicy({ x: { models: { first: {} } } }, [])).toEqual({ kind: "disabled" })
  expect(reauthPolicy(catalog, [], { enabled: false })).toEqual({ kind: "unknown" })
  // all providers explicitly grey: authoritative, no re-login policy
  expect(reauthPolicy(catalog, [
    { providerId: "a", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "second", availability: "unavailable", reasonCode: "QUOTA_EXHAUSTED" },
  ])).toEqual({ kind: "disabled" })
  // one provider unknown keeps the whole policy undecided
  expect(reauthPolicy(catalog, [
    { providerId: "a", modelId: "first", availability: "available" },
    { providerId: "b", modelId: "first", availability: "unknown" },
  ])).toEqual({ kind: "confirmed", durationMs: 24, providerName: "a" })
  expect(reauthPolicy(catalog, [
    { providerId: "a", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "first", availability: "unknown" },
  ])).toEqual({ kind: "unknown" })
})

test("confirms, shortens and extends the remote policy", () => {
  const available = (durationMs: number) =>
    reauthPolicy({ p: { reauth_after_ms: durationMs, models: { first: {} } } }, [
      { providerId: "p", modelId: "first", availability: "available" },
    ])
  expect(available(24)).toEqual({ kind: "confirmed", durationMs: 24, providerName: "p" })
  expect(available(12)).toEqual({ kind: "confirmed", durationMs: 12, providerName: "p" })
  expect(available(72)).toEqual({ kind: "confirmed", durationMs: 72, providerName: "p" })
  expect(reauthDeadline(100, 12)).toBe(112)
})

test("compares millisecond durations and rejects invalid values", () => {
  const durationMs = reauthDurationMs({ ...catalog, b: { ...catalog.b, reauth_after_ms: 5 } }, [
    availableA,
    { ...unknownB, availability: "available" },
  ])
  expect(durationMs).toBe(5)
  expect(reauthDeadline(100, durationMs)).toBe(105)
  for (const invalid of [0, -1, 0.5, Number.NaN, Infinity, 31_536_000_001]) {
    expect(reauthDurationMs({ a: { ...catalog.a, reauth_after_ms: invalid } }, [availableA])).toBeUndefined()
  }
})

test("restores a confirmed deadline only for the same login identity/session", () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
  writeReauthPolicyCache(storage, { identity: "user-a", loginTimestamp: 1000, durationMs: 1_234, providerName: "Octo", confirmedAt: 1500 })
  expect(readReauthPolicyCache(storage, "user-a", 1000)).toEqual({
    identity: "user-a",
    loginTimestamp: 1000,
    durationMs: 1_234,
    providerName: "Octo",
    confirmedAt: 1500,
  })
  // token renewal keeps the original loginTimestamp, so the same cache still applies
  expect(readReauthPolicyCache(storage, "user-a", 1000)?.durationMs).toBe(1_234)
  // account switch / new login must not reuse the old deadline
  expect(readReauthPolicyCache(storage, "user-b", 1000)).toBeUndefined()
  expect(readReauthPolicyCache(storage, "user-a", 2000)).toBeUndefined()
  clearReauthPolicyCache(storage)
  expect(values.has(REAUTH_POLICY_STORAGE_KEY)).toBe(false)
})

test("ignores corrupted or expired cache entries", () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
  values.set(REAUTH_POLICY_STORAGE_KEY, "{broken")
  expect(readReauthPolicyCache(storage, "user", 1000)).toBeUndefined()
  values.set(REAUTH_POLICY_STORAGE_KEY, JSON.stringify({ identity: "user", loginTimestamp: 1000, durationMs: -1, confirmedAt: 1 }))
  expect(readReauthPolicyCache(storage, "user", 1000)).toBeUndefined()
})
