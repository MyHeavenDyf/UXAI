import { describe, expect, test } from "bun:test"
import { clearPluginInstallIntent, pluginInstallIntent, requestPluginInstall } from "./plugin-install-intent"

describe("M15 T2.3 plugin install prefill", () => {
  test("stores the native spec and registry until the settings page consumes it", () => {
    requestPluginInstall({ spec: "@example/plugin@1.0.0", registry: "https://registry.example" })
    expect(pluginInstallIntent()).toEqual({
      spec: "@example/plugin@1.0.0",
      registry: "https://registry.example",
    })
    clearPluginInstallIntent()
    expect(pluginInstallIntent()).toBeUndefined()
  })

  test("omits an empty registry", () => {
    requestPluginInstall({ spec: "@example/plugin@1.0.0" })
    expect(pluginInstallIntent()).toEqual({ spec: "@example/plugin@1.0.0" })
    clearPluginInstallIntent()
  })
})
