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

  void (async () => {
    const response = await fetch(base + '/runtime/agent/list', { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`agent bridge list failed (${response.status})`)
    const payload = await response.json()
    const agents = (payload.agents ?? []).filter((agent) => agent.hidden !== true && typeof agent.prompt === 'string' && agent.prompt.length > 0)

    /** @type {Array<() => Promise<void>>} */
    const disposers = []
    for (const [index, agent] of agents.entries()) {
      try {
        const dispose = await ctx.agentPresets.register({
          id: agent.name,
          name: agent.name,
          ...(agent.description ? { description: agent.description } : {}),
          order: index,
          plugins: [{ name: PERSONA_PLUGIN, config: { agent: agent.name, prompt: agent.prompt } }],
        })
        disposers.push(dispose)
        log('registered preset', agent.name)
      } catch (error) {
        log('preset registration failed for', agent.name, String(error?.message ?? error))
      }
    }

    ctx.effect(() => () => {
      for (const dispose of disposers) void dispose().catch(() => {})
    }, 'octo-agent-presets.dispose')

    log('registered', disposers.length, 'of', agents.length, 'OctoAgent agent presets')
  })().catch((error) => log('preset bootstrap failed:', String(error?.message ?? error)))
}
