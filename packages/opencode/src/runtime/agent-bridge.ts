/**
 * Isolation-layer bridge; DSH is an unmodifiable black box (public surface ④,
 * capability-ownership: product agent metadata served to DSH).
 * Boundary charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"

const log = Log.create({ service: "runtime-agent-bridge" })

import { tokenMatches } from "./tool-bridge"

export type AgentBridgeOptions = { directory: string; token: string; host?: string; port?: number }
export type AgentBridge = { url: string; close: () => Promise<void> }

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
      server.on("error", (error) => log.warn("agent bridge server error", { error: error.message }))
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
}

export type RuntimeAgent = {
  name: string
  description: string | null
  mode: string
  hidden: boolean
  hasPrompt: boolean
  promptChars: number
  prompt: string | null
  model: { providerID: string; modelID: string } | null
}

/** Read OctoAgent's agent catalog for one directory (shared by the bridge and the profile). */
export async function listRuntimeAgents(directory: string): Promise<RuntimeAgent[]> {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const list = yield* agents.list()
          return list.map((agent) => ({
            name: agent.name,
            description: agent.description ?? null,
            mode: agent.mode,
            hidden: agent.hidden === true,
            hasPrompt: Boolean(agent.prompt),
            promptChars: agent.prompt?.length ?? 0,
            prompt: agent.prompt ?? null,
            model: agent.model ? { providerID: agent.model.providerID, modelID: agent.model.modelID } : null,
            // Whole-tool permission rules are mapped to DSH tool restrictions by
            // the agent-tools preset plugin (sixth review R-53).
            permission: agent.permission ?? [],
          }))
        }),
      ),
  })
}

/**
 * Loopback bridge exposing OctoAgent's agent catalog to the DSH runtime
 * (phase 7).
 *
 * DSH delegates through `ctx.subagents` providers and agent presets; OctoAgent
 * keeps its own agent registry (`octo_make` / `octo_design` / `octo_code` and
 * hidden agents). This bridge is the read side used to map delegation targets
 * and to keep the two catalogs inspectable from one place.
 */
export async function startAgentBridge(options: AgentBridgeOptions): Promise<AgentBridge> {
  const host = options.host ?? "127.0.0.1"
  const server = createServer((req, res) => {
    const url = requestUrl(req, host)
    if (!url) {
      json(res, 400, { error: { message: "malformed request target or host header" } })
      return
    }
    if (!tokenMatches(req.headers.authorization, options.token)) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }
    if (req.method === "GET" && url.pathname === "/runtime/agent/list") {
      void listRuntimeAgents(options.directory)
        .then((agents) => json(res, 200, { agents }))
        .catch((error) => {
          if (res.destroyed || res.writableEnded) return
          json(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } })
        })
      return
    }
    json(res, 404, { error: { message: `unknown agent-bridge route: ${req.method} ${url.pathname}` } })
  })

  await listen(server, options.port ?? 0, host)
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)
  return {
    url: `http://${host}:${port}`,
    close: () => {
      // A request still in flight would otherwise keep `server.close()` pending.
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
