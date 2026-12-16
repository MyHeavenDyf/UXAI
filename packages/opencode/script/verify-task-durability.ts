#!/usr/bin/env bun
/**
 * Evidence script (phase 7): the durable task registry and the plan built on it
 * must survive a process restart, and an interrupted side-effect step must not
 * be re-run automatically.
 *
 * The unit tests run against `OPENCODE_DB=:memory:`, so this script uses a real
 * file database, closes the handle, and reads the rows back through an
 * independent SQLite handle before resuming the plan in a "new process".
 *
 * Run: bunx --bun bun@1.3.13 run script/verify-task-durability.ts
 */
import { Database as BunSqlite } from "bun:sqlite"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const dir = await mkdtemp(path.join(os.tmpdir(), "octo-task-durability-"))
process.env.OPENCODE_DB = path.join(dir, "tasks.db")

const { Database } = await import("../src/storage/db")
const { TaskRegistry } = await import("../src/runtime/task-registry")
const { TaskPlan } = await import("../src/runtime/task-plan")

const plan = TaskPlan.create({
  title: "durable plan",
  steps: [
    { id: "read", title: "read" },
    { id: "deploy", title: "deploy", sideEffect: true, dependsOn: ["read"] },
  ],
})
const readClaim = TaskPlan.claim(plan.planId, "read")
TaskPlan.complete(plan.planId, "read", {
  result: { output: "ok" },
  verification: { passed: true, detail: "read ok" },
  fence: readClaim.ok ? readClaim.fence : -1,
})
const deployClaim = TaskPlan.claim(plan.planId, "deploy")
// B09: a checkpoint belongs to the attempt that wrote it, so the fence is mandatory.
TaskPlan.checkpoint(plan.planId, "deploy", { uploaded: 3 }, deployClaim.ok ? deployClaim.fence : -1)
TaskPlan.milestone(plan.planId, "half-way", { percent: 50 })

// Simulate a process restart: close the handle, then read the file directly.
Database.close()

const raw = new BunSqlite(Database.Path, { readonly: true })
const rows = raw.query("SELECT id, kind, status, payload FROM runtime_task ORDER BY created_at, id").all() as Array<{
  id: string
  kind: string
  status: string
  payload: string | null
}>
raw.close()

console.log("database:", Database.Path)
for (const row of rows) console.log(`- ${row.id} [${row.kind}] ${row.status}`)

const interrupted = rows.filter((row) => row.status === "running")
if (interrupted.length !== 1) throw new Error(`expected 1 interrupted task, found ${interrupted.length}`)

// "New process": the registry reopens the same file and the plan is resumable.
const resumed = TaskPlan.resume(plan.planId)
console.log("resumed:", JSON.stringify({ requeued: resumed.requeued, blocked: resumed.blocked }))

const status = TaskPlan.status(plan.planId)
const deploy = status.steps.find((step) => step.stepId === "deploy")!
if (status.steps.find((step) => step.stepId === "read")?.status !== "succeeded") {
  throw new Error("the completed step did not survive the restart")
}
if (!deploy.resumeBlocked) throw new Error("the interrupted side-effect step is not blocked after resume")
if (deploy.checkpoints.length !== 1) throw new Error("the checkpoint did not survive the restart")
if (status.milestones.length !== 1) throw new Error("the milestone did not survive the restart")
if (TaskPlan.claim(plan.planId, "deploy").ok) throw new Error("an interrupted side-effect step was re-claimable without force")
if (!TaskPlan.claim(plan.planId, "deploy", { force: true }).ok) throw new Error("forced claim failed")

console.log("OK: plan state, checkpoints and milestones are durable; interrupted side effects are not repeated")
