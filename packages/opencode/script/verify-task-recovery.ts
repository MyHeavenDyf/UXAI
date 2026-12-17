#!/usr/bin/env bun
/**
 * Cross-process recovery evidence for long-running plans (review §3.3).
 *
 * Phase `crash` creates a plan, completes one step, leaves a side-effect step
 * running and then SIGKILLs its own process. Phase `recover` opens the same
 * database in a **new OS process**, runs the startup recovery and asserts the
 * invariants: completed steps are untouched, interrupted safe steps are
 * requeued, an interrupted side-effect step stays blocked until forced.
 *
 * Run:
 *   OPENCODE_DB=<file> bunx --bun bun@1.3.13 run script/verify-task-recovery.ts --phase=crash
 *   OPENCODE_DB=<file> bunx --bun bun@1.3.13 run script/verify-task-recovery.ts --phase=recover
 */
import { writeSync } from "node:fs"
import { TaskPlan, recoverInterruptedPlans } from "../src/runtime/task-plan"
import { TaskRegistry } from "../src/runtime/task-registry"

const phaseArg = process.argv.find((arg) => arg.startsWith("--phase"))
const phase = phaseArg?.includes("=")
  ? phaseArg.slice(phaseArg.indexOf("=") + 1)
  : (process.argv[process.argv.indexOf("--phase") + 1] ?? "crash")

if (phase === "crash") {
  const plan = TaskPlan.create({
    title: "cross-process recovery",
    sessionID: "ses_recovery",
    steps: [
      { id: "read", title: "read" },
      { id: "deploy", title: "deploy", dependsOn: ["read"], sideEffect: true },
    ],
  })
  const readClaim = TaskPlan.claim(plan.planId, "read")
  TaskPlan.complete(plan.planId, "read", {
    result: { files: 2 },
    verification: { passed: true, detail: "two files read" },
    fence: readClaim.ok ? readClaim.fence : -1,
  })
  const deployClaim = TaskPlan.claim(plan.planId, "deploy")
  // B09: a checkpoint belongs to the attempt that wrote it, so the fence is mandatory.
  TaskPlan.checkpoint(plan.planId, "deploy", { uploaded: 1 }, deployClaim.ok ? deployClaim.fence : -1)
  TaskPlan.milestone(plan.planId, "half-way")
  writeSync(1, `CRASHING ${JSON.stringify({ planId: plan.planId })}\n`)
  // Die mid-flight: no cleanup, no graceful shutdown. SIGKILL delivery is
  // asynchronous, so block instead of falling through to the recovery phase.
  process.kill(process.pid, "SIGKILL")
  while (true) {}
}

// M8-06: a new process does not judge an executor it never knew by its pid —
// the pid may have been reused — so the attempt's lease is the authority. The
// first pass must therefore recover nothing while the lease is alive.
const beforeExpiry = recoverInterruptedPlans()
for (const task of TaskRegistry.list("running")) {
  TaskRegistry.update(task.id, { payload: { ...(task.payload ?? {}), leaseExpiresAt: Date.now() - 1_000 } })
}
const recovery = recoverInterruptedPlans()
const planId = recovery.resumed[0]?.planId
if (!planId) throw new Error("no interrupted plan was recovered")
const status = TaskPlan.status(planId)
const read = status.steps.find((step) => step.stepId === "read")!
const deploy = status.steps.find((step) => step.stepId === "deploy")!

const checks = {
  leaseIsTheAuthority: beforeExpiry.resumed.length === 0,
  completedStepUntouched: read.status === "succeeded",
  sideEffectRequeuedButBlocked: deploy.status === "queued" && deploy.resumeBlocked === true,
  checkpointSurvived: deploy.checkpoints.length === 1,
  milestoneSurvived: status.milestones.length === 1,
  blockedWithoutForce: TaskPlan.claim(planId, "deploy").ok === false,
  forcedClaimWorks: TaskPlan.claim(planId, "deploy", { force: true }).ok === true,
}
console.log("RECOVERY", JSON.stringify({ planId, resumed: recovery.resumed, checks }))
if (Object.values(checks).some((value) => value !== true)) process.exit(1)
process.exit(0)
