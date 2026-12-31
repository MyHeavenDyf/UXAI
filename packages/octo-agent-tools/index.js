/**
 * OctoAgent agent tool policy for DeepSeek Harness presets.
 *
 * Mounted as a child plugin of one agent preset, it applies the product agent's
 * permission rules **and** its MCP server bindings as a tool restriction in the
 * preset's scope. Delegated `subagent` runs with `agent_preset` therefore get the
 * same tool visibility as the OctoAgent agent (sixth review R-53), and the same
 * MCP server scope the host computes for a session (M10-A-2).
 *
 * Only whole-tool rules (`pattern: "*"`) are mapped; path/pattern-scoped rules
 * stay enforced by approvals instead (they are not expressible as a tool mask).
 *
 * M10-A-5: the mask is **resolved live**, never from a startup snapshot. Both
 * the agent's permission rules and its MCP scope are re-read from the host
 * bridges, on every `tools/change` (a tool registered or unregistered anywhere
 * in the runtime) and on a short poll, and the restriction is replaced when the
 * computed mask changes. A restriction that appears after a step already
 * resolved its tool set still hides the tool from that step, because DSH
 * re-derives the visible set on every lookup.
 *
 * M10-C-5: the permission part of the mask is **not judged here**. The DSH ↔
 * product tool-name alias table and the deny decision live in the host
 * (`src/runtime/permission-alias.ts`); this plugin asks the host for the mask
 * over the loopback tool bridge (`POST /runtime/tool/permission-mask`) and
 * forwards it. Judging on both sides used to disagree: the host denied when any
 * name of an alias pair evaluated to `deny`, while this plugin took a single
 * last-wins pass over both names, so `[{webfetch: deny}, {web_fetch: allow}]`
 * was refused by the host and still exposed here.
 *
 * The mask is expressed as `deny` only: DSH 0.2.2 validates every name in both
 * `allow` and `deny` against the caller scope's inherited names, while 0.3
 * validates `allow` only and rejects scope-local names there. Denying names read
 * from the live global view is therefore correct on both, and it never names a
 * scope-local tool.
 *
 * @module @octo-agent-ai/dsh-agent-tools-plugin
 */

export const name = 'octo-agent-tools'
export const inject = ['tools']

/** How often the agent's rules and MCP scope are re-read from the host bridges. */
const POLL_INTERVAL_MS = 2_000

function log(...parts) {
  process.stderr.write('[octo-agent-tools] ' + parts.join(' ') + '\n')
}

/**
 * The MCP server that owns one model-facing tool name.
 *
 * `dsh-mcp-client` publishes `mcp__<serverName>__<rawName>` (normalized and
 * hash-suffixed when the raw name breaks the function-name contract), so the
 * owner is the **longest** known server name that prefixes the tool — a server
 * name may itself contain `__`.
 *
 * @returns the owning server name, or undefined when no known server claims it.
 */
export function mcpServerOf(toolName, known) {
  if (!toolName.startsWith('mcp__')) return undefined
  let owner
  for (const server of known) {
    if (typeof server !== 'string' || server.length === 0) continue
    if (!toolName.startsWith(`mcp__${server}__`)) continue
    if (owner === undefined || server.length > owner.length) owner = server
  }
  return owner
}

/**
 * The mask one preset's scope should carry, as a deny list over the live
 * global tool names.
 *
 * The MCP binding and the permission rules are independent: an agent that does
 * not bind a server must not see that server's tools even when its ruleset
 * allows everything (`*: allow`), so the binding is judged here and the
 * host-computed permission mask is forwarded unchanged.
 *
 * @param {string[]} names every tool name currently registered globally.
 * @param {string[]} ruleDeny the names the host denied for this agent
 *   (`POST /runtime/tool/permission-mask`; alias judgement included).
 * @param {{servers: Set<string>, known: string[]} | undefined} mcpScope
 */
export function computeDeny(names, ruleDeny, mcpScope) {
  const unbound = (tool) => {
    if (mcpScope === undefined) return false
    const server = mcpServerOf(tool, mcpScope.known)
    return server !== undefined && !mcpScope.servers.has(server)
  }
  const mcpDenied = names.filter(unbound)
  // Names the host denied that no longer exist globally are dropped by the
  // intersection; a name the host did not judge is never masked here.
  const ruleDenied = ruleDeny.filter((tool) => names.includes(tool))
  return { deny: [...new Set([...mcpDenied, ...ruleDenied])] }
}

