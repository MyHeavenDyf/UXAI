import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import { AgentTaskPaths } from "../../src/server/routes/instance/httpapi/groups/agent-tasks"
import { WithInstance } from "../../src/project/with-instance"
import { TaskPlan } from "../../src/runtime/task-plan"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { it } from "../lib/effect"

const app = () => Server.Default().app

function request(path: string, init?: RequestInit) {
  return Effect.promise(async () => app().request(path, init))
}

function json<T>(response: Response) {
  return Effect.promise(async () => {
    if (response.status !== 200) throw new Error(await response.text())
    return (await response.json()) as T
  })
}

function pathFor(path: string, params: Record<string, string>) {
  return Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)
}

function withTmp<A, E, R>(
  options: Parameters<typeof tmpdir>[0],
  fn: (tmp: Awaited<ReturnType<typeof tmpdir>>) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap(fn))
}

const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

describe("agent task HttpApi", () => {
  it.live(
    "lists, reads, forces and cancels a plan through the product API",
    withTmp({}, (tmp) =>
      Effect.gen(function* () {
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        // The HTTP handler runs in the instance's database; create the fixture
        // through the same instance so it is visible to the request.
        const inWorkspace = <A>(fn: () => A) => Effect.promise(() => WithInstance.provide({ directory: tmp.path, fn }))
        const sessionID = `ses_api_${Date.now().toString(36)}`
        yield* inWorkspace(() => RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: tmp.path, migrated: false }))
        const plan = yield* inWorkspace(() =>
          TaskPlan.create({
            title: "api plan",
            sessionID,
            steps: [
              { id: "build", title: "build" },
              { id: "deploy", title: "deploy", dependsOn: ["build"], sideEffect: true },
            ],
          }),
        )
        const headers = { "x-opencode-directory": tmp.path }

        const list = yield* request(`${AgentTaskPaths.list}?limit=10`, { headers }).pipe(
          Effect.flatMap(json<{ items: Array<{ planId: string }> }>),
        )
        expect(list.items.map((item) => item.planId)).toContain(plan.planId)

        const detail = yield* request(pathFor(AgentTaskPaths.detail, { planId: plan.planId }), { headers }).pipe(
          Effect.flatMap(json<{ steps: Array<{ stepId: string }> }>),
        )
        expect(detail.steps.map((step) => step.stepId)).toEqual(["build", "deploy"])

        // Force only applies to a resume-blocked side-effect step.
        const rejected = yield* request(pathFor(AgentTaskPaths.force, { planId: plan.planId, stepId: "deploy" }), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: "{}",
        })
        expect(rejected.status).toBe(400)

        yield* inWorkspace(() => TaskPlan.claim(plan.planId, "build"))
        yield* inWorkspace(() =>
          TaskPlan.complete(plan.planId, "build", {
            verification: { passed: true, detail: "built" },
            fence: 1,
          }),
        )
        expect((yield* inWorkspace(() => TaskPlan.claim(plan.planId, "deploy"))).ok).toBe(true)
        expect((yield* inWorkspace(() => TaskPlan.resume(plan.planId))).blocked).toEqual(["deploy"])

        const forced = yield* request(pathFor(AgentTaskPaths.force, { planId: plan.planId, stepId: "deploy" }), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: "{}",
        }).pipe(Effect.flatMap(json<{ plan: { steps: Array<{ stepId: string; resumeBlocked: boolean }> } }>))
        expect(forced.plan.steps.find((step) => step.stepId === "deploy")?.resumeBlocked).toBe(false)

        // M8-04: the session is mapped but no runtime can confirm the stop, so
        // the cancel is not final: the plan waits in `cancelling`.
        const unconfirmed = yield* request(pathFor(AgentTaskPaths.cancel, { planId: plan.planId }), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: "{}",
        }).pipe(Effect.flatMap(json<{ ok: boolean; reason?: string; plan: { phase: string; steps: Array<{ stepId: string; status: string }> } }>))
        expect(unconfirmed.ok).toBe(false)
        expect(unconfirmed.reason).toBe("stop-unconfirmed")
        expect(unconfirmed.plan.phase).toBe("cancelling")
        expect(unconfirmed.plan.steps.find((step) => step.stepId === "deploy")?.status).toBe("queued")

        // A plan without a session to stop is cancelled outright.
        const orphan = yield* inWorkspace(() => TaskPlan.create({ title: "orphan", steps: [{ id: "build", title: "build" }] }))
        const cancelled = yield* request(pathFor(AgentTaskPaths.cancel, { planId: orphan.planId }), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: "{}",
        }).pipe(Effect.flatMap(json<{ ok: boolean; plan: { phase: string; steps: Array<{ stepId: string; status: string }> } }>))
        expect(cancelled.ok).toBe(true)
        expect(cancelled.plan.phase).toBe("cancelled")
        expect(cancelled.plan.steps.find((step) => step.stepId === "build")?.status).toBe("cancelled")

        const missing = yield* request(pathFor(AgentTaskPaths.detail, { planId: "task_missing" }), { headers })
        expect(missing.status).toBe(404)
      }),
    ),
  )
})
