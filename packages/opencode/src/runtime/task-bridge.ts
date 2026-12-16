import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { TaskPlan, authorizePlanAccess, type PlanActor } from "./task-plan"
import { TaskRegistry, type TaskStatus } from "./task-registry"
import { RuntimeSessionMap } from "./session-map"

export type TaskBridgeOptions = { token: string; host?: string; port?: number }
export type TaskBridge = { url: string; close: () => Promise<void> }

/**
 * Authorization model (eleventh review B03 / D-114).
 *
 * Every route needs an authenticated caller: the host resolves the session id
 * it received from the DSH tool context through the runtime session map, and an
 * unknown id is refused instead of trusted. The owning session may do
 * everything; a session the owner delegated to may work on steps but never
 * resume or cancel the plan; nobody else may read or write the plan.
 *
 * The bridge is host-side only: its coordinates are no longer handed to the
 * model side, so the model cannot reach it with a forged session id.
 */
function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body ?? null)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString("utf8")
  return text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {}
}

/** The plan a registry task belongs to: plans are their own id, steps are `<planId>:<stepId>`. */
function planIdOfTask(taskId: string) {
  const separator = taskId.indexOf(":")
  return separator === -1 ? taskId : taskId.slice(0, separator)
}

/**
 * Loopback bridge exposing the durable task registry and plan orchestrator
 * (phase 7) to the host.
 *
 * Plans live in OctoAgent's database, not in the DSH process, so a plan keeps
 * its steps, checkpoints, milestones and acceptance state across runtime
 * restarts and can be resumed from another process.
 */
export async function startTaskBridge(options: TaskBridgeOptions): Promise<TaskBridge> {
  const host = options.host ?? "127.0.0.1"

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`)
    if (req.headers.authorization !== `Bearer ${options.token}`) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      const route = `${req.method} ${url.pathname}`
      const body = req.method === "POST" ? await readBody(req) : {}
      const planId = String(url.searchParams.get("planId") ?? body.planId ?? "")
      const rawSession =
        typeof body.sessionId === "string" ? body.sessionId : (url.searchParams.get("sessionId") ?? undefined)
      const mapping = RuntimeSessionMap.resolve(rawSession)
      const actor: PlanActor = mapping
        ? { octoSessionID: mapping.octoSessionID, dshSessionID: mapping.dshSessionID, directory: mapping.directory }
        : {}

      const refuse = (reason: string) => {
        json(res, 403, { error: { message: reason } })
        return
      }
      const authorize = (ownerOnly = false) => {
        const access = authorizePlanAccess(planId, actor, { ownerOnly })
        if (!access.ok) {
          refuse(access.reason)
          return undefined
        }
        return access
      }

      if (route === "GET /runtime/task/list") {
        if (!mapping) return refuse("unknown session")
        const status = url.searchParams.get("status")
        const allowed = new Set(
          TaskRegistry.list()
            .map((task) => planIdOfTask(task.id))
            .filter((id) => authorizePlanAccess(id, actor).ok),
        )
        const tasks = TaskRegistry.list(status ? (status as TaskStatus) : undefined).filter((task) =>
          allowed.has(planIdOfTask(task.id)),
        )
        json(res, 200, { tasks })
        return
      }
      if (route === "POST /runtime/task/plan/create") {
        if (!mapping) return refuse("unknown session")
        const input = body as { title: string; steps: unknown[] }
        // The plan is owned by the caller's product session; the raw DSH id is
        // only used for runtime calls (B06).
        json(
          res,
          200,
          TaskPlan.create({ title: input.title, steps: input.steps as never, sessionID: mapping.octoSessionID }),
        )
        return
      }
      if (route === "GET /runtime/task/plan/status") {
        if (!authorize()) return
        json(res, 200, TaskPlan.status(planId))
        return
      }
      if (route === "GET /runtime/task/plan/ready") {
        if (!authorize()) return
        // No `force` here: an interrupted side-effect step stays confirmation
        // gated and can only be released by the product API (`forceStep`).
        // The model must not be able to authorize its own replay (B01).
        json(res, 200, { steps: TaskPlan.ready(planId) })
        return
      }
      if (route === "POST /runtime/task/plan/claim") {
        if (!authorize()) return
        // `force` is deliberately not read from the body (B01): claiming a
        // confirmation-gated step is refused until the product releases it.
        json(
          res,
          200,
          TaskPlan.claim(String(body.planId), String(body.stepId), {
            ...(typeof body.owner === "string" ? { owner: body.owner } : {}),
            // The caller is the executing session; evidence binding uses it.
            ...(mapping ? { workerSessionID: mapping.octoSessionID } : {}),
            ...(typeof body.turn === "number" ? { turn: body.turn } : {}),
            ...(typeof body.step === "number" ? { step: body.step } : {}),
          }),
        )
        return
      }
      if (route === "POST /runtime/task/plan/complete") {
        if (!authorize()) return
        json(
          res,
          200,
          TaskPlan.complete(String(body.planId), String(body.stepId), body as never, { requireEvidence: true }),
        )
        return
      }
      if (route === "POST /runtime/task/plan/fail") {
        if (!authorize()) return
        json(
          res,
          200,
          TaskPlan.fail(
            String(body.planId),
            String(body.stepId),
            String(body.error ?? "unknown error"),
            undefined,
            typeof body.fence === "number" ? body.fence : undefined,
          ),
        )
        return
      }
      if (route === "POST /runtime/task/plan/checkpoint") {
        if (!authorize()) return
        json(res, 200, {
          checkpoints: TaskPlan.checkpoint(
            String(body.planId),
            String(body.stepId),
            body.data,
            typeof body.fence === "number" ? body.fence : undefined,
          ),
        })
        return
      }
      if (route === "POST /runtime/task/plan/milestone") {
        if (!authorize()) return
        json(res, 200, {
          milestones: TaskPlan.milestone(String(body.planId), String(body.name), body.data as Record<string, unknown> | undefined),
        })
        return
      }
      if (route === "POST /runtime/task/plan/resume") {
        if (!authorize(true)) return
        json(res, 200, TaskPlan.resume(String(body.planId)))
        return
      }
      if (route === "POST /runtime/task/plan/cancel") {
        if (!authorize(true)) return
        json(res, 200, TaskPlan.cancel(String(body.planId)))
        return
      }

      json(res, 404, { error: { message: `unknown task-bridge route: ${route}` } })
    }

    void run().catch((error) => {
      if (!res.headersSent) json(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } })
      else res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)
  return { url: `http://${host}:${port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

export * as RuntimeTaskBridge from "./task-bridge"
