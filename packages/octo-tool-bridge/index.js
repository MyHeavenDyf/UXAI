/**
 * OctoAgent tool bridge for DeepSeek Harness.
 *
 * Registers proxy tools in `ctx.tools` whose execution is forwarded to
 * OctoAgent's tool registry over the loopback tool bridge
 * (`packages/opencode/src/runtime/tool-bridge.ts`). DSH's approval pipeline
 * stays authoritative; the bridge only adapts the transport.
 *
 * M10-A-5: the list is **not** a startup snapshot. The host's exposed tool set
 * follows the product's agents, their permissions and the workspace's tool
 * registry, so it is re-read on a poll and the registration follows it: a tool
 * that appears is registered, a tool that disappears is unregistered. Per
 * session enforcement is unchanged and stays host-side (the execute route
 * authenticates the session and applies that session's agent ruleset).
 *
 * Environment:
 * - `OCTO_TOOL_BRIDGE_URL` / `OCTO_TOOL_BRIDGE_TOKEN`
 *
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-tool-bridge-plugin
 */

export const name = 'octo-tool-bridge'
export const inject = ['tools']

/** How often the host's exposed tool set is re-read. */
const POLL_INTERVAL_MS = 5_000

function log(...parts) {
  process.stderr.write('[octo-tool-bridge] ' + parts.join(' ') + '\n')
}

async function bridgeRequest(base, token, method, route, body, signal) {
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`tool bridge ${method} ${route} failed (${response.status}): ${text.slice(0, 400)}`)
  }
  return response
}

/** The definition one bridged tool registers with; the execute closure is per registration. */
function toDefinition(base, token, definition) {
  return {
    name: definition.name,
    description: definition.description ?? definition.name,
    parameters: definition.parameters ?? { type: 'object', properties: {} },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => {
        const text = typeof value?.output === 'string' ? value.output : JSON.stringify(value ?? null)
        return [{ type: 'text', text }]
      },
      // Product tools carry rich metadata (filediff, diagnostics, task ids,
      // knowledge sources, …). DSH persists presentationMeta on tool/result,
      // which the product projection restores as the tool part's state.metadata.
      presentationMeta: (_args, value) => {
        const metadata =
          value &&
          typeof value === 'object' &&
          value.metadata &&
          typeof value.metadata === 'object' &&
          !Array.isArray(value.metadata)
            ? value.metadata
            : {}
        return {
          ...metadata,
          ...(typeof value?.title === 'string' ? { title: value.title } : {}),
        }
      },
    },
    async execute(args, exec) {
      const sessionId = exec?.agent?.session?.id ?? exec?.sessionId ?? 'ses_runtime_bridge'
      const result = await bridgeRequest(
        base,
        token,
        'POST',
        '/runtime/tool/execute',
        { name: definition.name, args, sessionId },
        exec?.signal,
      )
      const body = await result.json()
      return body.value
    },
  }
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  const base = process.env.OCTO_TOOL_BRIDGE_URL
  const token = process.env.OCTO_TOOL_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_TOOL_BRIDGE_URL / OCTO_TOOL_BRIDGE_TOKEN not set; tool bridge disabled')
    return
  }

  /** @type {Map<string, { dispose: () => void, signature: string }>} */
  const registered = new Map()
  let syncing = false

  const sync = async () => {
    if (syncing) return
    syncing = true
    try {
      const response = await bridgeRequest(base, token, 'GET', '/runtime/tool/list')
      const payload = await response.json()
      const tools = payload.tools ?? []
      const wanted = new Set()
      for (const definition of tools) {
        wanted.add(definition.name)
        const entry = toDefinition(base, token, definition)
        const signature = JSON.stringify({ description: entry.description, parameters: entry.parameters })
        const current = registered.get(definition.name)
        if (current && current.signature === signature) continue
        current?.dispose()
        registered.delete(definition.name)
        try {
          const dispose = ctx.tools.register(entry)
          registered.set(definition.name, { dispose, signature })
          log('registered tool', definition.name, current ? '(re-registered)' : '')
        } catch (error) {
          log('tool registration failed for', definition.name, String(error?.message ?? error))
        }
      }
      // A tool the host no longer exposes must not stay callable in DSH.
      for (const [name, entry] of registered) {
        if (wanted.has(name)) continue
        try {
          entry.dispose()
          log('unregistered tool', name, '(no longer exposed by the host)')
        } catch (error) {
          log('tool unregister failed for', name, String(error?.message ?? error))
        }
        registered.delete(name)
      }
    } finally {
      syncing = false
    }
  }

  void sync().catch((error) => log('tool registration failed:', String(error?.message ?? error)))
  const timer = setInterval(() => {
    void sync().catch((error) => log('tool sync failed:', String(error?.message ?? error)))
  }, POLL_INTERVAL_MS)

  ctx.effect(
    () => () => {
      clearInterval(timer)
      for (const entry of registered.values()) {
        try {
          entry.dispose()
        } catch {}
      }
      registered.clear()
    },
    'octo-tool-bridge.sync',
  )
}
