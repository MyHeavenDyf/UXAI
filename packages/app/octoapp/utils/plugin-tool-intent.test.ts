import { describe, expect, test } from "bun:test"
import { pluginToolIntentPart, pluginToolIntentText } from "./plugin-tool-intent"

describe("M15 T2.2 plugin tool intent", () => {
  test("is a synthetic context part, never visible user text", () => {
    const part = pluginToolIntentPart({ name: "plugin_tool_a" })
    expect(part).toMatchObject({
      type: "text",
      synthetic: true,
      metadata: { context: true, pluginTool: "plugin_tool_a" },
    })
    expect(part?.text).toContain("[Plugin tool intent]")
    expect(part?.text).toContain("plugin_tool_a")
    expect(part?.text).toContain("not user-visible text")
  })

  test("empty or missing selections produce no part", () => {
    expect(pluginToolIntentPart(undefined)).toBeUndefined()
    expect(pluginToolIntentPart(null)).toBeUndefined()
    expect(pluginToolIntentPart({ name: "   " })).toBeUndefined()
    expect(pluginToolIntentText(undefined)).toBeUndefined()
  })

  test("trims the native tool name", () => {
    expect(pluginToolIntentText({ name: "  plugin_tool_a  " })).toContain("`plugin_tool_a`")
  })
})
