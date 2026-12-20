import { and, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import type { SessionID } from "@/session/schema"
import { normalizeSidebarPath } from "./path"
import { SidebarProjectPathTable } from "./project.sql"
import { scopeForRootAgent, type SidebarScope } from "./scope"

export type SessionTarget = {
  scope: SidebarScope
  sidebarProjectId?: string
}

type SessionLinkRow = {
  scope: SidebarScope
  sidebar_project_id: string | null
}

export function projectForDirectory(directory: string): string | undefined {
  const pathKey = normalizeSidebarPath(directory).pathKey
  const rows = Database.use((db) =>
    db
      .select({ id: SidebarProjectPathTable.sidebar_project_id })
      .from(SidebarProjectPathTable)
      .where(and(eq(SidebarProjectPathTable.path_key, pathKey), eq(SidebarProjectPathTable.is_primary, 1)))
      .all(),
  )
  const ids = new Set(rows.map((row) => row.id))
  return ids.size === 1 ? [...ids][0] : undefined
}

function parentLink(id: SessionID): SessionLinkRow | undefined {
  return Database.use((db) =>
    db
      .select({ scope: SessionTable.scope, sidebar_project_id: SessionTable.sidebar_project_id })
      .from(SessionTable)
      .where(eq(SessionTable.id, id))
      .get(),
  )
}

// New sessions resolve target from the server-side parent/fork chain first. A
// root uses the explicit scope or the audited agent mapping; unknown new agents
// stay general rather than entering the read-only legacy bucket. Historical
// backfill uses the migration resolver instead.
export function resolveSessionTarget(input: {
  agent?: string | null
  parentID?: SessionID
  forkedFrom?: SessionID
  scope?: SidebarScope
  directory: string
}): SessionTarget {
  const inherited = input.parentID
    ? parentLink(input.parentID)
    : input.forkedFrom
      ? parentLink(input.forkedFrom)
      : undefined
  if (inherited) {
    if (input.scope && input.scope !== inherited.scope) throw new Error("SESSION_SCOPE_MISMATCH")
    return {
      scope: inherited.scope,
      sidebarProjectId: inherited.sidebar_project_id ?? undefined,
    }
  }
  if (input.scope === "legacy") throw new Error("SESSION_SCOPE_INVALID")
  const scope = input.scope ?? scopeForRootAgent(input.agent) ?? "general"
  return {
    scope,
    sidebarProjectId: projectForDirectory(input.directory),
  }
}

export * as SessionTarget from "./resolver"
