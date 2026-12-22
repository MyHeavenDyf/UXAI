import { describe, expect, test } from "bun:test"
import { classifyErrorPresentation, latestAssistantError } from "./error-presentation"

describe("error-presentation", () => {
  test("only the latest assistant error is considered", () => {
    expect(latestAssistantError([{ error: { name: "APIError" } }, { error: undefined }])).toBeNull()
    expect(latestAssistantError([{ error: { name: "UnknownError" } }, { error: { name: "APIError" } }])?.name).toBe(
      "APIError",
    )
  })

  test("classifies partial, fatal, recovering and hidden states", () => {
    const partialParts = [{ type: "text", text: "partial" }]
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "failed" } },
        parts: partialParts,
        canContinue: true,
      }),
    ).toBe("partial")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "failed" } },
        parts: [{ type: "text", text: "partial" }, { type: "tool", state: { status: "running" } }],
        canContinue: true,
      }),
    ).toBe("fatal")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError" },
        parts: partialParts,
        active: true,
        canContinue: true,
      }),
    ).toBe("recovering")
    expect(classifyErrorPresentation({ error: { name: "MessageAbortedError" }, parts: partialParts })).toBe("hidden")
  })
})
