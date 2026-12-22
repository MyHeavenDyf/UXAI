import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"

/** Same digest shape the browser computes (`file-version.ts`): SHA-256, first 8 bytes, hex. */
const versionOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 16)

/** M12.1-0-2/0-3: a sign-off conflict (stale, incomplete, or another round). */
export class ApproveConflict extends Error {
  readonly files: string[]
  constructor(message: string, files: string[] = []) {
    super(message)
    this.name = "ApproveConflict"
    this.files = files
  }
}

export function isApproveConflict(error: unknown): error is ApproveConflict {
  return error instanceof ApproveConflict
}

/** The deliverable files a completed step produced (`result.files`, strings only). */
export function resultFilesOf(result: unknown): string[] {
  if (result === null || typeof result !== "object") return []
  const files = (result as { files?: unknown }).files
  return Array.isArray(files)
    ? [...new Set(files.filter((file): file is string => typeof file === "string"))]
    : []
}

/**
 * The server derives the files a pass has to cover from the step's own result
 * — the client's list is a claim, never the authority (M12.1-0-2). A step with
 * no result files keeps the plain manual sign-off.
 */
export function approveShapeProblems(input: {
  expected: string[]
  files: Record<string, string> | undefined
  passed: boolean
  attempts: number | undefined
  currentAttempts: number
}): string[] {
  if (!input.passed || input.expected.length === 0) return []
  const problems: string[] = []
  const files = input.files ?? {}
  const missing = input.expected.filter((file) => files[file] === undefined)
  if (missing.length > 0) problems.push(`missing file versions: ${missing.join(", ")}`)
  const extra = Object.keys(files).filter((file) => !input.expected.includes(file))
  if (extra.length > 0) problems.push(`unexpected file versions: ${extra.join(", ")}`)
  if (input.attempts === undefined) {
    problems.push("the sign-off must name the attempt round")
  } else if (input.attempts !== input.currentAttempts) {
    problems.push(`the attempt changed: previewed ${input.attempts}, current ${input.currentAttempts}`)
  }
  return problems
}

/** Keep only the files the step actually produced when recording a version map. */
export function acceptApproveFiles(
  expected: string[],
  files: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (files === undefined) return undefined
  if (expected.length === 0) return files
  const kept = Object.entries(files).filter(([file]) => expected.includes(file))
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

/**
 * M12-0-4: a manual sign-off records the content versions the operator looked
 * at. The client's claim is not proof — recompute every file it mentions under
 * the workspace before committing, and reject the write when one moved (or is
 * missing / outside the workspace).
 */
export async function staleApproveFiles(
  directory: string,
  files: Record<string, string> | undefined,
): Promise<string[]> {
  if (files === undefined) return []
  const root = path.resolve(directory)
  const stale: string[] = []
  for (const [file, claimed] of Object.entries(files)) {
    const resolved = path.resolve(root, file)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      stale.push(file)
      continue
    }
    try {
      const info = await stat(resolved)
      if (!info.isFile()) {
        stale.push(file)
        continue
      }
      const bytes = await readFile(resolved)
      if (versionOf(bytes) !== claimed) stale.push(file)
    } catch {
      stale.push(file)
    }
  }
  return stale
}

/**
 * M12.1-0-2/0-3: the single server-side check shared by both HTTP stacks.
 * Shape (missing/extra versions, round) is checked synchronously in
 * `TaskPlan.approveStep`; this adds the disk digest comparison.
 */
export async function approveConflict(
  directory: string,
  input: {
    expected: string[]
    files: Record<string, string> | undefined
    passed: boolean
    attempts: number | undefined
    currentAttempts: number
  },
): Promise<ApproveConflict | undefined> {
  const problems = approveShapeProblems(input)
  if (problems.length > 0) return new ApproveConflict(problems.join("; "))
  if (input.files === undefined) return undefined
  const stale = await staleApproveFiles(directory, input.files)
  if (stale.length > 0) return new ApproveConflict(`signed files changed: ${stale.join(", ")}`, stale)
  return undefined
}

export * as ApproveVersion from "./approve-version"
