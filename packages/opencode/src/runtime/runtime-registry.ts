import path from "node:path"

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
/**
 * DSH session → the instance that really serves its turns (M7-2).
 *
 * A workspace can run several runtimes at once (one per provider/model route),
 * so "the runtime of this directory" is ambiguous. `service.ts` records the
 * binding on every turn; a claim resolves the executor through it instead of
 * guessing from the directory.
 */
const sessionInstances = new Map<string, string>()
/**
 * Instances this process stopped. A claim recorded one of them as its executor,
 * so liveness must not fall back to a pid that may since have been reused
 * (M7-2).
 */
const stopped = new Set<string>()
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
    stopped.add(instanceID)
    RuntimeInstances.forgetInstance(instanceID)
  },

  get(instanceID: string) {
    return instances.get(instanceID)
  },

  /** Whether this process stopped the instance (it is gone, not merely unknown). */
  isStopped(instanceID: string) {
    return stopped.has(instanceID)
  },

  /** Record which instance serves a DSH session's turns. */
  bindSession(dshSessionID: string, instanceID: string) {
    if (!instances.has(instanceID)) return
    sessionInstances.set(dshSessionID, instanceID)
  },

  forgetSession(dshSessionID: string) {
    sessionInstances.delete(dshSessionID)
  },

  /** Drop every session binding of one instance (it exited or was reclaimed). */
  forgetInstance(instanceID: string) {
    for (const [sessionID, bound] of sessionInstances) if (bound === instanceID) sessionInstances.delete(sessionID)
  },

  /** The live instance serving one DSH session, if this process knows it. */
  forSession(dshSessionID: string) {
    const instanceID = sessionInstances.get(dshSessionID)
    return instanceID === undefined ? undefined : instances.get(instanceID)
  },

  /** The live instance serving a workspace, if any. */
  forDirectory(directory: string) {
    const resolved = path.resolve(directory)
    return [...instances.values()].find((instance) => path.resolve(instance.directory) === resolved)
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
