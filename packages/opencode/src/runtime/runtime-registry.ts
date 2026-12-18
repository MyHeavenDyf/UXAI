import path from "node:path"
import { randomUUID } from "node:crypto"
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"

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
  /** Identity of the host that runs the instance (M8-06 / D-M8-03). */
  hostID: string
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
/** Stopped ids are kept for a while, not forever (M8-06). */
const STOPPED_LIMIT = 512
let generations = 0
/** Identity of this host process; `register` may be given the persisted one. */
let processHostID: string = randomUUID()

/**
 * The host identity persisted in the runtime home (M8-06 / D-M8-03): generated
 * once, reused by every later start on this host, never derived from a pid.
 *
 * M10-A-7: the file used to be written in place, so a crash between the
 * truncate and the write left a torn (empty) id and the next start minted a
 * new one, and two hosts starting together on a shared home could each keep a
 * different id. It is now written to a private temporary file and published
 * with `link`, which is atomic and never replaces an id another host already
 * persisted; only a torn file is replaced, with an atomic `rename`.
 */
export function readOrCreateHostID(dshHome: string) {
  const file = path.join(dshHome, "octo-host-id")
  const stored = readHostID(file)
  if (stored !== undefined) return stored
  const hostID = randomUUID()
  mkdirSync(dshHome, { recursive: true })
  const temporary = path.join(dshHome, `octo-host-id.${process.pid}.${randomUUID()}.tmp`)
  writeFileSync(temporary, `${hostID}\n`, { mode: 0o600 })
  try {
    linkSync(temporary, file)
    return hostID
  } catch {
    // Another host published an id first (EEXIST). Its id wins — unless what
    // it left behind is a torn file, which is replaced atomically.
    const raced = readHostID(file)
    if (raced !== undefined) return raced
    renameSync(temporary, file)
    return hostID
  } finally {
    // `link` leaves both names behind; `rename` consumed the temporary one.
    rmSync(temporary, { force: true })
  }
}

/** The persisted host id, or undefined when the file is absent or torn. */
function readHostID(file: string) {
  if (!existsSync(file)) return undefined
  const raw = readFileSync(file, "utf8")
  const stored = raw.trim()
  return stored.length > 0 ? stored : undefined
}

export const RuntimeInstances = {
  /** The host identity later registrations use by default. */
  setHostID(hostID: string) {
    processHostID = hostID
  },

  hostID() {
    return processHostID
  },

  /**
   * Register one runtime process. The id is unique across hosts and restarts
   * (M8-06): a per-process counter used to hand out the same `rt_1` again
   * after every restart, so a persisted attempt could be mistaken for an
   * attempt of a new executor.
   */
  register(input: { directory: string; pid?: number; hostID?: string }) {
    const hostID = input.hostID ?? processHostID
    generations += 1
    const instanceID = `rt_${hostID}_${randomUUID()}`
    instances.set(instanceID, {
      instanceID,
      hostID,
      directory: input.directory,
      ...(input.pid === undefined ? {} : { pid: input.pid }),
      generation: generations,
    })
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
    // An id that old is no longer "known to be stopped": it becomes unknown,
    // and the attempt's lease decides.
    while (stopped.size > STOPPED_LIMIT) stopped.delete(stopped.values().next().value!)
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
