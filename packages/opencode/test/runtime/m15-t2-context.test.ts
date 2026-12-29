import { describe, expect, test } from "bun:test"
import { commandContext, commandTurnContext } from "../../src/runtime/session-view"

const workspace = { type: "text", text: "workspace", metadata: { context: true } }
const plugin = { type: "text", text: "plugin", metadata: { context: true, pluginTool: "workflow" } }
const workflow = { type: "text", text: "workflow", metadata: { context: true, workflow: "review" } }
const manifest = {
  type: "text",
  text: "manifest",
  metadata: { context: true, turnContext: true, uploadManifest: true },
}

describe("M15 T2 single-turn context", () => {
  test("stable workspace context stays on the session channel", () => {
    expect(commandContext([workspace, plugin, workflow])).toBe("workspace")
  })

  test("plugin and workflow selections are single-turn context", () => {
    expect(commandTurnContext([workspace, plugin, workflow])).toBe("plugin\n\nworkflow")
  })

  test("upload manifests are single-turn context, not stable workspace context", () => {
    expect(commandContext([workspace, manifest])).toBe("workspace")
    expect(commandTurnContext([workspace, manifest])).toBe("manifest")
  })
})
