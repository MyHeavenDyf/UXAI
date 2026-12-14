import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Real cross-process recovery (review §3.3): one OS process creates a plan and
 * dies mid-step with SIGKILL; a second OS process recovers it.
 */
describe("cross-process task recovery", () => {
  test("a killed process's plan is recovered by a new process", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "octo-task-recovery-"))
    const env = { ...process.env, OPENCODE_DB: path.join(dir, "tasks.db") }
    const script = path.join(import.meta.dir, "..", "..", "script", "verify-task-recovery.ts")

    const crash = Bun.spawnSync([process.execPath, "run", script, "--phase=crash"], { env, cwd: path.join(import.meta.dir, "..", "..") })
    // SIGKILL shows up as a non-zero exit; the plan must still be on disk.
    expect(crash.exitCode).not.toBe(0)
    expect(crash.stdout.toString()).toContain("CRASHING")

    const recover = Bun.spawnSync([process.execPath, "run", script, "--phase=recover"], { env, cwd: path.join(import.meta.dir, "..", "..") })
    const output = recover.stdout.toString()
    expect(recover.exitCode).toBe(0)
    const line = output.split("\n").find((entry) => entry.startsWith("RECOVERY "))
    expect(line).toBeDefined()
    const payload = JSON.parse(line!.slice("RECOVERY ".length)) as {
      resumed: Array<{ requeued: string[]; blocked: string[] }>
      checks: Record<string, boolean>
    }
    expect(payload.resumed[0]?.blocked).toEqual(["deploy"])
    expect(Object.values(payload.checks).every((value) => value === true)).toBe(true)
  }, 120_000)
})
