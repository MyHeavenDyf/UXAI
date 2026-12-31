import type { TestInfo } from "@playwright/test"
import path from "node:path"
import { writeFile } from "node:fs/promises"
import { runDir, junitPath } from "./paths"
import type { Finding } from "./ui-checks"
import { unitsFor, unitsOf, type Dimensions, type DimensionState, type ManualStep, type Result, type UiFinding } from "./variants"

export type OutcomeStatus = "passed" | "failed" | "blocked" | "pending_review" | "not_applicable" | "skipped"

export type Outcome = {
  variant: string
  status: OutcomeStatus
  reason?: string
  /** File names inside the test's own output directory; a pattern must match a real file at summary time. */
  evidence?: string[]
  dimensions?: Dimensions
  uiFindings?: UiFinding[]
  screenshots?: string[]
  manual?: ManualStep[]
}

export type RecordInput = {
  executor: string
  worker?: string
  status?: OutcomeStatus
  reason?: string
  startedAt: number
  evidence?: string[]
  head: string
  attempt?: number
  planVersion?: string
  apiFallback?: boolean
  devPackage?: boolean
  packageSha256?: string
  model?: string
  /** Per-variant outcomes; without them the single status applies to every declared variant. */
  outcomes?: Outcome[]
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

const state = (findings: Finding[] | undefined, notApplicable: boolean): DimensionState =>
  notApplicable ? "n/a" : !findings ? "pass" : findings.some((finding) => finding.verdict === "fail") ? "fail" : findings.some((finding) => finding.verdict === "review") ? "review" : "pass"

/**
 * The five results of §9. A dimension without findings is "pass" only when its rule set was
 * actually evaluated (an empty list); `notApplicable` must be justified by the caller.
 */
export function five(input: {
  functional: boolean
  content?: Finding[]
  operability?: Finding[]
  visual?: Finding[]
  sideEffects?: Finding[]
  notApplicable?: (keyof Dimensions)[]
}): Dimensions {
  const skip = input.notApplicable ?? []
  return {
    functional: input.functional ? "pass" : "fail",
    content: state(input.content, skip.includes("content")),
    operability: state(input.operability, skip.includes("operability")),
    visual: state(input.visual, skip.includes("visual")),
    sideEffects: state(input.sideEffects, skip.includes("sideEffects")),
  }
}

/**
 * Write one record per declared variant of `executor`. The status is the verdict of the
 * assertions that actually ran in this process, never derived from a process exit code.
 */
export async function record(info: TestInfo, input: RecordInput) {
  const declared = unitsFor(input.executor, input.worker)
  if (!declared.length) throw new Error(`no declared variants for ${input.executor} ${input.worker ?? ""}`)
  const dir = runDir(info.config.rootDir)
  const endedAt = Date.now()
  const relative = (file: string) => path.relative(dir, path.join(info.outputDir, file))
  const results: Result[] = declared.map((unit) => {
    const outcome = input.outcomes?.find((item) => item.variant === unit.variant)
    if (input.outcomes && !outcome) throw new Error(`no outcome recorded for variant ${unit.variant} of ${input.executor}`)
    const status = outcome?.status ?? input.status
    if (!status) throw new Error(`no status for variant ${unit.variant} of ${input.executor}`)
    return {
      ...unit,
      status,
      reason: plain(outcome?.reason ?? input.reason),
      evidence: (outcome?.evidence ?? input.evidence ?? []).map(relative),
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
      packageSha256: input.packageSha256 ?? process.env.OCTO_INSTALLER_SHA256,
      model: input.model,
      dimensions: outcome?.dimensions,
      uiFindings: outcome?.uiFindings,
      screenshots: outcome?.screenshots?.map(relative),
      manual: outcome?.manual?.map((step) => ({ step: step.step, evidence: relative(step.evidence) })),
    }
  })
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
