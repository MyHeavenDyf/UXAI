import { GlobalBus } from "@/bus/global"
import * as EventReplay from "@/server/event-replay"
import { WorkspaceContext } from "@/control-plane/workspace-context"
import { InstanceRef } from "@/effect/instance-ref"
import { disposeInstance as runDisposers } from "@/effect/instance-registry"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import * as Log from "@opencode-ai/core/util/log"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope } from "effect"
import { type InstanceContext } from "./instance-context"
import { InstanceBootstrap } from "./bootstrap-service"
import * as Project from "./project"
import { elapsedMs, PerfPrefix, perfDebug, perfInfo, perfWarn } from "@/util/perf"
import { InstanceLoadMonitor } from "./instance-load-monitor"

const log = Log.create({ service: "instance-store" })

export interface LoadInput {
  directory: string
  worktree?: string
  project?: Project.Info
}

export interface Interface {
  readonly load: (input: LoadInput) => Effect.Effect<InstanceContext>
  readonly reload: (input: LoadInput, reason?: string) => Effect.Effect<InstanceContext>
  readonly dispose: (ctx: InstanceContext, reason?: string) => Effect.Effect<void>
  readonly disposeAll: (reason?: string) => Effect.Effect<void>
  readonly provide: <A, E, R>(input: LoadInput, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

/** 记录触发来源：实例抖动排查必须能看到「谁」触发了 create/dispose/reload。 */
function callerFrames() {
  const stack = new Error().stack ?? ""
  return stack
    .split("\n")
    .slice(2, 7)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.includes("node:internal"))
    .slice(0, 3)
}

export class Service extends Context.Service<Service, Interface>()("@opencode/InstanceStore") {}

interface Entry {
  readonly deferred: Deferred.Deferred<InstanceContext>
  readonly instanceId: number
}

export const layer: Layer.Layer<Service, never, Project.Service | InstanceBootstrap.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const project = yield* Project.Service
    const bootstrap = yield* InstanceBootstrap.Service
    const scope = yield* Scope.Scope
    const cache = new Map<string, Entry>()
    // 实例创建计数：本次日志中 D:\agent1215 在 46 秒内被创建 2 次，
    // plugin / LSP / file.watcher / memory.worker / schedule.worker 全部初始化 3 轮。
    let created = 0

    const boot = (input: LoadInput & { directory: string }) =>
      Effect.gen(function* () {
        InstanceLoadMonitor.recordBootstrap()
        const ctx: InstanceContext =
          input.project && input.worktree
            ? {
                directory: input.directory,
                worktree: input.worktree,
                project: input.project,
              }
            : yield* project.fromDirectory(input.directory).pipe(
                Effect.map((result) => ({
                  directory: input.directory,
                  worktree: result.sandbox,
                  project: result.project,
                })),
              )
        yield* bootstrap.run.pipe(Effect.provideService(InstanceRef, ctx), Scope.provide(scope))
        return ctx
      }).pipe(Effect.withSpan("InstanceStore.boot"))

    const removeEntry = (directory: string, entry: Entry) =>
      Effect.sync(() => {
        if (cache.get(directory) !== entry) return false
        cache.delete(directory)
        return true
      })

