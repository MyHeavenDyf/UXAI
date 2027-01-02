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
 * - the DSH zero-modification boundary applies: DSH code is never patched or
 *   imported; only the four public surfaces (stdio protocol, profile composition,
 *   cordis-injected services, this loopback control plane) are used.
 *   Charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 *
 * @module @octo-agent-ai/dsh-runtime-plugin
 */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

export const name = 'octo-runtime'
export const inject = ['sessionController', 'sessions', 'sessionPersistence']

const HANDSHAKE_PREFIX = '[octo-runtime] control-plane '
/** Events read per page when scanning a session log for attachments (M9-39). */
const ATTACHMENT_PAGE = 5_000

/**
 * M13: tools owned by one execution path. A legacy-engine session must not see
 * DSH's native Goal/Team write tools; a native-engine session must not see the
 * product TaskPlan tools. Subagent controls remain available on both paths.
 */
const LEGACY_DENY = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update', 'get_goal', 'create_goal', 'update_goal']
const NATIVE_DENY = [
  'octo_plan_create',
  'octo_plan_status',
  'octo_plan_ready',
  'octo_plan_claim',
  'octo_plan_complete',
  'octo_plan_fail',
  'octo_plan_checkpoint',
  'octo_plan_milestone',
  'octo_plan_cancel',
]
const ENGINE_TOOLS = new Set([...LEGACY_DENY, ...NATIVE_DENY])
const ENGINE_UNKNOWN_DENY = [...LEGACY_DENY, ...NATIVE_DENY]

function engineDenyFor(entry) {
  if (entry?.known !== true) return ENGINE_UNKNOWN_DENY
  return entry.engine === 'native' ? NATIVE_DENY : LEGACY_DENY
}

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
  // M9-02: a queue item that already ran (or was removed) is gone, not a fault.
  if (code === 'session/queue-item-not-found') return 404
  if (code === 'session/steer-unavailable') return 409
  if (code === 'gateway/bad-request' || code === 'session/attachment-invalid') return 400
  if (code === 'session/busy' || code === 'agent-preset/conflict') return 409
  // Plugin configuration: a form edited since it was read, and a config DSH
  // refused, are both answers for the user — not server faults.
  if (code === 'SETTINGS_CONFLICT') return 409
  if (code === 'CONFIG_REJECTED') return 400
  if (code === 'plugin-config/not-found') return 404
  // M10-A-7: a body over the limit is refused, not buffered.
  if (code === 'PAYLOAD_TOO_LARGE') return 413
  // M10-C-1: a capability whose plugin this composition does not mount.
  if (code === 'NOT_MOUNTED') return 501
  // A11: a write timeout is not a generic 500; the caller must read before retry.
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT') return 504
  // M10-C-4 S1: a native multi-agent service this control plane bridges to
  // failed without a class of its own.
  if (code === 'BRIDGE_READ_FAILED') return 502
  // M11-B-3: a write cannot be answered from a session the child holds no Agent for.
  if (code === 'SESSION_NOT_LIVE') return 409
  // M11-B-3: native Team-task CAS/transition refusals are client-visible
  // conflicts (retry after re-reading), not unclassified 500s.
  if (code === 'TEAM_TASK_NOT_FOUND') return 404
  if (
    code === 'TEAM_TASK_STALE_REVISION' ||
    code === 'TEAM_DISABLED' ||
    code === 'TEAM_TASK_BLOCKED' ||
    code === 'TEAM_TASK_UNAUTHORIZED' ||
    code === 'TEAM_LEAD_REQUIRED' ||
    code === 'TEAM_TASK_ALREADY_CLAIMED' ||
    code === 'TEAM_TASK_INVALID_TRANSITION' ||
    code === 'TEAM_TASK_HAS_DEPENDENTS' ||
    code === 'TEAM_TASK_DELETED' ||
    code === 'TEAM_TASK_PERSISTENCE_UNCONFIRMED'
  ) {
    return 409
  }
  if (
    code === 'TEAM_INVALID_ARGUMENT' ||
    code === 'TEAM_TASK_DEPENDENCY_CYCLE' ||
    code === 'TEAM_TASK_LIMIT' ||
    code === 'TEAM_INVALID_CONFIG'
  ) {
    return 400
  }
  if (code === 'GOAL_NOT_FOUND') return 404
  if (code === 'GOAL_ALREADY_EXISTS' || code === 'GOAL_INVALID_TRANSITION' || code === 'GOAL_AGENT_NOT_LIVE') return 409
  // A12: a stale goal reference is a CAS conflict. Returning 500 hid the
  // operator decision and made a retry look like an infrastructure fault.
  if (code === 'GOAL_STALE_REVISION') return 409
  if (code === 'JOB_NOT_FOUND' || code === 'JOB_FOREIGN_SESSION') return 404
  if (
    code === 'JOB_OWNER_NOT_LIVE' ||
    code === 'JOB_LIMIT_REACHED' ||
    code === 'JOB_CONTROLLER_UNAVAILABLE'
  ) {
    return 409
  }
  if (code === 'JOB_OWNER_REGISTRY_UNAVAILABLE') return 501
  if (
    code === 'GOAL_INVALID_EDIT' ||
    code === 'GOAL_INVALID_MAX_ROUNDS' ||
    code === 'GOAL_INVALID_OBJECTIVE'
  ) {
    return 400
  }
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

/** Upper bound for one request body; `OCTO_RUNTIME_MAX_BODY_BYTES` overrides. */
const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024

function maxBodyBytes() {
  const raw = Number(process.env.OCTO_RUNTIME_MAX_BODY_BYTES)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_BODY_BYTES
}

function tooLarge(limit) {
  return Object.assign(new Error(`request body larger than ${limit} bytes`), { code: 'PAYLOAD_TOO_LARGE' })
}

/**
 * Read one JSON body under a hard size limit (M10-A-7). The body used to be
 * read to the end and concatenated, so anything that could reach the loopback
 * port could make the DSH child allocate without bound.
 */
async function readBody(req) {
  const limit = maxBodyBytes()
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit)
  const chunks = []
  let size = 0
  let exceeded = false
  for await (const chunk of req) {
    size += chunk.length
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
    chunks.push(chunk)
  }
  if (exceeded) throw tooLarge(limit)
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  return JSON.parse(text)
}

/**
 * Constant-time bearer check (M10-A-7). `header === \`Bearer ${token}\`` leaked
 * the token length and, through the comparison's early exit, its prefix; both
 * sides are hashed first so `timingSafeEqual` always sees equal lengths.
 */
export function authorized(req, token) {
  if (!token) return false
  const header = req.headers.authorization
  if (header === undefined) return false
  const provided = createHash('sha256').update(header).digest()
  const expected = createHash('sha256').update(`Bearer ${token}`).digest()
  return timingSafeEqual(provided, expected)
}

/**
 * Parse the request target. A malformed `Host` header or request target must
 * answer 400 instead of throwing inside the `createServer` callback, where an
 * uncaught exception would take the whole DSH child — and every in-flight turn
 * — down (M9-16). Same guard the five host bridges already use (M8 B-05).
 */
function requestUrl(req, fallbackHost) {
  try {
    return new URL(req.url ?? '/', `http://${req.headers.host ?? fallbackHost}`)
  } catch {
    return undefined
  }
}

/** Proxy one call to OctoAgent's durable task bridge (phase 7). */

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

function jobIdOf(value) {
  if (typeof value !== 'string' || value.length === 0) throw Object.assign(new Error('jobId is required'), { code: 'INVALID_REQUEST' })
  return value
}

/** Events read per page when scanning a session log for `workspace/changes` announcements. */
const CHANGES_PAGE = 5_000

/**
 * M10-C-4 S1: read-only bridge to DSH's native multi-agent surfaces.
 *
 * During the migration the single source of truth is the DSH side (M10-C-4 §3,
 * M10-E-H §1): the task board (`agentTeam` projection / `ctx.agentTeams`), the
 * goal (`ctx.goals`), the background jobs (`ctx.jobs`) and the subagent tree
 * (`ctx.subagents`). This batch only *reads* them — no write path of our own
 * (`task-plan` / `dispatch` / `task-registry`) is touched, and the bridge must
 * never answer with something that can be read as data when the child holds
 * none.
 *
 * Liveness is one rule for all four routes: an Agent is the only proof that
 * the child still holds the session, so `ctx.agents.get(sessionId)` answering
 * `undefined` (a cold session) answers `{ live: false }` and nothing else — no
 * empty task list, no `goal: null`, no `capacity: 0` — the rule
 * `GET /session/projection` already follows (M10-C-1).
 *
 * Which surface needs an Agent:
 * - `team-tasks`, `goal` and `subagent-tree` are Agent-scoped in DSH
 *   (`agentTeams.isEnabled(caller)` / `listTasks(caller)`, `goals.get(agent)`,
 *   `subagents.rootOf(caller)`), so they cannot be read without one;
 * - `jobs.list(caller?)` takes a SessionId and needs no Agent. The uniform
 *   liveness gate still applies, so a cold session reports `live: false`
 *   instead of a process-local job list nobody asked a live session for.
 */
function notMountedError(message) {
  return Object.assign(new Error(message), { code: 'NOT_MOUNTED' })
}

/** A plugin row id the config editor cannot address (not a profile row, or not unique). */
function notFoundError(message) {
  return Object.assign(new Error(message), { code: 'plugin-config/not-found' })
}

