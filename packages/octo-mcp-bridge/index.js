/**
 * OctoAgent MCP bridge for DeepSeek Harness.
 *
 * DSH's `mcp-manager` has no OAuth: an authorization challenge surfaces as an
 * ordinary connection failure. This plugin registers OctoAgent's MCP servers
 * into `ctx.mcpManager` and keeps OctoAgent's credential record authoritative
 * by re-registering a server with a bearer header once its tokens exist
 * (decision D-040).
 *
 * Environment: `OCTO_MCP_BRIDGE_URL` / `OCTO_MCP_BRIDGE_TOKEN`.
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-mcp-bridge-plugin
 */

export const name = 'octo-mcp-bridge'
export const inject = ['mcpManager']

const POLL_INTERVAL_MS = 5_000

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

  const sync = async () => {
    const payload = await bridgeRequest(base, token, 'GET', '/runtime/mcp/list')
    const wanted = new Set()
    for (const server of payload.servers ?? []) {
      wanted.add(server.name)
      const signature = JSON.stringify(server.entry)
      const current = registered.get(server.name)
      if (current && current.signature === signature) continue
      current?.dispose()
      try {
        const dispose = ctx.mcpManager.register(server.name, server.entry)
        registered.set(server.name, { dispose, signature })
        log('registered', server.name, server.entry.transport, current ? '(re-registered)' : '')
      } catch (error) {
        log('registration failed for', server.name, String(error?.message ?? error))
      }
    }
    // A server that was disabled or removed in the product must not stay
    // registered here with its old credentials (ninth review P1-30).
    for (const [name, entry] of registered) {
      if (wanted.has(name)) continue
      try {
        entry.dispose()
        log('unregistered', name, '(no longer configured)')
      } catch (error) {
        log('unregister failed for', name, String(error?.message ?? error))
      }
      registered.delete(name)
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
  }, 'octo-mcp-bridge.sync')
}
