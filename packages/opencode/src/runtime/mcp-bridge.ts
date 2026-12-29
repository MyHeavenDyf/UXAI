/**
 * Isolation-layer bridge; DSH is an unmodifiable black box (public surface ④,
 * capability-ownership D1: MCP servers and credentials stay Octo-side).
 * Boundary charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 */
import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createServer as createSocketServer, type Socket } from "node:net"
import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { Agent } from "@/agent/agent"
import { BuiltinMCP } from "@/config/builtin-mcp"
import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { MCP } from "@/mcp"
import { McpAuth } from "@/mcp/auth"
import { WithInstance } from "@/project/with-instance"
import { RuntimeSessionMap, governedAgent, type RuntimeSessionMapping } from "./session-map"

const log = Log.create({ service: "runtime-mcp-bridge" })

import { readBody as readLimitedBody, tokenMatches } from "./tool-bridge"

export type McpBridgeOptions = { directory: string; token: string; host?: string; port?: number }
export type McpBridge = { url: string; close: () => Promise<void> }

/** The subset of one `cfg.mcp` entry this bridge reads. */
export type McpServerConfig = {
  type?: string
  command?: string[]
  environment?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  timeout?: number
  enabled?: boolean
  oauth?: unknown
  proxy?: boolean
}

/** The stored OAuth record the grant decision reads (`McpAuth.Entry`). */
export type McpCredentialRecord = { tokens?: { accessToken: string }; serverUrl?: string } | undefined

/** Whether one configured server may be used by the DSH runtime, and why not. */
export type McpGrant =
  | { granted: true; config: McpServerConfig; accessToken?: string }
  | { granted: false; reason: string }

/**
 * One server the DSH runtime may reach, with **no** credential and no upstream
 * address: the host keeps the command line, environment, headers, URL and OAuth
 * token and injects them when a connection is actually made.
 */
export type McpBridgeServer =
  | {
      name: string
      transport: "streamable-http"
      url: string
      toolCallTimeoutMs: number
      startupTimeoutMs: number
      closeTimeoutMs: number
    }
  | {
      name: string
      transport: "stdio"
      relay: { host: string; port: number; ticket: string }
      toolCallTimeoutMs: number
      startupTimeoutMs: number
      closeTimeoutMs: number
    }

/**
 * Decide whether one configured MCP server may be used by the DSH runtime.
 *
 * A server that carries OAuth credentials is only usable while those credentials
 * are in an authorized state: a record without tokens, an expired token, or a
 * token issued for another server URL withholds the server instead of handing a
 * stale or foreign credential to a new connection. Tokens are never part of what
 * the runtime receives — `accessToken` stays inside the host, which injects it
 * per request (B18).
 */
export function decideMcpGrant(
  config: McpServerConfig | undefined,
  record: McpCredentialRecord,
  expired: boolean | null,
): McpGrant {
  if (!config) return { granted: false, reason: "not configured" }
  if (config.enabled === false) return { granted: false, reason: "disabled in configuration" }
  // A stdio server cannot hold OAuth credentials: the host spawns it with its
  // own environment and nothing from the credential store is used.
  if (config.type === "local") {
    if (!config.command || config.command.length === 0) return { granted: false, reason: "local server has no command" }
    return { granted: true, config }
  }
  if (config.type !== "remote" || !config.url) return { granted: false, reason: `unsupported transport "${String(config.type)}"` }
  if (!record) return { granted: true, config }
  if (!record.tokens) return { granted: false, reason: "oauth credentials are recorded but no token is stored" }
  if (expired === true) return { granted: false, reason: "stored oauth token is expired" }
  if (record.serverUrl !== config.url) {
    return { granted: false, reason: "stored oauth credentials belong to a different server url" }
  }
  // `oauth: false` turns OAuth off for this server: the stored token is never sent.
  if (config.oauth === false) return { granted: true, config }
  return { granted: true, config, accessToken: record.tokens.accessToken }
}

