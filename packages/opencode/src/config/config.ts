import * as Log from "@opencode-ai/core/util/log"
import path from "path"
import { pathToFileURL } from "url"
import os from "os"
import z from "zod"
import { mergeDeep } from "remeda"
import { Global } from "@opencode-ai/core/global"
import fsNode from "fs/promises"
import { NamedError } from "@opencode-ai/core/util/error"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Auth } from "../auth"
import { Env } from "../env"
import { applyEdits, modify } from "jsonc-parser"
import { type InstanceContext } from "../project/instance"
import { InstallationLocal, InstallationVersion } from "@opencode-ai/core/installation/version"
import { existsSync } from "fs"
import { Account } from "@/account/account"
import { isRecord } from "@/util/record"
import type { ConsoleState } from "./console-state"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { InstanceState } from "@/effect/instance-state"
import { MemoryConfigReload } from "@/memory/config-reload"
import { Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { containsPath } from "../project/instance-context"
import { zod } from "@/util/effect-zod"
import { elapsedMs, PerfPrefix, perfInfo } from "@/util/perf"
import { NonNegativeInt, PositiveInt, withStatics, type DeepMutable } from "@/util/schema"
import { ConfigAgent } from "./agent"
import { ConfigAliases } from "./aliases"
import { ConfigCommand } from "./command"
import { ConfigFormatter } from "./formatter"
import { ConfigLayout } from "./layout"
import { ConfigLSP } from "./lsp"
import { ConfigManaged } from "./managed"
import { ConfigMCP } from "./mcp"
import { ConfigMemory } from "./memory"
import { ConfigModelStatus } from "./model-status"
import { ConfigModelRouting } from "./model-routing"
import * as BuiltinMCP from "./builtin-mcp"
import { ConfigModelID } from "./model-id"
import { ConfigParse } from "./parse"
import { ConfigPaths } from "./paths"
import { ConfigPermission } from "./permission"
import { ConfigPlugin } from "./plugin"
import * as PluginSdkSeed from "./plugin-sdk-seed"
import { ConfigProvider } from "./provider"
import { ConfigServer } from "./server"
import { ConfigSkills } from "./skills"
import { ConfigVariable } from "./variable"
import { Npm } from "@opencode-ai/core/npm"

const log = Log.create({ service: "config" })

// waitForDependencies 兜底超时:registry 不可达时 npm 重试退避可达 ~5 分钟,期间 instance
// bootstrap 卡死。超时后放行(detached 安装 fiber 不受影响,继续后台跑,结果落盘由下次
// 启动收敛)。可用 OPENCODE_DEPENDENCY_WAIT_TIMEOUT 覆盖(格式如 "30 seconds",测试注入短值)。
const dependencyWaitTimeout = () =>
  Option.getOrElse(
    Duration.fromInput((process.env.OPENCODE_DEPENDENCY_WAIT_TIMEOUT ?? "30 seconds") as Duration.Input),
    () => Duration.seconds(30),
  )

// Custom merge function that concatenates array fields instead of replacing them
// Keep remeda's deep conditional merge type out of hot config-loading paths; TS profiling showed it dominates here.
function mergeConfig(target: Info, source: Info): Info {
  return mergeDeep(target, source) as Info
}

function mergeConfigConcatArrays(target: Info, source: Info): Info {
  const merged = mergeConfig(target, source)
  if (target.instructions && source.instructions) {
    merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
  }
  return merged
}

function normalizeLoadedConfig(data: unknown, source: string) {
  const normalized = ConfigAliases.normalize(data, source)
  if (!isRecord(normalized)) return normalized
  const copy = { ...normalized }
  const hadLegacy = "theme" in copy || "keybinds" in copy || "tui" in copy
  if (!hadLegacy) return copy
  delete copy.theme
  delete copy.keybinds
  delete copy.tui
  log.warn("tui keys in opencode config are deprecated; move them to tui.json", { path: source })
  return copy
}

async function substituteWellKnownRemoteConfig(input: { value: unknown; dir: string; source: string }) {
  if (!isRecord(input.value) || typeof input.value.url !== "string") return

  const url = await ConfigVariable.substitute({
    text: input.value.url,
    type: "virtual",
    dir: input.dir,
    source: input.source,
  })
  const headers = isRecord(input.value.headers)
    ? Object.fromEntries(
        await Promise.all(
          Object.entries(input.value.headers)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(async ([key, value]) => [
              key,
              await ConfigVariable.substitute({
                text: value,
                type: "virtual",
                dir: input.dir,
                source: input.source,
              }),
            ]),
        ),
      )
    : undefined

  return { url, headers }
}

async function resolveLoadedPlugins<T extends { plugin?: ConfigPlugin.Spec[] }>(config: T, filepath: string) {
  if (!config.plugin) return config
  for (let i = 0; i < config.plugin.length; i++) {
    // Normalize path-like plugin specs while we still know which config file declared them.
    // This prevents `./plugin.ts` from being reinterpreted relative to some later merge location.
    config.plugin[i] = await ConfigPlugin.resolvePluginSpec(config.plugin[i], filepath)
  }
  return config
}

export const Server = ConfigServer.Server.zod
export const Layout = ConfigLayout.Layout.zod
export type Layout = ConfigLayout.Layout

const LogLevelRef = Schema.Literals(["DEBUG", "INFO", "WARN", "ERROR"]).annotate({
  identifier: "LogLevel",
  description: "Log level",
})

// The Effect Schema is the canonical source of truth. The `.zod` compatibility
// surface is derived so existing Hono validators keep working without a parallel
// Zod definition.
//
// The walker emits `z.object({...})` which is non-strict by default. Config
// historically uses `.strict()` (additionalProperties: false in openapi.json),
// so layer that on after derivation.  Re-apply the Config ref afterward
// since `.strict()` strips the walker's meta annotation.
export const Info = Schema.Struct({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.optional(Schema.String).annotate({
    description: "Default shell to use for terminal and bash tool",
  }),
  logLevel: Schema.optional(LogLevelRef).annotate({ description: "Log level" }),
  server: Schema.optional(ConfigServer.Server).annotate({
    description: "Server configuration for opencode serve and web commands",
  }),
  command: Schema.optional(Schema.Record(Schema.String, ConfigCommand.Info)).annotate({
    description: "Command configuration, see https://opencode.ai/docs/commands",
  }),
  skills: Schema.optional(ConfigSkills.Info).annotate({ description: "Additional skill folder paths" }),
  watcher: Schema.optional(
    Schema.Struct({
      ignore: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
    }),
  ),
  artifact: Schema.optional(
    Schema.Struct({
      // 递归文件索引(如 @ 文件搜索)额外跳过的目录名。依赖/缓存/版本控制目录默认跳过,
      // dist/build/out 等构建产物默认不跳过,需要时在此显式追加。
      recursive_exclude: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
        description:
          "Additional directory names to skip when recursively listing artifacts (e.g. '@' file search). Dependency/cache/version-control directories are skipped by default; build output directories are not skipped unless listed here.",
      }),
      // 递归文件索引返回的文件数上限(项目级 scope=project 生效)。默认 5000;调小可减轻
      // 大仓库下的列表体积与前端渲染压力,超限返回 truncated=true。
      recursive_limit: Schema.optional(Schema.Number).annotate({
        description:
          "Maximum number of files returned by the recursive artifact file index (project scope, e.g. '@' file search). Defaults to 5000. Lower it to reduce payload and rendering cost on huge repositories; exceeding the limit returns truncated=true.",
      }),
    }),
  ),
  snapshot: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable or disable snapshot tracking. When false, filesystem snapshots are not recorded and undoing or reverting will not undo/redo file changes. Defaults to true.",
  }),
  // User-facing plugin config is stored as Specs; provenance gets attached later while configs are merged.
  plugin: Schema.optional(Schema.mutable(Schema.Array(ConfigPlugin.Spec))),
  share: Schema.optional(Schema.Literals(["manual", "auto", "disabled"])).annotate({
    description:
      "Control sharing behavior:'manual' allows manual sharing via commands, 'auto' enables automatic sharing, 'disabled' disables all sharing",
  }),
  autoshare: Schema.optional(Schema.Boolean).annotate({
    description: "@deprecated Use 'share' field instead. Share newly created sessions automatically",
  }),
  autoupdate: Schema.optional(Schema.Union([Schema.Boolean, Schema.Literal("notify")])).annotate({
    description:
      "Automatically update to the latest version. Set to true to auto-update, false to disable, or 'notify' to show update notifications",
  }),
  disabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Disable providers that are loaded automatically",
  }),
  enabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "When set, ONLY these providers will be enabled. All other providers will be ignored",
  }),
  model: Schema.optional(ConfigModelID).annotate({
    description: "Model to use in the format of provider/model, eg anthropic/claude-2",
  }),
  modelRouting: Schema.optional(ConfigModelRouting.Info),
  small_model: Schema.optional(ConfigModelID).annotate({
    description: "Small model to use for tasks like title generation in the format of provider/model",
  }),
  default_agent: Schema.optional(Schema.String).annotate({
    description:
      "Default agent to use when none is specified. Must be a primary agent. Falls back to 'build' if not set or if the specified agent is invalid.",
  }),
  username: Schema.optional(Schema.String).annotate({
    description: "Custom username to display in conversations instead of system username",
  }),
  mode: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        build: Schema.optional(ConfigAgent.Info),
        plan: Schema.optional(ConfigAgent.Info),
      }),
      [Schema.Record(Schema.String, ConfigAgent.Info)],
    ),
  ).annotate({ description: "@deprecated Use `agent` field instead." }),
  agent: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        // primary
        plan: Schema.optional(ConfigAgent.Info),
        build: Schema.optional(ConfigAgent.Info),
        // subagent
        general: Schema.optional(ConfigAgent.Info),
        explore: Schema.optional(ConfigAgent.Info),
        // specialized
        title: Schema.optional(ConfigAgent.Info),
        summary: Schema.optional(ConfigAgent.Info),
        compaction: Schema.optional(ConfigAgent.Info),
      }),
      [Schema.Record(Schema.String, ConfigAgent.Info)],
    ),
  ).annotate({ description: "Agent configuration, see https://opencode.ai/docs/agents" }),
  provider: Schema.optional(Schema.Record(Schema.String, ConfigProvider.Info)).annotate({
    description: "Custom provider configurations and model overrides",
  }),
  mcp: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([
        ConfigMCP.Info,
        // Matches the legacy `{ enabled: false }` form used to disable a server.
        Schema.Struct({ enabled: Schema.Boolean }),
      ]),
    ),
  ).annotate({ description: "MCP (Model Context Protocol) server configurations" }),
  formatter: Schema.optional(ConfigFormatter.Info).annotate({
    description:
      "Enable or configure formatters. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  lsp: Schema.optional(ConfigLSP.Info).annotate({
    description:
      "Enable or configure LSP servers. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  instructions: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Additional instruction files or patterns to include",
  }),
  layout: Schema.optional(ConfigLayout.Layout).annotate({ description: "@deprecated Always uses stretch layout." }),
  permission: Schema.optional(ConfigPermission.Info),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  enterprise: Schema.optional(
    Schema.Struct({
      url: Schema.optional(Schema.String).annotate({ description: "Enterprise URL" }),
    }),
  ),
  tool_output: Schema.optional(
    Schema.Struct({
      max_lines: Schema.optional(PositiveInt).annotate({
        description: "Maximum lines of tool output before it is truncated and saved to disk (default: 2000)",
      }),
      max_bytes: Schema.optional(PositiveInt).annotate({
        description: "Maximum bytes of tool output before it is truncated and saved to disk (default: 51200)",
      }),
    }),
  ).annotate({
    description:
      "Thresholds for truncating tool output. When output exceeds either limit, the full text is written to the truncation directory and a preview is returned.",
  }),
  compaction: Schema.optional(
    Schema.Struct({
      auto: Schema.optional(Schema.Boolean).annotate({
        description: "Enable automatic compaction when context is full (default: true)",
      }),
      prune: Schema.optional(Schema.Boolean).annotate({
        description: "Enable pruning of old tool outputs (default: true)",
      }),
      tail_turns: Schema.optional(NonNegativeInt).annotate({
        description:
          "Maximum number of recent user turns, including their following assistant/tool responses, to keep verbatim during compaction. By default retention is limited only by the preserved token budget.",
      }),
      preserve_recent_tokens: Schema.optional(NonNegativeInt).annotate({
        description: "Maximum number of tokens from recent turns to preserve verbatim after compaction",
      }),
      reserved: Schema.optional(NonNegativeInt).annotate({
        description: "Token buffer for compaction. Leaves enough window to avoid overflow during compaction.",
      }),
    }),
  ),
  memory: Schema.optional(ConfigMemory.Info).annotate({
    description:
      "Cross-session auto memory: extraction, storage and injection of remembered notes (default: enabled)",
  }),
  model_status: Schema.optional(ConfigModelStatus.Info).annotate({
    description: "Model status awareness: request tracking, provider health probing and status events (default: enabled)",
  }),
  experimental: Schema.optional(
    Schema.Struct({
      disable_paste_summary: Schema.optional(Schema.Boolean),
      batch_tool: Schema.optional(Schema.Boolean).annotate({ description: "Enable the batch tool" }),
      openTelemetry: Schema.optional(Schema.Boolean).annotate({
        description: "Enable OpenTelemetry spans for AI SDK calls (using the 'experimental_telemetry' flag)",
      }),
      primary_tools: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
        description: "Tools that should only be available to primary agents.",
      }),
      continue_loop_on_deny: Schema.optional(Schema.Boolean).annotate({
        description: "Continue the agent loop when a tool call is denied",
      }),
      mcp_timeout: Schema.optional(PositiveInt).annotate({
        description: "Timeout in milliseconds for model context protocol (MCP) requests",
      }),
      autoContinue: Schema.optional(Schema.Boolean).annotate({
        description:
          "Auto-continue within the same turn when the model stream breaks mid-generation (default: enabled). Set false to keep the legacy terminal-error behavior.",
      }),
    }),
  ),
})
  .annotate({ identifier: "Config" })
  .pipe(
    withStatics((s) => ({
      zod: (zod(s) as unknown as z.ZodObject<any>).strict().meta({ ref: "Config" }) as unknown as z.ZodType<
        DeepMutable<Schema.Schema.Type<typeof s>>
      >,
    })),
  )

