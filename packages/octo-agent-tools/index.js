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

/** OctoAgent permission id → DSH tool name. */
const ALIAS = {
  todo_write: 'todowrite',
  subagent: 'task',
  web_fetch: 'webfetch',
  ask_user_question: 'question',
}

/** How often the agent's rules and MCP scope are re-read from the host bridges. */
const POLL_INTERVAL_MS = 2_000

function log(...parts) {
  process.stderr.write('[octo-agent-tools] ' + parts.join(' ') + '\n')
}

function match(pattern, value) {
  if (typeof pattern !== 'string' || pattern.length === 0) return false
  if (pattern === '*') return true
  if (!pattern.includes('*')) return pattern === value
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`).test(value)
}

/**
 * Whole-tool rules for a tool. A tool with any pattern-scoped rule is left to
 * the approval pipeline (e.g. `task` allows specific subagent types), because a
 * tool mask cannot express per-argument policy.
 */
function ruleFor(rules, tool) {
  const target = ALIAS[tool] ?? tool
  const matching = rules.filter((rule) => match(rule.permission, target) || match(rule.permission, tool))
  if (matching.some((rule) => rule.pattern !== undefined && rule.pattern !== '*')) return { scoped: true }
  return { rule: matching.at(-1) }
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
 * allows everything (`*: allow`), so the binding is judged first and wins.
 *
 * @param {string[]} names every tool name currently registered globally.
 * @param {Array<{permission: string, pattern?: string, action: string}>} rules
 * @param {{servers: Set<string>, known: string[]} | undefined} mcpScope
 */
export function computeDeny(names, rules, mcpScope) {
  const unbound = (tool) => {
    if (mcpScope === undefined) return false
    const server = mcpServerOf(tool, mcpScope.known)
    return server !== undefined && !mcpScope.servers.has(server)
  }
  const mcpDenied = names.filter(unbound)
  const globalDeny = rules.some(
    (rule) => rule.permission === '*' && (rule.pattern === undefined || rule.pattern === '*') && rule.action === 'deny',
  )
  const allowlisted = rules.some(
    (rule) => rule.permission !== '*' && (rule.pattern === undefined || rule.pattern === '*') && rule.action === 'allow',
  )
  // A global deny with no allowlist at all would mask every tool; the product
  // has no such agent, and hiding the whole registry is never the intent. The
  // MCP binding still applies in that case.
  if (globalDeny && !allowlisted) {
    return { deny: mcpDenied, skipped: 'global deny without an allowlist' }
  }
  const ruleDenied = names.filter((tool) => {
    if (unbound(tool)) return false
    const entry = ruleFor(rules, tool)
    if (entry.scoped === true) return false
    if (entry.rule?.action === 'deny') return true
    if (entry.rule?.action === 'allow') return false
    return globalDeny
  })
  return { deny: [...new Set([...mcpDenied, ...ruleDenied])] }
}

async function readJson(url, token) {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error(`${url} failed (${response.status})`)
  return response.json()
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config) {
  const agent = typeof config?.agent === 'string' ? config.agent : 'unknown'
  // The preset's registration-time rules are only a bootstrap value: every
  // refresh below replaces them with what the host currently reports.
  let rules = Array.isArray(config?.permission) ? config.permission : []
  /** @type {{servers: Set<string>, known: string[]} | undefined} */
  let mcpScope
  let dispose
  let applied = ''
  let stopped = false

  const globalNames = () => {
    const tools = ctx.tools
    // 0.3 replaced `definitions()` with `getAll(scope?)`; both answer the
    // global view when called without a scope.
    const all = typeof tools.getAll === 'function' ? tools.getAll() : tools.definitions()
    return all.map((definition) => definition.name)
  }

  const install = () => {
    if (stopped) return
    const names = globalNames()
    if (names.length === 0) return
    const mask = computeDeny(names, rules, mcpScope)
    if (mask.skipped !== undefined) log('agent', agent, 'permission mask skipped:', mask.skipped)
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
      const base = process.env.OCTO_AGENT_BRIDGE_URL
      const token = process.env.OCTO_AGENT_BRIDGE_TOKEN
      if (base && token) {
        const payload = await readJson(base + '/runtime/agent/list', token)
        const found = (payload.agents ?? []).find((item) => item.name === agent)
        if (found && Array.isArray(found.permission)) rules = found.permission
      }
    } catch (error) {
      log('agent', agent, 'rules refresh failed:', String(error?.message ?? error))
    }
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
    install()
  }

  install()
  void refresh().catch((error) => log('agent', agent, 'initial refresh failed:', String(error?.message ?? error)))
  // A tool registered after the mask was computed (the tool bridge re-syncs its
  // list, an MCP server finishes connecting) must be judged too.
  const off = ctx.on(
    'tools/change',
    () => {
      void refresh().catch((error) => log('agent', agent, 'refresh failed:', String(error?.message ?? error)))
    },
    // The registry notifies every scope about a global contribution, and this
    // listener must not be filtered out by its own preset scope.
    { global: true },
  )
  const timer = setInterval(() => {
    void refresh().catch((error) => log('agent', agent, 'refresh failed:', String(error?.message ?? error)))
  }, POLL_INTERVAL_MS)

  ctx.effect(() => () => {
    stopped = true
    clearInterval(timer)
    off?.()
    dispose?.()
    dispose = undefined
  }, 'octo-agent-tools.policy')
}
