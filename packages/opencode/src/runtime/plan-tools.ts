import { Effect, Schema } from "effect"
import * as Tool from "@/tool/tool"
import { engineForSession } from "./engine"
import { TaskPlan, authorizePlanAccess, type PlanActor } from "./task-plan"
import { RuntimeSessionMap } from "./session-map"
import { RuntimeTurns } from "./runtime-registry"
import {
  claimBoardStep,
  completeBoardStep,
  createBoardPlan,
  failBoardStep,
  isBoardPlan,
  readyBoardPlan,
  statusBoardPlan,
} from "./plan-board"
import { taskBoardMode } from "./task-board"

/**
 * Durable plan tools, hosted by OctoAgent and exposed to DeepSeek Harness
 * through the tool bridge (eleventh review D-114).
 *
 * They used to be a DSH plugin that addressed the loopback task bridge
 * directly with a token handed to the model side. That made every plan
 * operation reachable by anything running inside the DSH process, with a
 * session id the caller chose itself. Hosting them here means:
 *
 * - the caller identity comes from the host's tool context, not from the model;
 * - an unknown session gets no tools at all (the tool bridge fails closed);
 * - the agent's ruleset and the product approval flow apply, like any other
 *   tool;
 * - `force` does not exist: a confirmation-gated side-effect step can only be
 *   released by the product API.
 */

const StepSpec = Schema.Struct({
  id: Schema.String.annotate({ description: "Unique step id inside the plan." }),
  title: Schema.String,
  prompt: Schema.optional(Schema.String).annotate({ description: "Self-contained task for the delegated agent." }),
  agent: Schema.optional(Schema.String).annotate({ description: "OctoAgent agent preset to delegate to." }),
  dependsOn: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Step ids that must succeed first.",
  }),
  sideEffect: Schema.optional(Schema.Boolean).annotate({
    description: "True when the step changes the outside world; it is never re-run automatically after an interruption.",
  }),
  verify: Schema.optional(Schema.Boolean).annotate({
    description: "Require an independent verification verdict before the step counts as accepted.",
  }),
  maxAttempts: Schema.optional(Schema.Number).annotate({ description: "Total attempts including the first." }),
})

const PlanIdParameters = Schema.Struct({ planId: Schema.String })
const PlanStepParameters = Schema.Struct({ planId: Schema.String, stepId: Schema.String })
const ClaimParameters = PlanStepParameters
const CompleteParameters = Schema.Struct({
  planId: Schema.String,
  stepId: Schema.String,
  fence: Schema.Number.annotate({ description: "The fence returned by octo_plan_claim." }),
  result: Schema.optional(Schema.Unknown),
  verification: Schema.optional(
    Schema.Struct({
      passed: Schema.Boolean,
      kind: Schema.optional(Schema.String).annotate({
        description:
          "Verdict kind: command | test | manual | external. Only command/test are accepted from the model; manual/external need a product sign-off.",
      }),
      command: Schema.optional(Schema.String),
      exitCode: Schema.optional(Schema.Number),
      detail: Schema.optional(Schema.String),
      evidence: Schema.optional(Schema.String),
      evidenceId: Schema.optional(Schema.String),
    }),
  ),
})
const FailParameters = Schema.Struct({
  planId: Schema.String,
  stepId: Schema.String,
  fence: Schema.Number,
  error: Schema.String,
})
const CheckpointParameters = Schema.Struct({
  planId: Schema.String,
  stepId: Schema.String,
  data: Schema.optional(Schema.Unknown),
  fence: Schema.optional(Schema.Number).annotate({
    description: "The fence returned by octo_plan_claim; required once the step is claimed.",
  }),
})
const MilestoneParameters = Schema.Struct({
  planId: Schema.String,
  name: Schema.String,
  data: Schema.optional(Schema.Unknown),
})
const CreateParameters = Schema.Struct({ title: Schema.String, steps: Schema.Array(StepSpec) })

/** Resolve the caller from the host tool context; never from model arguments. */
function actorOf(ctx: Tool.Context): PlanActor {
  const mapping = RuntimeSessionMap.byOctoSession(ctx.sessionID)
  if (!mapping) return {}
  return { octoSessionID: mapping.octoSessionID, dshSessionID: mapping.dshSessionID, directory: mapping.directory }
}

/** A refusal is a result, not a thrown error: the operation simply does not happen. */
function refuse(reason: string) {
  return Effect.succeed({
    title: "已拒绝",
    output: `拒绝执行：${reason}`,
    metadata: { refused: true },
  })
}