// Uses the shared `DeepMutable` from `@/util/schema`. See the definition
// there for why the local variant is needed over `Types.DeepMutable` from
// effect-smol (the upstream version collapses `unknown` to `{}`).
export type Info = DeepMutable<Schema.Schema.Type<typeof Info>> & {
  // plugin_origins is derived state, not a persisted config field. It keeps each winning plugin spec together
  // with the file and scope it came from so later runtime code can make location-sensitive decisions.
  plugin_origins?: ConfigPlugin.Origin[]
}

type State = {
  config: Info
  directories: string[]
  deps: Fiber.Fiber<void, never>[]
  consoleState: ConsoleState
}

export interface Interface {
  readonly get: () => Effect.Effect<Info>
  readonly getGlobal: () => Effect.Effect<Info>
  readonly getConsoleState: () => Effect.Effect<ConsoleState>
  readonly update: (config: Info) => Effect.Effect<void>
  readonly updateGlobal: (config: Info) => Effect.Effect<{
    info: Info
    changed: boolean
    changedKeys: string[]
    requiresInstanceDisposal: boolean
  }>
  readonly replaceGlobalProvider: (
    providerID: string,
    provider: ConfigProvider.Info,
  ) => Effect.Effect<{ info: Info; changed: boolean }>
  readonly invalidate: () => Effect.Effect<void>
  readonly directories: () => Effect.Effect<string[]>
  readonly waitForDependencies: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Config") {}

function globalConfigFile() {
  const names = ["octo.json", "octo.jsonc", "opencode.json", "opencode.jsonc", "config.json"]
  // 写入目标只认 octo 目录,绝不回退到 legacy opencode 目录:fork 写入的 memory 等
  // fork 独有键会让上游 opencode 的严格校验(unrecognized_keys)丢弃其全部全局配置
  for (const name of names) {
    const file = path.join(Global.Path.octoConfig, name)
    if (existsSync(file)) return file
  }
  return path.join(Global.Path.octoConfig, names[0])
}

function patchJsonc(input: string, patch: unknown, path: string[] = []): string {
  if (!isRecord(patch)) {
    const edits = modify(input, path, patch, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
      },
    })
    return applyEdits(input, edits)
  }

  return Object.entries(patch).reduce((result, [key, value]) => patchJsonc(result, value, [...path, key]), input)
}

