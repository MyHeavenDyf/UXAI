import { describe, expect, test } from "bun:test"
import { ModelKey } from "../../src/model-status/key"

describe("ModelKey", () => {
  test("round trips", () => {
    const key = ModelKey.make("ascend", "glm-5.3")
    expect(key).toBe("ascend::glm-5.3")
    expect(ModelKey.parse(key)).toEqual({ providerID: "ascend", modelID: "glm-5.3" })
  })

  test("encodes separators inside the model id", () => {
    const key = ModelKey.make("openrouter", "vendor/model::variant")
    expect(key).not.toContain("vendor/model::variant")
    expect(ModelKey.parse(key)).toEqual({ providerID: "openrouter", modelID: "vendor/model::variant" })
  })

  test("encodes slashes, spaces and percent signs", () => {
    for (const modelID of ["a/b", "with space", "100%", "ünïcode", "a?b#c"]) {
      const parsed = ModelKey.parse(ModelKey.make("p", modelID))
      expect(parsed).toEqual({ providerID: "p", modelID })
    }
  })

  test("different providers with the same model id do not collide", () => {
    expect(ModelKey.make("a", "m")).not.toBe(ModelKey.make("b", "m"))
  })

  test("rejects malformed keys", () => {
    expect(ModelKey.parse("")).toBeUndefined()
    expect(ModelKey.parse("nodelimiter")).toBeUndefined()
    expect(ModelKey.parse("::model")).toBeUndefined()
    expect(ModelKey.parse("provider::")).toBeUndefined()
    expect(ModelKey.parse("provider::%E0%A4%A")).toBeUndefined()
  })

  test("provider instance id equals provider id", () => {
    expect(ModelKey.providerInstanceId("ascend")).toBe("ascend")
  })
})
