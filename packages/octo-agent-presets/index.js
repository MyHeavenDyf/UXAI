/**
 * OctoAgent agent presets for DeepSeek Harness (phase 7).
 *
 * Reads OctoAgent's agent catalog over the loopback agent bridge and registers
 * one DSH agent preset per OctoAgent agent. The preset's only child plugins are
 * `octo-agent-persona`, which installs that agent's prompt as the child's
 * complete system prompt, and `octo-agent-tools`, which applies the agent's tool
 * and MCP policy in the preset's scope — so `subagent` delegations with
 * `agent_preset` run with OctoAgent's agents instead of the bare harness persona.
 *
 * Hidden agents and agents without a prompt are skipped: they are not
 * delegation targets in OctoAgent either.
 *
 * M10-A-5: the catalog is re-read on a short poll and the preset composition
 * follows it. A preset whose agent changed prompt or description is
 * re-registered, and a preset whose agent disappeared is unregistered. The tool
 * and MCP mask itself is never snapshotted here: `octo-agent-tools` resolves it
 * live in its own scope, so a permission change takes effect without a new
 * preset generation.
 *
 * Environment: `OCTO_AGENT_BRIDGE_URL` / `OCTO_AGENT_BRIDGE_TOKEN`.
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-agent-presets-plugin
 */

export const name = 'octo-agent-presets'
export const inject = ['agentPresets']

const PERSONA_PLUGIN = '@octo-agent-ai/dsh-agent-persona-plugin'
const TOOLS_PLUGIN = '@octo-agent-ai/dsh-agent-tools-plugin'
/** A permission or MCP change must not wait half a minute to be noticed. */
const POLL_INTERVAL_MS = 5_000

function log(...parts) {
  process.stderr.write('[octo-agent-presets] ' + parts.join(' ') + '\n')
}

/**
 * The composition one agent's preset carries; a change re-registers the preset.
 *
 * The display order is deliberately **not** part of it: inserting one agent
 * shifts every later index, and re-registering every preset to refresh a
 * cosmetic order would retire the generations live sessions are joined to. The
 * order of an unchanged agent therefore drifts until its prompt changes or the
 * runtime restarts.
 */
function signatureOf(agent) {
  return JSON.stringify({
    name: agent.name,
    description: agent.description ?? null,
    prompt: agent.prompt ?? null,
  })
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  const base = process.env.OCTO_AGENT_BRIDGE_URL
  const token = process.env.OCTO_AGENT_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_AGENT_BRIDGE_URL / OCTO_AGENT_BRIDGE_TOKEN not set; agent presets disabled')
    return
  }

  // The delegation tool's `agent_preset` enum is fixed at profile materialization
  // time, so a newly added OctoAgent agent is registered as a preset but is not
  // selectable until the profile is re-materialized (a runtime restart).
  const allowlist = (process.env.OCTO_AGENT_PRESET_ALLOWLIST ?? '').split(',').filter(Boolean)
  let catalog = []

  ctx.provide('octoAgentPresets', {
    drift: () => ({
      allowlist,
      catalog,
      missing: catalog.filter((name) => !allowlist.includes(name)),
      stale: allowlist.filter((name) => !catalog.includes(name)),
    }),
  })

  /** @type {Map<string, { dispose: () => void | Promise<void>, signature: string }>} */
  const registered = new Map()
  let syncing = false

  const sync = async () => {
    if (syncing) return
    syncing = true
    try {
      const response = await fetch(base + '/runtime/agent/list', { headers: { authorization: `Bearer ${token}` } })
      if (!response.ok) throw new Error(`agent bridge list failed (${response.status})`)
      const payload = await response.json()
      const agents = (payload.agents ?? []).filter(
        (agent) => agent.hidden !== true && typeof agent.prompt === 'string' && agent.prompt.length > 0,
      )
      catalog = agents.map((agent) => agent.name)
      const drift = ctx.get('octoAgentPresets')?.drift()
      if (drift && drift.missing.length > 0) {
        log('agents missing from the delegation allowlist (restart the runtime to pick them up):', drift.missing.join(', '))
      }

      const wanted = new Set()
      for (const [index, agent] of agents.entries()) {
        wanted.add(agent.name)
        const signature = signatureOf(agent)
        const current = registered.get(agent.name)
        if (current && current.signature === signature) continue
        // An agent that already exists under a stale composition is replaced:
        // DSH retires the old generation and keeps the sessions that joined it.
        if (current) {
          try {
            await current.dispose()
          } catch (error) {
            log('preset unregister failed for', agent.name, String(error?.message ?? error))
          }
          registered.delete(agent.name)
        } else if (ctx.agentPresets && (await ctx.agentPresets.list()).some((preset) => preset.id === agent.name)) {
          // Registered by an earlier process generation (or by another plugin);
          // it cannot be replaced from here, so leave it alone.
          continue
        }
        try {
          const dispose = await ctx.agentPresets.register({
            id: agent.name,
            name: agent.name,
            ...(agent.description ? { description: agent.description } : {}),
            order: index,
            plugins: [
              { name: PERSONA_PLUGIN, config: { agent: agent.name, prompt: agent.prompt } },
              // The tool and MCP mask is resolved live by the child plugin; the
              // rules below are only its bootstrap value (M10-A-5).
              {
                name: TOOLS_PLUGIN,
                config: {
                  agent: agent.name,
                  ...(Array.isArray(agent.permission) && agent.permission.length > 0 ? { permission: agent.permission } : {}),
                },
              },
            ],
          })
          registered.set(agent.name, { dispose, signature })
          log('registered preset', agent.name, current ? '(re-registered)' : '')
        } catch (error) {
          log('preset registration failed for', agent.name, String(error?.message ?? error))
        }
      }
      // An agent that is gone must not stay selectable as a delegation target.
      for (const [name, entry] of registered) {
        if (wanted.has(name)) continue
        try {
          await entry.dispose()
          log('unregistered preset', name, '(no longer in the catalog)')
        } catch (error) {
          log('preset unregister failed for', name, String(error?.message ?? error))
        }
        registered.delete(name)
      }
    } finally {
      syncing = false
    }
  }

  void sync().catch((error) => log('preset bootstrap failed:', String(error?.message ?? error)))
  const timer = setInterval(() => {
    void sync().catch((error) => log('preset sync failed:', String(error?.message ?? error)))
  }, POLL_INTERVAL_MS)
  ctx.effect(
    () => () => {
      clearInterval(timer)
      for (const entry of registered.values()) {
        try {
          void entry.dispose()
        } catch {}
      }
      registered.clear()
    },
    'octo-agent-presets.poll',
  )
}
