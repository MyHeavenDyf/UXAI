#!/usr/bin/env bun
/**
 * M8-08 process-level fault injection for the auto-continue dispatch path.
 *
 * Real OS processes, the real SQLite database, the real DSH runtime:
 *
 * - `--phase=crash --window=<1..6>` replays the auto-continue sequence of
 *   `service.continueRecoveredPlan` and SIGKILLs its own process at one
 *   persistence window;
 * - `--phase=verify --planId=<id>` opens the same database in a new process,
 *   lets the sweep continue the plan and asserts that the prompt was enqueued
 *   exactly once and that the dispatch record converged;
 * - `--phase=host-a` / `--phase=host-b` run two hosts against one database:
 *   host B must recover only the attempt whose lease ran out, leave the live
 *   one alone, and continue the lost plan on its persisted route.
 *
 * The crash phase replays the sequence instead of calling
 * `continueRecoveredPlan` because a crash has to land *between* two writes; the
 * verify phase always runs the real function.
 *
 * Run (see `test/runtime/m8-dispatch-crash.test.ts` for the harness):
 *   OPENCODE_DB=<file> … bun run script/verify-dispatch-crash.ts --phase=crash --window=4
 *   OPENCODE_DB=<file> … bun run script/verify-dispatch-crash.ts --phase=verify --planId=<id> --session=<dsh id>
 */
import { writeSync } from "node:fs"
import { eq } from "drizzle-orm"
import { Database } from "../src/storage/db"
import { RuntimeDispatchTable } from "../src/runtime/dispatch.sql"
import { Dispatch } from "../src/runtime/dispatch"
import {
  TaskPlan,
  beginAutoContinue,
  commitAutoContinue,
  planRecoveryEpoch,
  recoverInterruptedPlans,
} from "../src/runtime/task-plan"
import { TaskRegistry } from "../src/runtime/task-registry"
import { RuntimeSessionMap } from "../src/runtime/session-map"
import { collectRuntimeEvents } from "../src/runtime/event-log"
import {
  autoContinuePrompt,
  bindRuntimeSession,
  continueRecoveredPlan,
  getRuntime,
  markRuntimeBusy,
  markRuntimeIdle,
} from "../src/runtime/service"

const args = process.argv.slice(2)
const phase = args.find((arg) => arg.startsWith("--phase="))?.slice("--phase=".length) ?? "crash"
const window = Number(args.find((arg) => arg.startsWith("--window="))?.slice("--window=".length) ?? "0")
const planIdArg = args.find((arg) => arg.startsWith("--planId="))?.slice("--planId=".length)

const workspace = process.env.OCTO_FAULT_WORKSPACE
if (!workspace) throw new Error("OCTO_FAULT_WORKSPACE is required")
const route = {
  provider: process.env.OPENCODE_RUNTIME_PROVIDER ?? "",
  model: process.env.OPENCODE_RUNTIME_MODEL ?? "",
}
if (!route.provider || !route.model) throw new Error("OPENCODE_RUNTIME_PROVIDER / OPENCODE_RUNTIME_MODEL are required")

const say = (tag: string, payload: unknown) => writeSync(1, `${tag} ${JSON.stringify(payload)}\n`)

// The phases that drive the sequence themselves must not have the service's own
// startup auto-continue racing them for the same dispatch record; the verify
// and sweep phases run the real function and keep it enabled.
if (phase === "crash" || phase === "host-a") process.env.OCTO_TASK_AUTO_CONTINUE = "0"

/** Die the way a crash dies: no cleanup, no graceful shutdown. */
function crash(payload: unknown): never {
  say("CRASHED", payload)
  process.kill(process.pid, "SIGKILL")
  while (true) {}
}

/**
 * How many distinct auto-continue prompts of one plan DSH holds.
 *
 * A prompt reaches the log as an `agent/inbox/spliced` entry (with its own id)
 * and, once the turn materializes it, as a `user/message`; a prompt that is
 * still queued shows up in the session state. The ids are deduplicated, so one
 * enqueue counts once and a second enqueue would count twice.
 */
