import { createHash, randomUUID } from "node:crypto"
import { and, desc, eq, inArray, or } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeEvidenceTable } from "./evidence.sql"

export type EvidenceInput = {
  planId: string
  stepId: string
  sessionID?: string
  fence: number
  tool: string
  command?: string
  exitCode?: number
  /** Trusted executor output; only a hash + bounded summary are stored. */
  output?: string
}

export type EvidenceRow = {
  evidenceId: string
  planId: string
  stepId: string
  sessionID?: string
  fence: number
  tool: string
  command?: string
  exitCode?: number
  /**
   * What the host actually observed: `command` only when a real exit code was
   * reported by the executor, otherwise `tool` (a general tool result, or an
   * error without an exit code). A `tool` row can never stand in for command
   * verification (M2).
   */
  kind: "command" | "tool"
  outputHash?: string
  outputSummary?: string
  createdAt: number
}

const toRow = (row: typeof RuntimeEvidenceTable.$inferSelect): EvidenceRow => ({
  evidenceId: row.evidence_id,
  planId: row.plan_id,
  stepId: row.step_id,
  ...(row.session_id === null ? {} : { sessionID: row.session_id }),
  fence: row.fence,
  tool: row.tool,
  ...(row.command === null ? {} : { command: row.command }),
  ...(row.exit_code === null ? {} : { exitCode: row.exit_code }),
  kind: row.exit_code === null ? "tool" : "command",
  ...(row.output_hash === null ? {} : { outputHash: row.output_hash }),
  ...(row.output_summary === null ? {} : { outputSummary: row.output_summary }),
  createdAt: row.created_at,
})

/**
 * M12-2-2: only the shell executor can produce command evidence. A general
 * tool may carry a `command` argument and even an `exitCode` metadata field;
 * neither proves a command ran.
 */
const COMMAND_TOOLS = new Set(["bash"])

export function isCommandTool(name: string) {
  return COMMAND_TOOLS.has(name)
}

/**
 * Append-only trusted evidence written by the host when a tool actually ran
 * inside a claimed plan step (D-099). Models never write this table.
 */
export const Evidence = {
  record(input: EvidenceInput): EvidenceRow {
    const evidenceId = `evd_${randomUUID()}`
    const output = input.output ?? ""
    Database.use((db) =>
      db
        .insert(RuntimeEvidenceTable)
        .values({
          evidence_id: evidenceId,
          plan_id: input.planId,
          step_id: input.stepId,
          session_id: input.sessionID ?? null,
          fence: input.fence,
          tool: input.tool,
          command: input.command ?? null,
          exit_code: input.exitCode ?? null,
          output_hash: output ? createHash("sha256").update(output).digest("hex") : null,
          output_summary: output ? output.slice(0, 500) : null,
          created_at: Date.now(),
        })
        .run(),
    )
    return Evidence.get(evidenceId)!
  },

  get(evidenceId: string): EvidenceRow | undefined {
    const row = Database.use((db) =>
      db.select().from(RuntimeEvidenceTable).where(eq(RuntimeEvidenceTable.evidence_id, evidenceId)).get(),
    )
    return row ? toRow(row) : undefined
  },

  /** Newest first; pass `fence` to restrict to one attempt. */
  forStep(planId: string, stepId: string, fence?: number): EvidenceRow[] {
    const rows = Database.use((db) =>
      db
        .select()
        .from(RuntimeEvidenceTable)
        .where(
          fence === undefined
            ? and(eq(RuntimeEvidenceTable.plan_id, planId), eq(RuntimeEvidenceTable.step_id, stepId))
            : and(
                eq(RuntimeEvidenceTable.plan_id, planId),
                eq(RuntimeEvidenceTable.step_id, stepId),
                eq(RuntimeEvidenceTable.fence, fence),
              ),
        )
        .orderBy(desc(RuntimeEvidenceTable.created_at))
        .all(),
    )
    return rows.map(toRow)
  },

  /** Drop the evidence of deleted sessions and plans (M8 B-04). */
  remove(input: { sessionIDs?: readonly string[]; planIDs?: readonly string[] }) {
    const sessionIDs = input.sessionIDs ?? []
    const planIDs = input.planIDs ?? []
    if (sessionIDs.length === 0 && planIDs.length === 0) return
    Database.use((db) =>
      db
        .delete(RuntimeEvidenceTable)
        .where(
          or(
            ...(sessionIDs.length === 0 ? [] : [inArray(RuntimeEvidenceTable.session_id, [...sessionIDs])]),
            ...(planIDs.length === 0 ? [] : [inArray(RuntimeEvidenceTable.plan_id, [...planIDs])]),
          ),
        )
        .run(),
    )
  },
}

export * as RuntimeEvidence from "./evidence"
