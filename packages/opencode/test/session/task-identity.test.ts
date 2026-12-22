import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { Bus } from "../../src/bus"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionID } from "../../src/session/schema"
import type { MessageV2 } from "../../src/session/message-v2"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const run = SessionRunState.layer.pipe(Layer.provide(status))
const it = testEffect(Layer.mergeAll(run, CrossSpawnSpawner.defaultLayer))

describe("SessionRunState task identity", () => {
  it.live("only cancels the task owned by the expected login generation", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const state = yield* SessionRunState.Service
        const sessionID = SessionID.make("ses_task_identity")
        yield* state.recordGeneration(sessionID, "generation-1", "account-a")
        expect(yield* state.taskOwner(sessionID)).toEqual({ generation: "generation-1", account: "account-a" })
        expect(yield* state.cancel(sessionID, "generation-0")).toBe(false)
        expect(yield* state.cancel(sessionID, "global")).toBe(false)
        yield* state.recordGeneration(sessionID, "generation-2")
        expect(yield* state.taskOwner(sessionID)).toEqual({ generation: "generation-2", account: "account-a" })
        expect(yield* state.cancel(sessionID, "generation-1")).toBe(false)
        expect(yield* state.cancel(sessionID, "generation-2")).toBe(true)
        // Legacy callers without an expected generation keep the original behaviour.
        expect(yield* state.cancel(sessionID)).toBe(true)
      }),
    ),
  )

  it.live("binds identity only when a runner starts and does not overwrite a busy task", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const state = yield* SessionRunState.Service
        const sessionID = SessionID.make("ses_task_identity_busy")
        const gate = yield* Deferred.make<void>()
        const work = Deferred.await(gate).pipe(Effect.as({} as MessageV2.WithParts))
        const first = yield* state
          .ensureRunning(sessionID, Effect.never, work, { generation: "generation-1", account: "account-a" })
          .pipe(Effect.forkChild)
        yield* Effect.sleep("20 millis")
        expect(yield* state.taskOwner(sessionID)).toEqual({ generation: "generation-1", account: "account-a" })

        const overlap = yield* state
          .ensureRunning(sessionID, Effect.never, work, { generation: "generation-2", account: "account-b" })
          .pipe(Effect.forkChild)
        yield* Effect.sleep("20 millis")
        // A busy runner keeps the original owner; repeating/overlapping entry must not steal it.
        expect(yield* state.taskOwner(sessionID)).toEqual({ generation: "generation-1", account: "account-a" })
        expect(yield* state.cancel(sessionID, "generation-2")).toBe(false)
        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.await(first)
        yield* Fiber.await(overlap)
      }),
    ),
  )
})
