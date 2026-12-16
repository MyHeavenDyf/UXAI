/**
 * OctoAgent control-plane plugin for DeepSeek Harness.
 *
 * The SDK stdio transport only exposes eight client→server methods (no cancel /
 * list / fork / model switch), so the control plane is served here over a
 * loopback HTTP channel owned by this plugin (decision D-025). Live token-level
 * deltas are only available in-process through `agent/assistant-stream`, so this
 * plugin also forwards those frames over SSE (risk R-42).
 *
 * Rules:
 * - stdout belongs to the SDK JSON-RPC transport: this plugin writes to stderr only.
 * - the channel binds 127.0.0.1 with an ephemeral port and requires a bearer token.
 *
 * @module @octo-agent-ai/dsh-runtime-plugin
 */

import { createServer } from 'node:http'

export const name = 'octo-runtime'
export const inject = ['sessionController', 'sessions', 'sessionPersistence']

const HANDSHAKE_PREFIX = '[octo-runtime] control-plane '

function log(...parts) {
  process.stderr.write('[octo-runtime] ' + parts.join(' ') + '\n')
}

function json(res, status, body) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * Stable error code for one control-plane failure.
 *
 * DSH's session-persistence layer signals an absent durable log with a typed
 * error that carries a `name` but no `code` (`SessionPersistenceNotFoundError`).
 * Unmapped it fell through to HTTP 500, so every read of a session that is not
 * materialized yet — the product maps a new session before its first prompt —
 * surfaced as a server error instead of an empty history.
 */
function errorCode(error) {
  if (error?.code !== undefined) return error.code
  if (error?.name === 'SessionPersistenceNotFoundError') return 'session/not-found'
  return undefined
}

function statusForError(error) {
  const code = errorCode(error)
  if (code === 'INVALID_REQUEST') return 400
  if (code === 'session/not-found') return 404
  if (code === 'session/busy' || code === 'agent-preset/conflict') return 409
  return 500
}

function errorPayload(error) {
  return {
    error: {
      name: error?.name ?? 'Error',
      message: String(error?.message ?? error),
      code: errorCode(error),
    },
  }
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  return JSON.parse(text)
}

function authorized(req, token) {
  if (!token) return false
  const header = req.headers.authorization ?? ''
  return header === `Bearer ${token}`
}

/** Proxy one call to OctoAgent's durable task bridge (phase 7). */
async function taskBridge(method, route, body) {
  const base = process.env.OCTO_TASK_BRIDGE_URL
  const token = process.env.OCTO_TASK_BRIDGE_TOKEN
  if (!base || !token) throw Object.assign(new Error('OCTO_TASK_BRIDGE_URL / OCTO_TASK_BRIDGE_TOKEN are not set'), { code: 'INVALID_REQUEST' })
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  const parsed = text.length > 0 ? JSON.parse(text) : null
  if (!response.ok) throw Object.assign(new Error(parsed?.error?.message ?? `task bridge ${route} failed`), { code: 'TASK_BRIDGE' })
  return parsed
}

/** Proxy one call to OctoAgent's agent catalog bridge (phase 7 delegation). */
async function agentBridge(method, route) {
  const base = process.env.OCTO_AGENT_BRIDGE_URL
  const token = process.env.OCTO_AGENT_BRIDGE_TOKEN
  if (!base || !token) throw Object.assign(new Error('OCTO_AGENT_BRIDGE_URL / OCTO_AGENT_BRIDGE_TOKEN are not set'), { code: 'INVALID_REQUEST' })
  const response = await fetch(base + route, { method, headers: { authorization: `Bearer ${token}` } })
  const text = await response.text()
  const parsed = text.length > 0 ? JSON.parse(text) : null
  if (!response.ok) throw Object.assign(new Error(parsed?.error?.message ?? `agent bridge ${route} failed`), { code: 'AGENT_BRIDGE' })
  return parsed
}

/** Proxy one call to OctoAgent's MCP bridge (configuration + OAuth seam). */
async function mcpBridge(method, route, body) {
  const base = process.env.OCTO_MCP_BRIDGE_URL
  const token = process.env.OCTO_MCP_BRIDGE_TOKEN
  if (!base || !token) throw Object.assign(new Error('OCTO_MCP_BRIDGE_URL / OCTO_MCP_BRIDGE_TOKEN are not set'), { code: 'INVALID_REQUEST' })
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  const parsed = text.length > 0 ? JSON.parse(text) : null
  if (!response.ok) throw Object.assign(new Error(parsed?.error?.message ?? `mcp bridge ${route} failed`), { code: 'MCP_BRIDGE' })
  return parsed
}

