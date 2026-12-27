import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T2.3 prefilled plugin install", () => {
  test("the plugin settings page consumes the native install prefill", async () => {
    const settings = await read("../../components/settings-plugins.tsx")
    expect(settings).toContain("pluginInstallIntent")
    expect(settings).toContain("clearPluginInstallIntent")
    expect(settings).toContain("setManualOpen(true)")
    expect(settings).toContain("setManualSpec(intent.spec)")
    expect(settings).toContain("setManualRegistry(intent.registry ?? \"\")")
  })

  test("make and insight open the prefilled settings page from a plugin_market result", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    for (const source of [make, insight]) {
      expect(source).toContain("onPluginInstall")
      expect(source).toContain("requestPluginInstall(intent)")
      expect(source).toContain("dialog.show(() => <DialogSettings initialTab=\"plugins\" />)")
    }
    const makeTurn = await read("./components/insight-turn.tsx")
    const insightTurn = await read("../insight/components/insight-turn.tsx")
    expect(makeTurn).toContain("data-plugin-market-install")
    expect(insightTurn).toContain("data-plugin-market-install")
  })

  test("plugin_manager is asked per call and the permission dialogs hide always", async () => {
    const agent = await read("../../../../opencode/src/agent/agent.ts")
    const dialog = await read("../../components/permission-dialog.tsx")
    const dock = await read("../insight/components/permission-dock.tsx")
    expect(agent).toContain('plugin_manager: "ask"')
    expect(dialog).toContain("hideAlways")
    expect(dock).toContain("hideAlways")
    expect(dock).toContain("perm.permission === \"plugin_manager\"")
  })

  test("a missing plugin_market guides to the settings discover tab", async () => {
    const menu = await read("../../components/plugin-tool-menu.tsx")
    const dialog = await read("../../components/dialog-settings.tsx")
    const settings = await read("../../components/settings-plugins.tsx")
    expect(menu).toContain("data-plugin-market-discover")
    expect(menu).toContain('onOpenPlugins?.("discover")')
    expect(dialog).toContain("initialPluginTab")
    expect(settings).toContain("props.initialTab ??")
  })
})
