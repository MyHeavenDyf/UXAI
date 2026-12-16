import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { Global } from "@opencode-ai/core/global"
import { RELAY_SOURCE, toDshEntry } from "../../../octo-mcp-bridge/index.js"
import { startMcpBridge, type McpBridge, type McpBridgeServer } from "../../src/runtime/mcp-bridge"

// Synthetic secrets: they exist to prove they never leave the host. They are
// never written to a snapshot, a log assertion or a response body assertion.
const OAUTH_TOKEN = "b18-oauth-access-token"
const EXPIRED_TOKEN = "b18-expired-access-token"
const FOREIGN_TOKEN = "b18-foreign-access-token"
const HEADER_SECRET = "b18-header-api-key"
const ENV_SECRET = "b18-local-env-secret"

const TOKEN = "b18-bridge-token"
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }
/** Whatever the host sent back on a refused relay connection. */
const received: string[] = []

describe("B18: the DSH runtime reaches MCP servers through the host, never through their credentials", () => {
  let upstream: Server
  let upstreamUrl = ""
  let bridge: McpBridge
  let root: string
  let workspace: string
  let authFile: string
  let relayScript: string
  /** Every request the upstream MCP server received, with the headers the host injected. */
  const upstreamHeaders: Array<Record<string, string | undefined>> = []

  const list = async () => {
    const response = await fetch(bridge.url + "/runtime/mcp/list", { headers })
    expect(response.status).toBe(200)
    return { raw: await response.text() }
  }

  const servers = async () => {
    const response = await fetch(bridge.url + "/runtime/mcp/list", { headers })
    return (await response.json()) as {
      servers: McpBridgeServer[]
      withheld: Array<{ name: string; reason: string }>
    }
  }

  const writeAuth = async (records: Record<string, unknown>) => {
    await mkdir(path.dirname(authFile), { recursive: true })
    await writeFile(authFile, JSON.stringify(records, null, 2), { mode: 0o600 })
  }

  const authorizedRecords = () => ({
    "authorized-remote": { tokens: { accessToken: OAUTH_TOKEN, expiresAt: Date.now() / 1000 + 3600 }, serverUrl: upstreamUrl },
    "disabled-remote": { tokens: { accessToken: OAUTH_TOKEN, expiresAt: Date.now() / 1000 + 3600 }, serverUrl: upstreamUrl },
    "unauthorized-remote": { clientInfo: { clientId: "client-1" }, serverUrl: upstreamUrl },
    "expired-remote": { tokens: { accessToken: EXPIRED_TOKEN, expiresAt: Date.now() / 1000 - 60 }, serverUrl: upstreamUrl },
    "foreign-remote": {
      tokens: { accessToken: FOREIGN_TOKEN, expiresAt: Date.now() / 1000 + 3600 },
      serverUrl: "https://elsewhere.example.com/mcp",
    },
  })

  beforeAll(async () => {
    // One real streamable-http MCP server stands in for an authorized remote server.
    upstream = createServer((req, res) => {
      upstreamHeaders.push({ authorization: req.headers.authorization, "x-api-key": req.headers["x-api-key"] as string })
      const server = new McpServer({ name: "upstream", version: "1" }, { capabilities: { tools: {} } })
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }],
      }))
      server.setRequestHandler(CallToolRequestSchema, async (request) => ({
        content: [{ type: "text", text: `echo:${String((request.params.arguments as { text?: string } | undefined)?.text)}` }],
      }))
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      void server.connect(transport).then(() => transport.handleRequest(req, res))
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    const address = upstream.address()
    upstreamUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/mcp`

    root = await mkdtemp(path.join(os.tmpdir(), "octo-b18-"))
    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })

    // A real stdio MCP server: it reports whether the host gave it its
    // environment, without echoing the value itself.
    const resolve = (specifier: string) => JSON.stringify(pathToFileURL(Bun.resolveSync(specifier, import.meta.dir)).href)
    const fixture = path.join(root, "fixture-stdio.mjs")
    await writeFile(
      fixture,
      `import { Server } from ${resolve("@modelcontextprotocol/sdk/server/index.js")}
import { StdioServerTransport } from ${resolve("@modelcontextprotocol/sdk/server/stdio.js")}
import { CallToolRequestSchema, ListToolsRequestSchema } from ${resolve("@modelcontextprotocol/sdk/types.js")}

const server = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: "probe", description: "probe", inputSchema: { type: "object", properties: {} } }],
}))
server.setRequestHandler(CallToolRequestSchema, async () => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({
        hasSecret: typeof process.env.SECRET_TOKEN === "string",
        secretLength: (process.env.SECRET_TOKEN ?? "").length,
        argv: process.argv.slice(2),
      }),
    },
  ],
}))
await server.connect(new StdioServerTransport())
`,
    )

    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        mcp: {
          "authorized-remote": {
            type: "remote",
            url: upstreamUrl,
            headers: { "X-Api-Key": HEADER_SECRET },
            timeout: 20_000,
          },
          "public-remote": { type: "remote", url: upstreamUrl, timeout: 20_000 },
          "disabled-remote": { type: "remote", url: upstreamUrl, enabled: false },
          "unauthorized-remote": { type: "remote", url: upstreamUrl },
          "expired-remote": { type: "remote", url: upstreamUrl },
          "foreign-remote": { type: "remote", url: upstreamUrl },
          "local-secret": {
            type: "local",
            command: [process.execPath, fixture],
            environment: { SECRET_TOKEN: ENV_SECRET },
            timeout: 20_000,
          },
        },
      }),
    )

    authFile = path.join(Global.Path.data, "mcp-auth.json")
    await writeAuth(authorizedRecords())

    relayScript = path.join(root, "relay.mjs")
    await writeFile(relayScript, RELAY_SOURCE, { mode: 0o700 })

    bridge = await startMcpBridge({ directory: workspace, token: TOKEN })
  }, 120_000)

  afterAll(async () => {
    await bridge?.close()
    upstream?.closeAllConnections()
    await new Promise<void>((resolve) => upstream?.close(() => resolve()))
  })

  test("rejects an unauthenticated list", async () => {
    const response = await fetch(bridge.url + "/runtime/mcp/list")
    expect(response.status).toBe(401)
  })

  test("hands out no OAuth token, header value, environment value or upstream address", async () => {
    const { raw } = await list()
    expect(raw).not.toContain(OAUTH_TOKEN)
    expect(raw).not.toContain(EXPIRED_TOKEN)
    expect(raw).not.toContain(FOREIGN_TOKEN)
    expect(raw).not.toContain(HEADER_SECRET)
    expect(raw).not.toContain(ENV_SECRET)
    // Not even the upstream endpoint is disclosed: the runtime talks to the host.
    expect(raw).not.toContain(upstreamUrl)

    const payload = JSON.parse(raw) as { servers: McpBridgeServer[]; withheld: Array<{ name: string; reason: string }> }
    for (const server of payload.servers) {
      expect(server).not.toHaveProperty("env")
      expect(server).not.toHaveProperty("headers")
      expect(server).not.toHaveProperty("command")
      expect(server).not.toHaveProperty("environment")
    }
    const names = payload.servers.map((server) => server.name)
    expect(names).toContain("authorized-remote")
    expect(names).toContain("public-remote")
    expect(names).toContain("local-secret")
    expect(names).not.toContain("disabled-remote")
    expect(names).not.toContain("unauthorized-remote")
    expect(names).not.toContain("expired-remote")
    expect(names).not.toContain("foreign-remote")

    const withheld = Object.fromEntries(payload.withheld.map((item) => [item.name, item.reason]))
    expect(withheld["disabled-remote"]).toBe("disabled in configuration")
    expect(withheld["unauthorized-remote"]).toBe("oauth credentials are recorded but no token is stored")
    expect(withheld["expired-remote"]).toBe("stored oauth token is expired")
    expect(withheld["foreign-remote"]).toBe("stored oauth credentials belong to a different server url")
  })

  test("an authorized remote server still works: the host injects the bearer and the configured headers", async () => {
    const payload = await servers()
    const server = payload.servers.find((item) => item.name === "authorized-remote")
    expect(server?.transport).toBe("streamable-http")
    if (!server || server.transport !== "streamable-http") throw new Error("authorized-remote was not handed out")

    const client = new Client({ name: "dsh-side", version: "1" })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["echo"])
    const result = await client.callTool({ name: "echo", arguments: { text: "hello" } })
    expect(result.content).toEqual([{ type: "text", text: "echo:hello" }])
    await client.close()

    // The credential reached the upstream server because the host put it there.
    expect(upstreamHeaders.at(-1)).toMatchObject({ authorization: `Bearer ${OAUTH_TOKEN}`, "x-api-key": HEADER_SECRET })
  }, 60_000)

  test("a stdio server still works: the host spawns it with its environment, DSH sees only a relay ticket", async () => {
    const payload = await servers()
    const server = payload.servers.find((item) => item.name === "local-secret")
    expect(server?.transport).toBe("stdio")
    if (!server || server.transport !== "stdio") throw new Error("local-secret was not handed out")

    // The entry DSH's mcp-manager would receive holds no secret.
    const entry = toDshEntry(server, relayScript)
    expect(entry.env).toEqual({})
    expect(JSON.stringify(entry)).not.toContain(ENV_SECRET)
    expect(JSON.stringify(entry)).not.toContain(OAUTH_TOKEN)

    const client = new Client({ name: "dsh-side", version: "1" })
    await client.connect(
      new StdioClientTransport({ command: entry.command, args: entry.args, env: {}, stderr: "pipe" }),
    )
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["probe"])
    const result = await client.callTool({ name: "probe", arguments: {} })
    const probe = JSON.parse((result.content as Array<{ type: string; text: string }>)[0]!.text) as {
      hasSecret: boolean
      secretLength: number
      argv: string[]
    }
    // The server got its environment from the host, and the runtime got the
    // server's answer without ever holding the value.
    expect(probe).toMatchObject({ hasSecret: true, secretLength: ENV_SECRET.length })
    // The host ran the configured command itself; the shim passed no arguments of its own.
    expect(probe.argv).toEqual([])
    await client.close()
  }, 60_000)

  test("losing authorization stops the runtime's access on the next poll and on the very next request", async () => {
    const before = await servers()
    const remote = before.servers.find((item) => item.name === "authorized-remote")
    const local = before.servers.find((item) => item.name === "local-secret")
    if (!remote || remote.transport !== "streamable-http" || !local || local.transport !== "stdio") {
      throw new Error("expected both servers to be handed out before revocation")
    }

    // The user signs the authorized server out: the client registration stays,
    // the tokens are gone, so the server is no longer in an authorized state.
    const records = authorizedRecords()
    ;(records as Record<string, unknown>)["authorized-remote"] = {
      clientInfo: { clientId: "client-1" },
      serverUrl: upstreamUrl,
    }
    await writeAuth(records)

    const after = await servers()
    expect(after.servers.map((server) => server.name)).not.toContain("authorized-remote")
    expect(after.withheld.find((item) => item.name === "authorized-remote")?.reason).toBe(
      "oauth credentials are recorded but no token is stored",
    )

    // The capability handle the runtime already holds is revoked with the grant.
    const proxied = await fetch(remote.url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    expect(proxied.status).toBe(401)

    // Even with the bridge's own bearer, the endpoint refuses: policy is
    // enforced when the connection is made, not when the list was served.
    const forced = await fetch(bridge.url + "/runtime/mcp/http/authorized-remote", {
      method: "POST",
      headers,
      body: "{}",
    })
    expect(forced.status).toBe(403)
    expect(await forced.json()).toEqual({
      error: {
        message:
          'mcp server "authorized-remote" is not available to the DSH runtime: oauth credentials are recorded but no token is stored',
      },
    })

    // A relay connection without the capability handle is refused: the host
    // closes it without spawning anything and without speaking MCP.
    received.length = 0
    let closed = false
    const socket = await Bun.connect({
      hostname: local.relay.host,
      port: local.relay.port,
      socket: {
        data(_socket, chunk) {
          received.push(Buffer.from(chunk).toString("utf8"))
        },
        close() {
          closed = true
        },
      },
    })
    socket.write(JSON.stringify({ name: "local-secret", ticket: "not-the-issued-ticket" }) + "\n")
    await Bun.sleep(500)
    expect(closed).toBe(true)
    expect(received.join("")).not.toContain("jsonrpc")
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Test isolation: these suites repoint the process environment (XDG dirs,
// OPENCODE_DB, runtime flags). Bun runs every file in one process, so the
// original environment is restored afterwards — otherwise later files in a
// full-suite run inherit a temp data directory and fail.
// ---------------------------------------------------------------------------
const ORIGINAL_ENV = { ...process.env }
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})
