import * as Tool from "./tool"
import { Effect, Schema } from "effect"
import { Session } from "@/session/session"
import { Schedule } from "@/schedule/schedule"
import { ScheduleID } from "@/schedule/schema"
import { describeSchedule, next as nextOccurrence, validateSpec } from "@/schedule/cron"
import DESCRIPTION_CREATE from "./schedule_create.txt"
import DESCRIPTION_DELETE from "./schedule_delete.txt"
import DESCRIPTION_LIST from "./schedule_list.txt"

const CreateParameters = Schema.Struct({
  name: Schema.String.annotate({ description: "A short (3-5 words) name for the scheduled task" }),
  prompt: Schema.String.annotate({
    description:
      "The full, self-contained prompt to execute at each scheduled run. It runs unattended in a fresh session with no access to this conversation, so include exact paths and what to report back.",
  }),
  schedule_kind: Schema.Literals(["once", "interval", "cron"]).annotate({
    description:
      'once = run once at a future epoch-ms timestamp; interval = run every N seconds (minimum 60); cron = 5-field expression in the user\'s local timezone',
  }),
  schedule: Schema.String.annotate({
    description:
      'once: epoch-ms timestamp, e.g. "1765292400000"; interval: seconds, e.g. "3600"; cron: 5-field expression, e.g. "*/5 * * * *" or "0 9 * * 1-5"',
  }),
  agent: Schema.optional(Schema.String).annotate({
    description: "Agent name to run the task with; defaults to the current conversation's agent",
  }),
})

export const ScheduleCreateTool = Tool.define(
  "schedule_create",
  Effect.gen(function* () {
    const schedule = yield* Schedule.Service
    const sessions = yield* Session.Service

    const run = Effect.fn("ScheduleCreateTool.execute")(function* (
      params: Schema.Schema.Type<typeof CreateParameters>,
      ctx: Tool.Context,
    ) {
      const problem = validateSpec(params.schedule_kind, params.schedule)
      if (problem) return yield* Effect.fail(new Error(problem))
      const first = nextOccurrence(params.schedule_kind, params.schedule, Date.now())
      if (first === undefined) return yield* Effect.fail(new Error(`Schedule never fires: ${params.schedule}`))
      const summary = describeSchedule(params.schedule_kind, params.schedule)
      yield* ctx.ask({
        permission: "schedule",
        patterns: [summary],
        always: ["*"],
        metadata: {
          name: params.name,
          prompt: params.prompt,
          schedule: summary,
          next_run_at: new Date(first).toISOString(),
        },
      })
      const parent = yield* sessions.get(ctx.sessionID)
      const task = yield* schedule.create({
        name: params.name,
        prompt: params.prompt,
        schedule_kind: params.schedule_kind,
        schedule: params.schedule,
        // Default to the creating conversation's agent so runs land in the
        // same agent's session list (e.g. insight) and inherit its context.
        agent: params.agent ?? parent.agent ?? undefined,
        source: "agent",
        source_session_id: ctx.sessionID,
        // Frozen snapshot: inherited rules first, headless deny rules last so
        // they win evaluate()'s findLast.
        permission: [...(parent.permission ?? []), ...Schedule.HEADLESS_DENY],
      })
      return {
        title: `Scheduled: ${task.name}`,
        metadata: { taskId: task.id },
        output: [
          `task_id: ${task.id} (use schedule_delete with this id to remove it)`,
          `schedule: ${summary}`,
          `next run at: ${new Date(task.next_run_at).toISOString()}`,
        ].join("\n"),
      }
    })

    return {
      description: DESCRIPTION_CREATE,
      parameters: CreateParameters,
      execute: (params: Schema.Schema.Type<typeof CreateParameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)

const DeleteParameters = Schema.Struct({
  task_id: Schema.String.annotate({
    description: "The task_id returned by schedule_create or schedule_list",
  }),
})

export const ScheduleDeleteTool = Tool.define(
  "schedule_delete",
  Effect.gen(function* () {
    const schedule = yield* Schedule.Service

    const run = Effect.fn("ScheduleDeleteTool.execute")(function* (
      params: Schema.Schema.Type<typeof DeleteParameters>,
      ctx: Tool.Context,
    ) {
      if (!params.task_id.startsWith("sch_"))
        return yield* Effect.fail(
          new Error(`Invalid task_id: ${params.task_id}. Call schedule_list to find valid task ids.`),
        )
      const id = ScheduleID.descending(params.task_id)
      const task = yield* schedule.get(id).pipe(
        Effect.mapError(() => new Error(`Scheduled task not found: ${id}. Call schedule_list to find valid task ids.`)),
      )
      yield* ctx.ask({
        permission: "schedule",
        patterns: [id],
        always: ["*"],
        metadata: {
          name: task.name,
          prompt: task.prompt,
          schedule: describeSchedule(task.schedule_kind, task.schedule),
        },
      })
      yield* schedule.remove(id)
      return {
        title: `Deleted scheduled task: ${task.name}`,
        metadata: { taskId: id },
        output: `Deleted scheduled task ${id} (${task.name})`,
      }
    })

    return {
      description: DESCRIPTION_DELETE,
      parameters: DeleteParameters,
      execute: (params: Schema.Schema.Type<typeof DeleteParameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)

const ListParameters = Schema.Struct({})

export const ScheduleListTool = Tool.define(
  "schedule_list",
  Effect.gen(function* () {
    const schedule = yield* Schedule.Service

    const run = Effect.fn("ScheduleListTool.execute")(function* () {
      const tasks = yield* schedule.list()
      if (tasks.length === 0)
        return { title: "No scheduled tasks", metadata: { count: 0 }, output: "No scheduled tasks exist in this project." }
      const lines = tasks.map((task) => {
        const next =
          task.status === "enabled" ? new Date(task.next_run_at).toISOString() : "not scheduled (paused/completed)"
        return `- ${task.id} | ${task.name} | ${describeSchedule(task.schedule_kind, task.schedule)} | status: ${task.status} | next run: ${next}`
      })
      return {
        title: `Scheduled tasks (${tasks.length})`,
        metadata: { count: tasks.length },
        output: lines.join("\n"),
      }
    })

    return {
      description: DESCRIPTION_LIST,
      parameters: ListParameters,
      execute: () => run().pipe(Effect.orDie),
    }
  }),
)
