import { Cause, Effect, Exit, Option, Stream, Scope } from "effect"
import path from "node:path"
import os from "node:os"
import type { Bus } from "@/bus"
import { SessionStatus } from "@/session/status"
import type { Session } from "@/session/session"
import type { Agent } from "@/agent/agent"
import type { Provider } from "@/provider/provider"
import type { LLM } from "@/session/llm"
import type { Config } from "@/config/config"
import { Flag } from "@opencode-ai/core/flag/flag"
import { extract } from "./extract"
import { MemoryScheduler } from "./scheduler"
import { PERSONAL_SCOPE_ID, ensureSince, reconcileIndex, scopeID } from "./persist"
import { disabled as memoryDisabled, personalDisabled } from "./store"
import { InstanceState } from "@/effect/instance-state"
import { registerDisposer } from "@/effect/instance-registry"
import * as Log from "@opencode-ai/core/util/log"
import { PerfPrefix, perfInfo } from "@/util/perf"

const log = Log.create({ service: "memory.worker" })

const DEFAULT_INTERVAL_SECONDS = 5
// 队列满/推迟后的自动恢复退避:指数增长并封顶,带抖动(避免多任务同刻重试)
const DEFER_BASE_MS = 1_000
const DEFER_MAX_MS = 30_000
// 游标写入失败时的自动重试上限(有界退避;超过后等待下一次自然 idle)
const MAX_CURSOR_RETRIES = 3
// 会话调度状态上限:防止大量会话/延迟重试定时器导致待处理状态无限增长
export const MAX_RUN_STATES = 256

export function pruneRunStates(
  runs: Map<string, { running: boolean; pending: boolean; scheduled: boolean }>,
) {
  if (runs.size <= MAX_RUN_STATES) return
  for (const [id, state] of runs) {
    if (runs.size <= MAX_RUN_STATES) break
    if (!state.running && !state.pending && !state.scheduled) runs.delete(id)
  }
}

function deferDelay(attempt: number) {
  const base = Math.min(DEFER_MAX_MS, DEFER_BASE_MS * 2 ** Math.max(0, attempt - 1))
  const jitter = base * 0.2 * (Math.random() * 2 - 1)
  return Math.max(200, Math.round(base + jitter))
}

// 会话提取调度状态:
// running   该 session 的提取正在执行(single-flight:新 idle 只记 pending)
// pending   执行期间有新 idle 到达,完成后 trailing 补跑最后一次
// scheduled trailing 定时器在途,间隔到期后补跑
type RunState = {
  running: boolean
  pending: boolean
  scheduled: boolean
  lastRun: number
  intervalMs: number
  /** 队列满推迟的重试次数(退避用;成功运行后归零) */
  deferAttempts: number
  /** 游标写入失败的重试次数(有界退避;成功运行后归零) */
  cursorAttempts: number
  /** 最近一次入队时间(用于 extract.start 的 queueWaitMs) */
  lastEnqueueAt: number
}

