import { afterEach, describe, expect } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Agent } from "@/agent/agent"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { File } from "@/file"
import { FileWatcher } from "@/file/watcher"
import { Format } from "@/format"
import { LSP } from "@/lsp/lsp"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { Project } from "@/project/project"
import { Vcs } from "@/project/vcs"
import { Provider } from "@/provider/provider"
import { Schedule } from "@/schedule/schedule"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { LLM } from "@/session/llm"
import { SessionPrompt } from "@/session/prompt"
import { ShareNext } from "@/share/share-next"
import { Snapshot } from "@/snapshot"
import { disposerCount } from "@/effect/instance-registry"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// 真实 InstanceBootstrap + 真实服务依赖,只把 FileWatcher 换成可控 stub:
// 用来证明「非必要后台服务的 init 未完成 / 失败」都不会阻塞实例加载,
// 而 critical 阶段(config / plugin)仍然在 ready 前同步完成。

let watcherInit: Effect.Effect<void> = Effect.void

const stubFileWatcher = Layer.succeed(
  FileWatcher.Service,
  FileWatcher.Service.of({
    init: () =>
      Effect.suspend(() => {
        watcherStarted++
        return watcherInit
      }),
  }),
)

let watcherStarted = 0

const bootstrapLayer = InstanceBootstrap.layer.pipe(
  Layer.provide([
    Bus.layer,
    Config.defaultLayer,
    File.defaultLayer,
    stubFileWatcher,
    Format.defaultLayer,
    LSP.defaultLayer,
    Plugin.defaultLayer,
    Project.defaultLayer,
    Session.defaultLayer,
    SessionStatus.defaultLayer,
    Agent.defaultLayer,
    Provider.defaultLayer,
    LLM.defaultLayer,
    ShareNext.defaultLayer,
    Snapshot.defaultLayer,
    Vcs.defaultLayer,
    SessionPrompt.defaultLayer,
    Schedule.defaultLayer,
  ]),
)

const it = testEffect(
  Layer.mergeAll(InstanceStore.defaultLayer, CrossSpawnSpawner.defaultLayer).pipe(
    Layer.provide(bootstrapLayer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
  ),
)

afterEach(async () => {
  watcherInit = Effect.void
  watcherStarted = 0
  await disposeAllInstances()
})

describe("InstanceBootstrap critical/background 拆分", () => {
  it.live("background 服务 init 未完成不阻塞实例加载", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const store = yield* InstanceStore.Service
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      watcherInit = Effect.gen(function* () {
        started.resolve()
        yield* Effect.promise(() => release.promise)
      })

      const ctx = yield* store.load({ directory: dir })
      // 实例已 ready,后台任务仍在途:证明 background 不在关键路径上。
      yield* Effect.promise(() => started.promise)

      expect(ctx.directory).toBe(dir)
      expect(watcherStarted).toBe(1)

      release.resolve()
    }),
  )

  it.live("background 服务 init 失败只告警,不阻断实例加载", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const store = yield* InstanceStore.Service
      const started = Promise.withResolvers<void>()
      watcherInit = Effect.gen(function* () {
        started.resolve()
        return yield* Effect.die(new Error("watcher boom"))
      })

      const ctx = yield* store.load({ directory: dir })
      yield* Effect.promise(() => started.promise)

      expect(ctx.directory).toBe(dir)
      expect(watcherStarted).toBe(1)
    }),
  )

  it.live("dispose 会中断在途 background 任务,且不泄漏 disposer", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const store = yield* InstanceStore.Service
      const started = Promise.withResolvers<void>()
      let interrupted = 0
      // 永不完成:只有 scope 关闭(实例销毁)才能让后台 fiber 结束。
      watcherInit = Effect.gen(function* () {
        started.resolve()
        yield* Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted++)))
      })

      const ctx = yield* store.load({ directory: dir })
      yield* Effect.promise(() => started.promise)
      const baseline = disposerCount()

      yield* store.dispose(ctx, "test").pipe(Effect.timeout("5 seconds"))

      // 后台 fiber 确实被中断(不只是 disposer 数量回落)。
      expect(interrupted).toBe(1)
      // 本实例注册的后台 disposer 已注销,不随实例加载累积。
      expect(disposerCount()).toBeLessThan(baseline)
    }),
  )

  it.live("plugin config hook 在实例 ready 前同步完成(critical 顺序不回归)", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const store = yield* InstanceStore.Service
      const marker = path.join(dir, "config-hook-fired")
      const pluginFile = path.join(dir, "plugin.ts")
      yield* Effect.promise(async () => {
        await Bun.write(
          pluginFile,
          [
            `const MARKER = ${JSON.stringify(marker)}`,
            "export default async () => ({",
            "  config: async () => {",
            '    await Bun.write(MARKER, "ran")',
            "  },",
            "})",
            "",
          ].join("\n"),
        )
        await Bun.write(
          path.join(dir, "opencode.json"),
          JSON.stringify({ $schema: "https://opencode.ai/config.json", plugin: [pathToFileURL(pluginFile).href] }),
        )
      })

      yield* store.load({ directory: dir })

      expect(existsSync(marker)).toBe(true)
    }),
    // 该用例是唯一加载外部插件的用例:会经过 config.waitForDependencies()
    // (兜底 30s)与 PluginLoader.loadExternal,耗时受环境影响,必须显式放宽超时。
    60_000,
  )
})
