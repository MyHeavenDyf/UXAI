import { Effect, Layer, Context } from "effect"
import { eq, and, asc, inArray } from "drizzle-orm"
import * as Log from "@opencode-ai/core/util/log"
import { Database } from "@/storage/db"
import { SessionGroupTable, SessionGroupMappingTable, type SessionGroupNamespace } from "./session-group.sql"
import { SessionTable } from "./session.sql"
import { RuntimeSessionMap } from "@/runtime/session-map"
import type { SessionID } from "./schema"
import type { ProjectID } from "../project/schema"

const log = Log.create({ service: "session-group" })

export type Group = {
  id: string
  project_id: ProjectID
  directory: string
  namespace: SessionGroupNamespace
  name: string
  studio_mode?: "conversation" | "board"
  position: number
  time_created: number
  time_updated: number
}

export type SessionGroupMapping = Record<string, { groupId: string; position: number }>

export type ListResult = {
  groups: Group[]
  mapping: SessionGroupMapping
}

export interface Interface {
  readonly list: (
    directory: string,
    namespace: SessionGroupNamespace,
  ) => Effect.Effect<ListResult, never>
  readonly create: (input: {
    projectID: ProjectID
    directory: string
    namespace: SessionGroupNamespace
    name: string
    studio_mode?: "conversation" | "board"
  }) => Effect.Effect<Group, never>
  readonly rename: (id: string, name: string) => Effect.Effect<void, never>
  readonly remove: (id: string) => Effect.Effect<void, never>
  readonly reorder: (ids: readonly string[]) => Effect.Effect<void, never>
  readonly mapSession: (sessionID: SessionID, groupID: string, position?: number) => Effect.Effect<void, never>
  readonly unmapSession: (sessionID: SessionID) => Effect.Effect<void, never>
  readonly clearGroup: (groupID: string) => Effect.Effect<void, never>
  readonly reorderSessions: (groupID: string, sessionIds: readonly string[]) => Effect.Effect<void, never>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionGroup") {}

function fromRow(row: typeof SessionGroupTable.$inferSelect): Group {
  return {
    id: row.id,
    project_id: row.project_id,
    directory: row.directory,
    namespace: row.namespace as SessionGroupNamespace,
    name: row.name,
    studio_mode: row.studio_mode ?? undefined,
    position: row.position,
    time_created: row.time_created,
    time_updated: row.time_updated,
  }
}

export const layer = Layer.effect(
  Service,
  Effect.sync(() => {
    return Service.of({
      list: (directory, namespace) =>
        Effect.sync(() => {
          const rows = Database.use((db) =>
            db
              .select()
              .from(SessionGroupTable)
              .where(and(eq(SessionGroupTable.directory, directory), eq(SessionGroupTable.namespace, namespace)))
              .orderBy(asc(SessionGroupTable.position), asc(SessionGroupTable.time_created))
              .all(),
          )
          const groups = (rows ?? []).map(fromRow)
          const groupIds = groups.map((g) => g.id)
          const mapping: SessionGroupMapping = {}
          if (groupIds.length > 0) {
            const mappingRows = Database.use((db) =>
              db.select().from(SessionGroupMappingTable).where(inArray(SessionGroupMappingTable.group_id, groupIds)).all(),
            )
            for (const row of mappingRows ?? []) mapping[row.session_id as string] = { groupId: row.group_id, position: row.position }
          }
          return { groups, mapping }
        }),

      create: (input) =>
        Effect.sync(() => {
          const now = Date.now()
          const id = crypto.randomUUID()
          const minPosRow = Database.use((db) =>
            db
              .select({ min: SessionGroupTable.position })
              .from(SessionGroupTable)
              .where(
                and(
                  eq(SessionGroupTable.directory, input.directory),
                  eq(SessionGroupTable.namespace, input.namespace),
                ),
              )
              .all(),
          )
          const minPos = minPosRow?.reduce((acc, r) => Math.min(acc, r.min ?? 0), 0) ?? 0
          Database.use((db) =>
            db
              .insert(SessionGroupTable)
              .values({
                id,
                project_id: input.projectID,
                directory: input.directory,
                namespace: input.namespace,
                name: input.name,
                studio_mode: input.namespace === "studio" ? input.studio_mode ?? "conversation" : null,
                position: minPos - 1,
                time_created: now,
                time_updated: now,
              })
              .run(),
          )
          log.debug("created group", { id, name: input.name, namespace: input.namespace })
          return {
            id,
            project_id: input.projectID,
            directory: input.directory,
            namespace: input.namespace,
            name: input.name,
            studio_mode: input.namespace === "studio" ? input.studio_mode ?? "conversation" : undefined,
            position: minPos - 1,
            time_created: now,
            time_updated: now,
          }
        }),

      rename: (id, name) =>
        Effect.sync(() => {
          Database.use((db) =>
            db
              .update(SessionGroupTable)
              .set({ name, time_updated: Date.now() })
              .where(eq(SessionGroupTable.id, id))
              .run(),
          )
        }),

      remove: (id) =>
        Effect.sync(() => {
          Database.use((db) => {
            db.delete(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.group_id, id)).run()
            db.delete(SessionGroupTable).where(eq(SessionGroupTable.id, id)).run()
          })
        }),

      reorder: (ids) =>
        Effect.sync(() => {
          const now = Date.now()
          Database.use((db) => {
            for (let i = 0; i < ids.length; i++) {
              db.update(SessionGroupTable).set({ position: i, time_updated: now }).where(eq(SessionGroupTable.id, ids[i])).run()
            }
          })
        }),

      mapSession: (sessionID, groupID, position) =>
        Effect.sync(() => {
          const now = Date.now()
          // R8 D-6: DSH runtime sessions live in the RuntimeSessionMap, not the
          // product `session` table — the FK on session_group_mapping.session_id
          // rejected every mapping with "FOREIGN KEY constraint failed". Insert
          // a shadow session row so the FK is satisfied for runtime sessions
          // that never went through the legacy Session service.
          Database.use((db) => {
            const existing = db
              .select({ id: SessionTable.id })
              .from(SessionTable)
              .where(eq(SessionTable.id, sessionID))
              .get()
            if (existing === undefined) {
              const mapping = RuntimeSessionMap.byOctoSession(sessionID)
              if (mapping !== undefined) {
                db.insert(SessionTable)
                  .values({
                    id: sessionID,
                    project_id: "global" as never,
                    slug: `dsh-${mapping.dshSessionID}`,
                    directory: mapping.directory,
                    title: mapping.title ?? "DSH session",
                    version: "local",
                    time_created: now,
                    time_updated: now,
                  })
                  .onConflictDoNothing()
                  .run()
              }
            }
          })
          const pos = position ?? Database.use((db) => {
            const maxRow = db
              .select({ max: SessionGroupMappingTable.position })
              .from(SessionGroupMappingTable)
              .where(eq(SessionGroupMappingTable.group_id, groupID))
              .all()
            return (maxRow?.reduce((acc, r) => Math.max(acc, r.max ?? -1), -1) ?? -1) + 1
          })
          Database.use((db) =>
            db
              .insert(SessionGroupMappingTable)
              .values({ session_id: sessionID, group_id: groupID, position: pos, time_created: now, time_updated: now })
              .onConflictDoUpdate({
                target: SessionGroupMappingTable.session_id,
                set: { group_id: groupID, position: pos, time_updated: now },
              })
              .run(),
          )
        }),

      unmapSession: (sessionID) =>
        Effect.sync(() => {
          Database.use((db) =>
            db.delete(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.session_id, sessionID)).run(),
          )
        }),

      clearGroup: (groupID) =>
        Effect.sync(() => {
          Database.use((db) =>
            db.delete(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.group_id, groupID)).run(),
          )
        }),

      reorderSessions: (groupID, sessionIds) =>
        Effect.sync(() => {
          const now = Date.now()
          Database.use((db) => {
            for (let i = 0; i < sessionIds.length; i++) {
              db.update(SessionGroupMappingTable)
                .set({ position: i, time_updated: now })
                .where(
                  and(
                    eq(SessionGroupMappingTable.session_id, sessionIds[i] as SessionID),
                    eq(SessionGroupMappingTable.group_id, groupID),
                  ),
                )
                .run()
            }
          })
        }),
    })
  }),
)

export const defaultLayer = layer

export * as SessionGroup from "./session-group"
