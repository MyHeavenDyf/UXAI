import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T2.2 plugin command and tool availability", () => {
  test("make exposes the per-turn plugin tool menu and hidden intent", async () => {
    const make = await read("./index.tsx")
    expect(make).toContain("PluginToolMenu")
    expect(make).toContain("PluginToolChip")
    expect(make).toContain("pluginToolIntentPart")
    expect(make).toContain("prompt.plugins.tools.sourceUnknown")
  })

  test("make and insight slash menus keep only MCP host commands", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    expect(make).toContain('if (cmd.source !== "mcp" || builtin.has(cmd.name)) continue')
    expect(make).toContain('source: cmd.source ?? "command"')
    expect(make).toContain("for (const command of sync.data.command)")
    expect(make).toContain("prompt.slash.badge.skill")
    expect(insight).toContain('if (command.source !== "mcp" || builtin.has(command.name)) continue')
  })

  test("insight executes loaded host commands and carries the plugin intent per turn", async () => {
    const insight = await read("../insight/index.tsx")
    expect(insight).toContain("PluginToolChip")
    expect(insight).toContain("parseHostSlashCommand")
    expect(insight).toContain("pluginToolIntentPart")
    expect(insight).toContain("pluginToolIntentText")
    expect(insight).toContain("pluginTool: pluginToolSelection()")
    expect(insight).toContain("sourceLabel")
  })

  test("the insight queue snapshots the plugin intent for background drain", async () => {
    const insight = await read("../insight/index.tsx")
    const queue = await read("../insight/utils/send-queue.ts")
    const drain = await read("../insight/utils/queue-drain.ts")
    expect(insight).toContain("pluginTool: pluginToolSelection()")
    expect(queue).toContain("pluginTool?: PluginToolSelection | null")
    expect(drain).toContain("pluginToolIntentText(item.pluginTool)")
  })

  test("the app bridge exposes the native session tool list", async () => {
    const app = await read("../../utils/runtime-composition.ts")
    const handler = await read("../../../../opencode/src/server/routes/instance/httpapi/handlers/runtime.ts")
    const group = await read("../../../../opencode/src/server/routes/instance/httpapi/groups/runtime.ts")
    expect(app).toContain("sessionTools(sessionID: string)")
    expect(handler).toContain('handle("sessionTools"')
    expect(handler).toContain("getRuntimeSessionTools")
    expect(group).toContain('HttpApiEndpoint.get("sessionTools"')
  })

  test("the app bridge exposes native session commands and both slash menus merge them", async () => {
    const app = await read("../../utils/runtime-composition.ts")
    const runtime = await read("../../../../octo-runtime/index.js")
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    const handler = await read("../../../../opencode/src/server/routes/instance/httpapi/handlers/runtime.ts")
    const group = await read("../../../../opencode/src/server/routes/instance/httpapi/groups/runtime.ts")
    expect(app).toContain("sessionCommands(sessionID: string)")
    expect(runtime).toContain("'GET /session/commands'")
    expect(handler).toContain('handle("sessionCommands"')
    expect(group).toContain('HttpApiEndpoint.get("sessionCommands"')
    expect(make).toContain("composition.sessionCommands")
    expect(make).toContain("dshCommands")
    expect(make).toContain('plugin-manager/changed')
    expect(insight).toContain("composition.sessionCommands")
    expect(insight).toContain("dshCommands")
    expect(insight).toContain('plugin-manager/changed')
  })
})
