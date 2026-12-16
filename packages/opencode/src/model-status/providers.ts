import { Effect } from "effect"
import { Provider } from "@/provider/provider"
import { Instance, type InstanceContext } from "@/project/instance"
import { InstanceState } from "@/effect/instance-state"
import { ModelStatus } from "./manager"
import { ModelStatusHealth } from "./health"
import type { ProviderSummary } from "./probe"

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

export function summarize(info: Provider.Info): ProviderSummary {
  return {
    id: info.id,
    source: info.source,
    key: info.key,
    options: (info.options ?? {}) as Record<string, unknown>,
    models: Object.fromEntries(
      Object.entries(info.models).map(([id, model]) => [
        id,
        { id: model.id, api: { id: model.api.id, url: model.api.url, npm: model.api.npm }, headers: model.headers },
      ]),
    ),
  }
}

const toSummaries = (all: Record<string, Provider.Info>) => Object.values(all).filter(isConnected).map(summarize)

/**
 * Register every connected model with the status manager and make sure a
 * health checker exists for this instance. Safe to call on every request.
 */
export const syncWith = (provider: Provider.Interface) =>
  Effect.gen(function* () {
    const ctx: InstanceContext = yield* InstanceState.context
    const list = () => provider.list().pipe(Effect.map(toSummaries))
    const summaries = yield* list()
    if (!ModelStatus.enabled()) return { ctx, checker: undefined, summaries }

    ModelStatus.registerModels(
      summaries.flatMap((summary) =>
        Object.values(summary.models).map((model) => ({ providerID: summary.id, modelID: model.id })),
      ),
      ctx,
    )

    let checker = ModelStatusHealth.getChecker(ctx.directory)
    if (!checker) {
      checker = ModelStatusHealth.createChecker({
        ctx,
        listProviders: () => Instance.restore(ctx, () => Effect.runPromise(list())),
      })
      ModelStatusHealth.setChecker(ctx.directory, checker)
      checker.start()
    }
    return { ctx, checker, summaries }
  })

export const sync = Effect.gen(function* () {
  const provider = yield* Provider.Service
  return yield* syncWith(provider)
})

export * as ModelStatusProviders from "./providers"
