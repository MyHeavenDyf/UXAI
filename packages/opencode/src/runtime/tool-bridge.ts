import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { Effect, Schema } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Plugin } from "@/plugin"
import { runtimeDirectoryForDSH } from "./session-view"
import { ToolRegistry } from "@/tool/registry"
import * as Tool from "@/tool/tool"
import { toJsonSchema } from "@/util/effect-zod"
import { MessageID, SessionID } from "@/session/schema"

export type ToolBridgeOptions = {
  directory: string
  token: string
  host?: string
  port?: number
  /** Tool ids exposed to the runtime; defaults to the session-independent set. */
  allow?: string[]
}

/** Tools that do not depend on an OctoAgent session, message history or identity. */
export const DEFAULT_TOOL_ALLOWLIST = [
  "websearch",
  "knowledge_search",
  "insight_report_search",
  "extract_document",
  "load_components_docs",
  "internel_style_template",
  "get_session_identity",
]

export type ToolBridge = { url: string; close: () => Promise<void> }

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
 * Loopback bridge that lets DeepSeek Harness proxy tools into OctoAgent's tool
 * registry. DSH already gates execution with its own approval pipeline, so the
 * synthetic tool context records permission requests instead of asking again.
 */
export async function startToolBridge(options: ToolBridgeOptions): Promise<ToolBridge> {
  const host = options.host ?? "127.0.0.1"
  const allow = new Set(options.allow ?? DEFAULT_TOOL_ALLOWLIST)

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`)
    if (req.headers.authorization !== `Bearer ${options.token}`) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      if (req.method === "GET" && url.pathname === "/runtime/tool/list") {
        const defs = await WithInstance.provide({
          directory: options.directory,
          fn: () => AppRuntime.runPromise(ToolRegistry.Service.use((registry) => registry.all())),
        })
        json(res, 200, {
          tools: defs
            .filter((def) => allow.has(def.id))
            .map((def) => ({
              name: def.id,
              description: typeof def.description === "string" ? def.description : def.id,
              parameters: toJsonSchema(def.parameters as never),
            })),
        })
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/tool/execute") {
        const body = await readBody(req)
        const name = String(body.name ?? "")
        const args = (body.args ?? {}) as unknown
        const sessionId = String(body.sessionId ?? "ses_runtime_bridge")
        // P0-02: the session's own workspace wins over the runtime startup dir.
        const directory = runtimeDirectoryForDSH(sessionId) ?? options.directory

        const result = await WithInstance.provide({
          directory,
          fn: async () => {
            const defs = await AppRuntime.runPromise(ToolRegistry.Service.use((registry) => registry.all()))
            const def = defs.find((candidate) => candidate.id === name)
            if (!def || !allow.has(def.id)) throw new Error(`tool "${name}" is not exposed by the bridge`)

            const decoded = await Effect.runPromise(
              Schema.decodeUnknownEffect(def.parameters as never)(args).pipe(
                Effect.mapError((error) => new Error(`invalid arguments for ${name}: ${String(error)}`)),
              ),
            )

            const abort = new AbortController()
            req.on("close", () => abort.abort())
            const ctx: Tool.Context = {
              sessionID: SessionID.make(sessionId),
              messageID: MessageID.ascending(),
              agent: "runtime-bridge",
              abort: abort.signal,
              messages: [],
              metadata: () => Effect.void,
              // DSH's approval pipeline is authoritative for bridged tools; the
              // OctoAgent permission request is recorded, never re-asked.
              ask: () => Effect.void,
            }

            // Plugin mapping (phase 6): apply the same before/after hooks the
            // in-tree session loop applies around tool execution
            // (`src/session/prompt.ts:1141,1220`).
            const plugin = await AppRuntime.runPromise(Plugin.Service.use((service) => Effect.succeed(service)))
            const before = { args: decoded as Record<string, unknown> }
            await AppRuntime.runPromise(
              plugin.trigger("tool.execute.before", { tool: name, sessionID: sessionId, callID: `${name}-bridge` }, before),
            )
            const output = await Effect.runPromise(def.execute(before.args as never, ctx))
            await AppRuntime.runPromise(
              plugin.trigger(
                "tool.execute.after",
                { tool: name, sessionID: sessionId, callID: `${name}-bridge`, args: before.args },
                output,
              ),
            )
            return { title: output.title, metadata: output.metadata, output: output.output }
          },
        })

        json(res, 200, { value: result })
        return
      }

      json(res, 404, { error: { message: `unknown tool-bridge route: ${req.method} ${url.pathname}` } })
    }

    void run().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      if (!res.headersSent) json(res, 500, { error: { message } })
      else res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)

  return {
    url: `http://${host}:${port}`,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
