import { describe, expect, test } from "bun:test"
import { modelKey, parseModelKey } from "./model-key"

describe("modelKey", () => {
  test("round trips", () => {
    expect(modelKey("ascend", "glm-5.3")).toBe("ascend::glm-5.3")
    expect(parseModelKey("ascend::glm-5.3")).toEqual({ providerID: "ascend", modelID: "glm-5.3" })
  })

  test("matches the server algorithm for awkward model ids", () => {
    for (const modelID of ["vendor/model", "with space", "100%", "a::b", "ünïcode"]) {
      expect(parseModelKey(modelKey("p", modelID))).toEqual({ providerID: "p", modelID })
    }
  })

  test("different providers do not collide", () => {
    expect(modelKey("a", "m")).not.toBe(modelKey("b", "m"))
  })

  test("rejects malformed keys", () => {
    expect(parseModelKey("")).toBeUndefined()
    expect(parseModelKey("nodelimiter")).toBeUndefined()
    expect(parseModelKey("::model")).toBeUndefined()
    expect(parseModelKey("provider::")).toBeUndefined()
    expect(parseModelKey("provider::%E0%A4%A")).toBeUndefined()
  })
})
