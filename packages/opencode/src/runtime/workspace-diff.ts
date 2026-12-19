import * as Log from "@opencode-ai/core/util/log"
import { Snapshot } from "@/snapshot"
import type { ControlPlane, WorkspaceChangedFile, WorkspaceFileDiff } from "./control"

const log = Log.create({ service: "runtime-workspace-diff" })

/**
 * Upper bound of files one session diff answers with.
 *
 * `dsh-workspace-changes` already caps one turn's summary at its own `maxFiles`
 * (500); this bounds the whole session, and a session that exceeds it is
 * truncated here rather than answered partially without saying so — the log
 * line names how many entries were dropped.
 */
const MAX_DIFF_FILES = 500

/** One unified patch in the product's `Snapshot.FileDiff.patch` shape. */
function unifiedPatch(display: string, diff: WorkspaceFileDiff | null) {
  if (diff === null || diff.kind !== "text" || diff.hunks.length === 0) return ""
  const body = diff.hunks.flatMap((hunk) => [
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    ...hunk.lines,
  ])
  return [`--- a/${display}`, `+++ b/${display}`, ...body].join("\n") + "\n"
}

/** Bounded-concurrency helper: at most `limit` tasks in flight. */
async function pooled<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index]!)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * The files one DSH session changed, in the product's `Snapshot.FileDiff` shape
 * (M10-C-1).
 *
 * The data is DSH's own: every `workspace/changes` event announces one
 * top-level turn's summary, and the `workspaceChanges` service serves each
 * listed file's turn-start/turn-end comparison. A later turn's entry for the
 * same file wins, because that is the state the session ends in.
 *
 * `available: false` means the composition mounts no `workspace-changes`
 * plugin; the caller answers an empty diff, which is what the capability matrix
 * used to call `overlay-empty`.
 */
export async function readSessionDiff(control: ControlPlane, dshSessionID: string): Promise<Snapshot.FileDiff[]> {
  const { available, changes } = await control.workspaceChanges(dshSessionID)
  if (!available) return []

  const latest = new Map<string, { file: WorkspaceChangedFile; seq: number; index: number }>()
  for (const change of changes) {
    const summary = change.summary
    if (summary === null) continue
    summary.files.forEach((file, index) => latest.set(file.display, { file, seq: change.seq, index }))
  }
  const entries = [...latest.values()]
  if (entries.length > MAX_DIFF_FILES) {
    log.warn("session diff truncated", { session: dshSessionID, files: entries.length, kept: MAX_DIFF_FILES })
  }

  return pooled(entries.slice(0, MAX_DIFF_FILES), 8, async (entry) => {
    const comparison = await control
      .workspaceDiff(dshSessionID, entry.seq, entry.index)
      .then((result) => result.diff)
      .catch(() => null)
    const status =
      comparison !== null && comparison.kind === "text"
        ? !comparison.before && comparison.after
          ? ("added" as const)
          : comparison.before && !comparison.after
            ? ("deleted" as const)
            : ("modified" as const)
        : undefined
    return {
      file: entry.file.display,
      patch: unifiedPatch(entry.file.display, comparison),
      additions: entry.file.added,
      deletions: entry.file.deleted,
      ...(status === undefined ? {} : { status }),
    } satisfies Snapshot.FileDiff
  })
}

export * as RuntimeWorkspaceDiff from "./workspace-diff"
