import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { mergeProfilePackage, mergeProfilePatch } from "./profile-merge"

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
    maxTokens?: number
    auto?: boolean
    /** Map onto DSH's `tool-result-pruner` row: `false` disables the row. */
    prune?: boolean
    /** Legacy clip line (`usable × 5%`, floor 350 tokens) in DSH's character unit. */
    pruneThresholdChars?: number
    /** Exact provider/model overrides (`compaction-basic`'s `modelPolicies`). */
    modelPolicies?: Array<{
      provider: string
      model: string
      thresholdRatio?: number
      retainTokens?: number
      headroomTokens?: number
    }>
  }
  /**
   * DSH version this profile targets (e.g. `0.2.2-rc.5` / `0.3.0-rc.2`).
   * 0.3 changed several rows the profile used to insert (they now ship in
   * `dsh-base` / `dsh-sdk-app`), so the row shapes are version dependent.
   */
  dshVersion?: string
  /**
   * Preset id main sessions run under on DSH 0.3 (decision D-12 ①). Defaults to
   * {@link PASSTHROUGH_PRESET_ID}.
   */
  passthroughPresetId?: string
  /**
   * How long DSH's `initialize` waits for managed MCP servers to finish their
   * first connection attempt (DSH 0.3 `sdk-jsonrpc-server.startupWaitMs`).
   * Defaults to 1000ms instead of `dsh-sdk-app`'s 5000ms so an unreachable MCP
   * server does not delay the first prompt. `0` skips the wait.
   */
  startupWaitMs?: number
}

const DEFAULT_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"]
const DEFAULT_BUNDLES_03 = [...DEFAULT_BUNDLES, "@deepseek-ai/dsh-experimental-plugin-market-bundle"]

/**
 * D-12 ①: on DSH 0.3 every session is mounted to an agent preset, so the main
 * session runs under a preset whose child plugin list is empty — the persona and
 * tool mask of OctoAgent's delegation agents must not rewrite it.
 */
export const PASSTHROUGH_PRESET_ID = "octo-passthrough"

/**
 * `dsh-sdk-app` patches `skill-filesystem` with this custom root (the `dsh-doc`
 * skill catalog). Our own patch replaces the whole `config`, so the entry has to
 * be repeated or the catalog disappears (M10-B-2 #9).
 */
const DSH_DOC_SKILL_DIR =
  "!!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')"

/**
 * `sdk-app` sets this from the environment and `startupWaitMs` in the same
 * config. A patch row replaces the whole config, so both keys are repeated.
 */
const DSH_MAX_TOKENS_AS_SUCCESS =
  '    maxTokensAsSuccess: !!js "process.env.DSH_MAX_TOKENS_AS_SUCCESS === undefined ? true : JSON.parse(process.env.DSH_MAX_TOKENS_AS_SUCCESS)"'

/** 0.3 moved rows into the bundles and changed their shapes; everything else keeps the 0.2 rows. */
export function isDsh03(version: string | undefined): boolean {
  if (!version) return false
  const [major, minor] = version.split("-")[0]!.split(".").map(Number)
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false
  return major > 0 || (major === 0 && minor >= 3)
}

const slug = (name: string) => name.replace(/^@/, "").replace(/[^a-zA-Z0-9]+/g, "-")

const PROFILE_LOCK = ".octo-profile.lock"
const PROFILE_BACKUP_DIR = ".octo-backups"

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { encoding: "utf8", flag: "wx" })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

async function backupProfileFile(profileDir: string, file: string, content: string): Promise<void> {
  const directory = path.join(profileDir, PROFILE_BACKUP_DIR)
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, `${Date.now()}-${path.basename(file)}`), content, "utf8")
}

async function restoreProfileFile(file: string, original: string | undefined): Promise<void> {
  if (original === undefined) {
    await rm(file, { force: true }).catch(() => {})
    return
  }
  await writeAtomic(file, original).catch(() => {})
}

async function acquireProfileLock(profileDir: string, timeoutMs = 10_000): Promise<() => Promise<void>> {
  const lock = path.join(profileDir, PROFILE_LOCK)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const handle = await open(lock, "wx")
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }))
      } finally {
        await handle.close()
      }
      return async () => {
        await rm(lock, { force: true }).catch(() => {})
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const info = await stat(lock).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs > 60_000) {
        await rm(lock, { force: true }).catch(() => {})
        continue
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for DSH profile lock ${lock}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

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
  const release = await acquireProfileLock(profileDir)
  try {
    return await materializeProfile(options, profileDir)
  } finally {
    await release()
  }
}