function pluginManagerOf(ctx) {
  const manager = ctx.get('pluginManager')
  if (manager === undefined) throw notMountedError('this composition mounts no plugin manager')
  return manager
}

function pluginMarketOf(ctx) {
  const market = ctx.get('pluginMarket')
  if (market === undefined) throw notMountedError('this composition mounts no plugin market')
  return market
}

/** DSH's schema-derived forms for the live (volatile) fields of profile rows. */
function settingsOf(ctx) {
  const settings = ctx.get('settings')
  if (settings === undefined) throw notMountedError('this composition mounts no settings forms')
  return settings
}

/** DSH's editor for a profile row's complete raw config. */
function configEditorOf(ctx) {
  const editor = ctx.get('configEditor')
  if (editor === undefined) throw notMountedError('this composition mounts no config editor')
  return editor
}

/**
 * The Loader entry behind a row id, as `pluginManager.listPlugins()` reports it
 * (`entryId`). Only addressable rows have one; the answer is `undefined` then.
 */
function configEntryOf(editor, entryId) {
  return editor.entries().find((entry) => entry.id === entryId || entry.options?.id === entryId)
}

/** DSH refuses a config it cannot validate or start; surface its reason to the user. */
async function withConfigRejection(run) {
  try {
    return await run()
  } catch (error) {
    if (error?.code === 'SETTINGS_CONFLICT') throw error
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {
      code: 'CONFIG_REJECTED',
      cause: error,
    })
  }
}

/** The public npm registries an install may start from; first 2xx ping wins. */
const REGISTRY_PROBES = ['https://registry.npmjs.org/', 'https://registry.npmmirror.com/']
const REGISTRY_PROBE_TIMEOUT_MS = 1_500
const REGISTRY_PROBE_CACHE_MS = 5 * 60_000
let registryProbe = { at: 0, registry: undefined }

/**
 * The public registry that answered first, or null when neither did. Every
 * result, including "neither", is cached like DSH's own probe; redirects and
 * failures never win.
 */
async function probeRegistries() {
  if (registryProbe.registry !== undefined && Date.now() - registryProbe.at < REGISTRY_PROBE_CACHE_MS) {
    return registryProbe.registry
  }
  const registry = await Promise.any(
    REGISTRY_PROBES.map(async (url) => {
      const response = await fetch(`${url}-/ping`, { signal: AbortSignal.timeout(REGISTRY_PROBE_TIMEOUT_MS), redirect: 'error' })
      if (!response.ok) throw new Error(`ping ${url} answered ${response.status}`)
      return url
    }),
  ).catch(() => null)
  registryProbe = { at: Date.now(), registry }
  return registry
}

function requiredString(value, name) {
  if (typeof value !== 'string' || value.length === 0) throw invalidRequest(`${name} is required`)
  return value
}

function requiredBoolean(value, name) {
  if (typeof value !== 'boolean') throw invalidRequest(`${name} must be a boolean`)
  return value
}

function optionalString(value, name) {
  if (value === undefined) return undefined
  return requiredString(value, name)
}

function optionalBoolean(value, name) {
  if (value === undefined) return undefined
  return requiredBoolean(value, name)
}

function optionalStringArray(value, name) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw invalidRequest(`${name} must be a list of strings`)
  }
  return value
}

function optionalRegistry(value) {
  if (value === undefined) return undefined
  if (value === null) return null
  return requiredString(value, 'registry')
}

/** A form revision is the `revision` a read returned; a stale one is refused by DSH. */
function optionalRevision(value) {
  if (value === undefined || value === null) return undefined
  if (!Number.isInteger(value) || value < 0) throw invalidRequest('revision must be a non-negative integer')
  return value
}

function requiredObject(value, name) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidRequest(`${name} must be an object`)
  return value
}

function pluginInstallOptions(body) {
  const options = {}
  const requestId = optionalString(body?.requestId, 'requestId')
  if (requestId !== undefined) options.requestId = requestId
  const enabled = optionalBoolean(body?.enabled, 'enabled')
  if (enabled !== undefined) options.enabled = enabled
  const saveExact = optionalBoolean(body?.saveExact, 'saveExact')
  if (saveExact !== undefined) options.saveExact = saveExact
  const registry = optionalRegistry(body?.registry)
  if (registry !== undefined) options.registry = registry
  const approvedBuilds = optionalStringArray(body?.approvedBuilds, 'approvedBuilds')
  if (approvedBuilds !== undefined) options.approvedBuilds = approvedBuilds
  if (body?.expected !== undefined) {
    if (typeof body.expected !== 'object' || body.expected === null || Array.isArray(body.expected)) {
      throw invalidRequest('expected must be an object')
    }
    options.expected = {
      name: requiredString(body.expected.name, 'expected.name'),
      version: requiredString(body.expected.version, 'expected.version'),
    }
  }
  return Object.keys(options).length === 0 ? undefined : options
}

function pluginUpdateOptions(body) {
  const options = {}
  const registry = optionalRegistry(body?.registry)
  if (registry !== undefined) options.registry = registry
  const spec = optionalString(body?.spec, 'spec')
  if (spec !== undefined) options.spec = spec
  const requestId = optionalString(body?.requestId, 'requestId')
  if (requestId !== undefined) options.requestId = requestId
  const approvedBuilds = optionalStringArray(body?.approvedBuilds, 'approvedBuilds')
  if (approvedBuilds !== undefined) options.approvedBuilds = approvedBuilds
  return Object.keys(options).length === 0 ? undefined : options
}

/** The live Agent of one session, or `undefined` when the child holds none. */
function liveAgentOf(ctx, sessionId) {
  const registry = ctx.get('agents')
  if (registry === undefined || typeof registry.get !== 'function') {
    throw notMountedError('this composition mounts no agent registry')
  }
  return registry.get(sessionId)
}

/** A native write needs the live Agent: a cold session is refused, never guessed. */
function requireLiveAgent(ctx, sessionId) {
  const agent = liveAgentOf(ctx, sessionId)
  if (agent === undefined) {
    throw Object.assign(new Error(`session ${sessionId} holds no live Agent`), { code: 'SESSION_NOT_LIVE' })
  }
  return agent
}

function agentTeamService(ctx) {
  const teams = ctx.get('agentTeams')
  if (
    teams === undefined ||
    typeof teams.isEnabled !== 'function' ||
    typeof teams.createTask !== 'function' ||
    typeof teams.updateTask !== 'function' ||
    typeof teams.setEnabled !== 'function'
  ) {
    throw notMountedError('this composition mounts no agent-team service')
  }
  return teams
}

/** The root Agent of one session tree; setEnabled is root-only in DSH. */
function teamRootOf(ctx, agent) {
  const subagents = ctx.get('subagents')
  return subagents !== undefined && typeof subagents.rootOf === 'function' ? subagents.rootOf(agent) : agent
}

/**
 * M11-B-3 (C-4 S2): DSH mounts Agent Teams with `defaultEnabled: false`, so a
 * product task write enables the board for the session's tree first. The
 * enable is the product call the task requires: without it the native board
 * refuses every mutation with TEAM_DISABLED.
 */
async function ensureTeamEnabled(ctx, teams, agent) {
  const root = teamRootOf(ctx, agent)
  if (teams.isEnabled(root) === true) return
  await teams.setEnabled(root, true)
}

function goalService(ctx) {
  const goals = ctx.get('goals')
  if (
    goals === undefined ||
    typeof goals.create !== 'function' ||
    typeof goals.edit !== 'function' ||
    typeof goals.pause !== 'function' ||
    typeof goals.resume !== 'function' ||
    typeof goals.complete !== 'function' ||
    typeof goals.block !== 'function' ||
    typeof goals.clear !== 'function'
  ) {
    throw notMountedError('this composition mounts no goal service')
  }
  return goals
}

function invalidRequest(message) {
  return Object.assign(new Error(message), { code: 'INVALID_REQUEST' })
}

/**
 * Classify one failure of a native read.
 *
 * DSH's own errors (`TeamError`, `GoalError`, `SubagentError`) carry a `code`
 * and keep it; a tree that needs a subagent provider this composition never
 * mounted is a composition gap, not a fault; anything else must not reach the
 * caller unclassified.
 */
function bridgeError(error) {
  if (error?.code === 'CONTINUATION_UNAVAILABLE') return notMountedError(String(error?.message ?? error))
  if (error?.code !== undefined) return error
  return Object.assign(new Error(String(error?.message ?? error)), { code: 'BRIDGE_READ_FAILED', cause: error })
}

/**
 * The `agentTeam` projection view of one session, or `undefined` when this
 * composition registered no such unit (the caller then reads the service).
 *
 * A projection read that throws is treated as "not registered": the service
 * reads the same folded state through its own handle, so a wire-view rejection
 * must not hide a board the service can still answer.
 */
function teamProjectionOf(registry, session) {
  try {
    const snapshot = registry.snapshot(session, ['agentTeam'])
    const view = snapshot?.values?.agentTeam
    return view === undefined || view === null ? undefined : view
  } catch {
    return undefined
  }
}

/**
 * Read one session log page by page and hand every event to `visit`.
 *
 * The announcement scan below must not stop at a fixed first page: a long
 * session's `workspace/changes` events sit at the end of the log.
 */
