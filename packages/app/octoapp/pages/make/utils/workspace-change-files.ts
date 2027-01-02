import { absoluteLinkPath } from "./fastui-export"

/** One `workspace/changes` entry as the runtime answers it. */
export type WorkspaceChange = {
  messageID?: string
  summary: {
    cwd: string
    files: Array<{ path: string; present?: boolean }>
  } | null
}

export type ChangedFile = { path: string; present: boolean }

/**
 * The files one turn's workspace summaries name, as absolute paths.
 *
 * DSH summarizes a whole DSH turn and splices every queued prompt into it, so a
 * summary covers several product turns; only `messageID` says which turn a
 * summary belongs to. `present: false` marks a file the turn deleted after
 * writing it, so the caller can withdraw a card it already offered.
 */
export function workspaceChangeFiles(changes: readonly WorkspaceChange[], messageID: string): ChangedFile[] {
  return changes.flatMap((change) => {
    const summary = change.summary
    if (!summary || change.messageID !== messageID) return []
    return summary.files.map((file) => ({
      path: absoluteLinkPath(file.path.replace(/^\.\//, ""), summary.cwd),
      present: file.present !== false,
    }))
  })
}
