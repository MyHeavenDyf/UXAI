import { describe, expect, test } from "bun:test"
import { pluginMarketInstallCandidates } from "./plugin-market-install"

describe("M15 T2.3 plugin market install candidates", () => {
  test("reads the default version install target and registry from a plugin_market result", () => {
    const output = JSON.stringify({
      entries: [
        {
          name: "@example/plugin",
          defaultVersion: {
            version: "1.2.3",
            install: { target: "@example/plugin@1.2.3", registry: "https://registry.example" },
          },
        },
      ],
    })
    expect(
      pluginMarketInstallCandidates([{ name: "plugin_market", done: true, output }]),
    ).toEqual([
      {
        name: "@example/plugin",
        version: "1.2.3",
        target: "@example/plugin@1.2.3",
        registry: "https://registry.example",
      },
    ])
  })

  test("reads every version from list_versions and deduplicates identical install targets", () => {
    const output = JSON.stringify({
      name: "@example/plugin",
      versions: [
        { version: "1.0.0", install: { target: "@example/plugin@1.0.0" } },
        { version: "2.0.0", install: { target: "@example/plugin@2.0.0" } },
      ],
    })
    expect(
      pluginMarketInstallCandidates([
        { name: "plugin_market", done: true, output },
        { name: "plugin_market", done: true, output },
      ]),
    ).toEqual([
      { name: "@example/plugin", version: "1.0.0", target: "@example/plugin@1.0.0" },
      { name: "@example/plugin", version: "2.0.0", target: "@example/plugin@2.0.0" },
    ])
  })

  test("ignores other tools, unfinished calls and malformed or non-install results", () => {
    expect(
      pluginMarketInstallCandidates([
        { name: "other", done: true, output: JSON.stringify({ entries: [{ defaultVersion: { install: { target: "x" } } }] }) },
        { name: "plugin_market", done: false, output: JSON.stringify({ entries: [{ defaultVersion: { install: { target: "x" } } }] }) },
        { name: "plugin_market", done: true, output: "not-json" },
        { name: "plugin_market", done: true, output: JSON.stringify({ entries: [{ defaultVersion: { version: "1.0.0" } }] }) },
        { name: "plugin_market", done: true, output: JSON.stringify({ indexes: [] }) },
      ]),
    ).toEqual([])
  })
})
