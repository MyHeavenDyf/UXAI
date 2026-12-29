import { describe, expect, test } from "bun:test"
import {
  commandContextPart,
  isPureControlCommand,
  modelSupportsCommandImages,
  stripHostCommand,
  uploadManifestContextPart,
} from "./command-dispatch"

describe("M14 command dispatch", () => {
  test("treats goal queries and switches as pure control", () => {
    for (const args of ["", "  ", "pause", "resume", "clear", "PAUSE"]) {
      expect(isPureControlCommand("goal", args)).toBe(true)
    }
  })

  test("goal objectives and edits need the model context", () => {
    expect(isPureControlCommand("goal", "ship it")).toBe(false)
    expect(isPureControlCommand("goal", "edit\n  keep this indentation")).toBe(false)
  })

  test("plan off and compact are control; a plan message is not", () => {
    expect(isPureControlCommand("plan", "off")).toBe(true)
    expect(isPureControlCommand("plan", "")).toBe(true)
    expect(isPureControlCommand("plan", "write a plan")).toBe(false)
    expect(isPureControlCommand("compact", "")).toBe(true)
  })

  test("permission switches are control commands", () => {
    expect(isPureControlCommand("permission", "")).toBe(true)
    expect(isPureControlCommand("permission", "read-only")).toBe(true)
    expect(isPureControlCommand("permission", "workspace-write")).toBe(true)
    expect(isPureControlCommand("permission", "not a preset")).toBe(false)
  })

  test("strips only the command name and one separator", () => {
    expect(stripHostCommand("/goal line\n  indented\n- item", "goal")).toBe("line\n  indented\n- item")
    expect(stripHostCommand("/goal  two spaces", "goal")).toBe(" two spaces")
    expect(stripHostCommand("plain", "goal")).toBe("plain")
  })

  test("command images require the DSH attachment capability", () => {
    expect(modelSupportsCommandImages({ capabilities: { attachment: true } })).toBe(true)
    expect(modelSupportsCommandImages({ capabilities: { attachment: false } })).toBe(false)
    expect(modelSupportsCommandImages(undefined)).toBe(false)
  })

  test("context parts are marked and keep their body", () => {
    expect(commandContextPart("  [Artifact Folder]: /x\n---\n  ")).toEqual({
      type: "text",
      text: "[Artifact Folder]: /x\n---",
      synthetic: true,
      metadata: { context: true },
    })
    expect(commandContextPart("   ")).toBeUndefined()
  })

  test("upload manifests are explicit single-turn context", () => {
    expect(uploadManifestContextPart("  [附件] a.txt\n  ")).toEqual({
      type: "text",
      text: "[附件] a.txt",
      synthetic: true,
      metadata: { context: true, turnContext: true, uploadManifest: true },
    })
    expect(uploadManifestContextPart("   ")).toBeUndefined()
  })
})
