import type { TestInfo } from "@playwright/test"
import path from "node:path"
import { writeFile } from "node:fs/promises"
import { runDir, junitPath } from "./paths"
import { unitsFor, unitsOf, type Result } from "./variants"

export type RecordInput = {
  executor: string
  worker?: string
  status: "passed" | "failed" | "blocked"
  reason?: string
  startedAt: number
  /** File names inside the test's own output directory; a pattern must match a real file at summary time. */
  evidence: string[]
  head: string
  attempt?: number
  planVersion?: string
  apiFallback?: boolean
  devPackage?: boolean
}

/** Playwright error messages carry ANSI colours; summaries must stay plain text. */
const plain = (reason?: string) =>
  reason
    ? reason
        .replace(/\u001b\[[0-9;]*m/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 600)
    : null

/**
 * Write one record per declared variant of `executor`. The status is the verdict of the
 * assertions that actually ran in this process, never derived from a process exit code.
 */
export async function record(info: TestInfo, input: RecordInput) {
  const declared = unitsFor(input.executor, input.worker)
  if (!declared.length) throw new Error(`no declared variants for ${input.executor} ${input.worker ?? ""}`)
  const dir = runDir(info.config.rootDir)
  const endedAt = Date.now()
  const results: Result[] = declared.map((unit) => ({
    ...unit,
    status: input.status,
    reason: plain(input.reason),
    evidence: input.evidence.map((file) => path.relative(dir, path.join(info.outputDir, file))),
    junit: path.relative(dir, junitPath(info.config.rootDir)),
    testcase: info.title,
    startedAt: new Date(input.startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    durationMs: endedAt - input.startedAt,
    exitCode: null,
    head: input.head,
    attempt: input.attempt ?? Number(process.env.OCTO_ATTEMPT ?? 1),
    planVersion: input.planVersion ?? process.env.OCTO_PLAN_VERSION,
    apiFallback: input.apiFallback,
    devPackage: input.devPackage,
  }))
  // The Playwright worker runs on Node, so no Bun globals here.
  await writeFile(
    info.outputPath((input.worker ?? "result") + ".variants.json"),
    JSON.stringify({ executor: input.executor, worker: input.worker ?? null, head: input.head, results }, null, 2),
  )
}

/** Synthetic records for an executor the runner could not start, with the reason spelled out. */
export async function recordBlocked(dir: string, executor: string, reason: string, head: string) {
  const declared = unitsOf(executor)
  if (!declared.length) throw new Error(`no declared variants for ${executor}`)
  const stamp = new Date().toISOString()
  const results: Result[] = declared.map((unit) => ({
    ...unit,
    status: "blocked",
    reason,
    evidence: [],
    junit: null,
    testcase: null,
    startedAt: stamp,
    endedAt: stamp,
    durationMs: 0,
    exitCode: null,
    head,
    attempt: 1,
  }))
  await writeFile(
    path.join(dir, "blocked-" + executor.replace(/[^a-z0-9]+/gi, "-") + ".variants.json"),
    JSON.stringify({ executor, worker: null, head, results }, null, 2),
  )
}
