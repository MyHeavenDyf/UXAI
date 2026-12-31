import { AppRuntime } from "@/effect/app-runtime"
import { type InstanceContext } from "./instance-context"
import { InstanceStore, type LoadInput } from "./instance-store"

// Bridge for Promise/ALS callers that cannot yet yield InstanceStore.Service.
// Delete this module once those callers are migrated to Effect boundaries that
// provide InstanceStore directly.

export const load = (input: LoadInput) => AppRuntime.runPromise(InstanceStore.Service.use((store) => store.load(input)))
export const disposeInstance = (ctx: InstanceContext, reason = "instance-runtime") =>
  AppRuntime.runPromise(InstanceStore.Service.use((store) => store.dispose(ctx, reason)))
export const disposeAllInstances = (reason = "instance-runtime") =>
  AppRuntime.runPromise(InstanceStore.Service.use((store) => store.disposeAll(reason)))
export const reloadInstance = (input: LoadInput, reason = "instance-runtime") =>
  AppRuntime.runPromise(InstanceStore.Service.use((store) => store.reload(input, reason)))

export * as InstanceRuntime from "./instance-runtime"
