import { describe, expect, test } from "bun:test"
import { formatPublishDate, isPrereleaseVersion, pluginInstallFailure } from "./plugin-install-failure"
import type { RuntimePluginChangeResult } from "./runtime-composition"

const failed = (patch: Partial<RuntimePluginChangeResult>): RuntimePluginChangeResult => ({
  changed: false,
  application: "failed",
  stage: "install",
  target: "@acme/plugin",
  ...patch,
})

describe("plugin install failure view", () => {
  test("names the kind DSH read off the failed run", () => {
    expect(pluginInstallFailure(failed({ packageResult: { exitCode: 1, output: "ENOTFOUND", truncated: false, logPath: "/x", kind: "network" } }), "@acme/plugin", undefined)).toMatchObject({
      reason: "settings.plugins.install.failure.network",
      detail: "ENOTFOUND",
      retry: true,
      changeRegistry: false,
      useMirror: false,
    })
    expect(pluginInstallFailure(failed({ packageResult: { exitCode: 1, output: "", truncated: false, logPath: "/x", kind: "disk-full" } }), "@acme/plugin", undefined).reason).toBe(
      "settings.plugins.install.failure.disk-full",
    )
  })

  test("falls back to the management error code, then to a generic reason", () => {
    expect(pluginInstallFailure(failed({ error: { code: "incompatible-version", diagnostic: "needs dsh >=9" } }), "@acme/plugin", undefined)).toMatchObject({
      reason: "settings.plugins.install.failure.incompatible",
      detail: "needs dsh >=9",
    })
    expect(pluginInstallFailure(failed({ error: { code: "operation-error" } }), "@acme/plugin", undefined).reason).toBe(
      "settings.plugins.install.failure.unknown",
    )
  })

  test("a registry that could not be reached offers another source, and the mirror for a package name", () => {
    const unreachable = failed({
      failedAt: "registry",
      registries: ["https://registry.npmjs.org/"],
      packageResult: { exitCode: 1, output: "", truncated: false, logPath: "/x", kind: "network" },
    })
    expect(pluginInstallFailure(unreachable, "@acme/plugin", "https://registry.npmmirror.com/")).toMatchObject({
      changeRegistry: true,
      useMirror: true,
    })
    // A Git address or a local path is not served by any registry.
    expect(pluginInstallFailure(unreachable, "https://github.com/acme/dsh-plugin", "https://registry.npmmirror.com/")).toMatchObject({
      changeRegistry: true,
      useMirror: false,
    })
    // A package the registry does answer for is missing everywhere.
    expect(
      pluginInstallFailure(
        { ...unreachable, packageResult: { exitCode: 1, output: "", truncated: false, logPath: "/x", kind: "not-found" } },
        "@acme/plugin",
        "https://registry.npmmirror.com/",
      ).useMirror,
    ).toBe(false)
    expect(pluginInstallFailure(unreachable, "@acme/plugin", undefined).useMirror).toBe(false)
  })

  test("held-back build scripts are the retry's approval list", () => {
    const view = pluginInstallFailure(
      failed({ pendingBuilds: ["acme-native", "other"], packageResult: { exitCode: 1, output: "", truncated: false, logPath: "/x", kind: "build-blocked" } }),
      "@acme/plugin",
      undefined,
    )
    expect(view.approveBuilds).toEqual(["acme-native", "other"])
    expect(view.reason).toBe("settings.plugins.install.failure.build-blocked")
    expect(pluginInstallFailure(failed({}), "@acme/plugin", undefined).approveBuilds).toEqual([])
  })

  test("recognizes prerelease versions and formats publish dates", () => {
    expect(isPrereleaseVersion("1.0.0-beta.1")).toBe(true)
    expect(isPrereleaseVersion("0.3.0-rc.2")).toBe(true)
    expect(isPrereleaseVersion("1.0.0")).toBe(false)
    expect(formatPublishDate(0, "en")).toBeUndefined()
    expect(formatPublishDate(Number.NaN, "en")).toBeUndefined()
    expect(formatPublishDate(1735689600, "en-US")).toMatch(/2025/)
  })
})
