import { Effect, Layer } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { Schedule } from "@/schedule/schedule"
import { NotFoundError } from "@/storage/storage"
import type { ScheduleID } from "@/schedule/schema"
import { CreatePayload, UpdatePayload } from "../groups/schedule"

export const scheduleHandlers = HttpApiBuilder.group(InstanceHttpApi, "schedule", (handlers) =>
  Effect.gen(function* () {
    const schedule = yield* Schedule.Service

    const list = Effect.fn("ScheduleHttpApi.list")(function* () {
      const tasks = yield* schedule.list()
      return { tasks }
    })

    const create = Effect.fn("ScheduleHttpApi.create")(function* (ctx: { payload: typeof CreatePayload.Type }) {
      // User-created tasks get the headless deny preset as their frozen
      // snapshot: runs are unattended, so interactive permissions must not be
      // reachable.
      return yield* schedule.create({
        ...ctx.payload,
        source: "user",
        permission: Schedule.HEADLESS_DENY,
      })
    })

    const update = Effect.fn("ScheduleHttpApi.update")(function* (ctx: {
      params: { id: ScheduleID }
      payload: typeof UpdatePayload.Type
    }) {
      // InvalidError is a declared 400 error schema; storage NotFound maps to
      // the endpoint's 404 contract.
      return yield* schedule.update(ctx.params.id, ctx.payload).pipe(
        Effect.mapError((err) => (err instanceof NotFoundError ? new HttpApiError.NotFound({}) : err)),
      )
    })

    const remove = Effect.fn("ScheduleHttpApi.remove")(function* (ctx: { params: { id: ScheduleID } }) {
      yield* schedule.remove(ctx.params.id).pipe(Effect.mapError(() => new HttpApiError.NotFound({})))
      return { ok: true }
    })

    return handlers
      .handle("list", list)
      .handle("create", create)
      .handle("update", update)
      .handle("remove", remove)
      .handle("history", () => Schedule.history())
      .handle("setEnabled", (ctx) => Schedule.setEnabled(ctx.params.id, ctx.payload.enabled))
      .handle("runNow", (ctx) => Schedule.runNow(ctx.params.id))
      .handle("rename", (ctx) => Schedule.rename(ctx.params.id, ctx.payload.name))
  }),
).pipe(Layer.provide(Schedule.defaultLayer))
