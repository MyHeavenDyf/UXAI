/**
 * OctoAgent agent persona for DeepSeek Harness agent presets (phase 7).
 *
 * Mounted as a child plugin of one agent preset, it installs the OctoAgent
 * agent's own prompt as the complete system prompt of every agent that selects
 * the preset. DSH has no other complete section in the sdk profile, so the
 * preset's persona replaces the default harness persona — the same semantics
 * OctoAgent's in-tree agents have.
 *
 * Config: `{ agent: string, prompt: string }`.
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-agent-persona-plugin
 */

export const name = 'octo-agent-persona'
export const inject = ['systemPrompt']

function log(...parts) {
  process.stderr.write('[octo-agent-persona] ' + parts.join(' ') + '\n')
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config) {
  const agent = typeof config?.agent === 'string' ? config.agent : 'unknown'
  const prompt = typeof config?.prompt === 'string' ? config.prompt : ''
  if (prompt.length === 0) {
    log('no prompt for agent', agent, '; preset keeps the harness persona')
    return
  }
  ctx.systemPrompt.section({
    name: `octo-agent-persona:${agent}`,
    order: 1000,
    text: prompt,
    // OctoAgent prompts contain literal braces and `{{...}}`-like fragments;
    // interpolation would corrupt them.
    interpolate: false,
    complete: true,
  })
  log('installed persona for', agent, `(${prompt.length} chars)`)
}
