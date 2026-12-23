import { expect, test } from "bun:test"
import {
  clearReauthPolicyCache,
  REAUTH_POLICY_STORAGE_KEY,
  readReauthPolicyCache,
  reauthDeadline,
  reauthHours,
  reauthPolicy,
  writeReauthPolicyCache,
} from "./reauth-policy"

const catalog = {
  a: { reauth_after_hours: 24, models: { first: {} } },
  b: { reauth_after_hours: 72, models: { first: {}, second: {} } },
}

const availableA = { providerId: "a", modelId: "first", availability: "available" }
const unknownB = { providerId: "b", modelId: "first", availability: "unknown", reasonCode: "MODEL_NOT_LISTED" }

test("excludes providers whose models are all grey, including missing statuses", () => {
  expect(reauthHours(catalog, [])).toBeUndefined()
  expect(reauthHours(catalog, [availableA, unknownB])).toBe(24)
  expect(reauthHours(catalog, [availableA, unknownB, { ...unknownB, modelId: "second" }])).toBe(24)
  expect(reauthHours(catalog, [availableA, unknownB, { ...unknownB, modelId: "removed", availability: "available" }])).toBe(24)
})

test("takes the shortest eligible duration", () => {
  expect(reauthHours(catalog, [
    availableA,
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "PROVIDER_UNAVAILABLE" },
    { providerId: "b", modelId: "second", availability: "unknown", reasonCode: "MODEL_NOT_LISTED" },
  ])).toBe(24)
  expect(reauthHours(catalog, [
    { ...availableA, availability: "unknown" },
    { ...unknownB, availability: "available" },
  ])).toBe(72)
  expect(reauthHours({ ...catalog, b: { ...catalog.b, reauth_after_hours: Infinity } }, [
    availableA,
    { ...unknownB, availability: "busy" },
  ])).toBe(24)
})

test("excludes confirmed account failures or providers whose models are all blocked", () => {
  expect(reauthHours(catalog, [
    availableA,
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
  ])).toBe(24)
  expect(reauthHours(catalog, [
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "second", availability: "available" },
  ])).toBe(72)
  const denied = { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "MODEL_ACCESS_DENIED" }
  expect(reauthHours(catalog, [denied])).toBe(72)
  expect(reauthHours(catalog, [availableA, denied, { ...denied, modelId: "second" }])).toBe(24)
})

test("has no fixed deadline when no hours are configured and scales the same rules in dev", () => {
  expect(reauthDeadline(100_000, reauthHours({}, []))).toBeUndefined()
  expect(reauthDeadline(100_000, 72)).toBe(259_300_000)
  expect(reauthDeadline(100_000, 72, 1_000)).toBe(172_000)
  expect(reauthDeadline(100_000, 24, 1_000)).toBe(124_000)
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
  ])).toEqual({ kind: "confirmed", hours: 24 })
  expect(reauthPolicy(catalog, [
    { providerId: "a", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "first", availability: "unknown" },
  ])).toEqual({ kind: "unknown" })
})

test("confirms, shortens and extends the remote policy", () => {
  const available = (hours: number) =>
    reauthPolicy({ p: { reauth_after_hours: hours, models: { first: {} } } }, [
      { providerId: "p", modelId: "first", availability: "available" },
    ])
  expect(available(24)).toEqual({ kind: "confirmed", hours: 24 })
  expect(available(12)).toEqual({ kind: "confirmed", hours: 12 })
  expect(available(72)).toEqual({ kind: "confirmed", hours: 72 })
  expect(reauthDeadline(100, 12, 1_000)).toBe(12_100)
})

test("compares fractional durations without rounding", () => {
  const hours = reauthHours({ ...catalog, b: { ...catalog.b, reauth_after_hours: 0.5 } }, [
    availableA,
    { ...unknownB, availability: "available" },
  ])
  expect(hours).toBe(0.5)
  expect(reauthDeadline(100, hours)).toBe(1_800_100)
  expect(reauthDeadline(100, hours, 1_000)).toBe(600)
  for (const invalid of [0, -0.5, Number.NaN, Infinity, 8_760.5]) {
    expect(reauthHours({ a: { ...catalog.a, reauth_after_hours: invalid } }, [availableA])).toBeUndefined()
  }
})

test("restores a confirmed deadline only for the same login identity/session", () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
  writeReauthPolicyCache(storage, { identity: "user-a", loginTimestamp: 1000, hours: 0.5, confirmedAt: 1500 })
  expect(readReauthPolicyCache(storage, "user-a", 1000)).toEqual({
    identity: "user-a",
    loginTimestamp: 1000,
    hours: 0.5,
    confirmedAt: 1500,
  })
  // token renewal keeps the original loginTimestamp, so the same cache still applies
  expect(readReauthPolicyCache(storage, "user-a", 1000)?.hours).toBe(0.5)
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
  values.set(REAUTH_POLICY_STORAGE_KEY, JSON.stringify({ identity: "user", loginTimestamp: 1000, hours: -1, confirmedAt: 1 }))
  expect(readReauthPolicyCache(storage, "user", 1000)).toBeUndefined()
})
