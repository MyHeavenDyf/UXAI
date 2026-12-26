import { afterEach, describe, expect } from "bun:test"
import { Effect, Exit, Layer, Scope } from "effect"
import { eq } from "drizzle-orm"
import { Bus } from "@/bus"
import { Schedule } from "@/schedule/schedule"
import type { Provider } from "@/provider/provider"
import type { SessionPrompt } from "@/session/prompt"
import { ProviderID, ModelID } from "@/provider/schema"
import { ScheduleRunID, type ScheduleID } from "@/schedule/schema"
import { ScheduleRunTable, ScheduleTaskTable } from "@/schedule/schedule.sql"
import { tick, reapStale } from "@/schedule/worker"
import { Session } from "@/session/session"
import { InstanceState } from "@/effect/instance-state"
import { Database } from "@/storage/db"
import type { MessageV2 } from "@/session/message-v2"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Schedule.defaultLayer, Session.defaultLayer, Bus.layer))

afterEach(async () => {
  await disposeAllInstances()
})

// Stub prompt service: the worker logic under test is claim/skip/advance/
// expiry, not the LLM loop (covered by session prompt tests)。
// promptedModels 捕获每次 prompt 收到的 model —— 验证默认模型任务的
// 兜底解析结果被显式下发(「解放默认模型」的接线证明)。
const promptedModels: Array<{ providerID: string; modelID: string } | undefined> = []
const stubPrompts: SessionPrompt.Interface = {
  cancel: () => Effect.succeed(true),
  prompt: (input) =>
    Effect.sync(() => {
      promptedModels.push(input.model)
      return {} as MessageV2.WithParts
    }),
  loop: () => Effect.succeed({} as MessageV2.WithParts),
  continue: () => Effect.succeed({} as MessageV2.WithParts),
  shell: () => Effect.succeed({} as MessageV2.WithParts),
  command: () => Effect.succeed({} as MessageV2.WithParts),
  resolvePromptParts: (template) => Effect.succeed([{ type: "text", text: template }]),
}

// 悬挂版 stub:prompt 永不返回。验证两件事:执行中(未 finish)时 run 行已带
// session_id(会话头闹钟入口靠它,立即执行后盯着会话看时按钮就在);run 被中断
// (实例销毁/进程退出,finish 回填不会执行)后,会话创建时的早写仍保得住归属。
const hangingPrompts: SessionPrompt.Interface = {
  ...stubPrompts,
  prompt: () => Effect.never,
}

// Stub provider: runTask 建会话前只调 defaultModel(未配置模型任务的兜底解析,
// 见 worker 内注释),其余方法不在 worker 路径上,stub 为不可达。
const unreachable = () => Effect.die(new Error("not used by schedule worker"))
const stubProvider: Provider.Interface = {
  list: unreachable,
  getProvider: unreachable,
  getModel: unreachable,
  getTitleModel: unreachable,
  getLanguage: unreachable,
  closest: unreachable,
  getSmallModel: unreachable,
  defaultModel: () => Effect.succeed({ providerID: ProviderID.make("stub"), modelID: ModelID.make("stub-model") }),
  probeEndpoint: unreachable,
}

// 默认模型解析失败的 stub:模拟打包桌面端(无用户 config / 无 model.json)下
// defaultModel 抛错的场景。
const failingProvider: Provider.Interface = {
  ...stubProvider,
  defaultModel: () => Effect.die(new Error("no providers found")),
}

const runs = (taskID: ScheduleID) =>
  Database.use((db) => db.select().from(ScheduleRunTable).where(eq(ScheduleRunTable.task_id, taskID)).all())

const task = (id: ScheduleID) =>
  Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, id)).get())

const forceDue = (id: ScheduleID) =>
  Database.use((db) =>
    db.update(ScheduleTaskTable).set({ next_run_at: Date.now() - 1000 }).where(eq(ScheduleTaskTable.id, id)).run(),
  )

const dailyTask = (schedule: Schedule.Interface, prompt: string, name?: string) =>
  schedule.create({ name, prompt, schedule_kind: "daily", time: "23:59", source: "user" })

const runTick = (schedule: Schedule.Interface, provider: Provider.Interface = stubProvider) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const bus = yield* Bus.Service
    const directory = yield* InstanceState.directory
    const state = { directory, active: new Set<string>(), workerScope: yield* Scope.make() }
    yield* tick({ bus, schedule, sessions, prompts: stubPrompts, provider }, state)
    yield* Effect.sleep(100)
    yield* Scope.close(state.workerScope, Exit.void)
  })