async function readJson(url, token, body) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error(`${url} failed (${response.status})`)
  return response.json()
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config) {
  const agent = typeof config?.agent === 'string' ? config.agent : 'unknown'
  // The host's verdict for this agent; `undefined` until the first successful
  // answer, after which a failed refresh keeps the last one (never an empty
  // mask — the host stays authoritative at execution time either way).
  let ruleDeny
  /** @type {{servers: Set<string>, known: string[]} | undefined} */
  let mcpScope
  let dispose
  let applied = ''
  let stopped = false
  // Coalesce bursts from global registration across all presets. A change
  // during either request schedules one fresh read after the current mask.
  let refreshing = false
  let pending = false
  const schedule = async () => {
    if (stopped) return
    pending = true
    if (refreshing) return
    refreshing = true
    try {
      while (pending && !stopped) {
        pending = false
        await refresh()
      }
    } finally {
      refreshing = false
    }
  }

  const globalNames = () => {
    const tools = ctx.tools
    // 0.3 replaced `definitions()` with `getAll(scope?)`; both answer the
    // global view when called without a scope.
    const all = typeof tools.getAll === 'function' ? tools.getAll() : tools.definitions()
    return all.map((definition) => definition.name)
  }

  const install = async () => {
    if (stopped) return
    const names = globalNames()
    if (names.length === 0) return
    try {
      const base = process.env.OCTO_TOOL_BRIDGE_URL
      const token = process.env.OCTO_TOOL_BRIDGE_TOKEN
      if (base && token) {
        const payload = await readJson(base + '/runtime/tool/permission-mask', token, { agent, names })
        if (Array.isArray(payload.deny)) ruleDeny = payload.deny
        if (typeof payload.skipped === 'string') log('agent', agent, 'permission mask skipped:', payload.skipped)
      } else {
        log('agent', agent, 'has no tool bridge; the host permission mask cannot be fetched')
      }
    } catch (error) {
      log('agent', agent, 'permission mask refresh failed:', String(error?.message ?? error))
    }
    if (stopped) return
    const mask = computeDeny(names, ruleDeny ?? [], mcpScope)
    const signature = JSON.stringify(mask.deny)
    if (signature === applied) return
    // Replacing the restriction rather than stacking keeps repeated refreshes
    // from intersecting into an ever narrower mask.
    dispose?.()
    dispose = undefined
    applied = signature
    if (mask.deny.length === 0) return
    try {
      dispose = ctx.tools.restrict({ deny: mask.deny })
      log('applied tool policy for', agent, JSON.stringify({ deny: mask.deny }))
    } catch (error) {
      applied = ''
      log('tool policy for', agent, 'was refused:', String(error?.message ?? error))
    }
  }

  const refresh = async () => {
    if (stopped) return
    try {
      const base = process.env.OCTO_MCP_BRIDGE_URL
      const token = process.env.OCTO_MCP_BRIDGE_TOKEN
      if (base && token) {
        const payload = await readJson(base + '/runtime/mcp/agent-scope?agent=' + encodeURIComponent(agent), token)
        if (Array.isArray(payload.known)) {
          mcpScope = { servers: new Set(payload.servers ?? []), known: payload.known }
        }
      }
    } catch (error) {
      log('agent', agent, 'mcp scope refresh failed:', String(error?.message ?? error))
    }
    await initial
    await install()
  }

  // Fetch the initial permission mask immediately, even if MCP is slow.
  const initial = install().catch((error) => log('agent', agent, 'install failed:', String(error?.message ?? error)))
  const requestRefresh = () => {
    void schedule().catch((error) => log('agent', agent, 'refresh failed:', String(error?.message ?? error)))
  }
  requestRefresh()
  // A tool registered after the mask was computed (the tool bridge re-syncs its
  // list, an MCP server finishes connecting) must be judged too.
  const off = ctx.on(
    'tools/change',
    requestRefresh,
    // The registry notifies every scope about a global contribution, and this
    // listener must not be filtered out by its own preset scope.
    { global: true },
  )
  const timer = setInterval(requestRefresh, POLL_INTERVAL_MS)

  ctx.effect(() => () => {
    stopped = true
    clearInterval(timer)
    off?.()
    dispose?.()
    dispose = undefined
  }, 'octo-agent-tools.policy')
}
