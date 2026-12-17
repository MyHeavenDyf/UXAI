import { afterEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import { AgentTaskRoutes } from "../../src/server/routes/instance/agent-tasks"
import { WithInstance } from "../../src/project/with-instance"
import { TaskPlan } from "../../src/runtime/task-plan"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"

/**
 * M9-03 / M9-17 product surface: both backends must answer the same way.
 *
 * - a plan is managed from the workspace that owns its session, compared by real
 *   path (`/var` and `/private/var` are the same directory on macOS);
 * - a plan that names a session nobody can resolve is refused (fail closed);
 * - a plan without a session stays product-managed;
 * - a continue never runs a session whose route was never recorded.
 */

type PlanBody = {
  ok: boolean
  reason?: string
  plan: { blocked?: { reason: string }; phase: string }
}

const BACKENDS = ["hono", "effect"] as const
type Backend = (typeof BACKENDS)[number]

const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

async function request(backend: Backend, directory: string, path: string, method: "GET" | "POST" = "GET", body?: unknown) {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const headers = { "content-type": "application/json" }
  if (backend === "hono") {
    const app = new Hono().route("/agent-tasks", AgentTaskRoutes())
    const response = await WithInstance.provide({
      directory,
      fn: () => app.request(path, { method, headers, ...(payload === undefined ? {} : { body: payload }) }),
    })
    return { status: response.status, body: await bodyOf(response) }
  }
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
  const response = await Server.Default().app.request(path, {
    method,
    headers: { ...headers, "x-opencode-directory": directory },
    ...(payload === undefined ? {} : { body: payload }),
  })
  return { status: response.status, body: await bodyOf(response) }
}

async function bodyOf(response: Response) {
  const text = await response.text()
  if (text.length === 0) return {}
  try {
    return JSON.parse(text)
  } catch {
    // A refused request may answer with a plain message; only the status is asserted then.
    return { message: text }
  }
}

/** A plan owned by a session mapped into `mappedDirectory`. */
async function planIn(directory: string, sessionID: string, mappedDirectory: string) {
  return WithInstance.provide({
    directory,
    fn: () => {
      RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: mappedDirectory, migrated: false })
      return TaskPlan.create({ title: "m9 ownership", sessionID, steps: [{ id: "build", title: "build" }] })
    },
  })
}

describe("M9 plan ownership and continue route", () => {
  for (const backend of BACKENDS) {
    test(`${backend}: a plan of another workspace is refused`, async () => {
      await using tmp = await tmpdir()
      await using other = await tmpdir()
      const plan = await planIn(tmp.path, "ses_m9_other", other.path)

      const response = await request(backend, tmp.path, `/agent-tasks/${plan.planId}`)
      expect(response.status).toBe(404)
    })

    test(`${backend}: a plan that names an unresolvable session is refused`, async () => {
      await using tmp = await tmpdir()
      const plan = await WithInstance.provide({
        directory: tmp.path,
        fn: () => TaskPlan.create({ title: "m9 orphan", sessionID: "ses_m9_missing", steps: [{ id: "build", title: "build" }] }),
      })

      const response = await request(backend, tmp.path, `/agent-tasks/${plan.planId}`)
      expect(response.status).toBe(404)
    })

    test(`${backend}: a plan without a session stays product-managed`, async () => {
      await using tmp = await tmpdir()
      const plan = await WithInstance.provide({
        directory: tmp.path,
        fn: () => TaskPlan.create({ title: "m9 product plan", steps: [{ id: "build", title: "build" }] }),
      })

      const response = await request(backend, tmp.path, `/agent-tasks/${plan.planId}`)
      expect(response.status).toBe(200)
    })

    test(`${backend}: a continue never runs a session without a recorded route`, async () => {
      await using tmp = await tmpdir()
      const plan = await planIn(tmp.path, "ses_m9_noroute", tmp.path)

      const response = await request(backend, tmp.path, `/agent-tasks/${plan.planId}/continue`, "POST", {})
      expect(response.status).toBe(200)
      const body = response.body as PlanBody
      expect(body.ok).toBe(false)
      expect(body.reason).toBe("route-unknown")
      expect(body.plan.blocked?.reason).toBe("route-unknown")
      // Nothing was requeued or resumed: the plan is blocked, not running.
      expect(TaskPlan.status(plan.planId).phase).not.toBe("resuming")
    })

    if (process.platform === "darwin") {
      test(`${backend}: /var and /private/var are the same workspace`, async () => {
        await using tmp = await tmpdir()
        const symlinked = tmp.path.replace("/private/var", "/var")
        // The mapping names the symlinked path; the request comes from the real one.
        const plan = await planIn(tmp.path, "ses_m9_symlink", symlinked)

        const response = await request(backend, tmp.path, `/agent-tasks/${plan.planId}`)
        expect(response.status).toBe(200)
      })
    }
  }
})
