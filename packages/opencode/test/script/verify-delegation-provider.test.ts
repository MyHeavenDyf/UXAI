import { describe, expect, test } from "bun:test"
import path from "node:path"
import {
  DELEGATION_FAILURE_KINDS,
  delegationFailures,
  injectDelegationFailure,
  type DelegationRecord,
} from "../../script/verify-delegation-provider"

/**
 * M10-J-5: the R-44 delegation evidence is only trustworthy if its verdict can
 * fail. These tests inject one failure condition at a time and require the
 * verdict to report it; the process-level cases below require the script to
 * exit non-zero when a failure is injected.
 */
const healthy: DelegationRecord = {
  provider: "octo-bench",
  model: "self-test-model",
  preset: "octo_make",
  subagentCalls: 1,
  childSession: { sessionId: "ses_child", parentSessionId: "ses_parent" },
  presets: ["octo_make", "octo_plan"],
  brokenPresets: [],
  drift: { missing: [], stale: [] },
}

const script = path.join(import.meta.dir, "..", "..", "script", "verify-delegation-provider.ts")

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, script, ...args], {
    cwd: path.join(import.meta.dir, "..", ".."),
    env: { ...process.env, OCTO_DSH_BIN: "", OCTO_BENCH_BASE_URL: "", OCTO_BENCH_API_KEY: "", OCTO_BENCH_MODEL: "" },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

describe("verify-delegation-provider verdict", () => {
  test("a healthy record passes", () => {
    expect(delegationFailures(healthy)).toEqual([])
  })

  test("every injected failure is detected", () => {
    for (const kind of DELEGATION_FAILURE_KINDS) {
      const failures = delegationFailures(injectDelegationFailure(healthy, kind))
      expect(failures.length, `${kind} must produce at least one failure`).toBeGreaterThan(0)
    }
  })

  test("an unknown preset in the roster is a failure", () => {
    expect(delegationFailures({ ...healthy, preset: "octo_missing" }).length).toBeGreaterThan(0)
  })

  test("a child session without an id is a failure", () => {
    expect(delegationFailures({ ...healthy, childSession: { parentSessionId: "ses_parent" } }).length).toBeGreaterThan(0)
  })

  test("an unavailable drift report is a failure", () => {
    expect(delegationFailures({ ...healthy, drift: null }).length).toBeGreaterThan(0)
  })
})

describe("verify-delegation-provider process exit code", () => {
  test("--self-test proves every check can fail", async () => {
    const result = await run(["--self-test"])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("DELEGATION SELF-TEST")
    // The self-test must never be mistakable for the real evidence line.
    expect(result.stdout).not.toContain("\nDELEGATION {")
  })

  test("an injected failure exits non-zero", async () => {
    const result = await run(["--self-test", "--inject-failure=no-subagent-call"])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain("DELEGATION FAILED")
  })

  test("every injected failure kind exits non-zero", async () => {
    for (const kind of DELEGATION_FAILURE_KINDS) {
      const result = await run(["--self-test", `--inject-failure=${kind}`])
      expect(result.exitCode, `${kind} must exit non-zero`).not.toBe(0)
    }
  })

  test("an unknown failure kind exits non-zero", async () => {
    const result = await run(["--self-test", "--inject-failure=not-a-kind"])
    expect(result.exitCode).not.toBe(0)
  })

  test("the real run without credentials exits non-zero", async () => {
    const result = await run([])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain("DELEGATION FAILED")
  })
})
