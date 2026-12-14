import type { Effect } from "effect"

/**
 * Late-bound handle to the application runtime.
 *
 * `Worktree`-backed workspace adapters need the app runtime to run a service,
 * but importing `@/effect/app-runtime` from their module creates a cycle
 * (`app-runtime → control-plane/workspace → adapters → worktree → app-runtime`)
 * that bundlers collapse into an `undefined` layer at module evaluation time.
 * `app-runtime` installs itself here after construction instead, so downstream
 * modules depend only on this tiny leaf module.
 */
export type AppRuntimeRef = {
  /**
   * Runs an effect on the application runtime. `R` stays generic because the
   * runtime provides the whole service union (`AppServices`); call sites use the
   * services they need without this leaf module importing them.
   */
  runPromise<A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A>
}

let current: AppRuntimeRef | undefined

export function setAppRuntime(runtime: AppRuntimeRef) {
  current = runtime
}

export function getAppRuntime(): AppRuntimeRef {
  if (current === undefined) throw new Error("the application runtime has not been initialized")
  return current
}

export * as AppRuntimeRef from "./app-runtime-ref"
