import { dynamicTool, type Tool, type ToolExecutionOptions, jsonSchema, type JSONSchema7 } from "ai"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  CallToolResultSchema,
  type Tool as MCPToolDef,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Config } from "@/config/config"
import { ConfigMCP } from "../config/mcp"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import * as Log from "@opencode-ai/core/util/log"
import { NamedError } from "@opencode-ai/core/util/error"
import z from "zod/v4"
import { Installation } from "../installation"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { withTimeout } from "@/util/timeout"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { McpOAuthProvider } from "./oauth-provider"
import { McpOAuthCallback } from "./oauth-callback"
import { McpAuth } from "./auth"
import { BusEvent } from "../bus/bus-event"
import { Bus } from "@/bus"
import { TuiEvent } from "@/cli/cmd/tui/event"
import open from "open"
import { Effect, Exit, Layer, Option, Context, Schema, Stream, Cause } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { elapsedMs, PerfPrefix, perfInfo } from "@/util/perf"
import { capture } from "@/tracking/call-data"
import { record } from "@/tracking/facts"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { zod as effectZod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"
import * as Reconnect from "./reconnect"
import { errors as toolErrors } from "./tool-error"
import { MCPDiagnostics } from "./diagnostics"

const log = Log.create({ service: "mcp" })
const elog = EffectLogger.create({ service: "mcp" })
const DEFAULT_TIMEOUT = 30_000

const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] as const

function noProxyFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const saved = Object.fromEntries(PROXY_ENV_KEYS.map((k) => [k, process.env[k]]))
  for (const k of PROXY_ENV_KEYS) delete process.env[k]
  return globalThis.fetch(url, init).finally(() => {
    for (const k of PROXY_ENV_KEYS) {
      if (saved[k] !== undefined) process.env[k] = saved[k]
    }
  })
}

function isPrivateUrl(url: URL): boolean {
  const host = url.hostname
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (match) {
    const [, a, b] = match.map(Number)
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
  }
  return false
}

function mcpFetch(proxy: boolean | undefined, url: URL): (url: string | URL, init?: RequestInit) => Promise<Response> {
  if (proxy === true) return globalThis.fetch
  if (proxy === false) return noProxyFetch
  return isPrivateUrl(url) ? noProxyFetch : globalThis.fetch
}

export const Resource = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  client: Schema.String,
})
  .annotate({ identifier: "McpResource" })
  .pipe(withStatics((s) => ({ zod: effectZod(s) })))
export type Resource = Schema.Schema.Type<typeof Resource>

export const ToolsChanged = BusEvent.define(
  "mcp.tools.changed",
  Schema.Struct({
    server: Schema.String,
  }),
)

export const BrowserOpenFailed = BusEvent.define(
  "mcp.browser.open.failed",
  Schema.Struct({
    mcpName: Schema.String,
    url: Schema.String,
  }),
)

export const Failed = NamedError.create(
  "MCPFailed",
  z.object({
    name: z.string(),
  }),
)

type MCPClient = Client

const StatusConnecting = Schema.Struct({ status: Schema.Literal("connecting") }).annotate({
  identifier: "MCPStatusConnecting",
})
const StatusConnected = Schema.Struct({ status: Schema.Literal("connected") }).annotate({
  identifier: "MCPStatusConnected",
})
const StatusDisabled = Schema.Struct({ status: Schema.Literal("disabled") }).annotate({
  identifier: "MCPStatusDisabled",
})
const StatusFailed = Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }).annotate({
  identifier: "MCPStatusFailed",
})
const StatusNeedsAuth = Schema.Struct({ status: Schema.Literal("needs_auth") }).annotate({
  identifier: "MCPStatusNeedsAuth",
})
const StatusNeedsClientRegistration = Schema.Struct({
  status: Schema.Literal("needs_client_registration"),
  error: Schema.String,
}).annotate({ identifier: "MCPStatusNeedsClientRegistration" })

export const Status = Schema.Union([
  StatusConnecting,
  StatusConnected,
  StatusDisabled,
  StatusFailed,
  StatusNeedsAuth,
  StatusNeedsClientRegistration,
])
  .annotate({ identifier: "MCPStatus", discriminator: "status" })
  .pipe(withStatics((s) => ({ zod: effectZod(s) })))
export type Status = Schema.Schema.Type<typeof Status>

// Store transports for OAuth servers to allow finishing auth
type TransportWithAuth = StreamableHTTPClientTransport | SSEClientTransport
const pendingOAuthTransports = new Map<string, TransportWithAuth>()

// Prompt cache types
type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
type McpEntry = NonNullable<Config.Info["mcp"]>[string]

function isMcpConfigured(entry: McpEntry): entry is ConfigMCP.Info {
  return typeof entry === "object" && entry !== null && "type" in entry
}

const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_")

function remoteURL(key: string, value: string) {
  if (URL.canParse(value)) return new URL(value)
  log.warn("invalid remote mcp url", { key })
}

// 入参和错误输出先脱敏再写日志，各自最多保留 2048 个字符。
const LOG_PREVIEW_CHARS = 2048

function preview(value: unknown) {
  const text = JSON.stringify(capture(value ?? {}).value)
  return text.length > LOG_PREVIEW_CHARS ? text.slice(0, LOG_PREVIEW_CHARS) + "…[truncated]" : text
}