function writable(info: Info) {
  const { plugin_origins: _plugin_origins, ...next } = info
  return next
}

function writableGlobal(info: Info) {
  const next = writable(info)
  // When a user changes config from a value back to default in the Desktop app, we don't want to leave a blank `"shell": "",` key
  if ("shell" in next && next.shell === "") return { ...next, shell: undefined }
  return next
}

export const ConfigDirectoryTypoError = NamedError.create(
  "ConfigDirectoryTypoError",
  z.object({
    path: z.string(),
    dir: z.string(),
    suggestion: z.string(),
  }),
)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const authSvc = yield* Auth.Service
    const accountSvc = yield* Account.Service
    const env = yield* Env.Service
    const npmSvc = yield* Npm.Service
    const flock = yield* EffectFlock.Service

    const readConfigFile = (filepath: string) => fs.readFileStringSafe(filepath).pipe(Effect.orDie)

    const loadConfig = Effect.fnUntraced(function* (
      text: string,
      options: { path: string } | { dir: string; source: string },
      configLoadId = "-",
    ) {
      const source = "path" in options ? options.path : options.source
      const substituteStartedAt = performance.now()
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute(
          "path" in options ? { text, type: "path", path: options.path } : { text, type: "virtual", ...options },
        ),
      )
      perfInfo(PerfPrefix.config, "file.substitute.complete", {
        configLoadId,
        source,
        durationMs: elapsedMs(substituteStartedAt),
      })
      const parseStartedAt = performance.now()
      const parsed = ConfigParse.jsonc(expanded, source)
      const data = ConfigParse.effectSchema(Info, normalizeLoadedConfig(parsed, source), source)
      perfInfo(PerfPrefix.config, "file.parse.complete", {
        configLoadId,
        source,
        durationMs: elapsedMs(parseStartedAt),
      })
      if (!("path" in options)) return data

      const pluginsStartedAt = performance.now()
      yield* Effect.promise(() => resolveLoadedPlugins(data, options.path))
      perfInfo(PerfPrefix.config, "file.plugins.complete", {
        configLoadId,
        source,
        durationMs: elapsedMs(pluginsStartedAt),
      })
      if (!data.$schema) {
        data.$schema = "https://opencode.ai/config.json"
        const updated = text.replace(/^\s*\{/, '{\n  "$schema": "https://opencode.ai/config.json",')
        const writeStartedAt = performance.now()
        yield* fs.writeFileString(options.path, updated).pipe(Effect.catch(() => Effect.void))
        perfInfo(PerfPrefix.config, "file.schema_write.complete", {
          configLoadId,
          source,
          durationMs: elapsedMs(writeStartedAt),
        })
      }
      return data
    })

    const loadFile = Effect.fnUntraced(function* (filepath: string, configLoadId = "-") {
      const startedAt = performance.now()
      perfInfo(PerfPrefix.config, "file.start", { configLoadId, path: filepath })
      const readStartedAt = performance.now()
      const text = yield* readConfigFile(filepath)
      perfInfo(PerfPrefix.config, "file.read.complete", {
        configLoadId,
        path: filepath,
        exists: !!text,
        bytes: text?.length ?? 0,
        durationMs: elapsedMs(readStartedAt),
      })
      if (!text) {
        perfInfo(PerfPrefix.config, "file.complete", {
          configLoadId,
          path: filepath,
          skipped: "missing",
          durationMs: elapsedMs(startedAt),
        })
        return {} as Info
      }
      const data = yield* loadConfig(text, { path: filepath }, configLoadId)
      perfInfo(PerfPrefix.config, "file.complete", {
        configLoadId,
        path: filepath,
        durationMs: elapsedMs(startedAt),
      })
      return data
    })

    const loadGlobal = Effect.fnUntraced(function* () {
      const configLoadId = crypto.randomUUID()
      const startedAt = performance.now()
      perfInfo(PerfPrefix.config, "global.start", { configLoadId })
      let result: Info = {}
      // Load from opencode config directory (lower priority)
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "config.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "octo.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "octo.jsonc"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "opencode.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.config, "opencode.jsonc"), configLoadId))
      // Load from octo config directory (higher priority, overrides above)
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.octoConfig, "config.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.octoConfig, "octo.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.octoConfig, "octo.jsonc"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.octoConfig, "opencode.json"), configLoadId))
      result = mergeConfig(result, yield* loadFile(path.join(Global.Path.octoConfig, "opencode.jsonc"), configLoadId))

      const legacy = path.join(Global.Path.config, "config")
      if (existsSync(legacy)) {
        yield* Effect.promise(() =>
          import(pathToFileURL(legacy).href, { with: { type: "toml" } })
            .then(async (mod) => {
              const { provider, model, ...rest } = mod.default
              if (provider && model) result.model = `${provider}/${model}`
              result["$schema"] = "https://opencode.ai/config.json"
              result = mergeConfig(result, rest)
              await fsNode.writeFile(path.join(Global.Path.config, "config.json"), JSON.stringify(result, null, 2))
              await fsNode.unlink(legacy)
            })
            .catch(() => {}),
        )
      }

      // Merge built-in MCP servers as lowest-priority defaults
      const builtinMcp = BuiltinMCP.BUILTIN_MCP_SERVERS as unknown as Record<string, ConfigMCP.Info>
      const userMcp = result.mcp ?? {}
      result.mcp = { ...builtinMcp, ...userMcp } as any
      // [octo:mcp] 启动时记录内建 MCP 生效配置，便于内网用构建产物确认连的是 beta 还是 prod。
      // uxr-tool 地址由环境变量 OCTO_UXR_MCP_URL 控制（见 builtin-mcp.ts），source 标明取的是 env 还是默认 beta。
      const uxr = builtinMcp["uxr-tool"] as (ConfigMCP.Info & { type: "remote" }) | undefined
      const userOverridesUxr = "uxr-tool" in userMcp
      log.info("[octo:mcp] builtin-config", {
        server: "uxr-tool",
        url: uxr?.url,
        source: BuiltinMCP.UXR_MCP_URL_SOURCE,
        proxy: uxr?.proxy,
        timeout: uxr?.timeout,
        enabled: uxr?.enabled,
        userOverridesUxr, // 用户 opencode.json 若也配了 uxr-tool 会覆盖内建（此时实际生效以用户配置为准）
      })
      perfInfo(PerfPrefix.config, "global.complete", {
        configLoadId,
        durationMs: elapsedMs(startedAt),
      })

      return result
    })

    const [cachedGlobal, invalidateGlobal] = yield* Effect.cachedInvalidateWithTTL(
      loadGlobal().pipe(
        Effect.tapError((error) =>
          Effect.sync(() => log.error("failed to load global config, using defaults", { error: String(error) })),
        ),
        Effect.orElseSucceed((): Info => ({})),
      ),
      Duration.infinity,
    )

    const getGlobal = Effect.fn("Config.getGlobal")(function* () {
      return yield* cachedGlobal
    })

    const ensureGitignore = Effect.fn("Config.ensureGitignore")(function* (dir: string) {
      const gitignore = path.join(dir, ".gitignore")
      const hasIgnore = yield* fs.existsSafe(gitignore)
      if (!hasIgnore) {
        yield* fs
          .writeFileString(
            gitignore,
            ["node_modules", "package.json", "package-lock.json", "bun.lock", ".gitignore"].join("\n"),
          )
          .pipe(
            Effect.catchIf(
              (e) => e.reason._tag === "PermissionDenied",
              () => Effect.void,
            ),
          )
      }
    })

    const loadInstanceState = Effect.fn("Config.loadInstanceState")(
      function* (ctx: InstanceContext) {
        const auth = yield* authSvc.all().pipe(Effect.orDie)

        let result: Info = {}
        const consoleManagedProviders = new Set<string>()
        let activeOrgName: string | undefined

        const pluginScopeForSource = Effect.fnUntraced(function* (source: string) {
          if (source.startsWith("http://") || source.startsWith("https://")) return "global"
          if (source === "OPENCODE_CONFIG_CONTENT") return "local"
          if (containsPath(source, ctx)) return "local"
          return "global"
        })

        const mergePluginOrigins = Effect.fnUntraced(function* (
          source: string,
          // mergePluginOrigins receives raw Specs from one config source, before provenance for this merge step
          // is attached.
          list: ConfigPlugin.Spec[] | undefined,
          // Scope can be inferred from the source path, but some callers already know whether the config should
          // behave as global or local and can pass that explicitly.
          kind?: ConfigPlugin.Scope,
        ) {
          if (!list?.length) return
          const hit = kind ?? (yield* pluginScopeForSource(source))
          // Merge newly seen plugin origins with previously collected ones, then dedupe by plugin identity while
          // keeping the winning source/scope metadata for downstream installs, writes, and diagnostics.
          const plugins = ConfigPlugin.deduplicatePluginOrigins([
            ...(result.plugin_origins ?? []),
            ...list.map((spec) => ({ spec, source, scope: hit })),
          ])
          result.plugin = plugins.map((item) => item.spec)
          result.plugin_origins = plugins
        })

        const merge = (source: string, next: Info, kind?: ConfigPlugin.Scope) => {
          result = mergeConfigConcatArrays(result, next)
          return mergePluginOrigins(source, next.plugin, kind)
        }

        // 禁用 well-known 远程配置获取（避免 Cloudflare 连接）
        // for (const [key, value] of Object.entries(auth)) {
        // if (value.type === "wellknown") {
        // const url = key.replace(/\/+$/, "")
        // process.env[value.key] = value.token
        // log.debug("fetching remote config", { url: `${url}/.well-known/opencode` })
        // const response = yield* Effect.promise(() => fetch(`${url}/.well-known/opencode`))
        // if (!response.ok) {
        // throw new Error(`failed to fetch remote config from ${url}: ${response.status}`)
        // }
        // const wellknown = (yield* Effect.promise(() => response.json())) as {
        // config?: Record<string, unknown>
        // remote_config?: unknown
        // }
        // const remote = yield* Effect.promise(() =>
        // substituteWellKnownRemoteConfig({
        // value: wellknown.remote_config,
        // dir: url,
        // source: `${url}/.well-known/opencode`,
        // }),
        // )
        // const fetchedConfig = remote
        // ? ((yield* Effect.promise(async () => {
        // log.debug("fetching remote config", { url: remote.url })
        // const response = await fetch(remote.url, { headers: remote.headers })
        // if (!response.ok)
        // throw new Error(`failed to fetch remote config from ${remote.url}: ${response.status}`)
        // const data = await response.json()
        // return isRecord(data) && isRecord(data.config) ? data.config : data
        // })) as Record<string, unknown>)
        // : {}
        // const remoteConfig = mergeConfig(wellknown.config ?? {}, fetchedConfig as Info)
        // if (!remoteConfig.$schema) remoteConfig.$schema = "https://opencode.ai/config.json"
        // const source = `${url}/.well-known/opencode`
        // const next = yield* loadConfig(JSON.stringify(remoteConfig), {
        // dir: path.dirname(source),
        // source,
        // })
        // yield* merge(source, next, "global")
        // log.debug("loaded remote config from well-known", { url })
        //   }
        // }

        const global = yield* getGlobal()
        yield* merge(Global.Path.config, global, "global")

        if (Flag.OPENCODE_CONFIG) {
          yield* merge(Flag.OPENCODE_CONFIG, yield* loadFile(Flag.OPENCODE_CONFIG))
          log.debug("loaded custom config", { path: Flag.OPENCODE_CONFIG })
        }

        if (!Flag.OPENCODE_DISABLE_PROJECT_CONFIG) {
          for (const name of ["opencode", "octo"]) {
            for (const file of yield* ConfigPaths.files(name, ctx.directory, ctx.worktree).pipe(Effect.orDie)) {
              yield* merge(file, yield* loadFile(file), "local")
            }
          }
        }

        result.agent = result.agent || {}
        result.mode = result.mode || {}
        result.plugin = result.plugin || []

        const directories = yield* ConfigPaths.directories(ctx.directory, ctx.worktree)

        if (Flag.OPENCODE_CONFIG_DIR) {
          log.debug("loading config from OPENCODE_CONFIG_DIR", { path: Flag.OPENCODE_CONFIG_DIR })
        }

        const deps: Fiber.Fiber<void, never>[] = []

        for (const dir of directories) {
          if (dir.endsWith(".octo") || dir.endsWith(".opencode") || dir === Flag.OPENCODE_CONFIG_DIR) {
            for (const file of ["opencode.json", "opencode.jsonc", "octo.json", "octo.jsonc"]) {
              const source = path.join(dir, file)
              log.debug(`loading config from ${source}`)
              yield* merge(source, yield* loadFile(source))
              result.agent ??= {}
              result.mode ??= {}
              result.plugin ??= []
            }
          }

          yield* ensureGitignore(dir).pipe(Effect.orDie)

          const dep = yield* PluginSdkSeed.install(
            { npm: npmSvc, fs, flock },
            dir,
            {
              add: [
                {
                  name: "@opencode-ai/plugin",
                  version: InstallationLocal ? undefined : InstallationVersion,
                },
              ],
            },
          ).pipe(
              Effect.exit,
              Effect.tap((exit) =>
                Exit.isFailure(exit)
                  ? Effect.sync(() => {
                      log.warn("background dependency install failed", { dir, error: String(exit.cause) })
                    })
                  : Effect.void,
              ),
              Effect.asVoid,
              Effect.forkDetach,
            )
          deps.push(dep)

          result.command = mergeDeep(result.command ?? {}, yield* Effect.promise(() => ConfigCommand.load(dir)))
          result.agent = mergeDeep(result.agent ?? {}, (yield* Effect.promise(() => ConfigAgent.load(dir))) as typeof result.agent)
          result.agent = mergeDeep(result.agent ?? {}, (yield* Effect.promise(() => ConfigAgent.loadMode(dir))) as typeof result.agent)
          // Auto-discovered plugins under `.opencode/plugin(s)` are already local files, so ConfigPlugin.load
          // returns normalized Specs and we only need to attach origin metadata here.
          const list = yield* Effect.promise(() => ConfigPlugin.load(dir))
          yield* mergePluginOrigins(dir, list)
        }

        if (process.env.OPENCODE_CONFIG_CONTENT) {
          const source = "OPENCODE_CONFIG_CONTENT"
          const next = yield* loadConfig(process.env.OPENCODE_CONFIG_CONTENT, {
            dir: ctx.directory,
            source,
          })
          yield* merge(source, next, "local")
          log.debug("loaded custom config from OPENCODE_CONFIG_CONTENT")
        }

        // 禁用远程账户配置获取（避免 Cloudflare 连接）
        // const activeAccount = Option.getOrUndefined(
        // yield* accountSvc.active().pipe(Effect.catch(() => Effect.succeed(Option.none()))),
        // )
        // if (activeAccount?.active_org_id) {
        // const accountID = activeAccount.id
        // const orgID = activeAccount.active_org_id
        // const url = activeAccount.url
        // yield* Effect.gen(function* () {
        // const [configOpt, tokenOpt] = yield* Effect.all(
        // [accountSvc.config(accountID, orgID), accountSvc.token(accountID)],
        // { concurrency: 2 },
        // )
        // if (Option.isSome(tokenOpt)) {
        // process.env["OPENCODE_CONSOLE_TOKEN"] = tokenOpt.value
        // yield* env.set("OPENCODE_CONSOLE_TOKEN", tokenOpt.value)
        // }
        // }

        // if (Option.isSome(configOpt)) {
        //   const source = `${url}/api/config`
        //   const next = yield* loadConfig(JSON.stringify(configOpt.value), {
        //     dir: path.dirname(source),
        //     source,
        //   })
        //   for (const providerID of Object.keys(next.provider ?? {})) {
        //     consoleManagedProviders.add(providerID)
        //   }
        //   yield* merge(source, next, "global")
        // }
        // }).pipe(
        //   Effect.withSpan("Config.loadActiveOrgConfig"),
        //   Effect.catch((err) => {
        //     log.debug("failed to fetch remote account config", {
        //       error: err instanceof Error ? err.message : String(err),
        //     })
        //     return Effect.void
        //   }),
        // )
        // }

        const managedDir = ConfigManaged.managedConfigDir()
        if (existsSync(managedDir)) {
          for (const file of ["opencode.json", "opencode.jsonc"]) {
            const source = path.join(managedDir, file)
            yield* merge(source, yield* loadFile(source), "global")
          }
        }

        // macOS managed preferences (.mobileconfig deployed via MDM) override everything
        const managed = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
        if (managed) {
          result = mergeConfigConcatArrays(
            result,
            yield* loadConfig(managed.text, {
              dir: path.dirname(managed.source),
              source: managed.source,
            }),
          )
        }

        for (const [name, mode] of Object.entries(result.mode ?? {})) {
          result.agent = mergeDeep(result.agent ?? {}, {
            [name]: {
              ...mode,
              mode: "primary" as const,
            },
          })
        }

        if (Flag.OPENCODE_PERMISSION) {
          result.permission = mergeDeep(result.permission ?? {}, JSON.parse(Flag.OPENCODE_PERMISSION))
        }

        if (result.tools) {
          const perms: Record<string, ConfigPermission.Action> = {}
          for (const [tool, enabled] of Object.entries(result.tools)) {
            const action: ConfigPermission.Action = enabled ? "allow" : "deny"
            if (tool === "write" || tool === "edit" || tool === "patch") {
              perms.edit = action
              continue
            }
            perms[tool] = action
          }
          result.permission = mergeDeep(perms, result.permission ?? {})
        }

        if (!result.username) result.username = os.userInfo().username

        if (result.autoshare === true && !result.share) {
          result.share = "auto"
        }

        if (Flag.OPENCODE_DISABLE_AUTOCOMPACT) {
          result.compaction = { ...result.compaction, auto: false }
        }
        if (Flag.OPENCODE_DISABLE_PRUNE) {
          result.compaction = { ...result.compaction, prune: false }
        }

        return {
          config: result,
          directories,
          deps,
          consoleState: {
            consoleManagedProviders: Array.from(consoleManagedProviders),
            activeOrgName,
            switchableOrgCount: 0,
          },
        }
      },
      Effect.provideService(AppFileSystem.Service, fs),
    )

    const state = yield* InstanceState.make<State>(
      Effect.fn("Config.state")(function* (ctx) {
        return yield* loadInstanceState(ctx).pipe(Effect.orDie)
      }),
    )

    const get = Effect.fn("Config.get")(function* () {
      return yield* InstanceState.use(state, (s) => s.config)
    })

    const directories = Effect.fn("Config.directories")(function* () {
      return yield* InstanceState.use(state, (s) => s.directories)
    })

    const getConsoleState = Effect.fn("Config.getConsoleState")(function* () {
      return yield* InstanceState.use(state, (s) => s.consoleState)
    })

    const waitForDependencies = Effect.fn("Config.waitForDependencies")(function* () {
      yield* InstanceState.useEffect(state, (s) =>
        Effect.forEach(s.deps, Fiber.join, { concurrency: "unbounded" }).pipe(
          Effect.timeout(dependencyWaitTimeout()),
          Effect.catchTag("TimeoutError", () =>
            Effect.sync(() => log.warn("dependency install timed out, proceeding")),
          ),
          Effect.asVoid,
        ),
      )
    })

    const update = Effect.fn("Config.update")(function* (config: Info) {
      const dir = yield* InstanceState.directory
      const file = path.join(dir, "config.json")
      const existing = yield* loadFile(file)
      yield* fs
        .writeFileString(file, JSON.stringify(mergeDeep(writable(existing), writable(config)), null, 2))
        .pipe(Effect.orDie)
    })

    const invalidate = Effect.fn("Config.invalidate")(function* () {
      yield* invalidateGlobal
      // 全局配置变更后,存活实例的 state.config 也要失效:memory-only 变更不销毁实例
      // (销毁会中断进行中的会话),不失效会让 config.get() 继续返回旧值——
      // 记忆开关/预算/提取间隔等运行时读取的字段在进程重启前都不生效
      yield* InstanceState.invalidateAll(state)
    })

    const updateGlobal = Effect.fn("Config.updateGlobal")(function* (config: Info) {
      const file = globalConfigFile()
      const before = (yield* readConfigFile(file)) ?? "{}"
      const canonical = ConfigAliases.canonicalize(before, file)
      const patch = writableGlobal(config)

      // 诊断日志: 写入目标文件路径 + patch 内容, 用于判断写入路径与 Provider.list 读取路径是否一致
      console.log("[config.updateGlobal]", {
        file,
        patch_provider_keys: Object.keys(patch.provider ?? {}),
        patch_opencode_options: (patch.provider as Record<string, unknown>)?.opencode
          ? Object.keys(((patch.provider as Record<string, { options?: Record<string, unknown> }>).opencode).options ?? {})
          : undefined,
        patch_bpit_options: (patch.provider as Record<string, unknown>)?.bpit
          ? Object.keys(((patch.provider as Record<string, { options?: Record<string, unknown> }>).bpit).options ?? {})
          : undefined,
        patch_disabled_providers: patch.disabled_providers,
        t: Date.now(),
      })

      let next: Info
      let changed: boolean
      // 写入前的有效配置:与 next 逐顶层键比较,得到本次写入实际改变了哪些字段。
      // 调用方据此决定是否需要销毁实例(运行时读取的字段如 memory 变更无需销毁)
      const existing = ConfigParse.effectSchema(Info, ConfigParse.jsonc(canonical, file), file)
      if (!file.endsWith(".jsonc")) {
        const merged = mergeDeep(writable(existing), patch)
        const serialized = JSON.stringify(merged, null, 2)
        changed = serialized !== before
        if (changed) yield* fs.writeFileString(file, serialized).pipe(Effect.orDie)
        next = merged
      } else {
        const updated = patchJsonc(canonical, patch)
        next = ConfigParse.effectSchema(Info, ConfigParse.jsonc(updated, file), file)
        changed = updated !== before
        if (changed) yield* fs.writeFileString(file, updated).pipe(Effect.orDie)
      }

      if (changed) yield* invalidate()
      const beforeWritable = writable(existing) as Record<string, unknown>
      const afterWritable = writable(next) as Record<string, unknown>
      const changedKeys = [...new Set([...Object.keys(beforeWritable), ...Object.keys(afterWritable)])].filter(
        (key) => JSON.stringify(beforeWritable[key]) !== JSON.stringify(afterWritable[key]),
      )
      const requiresInstanceDisposal = MemoryConfigReload.needsInstanceDisposal(changedKeys, beforeWritable, afterWritable)
      return { info: next, changed, changedKeys, requiresInstanceDisposal }
    })

    const replaceGlobalProvider = Effect.fn("Config.replaceGlobalProvider")(function* (
      providerID: string,
      provider: ConfigProvider.Info,
    ) {
      const file = globalConfigFile()
      const before = (yield* readConfigFile(file)) ?? "{}"
      const canonical = ConfigAliases.canonicalize(before, file)
      const existing = ConfigParse.effectSchema(Info, ConfigParse.jsonc(canonical, file), file)
      const next = {
        ...writable(existing),
        provider: {
          ...existing.provider,
          [providerID]: provider,
        },
      }
      const updated = file.endsWith(".jsonc")
        ? applyEdits(
            canonical,
            modify(canonical, ["provider", providerID], provider, {
              formattingOptions: {
                insertSpaces: true,
                tabSize: 2,
              },
            }),
          )
        : JSON.stringify(next, null, 2)
      const changed = updated !== before
      if (changed) yield* fs.writeFileString(file, updated).pipe(Effect.orDie)
      if (changed) yield* invalidate()
      return { info: next, changed }
    })

    return Service.of({
      get,
      getGlobal,
      getConsoleState,
      update,
      updateGlobal,
      replaceGlobalProvider,
      invalidate,
      directories,
      waitForDependencies,
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provide(AppFileSystem.defaultLayer),
  Layer.provide(Env.defaultLayer),
  Layer.provide(Auth.defaultLayer),
  Layer.provide(Account.defaultLayer),
  Layer.provide(Npm.defaultLayer),
)

export * as Config from "./config"
