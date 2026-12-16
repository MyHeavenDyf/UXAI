import { mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises"
import path from "node:path"

export type ProfilePlugin = {
  /** Package name as written in the patch row. */
  name: string
  /** Local directory that provides the package (symlinked into the profile). */
  path: string
  /** Row id; defaults to a slug of the package name. */
  id?: string
  /**
   * Link the package into the profile without a top-level row. Used by
   * packages that are only mounted as children of an agent preset (phase 7).
   */
  mountOnly?: boolean
}

export type EnsureProfileOptions = {
  dshHome: string
  profile: string
  /** Bundles the profile layers over; defaults to base + sdk-app. */
  bundles?: string[]
  plugins: ProfilePlugin[]
  /** Extra patch rows appended verbatim (already-formatted YAML list items). */
  extraPatchRows?: string[]
  /** OctoAgent skill roots exposed to DSH's `skill-filesystem` provider. */
  skillDirs?: string[]
  /** Mount DSH's `mcp-manager` (only declared in the web-app bundle by default). */
  mcpManager?: boolean
  /**
   * Multi-agent delegation (phase 7): mount DSH's agent-preset registry and
   * expose OctoAgent's agents as selectable delegation presets.
   */
  agentPresets?: { default: string; allowed: string[] }
  /**
   * Security posture (phase 6): pin the permission preset table so the
   * approval-free `danger-full-access` preset cannot be selected, and set the
   * default preset for new sessions.
   */
  security?: { defaultPreset?: "read-only" | "workspace-write" }
  /** Compaction policy applied to DSH's `compaction-basic` row. */
  compaction?: {
    thresholdRatio?: number
    retainRatio?: number
    headroomTokens?: number
    compactionRetries?: number
    maxOverflowRetries?: number
    auto?: boolean
  }
}

const DEFAULT_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"]

const slug = (name: string) => name.replace(/^@/, "").replace(/[^a-zA-Z0-9]+/g, "-")

/**
 * Materialize the OctoAgent DSH profile inside `dshHome`.
 *
 * The profile is the only supported composition surface (decision D-007): a
 * named profile plus ordered patch rows. This writes the profile package, its
 * patch layer and the `node_modules` links for OctoAgent's own plugins, so a
 * shipped build can start the runtime with `OPENCODE_RUNTIME=dsh` alone.
 */
export async function ensureProfile(options: EnsureProfileOptions): Promise<{ profileDir: string; patch: string }> {
  const profileDir = path.join(options.dshHome, "profiles", options.profile)
  await mkdir(path.join(profileDir, "node_modules"), { recursive: true })

  await writeFile(
    path.join(profileDir, "package.json"),
    JSON.stringify(
      {
        name: `dsh-profile-${options.profile}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: options.bundles ?? DEFAULT_BUNDLES } },
      },
      null,
      2,
    ),
  )
  await writeFile(path.join(profileDir, "cordis.yml"), "[]\n")

  const rows: string[] = [
    "- insert:",
    "    - id: session-controller",
    "      name: '@deepseek-ai/dsh-api-session-controller'",
    "",
    "    - id: workspace-controller",
    "      name: '@deepseek-ai/dsh-api-workspace-controller'",
    "",
  ]
  if (options.mcpManager) {
    // `dsh-mcp-manager` is only declared by the web-app bundle; the sdk profile
    // needs it explicitly, and it requires the credentials provider for
    // `${credential:...}` templates.
    rows.push("    - id: mcp-manager", "      name: '@deepseek-ai/dsh-mcp-manager'", "      inject: [credentials]", "")
  }

  for (const plugin of options.plugins) {
    if (plugin.mountOnly) continue
    rows.push(`    - id: ${plugin.id ?? slug(plugin.name)}`, `      name: '${plugin.name}'`, "")
  }

  if (options.agentPresets) {
    // `dsh-agent-preset-registry` and preset-aware `tool-subagent` rows are only
    // declared by the web-app bundle; the sdk profile needs them explicitly.
    rows.push(
      "    - id: agent-preset-registry",
      "      name: '@deepseek-ai/dsh-agent-preset-registry'",
      "      config:",
      `        default: ${JSON.stringify(options.agentPresets.default)}`,
      "",
    )
  }
  for (const row of options.extraPatchRows ?? []) rows.push(row)

  if (options.skillDirs && options.skillDirs.length > 0) {
    // OctoAgent keeps skills in `~/.config/octo/skill` plus project
    // `.opencode/skill(s)` / `.claude/skills`; DSH's default roots only cover
    // `.dsh/skills` and `.agents/skills`, so they are added as custom roots.
    rows.push("- id: skill-filesystem", "  config:", "    customSkillDirs:")
    for (const dir of options.skillDirs) rows.push(`      - ${JSON.stringify(dir)}`)
    rows.push("")
  }

  if (options.security) {
    // A patch row replaces the whole config of the target id, so this table
    // intentionally omits `danger-full-access` (sandbox full + approval never).
    // On Windows the sandbox backend is only `partial` (`windows-acl`), so every
    // remaining preset keeps `approval: ask` as the fallback (decision D-042).
    rows.push(
      "- id: permission",
      "  config:",
      "    presets:",
      "      read-only:",
      "        sandbox: read-only",
      "        approval: ask",
      "        name: read-only",
      "        description: Read-only access; every write requires approval.",
      "      workspace-write:",
      "        sandbox: workspace-write",
      "        approval: ask",
      "        name: workspace-write",
      "        description: Write inside the workspace; wider operations require approval.",
      `    defaultPreset: ${options.security.defaultPreset ?? "workspace-write"}`,
      "",
    )
  }

  if (options.agentPresets) {
    // A patch row replaces the whole config of `tool-subagent`, so the base
    // row's `provider` / `toolName` are repeated here.
    rows.push(
      "- id: tool-subagent",
      "  config:",
      "    provider: spawn",
      "    toolName: subagent",
      "    allowedAgentPresets:",
      ...options.agentPresets.allowed.map((id) => `      - ${JSON.stringify(id)}`),
      "",
    )
  }

  if (options.compaction) {
    // D-035: OctoAgent's compaction policy mapped onto DSH's compaction-basic
    // configuration surface. Fields DSH cannot express (summary prompt, shrink
    // steps, ratio-based summary reserve) stay documented gaps.
    const config = options.compaction
    rows.push("- id: compaction-basic", "  config:")
    if (config.thresholdRatio !== undefined) rows.push(`    thresholdRatio: ${config.thresholdRatio}`)
    if (config.retainRatio !== undefined) rows.push(`    retainRatio: ${config.retainRatio}`)
    if (config.headroomTokens !== undefined) rows.push(`    headroomTokens: ${config.headroomTokens}`)
    if (config.compactionRetries !== undefined) rows.push(`    compactionRetries: ${config.compactionRetries}`)
    if (config.maxOverflowRetries !== undefined) rows.push(`    maxOverflowRetries: ${config.maxOverflowRetries}`)
    if (config.auto !== undefined) rows.push(`    auto: ${config.auto}`)
    rows.push("")
  }

  const patch = rows.join("\n")
  await writeFile(path.join(profileDir, "cordis.patch.yml"), patch)

  for (const plugin of options.plugins) {
    const target = path.join(profileDir, "node_modules", ...plugin.name.split("/"))
    await mkdir(path.dirname(target), { recursive: true })
    // Refresh the link when it points somewhere else: after an upgrade the old
    // link may point at a removed version, and DSH would fail to load the
    // profile (ninth review P1-07).
    const existing = await readlink(target).catch(() => undefined)
    if (existing !== undefined) {
      if (path.resolve(existing) === path.resolve(plugin.path)) continue
      await rm(target, { recursive: true, force: true }).catch(() => {})
    }
    try {
      await symlink(plugin.path, target)
    } catch (error) {
      throw new Error(`cannot link ${plugin.name} into the DSH profile: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { profileDir, patch }
}

export async function readProfilePatch(dshHome: string, profile: string) {
  return readFile(path.join(dshHome, "profiles", profile, "cordis.patch.yml"), "utf8")
}