function budgets(config: McpServerConfig) {
  const timeout = config.timeout ?? 5000
  return { toolCallTimeoutMs: timeout, startupTimeoutMs: Math.max(30_000, timeout), closeTimeoutMs: 5_000 }
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

/**
 * Parse the request target. A malformed `Host` header or request target must
 * answer 400 instead of throwing inside the `createServer` callback, where an
 * uncaught exception would take the whole host down (M8 B-05).
 */
function requestUrl(req: IncomingMessage, fallbackHost: string) {
  try {
    return new URL(req.url ?? "/", `http://${req.headers.host ?? fallbackHost}`)
  } catch {
    return undefined
  }
}

/** Percent-decode one path segment; a malformed escape is a client error, not a crash. */
function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return undefined
  }
}

/**
 * Write one chunk to a streaming response and wait for backpressure to clear —
 * unless the client is already gone, in which case `drain` never fires and the
 * caller would wait forever (M8 B-05).
 */
export function writeChunk(res: ServerResponse, chunk: string | Uint8Array) {
  if (res.destroyed || res.writableEnded) return Promise.resolve()
  if (res.write(chunk)) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const settle = () => {
      res.off("drain", settle)
      res.off("close", settle)
      res.off("error", settle)
      resolve()
    }
    res.once("drain", settle)
    res.once("close", settle)
    res.once("error", settle)
  })
}

/**
 * Start listening, failing the caller instead of the host when the port is
 * taken: an `error` event with no listener is an uncaught exception (M8 B-05).
 */
function listen(server: Server, port: number, host: string) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      // A socket-level failure after startup must not take the host down either.
      server.on("error", (error) => log.warn("mcp bridge server error", { error: error.message }))
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
}

async function readRaw(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** Headers that describe one hop only and must not be copied across the proxy. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  // The proxy re-encodes the body, so the upstream framing no longer applies.
  "content-length",
  "content-encoding",
])

const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] as const

/** Mirror of `isPrivateUrl` in `src/mcp/index.ts` so both paths pick the same proxy mode. */
function isPrivateUrl(url: URL): boolean {
  const host = url.hostname
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (!match) return false
  const [, a, b] = match.map(Number)
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/** Mirror of `mcpFetch` in `src/mcp/index.ts`: an intranet MCP server must bypass the system proxy. */
async function upstreamFetch(url: URL, proxy: boolean | undefined, init: RequestInit) {
  if (proxy === true || (proxy === undefined && !isPrivateUrl(url))) return fetch(url, init)
  const saved = Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]))
  for (const key of PROXY_ENV_KEYS) delete process.env[key]
  try {
    return await fetch(url, init)
  } finally {
    for (const key of PROXY_ENV_KEYS) {
      const value = saved[key]
      if (value !== undefined) process.env[key] = value
    }
  }
}

/**
 * Read one newline-terminated handshake line, keeping whatever follows it for
 * the child.
 *
 * The socket is paused as soon as the line is read: it stays in flowing mode
 * otherwise, and everything the client writes while the host re-checks the
 * grant and spawns the real command (the MCP `initialize` that follows the
 * handshake) would be dropped before `pipe` attaches (M8 B-05).
 */
export function readLine(socket: Socket, limit = 4096) {
  return new Promise<{ line: string; rest: Buffer } | undefined>((resolve) => {
    let buffer = Buffer.alloc(0)
    const cleanup = () => {
      socket.off("data", onData)
      socket.off("close", onClose)
      socket.off("error", onClose)
      socket.pause()
    }
    const onClose = () => {
      cleanup()
      resolve(undefined)
    }
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const index = buffer.indexOf(0x0a)
      if (index >= 0) {
        cleanup()
        resolve({ line: buffer.subarray(0, index).toString("utf8"), rest: buffer.subarray(index + 1) })
        return
      }
      if (buffer.length > limit) {
        cleanup()
        socket.destroy()
        resolve(undefined)
      }
    }
    socket.on("data", onData)
    socket.once("close", onClose)
    socket.once("error", onClose)
  })
}

