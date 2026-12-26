import { describe, expect } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { Session } from "../../src/session/session"
import { SessionRunState } from "../../src/session/run-state"
import type { MessageV2 } from "../../src/session/message-v2"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"

// Session.defaultLayer 内部 provide 的就是模块级 SessionRunState.defaultLayer,
// 这里并列同一引用:shared memoMap 去重后 remove 与本测试拿到同一 runner 表——
// 下面的用例因此同时验证了「无双实例分裂」这一前提。
const it = testEffect(Layer.mergeAll(SessionRunState.defaultLayer, Session.defaultLayer, CrossSpawnSpawner.defaultLayer))

describe("Session.remove stops running tasks", () => {
  it.instance("remove interrupts a busy session runner before deleting data", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const state = yield* SessionRunState.Service
      const chat = yield* sessions.create({ title: "Busy session" })
      const interrupted = yield* Deferred.make<void>()
      const reply = {} as MessageV2.WithParts
      // 挂起直到被 interrupt:模拟一个正在跑且只响应中断的会话轮次
      const work = Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)))
      const fiber = yield* state.ensureRunning(chat.id, Effect.succeed(reply), work).pipe(Effect.forkChild)
      yield* Effect.sleep("20 millis")

      yield* sessions.remove(chat.id)

      // runner 被停止:等待中的轮次以 onInterrupt 结果收敛,work 确实收到中断
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(Exit.isSuccess(exit) && exit.value === reply).toBe(true)
      expect(yield* Deferred.isDone(interrupted)).toBe(true)
      // 数据已删除,且 runner 表回空闲(再删一次/再取消一次都无副作用)
      expect(Exit.isFailure(yield* sessions.get(chat.id).pipe(Effect.exit))).toBe(true)
      expect(yield* state.cancelIfRunning(chat.id)).toBe(false)
    }),
  )

  it.instance("remove of an idle session completes without runner side effects", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Idle session" })
      yield* sessions.remove(chat.id)
      expect(Exit.isFailure(yield* sessions.get(chat.id).pipe(Effect.exit))).toBe(true)
    }),
  )
})
