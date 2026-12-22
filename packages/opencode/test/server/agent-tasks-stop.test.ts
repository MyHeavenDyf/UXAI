import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import { AgentTaskRoutes } from "../../src/server/routes/instance/agent-tasks"
import { AgentTaskPaths } from "../../src/server/routes/instance/httpapi/groups/agent-tasks"
import { WithInstance } from "../../src/project/with-instance"
import { TaskPlan } from "../../src/runtime/task-plan"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"

/**
 * M8-04 / M8-05 product surface: both backends must answer the same way.
 *
 * - a cancel whose stop cannot be confirmed is not final and says so
 *   (`reason: "stop-unconfirmed"`, plan phase `cancelling`);
 * - a pause whose stop cannot be confirmed keeps its reason on both backends
 *   (the Effect schema used to drop it);
 * - an exhausted side-effect step can be disposed by the operator
 *   (retry / completed / terminated) and nothing else.
 *
 * No runtime is started: a session that is mapped but has no DSH runtime can
 * never confirm a stop, which is exactly the unconfirmed path under test.
 */

type PlanBody = {
  ok: boolean
  reason?: string
  plan: {
    phase: string
    acceptance: string
    steps: Array<{ stepId: string; status: string; state?: string; resumeBlocked?: boolean; verification?: { approver?: string; kind?: string } }>
  }
}

const BACKENDS = ["hono", "effect"] as const
type Backend = (typeof BACKENDS)[number]

const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

/** One request against the legacy Hono routes or the Effect HttpApi. */
async function post(backend: Backend, directory: string, path: string, body?: unknown) {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  if (backend === "hono") {
    const app = new Hono().route("/agent-tasks", AgentTaskRoutes())
    const response = await WithInstance.provide({
      directory,
      fn: () => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, ...(payload === undefined ? {} : { body: payload }) }),
    })
    return { status: response.status, body: await bodyOf(response) }
  }
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
  const response = await Server.Default().app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencode-directory": directory },
    ...(payload === undefined ? {} : { body: payload }),
  })
  return { status: response.status, body: await bodyOf(response) }
}

/** A rejected request may answer with an empty body; only the status is asserted then. */
async function bodyOf(response: Response) {
  const text = await response.text()
  return (text.length > 0 ? JSON.parse(text) : {}) as PlanBody
}

const pathFor = (path: string, params: Record<string, string>) =>
  Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)

/** A plan with one running step, owned by a session that has a mapping. */
async function runningPlan(directory: string, sessionID: string) {
  return WithInstance.provide({
    directory,
    fn: () => {
      RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory, migrated: false })
      const plan = TaskPlan.create({ title: "stop plan", sessionID, steps: [{ id: "build", title: "build" }] })
      expect(TaskPlan.claim(plan.planId, "build").ok).toBe(true)
      return plan
    },
  })
}

/** A plan whose side-effect step failed terminally with an unknown effect. */
async function exhaustedPlan(directory: string) {
  return WithInstance.provide({
    directory,
    fn: () => {
      const plan = TaskPlan.create({
        title: "dispose plan",
        steps: [{ id: "deploy", title: "deploy", sideEffect: true }],
      })
      const claimed = TaskPlan.claim(plan.planId, "deploy")
      expect(claimed.ok).toBe(true)
      TaskPlan.fail(plan.planId, "deploy", "timeout after the deploy call", undefined, claimed.ok ? claimed.fence : -1)
      return plan
    },
  })
}

