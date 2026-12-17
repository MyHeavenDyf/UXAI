/**
 * OctoAgent durable task-plan tools for DeepSeek Harness (phase 7.13).
 *
 * DSH's subagent delegation needs a live parent Agent, so a plan step cannot be
 * delegated from outside a turn. Instead of forcing an out-of-turn executor,
 * these tools make the plan itself model-driven: a DSH agent creates a durable
 * plan, delegates each claimed step with the ordinary `subagent` tool (using
 * `agent_preset` for OctoAgent agents), and records the outcome through
 * `octo_plan_complete` / `octo_plan_fail`.
 *
 * The plan state lives in OctoAgent's database behind the loopback task bridge,
 * so the claim's compare-and-set still guarantees a step never runs twice, and
 * an interrupted side-effect step stays blocked until it is forced.
 *
 * DEPRECATED (M9-41): this plugin is staged but never mounted and never
 * receives `OCTO_TASK_BRIDGE_URL` / `OCTO_TASK_BRIDGE_TOKEN`, so `apply()` only
 * logs "plan tools disabled". The production plan tools are the host tool
 * bridge's `octo_plan_*` (`src/runtime/plan-tools.ts`), which authenticates the
 * caller from the host tool context instead of a token handed to the model.
 * Keep the tool list in sync only until the staging entry
 * (`packages/desktop/scripts/stage-runtime-resources.ts`, `script/build-node.ts`)
 * is removed together with this package.
 *
 * Environment: `OCTO_TASK_BRIDGE_URL` / `OCTO_TASK_BRIDGE_TOKEN`.
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-task-bridge-plugin
 */

export const name = 'octo-task-bridge'
export const inject = ['tools']

function log(...parts) {
  process.stderr.write('[octo-task-bridge] ' + parts.join(' ') + '\n')
}

async function bridgeRequest(base, token, method, route, body, signal) {
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
  })
  const text = await response.text()
  const parsed = text.length > 0 ? JSON.parse(text) : null
  if (!response.ok) {
    throw new Error(`task bridge ${method} ${route} failed (${response.status}): ${(parsed?.error?.message ?? text).slice(0, 300)}`)
  }
  return parsed
}

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

const stepSchema = object(
  {
    id: { type: 'string', description: 'Unique step id inside the plan.' },
    title: { type: 'string' },
    prompt: { type: 'string', description: 'Self-contained task for the delegated agent.' },
    agent: { type: 'string', description: 'OctoAgent agent preset to delegate to (e.g. octo_code).' },
    dependsOn: { type: 'array', items: { type: 'string' }, description: 'Step ids that must succeed first.' },
    sideEffect: { type: 'boolean', description: 'True when the step changes the outside world; it is never re-run automatically after an interruption.' },
    verify: { type: 'boolean', description: 'Require an independent verification verdict before the step counts as accepted. Defaults to true; side-effect steps cannot set false.' },
    maxAttempts: { type: 'number', description: 'Total attempts including the first; defaults to 1.' },
  },
  ['id', 'title'],
)