async function scanEvents(ctx, sessionId, visit) {
  const handle = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    let from = 0
    for (;;) {
      const result = await handle.read(from, CHANGES_PAGE)
      for (const event of result.events) visit(event)
      if (result.events.length < CHANGES_PAGE) break
      const last = result.events.at(-1)
      const next = typeof last?.seq === 'number' ? last.seq + 1 : from + CHANGES_PAGE
      // A handle that never advances must not loop forever.
      if (next <= from) break
      from = next
    }
  } finally {
    await handle.close()
  }
}

/**
 * Find the user message admitted for one prompt request. The session
 * controller records the requestId on the durable user message, so the job
 * can expose a verifiable message id while remaining the executor
 * (D-C4-5 hybrid dispatch).
 */
async function findPromptMessageId(ctx, sessionId, requestId) {
  let found
  try {
    await scanEvents(ctx, sessionId, (event) => {
      if (found !== undefined) return
      if (event?.type === 'agent/inbox/spliced') {
        for (const message of event.data?.inserted ?? []) {
          if (message?.source?.rpcId === requestId) {
            found = message.id
            return
          }
        }
      }
      if (event?.type === 'user/message' && event.data?.source?.rpcId === requestId) {
        found = event.data.id
      }
    })
  } catch {
    return undefined
  }
  return found
}

/**
 * Dispatch one request through the Connection fetch registry the
 * `dsh-session-log-export` plugin registers its routes on (M10-C-1).
 *
 * The routes are carrier-neutral: without a Web server nothing serves them
 * over HTTP, but the registry itself can be dispatched in-process with the
 * Connection's own owner Peer. That keeps the export the plugin's code — the
 * control plane never re-implements the ZIP or the Markdown formatter.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} path - absolute route path below `/api`
 * @param {AbortSignal} signal
 * @returns {Promise<Response>}
 */
function dispatchConnectionRoute(ctx, path, signal) {
  const connection = ctx.get('connection')
  if (connection === undefined || typeof connection.createSharedFetchHandler !== 'function') {
    throw Object.assign(new Error('this composition mounts no Connection fetch registry'), { code: 'NOT_MOUNTED' })
  }
  return connection.createSharedFetchHandler('/api').fetch(new Request(`http://octo.invalid${path}`, { method: 'GET', signal }), connection.browserPeer)
}

/**
 * Turn one export response into a control-plane payload, or a typed failure.
 *
 * A route that is not registered answers `not found` (the shared handler's own
 * 404), which is not the same thing as the plugin's `session not found`; the
 * two must not be confused, so the first one is reported as `UNSUPPORTED`.
 */
async function exportPayload(response, format) {
  if (response.ok) {
    if (format === 'markdown') return { format, markdown: await response.text() }
    const disposition = response.headers.get('content-disposition') ?? ''
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1]
    const bytes = new Uint8Array(await response.arrayBuffer())
    return { format, ...(filename === undefined ? {} : { filename }), bytes: bytes.length, base64: Buffer.from(bytes).toString('base64') }
  }
  const text = (await response.text().catch(() => '')).trim()
  const code = response.status === 404 ? (text === 'session not found' ? 'session/not-found' : 'NOT_MOUNTED') : 'EXPORT_FAILED'
  throw Object.assign(new Error(text.length > 0 ? text : `session log export failed (${response.status})`), { code })
}

/**
 * Capability names the host declared as opened by the product (M10-C-6).
 *
 * The control plane runs inside the DSH child and cannot see the product UI,
 * so "the product opened this" is a declaration the host makes: an array of
 * names or a `{ name: true }` map in the plugin config, and/or the
 * comma-separated `OCTO_RUNTIME_EXPOSED` environment variable. An empty
 * declaration means nothing is exposed — a mounted service is not a product
 * capability.
 *
 * @param {{ exposed?: string[] | Record<string, boolean> }} [config]
 * @returns {Set<string>}
 */
