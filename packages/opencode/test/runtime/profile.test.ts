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
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      skillDirs: ["/tmp/octo-skill", "/tmp/project/.opencode/skill"],
      mcpManager: true,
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
