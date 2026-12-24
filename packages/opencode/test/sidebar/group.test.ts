import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { eq, inArray } from "drizzle-orm"
import { Database } from "@/storage/db"
import { GlobalBus } from "@/bus/global"
import { ProjectTable } from "@/project/project.sql"
import { ProjectID } from "@/project/schema"
import { SessionTable } from "@/session/session.sql"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SessionID } from "@/session/schema"
import { SidebarDraftTable } from "@/sidebar/draft.sql"
import { SidebarGroup as SidebarGroupService } from "@/sidebar/group"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { SidebarQuery } from "@/sidebar/query"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { resetDatabase } from "../fixture/db"

const sid = (id: string) => SessionID.make(id)
const projectID = ProjectID.make("proj-group")
const otherProjectID = ProjectID.make("proj-group-other")
const projectPath = "/tmp/octo-group-test"
const otherPath = "/tmp/octo-group-other"

function seed() {
  const now = Date.now()
  Database.use((db) => {
    db.insert(ProjectTable)
      .values([
        { id: projectID, worktree: projectPath, name: "Group Project", time_created: now, time_updated: now, sandboxes: [] },
        { id: otherProjectID, worktree: otherPath, name: "Other Project", time_created: now, time_updated: now, sandboxes: [] },
      ])
      .run()
    db.insert(SidebarProjectTable)
      .values([
        {
          id: "sbp-group",
          kind: "linked",
          base_project_id: projectID,
          display_name: "Group Project",
          pinned: 0,
          position: 0,
          hidden_at: null,
          time_created: now,
          time_updated: now,
        },
        {
          id: "sbp-group-other",
          kind: "linked",
          base_project_id: otherProjectID,
          display_name: "Other Project",
          pinned: 0,
          position: 1,
          hidden_at: null,
          time_created: now,
          time_updated: now,
        },
      ])
      .run()
    db.insert(SidebarProjectPathTable)
      .values([
        {
          sidebar_project_id: "sbp-group",
          path: projectPath,
          path_key: normalizeSidebarPath(projectPath).pathKey,
          is_primary: 1,
          time_created: now,
        },
        {
          sidebar_project_id: "sbp-group-other",
          path: otherPath,
          path_key: normalizeSidebarPath(otherPath).pathKey,
          is_primary: 1,
          time_created: now,
        },
      ])
      .run()
    const base = {
      slug: "x",
      directory: projectPath,
      version: "test",
      agent: "octo_make",
      sort_order: 0,
      pinned: 0,
      time_created: now,
      time_updated: now,
    }
    db.insert(SessionTable)
      .values([
        { ...base, id: sid("ses-group-root"), project_id: projectID, title: "Root", scope: "make", sidebar_project_id: "sbp-group" },
        { ...base, id: sid("ses-group-other"), project_id: projectID, title: "Other root", scope: "make", sidebar_project_id: "sbp-group" },
        { ...base, id: sid("ses-group-child"), project_id: projectID, parent_id: sid("ses-group-root"), title: "Child", scope: "make", sidebar_project_id: "sbp-group" },
        { ...base, id: sid("ses-group-insight"), project_id: projectID, title: "Insight", scope: "insight", sidebar_project_id: "sbp-group" },
        { ...base, id: sid("ses-group-archived"), project_id: projectID, title: "Archived", scope: "make", sidebar_project_id: "sbp-group", time_archived: now + 1 },
        { ...base, id: sid("ses-group-wrong-project"), project_id: otherProjectID, directory: otherPath, title: "Wrong", scope: "make", sidebar_project_id: "sbp-group-other" },
      ])
      .run()
  })
}

beforeEach(async () => {
  await resetDatabase()
  seed()
})
afterEach(async () => {
  await resetDatabase()
})