/** Content blocks carried by one session event (user, assistant and tool results). */
function contentBlocksOf(event) {
  const data = event?.data ?? {}
  const message = data.message ?? data
  const content = message?.content
  return Array.isArray(content) ? content.filter((block) => block && typeof block === 'object') : []
}

function sessionIdOf(value) {
  if (typeof value !== 'string' || value.length === 0) throw Object.assign(new Error('sessionId is required'), { code: 'INVALID_REQUEST' })
  return value
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ token?: string, host?: string, port?: number }} [config]
 */

/**
 * Import an exported OctoAgent session into the DSH event log.
 *
 * The caller (OctoAgent) reads its own `message`/`part` rows read-only and
 * sends the neutral export here; this side writes through
 * `ctx.sessionPersistence` so format, durability and single-writer rules stay
 * owned by DSH (decision D-008).
 */
async function migrateSession(ctx, body) {
  const session = body?.session
  if (!session || typeof session.id !== 'string') throw Object.assign(new Error('session.id is required'), { code: 'INVALID_REQUEST' })
  const messages = Array.isArray(body.messages) ? body.messages : []

  const events = []
  let seq = 0
  // Message-producing events are surface-eligible and MUST carry a surfaceOp
  // marker (`packages/core/session/src/surface.ts:48-56,302-325`).
  const SURFACE_TYPES = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])
  const push = (type, data) => {
    events.push({ type, seq: seq++, time: Date.now(), data, ...(SURFACE_TYPES.has(type) ? { surfaceOp: 'append' } : {}) })
  }

  push('permission/preset', { preset: 'workspace-write' })
  push('sandbox/mode', { mode: 'workspace-write' })
  push('approval/policy', { policy: 'ask' })

  let turn = 0
  let pendingUser = []
  const flushTurn = (assistant) => {
    if (pendingUser.length === 0 && !assistant) return
    turn += 1
    const step = 1
    push('turn/start', { turn })
    push('step/start', { turn, step })
    for (const message of pendingUser) push('user/message', message)
    pendingUser = []
    if (assistant) {
      // A settled assistant message must carry turn/step and a `stream` array
      // (`packages/core/session/src/index.ts:286-298`); migrated history has no
      // raw attempt stream, so an empty array is recorded.
      push('assistant/message', {
        turn,
        step,
        message: assistant.message,
        stream: [],
        ...(assistant.usage ? { usage: assistant.usage } : {}),
      })
      for (const tool of assistant.tools) {
        push('tool/call', { turn, step, callId: tool.callId, name: tool.name, arguments: tool.arguments })
        push('tool/result', { turn, step, message: tool.result })
      }
    }
    push('step/end', { turn, step })
    push('turn/end', { turn, reason: { kind: 'completed' } })
  }

  for (const entry of messages) {
    const info = entry?.info ?? {}
    const parts = Array.isArray(entry?.parts) ? entry.parts : []
    if (info.role === 'user') {
      pendingUser.push({
        role: 'user',
        id: String(info.id ?? ''),
        source: { kind: 'user' },
        content: toContentBlocks(parts),
      })
      continue
    }
    if (info.role !== 'assistant') continue
    const tools = []
    const content = []
    for (const part of parts) {
      if (part?.type === 'tool') {
        const state = part.state ?? {}
        const callId = String(part.callID ?? part.callId ?? '')
        const name = String(part.tool ?? '')
        const args = typeof state.input === 'string' ? state.input : JSON.stringify(state.input ?? {})
        // The v4 format requires the tool call to be advertised by a
        // `tool-call` content block on the preceding assistant/message, with
        // byte-identical name/arguments (`session-format-v3-to-v4/relationships.ts:150-180`).
        content.push({ type: 'tool-call', id: callId, name, arguments: args })
        tools.push({
          callId,
          name,
          arguments: args,
          result: {
            role: 'tool',
            id: `${String(info.id ?? '')}_${String(part.id ?? '')}`,
            source: { kind: 'tool', callId },
            toolCallId: callId,
            content: [{ type: 'text', text: typeof state.output === 'string' ? state.output : JSON.stringify(state.output ?? '') }],
            isError: state.status === 'error',
          },
        })
        continue
      }
      const block = toContentBlock(part)
      if (block) content.push(block)
    }
    flushTurn({
      message: {
        role: 'assistant',
        id: String(info.id ?? ''),
        source: { kind: 'model', provider: String(info.providerID ?? 'unknown'), model: String(info.modelID ?? 'unknown') },
        content,
      },
      usage: info.tokens ? { inputTokens: 0, outputTokens: 0 } : undefined,
      tools,
    })
  }
  flushTurn(undefined)

  const header = {
    version: 4,
    id: session.id,
    createdAt: Number(session.createdAt ?? Date.now()),
    ...(session.directory ? { cwd: String(session.directory) } : {}),
    isSeeded: false,
    delegationDepth: 0,
  }
  const handle = await ctx.sessionPersistence.create(header)
  try {
    await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
  return { sessionId: session.id, events: events.length, turns: turn }
}

