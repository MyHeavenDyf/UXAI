import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { ModelStatus } from "@/model-status/manager"
import { ModelStatusProviders } from "@/model-status/providers"
import type { ModelStatusSchema } from "@/model-status/schema"

export const modelStatusHandlers = HttpApiBuilder.group(InstanceHttpApi, "model-status", (handlers) =>
  Effect.gen(function* () {
    const list = Effect.fn("ModelStatusHttpApi.list")(function* () {
      const { ctx } = yield* ModelStatusProviders.sync
      return { sequence: ModelStatus.sequence(ctx), updatedAt: Date.now(), models: ModelStatus.list(ctx) }
    })

    const get = Effect.fn("ModelStatusHttpApi.get")(function* (input: { params: { modelKey: string } }) {
      const { ctx } = yield* ModelStatusProviders.sync
      const status = ModelStatus.get(input.params.modelKey, ctx)
      if (!status) return yield* Effect.fail(new HttpApiError.NotFound({}))
      return status
    })

    const refresh = Effect.fn("ModelStatusHttpApi.refresh")(function* (input: {
      payload: typeof ModelStatusSchema.RefreshPayload.Type
    }) {
      const body = input.payload
      if (!body.all && !body.modelKeys?.length && !body.providerInstanceIds?.length) {
        return yield* Effect.fail(new HttpApiError.BadRequest({}))
      }
      const { checker } = yield* ModelStatusProviders.sync
      if (!checker) return { tasks: [] }
      const tasks = yield* Effect.promise(() =>
        checker.refresh({
          modelKeys: body.modelKeys,
          providerInstanceIds: body.providerInstanceIds,
          all: body.all,
          manual: true,
        }),
      )
      return { tasks }
    })

    return handlers.handle("list", list).handle("get", get).handle("refresh", refresh)
  }),
)
