/**
 * Which DSH runtime instance serves a workspace (M3 / B04).
 *
 * A claim has to know the process that really executes the step: the host pid
 * stays alive when the DSH child is killed, so liveness cannot be read from the
 * host. `service.ts` registers its runtimes here and `TaskPlan.claim` resolves
 * the executor for a plan's workspace.
 *
 * Kept in its own module so `task-plan.ts` and `plan-tools.ts` can read it
 * without importing `service.ts` (which imports them).
 */
export type RuntimeInstance = {
  instanceID: string
  directory: string
  /** Pid of the DSH child process; undefined until the runtime reports one. */
  pid?: number
  /** Monotonic generation, so a restarted runtime is a different executor. */
  generation: number
}

const instances = new Map<string, RuntimeInstance>()
let generations = 0

export const RuntimeInstances = {
  register(input: { directory: string; pid?: number }) {
    const instanceID = `rt_${++generations}`
    instances.set(instanceID, { instanceID, directory: input.directory, ...(input.pid === undefined ? {} : { pid: input.pid }), generation: generations })
    return instanceID
  },

  update(instanceID: string, patch: { pid?: number }) {
    const current = instances.get(instanceID)
    if (!current) return
    instances.set(instanceID, { ...current, ...patch })
  },

  unregister(instanceID: string) {
    instances.delete(instanceID)
  },

  /** The live instance serving a workspace, if any. */
  forDirectory(directory: string) {
    const resolved = directory
    return [...instances.values()].find((instance) => instance.directory === resolved)
  },

  list() {
    return [...instances.values()]
  },
}

/**
 * The DSH turn/step a session is in right now (M2).
 *
 * `TaskPlan.claim` records it so a later tool call can be tied to the attempt
 * that started it even when the session holds several claims at once; without
 * it the evidence binding would have to refuse an ambiguous call.
 */
const turns = new Map<string, { turn: number; step: number }>()

export const RuntimeTurns = {
  set(dshSessionID: string, turn: number, step: number) {
    turns.set(dshSessionID, { turn, step })
  },
  get(dshSessionID: string) {
    return turns.get(dshSessionID)
  },
  clear(dshSessionID: string) {
    turns.delete(dshSessionID)
  },
}

export * as RuntimeInstanceRegistry from "./runtime-registry"