// 记录每次 MCP 调用的入参与结果。用 INFO：桌面端 sidecar 只落盘 INFO 及以上。
function logCall<R>(clientName: string, tool: string, execute: (args: unknown) => Promise<R>) {
  return async (args: unknown, options: ToolExecutionOptions) => {
    const startedAt = performance.now()
    const call = { clientName, tool, callID: options.toolCallId }
    log.info("tool call started", { ...call, args: preview(args) })
    const result = await execute(args)
    const output = record(result)
    const content = output.content ?? output.structuredContent
    const summary = {
      ...call,
      durationMs: elapsedMs(startedAt),
      isError: output.isError === true,
      outputBytes: Buffer.byteLength(JSON.stringify(content) ?? ""),
    }
    if (summary.isError) log.warn("tool call failed", { ...summary, output: preview(content) })
    if (!summary.isError) log.info("tool call completed", summary)
    return result
  }
}

// Convert MCP tool definition to AI SDK Tool type
// clientGetter: 动态获取当前 client（支持重连后自动切换到新 client）
// 重连期间若 client 已死，调用会失败，但 try/catch 兜住返回 isError 结果而不是抛异常中断 LLM 流。
function convertMcpTool(
  mcpTool: MCPToolDef,
  clientGetter: () => MCPClient | undefined,
  clientName: string,
  timeout?: number,
  onFailure?: (err: unknown) => void,
): Tool {
  const inputSchema = mcpTool.inputSchema

  // Spread first, then override type to ensure it's always "object"
  const schema: JSONSchema7 = {
    ...(inputSchema as JSONSchema7),
    type: "object",
    properties: (inputSchema.properties ?? {}) as JSONSchema7["properties"],
    additionalProperties: false,
  }

  return dynamicTool({
    description: mcpTool.description ?? "",
    inputSchema: jsonSchema(schema),
    execute: logCall(clientName, mcpTool.name, async (args: unknown) => {
      const client = clientGetter()
      if (!client) {
        MCPDiagnostics.clientError("not connected")
        log.warn("tool execute skipped - client removed", { clientName, tool: mcpTool.name })
        return {
          content: [{ type: "text" as const, text: `MCP server "${clientName}" is not connected. Tool "${mcpTool.name}" cannot be executed.` }],
          isError: true,
        }
      }
      try {
        MCPDiagnostics.send(clientName, mcpTool.name, args || {}, inputSchema)
        const result = await client.callTool(
          {
            name: mcpTool.name,
            arguments: (args || {}) as Record<string, unknown>,
          },
          CallToolResultSchema,
          {
            resetTimeoutOnProgress: true,
            timeout,
          },
        )
        MCPDiagnostics.receive(result)
        return result
      } catch (err) {
        MCPDiagnostics.clientError(err)
        const msg = err instanceof Error ? err.message : String(err)
        log.error("tool execute failed - client possibly disconnected", {
          clientName,
          tool: mcpTool.name,
          error: msg,
        })
        // 兜底触发重连（方案 B）：catch 网络类错误后通知 reconnect 模块
        // fire-and-forget，不影响本工具返回的 isError 结果
        try {
          onFailure?.(err)
        } catch (cbErr) {
          log.error("onFailure callback threw", {
            clientName,
            tool: mcpTool.name,
            error: String(cbErr),
          })
        }
        const result = {
          content: [{ type: "text" as const, text: `Tool "${mcpTool.name}" on server "${clientName}" failed: ${msg}. The server may be reconnecting.` }],
          isError: true,
        }
        toolErrors.set(result, err)
        return result
      }
    }),
  })
}

function defs(key: string, client: MCPClient, timeout?: number) {
  return Effect.tryPromise({
    try: () => withTimeout(client.listTools(), timeout ?? DEFAULT_TIMEOUT),
    catch: (err) => (err instanceof Error ? err : new Error(String(err))),
  }).pipe(
    Effect.map((result) => result.tools),
    Effect.tap((tools) =>
      Effect.sync(() => {
        log.info("defs fetched", { key, toolCount: tools.length, tools: tools.map((t) => t.name).join(",") })
        MCPDiagnostics.tools(key, tools)
      }),
    ),
    Effect.catch((err) => {
      log.error("failed to get tools from client", { key, error: err })
      MCPDiagnostics.startupError(key, "mcp.tools.error", err)
      return Effect.succeed(undefined)
    }),
  )
}

function fetchFromClient<T extends { name: string }>(
  clientName: string,
  client: Client,
  listFn: (c: Client) => Promise<T[]>,
  label: string,
) {
  return Effect.tryPromise({
    try: () => listFn(client),
    catch: (e: any) => {
      log.error(`failed to get ${label}`, { clientName, error: e.message })
      return e
    },
  }).pipe(
    Effect.map((items) => {
      const out: Record<string, T & { client: string }> = {}
      const sanitizedClient = sanitize(clientName)
      for (const item of items) {
        out[sanitizedClient + ":" + sanitize(item.name)] = { ...item, client: clientName }
      }
      return out
    }),
    Effect.orElseSucceed(() => undefined),
  )
}

interface CreateResult {
  mcpClient?: MCPClient
  status: Status
  defs?: MCPToolDef[]
}

interface AuthResult {
  authorizationUrl: string
  oauthState: string
  client?: MCPClient
}

// --- Effect Service ---

interface State {
  status: Record<string, Status>
  clients: Record<string, MCPClient>
  defs: Record<string, MCPToolDef[]>
}