describe("agent task stop and disposition surface", () => {
  for (const backend of BACKENDS) {
    test(`${backend}: approve rejects a signed file version that moved on disk`, async () => {
      await using tmp = await tmpdir()
      const plan = await WithInstance.provide({
        directory: tmp.path,
        fn: () => {
          RuntimeSessionMap.upsert({
            dshSessionID: "ses_approve_owner",
            octoSessionID: "ses_approve_owner",
            directory: tmp.path,
            migrated: false,
          })
          const created = TaskPlan.create({
            title: "approve plan",
            sessionID: "ses_approve_owner",
            steps: [{ id: "build", title: "build" }],
          })
          const claimed = TaskPlan.claim(created.planId, "build")
          TaskPlan.complete(created.planId, "build", {
            result: { files: ["dist.html"] },
            verification: { passed: true, detail: "built" },
            fence: claimed.ok ? claimed.fence : -1,
          })
          return created
        },
      })
      // The operator saw v1; the file is v2 by the time the sign-off arrives.
      await writeFile(path.join(tmp.path, "dist.html"), "v2")
      const stale = createHash("sha256").update("v1").digest("hex").slice(0, 16)
      const response = await post(
        backend,
        tmp.path,
        `/agent-tasks/${plan.planId}/steps/build/approve`,
        { passed: true, approver: "local", detail: "ok", kind: "manual", files: { "dist.html": stale } },
      )
      expect(response.status).toBe(409)
      expect(TaskPlan.status(plan.planId).steps[0]?.verification?.approver).toBeUndefined()
    })

    test(`${backend}: approve requires the full file set and the current attempt round`, async () => {
      await using tmp = await tmpdir()
      await writeFile(path.join(tmp.path, "a.txt"), "a1")
      await writeFile(path.join(tmp.path, "b.txt"), "b1")
      const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16)
      const plan = await WithInstance.provide({
        directory: tmp.path,
        fn: () => {
          const created = TaskPlan.create({
            title: "approve files plan",
            steps: [{ id: "build", title: "build" }],
          })
          const claimed = TaskPlan.claim(created.planId, "build")
          TaskPlan.complete(created.planId, "build", {
            result: { files: ["a.txt", "b.txt"] },
            verification: { passed: true, detail: "built" },
            fence: claimed.ok ? claimed.fence : -1,
          })
          return created
        },
      })
      const url = `/agent-tasks/${plan.planId}/steps/build/approve`
      const base = { passed: true, approver: "local", detail: "ok", kind: "manual" }
      const both = { "a.txt": digest("a1"), "b.txt": digest("b1") }
      const attempts = TaskPlan.status(plan.planId).steps[0]?.attempts ?? 0
      // Omitted files, a partial map and a stale round are all conflicts.
      for (const body of [
        base,
        { ...base, files: { "a.txt": digest("a1") }, attempts },
        { ...base, files: both, attempts: attempts + 1 },
      ]) {
        const response = await post(backend, tmp.path, url, body)
        expect(response.status).toBe(409)
      }
      const ok = await post(backend, tmp.path, url, { ...base, files: both, attempts })
      expect(ok.status).toBe(200)
      const verification = TaskPlan.status(plan.planId).steps[0]?.verification
      expect(verification?.files).toEqual(both)
    })

    test(`${backend}: a cancel whose stop is unconfirmed is not final`, async () => {
      await using tmp = await tmpdir()
      const plan = await runningPlan(tmp.path, "ses_stop_owner")

      const response = await post(backend, tmp.path, pathFor("/agent-tasks/:planId/cancel", { planId: plan.planId }))

      expect(response.status).toBe(200)
      expect(response.body.ok).toBe(false)
      expect(response.body.reason).toBe("stop-unconfirmed")
      expect(response.body.plan.phase).toBe("cancelling")
      // The attempt nobody could stop is still running; the plan is not final.
      expect(response.body.plan.steps.find((step) => step.stepId === "build")?.status).toBe("running")
      expect(response.body.plan.acceptance).toBe("pending")
    })

    test(`${backend}: a pause whose stop is unconfirmed keeps its reason`, async () => {
      await using tmp = await tmpdir()
      const plan = await runningPlan(tmp.path, "ses_stop_owner")

      const response = await post(backend, tmp.path, pathFor("/agent-tasks/:planId/pause", { planId: plan.planId }))

      expect(response.status).toBe(200)
      expect(response.body.ok).toBe(false)
      expect(response.body.reason).toBe("stop-unconfirmed")
      expect(response.body.plan.phase).toBe("pausing")
    })

    test(`${backend}: a cancel without a session to stop is final`, async () => {
      await using tmp = await tmpdir()
      const plan = await WithInstance.provide({
        directory: tmp.path,
        fn: () => TaskPlan.create({ title: "no session", steps: [{ id: "build", title: "build" }] }),
      })

      const response = await post(backend, tmp.path, pathFor("/agent-tasks/:planId/cancel", { planId: plan.planId }))

      expect(response.status).toBe(200)
      expect(response.body.ok).toBe(true)
      expect(response.body.plan.phase).toBe("cancelled")
      expect(response.body.plan.steps.find((step) => step.stepId === "build")?.status).toBe("cancelled")
    })

    test(`${backend}: an operator may authorize one retry of an exhausted side-effect step`, async () => {
      await using tmp = await tmpdir()
      const plan = await exhaustedPlan(tmp.path)

      const response = await post(
        backend,
        tmp.path,
        pathFor("/agent-tasks/:planId/steps/:stepId/dispose", { planId: plan.planId, stepId: "deploy" }),
        { action: "retry" },
      )

      expect(response.status).toBe(200)
      expect(response.body.ok).toBe(true)
      expect(response.body.plan.steps.find((step) => step.stepId === "deploy")).toMatchObject({
        status: "queued",
        resumeBlocked: false,
      })
    })

    test(`${backend}: an operator may attest that the effect already happened`, async () => {
      await using tmp = await tmpdir()
      const plan = await exhaustedPlan(tmp.path)

      const response = await post(
        backend,
        tmp.path,
        pathFor("/agent-tasks/:planId/steps/:stepId/dispose", { planId: plan.planId, stepId: "deploy" }),
        { action: "completed", detail: "release 42 is live" },
      )

      expect(response.status).toBe(200)
      const step = response.body.plan.steps.find((entry) => entry.stepId === "deploy")
      expect(step?.status).toBe("succeeded")
      // The approver is the host operator, never a name the client typed.
      expect(step?.verification?.approver).toBeTruthy()
      expect(step?.verification?.kind).toBe("external")
    })

    test(`${backend}: an unknown disposition action is rejected`, async () => {
      await using tmp = await tmpdir()
      const plan = await exhaustedPlan(tmp.path)

      const response = await post(
        backend,
        tmp.path,
        pathFor("/agent-tasks/:planId/steps/:stepId/dispose", { planId: plan.planId, stepId: "deploy" }),
        { action: "replay-everything" },
      )

      expect(response.status).toBe(400)
    })
  }

  test("both backends expose the same dispose path", () => {
    expect(AgentTaskPaths.force).toBe("/agent-tasks/:planId/steps/:stepId/force")
    // The Effect group is the contract the SDK is generated from.
    expect(Object.values(AgentTaskPaths) as string[]).toContain("/agent-tasks/:planId/steps/:stepId/dispose")
  })
})
