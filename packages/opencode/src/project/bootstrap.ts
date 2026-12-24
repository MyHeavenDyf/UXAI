import { Plugin } from "../plugin"
import { Format } from "../format"
import { LSP } from "@/lsp/lsp"
import { File } from "../file"
import { Snapshot } from "../snapshot"
import * as Project from "./project"
import * as Vcs from "./vcs"
import { Bus } from "../bus"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { InstanceState } from "@/effect/instance-state"
import { FileWatcher } from "@/file/watcher"
import { ShareNext } from "@/share/share-next"
import { Effect, Exit, Layer, Scope } from "effect"
import { Config } from "@/config/config"
import { Service } from "./bootstrap-service"
import { startStudioGenerationWorker } from "@/studio/studio-service"
import { start as startMemoryWorker } from "@/memory/worker"
import { start as startScheduleWorker } from "@/schedule/worker"
import { Schedule } from "@/schedule/schedule"
import { SessionPrompt } from "@/session/prompt"
import { Instance } from "./instance"
import { ModelStatus } from "@/model-status/manager"
import { ModelStatusProviders } from "@/model-status/providers"
import { registerDisposer } from "@/effect/instance-registry"
import { elapsedMs, PerfPrefix, perfInfo, perfWarn } from "@/util/perf"

