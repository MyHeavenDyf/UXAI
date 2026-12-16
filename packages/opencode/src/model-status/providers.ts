import { Effect } from "effect"
import { Provider } from "@/provider/provider"
import { Instance, type InstanceContext } from "@/project/instance"
import { InstanceState } from "@/effect/instance-state"
import { registerDisposer } from "@/effect/instance-registry"
import { Bus } from "@/bus"
import { ModelKey } from "./key"
import { ModelStatus } from "./manager"
import { ModelStatusHealth, type ProbeTarget } from "./health"
import type { FetchLike } from "./probe"

/** Same "connected" rule as `GET /provider` (routes/instance/provider.ts). */
export function isConnected(info: Provider.Info): boolean {
  return (
    info.source === "remote" ||
    Boolean(info.key) ||
    info.source === "env" ||
    info.source === "api" ||
    Boolean((info.options as Record<string, unknown> | undefined)?.["apiKey"])
  )
}

/**
 * One probe target per model, with the endpoint resolved by the provider layer
 * (`probeEndpoint`) so probes use exactly the URL / headers / fetch / dispatcher
 * a real call would use — including per-model `api.url` overrides.
 */
export const listTargetsWith = (provider: Provider.Interface) =>
  Effect.gen(function* () {
    const all = yield* provider.list()
    const targets: ProbeTarget[] = []
    for (const info of Object.values(all)) {
      if (!isConnected(info)) continue
      for (const model of Object.values(info.models)) {
        const endpoint = yield* provider.probeEndpoint(model)
        targets.push({
          providerID: info.id,
          modelID: model.id,
          apiModelID: model.api.id,
          modelKey: ModelKey.make(info.id, model.id),
          npm: model.api.npm,
          endpoint: endpoint
            ? {
                url: endpoint.url,
                headers: endpoint.headers,
                fetchImpl: endpoint.fetchImpl as FetchLike | undefined,
                dispatcher: endpoint.dispatcher,
              }
            : undefined,
          requiresApiKey: endpoint?.requiresApiKey ?? false,
          hasApiKey: endpoint?.hasApiKey ?? false,
        })
      }
    }
    return targets
  })

const unsubscribers = new Map<string, () => void>()
let disposerRegistered = false

function subscribeProviderUpdated(ctx: InstanceContext, checker: ModelStatusHealth.HealthChecker): void {
  if (unsubscribers.has(ctx.directory)) return
  const off = Instance.restore(ctx, () =>
    Bus.subscribe(Provider.Event.Updated, () => {
      // provider 配置/目录变化:丢弃旧探测结论并重新探测
      ModelStatus.invalidateHealth(ctx)
      checker.invalidate()
    }),
  )
  unsubscribers.set(ctx.directory, off)
  if (disposerRegistered) return
  disposerRegistered = true
  registerDisposer(async (directory) => {
    const unsubscribe = unsubscribers.get(directory)
    if (!unsubscribe) return
    unsubscribers.delete(directory)
    unsubscribe()
  })
}

/**
 * Register every connected model with the status manager and make sure a
 * health checker exists for this instance. Safe to call on every request.
 */
export const syncWith = (provider: Provider.Interface) =>
  Effect.gen(function* () {
    const ctx: InstanceContext = yield* InstanceState.context
    if (!ModelStatus.enabled(ctx)) return { ctx, checker: undefined, targets: [] as ProbeTarget[] }

    const targets = yield* listTargetsWith(provider)
    ModelStatus.registerModels(
      targets.map((target) => ({ providerID: target.providerID, modelID: target.modelID })),
      ctx,
    )

    let checker = ModelStatusHealth.getChecker(ctx.directory)
    if (!checker) {
      checker = ModelStatusHealth.createChecker({
        ctx,
        listTargets: () => Instance.restore(ctx, () => Effect.runPromise(listTargetsWith(provider))),
      })
      ModelStatusHealth.setChecker(ctx.directory, checker)
      subscribeProviderUpdated(ctx, checker)
      checker.start()
    }
    return { ctx, checker, targets }
  })

/**
 * Register models only — no probing, no network. Used at instance bootstrap so
 * that merely booting an instance never issues probe requests (it must not
 * interfere with unrelated work or tests); probing starts when status is
 * actually queried (`syncWith`).
 */
export const registerWith = (provider: Provider.Interface) =>
  Effect.gen(function* () {
    const ctx: InstanceContext = yield* InstanceState.context
    if (!ModelStatus.enabled(ctx)) return
    const all = yield* provider.list()
    ModelStatus.registerModels(
      Object.values(all)
        .filter(isConnected)
        .flatMap((info) => Object.values(info.models).map((model) => ({ providerID: info.id, modelID: model.id }))),
      ctx,
    )
  })

export const sync = Effect.gen(function* () {
  const provider = yield* Provider.Service
  return yield* syncWith(provider)
})

export * as ModelStatusProviders from "./providers"
