import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { InstanceHttpApi } from "../api"
import { attachmentResponse, attachmentUploadResponse, attachmentHistoryResponse } from "../../attachment-response"
import { InstanceRef } from "@/effect/instance-ref"

export const attachmentHandlers = HttpApiBuilder.group(InstanceHttpApi, "attachment", (handlers) => {
  const history = (ctx: { params: { assetID: string; historyID: string } }) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const instance = yield* InstanceRef
      if (!instance) return HttpServerResponse.empty({ status: 500 })
      return HttpServerResponse.fromWeb(
        yield* Effect.promise(() =>
          attachmentHistoryResponse(
            new Request(new URL(request.url, "http://localhost"), { method: request.method, headers: request.headers }),
            ctx.params.assetID,
            ctx.params.historyID,
            instance,
          ),
        ),
      )
    })
  const content = (ctx: { params: { assetID: string }; query: { sessionID: string } }) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const instance = yield* InstanceRef
      if (!instance) return HttpServerResponse.empty({ status: 500 })
      const response = yield* Effect.promise(() =>
        attachmentResponse(
          new Request(new URL(request.url, "http://localhost"), { method: request.method, headers: request.headers }),
          ctx.params.assetID,
          ctx.query.sessionID,
          instance,
        ),
      )
      return HttpServerResponse.fromWeb(response)
    })
  return handlers
    .handle("historyContent", history)
    .handle("historyHead", history)
    .handle("content", content)
    .handle("head", content)
    .handleRaw("upload", (ctx) =>
      Effect.gen(function* () {
        const instance = yield* InstanceRef
        if (!instance) return HttpServerResponse.empty({ status: 500 })
        const request = yield* HttpServerRequest.toWeb(ctx.request).pipe(Effect.orDie)
        return HttpServerResponse.fromWeb(
          yield* Effect.promise(() => attachmentUploadResponse(request, ctx.query.sessionID, ctx.query.mime, instance)),
        )
      }),
    )
})
