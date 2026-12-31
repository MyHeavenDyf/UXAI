/**
 * SessionStatus.set 的 idle 幂等守卫测试:仅 busy/retry → idle 的真实转换发布
 * session.idle 事件——错误轮次的 processor 兜底(halt)与 Runner onExit 生命周期
 * 会先后置 idle,重复发布会让客户端的单次语义(回复推送/idle drain/memory 提取
 * 等)重复触发(实测:限流错误轮次的回复文本被推送两次)。
 *
 * 运行: bun test test/session/status.test.ts(在 packages/opencode 下)
 */
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { it } from "../lib/effect"
import { Bus } from "@/bus"
import { SessionStatus } from "@/session/status"
import { SessionID } from "@/session/schema"

const sid = (value: string) => SessionID.make(value)

describe("SessionStatus.set idle 幂等守卫", () => {
  it.instance("仅 busy/retry → idle 的真实转换发布一次 idle 事件", () =>
    // it.instance 已包 withTmpdirInstance(临时目录实例上下文);SessionStatus.layer
    // 构造依赖 InstanceState ——在实例上下文内提供 Bus + SessionStatus(同一 Bus 实例)
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const status = yield* SessionStatus.Service

      const idles: string[] = []
      const statuses: string[] = []
      // subscribeCallback(同步注册,无协程竞态):分别记录 idle 事件与 status 快照
      const offIdle = yield* bus.subscribeCallback(SessionStatus.Event.Idle, () => {
        idles.push("idle")
      })
      yield* Effect.addFinalizer(() => Effect.sync(offIdle))
      const offStatus = yield* bus.subscribeCallback(SessionStatus.Event.Status, (event) => {
        // 回调入参是事件信封 {id, type, properties}——status 在 properties 里
        statuses.push(event.properties.status.type)
      })
      yield* Effect.addFinalizer(() => Effect.sync(offStatus))

      // busy → idle:真实转换,发布
      yield* status.set(sid("ses_test"), { type: "busy" })
      yield* status.set(sid("ses_test"), { type: "idle" })
      // 第二次 idle(错误轮次兜底 + Runner onExit 双置):键已删,不发布
      yield* status.set(sid("ses_test"), { type: "idle" })
      // retry → idle:retry 也是非 idle 状态(存入 data),转换发布
      yield* status.set(sid("ses_test"), { type: "retry", next: 1000, message: "", attempt: 1 } as never)
      yield* status.set(sid("ses_test"), { type: "idle" })
      // 未曾 busy 直接置 idle(无转换):不发布
      yield* status.set(sid("ses_other"), { type: "idle" })
      yield* status.set(sid("ses_other"), { type: "idle" })

      // subscribeCallback 的回调经 Promise 微任务投递——让事件循环排空再断言
      yield* Effect.sleep(50)

      // idle 事件:busy→idle 一次 + retry→idle 一次 = 2(双重置与无转换置均不发布)
      expect(idles.length).toBe(2)
      // status 快照事件:每次 set 都发布(幂等消费方,不受守卫影响)= 7
      expect(statuses.length).toBe(7)
    }).pipe(Effect.provide(SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))), Effect.scoped),
  )

  it.instance("保留 recovery 状态字段", () =>
    Effect.gen(function* () {
      const status = yield* SessionStatus.Service
      const id = sid("ses_recovery")
      yield* status.set(id, { type: "busy", recovery: "continuing" })
      expect(yield* status.get(id)).toEqual({ type: "busy", recovery: "continuing" })
      yield* status.set(id, {
        type: "retry",
        attempt: 1,
        message: "连接中断，正在恢复生成…",
        next: 1000,
        recovery: "backoff",
      })
      expect(yield* status.get(id)).toEqual({
        type: "retry",
        attempt: 1,
        message: "连接中断，正在恢复生成…",
        next: 1000,
        recovery: "backoff",
      })
    }).pipe(Effect.provide(SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))), Effect.scoped),
  )
})