async function countPrompts(
  control: {
    events: (id: string, from?: number, limit?: number) => Promise<{ events: unknown[] }>
    state: (id: string) => Promise<{ queue?: unknown; pendingInput?: unknown }>
  },
  sessionID: string,
  planId: string,
) {
  const ids = new Set<string>()
  const idOf = (value: unknown) => (typeof value === "string" ? value.replace(/^msg_/, "") : undefined)
  const events = (await collectRuntimeEvents(control, sessionID)) as Array<{ data?: unknown }>
  for (const event of events) {
    if (!JSON.stringify(event.data ?? {}).includes(planId)) continue
    const data = event.data as { id?: unknown; inserted?: Array<{ id?: unknown }> } | undefined
    const own = idOf(data?.id)
    if (own !== undefined) ids.add(own)
    for (const item of data?.inserted ?? []) {
      const inserted = idOf(item?.id)
      if (inserted !== undefined) ids.add(inserted)
    }
  }
  const state = await control.state(sessionID).catch(() => undefined)
  const queued = [...((state?.queue as unknown[] | null) ?? []), ...((state?.pendingInput as unknown[] | null) ?? [])]
  for (const item of queued) {
    const serialized = JSON.stringify(item ?? {})
    if (serialized.includes(planId)) ids.add(`queued:${serialized}`)
  }
  return ids.size
}

const stepOf = (planId: string, stepId: string) => TaskPlan.status(planId).steps.find((step) => step.stepId === stepId)!

function expireDispatchLease(actionId: string) {
  Database.use((db) =>
    db.update(RuntimeDispatchTable).set({ lease_expires_at: 0 }).where(eq(RuntimeDispatchTable.action_id, actionId)).run(),
  )
}

function expireAutoContinueMarker(planId: string) {
  const task = TaskRegistry.get(planId)
  if (!task) return
  TaskRegistry.update(planId, { payload: { ...(task.payload ?? {}), autoContinueAt: Date.now() - 10 * 60_000 } })
}

if (phase === "crash") {
  const dshSessionID = `ses_dispatch_w${window}`
  RuntimeSessionMap.upsert({ dshSessionID, octoSessionID: dshSessionID, directory: workspace, migrated: false })
  RuntimeSessionMap.setRoute(dshSessionID, route)
  const plan = TaskPlan.create({
    title: `dispatch crash window ${window}`,
    sessionID: dshSessionID,
    steps: [{ id: "a", title: "a" }],
  })
  const runtime = await getRuntime(workspace, route)
  bindRuntimeSession(dshSessionID, runtime)
  const epoch = planRecoveryEpoch(plan.planId)
  const { record, claimed, owner } = Dispatch.begin({ planId: plan.planId, kind: "auto-continue", recoveryEpoch: epoch })
  if (!claimed) throw new Error("the dispatch record was not claimed")
  const where = { window, planId: plan.planId, dshSessionID }
  if (window === 1) crash(where)
  if (!Dispatch.dispatching(record.actionId, owner)) throw new Error("dispatching was refused")
  if (window === 2) crash(where)
  const gate = beginAutoContinue(plan.planId)
  if (gate !== "opened") throw new Error(`the auto-continue gate answered ${gate}`)
  if (window === 3) crash(where)
  markRuntimeBusy(runtime, dshSessionID)
  const receipt = await runtime.submit(dshSessionID, [{ type: "text", text: autoContinuePrompt(plan) }], record.idempotencyKey)
  markRuntimeIdle(runtime, dshSessionID)
  if (window === 4) crash(where)
  if (!Dispatch.accepted(record.actionId, owner, receipt.messageId)) throw new Error("accepted was refused")
  if (window === 5) crash(where)
  commitAutoContinue(plan.planId, epoch)
  if (window === 6) crash(where)
  Dispatch.settle(record.actionId, receipt.messageId, owner)
  say("DONE", where)
  process.exit(0)
}

