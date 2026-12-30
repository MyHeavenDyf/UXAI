import { afterEach, describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { eq } from "drizzle-orm"
import { Schedule } from "@/schedule/schedule"
import { ScheduleID, ScheduleRunID } from "@/schedule/schema"
import { SessionID } from "@/session/schema"
import { ScheduleRunTable, ScheduleTaskTable } from "@/schedule/schedule.sql"
import { Database } from "@/storage/db"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Schedule.defaultLayer)

afterEach(async () => {
  await disposeAllInstances()
})

const row = (id: ScheduleID) =>
  Database.use((db) => db.select().from(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, id)).get())

describe("schedule", () => {
  it.instance("create persists a daily task with normalized spec and future next run", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        name: "daily build check",
        prompt: "run bun typecheck and report failures",
        schedule_kind: "daily",
        time: "9:05",
        source: "user",
      })
      expect(info.id.startsWith("sch_")).toBe(true)
      // 09:05 已过则顺延到明天;永远在未来
      expect(info.next_run_at).toBeGreaterThan(Date.now())
      expect(info.schedule).toEqual({ kind: "daily", time: "09:05" })
      // daily 自动过期 90 天
      expect(info.expires_at).toBeGreaterThan(Date.now() + 89 * 24 * 60 * 60 * 1000)
      expect(info.permission?.length).toBeGreaterThan(0)

      const stored = row(info.id)
      expect(stored?.prompt).toBe("run bun typecheck and report failures")
      expect(stored?.status).toBe("enabled")
      expect(stored?.schedule).toEqual({ kind: "daily", time: "09:05" })
    }),
  )

  it.instance("create supports weekly and monthly with explicit day fields", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const weekly = yield* svc.create({
        prompt: "weekly report",
        schedule_kind: "weekly",
        days: [5, 1, 5],
        time: "09:30",
        source: "user",
      })
      expect(weekly.schedule).toEqual({ kind: "weekly", days: [1, 5], time: "09:30" })
      expect(weekly.expires_at).toBeGreaterThan(Date.now() + 181 * 24 * 60 * 60 * 1000)

      const monthly = yield* svc.create({
        prompt: "monthly audit",
        schedule_kind: "monthly",
        day: 15,
        time: "09:30",
        source: "user",
      })
      expect(monthly.schedule).toEqual({ kind: "monthly", day: 15, time: "09:30" })
      expect(monthly.expires_at).toBeGreaterThan(Date.now() + 364 * 24 * 60 * 60 * 1000)
    }),
  )

  it.instance("create rejects incomplete or invalid specs with typed errors", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const missingTime = yield* svc
        .create({ prompt: "x", schedule_kind: "daily", source: "user" })
        .pipe(Effect.flip)
      expect(missingTime instanceof Schedule.InvalidError).toBe(true)
      expect(missingTime.message).toContain("requires time")

      const missingDays = yield* svc
        .create({ prompt: "x", schedule_kind: "weekly", time: "09:00", source: "user" })
        .pipe(Effect.flip)
      expect(missingDays.message).toContain("requires days")

      const badDay = yield* svc
        .create({ prompt: "x", schedule_kind: "monthly", day: 32, time: "09:00", source: "user" })
        .pipe(Effect.flip)
      expect(badDay.message).toContain("1-31")

      const pastOnce = yield* svc
        .create({ prompt: "x", schedule_kind: "once", run_at: "2020-01-01T09:00:00", source: "user" })
        .pipe(Effect.flip)
      expect(pastOnce.message).toContain("future")

      const tooFast = yield* svc
        .create({ prompt: "x", schedule_kind: "interval", seconds: 30, source: "user" })
        .pipe(Effect.flip)
      expect(tooFast.message).toContain(">= 60")

      const neverCron = yield* svc
        .create({ prompt: "x", schedule_kind: "cron", expr: "0 0 30 2 *", source: "user" })
        .pipe(Effect.flip)
      expect(neverCron.message).toContain("never fires")
    }),
  )

  it.instance("list returns tasks for the current directory only", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      yield* svc.create({ prompt: "a", schedule_kind: "daily", time: "08:00", source: "user" })
      yield* svc.create({ prompt: "b", schedule_kind: "weekly", days: [1], time: "09:00", source: "user" })
      const tasks = yield* svc.list()
      expect(tasks).toHaveLength(2)
      expect(tasks.every((task) => task.prompt === "a" || task.prompt === "b")).toBe(true)
    }),
  )

  it.instance("remove deletes the task but keeps run rows as audit trail", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
      })
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values({ id: ScheduleRunID.ascending(), task_id: info.id, status: "success", started_at: 1 })
          .run(),
      )
      yield* svc.remove(info.id)
      expect(row(info.id)).toBeUndefined()
      const runs = Database.use((db) =>
        db.select().from(ScheduleRunTable).where(eq(ScheduleRunTable.task_id, info.id)).all(),
      )
      expect(runs).toHaveLength(1)

      const missing = yield* svc.remove(ScheduleID.descending(info.id)).pipe(Effect.flip)
      expect(missing.name).toBe("NotFoundError")
    }),
  )

  it.instance("pause stops scheduling without deleting the task", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
      })
      yield* svc.pause({ id: info.id, reason: "expired" })
      expect(row(info.id)?.status).toBe("paused")
    }),
  )

  it.instance("runNow pulls the next run forward to now for enabled tasks", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
      })
      expect(row(info.id)?.next_run_at).toBeGreaterThan(Date.now())
      const result = yield* Schedule.runNow(info.id)
      expect(result.ok).toBe(true)
      const after = row(info.id)
      expect(after?.next_run_at).toBeLessThanOrEqual(Date.now())
      expect(after?.status).toBe("enabled")
    }),
  )

  it.instance("runNow rejects paused, expired, running and unknown tasks", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
      })
      yield* svc.pause({ id: info.id, reason: "expired" })
      const paused = yield* Schedule.runNow(info.id).pipe(Effect.flip)
      expect(paused.message).toContain("已暂停")

      Database.use((db) =>
        db
          .update(ScheduleTaskTable)
          .set({ status: "enabled", expires_at: 1 })
          .where(eq(ScheduleTaskTable.id, info.id))
          .run(),
      )
      const expired = yield* Schedule.runNow(info.id).pipe(Effect.flip)
      expect(expired.message).toContain("计划时间已过")

      Database.use((db) =>
        db
          .update(ScheduleTaskTable)
          .set({ expires_at: Date.now() + 60_000 })
          .where(eq(ScheduleTaskTable.id, info.id))
          .run(),
      )
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values({ id: ScheduleRunID.ascending(), task_id: info.id, status: "running", started_at: Date.now() })
          .run(),
      )
      const running = yield* Schedule.runNow(info.id).pipe(Effect.flip)
      expect(running.message).toContain("正在执行")

      const missing = yield* Schedule.runNow(ScheduleID.descending()).pipe(Effect.flip)
      expect(missing.message).toContain("任务不存在")
    }),
  )

  it.instance("resending an unchanged schedule on an edit still works after a once task fired", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "once",
        schedule_kind: "once",
        run_at: new Date(Date.now() + 60_000).toISOString(),
        source: "user",
      })
      // The task has fired: its stored run_at is in the past.
      const past = Date.now() - 60_000
      Database.use((db) =>
        db
          .update(ScheduleTaskTable)
          .set({ schedule: { kind: "once", run_at: past }, next_run_at: past, last_run_at: past })
          .where(eq(ScheduleTaskTable.id, info.id))
          .run(),
      )
      // The edit dialog resends the whole spec; an unchanged spec is a no-op.
      const updated = yield* svc.update(info.id, {
        prompt: "once",
        schedule_kind: "once",
        run_at: new Date(past).toISOString(),
      })
      expect(updated.schedule).toEqual({ kind: "once", run_at: past })
      expect(updated.next_run_at).toBe(past)
      // A changed spec is still validated.
      const changed = yield* svc
        .update(info.id, { schedule_kind: "once", run_at: "2020-01-01T00:00:00" })
        .pipe(Effect.flip)
      expect(changed.message).toContain("future")
    }),
  )

  it.instance("rename updates the stored name and rejects empty or unknown input", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
      })
      const result = yield* Schedule.rename(info.id, "  周报  ")
      expect(result.ok).toBe(true)
      expect(row(info.id)?.name).toBe("周报")

      const blank = yield* Schedule.rename(info.id, "   ").pipe(Effect.flip)
      expect(blank.message).toContain("不能为空")

      const missing = yield* Schedule.rename(ScheduleID.descending(), "x").pipe(Effect.flip)
      expect(missing.message).toContain("任务不存在")
    }),
  )

  it.instance("update merges spec fields, recomputes next run and keeps status", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        name: "weekly",
        prompt: "a",
        schedule_kind: "weekly",
        days: [1, 3, 5],
        time: "09:00",
        source: "user",
      })
      const updated = yield* svc.update(info.id, { time: "23:30" })
      // 只改时间:星期保留,时间规范化,下一次运行严格在未来
      expect(updated.schedule).toEqual({ kind: "weekly", days: [1, 3, 5], time: "23:30" })
      expect(updated.next_run_at).toBeGreaterThan(Date.now())
      expect(updated.name).toBe("weekly")
      expect(updated.status).toBe("enabled")
      expect(row(info.id)?.schedule).toEqual({ kind: "weekly", days: [1, 3, 5], time: "23:30" })

      // kind 切换:重置过期窗口;days 对 daily 无意义被丢弃
      const daily = yield* svc.update(info.id, { schedule_kind: "daily", time: "08:00" })
      expect(daily.schedule).toEqual({ kind: "daily", time: "08:00" })
      expect(daily.expires_at).toBeGreaterThan(Date.now() + 89 * 24 * 60 * 60 * 1000)
    }),
  )

  it.instance("update keeps fired once tasks editable and supports null model clear", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "once",
        run_at: new Date(Date.now() + 60_000).toISOString(),
        source: "user",
        model: Schema.decodeUnknownSync(Schedule.Model)({ providerID: "prov", modelID: "model" }),
      })
      // 单次任务已消费:直接置 paused + run_at 留在过去
      Database.use((db) =>
        db.update(ScheduleTaskTable).set({ status: "paused" }).where(eq(ScheduleTaskTable.id, info.id)).run(),
      )
      // 只改文案不做计划校验——已过去的 run_at 不阻断
      const renamed = yield* svc.update(info.id, { prompt: "b", model: null })
      expect(renamed.prompt).toBe("b")
      expect(renamed.model).toBeUndefined()
      expect(renamed.status).toBe("paused")

      // 给出新的 run_at 才重新调度
      const rescheduled = yield* svc.update(info.id, {
        schedule_kind: "once",
        run_at: new Date(Date.now() + 120_000).toISOString(),
      })
      expect(rescheduled.schedule).toEqual({ kind: "once", run_at: rescheduled.next_run_at })
      expect(rescheduled.next_run_at).toBeGreaterThan(Date.now())
    }),
  )

  it.instance("update rejects invalid schedules, blank prompt and unknown tasks", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        prompt: "a",
        schedule_kind: "weekly",
        days: [1],
        time: "09:00",
        source: "user",
      })
      // 换 kind 到 interval:存量 spec 没有 seconds 可继承 → 缺必填字段
      const badKind = yield* svc.update(info.id, { schedule_kind: "interval" }).pipe(Effect.flip)
      expect(badKind.message).toContain("requires seconds")

      const blank = yield* svc.update(info.id, { prompt: "   " }).pipe(Effect.flip)
      expect(blank.message).toContain("任务内容不能为空")

      const missing = yield* svc.update(ScheduleID.descending(), { name: "x" }).pipe(Effect.flip)
      expect(missing.name).toBe("NotFoundError")
    }),
  )

  it.instance("history includes active runs older than the 200 most recent runs", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const active = yield* svc.create({ prompt: "long", schedule_kind: "daily", time: "08:00", source: "user" })
      const other = yield* svc.create({ prompt: "short", schedule_kind: "daily", time: "09:00", source: "user" })
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values([
            { id: ScheduleRunID.ascending(), task_id: active.id, status: "running", started_at: 1 },
            ...Array.from({ length: 201 }, (_, i) => ({
              id: ScheduleRunID.ascending(),
              task_id: other.id,
              status: "success" as const,
              started_at: i + 2,
            })),
          ])
          .run(),
      )
      const history = yield* Schedule.history()
      expect(history).toHaveLength(201)
      expect(history.at(-1)).toMatchObject({ task_id: active.id, status: "running" })
      expect(history.at(-2)?.started_at).toBe(3)
    }),
  )

  it.instance("history returns each run's session_id and the task's agent for surface routing", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        name: "hist",
        prompt: "a",
        schedule_kind: "daily",
        time: "08:00",
        source: "user",
        agent: "octo_make",
      })
      const sessionID = SessionID.descending()
      Database.use((db) =>
        db
          .insert(ScheduleRunTable)
          .values([
            { id: ScheduleRunID.ascending(), task_id: info.id, status: "success", started_at: 10, session_id: sessionID },
            { id: ScheduleRunID.ascending(), task_id: info.id, status: "error", started_at: 5, session_id: null },
          ])
          .run(),
      )
      const runs = yield* Schedule.history()
      const mine = runs.filter((run) => run.name === "hist")
      expect(mine).toHaveLength(2)
      expect(mine.every((run) => run.task_id === info.id)).toBe(true)
      expect(mine.find((run) => run.started_at === 10)?.session_id).toBe(sessionID)
      expect(mine.find((run) => run.started_at === 5)?.session_id).toBeNull()
      expect(mine.every((run) => run.agent === "octo_make")).toBe(true)
    }),
  )
})