    const completeLoad = (directory: string, input: LoadInput, entry: Entry) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(boot({ ...input, directory }))
        if (Exit.isFailure(exit)) yield* removeEntry(directory, entry)
        yield* Deferred.done(entry.deferred, exit).pipe(Effect.asVoid)
      })

    const emitDisposed = (input: { directory: string; project?: string }) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: input.directory,
          project: input.project,
          workspace: WorkspaceContext.workspaceID,
          payload: {
            type: "server.instance.disposed",
            properties: {
              directory: input.directory,
            },
          },
        }),
      )

    const disposeContext = Effect.fn("InstanceStore.disposeContext")(function* (ctx: InstanceContext) {
      yield* Effect.logInfo("disposing instance", { directory: ctx.directory })
      yield* Effect.promise(() => runDisposers(ctx.directory))
      // 清掉该 directory 的回放缓冲，避免频繁切换 workspace 时 buffers 无限增长。
      yield* Effect.sync(() => EventReplay.clearScope(`instance:${ctx.directory}`))
      yield* emitDisposed({ directory: ctx.directory, project: ctx.project.id })
    })

    const disposeEntry = Effect.fnUntraced(function* (
      directory: string,
      entry: Entry,
      ctx: InstanceContext,
      reason?: string,
    ) {
      if (cache.get(directory) !== entry) return false
      log.info("instance:dispose", {
        directory,
        instanceId: entry.instanceId,
        reason: reason ?? "unspecified",
        caller: callerFrames(),
        project: ctx.project.id,
      })
      yield* disposeContext(ctx)
      if (cache.get(directory) !== entry) return false
      cache.delete(directory)
      log.info("instance:disposed", {
        directory,
        instanceId: entry.instanceId,
        reason: reason ?? "unspecified",
        live: cache.size,
      })
      return true
    })

    const load = (input: LoadInput): Effect.Effect<InstanceContext> => {
      InstanceLoadMonitor.recordLoad()
      // 正常路径每请求固定 4 条 INFO(本次日志 240 条),降级为 DEBUG;
      // 实例创建/销毁仍保留 INFO,用于定位实例抖动。
      log.debug("load:input", { directory: input.directory, hasProject: !!input.project, hasWorktree: !!input.worktree })
      let directory: string
      try {
        directory = AppFileSystem.resolve(input.directory)
      } catch (e) {
        log.error("load:resolve-failed", { input: input.directory, error: e })
        throw e
      }
      log.debug("load:resolved", { input: input.directory, resolved: directory })
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const startedAt = performance.now()
          const existing = cache.get(directory)
          if (existing) {
            log.debug("load:cache-hit", { directory })
            // 每请求都会走 cache hit:降为 debug,避免重新引入每请求 INFO 噪音。
            perfDebug(PerfPrefix.coldStart, "instance.cache_hit", { directory, instanceId: existing.instanceId })
            const ctx = yield* restore(Deferred.await(existing.deferred))
            perfDebug(PerfPrefix.coldStart, "instance.ready", {
              directory,
              instanceId: existing.instanceId,
              cache: "hit",
              waitMs: elapsedMs(startedAt),
            })
            return ctx
          }

          log.debug("load:cache-miss", { directory })
          const instanceId = ++created
          const entry: Entry = { deferred: Deferred.makeUnsafe<InstanceContext>(), instanceId }
          cache.set(directory, entry)
          perfInfo(PerfPrefix.coldStart, "instance.cache_miss", { directory, instanceId })
          yield* Effect.gen(function* () {
            log.info("instance:create", {
              directory,
              instanceId,
              live: cache.size,
              caller: callerFrames(),
            })
            yield* completeLoad(directory, input, entry)
            log.info("instance:ready", { directory, instanceId, live: cache.size })
          }).pipe(Effect.forkIn(scope, { startImmediately: true }))
          const ctx = yield* restore(Deferred.await(entry.deferred))
          const waitMs = elapsedMs(startedAt)
          perfInfo(PerfPrefix.coldStart, "instance.ready", { directory, instanceId, cache: "miss", waitMs })
          if (waitMs > 500) perfWarn(PerfPrefix.slow, "cold-start.instance", { directory, instanceId, waitMs })
          return ctx
        }),
      ).pipe(Effect.withSpan("InstanceStore.load"))
    }

    const reload = (input: LoadInput, reason?: string): Effect.Effect<InstanceContext> => {
      const directory = AppFileSystem.resolve(input.directory)
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const previous = cache.get(directory)
          const instanceId = ++created
          const entry: Entry = { deferred: Deferred.makeUnsafe<InstanceContext>(), instanceId }
          cache.set(directory, entry)
          yield* Effect.gen(function* () {
            log.info("instance:reload", {
              directory,
              instanceId,
              previousInstanceId: previous?.instanceId,
              reason: reason ?? "unspecified",
              caller: callerFrames(),
              live: cache.size,
            })
            if (previous) {
              yield* Deferred.await(previous.deferred).pipe(Effect.ignore)
              yield* Effect.promise(() => runDisposers(directory))
              yield* emitDisposed({ directory, project: input.project?.id })
            }
            yield* completeLoad(directory, input, entry)
          }).pipe(Effect.forkIn(scope, { startImmediately: true }))
          return yield* restore(Deferred.await(entry.deferred))
        }),
      ).pipe(Effect.withSpan("InstanceStore.reload"))
    }

    const dispose = Effect.fn("InstanceStore.dispose")(function* (ctx: InstanceContext, reason?: string) {
      const entry = cache.get(ctx.directory)
      if (!entry) return yield* disposeContext(ctx)

      const exit = yield* Deferred.await(entry.deferred).pipe(Effect.exit)
      if (Exit.isFailure(exit)) return yield* removeEntry(ctx.directory, entry).pipe(Effect.asVoid)
      if (exit.value !== ctx) return
      yield* disposeEntry(ctx.directory, entry, ctx, reason).pipe(Effect.asVoid)
    })

    const disposeAllOnce = Effect.fnUntraced(function* (reason?: string) {
      log.info("instance:dispose-all", {
        live: cache.size,
        reason: reason ?? "unspecified",
        caller: callerFrames(),
        directories: [...cache.keys()].join(","),
      })
      yield* Effect.forEach(
        [...cache.entries()],
        (item) =>
          Effect.gen(function* () {
            const exit = yield* Deferred.await(item[1].deferred).pipe(Effect.exit)
            if (Exit.isFailure(exit)) {
              yield* Effect.logWarning("instance dispose failed", { key: item[0], cause: exit.cause })
              yield* removeEntry(item[0], item[1])
              return
            }
            yield* disposeEntry(item[0], item[1], exit.value, reason)
          }),
        { discard: true },
      )
    })

    const cachedDisposeAll = yield* Effect.cachedWithTTL(disposeAllOnce("unspecified"), Duration.zero)
    const disposeAll = Effect.fn("InstanceStore.disposeAll")(function* (reason?: string) {
      // cachedWithTTL(Duration.zero) 只用于合并同一 tick 的并发调用；
      // 带明确 reason 的调用必须真正执行，否则排查不到触发源。
      if (reason) return yield* disposeAllOnce(reason)
      return yield* cachedDisposeAll
    })

    const provide = <A, E, R>(input: LoadInput, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      load(input).pipe(Effect.flatMap((ctx) => effect.pipe(Effect.provideService(InstanceRef, ctx))))

    yield* Effect.addFinalizer(() => disposeAll().pipe(Effect.ignore))

    return Service.of({
      load,
      reload,
      dispose,
      disposeAll,
      provide,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Project.defaultLayer))

export * as InstanceStore from "./instance-store"