export { Service } from "./bootstrap-service"
export type { Interface } from "./bootstrap-service"

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    // Yield each bootstrap dep at layer init so `run` itself has R = never.
    // InstanceStore imports only the lightweight tag from bootstrap-service.ts,
    // so it can depend on bootstrap without importing this implementation graph.
    const config = yield* Config.Service
    const bus = yield* Bus.Service
    const sessionSvc = yield* Session.Service
    const statusSvc = yield* SessionStatus.Service
    const agentSvc = yield* Agent.Service
    const providerSvc = yield* Provider.Service
    const llmSvc = yield* LLM.Service
    const promptSvc = yield* SessionPrompt.Service
    const scheduleSvc = yield* Schedule.Service
    const file = yield* File.Service
    const fileWatcher = yield* FileWatcher.Service
    const format = yield* Format.Service
    const lsp = yield* LSP.Service
    const plugin = yield* Plugin.Service
    const project = yield* Project.Service
    const shareNext = yield* ShareNext.Service
    const snapshot = yield* Snapshot.Service
    const vcs = yield* Vcs.Service

    const run = Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      // 模型状态感知:按实例应用配置(关闭时全链路 no-op,见 DECISIONS D-06)。
      ModelStatus.configure((yield* config.get()).model_status, ctx)
      const startedAt = performance.now()
      yield* Effect.logInfo("bootstrapping", { directory: ctx.directory })
      perfInfo(PerfPrefix.coldStart, "bootstrap.start", {
        directory: ctx.directory,
        worktree: ctx.worktree,
        project: ctx.project.id,
      })

      // critical:必须在本实例 ready 前同步完成。
      // - config:所有服务与 Agent/Provider/Tool state 的源头,还会写 .gitignore;
      // - plugin:config hook 就地改写 cfg(Agent/permission/Provider/Tool 都读它),
      //   Agent state 不等待 plugin,后台化会把旧配置固化整个实例生命周期;
      // - project:只订阅 /init 事件,后台化会丢事件且成本≈0。
      const critical = (phase: string, effect: Effect.Effect<unknown, never, never>) =>
        Effect.gen(function* () {
          const phaseStartedAt = performance.now()
          perfInfo(PerfPrefix.coldStart, "critical.start", { directory: ctx.directory, phase })
          yield* effect
          const durationMs = elapsedMs(phaseStartedAt)
          perfInfo(PerfPrefix.coldStart, "critical.complete", { directory: ctx.directory, phase, durationMs })
          if (durationMs > 500) perfWarn(PerfPrefix.slow, "cold-start.critical", { directory: ctx.directory, phase, durationMs })
        })

      yield* critical("config", config.get())
      yield* critical("plugin", plugin.init())
      yield* critical("project", project.init())

      // background:不影响首条消息正确性的初始化与 Worker。
      // 全部消费方都经 InstanceState.get/use 访问状态,首次真实使用时会等待
      // 物化完成,因此后台化不改变功能;失败只告警、不阻断实例加载。
      //
      // 必须 fork 进「每实例后台 Scope」而不是 InstanceStore 的进程级 Scope:
      // 1) 实例销毁时能中断在途后台任务;
      // 2) 避免 dispose 之后才注册 disposer 的 Worker 永远不被 teardown。
      const backgroundScope = yield* Scope.make()
      let closed = false
      let off = () => {}
      const closeBackground = () => {
        if (closed) return Promise.resolve()
        closed = true
        off()
        return Effect.runPromise(Scope.close(backgroundScope, Exit.void)).catch(() => undefined)
      }
      // 同步注册 disposer,先于任何后台任务启动,消除 dispose 竞态。
      // 不再往 InstanceStore 的进程级 scope 挂 finalizer:它随实例加载次数无界累积,
      // 而进程退出路径已由 InstanceStore 自身的 disposeAll finalizer 覆盖。
      off = registerDisposer((directory) => (directory === ctx.directory ? closeBackground() : Promise.resolve()))

      const background = (phase: string, effect: Effect.Effect<unknown, never, Scope.Scope>) => {
        const phaseStartedAt = performance.now()
        return effect.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              perfInfo(PerfPrefix.coldStart, "background.complete", {
                directory: ctx.directory,
                phase,
                durationMs: elapsedMs(phaseStartedAt),
              })
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              perfWarn(PerfPrefix.coldStart, "background.failed", {
                directory: ctx.directory,
                phase,
                durationMs: elapsedMs(phaseStartedAt),
                cause: String(cause),
              })
              yield* Effect.logWarning("background init failed", { directory: ctx.directory, phase, cause })
            }),
          ),
          Scope.provide(backgroundScope),
          Effect.forkIn(backgroundScope),
        )
      }

      yield* Effect.forEach(
        [
          // 纯状态物化:消费方全部等待 state,后台化安全。
          ["lsp", lsp.init()],
          ["shareNext", shareNext.init()],
          ["format", format.init()],
          ["snapshot", snapshot.init()],
          // 自身已 forkIn(scope) 的服务,这里不再空等。
          ["vcs", vcs.init()],
          ["file", file.init()],
          // 含子进程/原生监听的初始化:git rev-parse + native watcher 订阅。
          ["fileWatcher", fileWatcher.init()],
          // Worker:轮询/订阅型,启动失败只告警、绝不阻断实例加载。
          ["studioWorker", Effect.sync(() => Instance.restore(ctx, startStudioGenerationWorker))],
          [
            "memoryWorker",
            startMemoryWorker({
              bus,
              sessions: sessionSvc,
              agents: agentSvc,
              provider: providerSvc,
              llm: llmSvc,
              config,
              // 权威会话状态:不显式传入时 worker 只能靠事件维护忙闲(启动窗口内会漏),
              // 生产必须与 SessionPrompt/Processor 用同一个 SessionStatus 实例
              status: statusSvc,
            }),
          ],
          [
            "scheduleWorker",
            startScheduleWorker({
              bus,
              schedule: scheduleSvc,
              sessions: sessionSvc,
              prompts: promptSvc,
              provider: providerSvc,
            }),
          ],
          // 模型状态感知:仅注册模型(不发起探测请求);探测在首次查询状态时启动。
          ["modelStatus", ModelStatusProviders.registerWith(providerSvc).pipe(Effect.asVoid)],
        ] as Array<[string, Effect.Effect<unknown, never, Scope.Scope>]>,
        ([phase, effect]) => background(phase, effect),
        { concurrency: "unbounded", discard: true },
      )

      const durationMs = elapsedMs(startedAt)
      perfInfo(PerfPrefix.coldStart, "bootstrap.ready", {
        directory: ctx.directory,
        durationMs,
        criticalPhases: "config,plugin,project",
      })
      if (durationMs > 500) perfWarn(PerfPrefix.slow, "cold-start.bootstrap", { directory: ctx.directory, durationMs })
    }).pipe(Effect.withSpan("InstanceBootstrap"))

    return Service.of({ run })
  }),
)

export const defaultLayer: Layer.Layer<Service> = layer.pipe(
  Layer.provide([
    Bus.layer,
    Config.defaultLayer,
    File.defaultLayer,
    FileWatcher.defaultLayer,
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

export * as InstanceBootstrap from "./bootstrap"
