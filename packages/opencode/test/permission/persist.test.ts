import { afterEach, expect, test } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { Bus } from "../../src/bus"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Permission } from "../../src/permission"
import { PermissionID } from "../../src/permission/schema"
import { disposeAllInstances, provideInstance, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { SessionID } from "../../src/session/schema"

const bus = Bus.layer
const env = Layer.mergeAll(Permission.layer.pipe(Layer.provide(bus)), bus, CrossSpawnSpawner.defaultLayer)
const it = testEffect(env)

afterEach(async () => {
  await disposeAllInstances()
})

const ask = (input: Parameters<Permission.Interface["ask"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask(input)
  })

const reply = (input: Parameters<Permission.Interface["reply"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.reply(input)
  })

const list = () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.list()
  })

const request = (id: string) => ({
  id: PermissionID.make(id),
  sessionID: SessionID.make("session_persist"),
  permission: "bash",
  patterns: ["ls"],
  metadata: {},
  always: ["ls"],
  ruleset: [],
})

it.live("always-approved rules are persisted and survive an instance reload", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        // First instance: ask, then grant "always".
        yield* Effect.gen(function* () {
          const fiber = yield* ask(request("per_persist_1")).pipe(Effect.forkScoped)
          yield* Effect.sleep("20 millis")
          expect((yield* list()).length).toBe(1)
          yield* reply({ requestID: PermissionID.make("per_persist_1"), reply: "always" })
          yield* Fiber.join(fiber)
        }).pipe(provideInstance(dir))

        // Drop every instance so the permission state is rebuilt from the database.
        yield* Effect.promise(() => disposeAllInstances())

        // Second instance over the same directory: the durable grant must make
        // the same request resolve without asking again.
        yield* Effect.gen(function* () {
          const fiber = yield* ask(request("per_persist_2")).pipe(Effect.forkScoped)
          yield* Effect.sleep("50 millis")
          expect((yield* list()).length).toBe(0)
          yield* Fiber.join(fiber)
        }).pipe(provideInstance(dir))
      }),
    { git: true },
  ),
)