// Memory Worker:由 bootstrap 传入已解析的服务实例(共享同一个 Bus/Session/LLM),
// 订阅 session.idle,回合完成后后台提取记忆,完全静默。
// 需要一个 Scope(fiber 生命周期管理),且该 Scope 必须长于 start() 调用本身
// —— 用 Effect.scoped 包装会在 start() 返回时关闭 scope 并中断订阅 fiber。
export function start(
  services: {
    bus: Bus.Interface
    sessions: Session.Interface
    agents: Agent.Interface
    provider: Provider.Interface
    llm: LLM.Interface
    config: Config.Interface
    /** 权威会话状态服务(缺省时尝试从运行上下文读取,再降级到事件维护的忙闲集合) */
    status?: SessionStatus.Interface
  },
  /** 测试注入:LLM 提取总时长超时(ms);生产默认 10min + 120s 空闲看门狗(extract 内部) */
  timeoutMs?: number,
): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    log.info("memory worker starting (subscribing to session.idle)")
    if (Flag.OCTO_MEMORY_DEBUG) {
      const dir = Flag.OCTO_MEMORY_DEBUG_DIR ?? path.join(os.homedir(), ".temp", "auto-memory")
      log.info("memory debug enabled", { dumps: dir })
      console.info(`[memory] debug enabled, dumps → ${dir}`)
    }
    // 同步守卫缓存:锁内守卫读取的 config 快照。项目的配置变更机制是
    // 「写入即实例销毁」(PATCH → cfg.update → InstanceStore.dispose):
    // config.get() 经 InstanceState ScopedCache 在实例生命周期内不可变,
    // 变更通过销毁实例 + 重启 worker 生效——teardown 置 instanceAlive=false
    // 并中断在途 fiber,持锁中的 Effect.promise 分支由锁内守卫兜底。
    // 缓存仍在三处刷新(启动 / run 开始 / extract 持久化前 refreshGuards):
    // 覆盖 env 硬关翻转(OCTO_DISABLE_MEMORY 进程内可变,Flag 实时读)
    // 与未来可能出现的就地配置变更路径。
    let latestConfigEnabled = true
    let latestPersonalEnabled = true
    // off 纪元(单调失效令牌):观测到 开→关 转换时递增。在途任务持 run
    // 开始时的纪元快照,提交/锁内校验发现纪元已变 → 拒绝——在途期间被
    // 关闭又重新开启的旧任务不得写入(重新开启不回退纪元)。
    // 关闭期间的消息由游标保留 + 下次自然重提重新捕获,不会丢失。
    let offEpochGlobal = 0
    let offEpochPersonal = 0

    // 刷新同步守卫状态:读最新 config(config 变更经 update()→invalidate(),
    // 此刻 get() 返回新值),更新缓存并记录 开→关 转换
    const refreshConfigState = Effect.fnUntraced(function* () {
      const cfg = (yield* services.config.get()).memory
      const configEnabled = !memoryDisabled(cfg)
      const personalOn = !personalDisabled(cfg)
      if (latestConfigEnabled && !configEnabled) offEpochGlobal++
      if (latestPersonalEnabled && !personalOn) offEpochPersonal++
      latestConfigEnabled = configEnabled
      latestPersonalEnabled = personalOn
      return cfg
    })

    // 激活水位:个人记忆只从首次运行(部署)之后的新消息积累——存量会话的
    // 回填重提不产生个人记忆。worker 启动即写入(先于本实例任何新消息产生,
    // 首个新批次不被误伤);锁内原子完成、幂等。memory 或 personal 关闭时
    // 不写(零扰动,不产生不必要的个人存储写入)。
    if (!Flag.OCTO_DISABLE_MEMORY) {
      yield* refreshConfigState()
      if (latestConfigEnabled && latestPersonalEnabled) {
        yield* Effect.promise(() => ensureSince(PERSONAL_SCOPE_ID)).pipe(Effect.catchDefect(() => Effect.void))
      }
    }
    const runs = new Map<string, RunState>()
    // 权威会话状态服务:显式传入优先,其次从运行时上下文获取(缺省为纯事件兜底)
    const statusService: SessionStatus.Interface | undefined =
      services.status ??
      Option.getOrUndefined(yield* Effect.serviceOption(SessionStatus.Service))
    // 缺权威服务时忙闲只能靠事件集合,worker 启动窗口内已在流式生成的会话会被漏标:必须留痕
    if (!statusService) log.warn("memory worker: authoritative session status unavailable, falling back to bus events")
    // 会话忙闲状态:由 bus 的 session.status 事件维护(无权威服务时的兜底)。自动续提/定时提取执行前复检,
    // 流式生成中的会话不读取未完成消息、不提前推进游标(等下一个 idle 事件再触发)
    const busySessions = new Set<string>()
    // 进程级并发/队列上限由 MemoryScheduler 统一持有(跨目录共享),
    // 不再每个实例各自 new Limit(3)——多目录并发会线性叠加且等待队列无界

    // 专属作用域 + 统一销毁路径:实例销毁(dispose/reload,经 registerDisposer)
    // 与调用方 Scope 关闭(层/测试 finalizer)都执行同一个 teardown——
    // 关闭 workerScope(中断订阅/在途提取/watch fiber/trailing 定时器)
    // 并注销 disposer,幂等,杜绝注册表累积与悬挂 Scope。
    let instanceAlive = true
    const workerScope = yield* Scope.make()
    const directory = yield* InstanceState.directory
    let off: () => void = () => {}
    const teardown = () => {
      instanceAlive = false // 实例销毁:在途批次的提交守卫立即失效
      off()
      return Effect.runPromise(Scope.close(workerScope, Exit.void)).catch(() => undefined)
    }
    off = registerDisposer((dir) => (dir !== directory ? Promise.resolve() : teardown()))
    yield* Effect.addFinalizer(() => Effect.promise(teardown))
    // 实例销毁标记:teardown 时置 false(commitGuard 据此拒绝在途提交)

    const fork = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) => Effect.forkIn(workerScope)(effect)

    // 索引校准(后台):MEMORY.md 只在写入记忆时重建,索引展示规则变化后,存量索引需要按当前
    // 规则更新。项目作用域与个人作用域各校准一次,内容一致时不写入;失败只记日志,不影响启动
    yield* fork(
      Effect.gen(function* () {
        if (Flag.OCTO_DISABLE_MEMORY) return
        const cfg = (yield* services.config.get()).memory
        if (memoryDisabled(cfg)) return
        const targets = personalDisabled(cfg) ? [scopeID(directory)] : [scopeID(directory), PERSONAL_SCOPE_ID]
        yield* Effect.forEach(targets, (target) =>
          Effect.gen(function* () {
            const changed = yield* Effect.promise(() => reconcileIndex(target)).pipe(
              Effect.catchDefect(() => Effect.succeed(false)),
              Effect.catch(() => Effect.succeed(false)),
            )
            if (changed) log.info("memory index reconciled", { scope: target })
          }),
        )
      }),
    )

    const timer: (sessionID: string, delay: number) => Effect.Effect<void, never, Scope.Scope> = Effect.fnUntraced(
      function* (sessionID: string, delay: number) {
        yield* Effect.sleep(delay)
        const st = runs.get(sessionID)
        if (!st) return
        st.scheduled = false
        if (st.running) {
          st.pending = true
          return
        }
        st.running = true
        yield* run(sessionID)
      },
    )

    const run: (sessionID: string) => Effect.Effect<void, never, Scope.Scope> = Effect.fnUntraced(function* (
      sessionID: string,
    ) {
      const st = runs.get(sessionID)
      if (!st) return
      // 全局并发槽位的实际等待起点(排队等待时间在拿到槽位后计算)
      const slotWaitStart = Date.now()
      // 进程级槽位:withPermit 以 uninterruptibleMask(restore(acquire)) 保证等待可取消、
      // 排队取消、授予瞬间取消、执行中取消(目录/实例销毁)均不泄漏槽位与 waiter。
      // 队列满时返回 deferred → 退避自动重试(不依赖下一次 idle),游标不动。
      const permit = yield* MemoryScheduler.withPermit(
        Effect.gen(function* () {
        // 执行前复检开关:信号量排队期间 memory 可能已被关闭。
        // 经 refreshConfigState 读取(同时刷新同步守卫缓存 + off 纪元),
        // 并记录本轮的纪元快照——在途任务自此与配置关闭转换解耦
        // (旧任务不得跨关闭存活,P1-2)
        const queueWaitMs = Math.max(0, Date.now() - slotWaitStart)
        perfInfo(PerfPrefix.memory, "extract.start", {
          sessionID,
          queueWaitMs,
          ...MemoryScheduler.stats(),
        })
        if (Flag.OCTO_DISABLE_MEMORY) return { hasMore: false, cursorFailed: false, busy: false }
        const cfg = yield* refreshConfigState()
        if (memoryDisabled(cfg)) return { hasMore: false, cursorFailed: false, busy: false }
        const epochSnapshot = { global: offEpochGlobal, personal: offEpochPersonal }
        const session = yield* services.sessions
          .get(sessionID as never)
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!session) {
          // 清理:会话已删除,调度状态不再需要
          runs.delete(sessionID)
          return { hasMore: false, cursorFailed: false, busy: false }
        }
        if (session.parentID) return { hasMore: false, cursorFailed: false, busy: false }
        // 权威会话状态查询:优先经 SessionStatus 服务读取真实状态,缺省回退事件维护的忙闲集合
        const checkBusy = (): Effect.Effect<boolean> =>
          statusService
            ? statusService.get(sessionID as never).pipe(
                Effect.map((status) => status.type !== "idle"),
                Effect.catchDefect(() => Effect.succeed(busySessions.has(sessionID))),
                Effect.catch(() => Effect.succeed(busySessions.has(sessionID))),
              )
            : Effect.succeed(busySessions.has(sessionID))
        // 复检会话状态:正在流式生成的会话(用户重新发送消息/后台续提并发)不读取消息、
        // 不推进游标;由随后的 idle 事件再次触发
        if (yield* checkBusy()) {
          perfInfo(PerfPrefix.memory, "scheduler.defer", {
            sessionID,
            reason: "session-busy",
            ...MemoryScheduler.stats(),
          })
          return { hasMore: false, cursorFailed: false, busy: true }
        }
        // 记忆作用域独立于全局 projectID:按会话目录派生,会话/项目身份不受 memory 影响
        const scope = scopeID(session.directory)
        // 迟启用路径:启动时 personal 关闭则未写水位;首次运行补写
        // (该批消息早于水位,个人动作会被守卫丢弃——一次性边界,下一批起正常)
        if (latestPersonalEnabled) {
          yield* Effect.promise(() => ensureSince(PERSONAL_SCOPE_ID)).pipe(Effect.catchDefect(() => Effect.void))
        }
        log.info("extracting memory", { sessionID, scope })
        const extractStartedAt = Date.now()

        // 统一守卫封装(P1-2):全局开关、个人开关、env 硬关、实例存活、off 纪元
        // 组合为单一判断源,commit/锁内两处共用,杜绝不同调用路径不一致。
        // personal 守卫在全局守卫之上叠加个人开关——全局关闭时两组都不得写入。
        const canCommitMemory = () =>
          instanceAlive && !Flag.OCTO_DISABLE_MEMORY && latestConfigEnabled && offEpochGlobal === epochSnapshot.global
        const canCommitPersonalMemory = () =>
          canCommitMemory() && latestPersonalEnabled && offEpochPersonal === epochSnapshot.personal

        // 完全静默:失败(failure)与缺陷(defect)都不许打断调度——
        // extract 内部对非法 memory.model 会 Effect.die,若不接住 defect,
        // 整个提取调度会停摆
        const result = yield* extract({
          sessionID,
          scopeID: scope,
          agent: services.agents,
          provider: services.provider,
          llm: services.llm,
          sessions: services.sessions,
          memoryModel: cfg?.model,
          batchTokens: cfg?.batch_tokens,
          timeoutMs,
          personalEnabled: latestPersonalEnabled,
          sourceSession: { id: sessionID, title: session.title ?? "" },
          // 提交守卫(LLM 完成后、写入前的快速路径)
          commitGuard: canCommitMemory,
          // 项目组锁内守卫(真实持锁状态下检查)
          configGuard: canCommitMemory,
          // 个人组锁内守卫(全局 + 个人 + 纪元)
          personalGuard: canCommitPersonalMemory,
          // 持久化前权威刷新:LLM 返回后重读配置并更新同步缓存
          refreshGuards: () =>
            Effect.runPromise(refreshConfigState())
              .then(() => undefined)
              .catch(() => undefined),
          // 读取消息后再复检权威会话状态,封堵「状态检查通过后、实际读取前用户重新发送消息」竞态
          checkBusy,
        }).pipe(
          Effect.catchDefect(() => Effect.succeed({ parsed: 0, applied: 0, skipped: 0, hasMore: false, outcome: "extract-error" })),
          Effect.catch(() => Effect.succeed({ parsed: 0, applied: 0, skipped: 0, hasMore: false, outcome: "extract-error" })),
        )

        log.info("memory extraction done", {
          sessionID,
          parsed: result.parsed,
          applied: result.applied,
          // 诊断:LLM 提取 + 同步文件持久化的总时长。杀毒/慢盘机器上持久化
          // 阶段可达十几秒并冻结事件循环(期间所有操作卡住)——配合
          // memory/persist 的 [OCTO-PERF][IO] sync.slow 逐操作打点归因。
          durationMs: Date.now() - extractStartedAt,
        })
        if (result.skipped) log.warn("memory extraction skipped actions", { sessionID, skipped: result.skipped })
        return {
          hasMore: result.hasMore === true,
          cursorFailed: result.outcome === "cursor-error",
          busy: result.outcome === "session-busy",
        }
      }).pipe(Effect.exit),
      )
      if (permit.deferred) {
        // 队列满:退避自动恢复(指数退避 + 抖动封顶,不依赖下一次 idle;新 idle 仍可提前合并触发)
        const attempts = st.deferAttempts + 1
        st.deferAttempts = attempts
        const retryInMs = deferDelay(attempts)
        st.running = false
        MemoryScheduler.deferLog({ sessionID, reason: "queue-full", attempts, retryInMs })
        perfInfo(PerfPrefix.memory, "scheduler.defer", { sessionID, attempts, retryInMs, ...MemoryScheduler.stats() })
        if (!st.scheduled) {
          st.scheduled = true
          yield* fork(timer(sessionID, retryInMs))
        }
        return
      }
      const exit = permit.value
      st.running = false
      st.deferAttempts = 0
      if (Exit.isFailure(exit)) {
        // 失败不自动循环重试:pending 清空,等待下一次自然 idle(有界重试;
        // 游标未推进,下次提取自然覆盖本批消息)
        st.lastRun = Date.now()
        st.pending = false
        st.scheduled = false
        log.warn("memory extraction failed", { sessionID, cause: String(Cause.squash(exit.cause)) })
        return
      }
      const outcome = exit.value
      if (outcome.busy) {
        // 会话忙:本次不提取、不推进游标;不更新 lastRun,等 idle 事件再次触发
        st.pending = false
        log.info("memory extraction deferred: session busy", { sessionID })
        return
      }
      st.lastRun = Date.now()
      if (outcome.cursorFailed) {
        // 游标写入失败:不推进 hasMore 自动续提(避免重复执行同一批次);
        // 有界退避重试,超过上限后等待下一次自然 idle(游标保留,幂等重放)
        const attempts = st.cursorAttempts + 1
        st.cursorAttempts = attempts
        st.pending = false
        if (attempts <= MAX_CURSOR_RETRIES) {
          const retryInMs = deferDelay(attempts)
          log.warn("memory cursor write failed; scheduling retry", { sessionID, attempts, retryInMs })
          perfInfo(PerfPrefix.memory, "scheduler.defer", {
            sessionID,
            reason: "cursor-write-failed",
            attempts,
            retryInMs,
            ...MemoryScheduler.stats(),
          })
          if (!st.scheduled) {
            st.scheduled = true
            yield* fork(timer(sessionID, retryInMs))
          }
          return
        }
        log.warn("memory cursor write failed; max retries reached, waiting for next idle", { sessionID })
        return
      }
      st.cursorAttempts = 0
      const hasMore = outcome.hasMore
      if (st.pending || hasMore) {
        // trailing:执行期间的新 idle / 游标后仍有剩余消息(hasMore)→ 间隔到期后自动续提最后一次。
        // 先置 scheduled 再 fork:delay 为 0 时 timer 可能在 fork 返回前就触发,
        // 反过来先置位会留下"有标志无定时器"的卡死状态
        st.pending = false
        if (!st.scheduled) {
          st.scheduled = true
          yield* fork(timer(sessionID, Math.max(0, st.lastRun + st.intervalMs - Date.now())))
        }
      }
    })

    const handle: (sessionID: string) => Effect.Effect<void, never, Scope.Scope> = Effect.fnUntraced(function* (
      sessionID: string,
    ) {
      if (Flag.OCTO_DISABLE_MEMORY) return
      const cfg = (yield* services.config.get()).memory
      if (memoryDisabled(cfg)) return
      const intervalMs = (cfg?.extraction_interval_seconds ?? DEFAULT_INTERVAL_SECONDS) * 1000

      const st = runs.get(sessionID) ?? {
        running: false,
        pending: false,
        scheduled: false,
        lastRun: 0,
        intervalMs,
        deferAttempts: 0,
        cursorAttempts: 0,
        lastEnqueueAt: 0,
      }
      st.intervalMs = intervalMs
      if (!runs.has(sessionID)) pruneRunStates(runs)
      runs.set(sessionID, st)
      // Idle 事件代表会话已空闲:清理忙标记,避免事件顺序导致后续 run 被误判忙
      busySessions.delete(sessionID)

      if (st.running) {
        st.pending = true // single-flight:在途时新 idle 只记 pending
        return
      }
      if (st.scheduled) return // 定时器已排队(含推迟重试/续提);增量消息由其执行时一并处理(游标增量)
      const delay = st.lastRun + intervalMs - Date.now()
      if (delay > 0) {
        // trailing 节流:间隔内的 idle 不丢弃,到期补跑最后一次(先置位再 fork)
        st.scheduled = true
        st.lastEnqueueAt = Date.now()
        perfInfo(PerfPrefix.memory, "extract.enqueue", {
          sessionID,
          coalesced: true,
          ...MemoryScheduler.stats(),
        })
        yield* fork(timer(sessionID, delay))
        return
      }
      st.running = true
      st.lastEnqueueAt = Date.now()
      perfInfo(PerfPrefix.memory, "extract.enqueue", { sessionID, coalesced: false, ...MemoryScheduler.stats() })
      yield* fork(run(sessionID))
    })

    yield* (yield* services.bus.subscribe(SessionStatus.Event.Idle)).pipe(
      Stream.runForEach((event: { properties: { sessionID: string } }) =>
        Effect.gen(function* () {
          // 诊断标记:idle 事件到达(对照「extracting memory」行看调度延迟,
          // 对照 loop.lag 看停顿是否落在提取/持久化窗口内)
          log.info("[OCTO-PERF][MEMORY] event=idle.received", { sessionID: event.properties.sessionID })
          yield* handle(event.properties.sessionID)
        }).pipe(
          // 调度器绝不因单个事件失败而停摆:failure 与 defect 一律吞掉
          Effect.catchDefect(() => Effect.void),
          Effect.catch(() => Effect.void),
        ),
      ),
      fork,
    )
    // 维护会话忙闲状态(自动续提执行前复检)
    yield* (yield* services.bus.subscribe(SessionStatus.Event.Status)).pipe(
      Stream.runForEach((event: { properties: { sessionID: string; status: { type: string } } }) =>
        Effect.sync(() => {
          if (event.properties.status.type === "idle") busySessions.delete(event.properties.sessionID)
          else busySessions.add(event.properties.sessionID)
        }).pipe(
          Effect.catchDefect(() => Effect.void),
          Effect.catch(() => Effect.void),
        ),
      ),
      fork,
    )
  })
}
