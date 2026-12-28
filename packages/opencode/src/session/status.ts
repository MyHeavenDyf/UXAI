import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { InstanceState } from "@/effect/instance-state"
import { SessionID } from "./schema"
import { zod } from "@/util/effect-zod"
import { NonNegativeInt, withStatics } from "@/util/schema"
import { Effect, Layer, Context, Schema, ScopedCache } from "effect"
import z from "zod"

export const Info = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("idle"),
  }),
  Schema.Struct({
    type: Schema.Literal("retry"),
    attempt: NonNegativeInt,
    message: Schema.String,
    action: Schema.optional(
      Schema.Struct({
        title: Schema.String,
        message: Schema.String,
        label: Schema.String,
        link: Schema.optional(Schema.String),
      }),
    ),
    next: NonNegativeInt,
    recovery: Schema.optional(
      Schema.Union([
        Schema.Literal("backoff"),
        Schema.Literal("continuing"),
        Schema.Literal("pending"),
        Schema.Literal("unknown"),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("busy"),
    recovery: Schema.optional(
      Schema.Union([
        Schema.Literal("backoff"),
        Schema.Literal("continuing"),
        Schema.Literal("pending"),
        Schema.Literal("unknown"),
      ]),
    ),
  }),
])
  .annotate({ identifier: "SessionStatus" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Info = Schema.Schema.Type<typeof Info>

export const Event = {
  Status: BusEvent.define(
    "session.status",
    Schema.Struct({
      sessionID: SessionID,
      status: Info,
    }),
  ),
  // deprecated
  Idle: BusEvent.define(
    "session.idle",
    Schema.Struct({
      sessionID: SessionID,
    }),
  ),
}

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<Info>
  readonly list: () => Effect.Effect<Map<SessionID, Info>>
  readonly listAll: () => Effect.Effect<Map<SessionID, Info>>
  readonly set: (sessionID: SessionID, status: Info) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionStatus") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionStatus.state")(() => Effect.succeed(new Map<SessionID, Info>())),
    )

    const get = Effect.fn("SessionStatus.get")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      return data.get(sessionID) ?? { type: "idle" as const }
    })

    const list = Effect.fn("SessionStatus.list")(function* () {
      return new Map(yield* InstanceState.get(state))
    })

    const listAll = Effect.fn("SessionStatus.listAll")(function* () {
      return new Map((yield* ScopedCache.values(state.cache)).flatMap((statuses) => [...statuses]))
    })

    const set = Effect.fn("SessionStatus.set")(function* (sessionID: SessionID, status: Info) {
      const data = yield* InstanceState.get(state)
      yield* bus.publish(Event.Status, { sessionID, status })
      if (status.type === "idle") {
        // 幂等守卫:仅 busy/retry → idle 的真实转换才发布 idle 事件——错误轮次的
        // processor 兜底(halt)与 Runner onExit 生命周期会先后置 idle,重复发布会让
        // 客户端的单次语义(回复推送/idle drain/memory 提取等)重复触发。
        // data.delete 返回键是否存在:非 idle 状态(busy/retry)经下方 set 存入,
        // 第二次置 idle 时键已删、不再发布。
        if (data.delete(sessionID)) yield* bus.publish(Event.Idle, { sessionID })
        return
      }
      data.set(sessionID, status)
    })

    return Service.of({ get, list, listAll, set })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer))

export * as SessionStatus from "./status"
