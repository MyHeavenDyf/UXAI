import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ensureProfile, readProfilePatch } from "../../src/runtime/profile"

const created: string[] = []

afterEach(async () => {
  created.length = 0
})

describe("runtime profile materialization", () => {
  test("writes bundles, controller rows, plugin rows and the compaction policy", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-"))
    created.push(root)
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))

    const result = await ensureProfile({
      dshHome: path.join(root, "dsh-home"),
      profile: "octo",
      plugins: [
        { name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir },
        { name: "@octo-agent-ai/dsh-agent-persona-plugin", path: pluginDir, mountOnly: true },
      ],
      skillDirs: ["/tmp/octo-skill", "/tmp/project/.opencode/skill"],
      mcpManager: true,
      agentPresets: { default: "octo_make", allowed: ["octo_make", "octo_code"] },
      security: { defaultPreset: "workspace-write" },
      compaction: { thresholdRatio: 0.85, retainRatio: 0.25, headroomTokens: 16000, auto: true },
    })

    const pkg = JSON.parse(await readFile(path.join(result.profileDir, "package.json"), "utf8"))
    expect(pkg.dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"])

    const patch = await readProfilePatch(path.join(root, "dsh-home"), "octo")
    expect(patch).toContain("id: session-controller")
    expect(patch).toContain("name: '@deepseek-ai/dsh-api-session-controller'")
    expect(patch).toContain("id: workspace-controller")
    expect(patch).toContain("id: octo-agent-ai-dsh-runtime-plugin")
    expect(patch).toContain("- id: skill-filesystem")
    expect(patch).toContain("customSkillDirs:")
    expect(patch).toContain('"/tmp/octo-skill"')
    expect(patch).toContain("id: mcp-manager")
    expect(patch).toContain("name: '@deepseek-ai/dsh-mcp-manager'")
    // Security posture: the approval-free preset must not exist.
    expect(patch).toContain("- id: permission")
    expect(patch).toContain("defaultPreset: workspace-write")
    expect(patch).not.toContain("danger-full-access")
    // Multi-agent delegation (phase 7): the preset registry is inserted and the
    // delegation tool advertises OctoAgent's agents.
    expect(patch).toContain("id: agent-preset-registry")
    expect(patch).toContain("name: '@deepseek-ai/dsh-agent-preset-registry'")
    expect(patch).toContain('default: "octo_make"')
    expect(patch).toContain("- id: tool-subagent")
    expect(patch).toContain('      - "octo_code"')
    // A mount-only package is linked but never composed at the top level.
    expect(patch).not.toContain("id: octo-agent-ai-dsh-agent-persona-plugin")
    expect(
      (await stat(path.join(result.profileDir, "node_modules", "@octo-agent-ai", "dsh-agent-persona-plugin"))).isDirectory(),
    ).toBe(true)
    expect(patch).toContain("- id: compaction-basic")
    expect(patch).toContain("thresholdRatio: 0.85")
    expect(patch).toContain("retainRatio: 0.25")
    expect(patch).toContain("headroomTokens: 16000")

    const linked = path.join(result.profileDir, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin")
    expect((await stat(linked)).isDirectory()).toBe(true)
  })

  test("is idempotent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-"))
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const options = {
      dshHome: path.join(root, "dsh-home"),
      profile: "octo",
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
    }
    const first = await ensureProfile(options)
    const second = await ensureProfile(options)
    expect(second.patch).toBe(first.patch)
  })
})
