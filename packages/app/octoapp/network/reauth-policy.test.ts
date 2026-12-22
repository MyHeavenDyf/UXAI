import { expect, test } from "bun:test"
import { reauthDeadline, reauthHours } from "./reauth-policy"

const catalog = {
  a: { reauth_after_hours: 24, models: { first: {} } },
  b: { reauth_after_hours: 72, models: { first: {}, second: {} } },
}

test("takes the largest valid duration and keeps inconclusive probes eligible", () => {
  expect(reauthHours(catalog, [])).toBe(72)
  expect(reauthHours(catalog, [
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "PROVIDER_UNAVAILABLE" },
    { providerId: "b", modelId: "second", availability: "unknown", reasonCode: "MODEL_NOT_LISTED" },
  ])).toBe(72)
  expect(reauthHours({ ...catalog, invalid: { reauth_after_hours: Infinity } }, [])).toBe(72)
})

test("excludes confirmed account failures or providers whose models are all blocked", () => {
  expect(reauthHours(catalog, [
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
  ])).toBe(24)
  expect(reauthHours(catalog, [
    { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "AUTH_FAILED" },
    { providerId: "b", modelId: "second", availability: "available" },
  ])).toBe(72)
  const denied = { providerId: "b", modelId: "first", availability: "unavailable", reasonCode: "MODEL_ACCESS_DENIED" }
  expect(reauthHours(catalog, [denied])).toBe(72)
  expect(reauthHours(catalog, [denied, { ...denied, modelId: "second" }])).toBe(24)
})

test("has no fixed deadline when no hours are configured and scales the same rules in dev", () => {
  expect(reauthDeadline(100_000, reauthHours({}, []))).toBeUndefined()
  expect(reauthDeadline(100_000, 72)).toBe(259_300_000)
  expect(reauthDeadline(100_000, 72, 1_000)).toBe(172_000)
  expect(reauthDeadline(100_000, 24, 1_000)).toBe(124_000)
})
