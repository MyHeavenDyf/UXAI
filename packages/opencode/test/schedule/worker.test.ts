import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Scope } from "effect"
import { eq } from "drizzle-orm"
import { pathToFileURL } from "url"
import { Bus } from "@/bus"
import { Schedule } from "@/schedule/schedule"
import type { SessionPrompt } from "@/session/prompt"
import { ScheduleRunID, type ScheduleID } from "@/schedule/schema"
import { ScheduleRunTable, ScheduleTaskTable } from "@/schedule/schedule.sql"
import { reapStale, scheduleAttachmentParts, tick } from "@/schedule/worker"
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
// expiry, not the LLM loop (covered by session prompt tests).
const stubPrompts: SessionPrompt.Interface = {
  cancel: () => Effect.void,
  prompt: () => Effect.succeed({} as MessageV2.WithParts),
  loop: () => Effect.succeed({} as MessageV2.WithParts),
  shell: () => Effect.succeed({} as MessageV2.WithParts),
  command: () => Effect.succeed({} as MessageV2.WithParts),
  resolvePromptParts: (template) => Effect.succeed([{ type: "text", text: template }]),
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

const runTick = (schedule: Schedule.Interface) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const bus = yield* Bus.Service
    const directory = yield* InstanceState.directory
    const state = { directory, active: new Set<string>(), workerScope: yield* Scope.make() }
    yield* tick({ bus, schedule, sessions, prompts: stubPrompts }, state)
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

// scheduleAttachmentParts:定时任务 @"附件行" → 普通发送 parts 结构(SPEC-INS-015)。
// 输入形态对齐 resolvePromptParts 的产物:text part(含附件行)+ 按 mime 分类处置的 FilePart。
const filePart = (name: string, mime: string, url = pathToFileURL(name).href) => ({
  type: "file" as const,
  url,
  filename: name,
  mime,
})

describe("scheduleAttachmentParts", () => {
  test("pdf/office 附件:剥离附件行、产 [附件] 清单、移除 FilePart", () => {
    const out = scheduleAttachmentParts([
      { type: "text", text: "每周总结\n@\"/tmp/report.pdf\"" },
      filePart("/tmp/report.pdf", "application/pdf"),
    ])
    expect(out).toEqual([
      { type: "text", text: "每周总结" },
      { type: "text", text: "[附件]\n- report.pdf: /tmp/report.pdf", synthetic: true },
    ])
  })

  test("图片附件:保留 FilePart、不进清单(走缩略图)", () => {
    const out = scheduleAttachmentParts([
      { type: "text", text: "看这张图\n@\"/tmp/a.png\"" },
      filePart("/tmp/a.png", "image/png"),
    ])
    expect(out).toEqual([{ type: "text", text: "看这张图" }, filePart("/tmp/a.png", "image/png")])
  })

  test("txt/md 附件:清单行 + 保留 text/plain FilePart(内联)", () => {
    const out = scheduleAttachmentParts([
      { type: "text", text: "总结\n@\"/tmp/notes.md\"" },
      filePart("/tmp/notes.md", "text/plain"),
    ])
    expect(out).toEqual([
      { type: "text", text: "总结" },
      { type: "text", text: "[附件]\n- notes.md: /tmp/notes.md", synthetic: true },
      filePart("/tmp/notes.md", "text/plain"),
    ])
  })

  test("执行时文件已不存在:附件行仍进清单(不静默丢失),无 FilePart", () => {
    const out = scheduleAttachmentParts([{ type: "text", text: "任务\n@\"/tmp/gone.pdf\"" }])
    expect(out).toEqual([
      { type: "text", text: "任务" },
      { type: "text", text: "[附件]\n- gone.pdf: /tmp/gone.pdf", synthetic: true },
    ])
  })

  test("相对路径附件:清单用 FilePart 解析后的绝对路径", () => {
    const out = scheduleAttachmentParts([
      { type: "text", text: "对比\n@\"notes/report.pdf\"" },
      filePart("notes/report.pdf", "application/pdf", pathToFileURL("/work/notes/report.pdf").href),
    ])
    expect(out).toEqual([
      { type: "text", text: "对比" },
      { type: "text", text: "[附件]\n- report.pdf: /work/notes/report.pdf", synthetic: true },
    ])
  })

  test("无附件:parts 原样(不插入清单块)", () => {
    const out = scheduleAttachmentParts([
      { type: "text", text: "纯文本任务" },
      { type: "agent", name: "octo_insight" },
    ])
    expect(out).toEqual([
      { type: "text", text: "纯文本任务" },
      { type: "agent", name: "octo_insight" },
    ])
  })
})
