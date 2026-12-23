import { Effect, Option } from "effect"
import { Provider } from "@/provider/provider"
import { Plugin } from "@/plugin"
import { Instance, type InstanceContext } from "@/project/instance"
import { InstanceState } from "@/effect/instance-state"
import { registerDisposer } from "@/effect/instance-registry"
import { Bus } from "@/bus"
import { ModelKey } from "./key"
import { ModelStatus } from "./manager"
import { ModelStatusHealth, type ProbeTarget } from "./health"
import { ModelStatusAscend } from "./ascend"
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

/** Probe 不是会话请求，没有真实的 session / message。 */
const PROBE_SESSION_ID = "model-status-probe"

/**
 * Headers that count as an explicit credential once plugins have injected
 * theirs (Models API 下发的模型级鉴权头，例如昇腾 / Octo 的特殊头)。
 */
const AUTH_HEADER_KEYS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "apikey",
  "ascend-authorization",
  "octo-authorization",
  "x-auth-token",
  "uiplustoken",
])

/**
 * One probe target per model, with the endpoint resolved by the provider layer
 * (`probeEndpoint`) so probes use exactly the URL / headers / fetch / dispatcher
 * a real call would use — including per-model `api.url` overrides.
 *
 * 真实请求还会经过 `chat.headers` 插件钩子（uiplustoken / X-Auth-Token /
 * Models API 下发的模型级 header，昇腾与 Octo 的特殊鉴权头就来自这里），
 * 探测必须带上同一批 header，否则会出现“探测通、实际不通”的假绿。
 */
export const listTargetsWith = (provider: Provider.Interface, plugin?: Plugin.Interface) =>
  Effect.gen(function* () {
    const all = yield* provider.list()
    const targets: ProbeTarget[] = []
    for (const info of Object.values(all)) {
      if (!isConnected(info)) continue
      for (const model of Object.values(info.models)) {
        const endpoint = yield* provider.probeEndpoint(model)
        if (!endpoint) {
          targets.push({
            providerID: info.id,
            modelID: model.id,
            apiModelID: model.api.id,
            modelKey: ModelKey.make(info.id, model.id),
            npm: model.api.npm,
            endpoint: undefined,
            requiresApiKey: false,
            hasApiKey: false,
          })
          continue
        }
        const headers: Record<string, string> = { ...endpoint.headers }
        if (plugin) {
          const extra = yield* plugin
            .trigger(
              "chat.headers",
              {
                sessionID: PROBE_SESSION_ID,
                agent: "model-status",
                // 插件会改写 model.headers（如 thirdToken 存在时删除 x-auth-token）：给副本，别污染缓存。
                model: { ...model, headers: { ...model.headers } },
                provider: info as never,
                message: undefined as never,
              },
              { headers: {} as Record<string, string> },
            )
            .pipe(Effect.catchCause(() => Effect.succeed({ headers: {} as Record<string, string> })))
          // 与 llm.ts 一致：插件 header 覆盖模型 header。
          Object.assign(headers, extra.headers)
        }
        targets.push({
          providerID: info.id,
          modelID: model.id,
          apiModelID: model.api.id,
          modelKey: ModelKey.make(info.id, model.id),
          npm: model.api.npm,
          endpoint: {
            url: endpoint.url,
            headers,
            fetchImpl: endpoint.fetchImpl as FetchLike | undefined,
            dispatcher: endpoint.dispatcher,
          },
          requiresApiKey: endpoint.requiresApiKey,
          // 插件注入的鉴权头同样算有效凭据，否则纯 header 鉴权的 provider 会被误判为缺 key。
          hasApiKey: endpoint.hasApiKey || Object.keys(headers).some((key) => AUTH_HEADER_KEYS.has(key.toLowerCase())),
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
    Bus.subscribe(Provider.Event.Updated, (event) => {
      const providerIDs = event.properties.providerIDs
      if (providerIDs === undefined) {
        // Legacy/unscoped event: keep the conservative full invalidation.
        ModelStatus.clearInferenceFailures(ctx)
        ModelStatus.invalidateHealth(ctx)
        checker.invalidate()
        ModelStatusAscend.getCollector(ctx.directory)?.invalidate()
        return
      }
      if (providerIDs.length === 0) return
      ModelStatus.invalidateProviders(providerIDs, ctx)
      checker.invalidate(providerIDs)
      ModelStatusAscend.getCollector(ctx.directory)?.invalidate()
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
export const syncWith = (provider: Provider.Interface, plugin?: Plugin.Interface) =>
  Effect.gen(function* () {
    const ctx: InstanceContext = yield* InstanceState.context
    if (!ModelStatus.enabled(ctx)) return { ctx, checker: undefined, targets: [] as ProbeTarget[] }

    const targets = yield* listTargetsWith(provider, plugin)
    ModelStatus.registerModels(
      targets.map((target) => ({ providerID: target.providerID, modelID: target.modelID })),
      ctx,
    )

    const listTargets = () => Instance.restore(ctx, () => Effect.runPromise(listTargetsWith(provider, plugin)))

    let checker = ModelStatusHealth.getChecker(ctx.directory)
    if (!checker) {
      checker = ModelStatusHealth.createChecker({ ctx, listTargets })
      ModelStatusHealth.setChecker(ctx.directory, checker)
      subscribeProviderUpdated(ctx, checker)
      checker.start()
    }

    return { ctx, checker, targets }
  })

/**
 * Start Ascend collection only from status-query paths. Message/Auto-recovery
 * paths call `syncWith` and must not trigger performance collection.
 */
function ensureCollector(ctx: InstanceContext, provider: Provider.Interface, plugin?: Plugin.Interface): void {
  if (!ModelStatus.enabled(ctx)) return
  if (ModelStatusAscend.getCollector(ctx.directory)) return
  const listTargets = () => Instance.restore(ctx, () => Effect.runPromise(listTargetsWith(provider, plugin)))
  const collector = ModelStatusAscend.createCollector({ ctx, listTargets })
  ModelStatusAscend.setCollector(ctx.directory, collector)
  collector.start()
}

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
  // 插件服务在部分运行时不提供：没有就退化为只用 provider 层解析出的 header。
  const plugin = Option.getOrUndefined(yield* Effect.serviceOption(Plugin.Service))
  const synced = yield* syncWith(provider, plugin)
  ensureCollector(synced.ctx, provider, plugin)
  return synced
})

export * as ModelStatusProviders from "./providers"
