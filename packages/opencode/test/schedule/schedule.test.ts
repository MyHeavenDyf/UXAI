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
  it.instance("create persists a cron task with future next run and 30-day expiry", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const info = yield* svc.create({
        name: "check builds",
        prompt: "run bun typecheck and report failures",
        schedule_kind: "cron",
        schedule: "*/5 * * * *",
        source: "user",
      })
      expect(info.id.startsWith("sch_")).toBe(true)
      expect(info.next_run_at).toBeGreaterThan(Date.now())
      expect(info.expires_at).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000)
      expect(info.permission?.length).toBeGreaterThan(0)

      const stored = row(info.id)
      expect(stored?.prompt).toBe("run bun typecheck and report failures")
      expect(stored?.status).toBe("enabled")
      expect(stored?.directory).toBe(info.directory)
    }),
  )

  it.instance("create rejects invalid specs with typed errors", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      const interval = yield* svc
        .create({ prompt: "x", schedule_kind: "interval", schedule: "30", source: "user" })
        .pipe(Effect.flip)
      expect(interval instanceof Schedule.InvalidError).toBe(true)
      expect(interval.message).toContain(">= 60")

      const once = yield* svc
        .create({ prompt: "x", schedule_kind: "once", schedule: String(Date.now() - 1000), source: "user" })
        .pipe(Effect.flip)
      expect(once instanceof Schedule.InvalidError).toBe(true)

      const cron = yield* svc
        .create({ prompt: "x", schedule_kind: "cron", schedule: "0 0 30 2 *", source: "user" })
        .pipe(Effect.flip)
      expect(cron instanceof Schedule.InvalidError).toBe(true)
    }),
  )

  it.instance("list returns tasks for the current directory only", () =>
    Effect.gen(function* () {
      const svc = yield* Schedule.Service
      yield* svc.create({ prompt: "a", schedule_kind: "interval", schedule: "3600", source: "user" })
      yield* svc.create({ prompt: "b", schedule_kind: "interval", schedule: "7200", source: "user" })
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
        schedule_kind: "interval",
        schedule: "3600",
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
        schedule_kind: "interval",
        schedule: "3600",
        source: "user",
      })
      yield* svc.pause({ id: info.id, reason: "expired" })
      expect(row(info.id)?.status).toBe("paused")
    }),
  )
})
