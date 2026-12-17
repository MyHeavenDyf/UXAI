import { afterEach, test, expect } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Bus } from "../../src/bus"
import { Question } from "../../src/question"
import { QuestionID } from "../../src/question/schema"
import { SessionID } from "../../src/session/schema"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const bus = Bus.layer
const env = Layer.mergeAll(Question.layer.pipe(Layer.provide(bus)), CrossSpawnSpawner.defaultLayer, bus)
const it = testEffect(env)

afterEach(async () => {
  await disposeAllInstances()
})

// 中断补发:ask 被中断(排程超时/用户停止/实例释放)时必须广播 rejected,
// 否则客户端答题弹框永久挂着、reply 命中未知 requestID 静默无效 —— 与
// Permission.ask 的幽灵弹框同构(见 test/permission/next.test.ts)。
it.live("ask - interrupted publishes rejected so clients drop the ghost dialog", () =>
  provideTmpdirInstance(() =>
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      // subscribeCallback 回调经 Promise.resolve 微任务投递,publish 后立即断言有竞态:
      // 用 resolve 的 Promise 等 arrival(与 permission next.test 的既有模式一致)
      let resolve!: (value: QuestionID) => void
      const first = Effect.promise<QuestionID>(
        () =>
          new Promise((res) => {
            resolve = res
          }),
      )
      const unsub = yield* bus.subscribeCallback(Question.Event.Rejected, (event) => {
        resolve(event.properties.requestID)
      })

      try {
        const question = yield* Question.Service
        const fiber = yield* question
          .ask({
            sessionID: SessionID.make("session_interrupt"),
            questions: [
              {
                question: "继续吗?",
                header: "确认",
                options: [{ label: "继续", description: "继续执行" }],
              },
            ],
          })
          .pipe(Effect.forkScoped)

        // fork 后 pending 注册是异步的,轮询等 1 条
        for (let i = 0; i < 100; i++) {
          if ((yield* question.list()).length === 1) break
          yield* Effect.sleep("10 millis")
        }
        const pending = yield* question.list()
        expect(pending).toHaveLength(1)
        // 模拟排程超时/用户停止:整条 ask fiber 被中断
        yield* Fiber.interrupt(fiber)

        expect(yield* question.list()).toHaveLength(0)
        expect(yield* first).toBe(pending[0]!.id)
      } finally {
        unsub()
      }
    }),
  ),
)
