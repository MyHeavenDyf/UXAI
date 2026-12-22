import { afterEach, describe, expect } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Effect, Layer } from "effect"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { InstanceState } from "@/effect/instance-state"
import { InstanceStore } from "@/project/instance-store"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

let bootstrapRun: Effect.Effect<void> = Effect.void
const noopBootstrap = Layer.succeed(
  InstanceBootstrap.Service,
  InstanceBootstrap.Service.of({ run: Effect.suspend(() => bootstrapRun) }),
)

const it = testEffect(
  Layer.mergeAll(InstanceStore.defaultLayer, CrossSpawnSpawner.defaultLayer).pipe(Layer.provide(noopBootstrap)),
)

afterEach(async () => {
  bootstrapRun = Effect.void
  await disposeAllInstances()
})

describe("InstanceStore 多目录", () => {
  it.live("多目录并发 load:每个目录只跑一次 bootstrap,且实例互不串扰", () =>
    Effect.gen(function* () {
      const directories = yield* Effect.forEach(
        Array.from({ length: 10 }, () => tmpdirScoped()),
        (effect) => effect,
        { concurrency: "unbounded" },
      )
      const store = yield* InstanceStore.Service
      const initialized = new Map<string, number>()
      bootstrapRun = Effect.gen(function* () {
        const directory = (yield* InstanceState.context).directory
        initialized.set(directory, (initialized.get(directory) ?? 0) + 1)
      })

      const contexts = yield* Effect.forEach(
        directories,
        (directory) =>
          Effect.all([store.load({ directory }), store.load({ directory })]).pipe(Effect.map(([first]) => first)),
        { concurrency: "unbounded" },
      )

      expect(new Set(contexts).size).toBe(directories.length)
      expect(contexts.map((ctx) => ctx.directory).toSorted()).toEqual(directories.toSorted())
      expect([...initialized.values()]).toEqual(directories.map(() => 1))
    }),
  )
})
