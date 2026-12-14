/**
 * OctoAgent agent tool policy for DeepSeek Harness presets.
 *
 * Mounted as a child plugin of one agent preset, it applies the product agent's
 * permission rules as a tool restriction in the preset's scope. Delegated
 * `subagent` runs with `agent_preset` therefore get the same tool visibility as
 * the OctoAgent agent (sixth review R-53).
 *
 * Only whole-tool rules (`pattern: "*"`) are mapped; path/pattern-scoped rules
 * stay enforced by approvals instead (they are not expressible as a tool mask).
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

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config) {
  const rules = Array.isArray(config?.permission) ? config.permission : []
  if (rules.length === 0) return
  const agent = typeof config?.agent === 'string' ? config.agent : 'unknown'

  let dispose
  const install = () => {
    if (dispose) return
    const names = ctx.tools.definitions().map((definition) => definition.name)
    if (names.length === 0) return
    const deny = names.filter((tool) => {
      const entry = ruleFor(rules, tool)
      return entry.scoped !== true && entry.rule?.action === 'deny'
    })
    const globalDeny = rules.some(
      (rule) =>
        rule.permission === '*' && (rule.pattern === undefined || rule.pattern === '*') && rule.action === 'deny',
    )
    if (deny.length === 0 && !globalDeny) return
    const filter = globalDeny
      ? {
          allow: names.filter((tool) => {
            const entry = ruleFor(rules, tool)
            return entry.scoped !== true && entry.rule?.action === 'allow'
          }),
        }
      : { deny }
    if (filter.allow !== undefined && filter.allow.length === 0) {
      log('agent', agent, 'has a global deny but no allowlisted tool; leaving the default set')
      return
    }
    dispose = ctx.tools.restrict(filter)
    log('applied tool policy for', agent, JSON.stringify(filter))
  }

  install()
  // The tool bridge registers its tools asynchronously; retry once shortly
  // after mount if nothing was visible yet.
  const timer = dispose ? undefined : setTimeout(install, 1_000)
  ctx.effect(() => () => {
    if (timer !== undefined) clearTimeout(timer)
    dispose?.()
  })
}
