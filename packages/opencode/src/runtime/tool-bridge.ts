/**
 * Isolation-layer bridge; DSH is an unmodifiable black box (public surface ④,
 * capability-ownership D1: tools execute in the Octo ToolRegistry).
 * Boundary charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 */
import { createHash, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { Effect, Schema } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { ModelID, ProviderID } from "@/provider/schema"
import { Permission } from "@/permission"
import { Session } from "@/session/session"
import { WithInstance } from "@/project/with-instance"
import { Plugin } from "@/plugin"
import { MessageID, SessionID } from "@/session/schema"
import { ToolRegistry } from "@/tool/registry"
import * as Tool from "@/tool/tool"
import { toJsonSchema } from "@/util/effect-zod"
import { RuntimeSessionMap, governedAgent, type RuntimeSessionMapping } from "./session-map"
import { deniedByRuleset, presetToolMask } from "./permission-alias"
import { Approvals, NATIVE_GATED_TOOLS } from "./approval"
import { engineForDshSession } from "./engine"

const log = Log.create({ service: "runtime-tool-bridge" })

export type ToolBridgeOptions = {
  directory: string
  token: string
  /**
   * Runtime route of the owning process. Tool visibility follows
   * `ToolRegistry.tools({ agent, providerID, modelID })`, exactly like the
   * in-tree loop, so agent- and provider-level restrictions keep applying.
   */
  provider?: string
  model?: string
  host?: string
  port?: number
  /** Additional tool ids exposed on top of the agent's visible set. */
  allow?: string[]
  /**
   * Fills in the mapping of a DSH session the product has not listed yet
   * (delegated child sessions). Returning undefined keeps the call refused.
   */
  resolveSession?: (dshSessionID: string) => Promise<RuntimeSessionMapping | undefined>
  /** Resolve a mapping for one approval without writing it to the registry. */
  resolveSessionForApproval?: (dshSessionID: string) => Promise<RuntimeSessionMapping | undefined>
}

/**
 * Tools that do not depend on an OctoAgent session, message history or
 * identity. Agent-only tools (`knowledge_search`, `insight_report_search`,
 * `get_session_identity`) are deliberately absent: they need the identity
 * context the bridge cannot supply and are only visible to `octo_insight`
 * (ninth review P0-01).
 */
export const DEFAULT_TOOL_ALLOWLIST = ["websearch", "extract_document", "load_components_docs", "internel_style_template"]

export type ToolBridge = { url: string; close: () => Promise<void> }

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

/** HTTP status carried by a bridge error (`readBody` answers 413 through it). */
function statusOf(error: unknown) {
  const status = (error as { status?: unknown } | undefined)?.status
  return typeof status === "number" ? status : 500
}

/**
 * Constant-time bearer check (M10-A-7). `header !== \`Bearer ${token}\`` leaked
 * the token length and, through the comparison's early exit, its prefix; both
 * sides are hashed first so `timingSafeEqual` always sees equal lengths.
 */
export function tokenMatches(header: string | undefined, token: string) {
  if (!token || header === undefined) return false
  const provided = createHash("sha256").update(header).digest()
  const expected = createHash("sha256").update(`Bearer ${token}`).digest()
  return timingSafeEqual(provided, expected)
}

/** Upper bound for one request body; `OCTO_TOOL_BRIDGE_MAX_BODY_BYTES` overrides. */
export const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024

function maxBodyBytes() {
  const raw = Number(process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_BODY_BYTES
}

function badRequest(message: string) {
  return Object.assign(new Error(message), { status: 400 })
}

function tooLarge(limit: number) {
  return Object.assign(new Error(`request body larger than ${limit} bytes`), { status: 413 })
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
      server.on("error", (error) => log.warn("tool bridge server error", { error: error.message }))
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
}

/**
 * Read one JSON body under a hard size limit (M10-A-7). The body used to be
 * read to the end and concatenated, so anything that could reach the loopback
 * port could make the host allocate without bound.
 */
export async function readBody(req: IncomingMessage) {
  const limit = maxBodyBytes()
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit)
  const chunks: Buffer[] = []
  let size = 0
  let exceeded = false
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) {
      // Keep draining so the 413 can still be written, but stop buffering.
      exceeded = true
      // A peer that keeps streaming past this point is not worth the socket.
      if (size > limit * 16) {
        req.destroy()
        break
      }
      continue
    }
    chunks.push(chunk as Buffer)
  }
  if (exceeded) throw tooLarge(limit)
  const text = Buffer.concat(chunks).toString("utf8")
  if (!text.trim()) return {}
  try {
    const body: unknown = JSON.parse(text)
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>
  } catch {
    throw badRequest("invalid JSON request body")
  }
  throw badRequest("expected JSON object")
}