function toContentBlock(part) {
  if (part?.type === 'text') return { type: 'text', text: String(part.text ?? '') }
  if (part?.type === 'reasoning') return { type: 'reasoning', text: String(part.text ?? '') }
  return undefined
}

function toContentBlocks(parts) {
  const blocks = []
  for (const part of parts) {
    const block = toContentBlock(part)
    if (block) blocks.push(block)
  }
  return blocks
}

export function apply(ctx, config = {}) {
  const token = config.token ?? process.env.OCTO_RUNTIME_TOKEN
  if (!token) {
    log('OCTO_RUNTIME_TOKEN is not set; control plane disabled')
    return
  }
  const host = config.host ?? '127.0.0.1'
  const requestedPort = config.port ?? 0

  /** @type {Set<{ res: import('node:http').ServerResponse, sessionId?: string }>} */
  const subscribers = new Set()

  const broadcast = (event, data, sessionId) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const subscriber of subscribers) {
      if (subscriber.sessionId && sessionId && subscriber.sessionId !== sessionId) continue
      try {
        subscriber.res.write(frame)
      } catch {
        subscribers.delete(subscriber)
      }
    }
  }

  // R-42: the wire protocol carries committed events only; live deltas exist
  // solely as this process-local, agent-scoped event.
  // `global: true` is required: the event is emitted on the agent's scoped
  // context, so a plain root listener never sees live chunks.
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    broadcast('assistant-stream', { sessionId: agent?.session?.id, frame }, agent?.session?.id)
  }, { global: true })

  const routes = {
    'GET /health': async () => ({
      ok: true,
      pid: process.pid,
      node: process.versions.node,
      uptimeMs: Math.round(process.uptime() * 1000),
    }),
    'GET /session/list': async (url) => ctx.sessionController.list({ cursor: url.searchParams.get('cursor') ?? undefined }),
    'GET /session/search': async (url) => ctx.sessionController.search({ query: url.searchParams.get('q') ?? '' }),
    'POST /session/cancel': async (_url, body) => ctx.sessionController.cancel({ sessionId: sessionIdOf(body.sessionId) }),
    'POST /session/fork': async (_url, body) =>
      ctx.sessionController.fork({
        sessionId: sessionIdOf(body.sessionId),
        ...(typeof body.atSeq === 'number' ? { atSeq: body.atSeq } : {}),
        ...(typeof body.allowMigration === 'boolean' ? { allowMigration: body.allowMigration } : {}),
      }),
    'POST /session/rename': async (_url, body) =>
      ctx.sessionController.rename({ sessionId: sessionIdOf(body.sessionId), title: String(body.title ?? '') }),
    'POST /session/select-model': async (_url, body) =>
      ctx.sessionController.selectModel({
        sessionId: sessionIdOf(body.sessionId),
        provider: String(body.provider ?? ''),
        model: String(body.model ?? ''),
        ...(body.reasoningEffort === undefined ? {} : { reasoningEffort: body.reasoningEffort }),
      }),
    'GET /session/model-catalog': async () => ctx.sessionController.modelCatalog(),
    'GET /session/state': async (url, _body, signal) =>
      ctx.sessionController.state({ sessionId: sessionIdOf(url.searchParams.get('sessionId')) }, signal),
    'GET /session/events': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const fromSeq = Number(url.searchParams.get('fromSeq') ?? '0')
      const limit = Number(url.searchParams.get('limit') ?? '500')
      const handle = await ctx.sessionPersistence.open(sessionId, 'read')
      try {
        const result = await handle.read(Number.isFinite(fromSeq) ? fromSeq : 0, Number.isFinite(limit) ? limit : 500)
        return { events: result.events, eventState: result.eventState }
      } finally {
        await handle.close()
      }
    },
    'GET /session/persistence': async () => ({ sessions: await ctx.sessionPersistence.list() }),
    // Durable attachments referenced by one session's event log, resolved to
    // host paths so OctoAgent can materialize them into its asset library.
    // Admit one base64 file into DSH's durable attachment store (non-image
    // attachments for prompts; review §3.2).
    'POST /attachments/admit': async (_url, body) => {
      const store = ctx.get('attachments')
      if (store === undefined) throw Object.assign(new Error('this composition mounts no attachment store'), { code: 'INVALID_REQUEST' })
      if (typeof body.data !== 'string' || body.data.length === 0) {
        throw Object.assign(new Error('attachments/admit requires base64 data'), { code: 'INVALID_REQUEST' })
      }
      return {
        attachment: await store.admitEncodedFile({
          data: body.data,
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
        }),
      }
    },
    'GET /session/attachments': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const store = ctx.get('attachments')
      const handle = await ctx.sessionPersistence.open(sessionId, 'read')
      /** @type {Array<Record<string, unknown>>} */
      const found = []
      try {
        const result = await handle.read(0, 100_000)
        for (const event of result.events) {
          for (const block of contentBlocksOf(event)) {
            const attachment = block.attachment
            if (!attachment || typeof attachment !== 'object') continue
            const kind = block.type === 'file' ? 'file' : 'image'
            const hostPath =
              kind === 'file' ? store?.fileHostPath(attachment) : store?.imageHostPath(attachment)
            if (typeof hostPath !== 'string') continue
            found.push({
              kind,
              attachmentId: String(attachment.attachmentId ?? ''),
              name: typeof attachment.name === 'string' ? attachment.name : undefined,
              mediaType: typeof attachment.mediaType === 'string' ? attachment.mediaType : undefined,
              bytes: Number(attachment.bytes ?? 0),
              hostPath,
            })
          }
        }
      } finally {
        await handle.close()
      }
      return { attachments: found }
    },
    // Tool definitions visible to the model (bridged OctoAgent tools + plan tools).
    // With `agentPreset`, the list is computed in that preset's scope, so the
    // OctoAgent agent's tool policy can be inspected (sixth review R-53).
    'GET /tools': async (url) => {
      const tools = ctx.get('tools')
      if (tools === undefined) return { tools: [] }
      const preset = url.searchParams.get('agentPreset')
      if (!preset) return { tools: tools.definitions().map((definition) => ({ name: definition.name })) }
      const registry = ctx.get('agentPresets')
      if (registry === undefined) throw Object.assign(new Error('agent presets are not composed'), { code: 'UNSUPPORTED' })
      const scope = await registry.acquireScope(preset)
      try {
        return { tools: tools.definitions(scope.key).map((definition) => ({ name: definition.name })) }
      } finally {
        await scope[Symbol.asyncDispose]?.()
      }
    },
    // Which multi-agent surfaces this composition actually mounted (phase 7).
    'GET /capabilities': async () => ({
      subagents: ctx.get('subagents') !== undefined,
      agentTeams: ctx.get('agentTeams') !== undefined,
      jobs: ctx.get('jobs') !== undefined,
      agentPresets: ctx.get('agentPresets') !== undefined,
      mcpManager: ctx.get('mcpManager') !== undefined,
      // Compaction chain (phase 5): backend, shrink steps and token meter.
      compaction: ctx.get('compaction') !== undefined,
      toolResultPruner: ctx.get('toolResultPruner') !== undefined,
      tokenMeter: ctx.get('tokenMeter') !== undefined,
    }),
    'GET /agents': async () => agentBridge('GET', '/runtime/agent/list'),
    'GET /agents/presets/drift': async () => ctx.get('octoAgentPresets')?.drift() ?? null,
    'GET /agents/presets': async () => {
      const registry = ctx.get('agentPresets')
      return { presets: registry === undefined ? [] : await registry.list() }
    },
    'GET /mcp/servers': async () => {
      const manager = ctx.get('mcpManager')
      return { servers: manager === undefined ? [] : manager.list() }
    },
    'GET /mcp/auth/state': async (url) => mcpBridge('GET', `/runtime/mcp/auth/state?name=${encodeURIComponent(url.searchParams.get('name') ?? '')}`),
    'POST /mcp/auth/start': async (_url, body) => mcpBridge('POST', '/runtime/mcp/auth/start', { name: body.name }),
    'POST /mcp/auth/finish': async (_url, body) => mcpBridge('POST', '/runtime/mcp/auth/finish', { name: body.name, code: body.code }),
    // Durable task registry + plan orchestrator (phase 7). The plan state lives
    // in OctoAgent's database, so it survives a DSH restart.
    'GET /tasks/list': async (url) => taskBridge('GET', `/runtime/task/list${url.search}`),
    'POST /tasks/plan/create': async (_url, body) => taskBridge('POST', '/runtime/task/plan/create', body),
    'GET /tasks/plan/status': async (url) => taskBridge('GET', `/runtime/task/plan/status?planId=${encodeURIComponent(url.searchParams.get('planId') ?? '')}`),
    'GET /tasks/plan/ready': async (url) =>
      taskBridge(
        'GET',
        `/runtime/task/plan/ready?planId=${encodeURIComponent(url.searchParams.get('planId') ?? '')}&force=${url.searchParams.get('force') === 'true'}`,
      ),
    'POST /tasks/plan/claim': async (_url, body) => taskBridge('POST', '/runtime/task/plan/claim', body),
    'POST /tasks/plan/complete': async (_url, body) => taskBridge('POST', '/runtime/task/plan/complete', body),
    'POST /tasks/plan/fail': async (_url, body) => taskBridge('POST', '/runtime/task/plan/fail', body),
    'POST /tasks/plan/checkpoint': async (_url, body) => taskBridge('POST', '/runtime/task/plan/checkpoint', body),
    'POST /tasks/plan/milestone': async (_url, body) => taskBridge('POST', '/runtime/task/plan/milestone', body),
    'POST /tasks/plan/resume': async (_url, body) => taskBridge('POST', '/runtime/task/plan/resume', body),
    'POST /tasks/plan/cancel': async (_url, body) => taskBridge('POST', '/runtime/task/plan/cancel', body),
    'POST /migrate/session': async (_url, body) => migrateSession(ctx, body),
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    if (!authorized(req, token)) {
      json(res, 401, { error: { name: 'Unauthorized', message: 'missing or invalid bearer token' } })
      return
    }

    if (req.method === 'GET' && url.pathname === '/stream') {
      const sessionId = url.searchParams.get('sessionId') ?? undefined
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(': connected\n\n')
      const subscriber = { res, sessionId }
      subscribers.add(subscriber)
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
          subscribers.delete(subscriber)
        }
      }, 15_000)
      req.on('close', () => {
        clearInterval(heartbeat)
        subscribers.delete(subscriber)
      })
      return
    }

    const key = `${req.method} ${url.pathname}`
    const handler = routes[key]
    if (!handler) {
      json(res, 404, { error: { name: 'NotFound', message: `unknown control-plane route: ${key}` } })
      return
    }

    void (async () => {
      try {
        const body = req.method === 'POST' ? await readBody(req) : {}
        const controller = new AbortController()
        req.on('close', () => controller.abort())
        json(res, 200, await handler(url, body, controller.signal))
      } catch (error) {
        const status = statusForError(error)
        log('request failed', key, String(error?.message ?? error))
        json(res, status, errorPayload(error))
      }
    })()
  })

  server.listen(requestedPort, host, () => {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : requestedPort
    process.stderr.write(HANDSHAKE_PREFIX + JSON.stringify({ url: `http://${host}:${port}`, token }) + '\n')
    log('listening on', `http://${host}:${port}`)
  })

  ctx.effect(() => () => {
    for (const subscriber of subscribers) {
      try {
        subscriber.res.end()
      } catch {}
    }
    subscribers.clear()
    server.close()
  }, 'octo-runtime.control-plane')
}
