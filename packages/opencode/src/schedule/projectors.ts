import { eq } from "drizzle-orm"
import { SyncEvent } from "@/sync"
import * as Schedule from "./schedule"
import { ScheduleTaskTable } from "./schedule.sql"

// Table writes for schedule SyncEvents. Runs cascade via the task_id FK.
export default [
  SyncEvent.project(Schedule.Event.Created, (db, data) => {
    db.insert(ScheduleTaskTable)
      .values(Schedule.toRow(data.info as Schedule.Info))
      .run()
  }),

  SyncEvent.project(Schedule.Event.Deleted, (db, data) => {
    db.delete(ScheduleTaskTable).where(eq(ScheduleTaskTable.id, data.taskID)).run()
  }),

  SyncEvent.project(Schedule.Event.Paused, (db, data) => {
    db.update(ScheduleTaskTable)
      .set({ status: "paused" })
      .where(eq(ScheduleTaskTable.id, data.taskID))
      .run()
  }),
]
