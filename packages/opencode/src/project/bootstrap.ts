import { Plugin } from "../plugin"
import { Format } from "../format"
import { LSP } from "@/lsp/lsp"
import { File } from "../file"
import { Snapshot } from "../snapshot"
import * as Project from "./project"
import * as Vcs from "./vcs"
import { Bus } from "../bus"
import { Session } from "@/session/session"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { InstanceState } from "@/effect/instance-state"
import { FileWatcher } from "@/file/watcher"
import { ShareNext } from "@/share/share-next"
import { Effect, Layer } from "effect"
import { Config } from "@/config/config"
import { Service } from "./bootstrap-service"
import { startStudioGenerationWorker } from "@/studio/studio-service"
import { start as startMemoryWorker } from "@/memory/worker"
import { start as startScheduleWorker } from "@/schedule/worker"
import { Schedule } from "@/schedule/schedule"
import { SessionPrompt } from "@/session/prompt"
import { Instance } from "./instance"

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
      yield* Effect.logInfo("bootstrapping", { directory: ctx.directory })
      // everything depends on config so eager load it for nice traces
      yield* config.get()
      // Plugin can mutate config so it has to be initialized before anything else.
      yield* plugin.init()
      // Each service self-manages its own slow work via Effect.forkScoped against
      // its per-instance state scope. We just await materialization here.
      yield* Effect.forEach(
        [lsp, shareNext, format, file, fileWatcher, vcs, snapshot, project],
        (s) => s.init().pipe(Effect.catchCause((cause) => Effect.logWarning("init failed", { cause }))),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.withSpan("InstanceBootstrap.init"))
      yield* Effect.sync(() => Instance.restore(ctx, startStudioGenerationWorker))
      // Memory Worker:共享 bootstrap 已解析的服务实例(同一个 Bus/Session/LLM)。
      // 启动失败只告警、绝不阻断实例加载(主 Agent 可用性优先);
      // 订阅 fiber fork 进 worker 专属 Scope(实例销毁即中断)。
      yield* startMemoryWorker({
        bus,
        sessions: sessionSvc,
        agents: agentSvc,
        provider: providerSvc,
        llm: llmSvc,
        config,
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("memory worker failed to start", { cause })))
      // Schedule Worker:定时任务调度(claim → headless 子会话执行)。
      // 同 memory worker:启动失败只告警、绝不阻断实例加载;tick loop 与
      // 在途 run fork 进 worker 专属 Scope,实例销毁即中断。
      yield* startScheduleWorker({
        bus,
        schedule: scheduleSvc,
        sessions: sessionSvc,
        prompts: promptSvc,
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("schedule worker failed to start", { cause })))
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
