import { afterEach, describe, expect } from "bun:test"
import path from "node:path"
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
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
import { MessageID, PartID } from "@/session/schema"
import { scheduledResources } from "@/schedule/insight-resources"
import { InstanceState } from "@/effect/instance-state"
import { Database } from "@/storage/db"
import type { MessageV2 } from "@/session/message-v2"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Schedule.defaultLayer, Session.defaultLayer, Bus.layer))

afterEach(async () => {
  prompts.length = 0
  await disposeAllInstances()
})

// Stub prompt service: the worker logic under test is claim/skip/advance/
// expiry, not the LLM loop (covered by session prompt tests)。
const prompts: SessionPrompt.PromptInput[] = []
const stubPrompts: SessionPrompt.Interface = {
  cancel: () => Effect.succeed(true),
  prompt: (input) =>
    Effect.sync(() => {
      prompts.push(input)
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
// (实例销毁/进程退出)时,finalizer 仍把 run 行落终态 error,且会话创建时的
// 早写归属保得住。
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

const runTick = (schedule: Schedule.Interface, provider: Provider.Interface = stubProvider, service = stubPrompts) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const bus = yield* Bus.Service
    const directory = yield* InstanceState.directory
    const state = { directory, active: new Set<string>(), workerScope: yield* Scope.make() }
    yield* tick({ bus, schedule, sessions, prompts: service, provider }, state)
    yield* Effect.sleep(10).pipe(Effect.repeat({ while: () => state.active.size > 0, times: 150 }))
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
      expect(prompts.at(-1)?.model).toEqual({
        providerID: ProviderID.make("stub"),
        modelID: ModelID.make("stub-model"),
      })
      expect(prompts.at(-1)?.system).toBeUndefined()
    }),
  )

  it.instance("gives each Insight run its own delivery directory without changing the task text", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const directory = yield* InstanceState.directory
      const prompt = "每天 08:30 生成 HTML 日报并维护历史索引"
      const info = yield* schedule.create({
        agent: "octo_insight",
        prompt,
        schedule_kind: "daily",
        time: "08:30",
        source: "user",
      })
      forceDue(info.id)
      yield* runTick(schedule)
      forceDue(info.id)
      yield* runTick(schedule)

      expect(task(info.id)?.prompt).toBe(prompt)
      const history = runs(info.id)
      expect(history).toHaveLength(2)
      expect(history[0].session_id).not.toBe(history[1].session_id)
      expect(prompts).toHaveLength(2)
      for (const input of prompts) {
        expect(history.map((run) => run.session_id)).toContain(input.sessionID)
        expect(input.parts).toEqual([{ type: "text", text: prompt }])
        expect(input.system).toContain(path.join(directory, ".octo", input.sessionID, "outputs"))
        expect(input.system).toContain("不要再次调用 schedule_create")
        expect(input.system).toContain("交付副本")
      }
    }),
  )

  it.instance("delivers only this run's completed local cards, retaining the final version and original files", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const sessions = yield* Session.Service
      const directory = yield* InstanceState.directory
      const daily = path.join(directory, ".octo", "octo-radar", "dailies", "daily.html")
      const index = path.join(directory, ".octo", "octo-radar", "INDEX.md")
      const other = path.join(directory, ".octo", "ses_other", "outputs")
      const info = yield* schedule.create({
        agent: "octo_insight",
        prompt: "daily report",
        schedule_kind: "daily",
        time: "08:30",
        source: "user",
      })
      forceDue(info.id)
      yield* runTick(schedule, stubProvider, {
        ...stubPrompts,
        prompt: (input) =>
          Effect.gen(function* () {
            const sessionID = input.sessionID
            const outputs = path.join(directory, ".octo", sessionID, "outputs")
            yield* Effect.promise(async () => {
              await mkdir(path.dirname(daily), { recursive: true })
              await mkdir(outputs, { recursive: true })
              await mkdir(other, { recursive: true })
              await writeFile(path.join(other, "other.md"), "private")
              await symlink(other, path.join(directory, "alias"), "junction")
              await writeFile(daily, "draft")
              await writeFile(index, "index")
              await writeFile(path.join(directory, "INDEX.md"), "index")
              await writeFile(path.join(directory, "ignored.html"), "not a card")
              await writeFile(path.join(directory, "broken.html"), '<img src="./missing.png">')
              await writeFile(path.join(directory, "linked.html"), '<img src="alias/report.png">')
              await writeFile(path.join(directory, "chart.html"), '<img src="chart.png">')
              await writeFile(path.join(directory, "chart.png"), "local chart")
              await writeFile(path.join(other, "report.png"), "private")
              await writeFile(path.join(directory, "script.py"), "script")
              await writeFile(path.join(outputs, "daily.html"), "existing")
            })
            const message = yield* sessions.updateMessage({
              id: MessageID.ascending(),
              sessionID,
              role: "assistant",
              parentID: MessageID.ascending(),
              agent: "octo_insight",
              mode: "octo_insight",
              modelID: ModelID.make("stub"),
              providerID: ProviderID.make("stub"),
              time: { created: 2, completed: 3 },
              path: { cwd: directory, root: directory },
              cost: 0,
              tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            const add = (tool: string, filepath: string) =>
              sessions.updatePart({
                id: PartID.ascending(),
                messageID: message.id,
                sessionID,
                type: "tool",
                tool,
                callID: PartID.ascending(),
                state: {
                  status: "completed",
                  time: { start: 2, end: 3 },
                  title: "ok",
                  output: "",
                  input:
                    tool === "execute_tool"
                      ? { tool_name: "write", params: { filePath: filepath } }
                      : { filePath: filepath },
                  metadata: tool === "edit" ? { filediff: { file: filepath } } : { filepath },
                },
              })
            yield* add("execute_tool", daily)
            yield* Effect.promise(() => writeFile(daily, "final"))
            yield* add("edit", daily)
            yield* add("write", index)
            yield* add("write", path.join(outputs, "daily.html"))
            yield* add("write", path.join(directory, "script.py"))
            yield* add("write", path.join(directory, "missing.md"))
            yield* add("write", path.join(directory, "INDEX.md"))
            yield* add("write", path.join(other, "other.md"))
            yield* add("write", path.join(directory, "alias", "other.md"))
            yield* add("bash", path.join(directory, "ignored.html"))
            yield* add("write", path.join(directory, "chart.html"))
            yield* add("write", path.join(directory, "broken.html"))
            yield* add("write", path.join(directory, "linked.html"))
            return { info: message, parts: [] }
          }),
      })
      const run = runs(info.id)[0]
      expect(run.status).toBe("success")
      if (!run.session_id) throw new Error("missing execution session")
      expect(scheduledResources.has(run.session_id)).toBe(false)
      const outputs = path.join(directory, ".octo", run.session_id, "outputs")
      expect((yield* Effect.promise(() => readdir(outputs))).sort()).toEqual([
        "INDEX.md",
        expect.stringMatching(/^chart-/),
        "daily (2).html",
        "daily.html",
      ])
      const copy = path.join(outputs, "daily (2).html")
      expect(yield* Effect.promise(() => readFile(copy, "utf8"))).toBe("final")
      expect(yield* Effect.promise(() => readFile(daily, "utf8"))).toBe("final")
      expect(yield* Effect.promise(() => readFile(path.join(outputs, "daily.html"), "utf8"))).toBe("existing")
      const saved = yield* sessions.messages({ sessionID: run.session_id })
      const paths = saved.flatMap((m) =>
        m.parts.flatMap((p) =>
          p.type === "tool" && p.state.status === "completed" ? [p.state.metadata.filepath] : [],
        ),
      )
      expect(paths.slice(0, 4)).toEqual([copy, copy, path.join(outputs, "INDEX.md"), path.join(outputs, "daily.html")])
      expect(paths.slice(-2)).toEqual([path.join(directory, "broken.html"), path.join(directory, "linked.html")])
      const chart = paths.at(-3)
      if (typeof chart !== "string") throw new Error("missing chart path")
      expect(path.dirname(path.dirname(chart))).toBe(outputs)
      expect(path.basename(chart)).toBe("chart.html")
      expect(yield* Effect.promise(() => readFile(path.join(path.dirname(chart), "chart.png"), "utf8"))).toBe("local chart")
    }),
  )

  it.instance("leaves Design runs free of Insight delivery instructions", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* schedule.create({
        agent: "octo_make",
        prompt: "design",
        schedule_kind: "daily",
        time: "08:30",
        source: "user",
      })
      forceDue(info.id)
      yield* runTick(schedule)
      expect(prompts.at(-1)?.agent).toBe("octo_make")
      expect(prompts.at(-1)?.system).toBeUndefined()
    }),
  )

  it.instance("run row carries session_id while the prompt executes, and lands a terminal state when interrupted", () =>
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

      // 中断执行(实例销毁/进程退出):finalizer 保证 run 行落终态而非永远
      // "running"(否则前端"执行中"卡死、runNow 被"任务正在执行中"拒绝),
      // 会话创建时早写的归属仍在。
      yield* Scope.close(state.workerScope, Exit.void)
      const after = runs(info.id)[0]
      expect(after?.status).toBe("error")
      expect(after?.error).toContain("interrupted")
      expect(after?.session_id).toBe(mid?.session_id)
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
      expect(taskRuns.some((run) => run.status === "running")).toBe(true)
    }),
  )

  it.instance("records the run session before the prompt runs", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "hello")
      forceDue(info.id)
      let observed: string | undefined
      const observing: SessionPrompt.Interface = {
        ...stubPrompts,
        prompt: () =>
          Effect.sync(() => {
            observed = String(runs(info.id)[0]?.session_id ?? "")
            return {} as MessageV2.WithParts
          }),
      }
      yield* runTick(schedule, stubProvider, observing)
      expect(observed).toBeTruthy()
      const run = runs(info.id)[0]
      expect(String(run?.session_id)).toBe(observed!)
      expect(run?.session_id).toBeTruthy()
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

  it.instance("keeps a run in history past its legacy timeout until the prompt completes", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* schedule.create({
        prompt: "slow prompt",
        schedule_kind: "daily",
        time: "23:59",
        source: "user",
        timeout_ms: 1,
      })
      forceDue(info.id)
      const observed: string[] = []
      yield* runTick(schedule, stubProvider, {
        ...stubPrompts,
        prompt: (input) =>
          Effect.gen(function* () {
            yield* Effect.sleep(30)
            const history = yield* Schedule.history()
            observed.push(...history.filter((run) => run.session_id === input.sessionID).map((run) => run.status))
            return yield* stubPrompts.prompt(input)
          }),
      })
      expect(observed).toEqual(["running"])
      expect((yield* Schedule.history()).map((run) => run.status)).toEqual(["success"])
    }),
  )

  it.instance("keeps legacy runs without an owner pid running regardless of age", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "legacy run")
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: info.id,
            status: "running",
            started_at: Date.now() - 24 * 60 * 60 * 1000,
          })
          .run(),
      )

      const directory = yield* InstanceState.directory
      expect(yield* reapStale(directory, Date.now())).toEqual([])
      expect(runs(info.id)[0]?.status).toBe("running")
    }),
  )

  it.instance("reaps running rows whose owner process is gone immediately, leaves live owners alone", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const deadOwner = yield* dailyTask(schedule, "dead owner")
      const liveOwner = yield* dailyTask(schedule, "live owner")
      const exited = Bun.spawnSync(["sleep", "0"])
      Database.use((db) => {
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: deadOwner.id,
            status: "running",
            started_at: Date.now(),
            owner_pid: exited.pid,
          })
          .run()
        // owner 是本进程(还活着):即使 started_at 很老也不能误收。
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: liveOwner.id,
            status: "running",
            started_at: Date.now() - 30 * 60 * 1000,
            owner_pid: process.pid,
          })
          .run()
      })

      const directory = yield* InstanceState.directory
      const reaped = yield* reapStale(directory, Date.now())

      expect(runs(deadOwner.id)[0]?.status).toBe("error")
      expect(runs(deadOwner.id)[0]?.error).toBe("run abandoned (owner process exited)")
      expect(runs(liveOwner.id)[0]?.status).toBe("running")
      expect(reaped.map((row) => row.task_id)).toEqual([deadOwner.id])
    }),
  )

  it.instance("broadcasts RunFinished for reaped rows so the frontend unlocks", () =>
    Effect.gen(function* () {
      const schedule = yield* Schedule.Service
      const info = yield* dailyTask(schedule, "orphan")
      const exited = Bun.spawnSync(["sleep", "0"])
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values({
            id: ScheduleRunID.ascending(),
            task_id: info.id,
            status: "running",
            started_at: Date.now(),
            owner_pid: exited.pid,
          })
          .run(),
      )

      const bus = yield* Bus.Service
      const finished: Array<{ taskID: string; status: string; error?: string }> = []
      const off = yield* bus.subscribeCallback(Schedule.Event.RunFinished, (event) =>
        finished.push({ taskID: event.properties.taskID, status: event.properties.status, error: event.properties.error }),
      )

      const sessions = yield* Session.Service
      const directory = yield* InstanceState.directory
      const state = { directory, active: new Set<string>(), workerScope: yield* Scope.make() }
      yield* tick({ bus, schedule, sessions, prompts: stubPrompts, provider: stubProvider }, state)

      // subscribeCallback 回调经 PubSub 异步送达,等一拍再断言。
      yield* Effect.sleep(50)
      expect(finished).toEqual([
        { taskID: info.id, status: "error", error: "run abandoned (owner process exited)" },
      ])
      off()
    }),
  )
})
