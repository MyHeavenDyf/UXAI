import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { Effect } from "effect"
import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { MCP } from "@/mcp"
import { McpAuth } from "@/mcp/auth"
import { WithInstance } from "@/project/with-instance"

export type McpBridgeOptions = { directory: string; token: string; host?: string; port?: number }
export type McpBridge = { url: string; close: () => Promise<void> }

export type DshMcpEntry = {
  transport: "stdio" | "streamable-http"
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  url: string
  headers: Record<string, string>
  toolCallTimeoutMs: number
  startupTimeoutMs: number
  closeTimeoutMs: number
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString("utf8")
  return text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {}
}

/**
 * Map one OctoAgent MCP server config to a DSH `mcp-manager` entry.
 *
 * DSH supports `stdio` and `streamable-http` only, and its entry schema requires
 * explicit `toolCallTimeoutMs` / `closeTimeoutMs`. Stored OAuth tokens are
 * injected as a bearer header so an authorized server connects without DSH
 * needing its own OAuth flow (decision D-040).
 */
export function toDshEntry(
  config: { type?: string; command?: string[]; environment?: Record<string, string>; url?: string; headers?: Record<string, string>; timeout?: number; enabled?: boolean },
  accessToken?: string,
): DshMcpEntry | undefined {
  if (config.enabled === false) return undefined
  const timeout = config.timeout ?? 5000
  const headers = { ...(config.headers ?? {}) }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  if (config.type === "local") {
    const command = config.command ?? []
    if (command.length === 0) return undefined
    return {
      transport: "stdio",
      command: command[0]!,
      args: command.slice(1),
      env: config.environment ?? {},
      cwd: "",
      url: "",
      headers: {},
      toolCallTimeoutMs: timeout,
      startupTimeoutMs: Math.max(30_000, timeout),
      closeTimeoutMs: 5_000,
    }
  }

  if (config.type === "remote" && config.url) {
    return {
      transport: "streamable-http",
      command: "",
      args: [],
      env: {},
      cwd: "",
      url: config.url,
      headers,
      toolCallTimeoutMs: timeout,
      startupTimeoutMs: Math.max(30_000, timeout),
      closeTimeoutMs: 5_000,
    }
  }

  return undefined
}

/**
 * Loopback bridge exposing OctoAgent's MCP configuration and its existing OAuth
 * flow to the DSH runtime (phase 6).
 *
 * DSH has no OAuth: an authorization challenge surfaces as an ordinary
 * connection failure. This bridge keeps OctoAgent's `McpAuth` credential record
 * as the source of truth and exposes the authorization seam
 * (`startAuth` / `finishAuth`) plus the token state the plugin needs to inject
 * a bearer header.
 */
export async function startMcpBridge(options: McpBridgeOptions): Promise<McpBridge> {
  const host = options.host ?? "127.0.0.1"

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`)
    if (req.headers.authorization !== `Bearer ${options.token}`) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      if (req.method === "GET" && url.pathname === "/runtime/mcp/list") {
        const payload = await WithInstance.provide({
          directory: options.directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                const config = yield* Config.Service
                const auth = yield* McpAuth.Service
                const cfg = yield* config.get()
                const servers = (cfg.mcp ?? {}) as Record<string, Parameters<typeof toDshEntry>[0]>
                const out: Array<{ name: string; entry: DshMcpEntry }> = []
                for (const [name, info] of Object.entries(servers)) {
                  const stored = yield* auth.get(name)
                  const entry = toDshEntry(info, stored?.tokens?.accessToken)
                  if (entry) out.push({ name, entry })
                }
                return { servers: out }
              }),
            ),
        })
        json(res, 200, payload)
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
        const body = await readBody(req)
        const name = String(body.name ?? "")
        const started = await WithInstance.provide({
          directory: options.directory,
          fn: () => AppRuntime.runPromise(MCP.Service.use((mcp) => mcp.startAuth(name))),
        })
        json(res, 200, started)
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/mcp/auth/finish") {
        const body = await readBody(req)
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
      if (!res.headersSent) json(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } })
      else res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)
  return { url: `http://${host}:${port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}
