/**
 * OctoAgent tool bridge for DeepSeek Harness.
 *
 * Registers proxy tools in `ctx.tools` whose execution is forwarded to
 * OctoAgent's tool registry over the loopback tool bridge
 * (`packages/opencode/src/runtime/tool-bridge.ts`). DSH's approval pipeline
 * stays authoritative; the bridge only adapts the transport.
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

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  const base = process.env.OCTO_TOOL_BRIDGE_URL
  const token = process.env.OCTO_TOOL_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_TOOL_BRIDGE_URL / OCTO_TOOL_BRIDGE_TOKEN not set; tool bridge disabled')
    return
  }

  void (async () => {
    try {
      const response = await bridgeRequest(base, token, 'GET', '/runtime/tool/list')
      const payload = await response.json()
      const tools = payload.tools ?? []
      for (const definition of tools) {
        ctx.tools.register({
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
        })
        log('registered tool', definition.name)
      }
      log('registered', tools.length, 'tools')
    } catch (error) {
      log('tool registration failed:', String(error?.message ?? error))
    }
  })()
}
