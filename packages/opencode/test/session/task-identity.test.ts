import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Bus } from "../../src/bus"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionID } from "../../src/session/schema"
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
})
