/**
 * OctoAgent agent presets for DeepSeek Harness (phase 7).
 *
 * Reads OctoAgent's agent catalog over the loopback agent bridge and registers
 * one DSH agent preset per OctoAgent agent. The preset's only child plugin is
 * `octo-agent-persona`, which installs that agent's prompt as the child's
 * complete system prompt, so `subagent` delegations with `agent_preset` run
 * with OctoAgent's agents instead of the bare harness persona.
 *
 * Hidden agents and agents without a prompt are skipped: they are not
 * delegation targets in OctoAgent either.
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
const POLL_INTERVAL_MS = 30_000

function log(...parts) {
  process.stderr.write('[octo-agent-presets] ' + parts.join(' ') + '\n')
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

  const sync = async () => {
    const response = await fetch(base + '/runtime/agent/list', { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`agent bridge list failed (${response.status})`)
    const payload = await response.json()
    const agents = (payload.agents ?? []).filter((agent) => agent.hidden !== true && typeof agent.prompt === 'string' && agent.prompt.length > 0)
    catalog = agents.map((agent) => agent.name)
    const drift = ctx.get('octoAgentPresets')?.drift()
    if (drift && drift.missing.length > 0) {
      log('agents missing from the delegation allowlist (restart the runtime to pick them up):', drift.missing.join(', '))
    }

    for (const [index, agent] of agents.entries()) {
      if (ctx.agentPresets && (await ctx.agentPresets.list()).some((preset) => preset.id === agent.name)) continue
      try {
        await ctx.agentPresets.register({
          id: agent.name,
          name: agent.name,
          ...(agent.description ? { description: agent.description } : {}),
          order: index,
          plugins: [
            { name: PERSONA_PLUGIN, config: { agent: agent.name, prompt: agent.prompt } },
            // Tool visibility follows the OctoAgent agent's whole-tool deny/allow
            // rules (path-scoped rules stay in the approval pipeline).
            ...(Array.isArray(agent.permission) && agent.permission.length > 0
              ? [{ name: TOOLS_PLUGIN, config: { agent: agent.name, permission: agent.permission } }]
              : []),
          ],
        })
        log('registered preset', agent.name)
      } catch (error) {
        log('preset registration failed for', agent.name, String(error?.message ?? error))
      }
    }
  }

  void sync().catch((error) => log('preset bootstrap failed:', String(error?.message ?? error)))
  const timer = setInterval(() => {
    void sync().catch((error) => log('preset sync failed:', String(error?.message ?? error)))
  }, POLL_INTERVAL_MS)
  ctx.effect(() => () => clearInterval(timer), 'octo-agent-presets.poll')
}