async function materializeProfile(
  options: EnsureProfileOptions,
  profileDir: string,
): Promise<{ profileDir: string; patch: string }> {
  const dsh03 = isDsh03(options.dshVersion)
  const bundles = options.bundles ?? (dsh03 ? DEFAULT_BUNDLES_03 : DEFAULT_BUNDLES)
  const generatedPackage = {
    name: `dsh-profile-${options.profile}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles } },
  }
  const rows: string[] = [
    "- insert:",
    "    - id: session-controller",
    "      name: '@deepseek-ai/dsh-api-session-controller'",
    "",
    "    - id: workspace-controller",
    "      name: '@deepseek-ai/dsh-api-workspace-controller'",
    "",
  ]
  const passthroughId = options.passthroughPresetId ?? PASSTHROUGH_PRESET_ID

  // M10-C-1: the composition gap. These four packages exist in DSH 0.2.2 and
  // 0.3 alike and only the web-app bundle mounts them, so a base + sdk-app
  // profile has to insert them explicitly. The rows carry no version branch on
  // purpose: the package names and their injections are identical on both
  // versions. None of them registers a model-visible tool.
  rows.push(
    "    - id: session-stats",
    "      name: '@deepseek-ai/dsh-session-stats'",
    "",
    "    - id: session-turn-outline",
    "      name: '@deepseek-ai/dsh-session-turn-outline'",
    "",
    "    - id: session-log-export",
    "      name: '@deepseek-ai/dsh-session-log-export'",
    "",
    "    - id: workspace-changes",
    "      name: '@deepseek-ai/dsh-workspace-changes'",
    "",
  )

  if (options.mcpManager && !dsh03) {
    // 0.2: `dsh-mcp-manager` is only declared by the web-app bundle; the sdk profile
    // needs it explicitly, and it requires the credentials provider for
    // `${credential:...}` templates. On 0.3 `dsh-sdk-app` inserts the same id, so
    // inserting it again would conflict (M10-B-2 #7).
    rows.push("    - id: mcp-manager", "      name: '@deepseek-ai/dsh-mcp-manager'", "      inject: [credentials]", "")
  }

  if (dsh03) {
    rows.push(
      // D-12 ①: main sessions run under a preset with an empty child plugin list, so
      // 0.3's per-session preset mount cannot rewrite the prompt or the tool mask.
      // `dsh-api-settings-controller` is **not** emitted here: it sits outside the
      // base/sdk-app dependency closure, so a bare row cannot be resolved — the caller
      // links it into the profile's `node_modules` through `plugins[]` instead
      // (spike finding, 第一百一十八批).
      "    - id: preset-octo-passthrough",
      "      name: '@deepseek-ai/dsh-agent-preset'",
      "      config:",
      `        id: ${JSON.stringify(passthroughId)}`,
      "        plugins: []",
      "",
      "    - id: tool-plugin-market",
      "      name: '@deepseek-ai/dsh-plugin-market/tools'",
      "",
    )
  }

  for (const plugin of options.plugins) {
    if (plugin.mountOnly) continue
    rows.push(`    - id: ${plugin.id ?? slug(plugin.name)}`, `      name: '${plugin.name}'`, "")
  }

  if (options.agentPresets && !dsh03) {
    // 0.2: `dsh-agent-preset-registry` and preset-aware `tool-subagent` rows are only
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

  // M13: native team tools are available on DSH 0.3, where the runtime plugin
  // can mask them per engine with `tools.restrict` (and DSH selects them per
  // root `team/mode`, default off). On 0.2.2 the mask API is absent, so keep
  // the M12-2-1 global disable rather than exposing team writes without
  // isolation.
  if (!dsh03) {
    rows.push("- id: tool-agent-team", "  disabled: true", "")
  }
  // sdk-app disables the base profile's model-backed title provider, which
  // leaves `session/title` on the deterministic fallback: the leading words of
  // the first prompt. Product prompts start with injected context such as
  // `[Workspace]: /path` (or `[Artifact Folder]: /path`), so every session in
  // a workspace was titled with the same path prefix instead of the user's
  // request. Re-enable the base first-prompt provider; its limits and route
  // (inherited from the logged main request) stay as configured in base.
  rows.push(
    "- id: session-title-llm",
    "  disabled: false",
    "",
  )

  // AT-07: DSH defaults `subagent.maxDepth` to 1, so a delegated child cannot
  // delegate again. The product's agent tree needs one nested delegation level.
  // This is a top-level patch row, after the insert list is closed.
  rows.push(
    "- id: subagent",
    "  config:",
    "    maxDepth: 2",
    "",
  )

  // `dsh-sdk-app` disables the base `hmr` row, so every plugin install, toggle
  // or removal was only saved (`restart-required` / `no-hmr`) and needed a
  // runtime restart. Re-enable it with the base's config-only watching
  // (`root: []`): profile changes recompose live, no source module watching.
  // Both bundled DSH versions (0.2.2-rc.5, 0.3.0-rc.2) disable the same row.
  rows.push(
    "- id: hmr",
    "  disabled: false",
    "  config:",
    "    root: []",
    "",
  )

  if (dsh03) {
    rows.push(
      // 0.3's base declares the registry with `disabled: true`, so the row is patched
      // (not inserted) and pinned to the passthrough preset (M10-B-2 #8).
      "- id: agent-preset-registry",
      "  disabled: false",
      "  config:",
      `    default: ${JSON.stringify(passthroughId)}`,
      "",
      // D-12-1 ①: `dsh-sdk-app` gives `system-prompt` a persona prefix that would
      // otherwise land in the main session prompt under the passthrough preset.
      "- id: system-prompt",
      "  config:",
      "    personaPrefix: ''",
      "",
      // D-14: 0.3's `tool-fs` registers `apply_patch` by default (`applyPatch`
      // defaults to the value of `edit`).
      "- id: tool-fs",
      "  config:",
      "    applyPatch: false",
      "",
      // D-15: `dsh-sdk-app` inserts action cards, recommendations and `tool-cordis`
      // (which exposes `cordis_inspect` to the model).
      "- id: action-cards",
      "  disabled: true",
      "- id: creation-recommendations",
      "  disabled: true",
      "- id: plugin-recommendations",
      "  disabled: true",
      "- id: tool-cordis",
      "  disabled: true",
      "",
      // Cold start: `dsh-sdk-app` sets startupWaitMs: 5000, so initialize waits
      // the full window for MCP servers whose first connection never completes
      // (an unreachable remote MCP). Wait only briefly; servers that connect
      // later join the tool list without holding the first prompt hostage.
      "- id: sdk-jsonrpc-server",
      "  config:",
      DSH_MAX_TOKENS_AS_SUCCESS,
      `    startupWaitMs: ${Math.max(0, Math.floor(options.startupWaitMs ?? 1_000))}`,
      "",
    )
  }

  if (options.skillDirs && options.skillDirs.length > 0) {
    // OctoAgent keeps skills in `~/.config/octo/skill` plus project
    // `.opencode/skill(s)` / `.claude/skills`; DSH's default roots only cover
    // `.dsh/skills` and `.agents/skills`, so they are added as custom roots.
    rows.push("- id: skill-filesystem", "  config:", "    customSkillDirs:")
    // 0.3's sdk-app patches this row with the dsh-doc catalog; our patch replaces the
    // whole config, so that entry has to be repeated (M10-B-2 #9).
    if (dsh03) rows.push(`      - ${DSH_DOC_SKILL_DIR}`)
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

  // D-035: OctoAgent's compaction policy mapped onto DSH's compaction-basic
  // configuration surface. Fields DSH cannot express (summary prompt, shrink
  // steps, ratio-based summary reserve) stay documented gaps. Only the keys
  // `compaction-basic` owns go on its row; the pruner keys go on theirs.
  const compaction = options.compaction
  if (compaction !== undefined) {
    const basic = [
      compaction.thresholdRatio === undefined ? undefined : `    thresholdRatio: ${compaction.thresholdRatio}`,
      compaction.retainRatio === undefined ? undefined : `    retainRatio: ${compaction.retainRatio}`,
      compaction.headroomTokens === undefined ? undefined : `    headroomTokens: ${compaction.headroomTokens}`,
      compaction.compactionRetries === undefined ? undefined : `    compactionRetries: ${compaction.compactionRetries}`,
      compaction.maxOverflowRetries === undefined ? undefined : `    maxOverflowRetries: ${compaction.maxOverflowRetries}`,
      compaction.maxTokens === undefined ? undefined : `    maxTokens: ${compaction.maxTokens}`,
      compaction.auto === undefined ? undefined : `    auto: ${compaction.auto}`,
    ].filter((line): line is string => line !== undefined)
    if (compaction.modelPolicies !== undefined && compaction.modelPolicies.length > 0) {
      basic.push("    modelPolicies:")
      for (const policy of compaction.modelPolicies) {
        basic.push(`      - provider: ${JSON.stringify(policy.provider)}`, `        model: ${JSON.stringify(policy.model)}`)
        if (policy.thresholdRatio !== undefined) basic.push(`        thresholdRatio: ${policy.thresholdRatio}`)
        if (policy.retainTokens !== undefined) basic.push(`        retainTokens: ${policy.retainTokens}`)
        if (policy.headroomTokens !== undefined) basic.push(`        headroomTokens: ${policy.headroomTokens}`)
      }
    }
    if (basic.length > 0) rows.push("- id: compaction-basic", "  config:", ...basic, "")
  }

  if (compaction?.prune === false) {
    // In-tree `compaction.prune: false` turns the per-turn tool-output
    // pruning off; DSH's pruner is the equivalent model-free pass.
    rows.push("- id: tool-result-pruner", "  disabled: true", "")
  } else if (compaction?.pruneThresholdChars !== undefined) {
    const chars = compaction.pruneThresholdChars
    rows.push(
      "- id: tool-result-pruner",
      "  config:",
      `    thresholdChars: ${chars}`,
      `    headChars: ${Math.floor(chars / 2)}`,
      `    tailChars: ${Math.min(1024, Math.floor(chars / 8))}`,
      "",
    )
  }

  const patch = rows.join("\n")
  const requiredIds = new Set<string>([
    "session-controller",
    "workspace-controller",
    "session-stats",
    "session-turn-outline",
    "session-log-export",
    "workspace-changes",
    "hmr",
    // Compaction and its human command are the product's context management;
    // a disable record in the patch must not silently remove them.
    "compaction-basic",
    "command-compact",
  ])
  if (dsh03) {
    requiredIds.add("preset-octo-passthrough")
    requiredIds.add("agent-preset-registry")
    requiredIds.add("tool-plugin-market")
  }
  if (options.agentPresets && !dsh03) requiredIds.add("agent-preset-registry")
  if (options.mcpManager && !dsh03) requiredIds.add("mcp-manager")
  for (const plugin of options.plugins) {
    if (!plugin.mountOnly) requiredIds.add(plugin.id ?? slug(plugin.name))
  }

  const packagePath = path.join(profileDir, "package.json")
  const cordisPath = path.join(profileDir, "cordis.yml")
  const patchPath = path.join(profileDir, "cordis.patch.yml")
  const existingPackage = await readOptional(packagePath)
  const existingCordis = await readOptional(cordisPath)
  const existingPatch = await readOptional(patchPath)
  const packageResult =
    existingPackage === undefined
      ? { text: JSON.stringify(generatedPackage, null, 2), changed: true }
      : mergeProfilePackage(existingPackage, generatedPackage, bundles)
  const patchResult =
    existingPatch === undefined
      ? { text: patch, changed: true }
      : mergeProfilePatch(existingPatch, patch, requiredIds)
  const cordisResult =
    existingCordis === undefined ? { text: "[]\n", changed: true } : { text: existingCordis, changed: false }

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
      // Windows needs a junction rather than a symlink: creating symlinks as a
      // regular user fails with EPERM, which would break profile startup.
      await symlink(plugin.path, target, process.platform === "win32" ? "junction" : "dir")
    } catch (error) {
      throw new Error(`cannot link ${plugin.name} into the DSH profile: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (!packageResult.changed && !cordisResult.changed && !patchResult.changed) {
    return { profileDir, patch: patchResult.text }
  }

  if (packageResult.changed && existingPackage !== undefined) {
    await backupProfileFile(profileDir, packagePath, existingPackage)
  }
  if (patchResult.changed && existingPatch !== undefined) {
    await backupProfileFile(profileDir, patchPath, existingPatch)
  }

  try {
    if (packageResult.changed) await writeAtomic(packagePath, packageResult.text)
    if (cordisResult.changed) await writeAtomic(cordisPath, cordisResult.text)
    if (patchResult.changed) await writeAtomic(patchPath, patchResult.text)
  } catch (error) {
    if (packageResult.changed) await restoreProfileFile(packagePath, existingPackage)
    if (cordisResult.changed) await restoreProfileFile(cordisPath, existingCordis)
    if (patchResult.changed) await restoreProfileFile(patchPath, existingPatch)
    throw error
  }

  return { profileDir, patch: patchResult.text }
}

/**
 * Version of the DSH installation `dshBin` belongs to (`<dsh>/lib/bin.js` →
 * `<dsh>/package.json`). Returns undefined when it cannot be read, which keeps the
 * 0.2 row shape — the safe default, since 0.2 is what the shipped build bundles.
 */
export async function readDshVersion(dshBin: string): Promise<string | undefined> {
  try {
    const raw = await readFile(path.resolve(dshBin, "..", "..", "package.json"), "utf8")
    const version = (JSON.parse(raw) as { version?: unknown }).version
    return typeof version === "string" ? version : undefined
  } catch {
    return undefined
  }
}

export async function readProfilePatch(dshHome: string, profile: string) {
  return readFile(path.join(dshHome, "profiles", profile, "cordis.patch.yml"), "utf8")
}
