import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { TaskPlan } from "./task-plan"
import { TaskRegistry, type TaskStatus } from "./task-registry"
import { RuntimeSessionMap } from "./session-map"

export type TaskBridgeOptions = { token: string; host?: string; port?: number }
export type TaskBridge = { url: string; close: () => Promise<void> }

/**
 * Only the session that owns a plan may resume or cancel it through the
 * model-facing tools. Resuming requeues running steps, so a session resuming
 * its own plan would race the step it is still executing; plans without an
 * owning session are managed from the product API only (ninth review P1-12).
 * Claim / complete / fail / checkpoint stay open to any session because
 * delegated child sessions do the actual step work.
 */
function requireOwner(body: Record<string, unknown>, planId: string) {
  const owner = TaskPlan.status(planId).sessionID
  const caller = typeof body.sessionId === "string" ? RuntimeSessionMap.get(body.sessionId)?.octoSessionID : undefined
  if (owner === undefined || caller !== owner) throw new Error(`plan ${planId} can only be resumed or cancelled by the session that owns it`)
}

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

/**
 * Loopback bridge exposing the durable task registry and plan orchestrator
 * (phase 7) to the DSH runtime and the product layer.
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
      const planId = url.searchParams.get("planId") ?? ""
      const route = `${req.method} ${url.pathname}`

      if (route === "GET /runtime/task/list") {
        const status = url.searchParams.get("status")
        json(res, 200, { tasks: TaskRegistry.list(status ? (status as TaskStatus) : undefined) })
        return
      }
      if (route === "POST /runtime/task/plan/create") {
        const body = await readBody(req)
        // The plan records the DSH session that owns it, so startup recovery can
        // ask that session to continue (review §3.3).
        const sessionID = typeof body.sessionId === "string" ? body.sessionId : undefined
        const input = body as { title: string; steps: unknown[] }
        json(res, 200, TaskPlan.create({ title: input.title, steps: input.steps as never, ...(sessionID === undefined ? {} : { sessionID }) }))
        return
      }
      if (route === "GET /runtime/task/plan/status") {
        json(res, 200, TaskPlan.status(planId))
        return
      }
      if (route === "GET /runtime/task/plan/ready") {
        json(res, 200, { steps: TaskPlan.ready(planId, { force: url.searchParams.get("force") === "true" }) })
        return
      }
      if (route === "POST /runtime/task/plan/claim") {
        const body = await readBody(req)
        json(
          res,
          200,
          TaskPlan.claim(String(body.planId), String(body.stepId), {
            ...(body.force === true ? { force: true } : {}),
            ...(typeof body.owner === "string" ? { owner: body.owner } : {}),
          }),
        )
        return
      }
      if (route === "POST /runtime/task/plan/complete") {
        const body = await readBody(req)
        json(
          res,
          200,
          TaskPlan.complete(String(body.planId), String(body.stepId), body as never, { requireEvidence: true }),
        )
        return
      }
      if (route === "POST /runtime/task/plan/fail") {
        const body = await readBody(req)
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
        const body = await readBody(req)
        json(res, 200, { checkpoints: TaskPlan.checkpoint(String(body.planId), String(body.stepId), body.data) })
        return
      }
      if (route === "POST /runtime/task/plan/milestone") {
        const body = await readBody(req)
        json(res, 200, {
          milestones: TaskPlan.milestone(String(body.planId), String(body.name), body.data as Record<string, unknown> | undefined),
        })
        return
      }
      if (route === "POST /runtime/task/plan/resume") {
        const body = await readBody(req)
        const planId = String(body.planId)
        requireOwner(body, planId)
        json(res, 200, TaskPlan.resume(planId))
        return
      }
      if (route === "POST /runtime/task/plan/cancel") {
        const body = await readBody(req)
        const planId = String(body.planId)
        requireOwner(body, planId)
        json(res, 200, TaskPlan.cancel(planId))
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
