import { describe, expect, test } from "bun:test"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionProcessor } from "../../src/session/processor"

describe("manual interaction source", () => {
  test("accepts only an explicit manual marker", () => {
    expect(SessionPrompt.readManualInteraction(undefined)).toBeUndefined()
    expect(SessionPrompt.readManualInteraction({})).toBeUndefined()
    expect(SessionPrompt.readManualInteraction({ octoInteraction: "auto" })).toBeUndefined()
    expect(SessionPrompt.readManualInteraction({ octoInteraction: true })).toBeUndefined()
    expect(SessionPrompt.readManualInteraction({ octoInteraction: "manual" })).toBe("manual")
  })

  test("strips the transport marker without mutating or dropping other extra fields", () => {
    const extra = { octoInteraction: "manual", skills: ["demo"], artifactTracking: true }
    const stripped = SessionPrompt.stripManualInteraction(extra)

    expect(stripped).toEqual({ skills: ["demo"], artifactTracking: true })
    expect(extra).toEqual({ octoInteraction: "manual", skills: ["demo"], artifactTracking: true })
    expect(SessionPrompt.readManualInteraction(stripped)).toBeUndefined()
  })

  test("returns extra unchanged when there is no marker", () => {
    const extra = { skills: ["demo"] }
    expect(SessionPrompt.stripManualInteraction(extra)).toBe(extra)
    expect(SessionPrompt.stripManualInteraction(undefined)).toBeUndefined()
  })

  test("reads and strips task recovery eligibility", () => {
    expect(SessionPrompt.readRecoveryEligibility({ octoRecovery: "manual-task" })).toBe(true)
    expect(SessionPrompt.readRecoveryEligibility({ octoRecovery: "other" })).toBe(false)
    expect(SessionPrompt.readRecoveryEligibility(undefined)).toBe(false)
    expect(
      SessionPrompt.stripManualInteraction({
        octoInteraction: "manual",
        octoRecovery: "manual-task",
        skills: ["demo"],
      }),
    ).toEqual({ skills: ["demo"] })
  })

  test("does not enable manual peak retry for Auto models", () => {
    const model = { providerID: "test", modelID: "model" }
    expect(SessionProcessor.manualInteractiveForRequest({ interaction: "manual", user: { model } })).toBe(true)
    expect(
      SessionProcessor.manualInteractiveForRequest({
        interaction: "manual",
        user: { model: { providerID: "auto", modelID: "auto" } },
      }),
    ).toBe(false)
    expect(SessionProcessor.manualInteractiveForRequest({ user: { model } })).toBe(false)
  })

  test("propagates recovery eligibility through nested task chains only for non-auto models", () => {
    const model = { providerID: "test", modelID: "model" }
    const auto = { providerID: "auto", modelID: "auto" }
    expect(SessionPrompt.recoveryPropagationAllowed({ interaction: "manual", model })).toBe(true)
    expect(SessionPrompt.recoveryPropagationAllowed({ recoveryEligible: true, model })).toBe(true)
    expect(SessionPrompt.recoveryPropagationAllowed({ interaction: "manual", recoveryEligible: true, model })).toBe(
      true,
    )
    expect(SessionPrompt.recoveryPropagationAllowed({ model })).toBe(false)
    expect(SessionPrompt.recoveryPropagationAllowed({ interaction: "manual", model: auto })).toBe(false)
    expect(SessionPrompt.recoveryPropagationAllowed({ recoveryEligible: true, model: auto })).toBe(false)
  })
})
