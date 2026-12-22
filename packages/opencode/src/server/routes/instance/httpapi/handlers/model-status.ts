import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { HttpServerRequest } from "effect/unstable/http"
import { InstanceHttpApi } from "../api"
import { ModelStatus } from "@/model-status/manager"
import { ModelStatusProviders } from "@/model-status/providers"
import type { ModelStatusSchema } from "@/model-status/schema"
import { configureModelsApiHeaders } from "@/plugin/model-headers"
import { notFound } from "../errors"

export const modelStatusHandlers = HttpApiBuilder.group(InstanceHttpApi, "model-status", (handlers) =>
  Effect.gen(function* () {
    const sync = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers as Record<string, string>)
      return yield* ModelStatusProviders.sync
    })

    const list = Effect.fn("ModelStatusHttpApi.list")(function* () {
      const { ctx } = yield* sync
      // snapshot 与 sequence 在同一步内取,保证原子一致
      const snapshot = ModelStatus.snapshot(ctx)
      return {
        sequence: snapshot.sequence,
        updatedAt: Date.now(),
        enabled: ModelStatus.enabled(ctx),
        models: snapshot.models,
      }
    })

    const get = Effect.fn("ModelStatusHttpApi.get")(function* (input: { params: { modelKey: string } }) {
      const { ctx } = yield* sync
      const status = ModelStatus.get(input.params.modelKey, ctx)
      // 与 Hono 后端返回同一错误体（NotFoundError），而不是无消息的内置错误。
      if (!status) return yield* Effect.fail(notFound(`Unknown model: ${input.params.modelKey}`))
      return status
    })

    const refresh = Effect.fn("ModelStatusHttpApi.refresh")(function* (input: {
      payload: typeof ModelStatusSchema.RefreshPayload.Type
    }) {
      const body = input.payload
      if (!body.all && !body.modelKeys?.length && !body.providerInstanceIds?.length) {
        return yield* Effect.fail(new HttpApiError.BadRequest({}))
      }
      const { checker } = yield* sync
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