/**
 * Loopback bridge exposing OctoAgent's MCP configuration and its existing OAuth
 * flow to the DSH runtime (phase 6).
 *
 * DSH has no OAuth: an authorization challenge surfaces as an ordinary
 * connection failure. This bridge keeps OctoAgent's `McpAuth` credential record
 * as the source of truth and exposes the authorization seam
 * (`startAuth` / `finishAuth`) plus the token state the plugin needs.
 *
 * B18: the list route no longer hands credentials to the runtime. Every server
 * is reached through a host-mediated endpoint instead:
 *
 * - a remote server is registered as the bridge's own loopback proxy URL, and
 *   the host injects the configured headers and the current OAuth bearer when
 *   it forwards each request;
 * - a stdio server is registered as a relay ticket, and the host spawns the
 *   real command with its real environment behind a loopback byte stream.
 *
 * Both endpoints re-check the grant on every use, so disabling a server or
 * losing its authorization stops the runtime's access on the next poll or
 * request rather than at the next restart.
 */
export async function startMcpBridge(options: McpBridgeOptions): Promise<McpBridge> {
  const host = options.host ?? "127.0.0.1"
  let httpPort = options.port ?? 0
  let relayPort = 0

  /** Per-server capability handles; they grant one endpoint, never a credential. */
  const tickets = new Map<string, string>()
  const children = new Set<ChildProcess>()
  const relays = new Map<string, Set<ChildProcess>>()
  const sockets = new Set<Socket>()
  /** In-flight upstream requests, so `close()` can abort what is still running. */
  const controllers = new Set<AbortController>()
  let audit = ""

  const ticketFor = (name: string) => {
    const existing = tickets.get(name)
    if (existing) return existing
    const minted = randomBytes(24).toString("base64url")
    tickets.set(name, minted)
    return minted
  }

  const decide = (name?: string) =>
    WithInstance.provide({
      directory: options.directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const config = yield* Config.Service
            const auth = yield* McpAuth.Service
            const cfg = yield* config.get()
            const servers = (cfg.mcp ?? {}) as Record<string, McpServerConfig>
            const names = name === undefined ? Object.keys(servers) : [name]
            const out: Array<{ name: string; grant: McpGrant }> = []
            for (const current of names) {
              const record = yield* auth.get(current)
              const expired = yield* auth.isTokenExpired(current)
              out.push({ name: current, grant: decideMcpGrant(servers[current], record, expired) })
            }
            return out
          }),
        ),
    })

  const stopRelay = (name: string) => {
    for (const child of relays.get(name) ?? []) child.kill("SIGTERM")
    relays.delete(name)
  }

  /**
   * MCP servers one OctoAgent agent may reach.
   *
   * The in-tree loop shows an agent the servers it binds in `agent.mcp` plus
   * every user-configured server (`mcp.toolsForAgent(agent.mcp, userMcpKeys)`);
   * a builtin server an agent does not bind stays invisible. An agent that is
   * not configured resolves to nothing: the scope fails closed instead of
   * handing out every server.
   *
   * A DSH session is governed by an agent (`governedAgent`), and a DSH agent
   * preset **is** an OctoAgent agent by name, so one agent-keyed scope answers
   * both the session route and the `agent-scope` route the preset plugin reads
   * to mask MCP tools per preset (M10-A-2).
   */
  const scopeForAgent = (name: string | undefined, directory: string) =>
    WithInstance.provide({
      directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const agents = yield* Agent.Service
            const config = yield* Config.Service
            const named = yield* (
              name === undefined ? agents.defaultAgent() : Effect.succeed(name)
            ).pipe(Effect.catch(() => Effect.succeed(undefined)))
            const agent = named === undefined ? undefined : yield* agents.get(named).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!agent) return undefined
            const cfg = yield* config.get()
            const userServers = Object.keys(cfg.mcp ?? {}).filter((key) => !BuiltinMCP.BUILTIN_MCP_KEYS.has(key))
            // Built-in agents carry their bindings on `Agent.Info`; an agent
            // declared in the configuration is read from the configuration,
            // because `Agent.Service` does not copy `mcp` off a config entry.
            const configured = (cfg.agent ?? {})[agent.name] as { mcp?: string[] } | undefined
            return { agent: agent.name, names: new Set([...(agent.mcp ?? configured?.mcp ?? []), ...userServers]) }
          }),
        ),
    })

  /** MCP servers one DSH session's agent may reach (M9-15). */
  const serversForSession = (mapping: RuntimeSessionMapping) =>
    scopeForAgent(governedAgent(mapping), mapping.directory)

  /** Forward one MCP request to the upstream server with host-held credentials. */
  const proxy = async (req: IncomingMessage, res: ServerResponse, name: string) => {
    const [entry] = await decide(name)
    const grant = entry?.grant
    if (!grant || !grant.granted) {
      const reason = grant?.reason ?? "unknown server"
      log.warn("refused an mcp proxy request for a server the DSH runtime may not use", { name, reason })
      json(res, 403, { error: { message: `mcp server "${name}" is not available to the DSH runtime: ${reason}` } })
      return
    }

    const upstream = new URL(grant.config.url!)
    const headers = new Headers()
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      // `accept-encoding` is dropped so the upstream answers in the encoding
      // this hop's own fetch negotiates and decodes.
      if (HOP_BY_HOP.has(lower) || lower === "authorization" || lower === "accept-encoding") continue
      if (lower === "x-octo-mcp-ticket") continue
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(key, item)
    }
    for (const [key, value] of Object.entries(grant.config.headers ?? {})) headers.set(key, value)
    if (grant.accessToken) headers.set("authorization", `Bearer ${grant.accessToken}`)

    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readRaw(req)
    const controller = new AbortController()
    controllers.add(controller)
    res.on("close", () => {
      controllers.delete(controller)
      controller.abort()
    })

    let response: Response
    try {
      response = await upstreamFetch(upstream, grant.config.proxy, {
        method: req.method,
        headers,
        ...(body && body.length > 0 ? { body } : {}),
        redirect: "manual",
        signal: controller.signal,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.warn("mcp upstream request failed", { name, error: message })
      if (res.headersSent) res.end()
      else json(res, 502, { error: { message: `mcp upstream request failed: ${message}` } })
      return
    }

    const out: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      if (!HOP_BY_HOP.has(key.toLowerCase())) out[key] = value
    })
    res.writeHead(response.status, out)
    if (!response.body) {
      res.end()
      return
    }
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || res.destroyed) break
        await writeChunk(res, value)
      }
      if (!res.destroyed) res.end()
    } catch (error) {
      log.warn("mcp proxy stream ended early", { name, error: error instanceof Error ? error.message : String(error) })
      res.destroy()
    }
  }

  /** Spawn the configured stdio server behind one loopback byte stream. */
  const attach = async (socket: Socket) => {
    const handshake = await readLine(socket)
    if (!handshake) return
    let parsed: { name?: unknown; ticket?: unknown }
    try {
      parsed = JSON.parse(handshake.line) as { name?: unknown; ticket?: unknown }
    } catch {
      socket.destroy()
      return
    }
    const name = String(parsed.name ?? "")
    const [entry] = await decide(name)
    const grant = entry?.grant
    const ticketOk = tickets.has(name) && tickets.get(name) === String(parsed.ticket ?? "")
    if (!ticketOk || !grant || !grant.granted || grant.config.type !== "local") {
      const reason = grant && !grant.granted ? grant.reason : "unknown server or relay ticket"
      log.warn("refused an mcp stdio relay for a server the DSH runtime may not use", { name, reason })
      socket.destroy()
      return
    }

    const [command, ...args] = grant.config.command!
    const child = spawn(command, args, {
      cwd: options.directory,
      env: { ...process.env, ...(grant.config.environment ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    })
    children.add(child)
    const owned = relays.get(name) ?? new Set<ChildProcess>()
    owned.add(child)
    relays.set(name, owned)
    log.info("mcp stdio relay attached", { name, command })

    child.on("error", (error) => {
      log.warn("mcp stdio server failed to start", { name, error: error.message })
      socket.destroy()
    })
    child.on("exit", () => {
      children.delete(child)
      owned.delete(child)
      socket.end()
    })
    // AT20: an MCP server's stderr can carry its own credentials or user data,
    // so only its size is logged — never the content.
    child.stderr?.on("data", (chunk: Buffer) => log.debug("mcp server wrote to stderr", { name, bytes: chunk.length }))
    child.stdin.on("error", () => {})
    child.stdout.on("error", () => {})
    if (handshake.rest.length > 0) child.stdin.write(handshake.rest)
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
    socket.on("close", () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM")
        setTimeout(() => child.kill("SIGKILL"), 5_000).unref()
      }
    })
  }

  const relay = createSocketServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => {})
    void attach(socket).catch((error) => {
      log.warn("mcp stdio relay failed", { error: error instanceof Error ? error.message : String(error) })
      socket.destroy()
    })
  })

  const server = createServer((req, res) => {
    const url = requestUrl(req, host)
    if (!url) {
      json(res, 400, { error: { message: "malformed request target or host header" } })
      return
    }
    const proxyRoute = /^\/runtime\/mcp\/http\/([^/]+)$/.exec(url.pathname)
    const proxyName = proxyRoute ? decodeSegment(proxyRoute[1]!) : undefined
    if (proxyRoute && proxyName === undefined) {
      json(res, 400, { error: { message: "malformed proxy server name" } })
      return
    }
    const ticket = url.searchParams.get("ticket") ?? String(req.headers["x-octo-mcp-ticket"] ?? "")
    const authorized =
      tokenMatches(req.headers.authorization, options.token) ||
      (proxyName !== undefined && ticket.length > 0 && tickets.get(proxyName) === ticket)
    if (!authorized) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      if (proxyName !== undefined) {
        await proxy(req, res, proxyName)
        return
      }

      if (req.method === "GET" && url.pathname === "/runtime/mcp/list") {
        // M9-15: with a session, the list is scoped to that session's agent.
        const sessionId = url.searchParams.get("sessionId")
        const mapping = sessionId === null || sessionId.length === 0 ? undefined : RuntimeSessionMap.get(sessionId)
        if (sessionId !== null && sessionId.length > 0 && !mapping) {
          json(res, 403, { error: { message: `mcp list refused: unknown runtime session "${sessionId}"` } })
          return
        }
        const scope = mapping ? await serversForSession(mapping) : undefined
        if (mapping && !scope) {
          json(res, 403, {
            error: { message: `mcp list refused: agent "${governedAgent(mapping) ?? "default"}" is not configured` },
          })
          return
        }
        const decisions = await decide()
        const servers: McpBridgeServer[] = []
        const withheld: Array<{ name: string; reason: string }> = []
        for (const { name, grant } of decisions) {
          if (scope && !scope.names.has(name)) {
            // Not bound to this session's agent: the capability handle and the
            // live relays go away with it.
            tickets.delete(name)
            stopRelay(name)
            withheld.push({ name, reason: `not bound to agent "${scope.agent}"` })
            continue
          }
          if (!grant.granted) {
            // A withheld server loses its capability handle and its live relays.
            tickets.delete(name)
            stopRelay(name)
            withheld.push({ name, reason: grant.reason })
            continue
          }
          servers.push(
            grant.config.type === "local"
              ? {
                  name,
                  transport: "stdio",
                  relay: { host, port: relayPort, ticket: ticketFor(name) },
                  ...budgets(grant.config),
                }
              : {
                  name,
                  transport: "streamable-http",
                  url: `http://${host}:${httpPort}/runtime/mcp/http/${encodeURIComponent(name)}?ticket=${ticketFor(name)}`,
                  ...budgets(grant.config),
                },
          )
        }
        const signature = JSON.stringify({ agent: scope?.agent, servers: servers.map((server) => server.name), withheld })
        if (signature !== audit) {
          audit = signature
          // Audit record of what the runtime may reach; names and reasons only.
          log.info("mcp servers handed to the DSH runtime", {
            servers: servers.map((server) => server.name),
            withheld,
          })
        }
        json(res, 200, { servers, withheld })
        return
      }

      if (req.method === "GET" && url.pathname === "/runtime/mcp/agent-scope") {
        // M10-A-2: DSH 0.2.2's `mcpManager.register` has no session dimension,
        // so the plugin registers the workspace union and the per-agent scope is
        // enforced as a tool mask inside each agent preset. This route is what
        // that mask reads; it carries names and reasons only, never a credential.
        const agent = url.searchParams.get("agent") ?? ""
        const scope = await scopeForAgent(agent.length > 0 ? agent : undefined, options.directory)
        if (!scope) {
          json(res, 403, { error: { message: `mcp agent scope refused: agent "${agent}" is not configured` } })
          return
        }
        const decisions = await decide()
        const known = decisions.map((entry) => entry.name)
        json(res, 200, { agent: scope.agent, servers: known.filter((name) => scope.names.has(name)), known })
        return
      }

      if (req.method === "GET" && url.pathname === "/runtime/mcp/auth/state") {
        const name = url.searchParams.get("name") ?? ""
        const state = await WithInstance.provide({
          directory: options.directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                const auth = yield* McpAuth.Service
                const entry = yield* auth.get(name)
                const expired = yield* auth.isTokenExpired(name)
                return { name, hasTokens: Boolean(entry?.tokens), expired }
              }),
            ),
        })
        json(res, 200, state)
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/mcp/auth/start") {
        const body = await readLimitedBody(req)
        const name = String(body.name ?? "")
        const started = await WithInstance.provide({
          directory: options.directory,
          fn: () => AppRuntime.runPromise(MCP.Service.use((mcp) => mcp.startAuth(name))),
        })
        json(res, 200, started)
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/mcp/auth/finish") {
        const body = await readLimitedBody(req)
        const name = String(body.name ?? "")
        const code = String(body.code ?? "")
        const status = await WithInstance.provide({
          directory: options.directory,
          fn: () => AppRuntime.runPromise(MCP.Service.use((mcp) => mcp.finishAuth(name, code))),
        })
        json(res, 200, { status })
        return
      }

      json(res, 404, { error: { message: `unknown mcp-bridge route: ${req.method} ${url.pathname}` } })
    }

    void run().catch((error) => {
      if (res.destroyed || res.writableEnded) return
      if (!res.headersSent) json(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } })
      else res.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      relay.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      relay.off("error", onError)
      relay.on("error", (error) => log.warn("mcp relay server error", { error: error.message }))
      resolve()
    }
    relay.once("error", onError)
    relay.once("listening", onListening)
    relay.listen(0, host)
  })
  const relayAddress = relay.address()
  relayPort = typeof relayAddress === "object" && relayAddress ? relayAddress.port : 0

  // A port that is already taken must reject the caller, not crash the host,
  // and must not leave the relay listening behind it.
  await listen(server, options.port ?? 0, host).catch(async (error) => {
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    await new Promise<void>((resolve) => relay.close(() => resolve()))
    throw error
  })
  const address = server.address()
  httpPort = typeof address === "object" && address ? address.port : (options.port ?? 0)

  return {
    url: `http://${host}:${httpPort}`,
    close: async () => {
      for (const controller of controllers) controller.abort()
      controllers.clear()
      server.closeAllConnections()
      const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()))
      const relayClosed = new Promise<void>((resolve) => relay.close(() => resolve()))
      // Stop listening first, then drop what is still connected: a live relay
      // socket would otherwise keep `relay.close()` pending forever.
      for (const socket of sockets) socket.destroy()
      for (const child of children) child.kill("SIGKILL")
      children.clear()
      relays.clear()
      sockets.clear()
      await Promise.all([httpClosed, relayClosed])
    },
  }
}
