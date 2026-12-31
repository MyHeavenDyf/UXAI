import { Config } from "effect"
import { InstallationChannel } from "../installation/version"

function truthy(key: string) {
  const value = process.env[key]?.toLowerCase()
  return value === "true" || value === "1"
}

function falsy(key: string) {
  const value = process.env[key]?.toLowerCase()
  return value === "false" || value === "0"
}

// Channels that default to the new effect-httpapi server backend. The legacy
// hono backend remains the default for stable (`prod`/`latest`) installs.
const HTTPAPI_DEFAULT_ON_CHANNELS = new Set(["dev", "beta", "local"])

function number(key: string) {
  const value = process.env[key]
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

const OPENCODE_EXPERIMENTAL = truthy("OPENCODE_EXPERIMENTAL")
const OPENCODE_DISABLE_CLAUDE_CODE = truthy("OPENCODE_DISABLE_CLAUDE_CODE")
const OPENCODE_DISABLE_CLAUDE_CODE_SKILLS =
  OPENCODE_DISABLE_CLAUDE_CODE || truthy("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS")
const copy = process.env["OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT"]

export const Flag = {
  OTEL_EXPORTER_OTLP_ENDPOINT: process.env["OTEL_EXPORTER_OTLP_ENDPOINT"],
  OTEL_EXPORTER_OTLP_HEADERS: process.env["OTEL_EXPORTER_OTLP_HEADERS"],

  OPENCODE_AUTO_SHARE: truthy("OPENCODE_AUTO_SHARE"),
  OPENCODE_AUTO_HEAP_SNAPSHOT: truthy("OPENCODE_AUTO_HEAP_SNAPSHOT"),
  OPENCODE_GIT_BASH_PATH: process.env["OPENCODE_GIT_BASH_PATH"],
  OPENCODE_CONFIG: process.env["OPENCODE_CONFIG"],
  OPENCODE_CONFIG_CONTENT: process.env["OPENCODE_CONFIG_CONTENT"],
  OPENCODE_DISABLE_AUTOUPDATE: truthy("OPENCODE_DISABLE_AUTOUPDATE"),
  OPENCODE_ALWAYS_NOTIFY_UPDATE: truthy("OPENCODE_ALWAYS_NOTIFY_UPDATE"),
  OPENCODE_DISABLE_PRUNE: truthy("OPENCODE_DISABLE_PRUNE"),
  OPENCODE_DISABLE_TERMINAL_TITLE: truthy("OPENCODE_DISABLE_TERMINAL_TITLE"),
  OPENCODE_SHOW_TTFD: truthy("OPENCODE_SHOW_TTFD"),
  OPENCODE_PERMISSION: process.env["OPENCODE_PERMISSION"],
  OPENCODE_DISABLE_DEFAULT_PLUGINS: truthy("OPENCODE_DISABLE_DEFAULT_PLUGINS"),
  OPENCODE_DISABLE_LSP_DOWNLOAD: truthy("OPENCODE_DISABLE_LSP_DOWNLOAD"),
  OPENCODE_ENABLE_EXPERIMENTAL_MODELS: truthy("OPENCODE_ENABLE_EXPERIMENTAL_MODELS"),
  OPENCODE_DISABLE_AUTOCOMPACT: truthy("OPENCODE_DISABLE_AUTOCOMPACT"),
  OPENCODE_DISABLE_AUTO_CONTINUE: truthy("OPENCODE_DISABLE_AUTO_CONTINUE"),
  OPENCODE_DISABLE_MODELS_FETCH: truthy("OPENCODE_DISABLE_MODELS_FETCH"),
  OPENCODE_DISABLE_MOUSE: truthy("OPENCODE_DISABLE_MOUSE"),
  OPENCODE_DISABLE_CLAUDE_CODE,
  OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: OPENCODE_DISABLE_CLAUDE_CODE || truthy("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT"),
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS,
  OPENCODE_DISABLE_EXTERNAL_SKILLS: truthy("OPENCODE_DISABLE_EXTERNAL_SKILLS"),
  OPENCODE_FAKE_VCS: process.env["OPENCODE_FAKE_VCS"],
  OPENCODE_SERVER_PASSWORD: process.env["OPENCODE_SERVER_PASSWORD"],
  OPENCODE_SERVER_USERNAME: process.env["OPENCODE_SERVER_USERNAME"],
  OPENCODE_ENABLE_QUESTION_TOOL: truthy("OPENCODE_ENABLE_QUESTION_TOOL"),

  // Experimental
  OPENCODE_EXPERIMENTAL,
  OPENCODE_EXPERIMENTAL_FILEWATCHER: Config.boolean("OPENCODE_EXPERIMENTAL_FILEWATCHER").pipe(
    Config.withDefault(false),
  ),
  OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: Config.boolean("OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER").pipe(
    Config.withDefault(false),
  ),
  OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_ICON_DISCOVERY"),
  OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT:
    copy === undefined ? process.platform === "win32" : truthy("OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT"),
  OPENCODE_ENABLE_EXA: truthy("OPENCODE_ENABLE_EXA") || OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_EXA"),
  OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS: number("OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS"),
  OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX: number("OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX"),
  OPENCODE_EXPERIMENTAL_OXFMT: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_OXFMT"),
  OPENCODE_EXPERIMENTAL_LSP_TY: truthy("OPENCODE_EXPERIMENTAL_LSP_TY"),
  OPENCODE_EXPERIMENTAL_LSP_TOOL: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_LSP_TOOL"),
  OPENCODE_EXPERIMENTAL_PLAN_MODE: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_PLAN_MODE"),
  OPENCODE_EXPERIMENTAL_MARKDOWN: !falsy("OPENCODE_EXPERIMENTAL_MARKDOWN"),
  OPENCODE_MODELS_URL: process.env["OPENCODE_MODELS_URL"],
  OPENCODE_MODELS_PATH: process.env["OPENCODE_MODELS_PATH"],
  OPENCODE_DISABLE_EMBEDDED_WEB_UI: truthy("OPENCODE_DISABLE_EMBEDDED_WEB_UI"),
  OPENCODE_DB: process.env["OPENCODE_DB"],
  OPENCODE_DISABLE_CHANNEL_DB: truthy("OPENCODE_DISABLE_CHANNEL_DB"),
  OPENCODE_SKIP_MIGRATIONS: truthy("OPENCODE_SKIP_MIGRATIONS"),
  OPENCODE_STRICT_CONFIG_DEPS: truthy("OPENCODE_STRICT_CONFIG_DEPS"),

  OPENCODE_WORKSPACE_ID: process.env["OPENCODE_WORKSPACE_ID"],
  // Defaults to true on dev/beta/local channels so internal users exercise the
  // new effect-httpapi server backend. Stable (`prod`/`latest`) installs stay
  // on the legacy hono backend until the rollout is complete. An explicit env
  // var ("true"/"1" or "false"/"0") always wins, providing an opt-in for
  // stable users and an escape hatch for dev/beta users.
  OPENCODE_EXPERIMENTAL_HTTPAPI:
    truthy("OPENCODE_EXPERIMENTAL_HTTPAPI") ||
    (!falsy("OPENCODE_EXPERIMENTAL_HTTPAPI") && HTTPAPI_DEFAULT_ON_CHANNELS.has(InstallationChannel)),
  OPENCODE_EXPERIMENTAL_WORKSPACES: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_WORKSPACES"),
  OPENCODE_EXPERIMENTAL_EVENT_SYSTEM: OPENCODE_EXPERIMENTAL || truthy("OPENCODE_EXPERIMENTAL_EVENT_SYSTEM"),

  // Runtime switch (phase 8): `dsh` routes agent work to the DeepSeek Harness
  // runtime behind the Runtime Adapter; anything else keeps the in-tree runtime.
  // Evaluated at access time so tests and the CLI can toggle it at runtime.
  get OPENCODE_RUNTIME() {
    return process.env["OPENCODE_RUNTIME"]
  },
  get OPENCODE_RUNTIME_DSH_BIN() {
    return process.env["OPENCODE_RUNTIME_DSH_BIN"]
  },
  get OPENCODE_RUNTIME_DSH_HOME() {
    return process.env["OPENCODE_RUNTIME_DSH_HOME"]
  },
  get OPENCODE_RUNTIME_PROFILE() {
    return process.env["OPENCODE_RUNTIME_PROFILE"]
  },
  get OPENCODE_RUNTIME_NODE_BIN() {
    return process.env["OPENCODE_RUNTIME_NODE_BIN"]
  },
  get OPENCODE_RUNTIME_PROVIDER() {
    return process.env["OPENCODE_RUNTIME_PROVIDER"]
  },
  get OPENCODE_RUNTIME_MODEL() {
    return process.env["OPENCODE_RUNTIME_MODEL"]
  },
  // M11-B-3 S2: route product task-plan writes to the DSH agentTeams task
  // board. `off` (default) keeps the legacy product task-plan write path;
  // `shadow`/`write` are reserved for the staged adapter.
  get OPENCODE_RUNTIME_TASK_BOARD() {
    return process.env["OPENCODE_RUNTIME_TASK_BOARD"]
  },
  // M13: the unified native-agent rollback switch. `0`/`false` stops binding
  // new sessions to the native Goal/Team path; already-bound sessions keep
  // their engine. Unset means the native path is available for new sessions.
  get OPENCODE_RUNTIME_NATIVE_AGENT() {
    return process.env["OPENCODE_RUNTIME_NATIVE_AGENT"]
  },
  // Per-workspace runtimes (D-066 #1): at most N live DSH processes, and idle
  // ones are reclaimed after the given milliseconds.
  get OPENCODE_RUNTIME_MAX_WORKSPACES() {
    return process.env["OPENCODE_RUNTIME_MAX_WORKSPACES"]
  },
  get OPENCODE_RUNTIME_IDLE_MS() {
    return process.env["OPENCODE_RUNTIME_IDLE_MS"]
  },
  // How long DSH's `initialize` waits for managed MCP servers to finish their
  // first connection attempt. `dsh-sdk-app` defaults to 5000ms; an unreachable
  // MCP server burns the whole window before the first turn starts. `0` skips
  // the wait. Unset keeps the OctoAgent profile default (1000ms).
  get OPENCODE_RUNTIME_STARTUP_WAIT_MS() {
    return process.env["OPENCODE_RUNTIME_STARTUP_WAIT_MS"]
  },
  // Directory that contains the OctoAgent DSH plugin packages (octo-runtime,
  // octo-model-bridge, ...). Packaged builds ship them under resources/.
  get OPENCODE_RUNTIME_PLUGIN_ROOT() {
    return process.env["OPENCODE_RUNTIME_PLUGIN_ROOT"]
  },

  // Evaluated at access time (not module load) because tests, the CLI, and
  // external tooling set these env vars at runtime.
  get OPENCODE_DISABLE_PROJECT_CONFIG() {
    return truthy("OPENCODE_DISABLE_PROJECT_CONFIG")
  },
  get OPENCODE_TUI_CONFIG() {
    return process.env["OPENCODE_TUI_CONFIG"]
  },
  get OPENCODE_CONFIG_DIR() {
    return process.env["OPENCODE_CONFIG_DIR"]
  },
  get OPENCODE_PURE() {
    return truthy("OPENCODE_PURE")
  },
  get OPENCODE_PLUGIN_META_FILE() {
    return process.env["OPENCODE_PLUGIN_META_FILE"]
  },
  get OPENCODE_CLIENT() {
    return process.env["OPENCODE_CLIENT"] ?? "cli"
  },
  // Cross-session auto memory: on by default; set OCTO_DISABLE_MEMORY=1 to hard-off
  // (tests use this to keep the extraction fork away from mock LLM reply queues).
  get OCTO_DISABLE_MEMORY() {
    return truthy("OCTO_DISABLE_MEMORY")
  },
  // Memory debug dumps: 暂时关闭——默认不落盘;需要排查注入时显式设
  // OCTO_MEMORY_DEBUG=1/true 打开。OCTO_MEMORY_DEBUG_DIR 覆盖 dump 目录
  // (默认 ~/.temp/auto-memory)。
  get OCTO_MEMORY_DEBUG() {
    return truthy("OCTO_MEMORY_DEBUG")
  },
  get OCTO_MEMORY_DEBUG_DIR() {
    return process.env["OCTO_MEMORY_DEBUG_DIR"]
  },
  // ModelMessage[] schema diagnostics: off by default. Set
  // OCTO_MODEL_MESSAGE_SCHEMA_DIAG=1/true to record messageID/partID provenance in
  // toModelMessages and emit detailed [OCTO-DIAG][MODEL-MESSAGE-SCHEMA] logs when
  // the AI SDK rejects the prompt. Normal generation does no extra scanning.
  get OCTO_MODEL_MESSAGE_SCHEMA_DIAG() {
    return truthy("OCTO_MODEL_MESSAGE_SCHEMA_DIAG")
  },
  // Model status awareness: on by default; set OCTO_DISABLE_MODEL_STATUS=1 to
  // hard-off (no tracking, no probing, no events, no UI dots).
  get OCTO_DISABLE_MODEL_STATUS() {
    return truthy("OCTO_DISABLE_MODEL_STATUS")
  },
  // 工具渐进式披露(env 名沿用产品前缀 OCTO_TOOL_SEARCH)。运行时求值:测试与
  // CLI 会在进程启动后才设置该变量。开启后 agent.defer 列出的工具与全部 MCP
  // 工具不进 API tools 数组,由 search_tools/execute_tool 元工具按需发现调用。
  get OPENCODE_TOOL_SEARCH() {
    return truthy("OCTO_TOOL_SEARCH")
  },
}
