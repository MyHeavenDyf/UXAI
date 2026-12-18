/**
 * OctoAgent MCP bridge for DeepSeek Harness.
 *
 * DSH's `mcp-manager` has no OAuth: an authorization challenge surfaces as an
 * ordinary connection failure. This plugin registers OctoAgent's MCP servers
 * into `ctx.mcpManager` and keeps OctoAgent's credential record authoritative
 * (decision D-040).
 *
 * B18: the bridge no longer hands credentials to DSH. A remote server is
 * registered as the host's loopback proxy URL and a stdio server as a relay
 * ticket; the host injects headers, environment and the current OAuth bearer
 * when it actually connects, and re-checks the grant on every use. The entries
 * built here therefore carry no token, header value, environment value or
 * upstream address.
 *
 * Environment: `OCTO_MCP_BRIDGE_URL` / `OCTO_MCP_BRIDGE_TOKEN`.
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-mcp-bridge-plugin
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'octo-mcp-bridge'
export const inject = ['mcpManager']

const POLL_INTERVAL_MS = 5_000

/**
 * stdio shim DSH spawns in place of the real MCP server: it hands one relay
 * ticket to the host over loopback and then pipes the MCP byte stream. The
 * host owns the command line and the environment, so no secret ever reaches
 * the DSH process or its `mcp-manager` entry.
 */
export const RELAY_SOURCE = `import net from 'node:net'

const [host, port, name, ticket] = process.argv.slice(2)
const socket = net.connect(Number(port), host)

socket.on('connect', () => {
  socket.write(JSON.stringify({ name, ticket }) + '\\n')
  process.stdin.pipe(socket)
  socket.pipe(process.stdout)
})
socket.on('error', () => process.exit(1))
socket.on('close', () => {
  process.stdin.unpipe(socket)
  process.stdout.end(() => process.exit(0))
})
process.stdin.on('end', () => socket.end())
process.on('SIGTERM', () => socket.end())
`

function log(...parts) {
  process.stderr.write('[octo-mcp-bridge] ' + parts.join(' ') + '\n')
}

async function bridgeRequest(base, token, method, route, body) {
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`mcp bridge ${method} ${route} failed (${response.status}): ${text.slice(0, 300)}`)
  }
  return response.json()
}

/**
 * Build the `mcp-manager` entry for one bridge server descriptor.
 *
 * @param {{ name: string, transport: string, url?: string, relay?: { host: string, port: number, ticket: string }, toolCallTimeoutMs: number, startupTimeoutMs: number, closeTimeoutMs: number }} server
 * @param {string} relayScript absolute path of the stdio shim.
 */
export function toDshEntry(server, relayScript) {
  const budgets = {
    toolCallTimeoutMs: server.toolCallTimeoutMs,
    startupTimeoutMs: server.startupTimeoutMs,
    closeTimeoutMs: server.closeTimeoutMs,
  }
  if (server.transport === 'streamable-http') {
    return {
      transport: 'streamable-http',
      command: '',
      args: [],
      env: {},
      cwd: '',
      url: server.url,
      headers: {},
      ...budgets,
    }
  }
  return {
    transport: 'stdio',
    command: process.execPath,
    args: [relayScript, server.relay.host, String(server.relay.port), server.name, server.relay.ticket],
    env: {},
    cwd: '',
    url: '',
    headers: {},
    ...budgets,
  }
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  const base = process.env.OCTO_MCP_BRIDGE_URL
  const token = process.env.OCTO_MCP_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_MCP_BRIDGE_URL / OCTO_MCP_BRIDGE_TOKEN not set; MCP bridge disabled')
    return
  }

  /** @type {Map<string, { dispose: () => void, signature: string }>} */
  const registered = new Map()
  /** @type {string | undefined} */
  let relayDir
  let withheldSignature = ''

  const relayScript = () => {
    if (!relayDir) {
      relayDir = mkdtempSync(path.join(os.tmpdir(), 'octo-mcp-relay-'))
      writeFileSync(path.join(relayDir, 'relay.mjs'), RELAY_SOURCE, { mode: 0o700 })
    }
    return path.join(relayDir, 'relay.mjs')
  }

  const sync = async () => {
    // M10-A-2: DSH 0.2.2's `mcpManager.register(name, entry)` has no session or
    // agent dimension — a registration is process-wide and its tools land in the
    // global registry — so the workspace union is what can be registered here.
    // The per-agent scope is enforced as a tool mask inside each agent preset by
    // `octo-agent-tools`, which reads `/runtime/mcp/agent-scope` from the same
    // bridge. Until DSH offers session-level MCP, a top-level session sees the
    // scope of the profile's default preset, which the product discloses.
    const payload = await bridgeRequest(base, token, 'GET', '/runtime/mcp/list')
    const wanted = new Set()
    for (const server of payload.servers ?? []) {
      wanted.add(server.name)
      const entry = toDshEntry(server, relayScript())
      const signature = JSON.stringify(entry)
      const current = registered.get(server.name)
      if (current && current.signature === signature) continue
      current?.dispose()
      try {
        const dispose = ctx.mcpManager.register(server.name, entry)
        registered.set(server.name, { dispose, signature })
        log('registered', server.name, server.transport, current ? '(re-registered)' : '')
      } catch (error) {
        log('registration failed for', server.name, String(error?.message ?? error))
      }
    }
    // A server that was disabled, removed or lost its authorization must not
    // stay registered here (ninth review P1-30, B18).
    for (const [name, entry] of registered) {
      if (wanted.has(name)) continue
      try {
        entry.dispose()
        log('unregistered', name, '(no longer granted)')
      } catch (error) {
        log('unregister failed for', name, String(error?.message ?? error))
      }
      registered.delete(name)
    }
    // Why a configured server is withheld is host-side audit information; the
    // plugin repeats it only when the set changes.
    const withheld = JSON.stringify(payload.withheld ?? [])
    if (withheld !== withheldSignature) {
      withheldSignature = withheld
      for (const item of payload.withheld ?? []) log('withheld', item.name, '-', item.reason)
    }
  }

  void sync().catch((error) => log('initial sync failed:', String(error?.message ?? error)))
  const timer = setInterval(() => {
    void sync().catch((error) => log('sync failed:', String(error?.message ?? error)))
  }, POLL_INTERVAL_MS)

  ctx.effect(() => () => {
    clearInterval(timer)
    for (const entry of registered.values()) {
      try {
        entry.dispose()
      } catch {}
    }
    registered.clear()
    if (relayDir) rmSync(relayDir, { recursive: true, force: true })
  }, 'octo-mcp-bridge.sync')
}
