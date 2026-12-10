import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { Schedule } from "@/schedule/schedule"
import { ScheduleID, ScheduleRunID } from "@/schedule/schema"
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
})
