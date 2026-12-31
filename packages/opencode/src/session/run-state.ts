import { InstanceState } from "@/effect/instance-state"
import { Runner } from "@/effect/runner"
import { Effect, Latch, Layer, Scope, Context } from "effect"
import * as Session from "./session"
import { MessageV2 } from "./message-v2"
import { SessionID } from "./schema"
import { SessionStatus } from "./status"
import { SyncEvent } from "@/sync"

export type TaskIdentity = { generation?: string; account?: string }

const MAX_TRACKED_IDENTITIES = 1_024

export interface Interface {
  readonly assertNotBusy: (sessionID: SessionID) => Effect.Effect<void>
  readonly recordGeneration: (sessionID: SessionID, generation: string, account?: string) => Effect.Effect<void>
  readonly taskOwner: (sessionID: SessionID) => Effect.Effect<TaskIdentity | undefined>
  /**
   * 当前会话的取消代次。任务入口在开始执行前记录该值,并在真正启动 Runner 时回传;
   * 期间发生过 cancel 则任务已被主动停止,不得再启动(覆盖 Runner 尚未注册/正在注册的窗口)。
   */
  readonly cancellationEpoch: (sessionID: SessionID) => Effect.Effect<number>
  readonly cancel: (sessionID: SessionID, expectedGeneration?: string) => Effect.Effect<boolean>
  /**
   * remove 前的静默停止入口:仅在 runner 存在且 busy 时才取消并等待收敛;
   * 空闲会话零副作用(不发 idle 事件),无实例上下文(启动期 broken session
   * 清理)同样无操作。绝不失败——取消不了就当作没有可停的任务,由调用方
   * (Session.remove)决定兜底策略。
   */
  readonly cancelIfRunning: (sessionID: SessionID) => Effect.Effect<boolean>
  /**
   * 调用方提前置 busy 后的回收出口:runner 存在时原子判定(仅空闲才回 idle,有任务
   * 运行则 busy 归任务所有、不得覆盖);runner 尚未创建(任务从未启动)则直接回 idle。
   * 解决调用方(compactCommand)中断/失败与 Runner 任务生命周期不一致时的状态覆盖:
   * 调用方被中断而任务仍在跑时,这里必须是无操作。
   */
  readonly settle: (sessionID: SessionID) => Effect.Effect<void>
  readonly ensureRunning: (
    sessionID: SessionID,
    onInterrupt: Effect.Effect<MessageV2.WithParts>,
    work: Effect.Effect<MessageV2.WithParts>,
    identity?: TaskIdentity,
    cancellationEpoch?: number,
  ) => Effect.Effect<MessageV2.WithParts>
  readonly startShell: (
    sessionID: SessionID,
    onInterrupt: Effect.Effect<MessageV2.WithParts>,
    work: Effect.Effect<MessageV2.WithParts>,
    ready?: Latch.Latch,
    identity?: TaskIdentity,
  ) => Effect.Effect<MessageV2.WithParts>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunState") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const status = yield* SessionStatus.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionRunState.state")(function* () {
        const scope = yield* Scope.Scope
        const runners = new Map<SessionID, Runner.Runner<MessageV2.WithParts>>()
        yield* Effect.addFinalizer(
          Effect.fnUntraced(function* () {
            yield* Effect.forEach(runners.values(), (runner) => runner.cancel, {
              concurrency: "unbounded",
              discard: true,
            })
            runners.clear()
          }),
        )
        const generations = new Map<SessionID, { generation?: string; account?: string }>()
        const epochs = new Map<SessionID, number>()
        return { runners, generations, epochs, scope }
      }),
    )

    const runner = Effect.fn("SessionRunState.runner")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<MessageV2.WithParts>,
    ) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (existing) return existing
      const next = Runner.make<MessageV2.WithParts>(data.scope, {
        onIdle: Effect.gen(function* () {
          data.runners.delete(sessionID)
          yield* status.set(sessionID, { type: "idle" })
          // 轮次结束时补一次 touch(time.updated + sort_order 归零):侧栏「最近」按
          // (sort_order asc, time_updated desc) 排序,而 touch 此前只在 prompt 起点
          // 发生——轮次运行期间用户在其它会话发了消息,本会话结束后就停在下面不再
          // 回到顶部(首轮靠标题写库顺带 bump 才"看起来正常",studio 的生成完成也是
          // 手动 bump,见 studio-service 的 Session.Event.Updated)。此处对齐所有
          // agent:会话一结束就发布 session.updated,前端侧栏据此重排;载荷与
          // Session.touch 共用 touchPatch(置顶会话不动 sort_order)。会话可能已被
          // 删除,失败仅记日志,不影响 idle 状态本身。
          yield* Effect.sync(() =>
            SyncEvent.run(Session.Event.Updated, { sessionID, info: Session.touchPatch(sessionID) }),
          ).pipe(
            Effect.catchDefect(() =>
              Effect.logWarning(`[SessionRunState] failed to touch session on idle: ${sessionID}`),
            ),
          )
        }),
        onBusy: status.set(sessionID, { type: "busy" }),
        onInterrupt,
        busy: () => {
          throw new Session.BusyError(sessionID)
        },
      })
      data.runners.set(sessionID, next)
      return next
    })

    const assertNotBusy = Effect.fn("SessionRunState.assertNotBusy")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (existing?.busy) throw new Session.BusyError(sessionID)
    })

    const setOwner = (data: {
      generations: Map<SessionID, TaskIdentity>
    }, sessionID: SessionID, generation: string, account?: string) => {
      const previous = data.generations.get(sessionID)
      data.generations.delete(sessionID)
      data.generations.set(sessionID, {
        generation,
        account: account ?? previous?.account,
      })
      // Bound the in-memory owner map for long-lived servers; recovery state lives in session messages.
      while (data.generations.size > MAX_TRACKED_IDENTITIES) {
        const oldest = data.generations.keys().next()
        if (oldest.done) break
        data.generations.delete(oldest.value)
      }
    }

    const recordGeneration = Effect.fn("SessionRunState.recordGeneration")(function* (
      sessionID: SessionID,
      generation: string,
      account?: string,
    ) {
      const data = yield* InstanceState.get(state)
      setOwner(data, sessionID, generation, account)
    })

    const taskOwner = Effect.fn("SessionRunState.taskOwner")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      return data.generations.get(sessionID)
    })

    const cancellationEpoch = Effect.fn("SessionRunState.cancellationEpoch")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      return data.epochs.get(sessionID) ?? 0
    })

    const cancel = Effect.fn("SessionRunState.cancel")(function* (sessionID: SessionID, expectedGeneration?: string) {
      const data = yield* InstanceState.get(state)
      if (expectedGeneration !== undefined) {
        const owner = data.generations.get(sessionID)
        // 无法确认归属或归属已变化（新登录会话/新任务）时禁止取消。
        if (!owner?.generation || owner.generation !== expectedGeneration) return false
      }
      const next = (data.epochs.get(sessionID) ?? 0) + 1
      data.epochs.delete(sessionID)
      data.epochs.set(sessionID, next)
      while (data.epochs.size > MAX_TRACKED_IDENTITIES) {
        const oldest = data.epochs.keys().next()
        if (oldest.done) break
        data.epochs.delete(oldest.value)
      }
      const existing = data.runners.get(sessionID)
      if (!existing) {
        yield* status.set(sessionID, { type: "idle" })
        return true
      }
      // 即使读取瞬间 Runner 仍为空闲,也交给 Runner 的串行状态机判定:
      // 若 ensureRunning 正在把 Idle 迁到 Running,cancel 会等待并在迁移后中断该任务。
      yield* existing.cancel
      return true
    })

    const cancelIfRunning = Effect.fn("SessionRunState.cancelIfRunning")(function* (sessionID: SessionID) {
      // InstanceState.get 在无实例上下文时以 defect 形式抛 LocalContext.NotFound;
      // failure 与 defect 一律视为"没有可停的 runner"(也顺带兜住 runner.cancel 内部
      // 的状态写失败——onIdle 的 status.set/touch 在会话已删等场景本来就可能失败)。
      const data = yield* InstanceState.get(state).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.catchDefect(() => Effect.void),
      )
      if (!data) return false
      const existing = data.runners.get(sessionID)
      if (!existing || !existing.busy) return false
      yield* existing.cancel
      return true
    })

    const settle = Effect.fn("SessionRunState.settle")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (existing) {
        yield* existing.settleIfIdle
        return
      }
      yield* status.set(sessionID, { type: "idle" })
    })

    const ensureRunning = Effect.fn("SessionRunState.ensureRunning")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<MessageV2.WithParts>,
      work: Effect.Effect<MessageV2.WithParts>,
      identity?: TaskIdentity,
      epoch?: number,
    ) {
      const data = yield* InstanceState.get(state)
      if (epoch !== undefined && (data.epochs.get(sessionID) ?? 0) !== epoch) {
        yield* settle(sessionID)
        return yield* onInterrupt
      }
      const existing = data.runners.get(sessionID)
      // Only a newly started task owns the session; a busy/queued runner keeps its original owner.
      if (identity?.generation && (!existing || !existing.busy)) {
        setOwner(data, sessionID, identity.generation, identity.account)
      }
      // 取消可能发生在上面检查之后、Runner 真正接管之前;在任务 fiber 内再校验一次,
      // 已在运行的旧任务则仍由 Runner.cancel 中断。
      const guarded =
        epoch === undefined
          ? work
          : Effect.gen(function* () {
              if ((data.epochs.get(sessionID) ?? 0) !== epoch) return yield* onInterrupt
              return yield* work
            })
      return yield* (yield* runner(sessionID, onInterrupt)).ensureRunning(guarded)
    })

    const startShell = Effect.fn("SessionRunState.startShell")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<MessageV2.WithParts>,
      work: Effect.Effect<MessageV2.WithParts>,
      ready?: Latch.Latch,
      identity?: TaskIdentity,
    ) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (identity?.generation && (!existing || !existing.busy)) {
        setOwner(data, sessionID, identity.generation, identity.account)
      }
      return yield* (yield* runner(sessionID, onInterrupt)).startShell(work, ready)
    })

    return Service.of({
      assertNotBusy,
      recordGeneration,
      taskOwner,
      cancellationEpoch,
      cancel,
      cancelIfRunning,
      settle,
      ensureRunning,
      startShell,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(SessionStatus.defaultLayer))

export * as SessionRunState from "./run-state"