describe("global sidebar group writes", () => {
  test("validates ownership, orders groups/sessions, dissolves with draft migration, and emits events", () => {
    const events: string[] = []
    const listener = (event: { payload: { type: string } }) => {
      if (event.payload.type.startsWith("sidebar.")) events.push(event.payload.type)
    }
    GlobalBus.on("event", listener)
    InstanceLoadMonitor.reset()

    const first = SidebarGroupService.create({ projectId: "sbp-group", scope: "make", name: "  Group One  " })
    expect(first.name).toBe("Group One")
    expect(first.scope).toBe("make")
    expect(() => SidebarGroupService.create({ projectId: "sbp-group", scope: "make", name: "group one" })).toThrow(
      "A group with this name already exists",
    )
    const second = SidebarGroupService.create({ projectId: "sbp-group", scope: "make", name: "Group Two" })

    const renamed = SidebarGroupService.rename({
      id: first.id,
      projectId: "sbp-group",
      scope: "make",
      name: "Renamed Group",
    })
    expect(renamed.name).toBe("Renamed Group")
    expect(() =>
      SidebarGroupService.rename({ id: second.id, projectId: "sbp-group", scope: "make", name: "renamed group" }),
    ).toThrow("A group with this name already exists")
    expect(() => SidebarGroupService.reorder({ projectId: "sbp-group", scope: "make", ids: [first.id] })).toThrow(
      "Group order must contain exactly",
    )
    expect(SidebarGroupService.reorder({ projectId: "sbp-group", scope: "make", ids: [second.id, first.id] })).toEqual([
      second.id,
      first.id,
    ])

    expect(() =>
      SidebarGroupService.mapSession({
        sessionId: "ses-group-child",
        scope: "make",
        projectId: "sbp-group",
        groupId: first.id,
      }),
    ).toThrow("Only root sessions")
    expect(() =>
      SidebarGroupService.mapSession({
        sessionId: "ses-group-insight",
        scope: "make",
        projectId: "sbp-group",
        groupId: first.id,
      }),
    ).toThrow("Session belongs to another scope")
    expect(() =>
      SidebarGroupService.mapSession({
        sessionId: "ses-group-wrong-project",
        scope: "make",
        projectId: "sbp-group",
        groupId: first.id,
      }),
    ).toThrow("Session belongs to another project")
    expect(() =>
      SidebarGroupService.mapSession({
        sessionId: "ses-group-archived",
        scope: "make",
        projectId: "sbp-group",
        groupId: first.id,
      }),
    ).toThrow("Archived sessions cannot be moved")

    expect(
      SidebarGroupService.mapSession({
        sessionId: "ses-group-root",
        scope: "make",
        projectId: "sbp-group",
        groupId: first.id,
      }),
    ).toEqual({ sessionId: sid("ses-group-root"), groupId: first.id })
    SidebarGroupService.mapSession({
      sessionId: "ses-group-other",
      scope: "make",
      projectId: "sbp-group",
      groupId: first.id,
    })
    expect(
      SidebarQuery.groupSessions({ groupId: first.id, scope: "make" }).items.map((session) => session.id).sort(),
    ).toEqual(["ses-group-other", "ses-group-root"])

    expect(() =>
      SidebarGroupService.reorderSessions({
        groupId: first.id,
        projectId: "sbp-group",
        scope: "make",
        sessionIds: ["ses-group-other", "ses-group-child"],
      }),
    ).toThrow("Every session must belong")
    expect(
      SidebarGroupService.reorderSessions({
        groupId: first.id,
        projectId: "sbp-group",
        scope: "make",
        sessionIds: ["ses-group-other", "ses-group-root"],
      }),
    ).toEqual([sid("ses-group-other"), sid("ses-group-root")])
    expect(
      Database.use((db) =>
        db
          .select({ sessionID: SessionGroupMappingTable.session_id, position: SessionGroupMappingTable.position })
          .from(SessionGroupMappingTable)
          .where(eq(SessionGroupMappingTable.group_id, first.id))
          .orderBy(SessionGroupMappingTable.position)
          .all(),
      ),
    ).toEqual([
      { sessionID: sid("ses-group-other"), position: 0 },
      { sessionID: sid("ses-group-root"), position: 1 },
    ])

    const now = Date.now()
    Database.use((db) =>
      db
        .insert(SidebarDraftTable)
        .values({
          id: "draft-group",
          scope: "make",
          sidebar_project_id: "sbp-group",
          group_id: first.id,
          session_id: null,
          content_json: "{}",
          preview_text: "draft",
          content_version: 1,
          revision: 1,
          non_empty: 1,
          time_created: now,
          time_updated: now,
        })
        .run(),
    )
    const dissolved = SidebarGroupService.dissolve({ id: first.id, projectId: "sbp-group", scope: "make" })
    expect(dissolved.groupId).toBe(first.id)
    expect(dissolved.sessionIds.map(String).sort()).toEqual(["ses-group-other", "ses-group-root"])
    expect(dissolved.draftIds).toEqual(["draft-group"])
    expect(Database.use((db) => db.select().from(SessionGroupTable).where(eq(SessionGroupTable.id, first.id)).all())).toEqual([])
    expect(
      Database.use((db) =>
        db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(inArray(SessionTable.id, [sid("ses-group-root"), sid("ses-group-other")]))
          .all(),
      ),
    ).toHaveLength(2)
    expect(
      Database.use((db) =>
        db.select({ group_id: SidebarDraftTable.group_id }).from(SidebarDraftTable).where(eq(SidebarDraftTable.id, "draft-group")).get(),
      ),
    ).toEqual({ group_id: null })

    expect(events).toContain("sidebar.group.changed")
    expect(events).toContain("sidebar.mapping.changed")
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    GlobalBus.off("event", listener)
  })
})