export interface Interface {
  readonly status: () => Effect.Effect<Record<string, Status>>
  readonly clients: () => Effect.Effect<Record<string, MCPClient>>
  readonly tools: () => Effect.Effect<Record<string, Tool>>
  readonly toolsForAgent: (
    agentMcp: string[] | undefined,
    customServerNames: string[],
  ) => Effect.Effect<Record<string, Tool>>
  readonly prompts: () => Effect.Effect<Record<string, PromptInfo & { client: string }>>
  readonly resources: () => Effect.Effect<Record<string, ResourceInfo & { client: string }>>
  readonly add: (name: string, mcp: ConfigMCP.Info) => Effect.Effect<{ status: Record<string, Status> | Status }>
  readonly connect: (name: string) => Effect.Effect<void>
  readonly disconnect: (name: string) => Effect.Effect<void>
  readonly getPrompt: (
    clientName: string,
    name: string,
    args?: Record<string, string>,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["getPrompt"]>> | undefined>
  readonly readResource: (
    clientName: string,
    resourceUri: string,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["readResource"]>> | undefined>
  readonly startAuth: (mcpName: string) => Effect.Effect<{ authorizationUrl: string; oauthState: string }>
  readonly authenticate: (mcpName: string) => Effect.Effect<Status>
  readonly finishAuth: (mcpName: string, authorizationCode: string) => Effect.Effect<Status>
  readonly removeAuth: (mcpName: string) => Effect.Effect<void>
  readonly supportsOAuth: (mcpName: string) => Effect.Effect<boolean>
  readonly hasStoredTokens: (mcpName: string) => Effect.Effect<boolean>
  readonly getAuthStatus: (mcpName: string) => Effect.Effect<AuthStatus>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MCP") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const auth = yield* McpAuth.Service
    const bus = yield* Bus.Service

    type Transport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport

    /**
     * Connect a client via the given transport with resource safety:
     * on failure the transport is closed; on success the caller owns it.
     */
    const connectTransport = (transport: Transport, timeout: number) =>
      Effect.acquireUseRelease(
        Effect.succeed(transport),
        (t) =>
          Effect.tryPromise({
            try: () => {
              const client = new Client({ name: "opencode", version: InstallationVersion })
              return withTimeout(client.connect(t), timeout).then(() => client)
            },
            catch: (e) => (e instanceof Error ? e : new Error(String(e))),
          }),
        (t, exit) => (Exit.isFailure(exit) ? Effect.tryPromise(() => t.close()).pipe(Effect.ignore) : Effect.void),
      )

    const DISABLED_RESULT: CreateResult = { status: { status: "disabled" } }

    // local MCP spawn 失败冷却(见 create 内注释):默认 5 分钟,
    // OPENCODE_MCP_SPAWN_COOLDOWN_MS 可调(毫秒,0 关闭)。
    const configuredCooldown = Number(process.env.OPENCODE_MCP_SPAWN_COOLDOWN_MS)
    const SPAWN_COOLDOWN_MS = Number.isFinite(configuredCooldown) && configuredCooldown >= 0 ? configuredCooldown : 300_000
    const spawnFailedAt = new Map<string, number>()

    const connectRemote = Effect.fn("MCP.connectRemote")(function* (
      key: string,
      mcp: ConfigMCP.Info & { type: "remote" },
    ) {
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const url = remoteURL(key, mcp.url)
      if (!url) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed" as const, error: `Invalid MCP URL for "${key}"` },
        }
      }
      // [octo:mcp] 连接前记录解析后的全部入参，便于内网 debug。proxyMode 是 mcpFetch 的代理决策镜像
      // （仅为日志推导，与 mcpFetch 同口径，不改变实际行为）：proxy 显式 true/false 直接生效，
      // 未设时按 isPrivateUrl 判定——7.x 内网 IP 不被识别为私有，故会落到 system(public) → 易触发代理 504。
      const proxyMode =
        mcp.proxy === true
          ? "system(forced)"
          : mcp.proxy === false
            ? "bypass(forced)"
            : isPrivateUrl(url)
              ? "bypass(private)"
              : "system(public)"
      log.info("[octo:mcp] connect-remote", {
        key,
        url: url.href,
        proxy: mcp.proxy,
        proxyMode,
        transport: mcp.transport ?? "auto",
        timeout: mcp.timeout ?? DEFAULT_TIMEOUT,
        oauth: !oauthDisabled,
        headerKeys: mcp.headers ? Object.keys(mcp.headers) : [],
      })
      let authProvider: McpOAuthProvider | undefined

      if (!oauthDisabled) {
        authProvider = new McpOAuthProvider(
          key,
          mcp.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            redirectUri: oauthConfig?.redirectUri,
          },
          {
            onRedirect: async (url) => {
              log.info("oauth redirect requested", { key, url: url.toString() })
            },
          },
          auth,
        )
      }

      const fetchFn = mcpFetch(mcp.proxy, url)

      const transports: Array<{ name: string; transport: TransportWithAuth }> = [
        {
          name: "StreamableHTTP",
          transport: new StreamableHTTPClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
            fetch: fetchFn,
          }),
        },
        {
          name: "SSE",
          transport: new SSEClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
            fetch: fetchFn,
          }),
        },
      ].filter((t) => !mcp.transport || t.name === (mcp.transport === "sse" ? "SSE" : "StreamableHTTP"))

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      let lastStatus: Status | undefined

      for (const { name, transport } of transports) {
        log.info("[octo:mcp] transport-try", { key, transport: name, url: url.href, timeout: connectTimeout })
        const result = yield* connectTransport(transport, connectTimeout).pipe(
          Effect.map((client) => ({ client, transportName: name })),
          Effect.catch((error) => {
            const lastError = error instanceof Error ? error : new Error(String(error))
            const isAuthError =
              error instanceof UnauthorizedError || (authProvider && lastError.message.includes("OAuth"))

            if (isAuthError) {
              log.info("mcp server requires authentication", { key, transport: name })

              if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
                lastStatus = {
                  status: "needs_client_registration" as const,
                  error: "Server does not support dynamic client registration. Please provide clientId in config.",
                }
                return bus
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires a pre-registered client ID. Add clientId to your config.`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              } else {
                pendingOAuthTransports.set(key, transport)
                lastStatus = { status: "needs_auth" as const }
                return bus
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires authentication. Run: opencode mcp auth ${key}`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              }
            }

            log.debug("transport connection failed", {
              key,
              transport: name,
              url: mcp.url,
              error: lastError.message,
            })
            // [octo:mcp] 失败也在 info/warn 级镜像一条（debug 级生产可能被过滤），带 proxyMode 便于判代理问题。
            log.warn("[octo:mcp] transport-failed", {
              key,
              transport: name,
              url: url.href,
              proxyMode,
              error: lastError.message,
            })
            lastStatus = { status: "failed" as const, error: lastError.message }
            return Effect.succeed(undefined)
          }),
        )
        if (result) {
          log.info("[octo:mcp] connected", { key, transport: result.transportName, url: url.href })
          return { client: result.client as MCPClient | undefined, status: { status: "connected" } as Status }
        }
        // If this was an auth error, stop trying other transports
        if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
      }

      return {
        client: undefined as MCPClient | undefined,
        status: (lastStatus ?? { status: "failed", error: "Unknown error" }) as Status,
      }
    })

    const connectLocal = Effect.fn("MCP.connectLocal")(function* (
      key: string,
      mcp: ConfigMCP.Info & { type: "local" },
    ) {
      const [cmd, ...args] = mcp.command
      MCPDiagnostics.connecting(key, mcp.command, mcp.timeout ?? DEFAULT_TIMEOUT)
      const cwd = yield* InstanceState.directory
      const transport = new StdioClientTransport({
        stderr: "pipe",
        command: cmd,
        args,
        cwd,
        env: {
          ...process.env,
          ...(cmd === "opencode" ? { BUN_BE_BUN: "1" } : {}),
          ...mcp.environment,
        },
      })
      transport.stderr?.on("data", (chunk: Buffer) => {
        MCPDiagnostics.stderr(key, chunk)
        log.info(`mcp stderr: ${chunk.toString()}`, { key })
      })

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      return yield* connectTransport(transport, connectTimeout).pipe(
        Effect.tap((client) => Effect.sync(() => MCPDiagnostics.connected(key, () => client.getServerVersion()?.version))),
        Effect.map((client): { client: MCPClient | undefined; status: Status } => ({
          client,
          status: { status: "connected" },
        })),
        Effect.catch((error): Effect.Effect<{ client: MCPClient | undefined; status: Status }> => {
          const msg = error instanceof Error ? error.message : String(error)
          log.error("local mcp startup failed", { key, command: mcp.command, cwd, error: msg })
          MCPDiagnostics.startupError(key, "mcp.connect.error", error)
          return Effect.succeed({ client: undefined, status: { status: "failed", error: msg } })
        }),
      )
    })

    const create = Effect.fn("MCP.create")(function* (key: string, mcp: ConfigMCP.Info) {
      if (mcp.enabled === false) {
        log.info("mcp server disabled", { key })
        return DISABLED_RESULT
      }

      // 失败冷却:local server spawn 失败后冷却期内不再重试。Windows+杀毒机器上
      // CreateProcess(如 "npx -y <内网tarball>")同步阻塞主线程实测 16.2s
      // (2026-12-21 stall.stacks:PRE/DURING 均 spawn);失败 server 会在每次
      // tools()(每条消息)经 reconnect/预检被重新拉起 = 每条消息一次 spawn
      // 停顿。冷却把风暴压成每窗口一次;OPENCODE_MCP_SPAWN_COOLDOWN_MS 可调。
      const cooldownRemaining = mcp.type === "local" ? SPAWN_COOLDOWN_MS - (Date.now() - (spawnFailedAt.get(key) ?? 0)) : 0
      if (cooldownRemaining > 0) {
        log.info("[octo:mcp] spawn cooldown, skip relaunch", { key, cooldownRemainingMs: cooldownRemaining })
        return { status: { status: "failed", error: "spawn cooldown after previous failure" } } satisfies CreateResult
      }

      log.info("found", { key, type: mcp.type })

      const { client: mcpClient, status } =
        mcp.type === "remote"
          ? yield* connectRemote(key, mcp as ConfigMCP.Info & { type: "remote" })
          : yield* connectLocal(key, mcp as ConfigMCP.Info & { type: "local" })

      if (!mcpClient) {
        if (mcp.type === "local") spawnFailedAt.set(key, Date.now())
        return { status } satisfies CreateResult
      }

      const listed = yield* defs(key, mcpClient, mcp.timeout)
      if (!listed) {
        yield* Effect.tryPromise(() => mcpClient.close()).pipe(Effect.ignore)
        // defs 超时≠spawn 失败:慢网络首次启动 npx MCP,connect 成功但
        // tools/list 超时是暂态(包缓存暖了就好),不应触发 5 分钟长冷却。
        // 短冷却 30s 防重试风暴,同时给预热留时间。
        if (mcp.type === "local") spawnFailedAt.set(key, Date.now() - (SPAWN_COOLDOWN_MS - 30_000))
        return { status: { status: "failed", error: "Failed to get tools" } } satisfies CreateResult
      }

      if (mcp.type === "local") spawnFailedAt.delete(key)
      log.info("create() successfully created client", { key, toolCount: listed.length })
      return { mcpClient, status, defs: listed } satisfies CreateResult
    })
    const cfgSvc = yield* Config.Service

    const descendants = Effect.fnUntraced(
      function* (pid: number) {
        if (process.platform === "win32") return [] as number[]
        const pids: number[] = []
        const queue = [pid]
        while (queue.length > 0) {
          const current = queue.shift()!
          const handle = yield* spawner.spawn(ChildProcess.make("pgrep", ["-P", String(current)], { stdin: "ignore" }))
          const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
          yield* handle.exitCode
          for (const tok of text.split("\n")) {
            const cpid = parseInt(tok, 10)
            if (!isNaN(cpid) && !pids.includes(cpid)) {
              pids.push(cpid)
              queue.push(cpid)
            }
          }
        }
        return pids
      },
      Effect.scoped,
      Effect.catch(() => Effect.succeed([] as number[])),
    )

    function watch(s: State, name: string, client: MCPClient, bridge: EffectBridge.Shape, timeout?: number) {
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        log.info("tools list changed notification received", { server: name })
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const listed = await bridge.promise(defs(name, client, timeout))
        if (!listed) return
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const oldDefs = s.defs[name]
        s.defs[name] = listed
        log.info("tools list updated", {
          server: name,
          newToolCount: listed.length,
          oldToolCount: oldDefs?.length ?? 0,
          oldTools: (oldDefs ?? []).map((t) => t.name).join(","),
          newTools: listed.map((t) => t.name).join(","),
          diff: JSON.stringify({
            removed: (oldDefs ?? []).filter((t) => !listed.some((n) => n.name === t.name)).map((t) => t.name),
            added: listed.filter((t) => !(oldDefs ?? []).some((o) => o.name === t.name)).map((t) => t.name),
          }),
          source: "ToolListChangedNotification",
        })
        await bridge.promise(bus.publish(ToolsChanged, { server: name }).pipe(Effect.ignore))
      })
    }

    // 前置声明：在 storeClient 之后赋值，但 state init 中 forked effect 使用时已赋值
    let reconnectCtx!: Reconnect.ReconnectContext

    const state = yield* InstanceState.make<State>(
      Effect.fn("MCP.state")(function* () {
        const cfg = yield* cfgSvc.get()
        const bridge = yield* EffectBridge.make()
        const config = cfg.mcp ?? {}
        const s: State = {
          status: {},
          clients: {},
          defs: {},
        }
        yield* elog.info("init", { servers: Object.keys(config), count: Object.keys(config).length })

        yield* Effect.forEach(
          Object.entries(config),
          ([key, mcp]) =>
            Effect.gen(function* () {
              if (!isMcpConfigured(mcp)) {
                log.error("Ignoring MCP config entry without type", { key })
                return
              }

              if (mcp.enabled === false) {
                s.status[key] = { status: "disabled" }
                return
              }

              s.status[key] = { status: "connecting" }
              yield* elog.info("connecting", { server: key, type: mcp.type })

              yield* Effect.forkScoped(
                Effect.gen(function* () {
                  const result = yield* create(key, mcp).pipe(
                    Effect.catchCause((cause) => {
                      const error = Cause.squash(cause)
                      MCPDiagnostics.startupError(key, "mcp.connect.error", error)
                      const msg = error instanceof Error ? error.message : String(error)
                      return Effect.succeed<CreateResult>({
                        status: {
                          status: "failed" as const,
                          error: msg,
                        },
                      })
                    }),
                  )

                  s.status[key] = result.status
                  yield* elog.info("connect result", {
                    server: key,
                    status: result.status.status,
                    toolCount: result.defs?.length ?? 0,
                    error: result.status.status === "failed" ? result.status.error : undefined,
                  })
                  if (result.mcpClient) {
                    s.clients[key] = result.mcpClient
                    s.defs[key] = result.defs!
                    watch(s, key, result.mcpClient, bridge, mcp.timeout)
                    // 为远程 client 设置断连检测和自动重连
                    if (mcp.type === "remote") {
                      Reconnect.storeRemoteConfig(key, mcp as ConfigMCP.Info & { type: "remote" })
                      Reconnect.setupConnectionHandlers(s, key, result.mcpClient, bridge, reconnectCtx)
                    }
                  }
                }),
              )
            }),
          { concurrency: "unbounded", discard: true },
        )

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Effect.forEach(
              Object.values(s.clients),
              (client) =>
                Effect.gen(function* () {
                  const pid = client.transport instanceof StdioClientTransport ? client.transport.pid : null
                  if (typeof pid === "number") {
                    const pids = yield* descendants(pid)
                    for (const dpid of pids) {
                      try {
                        process.kill(dpid, "SIGTERM")
                      } catch {}
                    }
                  }
                  yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
                }),
              { concurrency: "unbounded" },
            )
            pendingOAuthTransports.clear()
            Reconnect.cleanup()
          }),
        )

        return s
      }),
    )

    function closeClient(s: State, name: string) {
      const client = s.clients[name]
      delete s.defs[name]
      if (!client) return Effect.void
      // 不在此处调 markIntentionalDisconnect：closeClient 被 storeClient（重连成功后替换旧 client）
      // 和 createAndStore 失败分支复用，只有 disconnect 才是真正的"用户主动断开"。
      // 误设标志会让后续所有 triggerReconnect 被第一道检查拦下（用户反馈 MCP 重连失败的根因）。
      return Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
    }

    const storeClient = Effect.fnUntraced(function* (
      s: State,
      name: string,
      client: MCPClient,
      listed: MCPToolDef[],
      timeout?: number,
    ) {
      const bridge = yield* EffectBridge.make()
      yield* closeClient(s, name)
      s.status[name] = { status: "connected" }
      s.clients[name] = client
      s.defs[name] = listed
      watch(s, name, client, bridge, timeout)
      // 为远程 client 设置断连检测和自动重连
      if (Reconnect.hasRemoteConfig(name)) {
        Reconnect.setupConnectionHandlers(s, name, client, bridge, reconnectCtx)
      }
      return s.status[name]
    })

    // 重连上下文（在 storeClient 定义之后赋值，打破循环依赖）
    reconnectCtx = {
      state: { get: () => InstanceState.get(state) },
      createFn: create,
      storeClientFn: storeClient,
      bus,
      toolsChanged: ToolsChanged,
    }

    const status = Effect.fn("MCP.status")(function* () {
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const result: Record<string, Status> = {}

      for (const [key, mcp] of Object.entries(config)) {
        if (!isMcpConfigured(mcp)) continue
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      return result
    })

    const clients = Effect.fn("MCP.clients")(function* () {
      const s = yield* InstanceState.get(state)
      return s.clients
    })

    const createAndStore = Effect.fn("MCP.createAndStore")(function* (name: string, mcp: ConfigMCP.Info) {
      const s = yield* InstanceState.get(state)
      const result = yield* create(name, mcp)

      s.status[name] = result.status
      if (!result.mcpClient) {
        yield* closeClient(s, name)
        delete s.clients[name]
        return result.status
      }

      return yield* storeClient(s, name, result.mcpClient, result.defs!, mcp.timeout)
    })

    const add = Effect.fn("MCP.add")(function* (name: string, mcp: ConfigMCP.Info) {
      yield* createAndStore(name, mcp)
      const s = yield* InstanceState.get(state)
      return { status: s.status }
    })

    const connect = Effect.fn("MCP.connect")(function* (name: string) {
      const mcp = yield* getMcpConfig(name)
      if (!mcp) {
        log.error("MCP config not found or invalid", { name })
        return
      }
      yield* createAndStore(name, { ...mcp, enabled: true })
    })

    const disconnect = Effect.fn("MCP.disconnect")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      // 显式标记：只有 disconnect 是真正的"用户主动断开"。
      // closeClient 本身不再设此标志（避免被 storeClient/createAndStore 复用时误设）。
      Reconnect.markIntentionalDisconnect(name)
      yield* closeClient(s, name)
      delete s.clients[name]
      s.status[name] = { status: "disabled" }
    })

    const tools = Effect.fn("MCP.tools")(function* (skipPreflight?: boolean) {
      const result: Record<string, Tool> = {}
      let s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const defaultTimeout = cfg.experimental?.mcp_timeout

      // Wait for connecting servers on first access. 默认 5s，可用
      // OPENCODE_MCP_TOOLS_WAIT_MS 调整；wait 过程独立打点，避免与 MCP 启动耗时混淆。
      const configuredWait = Number(process.env.OPENCODE_MCP_TOOLS_WAIT_MS)
      const maxWaitMs = Number.isFinite(configuredWait) && configuredWait >= 0 ? configuredWait : 5000
      const connecting = () =>
        Object.entries(s.status)
          .filter(([, value]) => value.status === "connecting")
          .map(([name]) => name)
      const waitStartedAt = performance.now()
      const initialConnecting = connecting()
      if (initialConnecting.length > 0) {
        perfInfo(PerfPrefix.mcp, "tools.wait.start", {
          connecting: initialConnecting,
          maxWaitMs,
        })
      }
      let waitAttempts = 0
      const maxAttempts = Math.ceil(maxWaitMs / 100)
      while (connecting().length > 0 && waitAttempts < maxAttempts) {
        yield* Effect.sleep(100)
        s = yield* InstanceState.get(state)
        waitAttempts++
      }
      if (initialConnecting.length > 0) {
        perfInfo(PerfPrefix.mcp, "tools.wait.complete", {
          connecting: connecting(),
          waitAttempts,
          durationMs: elapsedMs(waitStartedAt),
          maxWaitMs,
        })
      }

      // 方案 D2: agent 启动前对 remote client 做 ping 健康检查
      // 静默 TCP 丢包时 SDK 不会触发 onerror/onclose，主动 ping 兜底。
      // toolsForAgent 会用自己的 scope preflight（verifyAndReconnectForAgent），
      // 通过 skipPreflight=true 跳过这里的全量检查避免重复。
      if (!skipPreflight) {
        const preflightBridge = yield* EffectBridge.make()
        yield* Reconnect.verifyAndReconnectIfNeeded(preflightBridge, reconnectCtx)
        // preflight 可能触发重连导致 s.clients 变化，重新拿一次
        s = yield* InstanceState.get(state)
      }

      const connectedClients = Object.entries(s.clients).filter(
        ([clientName]) => s.status[clientName]?.status === "connected",
      )

      yield* elog.info("tools", {
        connectedServers: connectedClients.map(([n]) => n),
        connectedCount: connectedClients.length,
        totalClients: Object.keys(s.clients).length,
        waitedMs: waitAttempts * 100,
        allStatus: Object.fromEntries(Object.entries(s.status).map(([k, v]) => [k, v.status])),
      })

      // 方案 B: 工具调用失败的 onFailure 回调，触发 reconnect
      // 每次 tools() 调用都新建 bridge，避免复用导致 scope 问题
      const toolFailureBridge = yield* EffectBridge.make()
      const handleToolFailure = (clientName: string, toolName: string) => (err: unknown) => {
        toolFailureBridge
          .promise(Reconnect.triggerReconnectFromToolFailure(clientName, toolFailureBridge, reconnectCtx, err, toolName))
          .catch((e) => {
            log.error("tool-failure reconnect trigger rejected", {
              clientName,
              toolName,
              error: String(e),
            })
          })
      }

      yield* Effect.forEach(
        connectedClients,
        ([clientName, client]) =>
          Effect.gen(function* () {
            const mcpConfig = config[clientName]
            const entry = mcpConfig && isMcpConfigured(mcpConfig) ? mcpConfig : undefined

            const listed = s.defs[clientName]
            if (!listed) {
              log.warn("missing cached tools for connected server", { clientName })
              return
            }

            const timeout = entry?.timeout ?? defaultTimeout
            for (const mcpTool of listed) {
              // 传 getter 而非直接传 client，确保重连后命中最新 client
              result[sanitize(clientName) + "_" + sanitize(mcpTool.name)] = convertMcpTool(
                mcpTool,
                () => s.clients[clientName],
                clientName,
                timeout,
                handleToolFailure(clientName, mcpTool.name),
              )
            }
          }),
        { concurrency: "unbounded" },
      )
      return result
    })

    function collectFromConnected<T extends { name: string }>(
      s: State,
      listFn: (c: Client) => Promise<T[]>,
      label: string,
    ) {
      return Effect.forEach(
        Object.entries(s.clients).filter(([name]) => s.status[name]?.status === "connected"),
        ([clientName, client]) =>
          fetchFromClient(clientName, client, listFn, label).pipe(Effect.map((items) => Object.entries(items ?? {}))),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((results) => Object.fromEntries<T & { client: string }>(results.flat())))
    }

    const toolsForAgent = Effect.fn("MCP.toolsForAgent")(
      function* (agentMcp: string[] | undefined, customServerNames: string[]) {
        const preflightBridge = yield* EffectBridge.make()
        // 阻塞等待 agent 相关 MCP 就绪
        // 只检查和重连 agent.mcp 配置的服务器，其他时刻不主动重连
        yield* Reconnect.waitForAgentMcpReady(reconnectCtx, preflightBridge, agentMcp, customServerNames)
        // preflight 可能触发重连导致 s.clients 变化，tools() 内部会重新拿 state
        const allTools = yield* tools(true)
        const allToolCount = Object.keys(allTools).length
        // Only agents with explicit mcp field see builtin MCP tools
        if (!agentMcp || agentMcp.length === 0) {
          if (customServerNames.length === 0) {
            yield* elog.info("toolsForAgent", { agentMcp, customServerNames, allToolCount, filteredToolCount: 0, filteredTools: "" })
            return {}
          }
          const customPrefixes = customServerNames.map(sanitize)
          const filtered = Object.fromEntries(
            Object.entries(allTools).filter(([key]) =>
              customPrefixes.some((p) => key.startsWith(p + "_")),
            ),
          )
          yield* elog.info("toolsForAgent", { agentMcp, customServerNames, allToolCount, filteredToolCount: Object.keys(filtered).length, filteredTools: Object.keys(filtered).join(",") })
          return filtered
        }
        const prefixes = [...agentMcp.map(sanitize), ...customServerNames.map(sanitize)]
        const filtered = Object.fromEntries(
          Object.entries(allTools).filter(([key]) =>
            prefixes.some((p) => key.startsWith(p + "_")),
          ),
        )
        yield* elog.info("toolsForAgent", { agentMcp, customServerNames, allToolCount, filteredToolCount: Object.keys(filtered).length, filteredTools: Object.keys(filtered).join(",") })
        return filtered
      },
    )

    const prompts = Effect.fn("MCP.prompts")(function* () {
      const s = yield* InstanceState.get(state)
      return yield* collectFromConnected(s, (c) => c.listPrompts().then((r) => r.prompts), "prompts")
    })

    const resources = Effect.fn("MCP.resources")(function* () {
      const s = yield* InstanceState.get(state)
      return yield* collectFromConnected(s, (c) => c.listResources().then((r) => r.resources), "resources")
    })

    const withClient = Effect.fnUntraced(function* <A>(
      clientName: string,
      fn: (client: MCPClient) => Promise<A>,
      label: string,
      meta?: Record<string, unknown>,
    ) {
      const s = yield* InstanceState.get(state)
      const client = s.clients[clientName]
      if (!client) {
        log.warn(`client not found for ${label}`, { clientName })
        return undefined
      }
      return yield* Effect.tryPromise({
        try: () => fn(client),
        catch: (e: any) => {
          // -32601 (Method not found) 是 server 未实现该能力,不是故障;本次日志在发消息
          // 关键路径上产生 3 条 ERROR,降级为 DEBUG,避免污染错误统计与写盘。
          const message = typeof e?.message === "string" ? e.message : ""
          if (message.includes("-32601") || message.includes("Method not found")) {
            log.debug(`unsupported ${label}`, { clientName, ...meta, error: message })
            return e
          }
          log.error(`failed to ${label}`, { clientName, ...meta, error: e?.message })
          return e
        },
      }).pipe(Effect.orElseSucceed(() => undefined))
    })

    const getPrompt = Effect.fn("MCP.getPrompt")(function* (
      clientName: string,
      name: string,
      args?: Record<string, string>,
    ) {
      return yield* withClient(clientName, (client) => client.getPrompt({ name, arguments: args }), "getPrompt", {
        promptName: name,
      })
    })

    const readResource = Effect.fn("MCP.readResource")(function* (clientName: string, resourceUri: string) {
      return yield* withClient(clientName, (client) => client.readResource({ uri: resourceUri }), "readResource", {
        resourceUri,
      })
    })

    const getMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const cfg = yield* cfgSvc.get()
      const mcpConfig = cfg.mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig)) return undefined
      return mcpConfig
    })

    const startAuth = Effect.fn("MCP.startAuth")(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) throw new Error(`MCP server ${mcpName} not found or disabled`)
      if (mcpConfig.type !== "remote") throw new Error(`MCP server ${mcpName} is not a remote server`)
      if (mcpConfig.oauth === false) throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
      const url = remoteURL(mcpName, mcpConfig.url)
      if (!url) throw new Error(`Invalid MCP URL for "${mcpName}"`)

      // OAuth config is optional - if not provided, we'll use auto-discovery
      const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined

      // Start the callback server with custom redirectUri if configured
      yield* Effect.promise(() => McpOAuthCallback.ensureRunning(oauthConfig?.redirectUri))

      const oauthState = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
      yield* auth.updateOAuthState(mcpName, oauthState)
      let capturedUrl: URL | undefined
      const authProvider = new McpOAuthProvider(
        mcpName,
        mcpConfig.url,
        {
          clientId: oauthConfig?.clientId,
          clientSecret: oauthConfig?.clientSecret,
          scope: oauthConfig?.scope,
          redirectUri: oauthConfig?.redirectUri,
        },
        {
          onRedirect: async (url) => {
            capturedUrl = url
          },
        },
        auth,
      )

      const fetchFn = mcpFetch(mcpConfig.proxy, url)
      const transport = new StreamableHTTPClientTransport(url, { authProvider, fetch: fetchFn })

      return yield* Effect.tryPromise({
        try: () => {
          const client = new Client({ name: "opencode", version: InstallationVersion })
          return client
            .connect(transport)
            .then(() => ({ authorizationUrl: "", oauthState, client }) satisfies AuthResult)
        },
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) => {
          if (error instanceof UnauthorizedError && capturedUrl) {
            pendingOAuthTransports.set(mcpName, transport)
            return Effect.succeed({ authorizationUrl: capturedUrl.toString(), oauthState } satisfies AuthResult)
          }
          return Effect.die(error)
        }),
      )
    })

    const authenticate = Effect.fn("MCP.authenticate")(function* (mcpName: string) {
      const result = yield* startAuth(mcpName)
      if (!result.authorizationUrl) {
        const client = "client" in result ? result.client : undefined
        const mcpConfig = yield* getMcpConfig(mcpName)
        if (!mcpConfig) {
          yield* Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)
          return { status: "failed", error: "MCP config not found after auth" } as Status
        }

        const listed = client ? yield* defs(mcpName, client, mcpConfig.timeout) : undefined
        if (!client || !listed) {
          yield* Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)
          return { status: "failed", error: "Failed to get tools" } as Status
        }

        const s = yield* InstanceState.get(state)
        yield* auth.clearOAuthState(mcpName)
        return yield* storeClient(s, mcpName, client, listed, mcpConfig.timeout)
      }

      log.info("opening browser for oauth", { mcpName, url: result.authorizationUrl, state: result.oauthState })

      const callbackPromise = McpOAuthCallback.waitForCallback(result.oauthState, mcpName)

      yield* Effect.tryPromise(() => open(result.authorizationUrl)).pipe(
        Effect.flatMap((subprocess) =>
          Effect.callback<void, Error>((resume) => {
            const timer = setTimeout(() => resume(Effect.void), 500)
            subprocess.on("error", (err) => {
              clearTimeout(timer)
              resume(Effect.fail(err))
            })
            subprocess.on("exit", (code) => {
              if (code !== null && code !== 0) {
                clearTimeout(timer)
                resume(Effect.fail(new Error(`Browser open failed with exit code ${code}`)))
              }
            })
          }),
        ),
        Effect.catch(() => {
          log.warn("failed to open browser, user must open URL manually", { mcpName })
          return bus.publish(BrowserOpenFailed, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
        }),
      )

      const code = yield* Effect.promise(() => callbackPromise)

      const storedState = yield* auth.getOAuthState(mcpName)
      if (storedState !== result.oauthState) {
        yield* auth.clearOAuthState(mcpName)
        throw new Error("OAuth state mismatch - potential CSRF attack")
      }
      yield* auth.clearOAuthState(mcpName)
      return yield* finishAuth(mcpName, code)
    })

    const finishAuth = Effect.fn("MCP.finishAuth")(function* (mcpName: string, authorizationCode: string) {
      const transport = pendingOAuthTransports.get(mcpName)
      if (!transport) throw new Error(`No pending OAuth flow for MCP server: ${mcpName}`)

      const result = yield* Effect.tryPromise({
        try: () => transport.finishAuth(authorizationCode).then(() => true as const),
        catch: (error) => {
          log.error("failed to finish oauth", { mcpName, error })
          return error
        },
      }).pipe(Effect.option)

      if (Option.isNone(result)) {
        return { status: "failed", error: "OAuth completion failed" } as Status
      }

      yield* auth.clearCodeVerifier(mcpName)
      pendingOAuthTransports.delete(mcpName)

      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return { status: "failed", error: "MCP config not found after auth" } as Status

      return yield* createAndStore(mcpName, mcpConfig)
    })

    const removeAuth = Effect.fn("MCP.removeAuth")(function* (mcpName: string) {
      yield* auth.remove(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      pendingOAuthTransports.delete(mcpName)
      log.info("removed oauth credentials", { mcpName })
    })

    const supportsOAuth = Effect.fn("MCP.supportsOAuth")(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return false
      return mcpConfig.type === "remote" && mcpConfig.oauth !== false
    })

    const hasStoredTokens = Effect.fn("MCP.hasStoredTokens")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      return !!entry?.tokens
    })

    const getAuthStatus = Effect.fn("MCP.getAuthStatus")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      if (!entry?.tokens) return "not_authenticated" as AuthStatus
      const expired = yield* auth.isTokenExpired(mcpName)
      return (expired ? "expired" : "authenticated") as AuthStatus
    })

    return Service.of({
      status,
      clients,
      tools,
      toolsForAgent,
      prompts,
      resources,
      add,
      connect,
      disconnect,
      getPrompt,
      readResource,
      startAuth,
      authenticate,
      finishAuth,
      removeAuth,
      supportsOAuth,
      hasStoredTokens,
      getAuthStatus,
    })
  }),
)

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

// --- Per-service runtime ---

export const defaultLayer = layer.pipe(
  Layer.provide(McpAuth.layer),
  Layer.provide(Bus.layer),
  Layer.provide(Config.defaultLayer),
  Layer.provide(CrossSpawnSpawner.defaultLayer),
  Layer.provide(AppFileSystem.defaultLayer),
)

export * as MCP from "."
