/**
 * Isolation-layer bridge; DSH is an unmodifiable black box (public surface ④,
 * capability-ownership: board step authorization and bookkeeping).
 * Boundary charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import * as Log from "@opencode-ai/core/util/log"
import { TaskPlan, authorizePlanAccess, type PlanActor } from "./task-plan"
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
import { TaskRegistry, type TaskStatus } from "./task-registry"
import { RuntimeSessionMap } from "./session-map"
import { engineForSession } from "./engine"

const log = Log.create({ service: "runtime-task-bridge" })

import { readBody, tokenMatches } from "./tool-bridge"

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

/**
 * Parse the request target. A malformed `Host` header or request target must
 * answer 400 instead of throwing inside the `createServer` callback, where an
 * uncaught exception would take the whole host down (M8 B-05).
 */
function requestUrl(req: IncomingMessage, fallbackHost: string) {
  try {
    return new URL(req.url ?? "/", `http://${req.headers.host ?? fallbackHost}`)
  } catch {
    return undefined
  }
}

/**
 * Start listening, failing the caller instead of the host when the port is
 * taken: an `error` event with no listener is an uncaught exception (M8 B-05).
 */
function listen(server: Server, port: number, host: string) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      // A socket-level failure after startup must not take the host down either.
      server.on("error", (error) => log.warn("task bridge server error", { error: error.message }))
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })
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
    const url = requestUrl(req, host)
    if (!url) {
      json(res, 400, { error: { message: "malformed request target or host header" } })
      return
    }
    if (!tokenMatches(req.headers.authorization, options.token)) {
      json(res, 401, { error: { message: "missing or invalid bearer token" } })
      return
    }

    const run = async () => {
      const route = `${req.method} ${url.pathname}`
      const body = req.method === "POST" ? await readBody(req) : {}
      // One source per method (M8 B-01): a POST reads the plan and the session
      // from the body, a GET from the query string. Authorization and execution
      // must act on the same value, so a request that carries both with
      // different values is refused instead of being authorized on one and
      // executed on the other.
      const queryPlanId = url.searchParams.get("planId")
      const bodyPlanId = typeof body.planId === "string" ? body.planId : undefined
      const querySessionId = url.searchParams.get("sessionId")
      const bodySessionId = typeof body.sessionId === "string" ? body.sessionId : undefined
      if (queryPlanId !== null && bodyPlanId !== undefined && queryPlanId !== bodyPlanId) {
        json(res, 403, { error: { message: "planId differs between the query string and the body" } })
        return
      }
      if (querySessionId !== null && bodySessionId !== undefined && querySessionId !== bodySessionId) {
        json(res, 403, { error: { message: "sessionId differs between the query string and the body" } })
        return
      }
      const planId = (req.method === "POST" ? bodyPlanId : queryPlanId) ?? ""
      const rawSession = (req.method === "POST" ? bodySessionId : querySessionId) ?? undefined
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
        if (engineForSession(mapping.octoSessionID) === "native") {
          return refuse("this session uses the native Goal path; use create_goal instead")
        }
        const input = body as { title: string; steps: unknown[] }
        // The plan is owned by the caller's product session; the raw DSH id is
        // only used for runtime calls (B06).
        json(
          res,
          200,
          taskBoardMode() === "write"
            ? await createBoardPlan({
                title: input.title,
                steps: input.steps as never,
                sessionID: mapping.octoSessionID,
              })
            : TaskPlan.create({ title: input.title, steps: input.steps as never, sessionID: mapping.octoSessionID }),
        )
        return
      }
      if (route === "GET /runtime/task/plan/status") {
        if (!authorize()) return
        json(res, 200, isBoardPlan(planId) ? await statusBoardPlan(planId) : TaskPlan.status(planId))
        return
      }
      if (route === "GET /runtime/task/plan/ready") {
        if (!authorize()) return
        // No `force` here: an interrupted side-effect step stays confirmation
        // gated and can only be released by the product API (`forceStep`).
        // The model must not be able to authorize its own replay (B01).
        json(res, 200, { steps: isBoardPlan(planId) ? await readyBoardPlan(planId) : TaskPlan.ready(planId) })
        return
      }
      if (route === "POST /runtime/task/plan/claim") {
        if (!authorize()) return
        // `force` is deliberately not read from the body (B01): claiming a
        // confirmation-gated step is refused until the product releases it.
        const input = {
            ...(typeof body.owner === "string" ? { owner: body.owner } : {}),
            // The caller is the executing session; evidence binding uses it.
            ...(mapping ? { workerSessionID: mapping.octoSessionID } : {}),
            ...(typeof body.turn === "number" ? { turn: body.turn } : {}),
            ...(typeof body.step === "number" ? { step: body.step } : {}),
        }
        json(res, 200, isBoardPlan(planId) ? await claimBoardStep(planId, String(body.stepId), input) : TaskPlan.claim(planId, String(body.stepId), input))
        return
      }
      if (route === "POST /runtime/task/plan/complete") {
        if (!authorize()) return
        json(
          res,
          200,
          isBoardPlan(planId)
            ? await completeBoardStep(planId, String(body.stepId), body as never, { requireEvidence: true })
            : TaskPlan.complete(planId, String(body.stepId), body as never, { requireEvidence: true }),
        )
        return
      }
      if (route === "POST /runtime/task/plan/fail") {
        if (!authorize()) return
        const error = String(body.error ?? "unknown error")
        const fence = typeof body.fence === "number" ? body.fence : undefined
        json(
          res,
          200,
          isBoardPlan(planId)
            ? await failBoardStep(planId, String(body.stepId), error, undefined, fence)
            : TaskPlan.fail(planId, String(body.stepId), error, undefined, fence),
        )
        return
      }
      if (route === "POST /runtime/task/plan/checkpoint") {
        if (!authorize()) return
        json(res, 200, {
          checkpoints: TaskPlan.checkpoint(
            planId,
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
          milestones: TaskPlan.milestone(planId, String(body.name), body.data as Record<string, unknown> | undefined),
        })
        return
      }
      if (route === "POST /runtime/task/plan/resume") {
        // M8 B-03 / D-M8-04: requeueing running attempts needs a confirmed
        // stop, which only the product can establish.
        json(res, 403, { error: { message: "resuming a plan is a product operation" } })
        return
      }
      if (route === "POST /runtime/task/plan/cancel") {
        if (!authorize(true)) return
        // M9-14: the model may ask for a cancel, but it may not finalize one: the
        // final cancel waits until the host confirmed that the turn stopped.
        json(res, 200, TaskPlan.beginCancel(planId))
        return
      }

      json(res, 404, { error: { message: `unknown task-bridge route: ${route}` } })
    }

    void run().catch((error) => {
      if (res.destroyed || res.writableEnded) return
      if (!res.headersSent) json(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } })
      else res.end()
    })
  })

  await listen(server, options.port ?? 0, host)
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0)
  return {
    url: `http://${host}:${port}`,
    close: () => {
      // A request still in flight would otherwise keep `server.close()` pending.
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export * as RuntimeTaskBridge from "./task-bridge"