if (phase === "verify") {
  if (!planIdArg) throw new Error("--planId is required")
  const planId = planIdArg
  const dshSessionID = args.find((arg) => arg.startsWith("--session="))?.slice("--session=".length)
  if (!dshSessionID) throw new Error("--session is required")
  const actionId = `auto-continue:${planId}:${planRecoveryEpoch(planId)}`
  const runtime = await getRuntime(workspace, route)

  const before = await countPrompts(runtime.control, dshSessionID, planId)
  await continueRecoveredPlan(planId)
  let record = Dispatch.get(actionId)
  if (record && ["pending", "dispatching", "unknown"].includes(record.status)) {
    // The crashed attempt still holds its lease and its auto-continue marker:
    // elapse both instead of waiting for them (M8-03: a pending marker is never
    // settled as "nothing to do", the next attempt reconciles it).
    expireDispatchLease(actionId)
    expireAutoContinueMarker(planId)
    await continueRecoveredPlan(planId)
    record = Dispatch.get(actionId)
  }
  // The prompt is durable at enqueue; waiting for the turn only makes the log
  // complete, and a turn that never starts must not hang the verification.
  await Promise.race([runtime.wait(dshSessionID).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000))])
  const after = await countPrompts(runtime.control, dshSessionID, planId)

  const checks = {
    exactlyOnePrompt: after === 1,
    recordConverged: record?.status === "settled" || record?.status === "accepted",
  }
  say("VERIFY", { planId, window, before, after, status: record?.status, checks })
  process.exit(Object.values(checks).every((value) => value === true) ? 0 : 1)
}

if (phase === "host-a") {
  const liveSession = "ses_host_a_live"
  const lostSession = "ses_host_a_lost"
  for (const sessionID of [liveSession, lostSession]) {
    RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })
    RuntimeSessionMap.setRoute(sessionID, route)
  }
  const live = TaskPlan.create({ title: "host a live", sessionID: liveSession, steps: [{ id: "a", title: "a" }] })
  const lost = TaskPlan.create({ title: "host a lost", sessionID: lostSession, steps: [{ id: "a", title: "a" }] })
  const runtime = await getRuntime(workspace, route)
  bindRuntimeSession(liveSession, runtime)
  bindRuntimeSession(lostSession, runtime)
  if (!TaskPlan.claim(live.planId, "a").ok) throw new Error("the live attempt was not claimed")
  if (!TaskPlan.claim(lost.planId, "a").ok) throw new Error("the lost attempt was not claimed")
  // The lost attempt's lease ran out; the live one keeps reporting progress.
  const lostTask = TaskRegistry.get(`${lost.planId}:a`)!
  TaskRegistry.update(lostTask.id, { payload: { ...(lostTask.payload ?? {}), leaseExpiresAt: Date.now() - 1_000 } })
  say("READY", { live: live.planId, lost: lost.planId, liveSession, lostSession })
  // Stay alive: host B must see an executor it does not know.
  await new Promise((resolve) => setTimeout(resolve, 120_000))
  process.exit(0)
}

if (phase === "host-b") {
  const live = args.find((arg) => arg.startsWith("--live="))?.slice("--live=".length)
  const lost = args.find((arg) => arg.startsWith("--lost="))?.slice("--lost=".length)
  const liveSession = args.find((arg) => arg.startsWith("--liveSession="))?.slice("--liveSession=".length)
  const lostSession = args.find((arg) => arg.startsWith("--lostSession="))?.slice("--lostSession=".length)
  if (!live || !lost || !liveSession || !lostSession) throw new Error("--live/--lost/--liveSession/--lostSession are required")

  const recovered = recoverInterruptedPlans()
  for (const entry of recovered.resumed) await continueRecoveredPlan(entry.planId)
  const runtime = await getRuntime(workspace, route)
  await Promise.race([runtime.wait(lostSession).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000))])
  const prompts = await countPrompts(runtime.control, lostSession, lost)

  const checks = {
    // Host A's own sweep may have recovered it first; either way only the lost
    // attempt may ever be recovered.
    onlyTheLostAttemptWasRecovered: recovered.resumed.every((entry) => entry.planId === lost),
    liveAttemptUntouched: stepOf(live, "a").status === "running",
    lostAttemptRequeued: stepOf(lost, "a").status === "queued",
    lostPlanContinuedOnItsRoute: prompts === 1,
  }
  say("SWEEP", { recovered: recovered.resumed.map((entry) => entry.planId), prompts, checks })
  process.exit(Object.values(checks).every((value) => value === true) ? 0 : 1)
}

throw new Error(`unknown phase: ${phase}`)