/** @type {Array<{ name: string, description: string, parameters: unknown, route: string, method: 'GET' | 'POST' }>} */
const TOOLS = [
  {
    name: 'octo_plan_create',
    description:
      'Create a durable multi-step plan that survives runtime restarts. Use it for long-running work, then execute each step by claiming it, delegating it with the subagent tool, and recording the outcome.',
    parameters: object({ title: { type: 'string' }, steps: { type: 'array', items: stepSchema } }, ['title', 'steps']),
    route: '/runtime/task/plan/create',
    method: 'POST',
  },
  {
    name: 'octo_plan_status',
    description: 'Read a plan: every step with its status, attempts, checkpoints and the plan acceptance state.',
    parameters: object({ planId: { type: 'string' } }, ['planId']),
    route: '/runtime/task/plan/status',
    method: 'GET',
  },
  {
    name: 'octo_plan_ready',
    description: 'List the steps that can be claimed now (dependencies satisfied).',
    parameters: object({ planId: { type: 'string' } }, ['planId']),
    route: '/runtime/task/plan/ready',
    method: 'GET',
  },
  {
    name: 'octo_plan_claim',
    description:
      'Claim one step before executing it. Claiming is a compare-and-set: a second claim of the same step fails, so a step never runs twice. An interrupted side-effect step stays blocked until the product confirms it; there is no way to force it from here. The returned fence must be passed to octo_plan_complete/octo_plan_fail, so a completion from a superseded attempt is rejected.',
    parameters: object({ planId: { type: 'string' }, stepId: { type: 'string' } }, ['planId', 'stepId']),
    route: '/runtime/task/plan/claim',
    method: 'POST',
  },
  {
    name: 'octo_plan_complete',
    description:
      'Record a claimed step as succeeded. Pass the fence from octo_plan_claim and an explicit verification verdict when the step requires verification (all side-effect steps do by default). Side-effect steps also require trusted host execution evidence: the runtime records it automatically when the step tool actually runs, so the verdict must match what executed (command/exit code).',
    parameters: object(
      {
        planId: { type: 'string' },
        stepId: { type: 'string' },
        result: { type: 'object' },
        verification: object(
          {
            passed: { type: 'boolean' },
            kind: { type: 'string', enum: ['command', 'test', 'manual', 'external'] },
            command: { type: 'string', description: 'Command/test used as evidence.' },
            exitCode: { type: 'number', description: 'Exit code; 0 is required for command/test evidence.' },
            detail: { type: 'string' },
            evidence: { type: 'string', description: 'Path/URL/id of independent evidence.' },
            evidenceId: {
              type: 'string',
              description:
                'Optional trusted evidence id. The runtime binds the latest execution evidence for the step/fence automatically; pass the id only when you need to reference a specific execution.',
            },
          },
          ['passed'],
        ),
        fence: { type: 'number', description: 'The fence returned by octo_plan_claim. Required after a claim.' },
      },
      ['planId', 'stepId', 'fence'],
    ),
    route: '/runtime/task/plan/complete',
    method: 'POST',
  },
  {
    name: 'octo_plan_fail',
    description: 'Record a failure. The step is requeued for repair while attempts remain, otherwise it fails terminally.',
    parameters: object(
      { planId: { type: 'string' }, stepId: { type: 'string' }, error: { type: 'string' }, fence: { type: 'number' } },
      ['planId', 'stepId', 'error', 'fence'],
    ),
    route: '/runtime/task/plan/fail',
    method: 'POST',
  },
  {
    name: 'octo_plan_checkpoint',
    description: 'Persist progress of a running step so a resumed run can continue from it.',
    parameters: object({ planId: { type: 'string' }, stepId: { type: 'string' }, data: {} }, ['planId', 'stepId']),
    route: '/runtime/task/plan/checkpoint',
    method: 'POST',
  },
  {
    name: 'octo_plan_milestone',
    description: 'Record a plan-level milestone.',
    parameters: object({ planId: { type: 'string' }, name: { type: 'string' }, data: { type: 'object' } }, ['planId', 'name']),
    route: '/runtime/task/plan/milestone',
    method: 'POST',
  },
  {
    name: 'octo_plan_cancel',
    description: 'Cancel every queued and running step of a plan.',
    parameters: object({ planId: { type: 'string' } }, ['planId']),
    route: '/runtime/task/plan/cancel',
    method: 'POST',
  },
]

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  const base = process.env.OCTO_TASK_BRIDGE_URL
  const token = process.env.OCTO_TASK_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_TASK_BRIDGE_URL / OCTO_TASK_BRIDGE_TOKEN not set; plan tools disabled')
    return
  }

  for (const definition of TOOLS) {
    ctx.tools.register({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value ?? null) }],
      },
      async execute(args, exec) {
        if (definition.method === 'GET') {
          const query = new URLSearchParams()
          for (const [key, value] of Object.entries(args ?? {})) {
            if (value !== undefined && value !== null) query.set(key, String(value))
          }
          return bridgeRequest(base, token, 'GET', `${definition.route}?${query.toString()}`, undefined, exec?.signal)
        }
        const sessionId = exec?.agent?.session?.id ?? exec?.sessionId
        return bridgeRequest(
          base,
          token,
          'POST',
          definition.route,
          { ...(args ?? {}), ...(sessionId === undefined ? {} : { sessionId }) },
          exec?.signal,
        )
      },
    })
    log('registered tool', definition.name)
  }
}