function ok(title: string, value: unknown) {
  return Effect.succeed({
    title,
    output: JSON.stringify(value ?? null),
    metadata: {},
  })
}

/** Authorize a plan operation; `ownerOnly` keeps resume/cancel with the owner. */
function denied(planId: string, ctx: Tool.Context, ownerOnly = false): string | undefined {
  const actor = actorOf(ctx)
  if (actor.octoSessionID === undefined && actor.dshSessionID === undefined) {
    return "plan tools refuse a caller without a product session"
  }
  const access = authorizePlanAccess(planId, actor, { ownerOnly })
  return access.ok ? undefined : access.reason
}

/**
 * M14 T1: every legacy-plan mutation is additionally gated on the caller's
 * engine. The DSH tool mask normally hides these tools from a native session,
 * but a missing or failed mask must not turn into a write path; the host
 * authority refuses the same calls.
 */
function nativePathDenied(ctx: Tool.Context): string | undefined {
  const actor = actorOf(ctx)
  if (actor.octoSessionID === undefined) return "plan tools refuse a caller without a product session"
  if (engineForSession(actor.octoSessionID) === "native") {
    return "this session uses the native Goal path; use create_goal instead"
  }
  return undefined
}

export const OctoPlanCreateTool = Tool.define("octo_plan_create", Effect.succeed({
  description:
    "Create a durable multi-step plan that survives runtime restarts. Use it for long-running work, then execute each step by claiming it, delegating it with the subagent tool, and recording the outcome.",
  parameters: CreateParameters,
  execute: (params: Schema.Schema.Type<typeof CreateParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const actor = actorOf(ctx)
      if (actor.octoSessionID === undefined) return yield* refuse("plan tools refuse a caller without a product session")
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      // The plan is owned by the caller's product session (B06).
      const value =
        taskBoardMode() === "write"
          ? yield* Effect.promise(() =>
              createBoardPlan({ title: params.title, steps: params.steps as never, sessionID: actor.octoSessionID }),
            )
          : TaskPlan.create({ title: params.title, steps: params.steps as never, sessionID: actor.octoSessionID })
      return yield* ok("创建任务计划", value)
    }),
}))

export const OctoPlanStatusTool = Tool.define("octo_plan_status", Effect.succeed({
  description: "Read a plan: every step with its status, attempts, checkpoints and the plan acceptance state.",
  parameters: PlanIdParameters,
  execute: (params: Schema.Schema.Type<typeof PlanIdParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const value = isBoardPlan(params.planId)
        ? yield* Effect.promise(() => statusBoardPlan(params.planId))
        : TaskPlan.status(params.planId)
      return yield* ok("读取任务计划", value)
    }),
}))

export const OctoPlanReadyTool = Tool.define("octo_plan_ready", Effect.succeed({
  description: "List the steps that can be claimed now (dependencies satisfied).",
  parameters: PlanIdParameters,
  execute: (params: Schema.Schema.Type<typeof PlanIdParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      // No force: a confirmation-gated step is not offered (B01).
      const steps = isBoardPlan(params.planId)
        ? yield* Effect.promise(() => readyBoardPlan(params.planId))
        : TaskPlan.ready(params.planId)
      return yield* ok("可领取步骤", { steps })
    }),
}))

export const OctoPlanClaimTool = Tool.define("octo_plan_claim", Effect.succeed({
  description:
    "Claim one step before executing it. Claiming is a compare-and-set: a second claim of the same step fails, so a step never runs twice. An interrupted side-effect step stays blocked until the product confirms it; there is no way to force it from here. The returned fence must be passed to octo_plan_complete/octo_plan_fail, so a completion from a superseded attempt is rejected.",
  parameters: ClaimParameters,
  execute: (params: Schema.Schema.Type<typeof ClaimParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      // The caller is the session that will execute the step: evidence binding
      // asks this session, not the plan owner (B05). The DSH turn/step the claim
      // happens in is recorded too, so a later tool call can be tied to this
      // attempt even when the session holds several claims.
      const mapping = RuntimeSessionMap.byOctoSession(ctx.sessionID)
      const position = mapping === undefined ? undefined : RuntimeTurns.get(mapping.dshSessionID)
      const input = {
        owner: ctx.agent,
        workerSessionID: ctx.sessionID,
        ...(position === undefined ? {} : { turn: position.turn, step: position.step }),
      }
      const value = isBoardPlan(params.planId)
        ? yield* Effect.promise(() => claimBoardStep(params.planId, params.stepId, input))
        : TaskPlan.claim(params.planId, params.stepId, input)
      return yield* ok(
        "领取步骤",
        value,
      )
    }),
}))

