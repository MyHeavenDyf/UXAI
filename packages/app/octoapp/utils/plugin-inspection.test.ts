import { describe, expect, test } from "bun:test"
import { isPluginInspectionCurrent, pluginInspectionIdentity } from "./plugin-inspection"

const identity = (overrides: Partial<Parameters<typeof pluginInspectionIdentity>[0]> = {}) =>
  pluginInspectionIdentity({
    directory: "/workspace",
    source: "manual",
    spec: "@example/plugin@1.0.0",
    registry: "https://registry.example",
    ...overrides,
  })

describe("plugin inspection identity", () => {
  test("changes with the workspace, source, spec, registry and market reference", () => {
    const expected = identity()
    expect(isPluginInspectionCurrent(expected, identity())).toBe(true)
    expect(isPluginInspectionCurrent(expected, identity({ directory: "/other" }))).toBe(false)
    expect(isPluginInspectionCurrent(expected, identity({ source: "conversation" }))).toBe(false)
    expect(isPluginInspectionCurrent(expected, identity({ spec: "@example/plugin@2.0.0" }))).toBe(false)
    expect(isPluginInspectionCurrent(expected, identity({ registry: "https://other.example" }))).toBe(false)
    expect(isPluginInspectionCurrent(expected, identity({ sourceRef: "market-entry-b" }))).toBe(false)
  })

  test("an empty expectation is never current", () => {
    expect(isPluginInspectionCurrent("", "")).toBe(false)
    expect(isPluginInspectionCurrent("", identity())).toBe(false)
  })
})