describe("schedule.worker", () => {
  it.instance("claims a due task, executes it and advances next_run_at", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "hello", "tick-test")
      forceDue(info.id)

      yield* runTick(schedule)

      const after = task(info.id)
      expect(after?.last_run_at).toBeGreaterThan(0)
      // daily 23:59:下次执行必然在未来(今天 23:59 或明天)
      expect(after?.next_run_at).toBeGreaterThan(Date.now())
      const taskRuns = runs(info.id)
      expect(taskRuns).toHaveLength(1)
      expect(taskRuns[0]?.status).toBe("success")
      expect(taskRuns[0]?.session_id).toBeTruthy()
      // 任务未配置模型 → worker 用 provider.defaultModel() 兜底解析并显式下发
      expect(promptedModels.at(-1)).toEqual({ providerID: "stub", modelID: "stub-model" })
    }),
  )

  it.instance("run row carries session_id while the prompt executes, and keeps it after interruption", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "hanging prompt")
      forceDue(info.id)

      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const directory = yield* InstanceState.directory
      const state = { directory, active: new Set<string>(), workerScope: yield* Scope.make() }
      yield* tick({ bus, schedule, sessions, prompts: hangingPrompts, provider: stubProvider }, state)
      yield* Effect.sleep(100)

      // prompt 悬挂中:run 已是 running,但 session_id 已在会话创建时回填
      const mid = runs(info.id)[0]
      expect(mid?.status).toBe("running")
      expect(mid?.session_id).toBeTruthy()

      // 中断执行(实例销毁/进程退出):finish 阶段的回填不会运行,早写的归属仍在
      yield* Scope.close(state.workerScope, Exit.void)
      expect(runs(info.id)[0]?.session_id).toBe(mid?.session_id)
    }),
  )

  it.instance("skips a claim while a previous run is still running", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "hello")
      forceDue(info.id)
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values({ id: ScheduleRunID.ascending(), task_id: info.id, status: "running", started_at: Date.now() })
          .run(),
      )

      yield* runTick(schedule)

      const taskRuns = runs(info.id)
      expect(taskRuns).toHaveLength(2)
      expect(taskRuns.some((run) => run.status === "skipped")).toBe(true)
      // The young in-flight run stays untouched: reaping only targets stale rows.
      expect(taskRuns.some((run) => run.status === "running")).toBe(true)
    }),
  )

  it.instance("one-shot task pauses after its single run", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* schedule.create({
        prompt: "once only",
        schedule_kind: "once",
        run_at: new Date(Date.now() + 60_000).toISOString(),
        source: "user",
      })
      forceDue(info.id)

      yield* runTick(schedule)

      expect(task(info.id)?.status).toBe("paused")
      expect(runs(info.id)[0]?.status).toBe("success")
    }),
  )

  it.instance("expires tasks past their expires_at", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "expired")
      Database.use((db) =>
        db
          .update(ScheduleTaskTable)
          .set({ expires_at: Date.now() - 1000, next_run_at: Date.now() - 2000 })
          .where(eq(ScheduleTaskTable.id, info.id))
          .run(),
      )

      yield* runTick(schedule)

      expect(task(info.id)?.status).toBe("paused")
      expect(runs(info.id)).toHaveLength(0)
    }),
  )

  it.instance("fails the run without creating a session when default model resolution fails", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "no default model", "blank-repro")
      forceDue(info.id)

      yield* runTick(schedule, failingProvider)

      const taskRuns = runs(info.id)
      expect(taskRuns).toHaveLength(1)
      expect(taskRuns[0]?.status).toBe("error")
      // 关键回归断言:失败发生在 sessions.create 之前 —— 不再留下"会话已建、
      // 消息为空"的空白会话(执行历史也不可跳转)
      expect(taskRuns[0]?.session_id).toBeNull()
      expect(taskRuns[0]?.error).toContain("no providers found")
    }),
  )

  it.instance("reaps running rows past their task's timeout, leaves younger ones alone", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const shortTimeout = yield* schedule.create({
        prompt: "crashed",
        schedule_kind: "daily",
        time: "23:59",
        source: "user",
        timeout_ms: 1000,
      })
      const defaultTimeout = yield* schedule.create({
        prompt: "slow but alive",
        schedule_kind: "daily",
        time: "23:59",
        source: "user",
      })
      Database.use((db) => {
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: shortTimeout.id,
            status: "running",
            started_at: Date.now() - 6 * 60 * 1000,
          })
          .run()
        // Six minutes old, but the task's timeout is 15 minutes: a live run,
        // must NOT be reaped.
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: defaultTimeout.id,
            status: "running",
            started_at: Date.now() - 6 * 60 * 1000,
          })
          .run()
      })

      const directory = yield* InstanceState.directory
      yield* reapStale(directory, Date.now())

      expect(runs(shortTimeout.id)[0]?.status).toBe("error")
      expect(runs(shortTimeout.id)[0]?.error).toBe("run abandoned (owner did not finish)")
      expect(runs(defaultTimeout.id)[0]?.status).toBe("running")
    }),
  )
})