export const OctoPlanCompleteTool = Tool.define("octo_plan_complete", Effect.succeed({
  description:
    "Record a claimed step as succeeded. Pass the fence from octo_plan_claim and an explicit verification verdict when the step requires verification. Side-effect steps require trusted host execution evidence: the runtime records it automatically when the step tool actually runs, so the verdict must match what executed.",
  parameters: CompleteParameters,
  execute: (params: Schema.Schema.Type<typeof CompleteParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      const input = {
        ...(params.result === undefined ? {} : { result: params.result as Record<string, unknown> }),
        ...(params.verification === undefined ? {} : { verification: params.verification as never }),
        fence: params.fence,
      }
      const value = isBoardPlan(params.planId)
        ? yield* Effect.promise(() =>
            completeBoardStep(params.planId, params.stepId, input, { requireEvidence: true }),
          )
        : TaskPlan.complete(params.planId, params.stepId, input, { requireEvidence: true })
      return yield* ok(
        "完成步骤",
        value,
      )
    }),
}))

export const OctoPlanFailTool = Tool.define("octo_plan_fail", Effect.succeed({
  description:
    "Record a failure. A step without external side effects is requeued for repair while attempts remain, otherwise it fails terminally. A side-effect step is never re-armed automatically: it goes back to waiting for a product confirmation, because the outside world may already have changed.",
  parameters: FailParameters,
  execute: (params: Schema.Schema.Type<typeof FailParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      const value = isBoardPlan(params.planId)
        ? yield* Effect.promise(() =>
            failBoardStep(params.planId, params.stepId, params.error, undefined, params.fence),
          )
        : TaskPlan.fail(params.planId, params.stepId, params.error, undefined, params.fence)
      return yield* ok("步骤失败", value)
    }),
}))

export const OctoPlanCheckpointTool = Tool.define("octo_plan_checkpoint", Effect.succeed({
  description: "Persist progress of a running step so a resumed run can continue from it.",
  parameters: CheckpointParameters,
  execute: (params: Schema.Schema.Type<typeof CheckpointParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      return yield* ok("记录进度", {
        checkpoints: TaskPlan.checkpoint(params.planId, params.stepId, params.data, params.fence),
      })
    }),
}))

export const OctoPlanMilestoneTool = Tool.define("octo_plan_milestone", Effect.succeed({
  description: "Record a plan-level milestone.",
  parameters: MilestoneParameters,
  execute: (params: Schema.Schema.Type<typeof MilestoneParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      return yield* ok("记录里程碑", {
        milestones: TaskPlan.milestone(params.planId, params.name, params.data as Record<string, unknown> | undefined),
      })
    }),
}))

export const OctoPlanCancelTool = Tool.define("octo_plan_cancel", Effect.succeed({
  description:
    "Ask for a plan to be cancelled. The plan stops dispatching and refuses new claims at once; it becomes final only after the host confirmed that the executing turn really stopped, so the running attempts are not dropped while they may still change the outside world.",
  parameters: PlanIdParameters,
  execute: (params: Schema.Schema.Type<typeof PlanIdParameters>, ctx: Tool.Context) =>
    Effect.gen(function* () {
      const reason = denied(params.planId, ctx, true)
      if (reason !== undefined) return yield* refuse(reason)
      const engineReason = nativePathDenied(ctx)
      if (engineReason !== undefined) return yield* refuse(engineReason)
      // M9-14: the model may ask for a cancel, but it may not finalize one. The
      // tool runs inside the turn that would have to be stopped, so the final
      // cancel waits for the host to confirm the stop (product API).
      const status = TaskPlan.beginCancel(params.planId)
      return yield* ok("请求取消任务计划", {
        planId: status.planId,
        phase: status.phase,
        acceptance: status.acceptance,
        note: "计划已进入取消中：新步骤不可领取、调度已停止；最终取消由宿主确认会话停止后完成。",
      })
    }),
}))

/** Tool ids the runtime exposes to DSH through the tool bridge. */
// `octo_plan_resume` is deliberately absent (M8 B-03 / D-M8-04): requeueing
// running attempts is a product operation that needs a confirmed stop.
export const PLAN_TOOL_IDS = [
  "octo_plan_create",
  "octo_plan_status",
  "octo_plan_ready",
  "octo_plan_claim",
  "octo_plan_complete",
  "octo_plan_fail",
  "octo_plan_checkpoint",
  "octo_plan_milestone",
  "octo_plan_cancel",
] as const

export * as RuntimePlanTools from "./plan-tools"
