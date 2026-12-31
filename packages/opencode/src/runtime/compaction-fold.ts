import type { MessageV2 } from "@/session/message-v2"

/**
 * Fold a DSH session's projected history at its latest completed compaction.
 *
 * DSH keeps the compacted span on the session surface and only shadows it, so
 * the product's projected rows still carry every pre-compaction turn. The
 * in-tree engine folds such history through `MessageV2.filterCompacted`, which
 * reads the product database and reorders the retained tail ahead of its
 * anchor — two assumptions a DSH projection does not meet (it is read from the
 * event log, and its rows are in log order). This fold keeps the product
 * contract that matters: everything before the latest completed anchor goes,
 * and the anchor, its summary and everything after it stay in log order.
 *
 * An anchor whose summary failed, or one that names no retained row, folds
 * nothing — the in-tree contract keeps the full history in both cases.
 */
export function foldRuntimeCompaction(rows: readonly MessageV2.WithParts[]): MessageV2.WithParts[] {
  let anchorIndex = -1
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    if (row.info.role !== "user") continue
    const part = row.parts.find((item) => item.type === "compaction") as { tail_start_id?: string } | undefined
    if (part === undefined || part.tail_start_id === undefined) continue
    const summary = rows
      .slice(index + 1)
      .find(
        (candidate) =>
          candidate.info.role === "assistant" &&
          (candidate.info as { summary?: boolean }).summary === true &&
          candidate.info.parentID === row.info.id,
      )
    const completed =
      summary !== undefined &&
      (summary.info as { finish?: string }).finish === "stop" &&
      (summary.info as { error?: unknown }).error === undefined
    if (!completed) continue
    if (rows.some((candidate, position) => position > index && candidate.info.id === part.tail_start_id)) anchorIndex = index
  }
  return anchorIndex === -1 ? [...rows] : rows.slice(anchorIndex)
}
