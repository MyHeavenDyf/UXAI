import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises"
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
    // AT-07: the native agent tree allows one nested delegation level.
    expect(patch).toContain("- id: subagent\n  config:\n    maxDepth: 2")
    // 0.2.2 has no `tools.restrict`, so M13 keeps the global team-tool
    // disable there; 0.3 enables it with per-session masks.
    expect(patch).toContain("- id: tool-agent-team\n  disabled: true")
    // sdk-app disables model-backed titles; the product re-enables the base provider so
    // injected prompt context (`[Workspace]: …`) is not used as the session title.
    expect(patch).toContain("- id: session-title-llm\n  disabled: false")
    // sdk-app disables HMR; the product re-enables config-only watching so plugin
    // changes apply live instead of `restart-required` (verified against real DSH
    // in plugin-manager.integration.test.ts).
    expect(patch).toContain("- id: hmr\n  disabled: false\n  config:\n    root: []")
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
    // 0.2 has no sdk-app startupWaitMs row to cap.
    expect(patch).not.toContain("- id: sdk-jsonrpc-server")

    const linked = path.join(result.profileDir, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin")
    expect((await stat(linked)).isDirectory()).toBe(true)
  })

  test("targets DSH 0.3: patches the registry, adds the passthrough preset and the guardrail rows", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-03-"))
    created.push(root)
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))

    const result = await ensureProfile({
      dshHome: path.join(root, "dsh-home"),
      profile: "octo",
      dshVersion: "0.3.0-rc.2",
      plugins: [
        { name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir },
        { name: "@deepseek-ai/dsh-api-settings-controller", path: pluginDir, id: "settings-controller" },
      ],
      skillDirs: ["/tmp/octo-skill"],
      mcpManager: true,
      agentPresets: { default: "octo_make", allowed: ["octo_make"] },
      security: { defaultPreset: "workspace-write" },
      compaction: { thresholdRatio: 0.85, retainRatio: 0.25, headroomTokens: 16000, auto: true },
    })

    const patch = result.patch
    // 0.3 的 sdk-app 已 insert `mcp-manager`，我们不能再 insert（id 冲突）。
    expect(patch).not.toContain("    - id: mcp-manager")
    // registry 在 0.3 的 base 里已存在且 disabled: true → patch 打开 + 直通 default（D-12 ①）。
    expect(patch).toContain("- id: agent-preset-registry")
    expect(patch).toContain("  disabled: false")
    expect(patch).toContain('    default: "octo-passthrough"')
    // 直通 preset：子插件列表为空，主会话的 prompt/工具面不被改写。
    expect(patch).toContain("    - id: preset-octo-passthrough")
    expect(patch).toContain("      name: '@deepseek-ai/dsh-agent-preset'")
    expect(patch).toContain("        plugins: []")
    // The plugin market service is provided by the experimental bundle; the
    // model-facing read tool is a separate profile-level row.
    expect(patch).toContain("    - id: tool-plugin-market\n      name: '@deepseek-ai/dsh-plugin-market/tools'")
    const pkg = JSON.parse(await readFile(path.join(result.profileDir, "package.json"), "utf8"))
    expect(pkg.dsh.profile.bundles).toEqual([
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-sdk-app",
      "@deepseek-ai/dsh-experimental-plugin-market-bundle",
    ])
    // D-12-1 ①：sdk-app 的 system-prompt 带 personaPrefix，直通 preset 下会进主会话 prompt。
    expect(patch).toContain("- id: system-prompt")
    expect(patch).toContain("personaPrefix: ''")
    // D-14：0.3 的 tool-fs 默认注册 apply_patch（applyPatch 取 edit 的值）。
    expect(patch).toContain("- id: tool-fs")
    expect(patch).toContain("applyPatch: false")
    // D-15：sdk-app 默认 insert 的 action-cards / 推荐 / tool-cordis（模型可见 cordis_inspect）。
    expect(patch).not.toContain("- id: tool-agent-team\n  disabled: true")
    for (const id of ["action-cards", "creation-recommendations", "plugin-recommendations", "tool-cordis"]) {
      expect(patch).toContain(`- id: ${id}\n  disabled: true`)
    }
    expect(patch).toContain("- id: session-title-llm\n  disabled: false")
    // sdk-app disables HMR; the product re-enables config-only watching so plugin
    // changes apply live instead of `restart-required` (verified against real DSH
    // in plugin-manager.integration.test.ts).
    expect(patch).toContain("- id: hmr\n  disabled: false\n  config:\n    root: []")
    // 0.3 的 settings controller **不由 ensureProfile 直接写行**（它在 base/sdk-app 依赖闭包外，
    // 裸行无法解析）；改由调用方通过 plugins[] 链接并挂载（spike 发现，第一百一十八批）。
    expect(patch).not.toContain("id: dsh-api-settings-controller")
    expect(patch).toContain("    - id: settings-controller")
    expect(patch).toContain("name: '@deepseek-ai/dsh-api-settings-controller'")
    // AT-07: the native agent tree allows one nested delegation level.
    expect(patch).toContain("- id: subagent\n  config:\n    maxDepth: 2")
    // 我们的 skill-filesystem patch 会整段替换 config → 必须保留 sdk-app 注入的 dsh-doc 目录。
    expect(patch).toContain("dsh-agent-preset/package.json")
    expect(patch).toContain('"/tmp/octo-skill"')
    // 委派仍走 allowed 列表（default 不再指向委派 agent）。
    expect(patch).toContain("- id: tool-subagent")
    expect(patch).toContain('      - "octo_make"')
    expect(patch).not.toContain('default: "octo_make"')
    // Cold start: replace sdk-app's 5000ms MCP wait without dropping the
    // environment-driven maxTokensAsSuccess setting in the same config.
    expect(patch).toContain("- id: sdk-jsonrpc-server")
    expect(patch).toContain("startupWaitMs: 1000")
    expect(patch).toContain("maxTokensAsSuccess: !!js")
  })

  test("honors an explicit DSH 0.3 startup wait", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-wait-"))
    created.push(root)
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))

    const result = await ensureProfile({
      dshHome: path.join(root, "dsh-home"),
      profile: "octo",
      dshVersion: "0.3.0-rc.2",
      startupWaitMs: 0,
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
    })

    expect(result.patch).toContain("startupWaitMs: 0")
  })

  test("emits per-model compaction policies and keeps the compaction rows enabled", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-compaction-"))
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const dshHome = path.join(root, "dsh-home")
    const profileDir = path.join(dshHome, "profiles", "octo")
    await mkdir(profileDir, { recursive: true })
    await writeFile(
      path.join(profileDir, "package.json"),
      JSON.stringify({
        name: "dsh-profile-octo",
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      }),
    )
    await writeFile(path.join(profileDir, "cordis.yml"), "[]\n")
    await writeFile(
      path.join(profileDir, "cordis.patch.yml"),
      ["- id: compaction-basic", "  disabled: true", "- id: command-compact", "  disabled: true", ""].join("\n"),
    )

    const result = await ensureProfile({
      dshHome,
      profile: "octo",
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      compaction: {
        thresholdRatio: 0.85,
        retainRatio: 0.2125,
        headroomTokens: 0,
        compactionRetries: 2,
        auto: true,
        modelPolicies: [{ provider: "p", model: "m", thresholdRatio: 0.6375, retainTokens: 15000 }],
      },
    })

    expect(result.patch).toContain("    modelPolicies:")
    expect(result.patch).toContain(
      '      - provider: "p"\n        model: "m"\n        thresholdRatio: 0.6375\n        retainTokens: 15000',
    )
    // A disable record must not silently remove the product's context management.
    expect(result.patch).toMatch(/- id: compaction-basic\n  disabled: false/)
    expect(result.patch).toMatch(/- id: command-compact\n  disabled: false/)
  })

  test("maps the tool-output clip line and the prune switch onto the pruner row", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-prune-"))
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const base = { plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }] }

    const pruned = await ensureProfile({
      ...base,
      dshHome: path.join(root, "dsh-home-on"),
      profile: "octo",
      compaction: { prune: true, pruneThresholdChars: 11_560 },
    })
    expect(pruned.patch).toMatch(
      /- id: tool-result-pruner\n  config:\n    thresholdChars: 11560\n    headChars: 5780\n    tailChars: 1024/,
    )

    const disabled = await ensureProfile({
      ...base,
      dshHome: path.join(root, "dsh-home-off"),
      profile: "octo",
      compaction: { prune: false },
    })
    expect(disabled.patch).toMatch(/- id: tool-result-pruner\n  disabled: true/)
    expect(disabled.patch).not.toContain("thresholdChars")
  })

  test("mounts the M10-C-1 composition plugins on both DSH versions", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-c1-"))
    created.push(root)
    const pluginDir = path.join(root, "fake-plugin")
    await Bun.write(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))

    for (const dshVersion of [undefined, "0.2.2-rc.5", "0.3.0-rc.2"]) {
      const result = await ensureProfile({
        dshHome: path.join(root, `dsh-home-${dshVersion ?? "default"}`),
        profile: "octo",
        ...(dshVersion === undefined ? {} : { dshVersion }),
        plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      })

      // Version independent on purpose: the four packages exist in 0.2.2 and
      // 0.3 with the same names, so no row may depend on the DSH version.
      for (const [id, name] of [
        ["session-stats", "@deepseek-ai/dsh-session-stats"],
        ["session-turn-outline", "@deepseek-ai/dsh-session-turn-outline"],
        ["session-log-export", "@deepseek-ai/dsh-session-log-export"],
        ["workspace-changes", "@deepseek-ai/dsh-workspace-changes"],
      ]) {
        expect(result.patch).toContain(`    - id: ${id}\n      name: '${name}'`)
      }
    }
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

  test("preserves existing package metadata, bundles, user rows and disable records", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-merge-"))
    const pluginDir = path.join(root, "fake-plugin")
    await mkdir(pluginDir, { recursive: true })
    await writeFile(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const dshHome = path.join(root, "dsh-home")
    const profileDir = path.join(dshHome, "profiles", "octo")
    await mkdir(profileDir, { recursive: true })
    await writeFile(
      path.join(profileDir, "package.json"),
      JSON.stringify(
        {
          name: "custom-profile",
          private: true,
          dependencies: { "third-party": "1.0.0" },
          dsh: {
            profile: {
              bundles: ["third-party-bundle", "@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"],
            },
          },
          extra: "keep",
        },
        null,
        2,
      ),
    )
    await writeFile(path.join(profileDir, "cordis.yml"), "user: true\n")
    await writeFile(
      path.join(profileDir, "cordis.patch.yml"),
      [
        "# user comment",
        "- insert:",
        "    - id: user-plugin",
        '      name: "@user/plugin"',
        "    - id: session-controller",
        "      name: '@deepseek-ai/dsh-api-session-controller'",
        "      disabled: true",
        "      config:",
        "        custom: keep",
        "- id: session-title-llm",
        "  disabled: true",
        "- id: octo-agent-ai-dsh-runtime-plugin",
        "  disabled: true",
        "- id: user-override",
        "  disabled: !!js \"ctx.get('x')\"",
        "",
      ].join("\n"),
    )
    const options = {
      dshHome,
      profile: "octo",
      dshVersion: "0.3.0-rc.2",
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      security: { defaultPreset: "workspace-write" as const },
    }

    const first = await ensureProfile(options)
    const pkg = JSON.parse(await readFile(path.join(profileDir, "package.json"), "utf8"))
    expect(pkg.name).toBe("custom-profile")
    expect(pkg.extra).toBe("keep")
    expect(pkg.dependencies).toEqual({ "third-party": "1.0.0" })
    expect(pkg.dsh.profile.bundles).toEqual([
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-sdk-app",
      "@deepseek-ai/dsh-experimental-plugin-market-bundle",
      "third-party-bundle",
    ])
    expect(await readFile(path.join(profileDir, "cordis.yml"), "utf8")).toBe("user: true\n")

    expect(first.patch).toContain("# user comment")
    expect(first.patch).toContain("id: user-plugin")
    expect(first.patch).toContain("id: user-override")
    expect(first.patch).toContain("disabled: !!js")
    expect(first.patch).toContain("id: workspace-controller")
    expect(first.patch).toContain("id: preset-octo-passthrough")
    expect(first.patch).toMatch(/- id: session-title-llm\n  disabled: true/)
    expect(first.patch).toMatch(/- id: octo-agent-ai-dsh-runtime-plugin\n  disabled: false/)
    expect(first.patch).toMatch(
      /- id: session-controller\n      name: '@deepseek-ai\/dsh-api-session-controller'\n      disabled: false\n      config:\n        custom: keep/,
    )

    const backups = await readdir(path.join(profileDir, ".octo-backups"))
    expect(backups.some((name) => name.endsWith("cordis.patch.yml"))).toBe(true)

    const second = await ensureProfile(options)
    expect(second.patch).toBe(first.patch)
    expect(second.patch.match(/id: workspace-controller/g)?.length).toBe(1)
    expect(second.patch).toMatch(/- id: session-title-llm\n  disabled: true/)
  })

  test("refuses to overwrite a row whose module name conflicts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-conflict-"))
    const pluginDir = path.join(root, "fake-plugin")
    await mkdir(pluginDir, { recursive: true })
    await writeFile(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const dshHome = path.join(root, "dsh-home")
    const profileDir = path.join(dshHome, "profiles", "octo")
    await mkdir(profileDir, { recursive: true })
    const patchPath = path.join(profileDir, "cordis.patch.yml")
    await writeFile(
      patchPath,
      ["- insert:", "    - id: session-controller", "      name: '@user/other'", ""].join("\n"),
    )
    const before = await readFile(patchPath, "utf8")

    await expect(
      ensureProfile({
        dshHome,
        profile: "octo",
        dshVersion: "0.3.0-rc.2",
        plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      }),
    ).rejects.toThrow(/refusing to overwrite/)
    expect(await readFile(patchPath, "utf8")).toBe(before)
  })

  test("preserves malformed profile files and reports the parse error", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-invalid-"))
    const pluginDir = path.join(root, "fake-plugin")
    await mkdir(pluginDir, { recursive: true })
    await writeFile(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const dshHome = path.join(root, "dsh-home")
    const profileDir = path.join(dshHome, "profiles", "octo")
    await mkdir(profileDir, { recursive: true })
    const options = {
      dshHome,
      profile: "octo",
      dshVersion: "0.3.0-rc.2",
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
    }

    const packagePath = path.join(profileDir, "package.json")
    await writeFile(packagePath, "{")
    await expect(ensureProfile(options)).rejects.toThrow(/cannot parse profile package\.json/)
    expect(await readFile(packagePath, "utf8")).toBe("{")

    await writeFile(packagePath, JSON.stringify({ name: "x" }))
    const patchPath = path.join(profileDir, "cordis.patch.yml")
    await writeFile(patchPath, "- insert:\n    - id: [\n")
    const before = await readFile(patchPath, "utf8")
    await expect(ensureProfile(options)).rejects.toThrow(/cannot parse profile cordis\.patch\.yml/)
    expect(await readFile(patchPath, "utf8")).toBe(before)
  })

  test("merges user skill directories instead of replacing them", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-profile-skills-"))
    const pluginDir = path.join(root, "fake-plugin")
    await mkdir(pluginDir, { recursive: true })
    await writeFile(path.join(pluginDir, "package.json"), JSON.stringify({ name: "x" }))
    const dshHome = path.join(root, "dsh-home")
    const profileDir = path.join(dshHome, "profiles", "octo")
    await mkdir(profileDir, { recursive: true })
    await writeFile(
      path.join(profileDir, "cordis.patch.yml"),
      ["- id: skill-filesystem", "  config:", "    customSkillDirs:", "      - /user/skill", ""].join("\n"),
    )

    const result = await ensureProfile({
      dshHome,
      profile: "octo",
      dshVersion: "0.3.0-rc.2",
      plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: pluginDir }],
      skillDirs: ["/octo/skill"],
    })

    expect(result.patch).toContain("/user/skill")
    expect(result.patch).toContain("/octo/skill")
    expect(result.patch).toContain("dsh-agent-preset/package.json")
  })
})