/**
 * Abort controller for one tool call (M9-37).
 *
 * `res` closes when the client goes away. The request's own `close` fires as
 * soon as its body has been read, so a listener attached after `readBody`
 * never fires and an abandoned tool call kept running to completion. A
 * response that already ended is not an abandonment, hence the guard.
 */
export function createCallAbort(res: ServerResponse) {
  const abort = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) abort.abort()
  })
  return abort
}

/**
 * Loopback bridge that lets DeepSeek Harness proxy tools into OctoAgent's tool
 * registry. DSH's sandbox does not gate these tools (RISK_REGISTER R-40), so the
 * bridge is the permission boundary: only tools visible to the session's agent
 * are exposed and every call goes through the product's `Permission.ask`.
 */
export async function startToolBridge(options: ToolBridgeOptions) {
  const host = options.host ?? "127.0.0.1"
  const allow = new Set([...DEFAULT_TOOL_ALLOWLIST, ...(options.allow ?? [])])
  const providerID = ProviderID.make(options.provider ?? "unknown")
  const modelID = ModelID.make(options.model ?? "unknown")

  /** The agent a DSH session runs as, and the tools that agent may see. */
  const visible = (agentName: string | undefined) =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service
      const named = agentName ?? (yield* agents.defaultAgent())
      const agent = yield* agents.get(named).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!agent) throw new Error(`agent "${named}" is not configured`)
      const registry = yield* ToolRegistry.Service
      // Agent-declared whole-tool denies are enforced by `Permission.disabled`
      // (they hide and block, see `tool/registry.ts`); the remaining rules are
      // evaluated per call through `ctx.ask`.
      const tools = (yield* registry.tools({ agent, providerID, modelID, only: allow })).filter(
        (tool) => !Permission.disabled([tool.id], agent.permission).has(tool.id),
      )
      return { agent, tools }
    })
  /**
   * The DSH plugin registers tools once per profile, while each DSH session
   * runs as a different product agent. Register the union of what any agent
   * may see; execution still checks the session's own agent (ninth review P0-01).
   */
  const listableTools = () =>
    WithInstance.provide({
      directory: options.directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const agents = yield* Agent.Service
            const registry = yield* ToolRegistry.Service
            const seen = new Map<string, { id: string; description?: unknown; parameters: unknown }>()
            for (const agent of yield* agents.list()) {
              const visible = (yield* registry.tools({ agent, providerID, modelID, only: allow })).filter(
                (tool) => !Permission.disabled([tool.id], agent.permission).has(tool.id),
              )
              for (const tool of visible) if (!seen.has(tool.id)) seen.set(tool.id, tool)
            }
            return [...seen.values()]
          }),
        ),
    })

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

    const run = async () => {
      if (req.method === "GET" && url.pathname === "/runtime/tool/list") {
        const tools = await listableTools()
        json(res, 200, {
          tools: tools
            .filter((def) => allow.has(def.id))
            .map((def) => ({
              name: def.id,
              description: typeof def.description === "string" ? def.description : def.id,
              parameters: toJsonSchema(def.parameters as never),
            })),
        })
        return
      }

      // M13: the DSH plugin asks which engine a session tree is bound to so it
      // can mask the other path's tools (native Team/Goal vs product plan).
      if (req.method === "GET" && url.pathname === "/runtime/session-engine") {
        const sessionId = url.searchParams.get("sessionId") ?? ""
        const parentId = url.searchParams.get("parentSessionId") ?? ""
        const mapping = RuntimeSessionMap.get(sessionId)
        // A just-created child can be prompted before the host's lazy mapping
        // exists. Its DSH header still names the parent, so inherit the parent's
        // engine instead of failing closed to legacy and hiding native tools.
        const parentMapping = mapping === undefined && parentId.length > 0 ? RuntimeSessionMap.get(parentId) : undefined
        json(res, 200, {
          known: mapping !== undefined || parentMapping !== undefined,
          engine: mapping !== undefined ? engineForDshSession(sessionId) : parentMapping !== undefined ? engineForDshSession(parentId) : "legacy",
        })
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/tool/permission-mask") {
        // M10-C-5: the host is the only side that judges the DSH ↔ product
        // alias table, so the preset plugin (`octo-agent-tools`) asks for the
        // mask here and forwards it instead of evaluating the rules itself.
        const body = await readBody(req)
        const agent = String(body.agent ?? "")
        const names = Array.isArray(body.names) ? body.names.filter((name): name is string => typeof name === "string") : []
        const mask = await WithInstance.provide({
          directory: options.directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                const agents = yield* Agent.Service
                const found = yield* agents.get(agent).pipe(Effect.catch(() => Effect.succeed(undefined)))
                // An unknown agent has no policy to judge; never answer an
                // empty mask for it (the plugin keeps its last one).
                return found === undefined ? undefined : presetToolMask(names, found.permission)
              }),
            ),
        })
        if (mask === undefined) {
          json(res, 404, { error: { message: `agent "${agent}" is not configured` } })
          return
        }
        json(res, 200, mask)
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/tool/authorize") {
        const body = await readBody(req)
        const { sessionId, name, callId, previous } = body
        const command = name === "bash" && typeof body.command === "string" ? body.command : undefined
        if (
          typeof sessionId !== "string" || !sessionId ||
          typeof name !== "string" || !name ||
          typeof callId !== "string" || !callId ||
          (previous === undefined && !NATIVE_GATED_TOOLS.has(name)) ||
          (previous !== undefined && (typeof previous !== "string" || !previous || callId === previous)) ||
          (name === "bash" && !command)
        ) {
          json(res, 400, { confirmed: false })
          return
        }
        const abort = createCallAbort(res)
        if (res.destroyed) return
        const approvalMapping =
          !RuntimeSessionMap.get(sessionId) && !Approvals.policyFor(sessionId)
            ? await options.resolveSessionForApproval?.(sessionId).catch(() => undefined)
            : undefined
        const outcome = await Approvals.request(
          { sessionId, toolName: name, callId, ...(approvalMapping === undefined ? {} : { mapping: approvalMapping }) },
          // A first-time native write goes through the host gate: unless a rule
          // names the tool explicitly, the user decides.
          { previous, signal: abort.signal, command, manual: previous === undefined && name !== "bash" },
        )
        if (!res.destroyed) json(res, 200, { confirmed: outcome === "allowed-once" })
        return
      }

      if (req.method === "POST" && url.pathname === "/runtime/tool/execute") {
        const body = await readBody(req)
        const name = String(body.name ?? "")
        const args = body.args
        const sessionId = String(body.sessionId ?? "")
        // Unknown sessions get no tools at all (fail closed). A delegated child
        // session the product has not listed yet is resolved from DSH's own
        // registry first — the identity never comes from the caller (M2).
        const mapping =
          RuntimeSessionMap.get(sessionId) ?? (await options.resolveSession?.(sessionId).catch(() => undefined))
        if (!mapping) throw new Error(`tool "${name}" refused: unknown runtime session`)
        if (!args || typeof args !== "object" || Array.isArray(args))
          throw badRequest(`invalid arguments for ${name}: expected an object`)

        const result = await WithInstance.provide({
          directory: mapping.directory,
          fn: () =>
            AppRuntime.runPromise(
              Effect.gen(function* () {
                // M9-15: a delegated child is governed by the DSH agent preset
                // it was delegated to, not by the default agent. A recorded
                // name that is not configured is refused by `visible`.
                const { agent, tools } = yield* visible(governedAgent(mapping))
                const def = tools.find((candidate) => candidate.id === name)
                if (!def || !allow.has(def.id)) throw new Error(`tool "${name}" is not exposed by the bridge`)

                const decoded = yield* Schema.decodeUnknownEffect(def.parameters as never)(args).pipe(
                  Effect.mapError((error) => badRequest(`invalid arguments for ${name}: ${String(error)}`)),
                )

                // Session-level rules apply exactly like the in-tree loop
                // (`session/prompt.ts`): a session deny must not be bypassed by
                // an agent allow (eleventh review B14 / T1).
                const sessions = yield* Session.Service
                const session = yield* sessions
                  .get(SessionID.make(mapping.octoSessionID))
                  .pipe(Effect.catch(() => Effect.succeed(undefined)))
                const ruleset = Permission.merge(agent.permission, session?.permission ?? [])

                // A tool that never asks (`extract_document` on an inside path,
                // for instance) would otherwise run under a session deny, so the
                // bridge evaluates the ruleset itself before executing. Deny
                // wins across every name the tool may be governed by.
                const denied = deniedByRuleset(name, ruleset)
                if (denied) throw new Error(`tool "${name}" is denied by the session ruleset`)

                const abort = createCallAbort(res)
                const callID = typeof body.callId === "string" && body.callId.length > 0 ? body.callId : undefined
                const ctx: Tool.Context = {
                  callID,
                  sessionID: SessionID.make(mapping.octoSessionID),
                  messageID: MessageID.ascending(),
                  agent: agent.name,
                  abort: abort.signal,
                  messages: [],
                  metadata: () => Effect.void,
                  // Same gate as the in-tree loop: the agent's ruleset decides,
                  // and an unresolved rule becomes a product approval request.
                  ask: (request) =>
                    permission
                      .ask({
                        ...request,
                        sessionID: SessionID.make(mapping.octoSessionID),
                        ruleset,
                      })
                      .pipe(Effect.orDie),
                }

                // Plugin mapping (phase 6): apply the same before/after hooks the
                // in-tree session loop applies around tool execution
                // (`src/session/prompt.ts:1141,1220`).
                const plugin = yield* Plugin.Service
                const permission = yield* Permission.Service
                const before = { args: decoded as Record<string, unknown> }
                yield* plugin.trigger("tool.execute.before", { tool: name, sessionID: mapping.octoSessionID, callID: callID ?? `${name}-bridge` }, before)
                const output = yield* def.execute(before.args as never, ctx)
                yield* plugin.trigger(
                  "tool.execute.after",
                  { tool: name, sessionID: mapping.octoSessionID, callID: callID ?? `${name}-bridge`, args: before.args },
                  output,
                )
                return { title: output.title, metadata: output.metadata, output: output.output }
              }),
            ),
        })

        // The client may have gone away while the tool was running; there is
        // nobody left to answer.
        if (res.destroyed) return
        json(res, 200, { value: result })
        return
      }

      json(res, 404, { error: { message: `unknown tool-bridge route: ${req.method} ${url.pathname}` } })
    }

    void run().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      if (res.destroyed || res.writableEnded) return
      if (!res.headersSent) json(res, statusOf(error), { error: { message } })
      else res.end()
    })
  })

  await listen(server, options.port ?? 0, host)
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)

  return {
    url: `http://${host}:${port}`,
    async close() {
      // A tool call still in flight would otherwise keep `server.close()` pending.
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export * as RuntimeToolBridge from "./tool-bridge"