function exposedCapabilities(config = {}) {
  const declared = new Set()
  const fromConfig = config.exposed
  if (Array.isArray(fromConfig)) {
    for (const name of fromConfig) if (typeof name === 'string' && name.length > 0) declared.add(name)
  } else if (fromConfig && typeof fromConfig === 'object') {
    for (const [name, open] of Object.entries(fromConfig)) if (open === true) declared.add(name)
  }
  for (const name of String(process.env.OCTO_RUNTIME_EXPOSED ?? '').split(',')) {
    const trimmed = name.trim()
    if (trimmed.length > 0) declared.add(trimmed)
  }
  return declared
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ token?: string, host?: string, port?: number, exposed?: string[] | Record<string, boolean> }} [config]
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
  let systemHeadWritten = false
  const flushTurn = (assistant) => {
    if (pendingUser.length === 0 && !assistant) return
    turn += 1
    const step = 1
    push('turn/start', { turn })
    push('step/start', { turn, step })
    // The first surface node of a log must be a `system/message`: DSH protects
    // it as the "protected first surface head" and refuses any later
    // `system/message` in a log that has none
    // (`session-format-v3-to-v4/src/relationships.ts:124-146`). A log whose
    // first surface event is a user/assistant message therefore breaks as soon
    // as DSH appends its own system prompt on the next turn — the stored log
    // becomes unreadable on the following read (runtime restart).
    // The exported history carries no system prompt, so an empty one reserves
    // node 0, exactly like a DSH session whose first rendered prompt is empty;
    // the next turn replaces or appends to it through DSH's own projection.
    if (!systemHeadWritten) {
      systemHeadWritten = true
      push('system/message', {
        turn,
        step,
        message: {
          role: 'system',
          id: `${String(session.id)}_system_head`,
          source: { kind: 'system-prompt' },
          content: [],
        },
      })
    }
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
  if (process.platform === 'darwin' && !process.env.BASH_ENV && process.ppid > 1) {
    process.env.OCTO_DSH_OWNER = String(process.pid)
    process.env.OCTO_DSH_HOST = String(process.ppid)
    process.env.OCTO_BASH_LIFETIME = fileURLToPath(new URL('./bash-lifetime.sh', import.meta.url))
    process.env.BASH_ENV = '$OCTO_BASH_LIFETIME'
  }
  const host = config.host ?? '127.0.0.1'
  const requestedPort = config.port ?? 0
  /** Host-owned dispatch jobs that settle through POST /session/jobs/complete. */
  const pendingDispatchJobs = new Map()

  /**
   * M14 T1: session-scoped model context supplied by the product. It carries
   * the workspace / artifact-folder declaration that used to be prepended to
   * command text, and is exposed as a DSH prompt context instead so a `/goal`
   * objective or `/plan` message stays exactly what the user typed.
   *
   * Entries are process-local: the live Agent is the only reader, and a cold
   * session re-reads its durable context snapshots from the log. The product
   * re-sends the declaration with each command that starts a model turn.
   */
  const sessionContexts = new Map()

  /**
   * Per-request context (plugin/workflow selection) for a slash command. The
   * DSH command entry accepts one text block, so this travels as a separate
   * prompt-context entry that the host sets before the query and clears after
   * it. Keeping it apart from `sessionContexts` prevents a single-turn intent
   * from leaking into the next message.
   */
  const sessionTurnContexts = new Map()

  /** Per-agent path masks; a mask is lifted and replaced when the engine is corrected. */
  const engineMasks = new WeakMap()
  /** Retry timers for an engine lookup that failed or has not been bound yet. */
  const engineRetries = new WeakMap()
  const engineCache = new Map()
  const ENGINE_TTL_MS = 30_000

  const hostGet = async (path) => {
    const base = process.env.OCTO_TOOL_BRIDGE_URL
    const bridgeToken = process.env.OCTO_TOOL_BRIDGE_TOKEN
    if (!base || !bridgeToken) return undefined
    const response = await fetch(base + path, {
      headers: { authorization: `Bearer ${bridgeToken}` },
      signal: AbortSignal.timeout(3_000),
    })
    if (!response.ok) return undefined
    return response.json()
  }

  /**
   * Resolve the session's engine from the host. Unknown or unreachable answers
   * fail closed as legacy: an old session never gains native write tools by
   * accident. A confirmed answer is cached per session.
   */
  const engineOf = async (sessionId, parentSessionId) => {
    const cached = engineCache.get(sessionId)
    if (cached && Date.now() - cached.at < ENGINE_TTL_MS) return cached
    try {
      const parent = typeof parentSessionId === 'string' && parentSessionId.length > 0
        ? `&parentSessionId=${encodeURIComponent(parentSessionId)}`
        : ''
      const payload = await hostGet(`/runtime/session-engine?sessionId=${encodeURIComponent(sessionId)}${parent}`)
      const engine = payload?.engine === 'native' ? 'native' : 'legacy'
      const known = payload?.known === true
      const entry = { engine, known, at: Date.now() }
      // A negative answer is transient: the host may not have written the lazy
      // child mapping yet. Do not cache it, so the retry can resolve the tree.
      if (known) {
        engineCache.set(sessionId, entry)
        if (engineCache.size > 5_000) engineCache.delete(engineCache.keys().next().value)
      }
      return entry
    } catch {
      return { engine: 'legacy', known: false, at: Date.now() }
    }
  }

  const applyEngineMask = async (agent, force = false) => {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    const tools = agent.ctx?.tools
    const canRestrict = tools !== undefined && typeof tools.restrict === 'function'
    const current = engineMasks.get(agent)
    if (current && !force && current.known === true) return
    const parentSessionId = agent?.session?.header?.parentSession
    const resolved = await engineOf(sessionId, parentSessionId)
    // M14 T1: an unknown engine must not fall back to the legacy mask. Both
    // tool families stay hidden until the host confirms the binding; the
    // pre-execute guard below enforces the same invariant when restrict() is
    // unavailable or fails.
    const desiredKey = resolved.known === true ? resolved.engine : 'unknown'
    const desiredDeny = engineDenyFor(resolved)
    let dispose = current?.dispose
    let maskKey = current?.maskKey
    if (canRestrict && maskKey !== desiredKey) {
      try {
        const nextDispose = tools.restrict({ deny: desiredDeny })
        // Install first, then drop the old layer: a failed replacement must
        // not leave the agent without any restriction in the gap.
        current?.dispose?.()
        dispose = nextDispose
        maskKey = desiredKey
      } catch (error) {
        log('engine tool mask failed', sessionId, String(error?.message ?? error))
      }
    }
    engineMasks.set(agent, {
      engine: resolved.engine,
      known: resolved.known,
      ...(dispose === undefined ? {} : { dispose }),
      ...(maskKey === undefined ? {} : { maskKey }),
    })

    const maskPending = canRestrict && maskKey !== desiredKey
    const needsRetry = resolved.known !== true || maskPending
    if (needsRetry) {
      const pending = engineRetries.get(agent)
      // A timer already armed represents one bounded retry; do not reset its
      // counter from an unrelated pre-step.
      if (pending?.timer !== undefined) return
      const attempts = (pending?.attempts ?? 0) + 1
      if (attempts > 20) return
      const timer = setTimeout(() => {
        const entry = engineRetries.get(agent)
        if (entry !== undefined) entry.timer = undefined
        // Keep the attempt counter in place: deleting the entry here used to
        // make attempts restart at 1 and retry forever.
        void applyEngineMask(agent, true).catch(() => {})
      }, 1_500)
      timer.unref?.()
      engineRetries.set(agent, { timer, attempts })
    } else {
      const pending = engineRetries.get(agent)
      if (pending !== undefined) clearTimeout(pending.timer)
      engineRetries.delete(agent)
    }
  }

  // Apply the first-turn mode before tool resolution. The initial SDK
  // prompt creates the agent, so no synthetic warm-up message is needed.
  const firstTurnTeams = new Set()
  ctx.on('agent/created', async ({ agent, signal }) => {
    if (firstTurnTeams.has(agent.id) && agent.session.header.origin !== 'subagent') {
      await agentTeamService(ctx).setEnabled(agent, true, signal)
      firstTurnTeams.delete(agent.id)
    }
    await applyEngineMask(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const pending = engineRetries.get(agent)
    if (pending !== undefined) clearTimeout(pending.timer)
    engineRetries.delete(agent)
  })
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const current = engineMasks.get(agent)
    if (current === undefined || current.known !== true) await applyEngineMask(agent, true)
    return next()
  })

  // M14 T1: expose the product-supplied workspace context as DSH dynamic
  // prompt context. This is model-visible without becoming part of the command
  // input, so control commands keep their exact raw text and `/goal` objectives
  // do not acquire directory instructions.
  // A host without cordis' dynamic `inject` (an older host, or a test double
  // that only implements the declared services) must not crash the plugin: the
  // session context is then simply not injected.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (scope) => {
      scope.systemPrompt.context({
        name: 'octo:session-context',
        order: scope.systemPrompt.getContextOrder('WORKING_DIRECTORY') + 5,
        interpolate: false,
        required: true,
        text: (context) => {
          const sessionId = context?.agent?.session?.id ?? context?.session?.id
          if (typeof sessionId !== 'string') return ''
          const stable = sessionContexts.get(sessionId) ?? ''
          const turn = sessionTurnContexts.get(sessionId) ?? ''
          return [stable, turn].filter((text) => text.length > 0).join('\n\n')
        },
      })
    })
  }

  // M14 T1: tools.restrict() hides schema entries, but it can be missing or
  // fail, and the host lookup itself can be temporarily unknown. Enforce the
  // same isolation at execution time so a write is denied before it runs.
  ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      if (!ENGINE_TOOLS.has(exec.name)) return next()
      const agent = exec.agent
      if (agent === undefined) {
        return {
          kind: 'deny',
          reason: `engine binding for this session is not confirmed; ${exec.name} is blocked until the host answers`,
        }
      }
      const current = engineMasks.get(agent)
      if (current === undefined || current.known !== true) await applyEngineMask(agent, true)
      const resolved = engineMasks.get(agent)
      if (resolved === undefined || resolved.known !== true) {
        return {
          kind: 'deny',
          reason: `engine binding for this session is not confirmed; ${exec.name} is blocked until the host answers`,
        }
      }
      const denied =
        resolved.engine === 'native' ? NATIVE_DENY.includes(exec.name) : LEGACY_DENY.includes(exec.name)
      if (!denied) return next()
      return {
        kind: 'deny',
        reason: `${exec.name} is not available on the ${resolved.engine} execution path`,
      }
    },
    { prepend: true },
  )

  // A monotonic guard makes the denial final regardless of pre-execute order.
  const toolsService = ctx.get('tools')
  if (toolsService !== undefined && typeof toolsService.guard === 'function') {
    toolsService.guard((exec) => {
      if (!ENGINE_TOOLS.has(exec.name)) return undefined
      const agent = exec.agent
      if (agent === undefined) {
        return {
          reason: `engine binding for this session is not confirmed; ${exec.name} is blocked until the host answers`,
        }
      }
      const current = engineMasks.get(agent)
      if (current === undefined || current.known !== true) {
        return {
          reason: `engine binding for this session is not confirmed; ${exec.name} is blocked until the host answers`,
        }
      }
      const denied =
        current.engine === 'native' ? NATIVE_DENY.includes(exec.name) : LEGACY_DENY.includes(exec.name)
      if (!denied) return undefined
      return { reason: `${exec.name} is not available on the ${current.engine} execution path` }
    })
  }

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

  // Plugin management progress/logs are profile-scoped, not session-scoped.
  // Forward the native events so the settings page can show real pnpm output
  // and phase changes without polling.
  for (const event of [
    'plugin-manager/install-log',
    'plugin-manager/install-state',
    'plugin-manager/changed',
    'plugin-manager/update-state',
  ]) {
    ctx.on(event, (payload) => broadcast(event, payload), { global: true })
  }

  const routes = {
    'GET /health': async () => ({
      ok: true,
      pid: process.pid,
      node: process.versions.node,
      uptimeMs: Math.round(process.uptime() * 1000),
    }),
    'GET /session/list': async (url) => ctx.sessionController.list({ cursor: url.searchParams.get('cursor') ?? undefined }),
    'GET /session/search': async (url, _body, signal) =>
      // DSH's controller is `search(request, signal)` and its first statement
      // is `signal.throwIfAborted()`; called with one argument the route could
      // only ever answer 500 (M10-C-3).
      ctx.sessionController.search({ query: url.searchParams.get('q') ?? '' }, signal),
    'POST /session/cancel': async (_url, body) => ctx.sessionController.cancel({ sessionId: sessionIdOf(body.sessionId) }),
    // Remove one queued inbox item. `session/cancel` keeps the inbox
    // (`agent.cancel({ kind: 'user' }, { keepInbox: true })`), so a prompt that
    // was queued when the operator stopped a session has to be withdrawn
    // explicitly or it still runs (M9-02).
    'POST /session/update-queue': async (_url, body) =>
      ctx.sessionController.updateQueue({
        sessionId: sessionIdOf(body.sessionId),
        itemId: String(body.itemId ?? ''),
        action: { kind: 'remove' },
      }),
    // DSH's queue dock can edit, remove, or steer one pending next-turn item.
    // The legacy remove-only route above stays for the M9 stop/drain path; this
    // one carries the full DSH action so the product can render the same dock.
    'POST /session/queue-action': async (_url, body) => {
      const action = body?.action
      if (action === null || typeof action !== 'object') {
        throw Object.assign(new Error('queue action is required'), { code: 'INVALID_REQUEST' })
      }
      if (action.kind !== 'edit' && action.kind !== 'remove' && action.kind !== 'steer') {
        throw Object.assign(new Error('unsupported queue action'), { code: 'INVALID_REQUEST' })
      }
      if (action.kind === 'edit' && !Array.isArray(action.content)) {
        throw Object.assign(new Error('queue edit requires content blocks'), { code: 'INVALID_REQUEST' })
      }
      return ctx.sessionController.updateQueue({
        sessionId: sessionIdOf(body.sessionId),
        itemId: String(body.itemId ?? ''),
        action,
      })
    },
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
    'GET /session/model-catalog': async () => {
      // 0.3 moved the catalog from `sessionController.modelCatalog()` to
      // `ctx.modelController.catalog()` (M10-B-2 #2).
      const controller = ctx.get('modelController')
      if (controller !== undefined && typeof controller.catalog === 'function') return controller.catalog()
      if (typeof ctx.sessionController.modelCatalog === 'function') return ctx.sessionController.modelCatalog()
      // 0.3 without a mounted `ModelController` (`dsh-api-settings-controller` mounts it only
      // while the LLM registry and the agent default-model service are present): project the
      // same catalog shape from the live registry so this control plane keeps answering.
      const llm = ctx.get('llm')
      const defaults = ctx.get('agentDefaultModel')
      log('modelController unavailable (llm=' + (llm !== undefined) + ', agentDefaultModel=' + (defaults !== undefined) + ')')
      if (llm === undefined) throw Object.assign(new Error('the model catalog is not composed'), { code: 'UNSUPPORTED' })
      const groups = []
      const failures = []
      for (const provider of llm.listProviders()) {
        try {
          const entries = []
          for (const model of await llm.listModels(provider.id)) {
            const resolved = await llm.resolveModelInfo(provider.id, model.id)
            const reasoning = resolved?.reasoning
            entries.push({
              id: model.id,
              name: model.name,
              ...(model.description === undefined ? {} : { description: model.description }),
              ...(reasoning === undefined
                ? {}
                : {
                    reasoning: {
                      efforts: reasoning.efforts.map((effort) => ({
                        id: effort.id,
                        name: effort.name,
                        ...(effort.description === undefined ? {} : { description: effort.description }),
                      })),
                      ...(reasoning.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }),
                    },
                  }),
              ...(model.badge === undefined ? {} : { badge: model.badge }),
            })
          }
          if (entries.length > 0) groups.push({ id: provider.id, name: provider.name, models: entries })
        } catch (error) {
          failures.push({ id: provider.id, name: provider.name, message: error instanceof Error ? error.message : String(error) })
        }
      }
      return {
        default: defaults === undefined ? {} : { ...defaults.currentSelection() },
        routableProviders: groups.map((group) => group.id),
        groups,
        failures,
      }
    },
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
    // M10-C-1: whole current values of the session-projection units this
    // composition registered (`sessionStats`, `turnOutline`, …).
    //
    // The registry reads a live Session; a cold session has no in-memory log
    // to fold, so it answers `live: false` instead of pretending the units are
    // empty. `unit` selects keys (comma separated); without it every
    // client-visible unit is read, which is also how the host probes which
    // units a composition really registered.
    'GET /session/projection': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const registry = ctx.get('sessionProjections')
      if (registry === undefined || typeof registry.snapshot !== 'function') {
        throw Object.assign(new Error('this composition mounts no session-projection registry'), { code: 'NOT_MOUNTED' })
      }
      const unit = url.searchParams.get('unit')
      const keys = unit === null || unit.length === 0 ? undefined : unit.split(',').map((name) => name.trim()).filter(Boolean)
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) {
        // A cold session has no in-memory projection, but plan mode and the
        // goal are durable log facts. Read those units so a reload/restart
        // still shows the real mode and the real goal CAS revision before the
        // next step starts.
        const wantsPlan = keys === undefined || keys.includes('plan')
        const wantsGoal = keys === undefined || keys.includes('goal')
        if (wantsPlan || wantsGoal) {
          try {
            const handle = await ctx.sessionPersistence.open(sessionId, 'read')
            try {
              let active = false
              let asOfSeq = -1
              let goal = undefined
              let from = 0
              for (;;) {
                const page = await handle.read(from, 5000)
                const events = Array.isArray(page?.events) ? page.events : []
                for (const event of events) {
                  if (event?.type === 'plan/mode' && typeof event?.data?.active === 'boolean') active = event.data.active
                  if (event?.type === 'goal/change' && event?.data && typeof event.data === 'object') {
                    if (event.data.operation === 'clear') {
                      goal = null
                    } else if (event.data.goal && typeof event.data.goal === 'object') {
                      goal = {
                        goal: event.data.goal,
                        roundsStarted: Number(event.data.roundsStarted ?? 0),
                        createdAt: Number(event.data.createdAt ?? 0),
                        updatedAt: Number(event.data.updatedAt ?? 0),
                      }
                    }
                  }
                  if (typeof event?.seq === 'number' && event.seq > asOfSeq) asOfSeq = event.seq
                }
                const last = events.at(-1)
                if (events.length < 5000 || typeof last?.seq !== 'number') break
                from = last.seq + 1
              }
              const units = []
              const values = {}
              if (wantsPlan) {
                units.push('plan')
                values.plan = { active, pending: false }
              }
              if (wantsGoal) {
                units.push('goal')
                values.goal = goal ?? null
              }
              return {
                live: false,
                units,
                values,
                asOfSeq,
              }
            } finally {
              await handle.close()
            }
          } catch {
            // A missing/unreadable log stays an honest empty answer.
          }
        }
        return { live: false, units: [], values: {}, asOfSeq: -1 }
      }
      const snapshot = registry.snapshot(session, keys)
      const values = snapshot?.values ?? {}
      return {
        live: true,
        units: Object.keys(values),
        values,
        asOfSeq: typeof snapshot?.asOfSeq === 'number' ? snapshot.asOfSeq : -1,
        ...(snapshot?.meta === undefined ? {} : { meta: snapshot.meta }),
      }
    },
    // M10-C-1: per-turn workspace change summaries announced by
    // `workspace/changes` session events. The event carries only the turn
    // number; the summary itself is served by the `workspaceChanges` service
    // while the Session lives, so a cold session answers `live: false` with
    // the announcements it does have.
    'GET /session/workspace-changes': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const service = ctx.get('workspaceChanges')
      if (service === undefined) return { available: false, live: false, changes: [] }
      // Keep the original user identity during the existing paginated scan.
      // Synthetic context and delayed announcements must not steal a turn.
      const owners = new Map()
      let current
      /** @type {Map<number, { seq: number, turn: number, messageID?: string }>} */
      const announced = new Map()
      await scanEvents(ctx, sessionId, (event) => {
        if (event?.type === 'turn/start') current = event.data?.turn
        if (event?.type === 'user/message' && typeof current === 'number') {
          const kind = event.data?.source?.kind
          if (kind === undefined || ['user', 'agent-message', 'team-message'].includes(kind)) {
            const raw = event.data?.id
            const id = typeof raw === 'string' && raw ? raw : `user_${event.seq}`
            owners.set(current, id.startsWith('msg') ? id : `msg_${id}`)
          }
        }
        if (event?.type !== 'workspace/changes' || typeof event.seq !== 'number') return
        const turn = Number(event.data?.turn ?? 0)
        // The latest event of one turn replaces the earlier ones.
        announced.set(turn, { seq: event.seq, turn, messageID: owners.get(turn) })
      })
      const changes = [...announced.values()]
        .sort((left, right) => left.seq - right.seq)
        .map((entry) => ({ ...entry, summary: service.summary(sessionId, entry.seq) ?? null }))
      return { available: true, live: ctx.sessions.get(sessionId) !== undefined, changes }
    },
    // M10-C-1: one listed file's turn-start/turn-end comparison.
    'GET /session/workspace-diff': async (url, _body, signal) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const seq = Number(url.searchParams.get('seq'))
      const index = Number(url.searchParams.get('index'))
      if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(index) || index < 0) {
        throw Object.assign(new Error('seq and index must be integers'), { code: 'INVALID_REQUEST' })
      }
      const service = ctx.get('workspaceChanges')
      if (service === undefined) {
        throw Object.assign(new Error('this composition mounts no workspace-changes service'), { code: 'NOT_MOUNTED' })
      }
      return { diff: (await service.diff(sessionId, seq, index, signal)) ?? null }
    },
    // M10-C-1: the session log export `dsh-session-log-export` serves on the
    // Connection fetch registry (`/api/session.export` ZIP, `/api/session.markdown`).
    'GET /session/log-export': async (url, _body, signal) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const format = url.searchParams.get('format') === 'zip' ? 'zip' : 'markdown'
      const route = format === 'zip' ? '/api/session.export' : '/api/session.markdown'
      const response = await dispatchConnectionRoute(ctx, `${route}?sessionId=${encodeURIComponent(sessionId)}`, signal)
      return exportPayload(response, format)
    },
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
        // M9-39: one 100k read silently truncated a long session, so an
        // attachment admitted after event 100k was missing. Page until a short
        // page, exactly like `collectRuntimeEvents` on the host side.
        let from = 0
        for (;;) {
          const result = await handle.read(from, ATTACHMENT_PAGE)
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
          if (result.events.length < ATTACHMENT_PAGE) break
          const last = result.events.at(-1)
          const next = typeof last?.seq === 'number' ? last.seq + 1 : from + ATTACHMENT_PAGE
          // A handle that never advances must not loop forever.
          if (next <= from) break
          from = next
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
      // 0.3 replaced `definitions(scope?)` with `getAll(scope?)` (M10-B-2 #1).
      const listTools = (scope) => (typeof tools.getAll === 'function' ? tools.getAll(scope) : tools.definitions(scope))
      const preset = url.searchParams.get('agentPreset')
      if (!preset) return { tools: listTools().map((definition) => ({ name: definition.name })) }
      const registry = ctx.get('agentPresets')
      if (registry === undefined) throw Object.assign(new Error('agent presets are not composed'), { code: 'UNSUPPORTED' })
      const scope = await registry.acquireScope(preset)
      try {
        return { tools: listTools(scope.key).map((definition) => ({ name: definition.name })) }
      } finally {
        await scope[Symbol.asyncDispose]?.()
      }
    },
    // Which multi-agent surfaces this composition actually mounted (phase 7).
    //
    // M10-C-6: every legacy field answers "the composition mounted the
    // service" — a probe, not a capability. `exposed` is the appended
    // product-open dimension: a surface counts as exposed only when the host
    // declared that the product opened it (`config.exposed` /
    // `OCTO_RUNTIME_EXPOSED`) *and* the service is mounted. The eight legacy
    // fields are unchanged, so a consumer that was not upgraded behaves
    // exactly as before; `exposedDeclared` distinguishes "the host declared
    // nothing" from "the host declared an empty set".
    'GET /capabilities': async () => {
      const probed = {
        subagents: ctx.get('subagents') !== undefined,
        agentTeams: ctx.get('agentTeams') !== undefined,
        jobs: ctx.get('jobs') !== undefined,
        agentPresets: ctx.get('agentPresets') !== undefined,
        mcpManager: ctx.get('mcpManager') !== undefined,
        // Compaction chain (phase 5): backend, shrink steps and token meter.
        compaction: ctx.get('compaction') !== undefined,
        toolResultPruner: ctx.get('toolResultPruner') !== undefined,
        tokenMeter: ctx.get('tokenMeter') !== undefined,
      }
      const declared = exposedCapabilities(config)
      /** @type {Record<string, boolean>} */
      const exposed = {}
      for (const [key, mounted] of Object.entries(probed)) exposed[key] = mounted && declared.has(key)
      return { ...probed, exposed, exposedDeclared: declared.size > 0 }
    },
    'GET /plugins/bundles': async () => ({
      bundles: await pluginManagerOf(ctx).listBundles(),
    }),
    'GET /plugins/plugins': async () => ({
      plugins: await pluginManagerOf(ctx).listPlugins(),
    }),
    'POST /plugins/inspect': async (_url, body) => {
      const spec = requiredString(body?.spec, 'spec')
      const registry = optionalRegistry(body?.registry)
      return await pluginManagerOf(ctx).inspect(spec, registry === undefined ? undefined : { registry })
    },
    'GET /plugins/versions': async (url) => {
      const name = requiredString(url.searchParams.get('name') ?? undefined, 'name')
      const registry = url.searchParams.get('registry') ?? undefined
      return await pluginManagerOf(ctx).listVersions(name, registry === undefined ? undefined : { registry })
    },
    'POST /plugins/install': async (_url, body) => {
      const spec = requiredString(body?.spec, 'spec')
      return await pluginManagerOf(ctx).installBundle(spec, pluginInstallOptions(body))
    },
    'POST /plugins/cancel-install': async (_url, body) => {
      const requestId = requiredString(body?.requestId, 'requestId')
      return await pluginManagerOf(ctx).cancelInstall(requestId)
    },
    'GET /plugins/wait-install': async (url) => {
      const requestId = requiredString(url.searchParams.get('requestId') ?? undefined, 'requestId')
      return await pluginManagerOf(ctx).waitForInstall(requestId)
    },
    'POST /plugins/plugin-enabled': async (_url, body) => {
      const id = requiredString(body?.id, 'id')
      const enabled = requiredBoolean(body?.enabled, 'enabled')
      return await pluginManagerOf(ctx).setPluginEnabled(id, enabled)
    },
    'POST /plugins/bundle-enabled': async (_url, body) => {
      const name = requiredString(body?.name, 'name')
      const enabled = requiredBoolean(body?.enabled, 'enabled')
      return await pluginManagerOf(ctx).setBundleEnabled(name, enabled)
    },
    'POST /plugins/update': async (_url, body) => {
      const name = requiredString(body?.name, 'name')
      const version = requiredString(body?.version, 'version')
      return await pluginManagerOf(ctx).updateBundle(name, version, pluginUpdateOptions(body))
    },
    'POST /plugins/remove': async (_url, body) => {
      const name = requiredString(body?.name, 'name')
      return await pluginManagerOf(ctx).removeBundle(name)
    },
    // Plugin configuration. DSH keeps two editors: `settings` for a row's live
    // (volatile) fields, addressed by entry id and described with a schema the
    // UI generates a form from; `configEditor` for a row's complete raw config.
    'GET /plugins/config/forms': async () => {
      const settings = settingsOf(ctx)
      return { writable: settings.writable, forms: await settings.describe({ redactSecrets: true }) }
    },
    'POST /plugins/config/form': async (_url, body) => {
      const ns = requiredString(body?.ns, 'ns')
      const patch = requiredObject(body?.patch, 'patch')
      const revision = optionalRevision(body?.revision)
      await withConfigRejection(() => settingsOf(ctx).update(ns, patch, revision))
      return { ns }
    },
    'GET /plugins/config/raw': async (url) => {
      const entryId = requiredString(url.searchParams.get('entryId') ?? undefined, 'entryId')
      const row = (await configEditorOf(ctx).configuration()).find(
        (item) => item.entry.id === entryId || item.entry.options?.id === entryId,
      )
      if (row === undefined) throw notFoundError(`no addressable plugin row ${entryId}`)
      return { entryId, inherited: row.inherited, override: row.override, inserted: row.inserted }
    },
    'POST /plugins/config/raw': async (_url, body) => {
      const entryId = requiredString(body?.entryId, 'entryId')
      const config = requiredObject(body?.config, 'config')
      const editor = configEditorOf(ctx)
      const entry = configEntryOf(editor, entryId)
      if (entry === undefined) throw notFoundError(`no addressable plugin row ${entryId}`)
      await withConfigRejection(() => editor.editRow(entry, () => config))
      return { entryId }
    },
    'GET /plugins/market/indexes': async () => ({
      indexes: pluginMarketOf(ctx).listIndexes(),
    }),
    // Install sources. `registries` is what the manager will ask; `probe` picks
    // the public registry that answers first (npm or its China mirror), as DSH's
    // own install dialog does, so a user behind a slow route gets a working default.
    'GET /plugins/registries': async () => ({
      registries: await pluginManagerOf(ctx).registries(),
    }),
    'GET /plugins/registries/probe': async () => ({
      registry: await probeRegistries(),
      probed: REGISTRY_PROBES,
    }),
    'POST /plugins/market/indexes': async (_url, body) => {
      if (!Array.isArray(body?.urls) || body.urls.some((url) => typeof url !== 'string')) {
        throw invalidRequest('urls must be a list of strings')
      }
      await pluginMarketOf(ctx).setIndexes(body.urls)
      return { indexes: pluginMarketOf(ctx).listIndexes() }
    },
    'POST /plugins/market/search': async (_url, body) => {
      const url = requiredString(body?.url, 'url')
      if (typeof body?.query !== 'object' || body.query === null || Array.isArray(body.query)) {
        throw invalidRequest('query must be an object')
      }
      return await pluginMarketOf(ctx).search(url, body.query)
    },
    'POST /plugins/market/detail': async (_url, body) => {
      const url = requiredString(body?.url, 'url')
      const name = requiredString(body?.name, 'name')
      const version = requiredString(body?.version, 'version')
      const language = requiredString(body?.language, 'language')
      const options = {}
      const refresh = optionalBoolean(body?.refresh, 'refresh')
      if (refresh !== undefined) options.refresh = refresh
      const npmFileSources = optionalStringArray(body?.npmFileSources, 'npmFileSources')
      if (npmFileSources !== undefined) options.npmFileSources = npmFileSources
      return await pluginMarketOf(ctx).readEntryDetail(
        url,
        name,
        version,
        language,
        Object.keys(options).length === 0 ? undefined : options,
      )
    },
    // M10-C-1: which of the four composition-gap plugins this child really
    // activated. A pending plugin is silent, so "the profile row exists" proves
    // nothing — this is the probe that does.
    'GET /session/composition': async (_url, _body, signal) => {
      const connection = ctx.get('connection')
      let logExport = 'not-mounted'
      if (connection !== undefined && typeof connection.createSharedFetchHandler === 'function') {
        // The shared handler answers its own `not found` when no route owns the
        // path; the plugin's own answer for an unknown session is `session not found`.
        const response = await dispatchConnectionRoute(ctx, '/api/session.markdown?sessionId=__octo_probe__', signal)
        const text = (await response.text().catch(() => '')).trim()
        logExport = response.status === 404 && text === 'not found' ? 'not-mounted' : 'mounted'
      }
      return {
        sessionProjections: ctx.get('sessionProjections') !== undefined,
        workspaceChanges: ctx.get('workspaceChanges') !== undefined,
        connection: connection !== undefined,
        logExport,
        // M11-0-15: the settings-controller row is linked into the profile and
        // registers a Typert remote service; read it at runtime instead of
        // judging activation from the row or from an early startup probe.
        settingsController: ctx.get('settingsController') !== undefined,
      }
    },
    // M10-C-4 S1: DSH's native task board, read-only. The board exists only in
    // the Team Lead (root) session log, so a child session's read resolves the
    // root first and answers from the root's `agentTeam` projection; the
    // Agent-scoped `agentTeams.listTasks` is the fallback for a composition
    // that registered no such projection. `source` says which path answered.
    'GET /session/team-tasks': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const teams = ctx.get('agentTeams')
      if (teams === undefined) throw notMountedError('this composition mounts no agent-team service')
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        const subagents = ctx.get('subagents')
        const root = subagents !== undefined && typeof subagents.rootOf === 'function' ? subagents.rootOf(agent) : agent
        const rootSession = ctx.sessions.get(root.id)
        const registry = ctx.get('sessionProjections')
        const projected =
          registry !== undefined && typeof registry.snapshot === 'function' && rootSession !== undefined
            ? teamProjectionOf(registry, rootSession)
            : undefined
        if (projected !== undefined) {
          return {
            live: true,
            source: 'projection',
            enabled: projected.enabled === true,
            tasks: projected.tasks ?? [],
            // A rejected persisted Team record is not an empty board.
            ...(projected.failure === undefined ? {} : { failure: projected.failure }),
          }
        }
        return { live: true, source: 'service', enabled: teams.isEnabled(agent) === true, tasks: teams.listTasks(agent) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M11-B-3 (C-4 S2): the write half of the task board. Every mutation is
    // Agent-scoped and revision-checked; a cold session is refused instead of
    // pretending the board accepted a write. DSH keeps the durable task value
    // in the Team Lead's log (`team/task`), so no product-side second copy is
    // written here.
    'POST /session/team-tasks': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const teams = agentTeamService(ctx)
      const agent = requireLiveAgent(ctx, sessionId)
      if (typeof body?.subject !== 'string' || typeof body?.description !== 'string') {
        throw invalidRequest('subject and description are required')
      }
      const request = {
        subject: body.subject,
        description: body.description,
        ...(Array.isArray(body.blockedBy) ? { blockedBy: body.blockedBy.map(String) } : {}),
        ...(Array.isArray(body.writeScopes) ? { writeScopes: body.writeScopes.map(String) } : {}),
      }
      try {
        await ensureTeamEnabled(ctx, teams, agent)
        return { live: true, task: await teams.createTask(agent, request) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'POST /session/team-tasks/update': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const teams = agentTeamService(ctx)
      const agent = requireLiveAgent(ctx, sessionId)
      if (typeof body?.taskId !== 'string' || body.taskId.length === 0) throw invalidRequest('taskId is required')
      if (
        typeof body.expectedRevision !== 'number' ||
        !Number.isInteger(body.expectedRevision) ||
        body.expectedRevision < 0
      ) {
        throw invalidRequest('expectedRevision must be a non-negative integer')
      }
      if (typeof body.action !== 'string' || body.action.length === 0) throw invalidRequest('action is required')
      const request = {
        taskId: body.taskId,
        expectedRevision: body.expectedRevision,
        action: body.action,
        ...(body.subject === undefined ? {} : { subject: String(body.subject) }),
        ...(body.description === undefined ? {} : { description: String(body.description) }),
        ...(Array.isArray(body.blockedBy) ? { blockedBy: body.blockedBy.map(String) } : {}),
        ...(Array.isArray(body.writeScopes) ? { writeScopes: body.writeScopes.map(String) } : {}),
        ...(body.owner === undefined ? {} : { owner: String(body.owner) }),
      }
      try {
        await ensureTeamEnabled(ctx, teams, agent)
        return { live: true, task: await teams.updateTask(agent, request) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'POST /session/team-tasks/enabled': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const teams = agentTeamService(ctx)
      if (typeof body?.enabled !== 'boolean') throw invalidRequest('enabled must be a boolean')
      // The SDK creates the Agent lazily on the first prompt. Only the host
      // can opt a mapped, never-materialized root into deferred selection.
      if (body.firstTurn === true && liveAgentOf(ctx, sessionId) === undefined) {
        if (!body.enabled) firstTurnTeams.delete(sessionId)
        else if (firstTurnTeams.size < 1024 || firstTurnTeams.has(sessionId)) firstTurnTeams.add(sessionId)
        else throw invalidRequest('too many pending team selections')
        return { live: false, pending: true, enabled: body.enabled }
      }
      const agent = requireLiveAgent(ctx, sessionId)
      try {
        await teams.setEnabled(agent, body.enabled)
        firstTurnTeams.delete(sessionId)
        return { live: true, enabled: body.enabled }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M13: stop one descendant's current turn on the user's behalf. The
    // authority check is on the host (target must be a descendant in the same
    // tree); DSH's interruptByUser keeps queued messages and task ownership.
    'POST /session/subagent/interrupt': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const childSessionId = sessionIdOf(body?.childSessionId)
      requireLiveAgent(ctx, sessionId)
      const subagents = ctx.get('subagents')
      if (subagents === undefined || typeof subagents.interruptByUser !== 'function') {
        throw notMountedError('this composition mounts no subagent runtime')
      }
      try {
        return { live: true, receipt: subagents.interruptByUser(childSessionId) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M13 capability probe: the tools this exact Agent can see after the
    // per-session engine mask. Used by the isolation tests and the capability
    // report; it never mutates the board.
    'GET /session/tools': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      const tools = ctx.get('tools')
      if (tools === undefined) return { live: true, tools: [], mounted: false }
      const list = typeof tools.getAll === 'function' ? tools.getAll(agent) : tools.definitions?.(agent)
      if (typeof list !== 'function' && !Array.isArray(list)) return { live: true, tools: [], mounted: false }
      const definitions = typeof list === 'function' ? list() : list
      return { live: true, mounted: true, tools: (definitions ?? []).map((definition) => definition.name) }
    },
    // M15 T2.2: the slash commands this exact live Agent can invoke, with
    // their native descriptors. The product keeps its own commands and adds
    // these as source-unknown entries rather than guessing a plugin owner.
    'GET /session/commands': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      const commands = ctx.get('commands')
      if (commands === undefined || typeof commands.list !== 'function') {
        return { live: true, mounted: false, commands: [] }
      }
      try {
        return {
          live: true,
          mounted: true,
          commands: commands.list(agent).map((command) => ({
            name: command.name,
            description: command.description,
            ...(command.input === undefined ? {} : { input: command.input }),
            ...(command.definitionId === undefined ? {} : { definitionId: command.definitionId }),
          })),
        }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M13: execute a DSH slash command in the UI command plane. The command
    // and its direct result are recorded as `command/run` / `command/done`
    // events, never as a model message. The host only routes commands it has
    // already admitted (currently `/goal`).
    'POST /session/command': async (_url, body, signal) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const line = typeof body?.line === 'string' ? body.line.trim() : ''
      if (!line.startsWith('/')) throw invalidRequest('line must be a slash command')
      const commands = ctx.get('commands')
      if (commands === undefined || typeof commands.execute !== 'function') {
        throw notMountedError('this composition mounts no command registry')
      }
      const agent = requireLiveAgent(ctx, sessionId)
      try {
        const execution = await commands.execute(agent, line, [], signal)
        // Command lifecycle events are log-only appends; flush so a history
        // read immediately after the command sees its real record.
        await ctx.sessions.flush(agent.session)
        return { live: true, execution: execution ?? null }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M14 T1: store the product's workspace / artifact-folder declaration for
    // one session. The system-prompt provider above reads it; an empty text
    // removes the declaration. The host calls this before executing a command
    // that can start a model turn.
    'POST /session/context': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const text = typeof body?.text === 'string' ? body.text : ''
      if (text.length === 0) sessionContexts.delete(sessionId)
      else sessionContexts.set(sessionId, text)
      return { accepted: true }
    },
    // Per-request context for a slash command that can start a model turn.
    // The host sets it before the query and clears it afterwards; a concurrent
    // turn on the same session is serialized by the adapter.
    'POST /session/turn-context': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const text = typeof body?.text === 'string' ? body.text : ''
      if (text.length === 0) sessionTurnContexts.delete(sessionId)
      else sessionTurnContexts.set(sessionId, text)
      return { accepted: true }
    },
    // M13: commands executed through the SDK's `session/query` entry append the
    // same log-only lifecycle events. Flush them so the product's history read
    // (which opens the persisted log) sees the command immediately.
    'POST /session/flush': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      await ctx.sessions.flush(agent.session)
      return { live: true }
    },
    // M10-C-4 S1: the session's own goal (`goals.get` is Agent-scoped, one
    // goal per session — D11). A live session without a goal answers `null`.
    'GET /session/goal': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const goals = ctx.get('goals')
      if (goals === undefined || typeof goals.get !== 'function') {
        throw notMountedError('this composition mounts no goal service')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        return { live: true, goal: goals.get(agent) ?? null }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M11-B-3 (C-4 S2): the goal write half. Goals are Agent-scoped and one per
    // session (D11); the native service owns identity/revision/phase, while
    // the product keeps only its display/needs-operator semantics.
    'POST /session/goal': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const goals = goalService(ctx)
      const agent = requireLiveAgent(ctx, sessionId)
      const action = typeof body?.action === 'string' ? body.action : ''
      const ref = body?.ref
      if (
        action !== 'create' &&
        (typeof ref?.id !== 'string' ||
          ref.id.length === 0 ||
          typeof ref?.revision !== 'number' ||
          !Number.isInteger(ref.revision) ||
          ref.revision <= 0)
      ) {
        throw invalidRequest('ref { id, revision } is required')
      }
      try {
        if (action === 'create') {
          if (typeof body?.objective !== 'string' || body.objective.length === 0) {
            throw invalidRequest('objective is required')
          }
          const goal = await goals.create(agent, {
            objective: body.objective,
            ...(body.maxGoalRounds === undefined ? {} : { maxGoalRounds: body.maxGoalRounds }),
          })
          return { live: true, goal }
        }
        if (action === 'edit') {
          const goal = await goals.edit(agent, ref, {
            ...(body.objective === undefined ? {} : { objective: body.objective }),
            ...(body.maxGoalRounds === undefined ? {} : { maxGoalRounds: body.maxGoalRounds }),
          })
          return { live: true, goal }
        }
        if (action === 'pause') return { live: true, goal: await goals.pause(agent, ref) }
        if (action === 'resume') return { live: true, goal: await goals.resume(agent, ref) }
        if (action === 'complete') return { live: true, goal: await goals.complete(agent, ref) }
        if (action === 'block') {
          if (typeof body?.reason?.code !== 'string' || typeof body?.reason?.message !== 'string') {
            throw invalidRequest('reason { code, message } is required')
          }
          return {
            live: true,
            goal: await goals.block(agent, ref, { code: body.reason.code, message: body.reason.message }),
          }
        }
        if (action === 'clear') {
          return { live: true, ref: await goals.clear(agent, ref) }
        }
        throw invalidRequest(`unknown goal action: ${action}`)
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M10-C-4 S1: the process-local background jobs of one session.
    // `jobs.list(caller?)` takes a SessionId, so no Agent is needed to call it;
    // the uniform liveness gate still decides whether this session may be read.
    'GET /session/jobs': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.list !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        return { live: true, jobs: jobs.list(sessionId) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M11-B-3 (C-4 S2): read retained output and kill a background job through
    // the in-process registry (the jobController replacement the task book
    // allows). A cold session is never treated as a job owner.
    'GET /session/jobs/read': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const jobId = jobIdOf(url.searchParams.get('jobId'))
      const fromRaw = url.searchParams.get('from')
      const from = fromRaw === null || fromRaw === '' ? 0 : Number(fromRaw)
      if (!Number.isInteger(from) || from < 0) throw invalidRequest('from must be a non-negative integer')
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.readAt !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        const raw = jobs.readAt(jobId, from, sessionId)
        // DSH returns {chunks, next, lossy}; the product contract is a text
        // window. Keep accepting a text window from older stubs/tests.
        if (raw && typeof raw.text === 'string') return { live: true, read: raw }
        const chunks = Array.isArray(raw?.chunks) ? raw.chunks : []
        const text = chunks.map((chunk) => (typeof chunk?.text === 'string' ? chunk.text : '')).join('')
        const next = typeof raw?.next === 'number' ? raw.next : from + text.length
        return {
          live: true,
          read: { text, from, next, total: next, truncated: raw?.lossy === true },
        }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'GET /session/jobs/get': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const jobId = jobIdOf(url.searchParams.get('jobId'))
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.get !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        return { live: true, job: jobs.get(jobId, sessionId) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'GET /session/jobs/wait': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const jobId = jobIdOf(url.searchParams.get('jobId'))
      const timeoutRaw = url.searchParams.get('timeoutMs')
      const timeoutMs = timeoutRaw === null || timeoutRaw === '' ? 10_000 : Number(timeoutRaw)
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw invalidRequest('timeoutMs must be a positive finite number')
      }
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.wait !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        return { live: true, job: await jobs.wait(jobId, Math.min(timeoutMs, 25_000), sessionId) }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'POST /session/jobs/kill': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const jobId = jobIdOf(body?.jobId)
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.kill !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      requireLiveAgent(ctx, sessionId)
      try {
        return { live: true, outcome: jobs.kill(jobId, sessionId, 'cancelled by the user') }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    // M11-B-3 (C-4 S2): create the native job that represents a dispatch
    // action. With a prompt the job owns the DSH prompt admission (idempotent
    // by requestId) and settles when the prompt is accepted; without one the
    // host owns the work and settles it through /session/jobs/complete.
    'POST /session/jobs/start': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.start !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      const agent = requireLiveAgent(ctx, sessionId)
      const kind = typeof body?.kind === 'string' && body.kind.length > 0 ? body.kind : 'dispatch'
      const label = typeof body?.label === 'string' && body.label.length > 0 ? body.label : 'task dispatch'
      const prompt = typeof body?.prompt === 'string' && body.prompt.length > 0 ? body.prompt : undefined
      const requestId =
        typeof body?.requestId === 'string' && body.requestId.length > 0 ? body.requestId : randomUUID()
      const controller = new AbortController()
      let settle
      const done = new Promise((resolve) => {
        settle = resolve
      })
      let settled = false
      const finish = (outcome) => {
        if (settled) return
        settled = true
        settle(outcome)
      }
      let jobId
      const hooks = {
        cancel: (reason) => {
          controller.abort()
          finish({
            status: 'killed',
            ...(typeof reason === 'string' && reason.length > 0 ? { detail: reason } : {}),
          })
          if (jobId !== undefined) pendingDispatchJobs.delete(jobId)
        },
        done,
      }
      try {
        jobId = jobs.start({
          kind,
          label,
          owner: agent.id,
          run: () => {
            if (prompt !== undefined) {
              const controllerSvc = ctx.sessionController
              if (controllerSvc === undefined || typeof controllerSvc.prompt !== 'function') {
                finish({ status: 'failed', detail: 'session controller unavailable' })
                return hooks
              }
              Promise.resolve()
                .then(async () => {
                  const existing = await findPromptMessageId(ctx, sessionId, requestId)
                  const value = await controllerSvc.prompt(
                    {
                      sessionId,
                      requestId,
                      mode: 'queue',
                      content: [{ type: 'text', text: prompt }],
                    },
                    controller.signal,
                  )
                  return { existing, value }
                })
                .then(async ({ existing, value }) => {
                  if (controller.signal.aborted) return
                  let messageId = existing
                  if (value?.accepted === true) {
                    for (let attempt = 0; attempt < 5 && messageId === undefined; attempt += 1) {
                      messageId = await findPromptMessageId(ctx, sessionId, requestId)
                      if (messageId === undefined && attempt < 4) {
                        await new Promise((resolve) => setTimeout(resolve, 25))
                      }
                    }
                  }
                  if (!controller.signal.aborted) {
                    finish({
                      status: 'completed',
                      detail:
                        messageId !== undefined
                          ? `accepted:${messageId}${existing !== undefined ? ':reused' : ''}`
                          : value?.accepted === true
                            ? 'accepted'
                            : 'not accepted',
                    })
                  }
                })
                .catch((error) => {
                  if (!controller.signal.aborted) finish({ status: 'failed', detail: String(error?.message ?? error) })
                })
            }
            return hooks
          },
        })
      } catch (error) {
        throw bridgeError(error)
      }
      if (prompt === undefined) pendingDispatchJobs.set(jobId, { finish })
      return { live: true, jobId }
    },
    'POST /session/jobs/complete': async (_url, body) => {
      const sessionId = sessionIdOf(body?.sessionId)
      const jobId = jobIdOf(body?.jobId)
      const jobs = ctx.get('jobs')
      if (jobs === undefined || typeof jobs.start !== 'function') {
        throw notMountedError('this composition mounts no job registry')
      }
      requireLiveAgent(ctx, sessionId)
      const entry = pendingDispatchJobs.get(jobId)
      if (entry === undefined) {
        throw Object.assign(new Error(`unknown dispatch job ${jobId}`), { code: 'JOB_NOT_FOUND' })
      }
      pendingDispatchJobs.delete(jobId)
      const status = body?.status === 'failed' ? 'failed' : 'completed'
      entry.finish({
        status,
        ...(typeof body?.detail === 'string' && body.detail.length > 0 ? { detail: body.detail } : {}),
        ...(typeof body?.result === 'string' ? { result: body.result } : {}),
      })
      return { live: true, jobId, status }
    },
    // M10-C-4 S1: the root of the session's subagent tree and the tree's
    // shared capacity. `capacity` stays `null` when the runtime cannot report
    // one (0.2.2's SubagentRuntime has no `capacityOf`) — never a fake 0.
    'GET /session/subagent-tree': async (url) => {
      const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
      const subagents = ctx.get('subagents')
      if (subagents === undefined || typeof subagents.rootOf !== 'function') {
        throw notMountedError('this composition mounts no subagent runtime')
      }
      const agent = liveAgentOf(ctx, sessionId)
      if (agent === undefined) return { live: false }
      try {
        const root = subagents.rootOf(agent)
        return {
          live: true,
          root: { sessionId: String(root.id), isSelf: String(root.id) === sessionId },
          capacity: typeof subagents.capacityOf === 'function' ? subagents.capacityOf(agent) : null,
        }
      } catch (error) {
        throw bridgeError(error)
      }
    },
    'GET /agents': async () => agentBridge('GET', '/runtime/agent/list'),    'GET /agents/presets/drift': async () => ctx.get('octoAgentPresets')?.drift() ?? null,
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
    // Durable task registry + plan orchestrator (phase 7) used to be forwarded
    // here from the task bridge. Since the eleventh review (D-114) the model
    // side holds no task-bridge credentials: the host drives plans directly
    // (`TaskPlan` / product API) and the model uses the hosted `octo_plan_*`
    // tools, which the tool bridge authenticates per session. These routes are
    // therefore gone on purpose — a round trip that needs host credentials
    // inside the DSH process is exactly what B17 removes.
    'POST /migrate/session': async (_url, body) => migrateSession(ctx, body),
  }

  const server = createServer((req, res) => {
    const url = requestUrl(req, host)
    if (!url) {
      json(res, 400, { error: { name: 'BadRequest', message: 'malformed request target or host header' } })
      return
    }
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
        // A request's own `close` fires once its body has been read (Node >= 16),
        // so listen to the response instead; a completed response is not an abort.
        res.on('close', () => {
          if (!res.writableEnded) controller.abort()
        })
        json(res, 200, await handler(url, body, controller.signal))
      } catch (error) {
        const status = statusForError(error)
        log('request failed', key, String(error?.message ?? error))
        json(res, status, errorPayload(error))
      }
    })()
  })

  // A taken port (or any later socket failure) must not become an uncaught
  // exception that kills the DSH child (M9-16).
  server.on('error', (error) => {
    log('control-plane server error', String(error?.message ?? error))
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
