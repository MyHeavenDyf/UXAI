import { describe, expect } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer, Ref } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Bus } from "../../src/bus"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionID } from "../../src/session/schema"
import type { MessageV2 } from "../../src/session/message-v2"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const run = SessionRunState.layer.pipe(Layer.provideMerge(status))
const it = testEffect(Layer.mergeAll(run, CrossSpawnSpawner.defaultLayer))

const message = (id: string) => ({ info: { id }, parts: [] }) as unknown as MessageV2.WithParts

describe("SessionRunState cancellation epoch", () => {
  it.live("cancel before runner registration prevents the stale task from starting", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const state = yield* SessionRunState.Service
        const statusSvc = yield* SessionStatus.Service
        const sessionID = SessionID.make("ses_cancel_before_start")
        const ran = yield* Ref.make(0)
        const epoch = yield* state.cancellationEpoch(sessionID)

        expect(yield* state.cancel(sessionID)).toBe(true)
        expect(yield* state.cancellationEpoch(sessionID)).not.toBe(epoch)
        const result = yield* state.ensureRunning(
          sessionID,
          Effect.succeed(message("interrupted")),
          Ref.update(ran, (n) => n + 1).pipe(Effect.as(message("stale"))),
          undefined,
          epoch,
        )

        expect(String(result.info.id)).toBe("interrupted")
        expect(yield* Ref.get(ran)).toBe(0)
        expect(yield* statusSvc.get(sessionID)).toEqual({ type: "idle" })
      }),
    ),
  )

  it.live("a stale task does not cancel or join a newer run", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const state = yield* SessionRunState.Service
        const sessionID = SessionID.make("ses_cancel_next_task")
        const oldEpoch = yield* state.cancellationEpoch(sessionID)
        yield* state.cancel(sessionID)
        const newEpoch = yield* state.cancellationEpoch(sessionID)
        const gate = yield* Deferred.make<void>()
        const started = yield* Deferred.make<void>()

        const next = yield* state
          .ensureRunning(
            sessionID,
            Effect.succeed(message("interrupted")),
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(gate)
              return message("new")
            }),
            undefined,
            newEpoch,
          )
          .pipe(Effect.forkChild)
        yield* Deferred.await(started)

        const stale = yield* state.ensureRunning(
          sessionID,
          Effect.succeed(message("old-interrupted")),
          Effect.succeed(message("old-work")),
          undefined,
          oldEpoch,
        )
        expect(String(stale.info.id)).toBe("old-interrupted")

        yield* Deferred.succeed(gate, undefined)
        const exit = yield* Fiber.await(next)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) expect(String(exit.value.info.id)).toBe("new")
      }),
    ),
  )
})
