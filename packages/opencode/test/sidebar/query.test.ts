import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "@/storage/db"
import { GlobalBus } from "@/bus/global"
import { ProjectTable } from "@/project/project.sql"
import { ProjectID } from "@/project/schema"
import { SessionTable } from "@/session/session.sql"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SessionID } from "@/session/schema"
import { ScheduleRunTable } from "@/schedule/schedule.sql"
import { SidebarDraftTable } from "@/sidebar/draft.sql"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { SidebarQuery } from "@/sidebar/query"
import { SidebarError } from "@/sidebar/error"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { trackPendingAsk as trackPermission } from "@/permission/pending-registry"
import { clearPendingAsks as clearPermissions } from "@/permission/pending-registry"
import { PermissionID } from "@/permission/schema"
import { trackPendingAsk as trackQuestion } from "@/question/pending-registry"
import { clearPendingAsks as clearQuestions } from "@/question/pending-registry"
import { QuestionID } from "@/question/schema"
import { resetDatabase } from "../fixture/db"

const sid = (id: string) => SessionID.make(id)
const now = 20_000

function seed() {
  const projectPath = "/tmp/octo-read-project"
  const hiddenPath = "/tmp/octo-hidden-project"
  const makeInsight = normalizeSidebarPath(projectPath)
  const hiddenKey = normalizeSidebarPath(hiddenPath)
  const projectID = ProjectID.make("proj-read")
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({
        id: projectID,
        worktree: projectPath,
        name: "Read Project",
        time_created: now,
        time_updated: now,
        sandboxes: [],
      })
      .run()
    const projects = [
      {
        id: "sbp-read",
        kind: "linked" as const,
        base_project_id: projectID,
        display_name: "Read Project",
        pinned: 0,
        position: 0,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      },
      {
        id: "sbp-hidden",
        kind: "linked" as const,
        base_project_id: projectID,
        display_name: "Hidden Project",
        pinned: 0,
        position: 1,
        hidden_at: now + 1,
        time_created: now,
        time_updated: now,
      },
    ]
    db.insert(SidebarProjectTable).values(projects).run()
    db.insert(SidebarProjectPathTable)
      .values([
        {
          sidebar_project_id: "sbp-read",
          path: projectPath,
          path_key: makeInsight.pathKey,
          is_primary: 1,
          time_created: now,
        },
        {
          sidebar_project_id: "sbp-hidden",
          path: hiddenPath,
          path_key: hiddenKey.pathKey,
          is_primary: 1,
          time_created: now,
        },
      ])
      .run()
    db.insert(SessionGroupTable)
      .values([
        {
          id: "grp-one",
          project_id: projectID,
          directory: projectPath,
          namespace: "make",
          sidebar_project_id: "sbp-read",
          name: "Group One",
          position: 0,
          time_created: now,
          time_updated: now,
        },
        {
          id: "grp-two",
          project_id: projectID,
          directory: projectPath,
          namespace: "make",
          sidebar_project_id: "sbp-read",
          name: "Group Two",
          position: 1,
          time_created: now,
          time_updated: now,
        },
        {
          id: "grp-insight",
          project_id: projectID,
          directory: projectPath,
          namespace: "insight",
          sidebar_project_id: "sbp-read",
          name: "Insight Group",
          position: 0,
          time_created: now,
          time_updated: now,
        },
      ])
      .run()
    const sessions = [
      { id: "ses-pinned", pinned: 1, sort_order: 3, title: "Pinned root" },
      { id: "ses-scheduled-title", pinned: 0, sort_order: 4, title: "Scheduled: user task" },
      { id: "ses-scheduled-run", pinned: 0, sort_order: 5, title: "Run task" },
      { id: "ses-recent", pinned: 0, sort_order: 6, title: "Recent root" },
      { id: "ses-grouped", pinned: 1, sort_order: 7, title: "Grouped session" },
      { id: "ses-archived", pinned: 0, sort_order: 8, title: "Archived root", archived: now + 500 },
      { id: "ses-child", pinned: 0, sort_order: 9, title: "Child session", parent_id: "ses-pinned" },
      { id: "ses-insight", pinned: 0, sort_order: 10, title: "Insight root", scope: "insight" as const },
    ].map((item) => ({
      id: sid(item.id),
      project_id: projectID,
      parent_id: item.parent_id ? sid(item.parent_id) : null,
      slug: item.id,
      directory: projectPath,
      title: item.title,
      version: "test",
      agent: item.id === "ses-insight" ? "octo_insight" : "octo_make",
      scope: item.scope ?? ("make" as const),
      sidebar_project_id: "sbp-read",
      pinned: item.pinned,
      sort_order: item.sort_order,
      time_created: now,
      time_updated: now + item.sort_order,
      time_archived: item.archived ?? null,
    }))
    db.insert(SessionTable).values(sessions).run()
    db.insert(SessionGroupMappingTable)
      .values([
        {
          session_id: sid("ses-grouped"),
          group_id: "grp-one",
          position: 2,
          time_created: now,
          time_updated: now,
        },
      ])
      .run()
    db.insert(ScheduleRunTable)
      .values({
        id: "srun-read" as never,
        task_id: "task-read" as never,
        session_id: sid("ses-scheduled-run"),
        status: "success",
        started_at: now,
        finished_at: now + 1,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SidebarDraftTable)
      .values({
        id: "draft-read",
        scope: "make",
        sidebar_project_id: "sbp-read",
        group_id: "grp-one",
        session_id: null,
        content_json: "{}",
        preview_text: "draft",
        content_version: 1,
        revision: 1,
        non_empty: 1,
        time_created: now,
        time_updated: now,
      })
      .run()
  })
  return { projectPath, hiddenPath }
}

beforeEach(async () => {
  await resetDatabase()
})
afterEach(async () => {
  clearPermissions()
  clearQuestions()
  await resetDatabase()
})

describe("global sidebar read queries", () => {
  test("returns summary, sections, group pages and located sessions with stable filters", async () => {
    const fixture = seed()
    const summary = await SidebarQuery.projectSummary({ projectId: "sbp-read", scope: "make" })
    expect(summary.project.id).toBe("sbp-read")
    expect(summary.groupCount).toBe(2)
    expect(summary.groups.items.map((group) => group.id)).toEqual(["grp-one", "grp-two"])
    expect(summary.groups.items[0].sessionCount).toBe(1)
    expect(summary.groups.items[0].draftCount).toBe(1)
    expect(summary.draftCount).toBe(1)
    expect(summary.pinned.items.map((session) => session.id)).toEqual(["ses-pinned"])
    expect(summary.pinned.items[0].scheduled).toBe(false)
    expect(summary.scheduled.items.map((session) => session.id).sort()).toEqual([
      "ses-scheduled-run",
      "ses-scheduled-title",
    ])
    expect(summary.recent.items.map((session) => session.id)).toEqual(["ses-recent"])
    expect(summary.pinned.items.some((session) => session.id === "ses-grouped")).toBe(false)
    expect(Object.keys(summary.recent.items[0])).not.toContain("content")
    expect(Object.keys(summary.recent.items[0])).not.toContain("messages")

    const group = SidebarQuery.groupSessions({ groupId: "grp-one", scope: "make" })
    expect(group.group.id).toBe("grp-one")
    expect(group.items.map((session) => session.id)).toEqual(["ses-grouped"])
    expect(group.total).toBe(1)

    const archived = SidebarQuery.projectSessions({ projectId: "sbp-read", scope: "make", section: "archived" })
    expect(archived.items.map((session) => session.id)).toEqual(["ses-archived"])
    expect(archived.items[0].archived).toBe(true)

    const located = SidebarQuery.sessionLocation({ sessionId: "ses-grouped", scope: "make" })
    expect(located.session.groupId).toBe("grp-one")
    expect(located.group?.id).toBe("grp-one")
    expect(located.section).toBe("group")

    const root = SidebarQuery.sessionLocation({ sessionId: "ses-recent", scope: "make" })
    expect(root.section).toBe("recent")
    expect(root.group).toBeUndefined()

    await expect(SidebarQuery.projectSummary({ projectId: "sbp-hidden", scope: "make" })).rejects.toMatchObject({
      code: "PROJECT_REMOVED",
    })
    expect(() => SidebarQuery.sessionLocation({ sessionId: "ses-insight", scope: "make" })).toThrow(
      "Session belongs to another scope",
    )
    expect(fixture.projectPath).toContain("read-project")
    void fixture.hiddenPath
  })

  test("updates pin, sort, archive and root section order without loading instances", async () => {
    seed()
    InstanceLoadMonitor.reset()
    const pinned = await SidebarQuery.updateSession({
      sessionId: "ses-recent",
      scope: "make",
      projectId: "sbp-read",
      pinned: true,
    })
    expect(pinned.pinned).toBe(true)
    expect(pinned.section).toBe("pinned")
    const unpinned = await SidebarQuery.updateSession({
      sessionId: "ses-pinned",
      scope: "make",
      projectId: "sbp-read",
      pinned: false,
    })
    expect(unpinned.pinned).toBe(false)
    const sorted = await SidebarQuery.updateSession({
      sessionId: "ses-recent",
      scope: "make",
      projectId: "sbp-read",
      sortOrder: 2,
    })
    expect(sorted.sortOrder).toBe(2)
    const archived = await SidebarQuery.updateSession({
      sessionId: "ses-recent",
      scope: "make",
      projectId: "sbp-read",
      archived: true,
    })
    expect(archived.archived).toBe(true)
    expect(archived.section).toBe("archived")
    expect(
      (await SidebarQuery.projectSessions({ projectId: "sbp-read", scope: "make", section: "archived" })).items.map(
        (item) => item.id,
      ),
    ).toContain("ses-recent")

    await expect(
      SidebarQuery.updateSession({
        sessionId: "ses-recent",
        scope: "make",
        projectId: "sbp-read",
        pinned: true,
      }),
    ).rejects.toMatchObject({ code: "SESSION_TARGET_MISMATCH" })
    await expect(
      SidebarQuery.updateSession({ sessionId: "ses-child", scope: "make", projectId: "sbp-read", pinned: true }),
    ).rejects.toMatchObject({ code: "SESSION_NOT_ROOT" })
    await expect(
      SidebarQuery.updateSession({ sessionId: "ses-insight", scope: "make", projectId: "sbp-read", pinned: true }),
    ).rejects.toMatchObject({ code: "SESSION_SCOPE_MISMATCH" })
    const unarchived = await SidebarQuery.updateSession({
      sessionId: "ses-recent",
      scope: "make",
      projectId: "sbp-read",
      archived: false,
    })
    expect(unarchived.archived).toBe(false)
    await expect(
      SidebarQuery.updateSession({ sessionId: "ses-pinned", scope: "make", projectId: "sbp-read", sortOrder: -1 }),
    ).rejects.toMatchObject({ code: "INVALID_BODY" })

    const reordered = await SidebarQuery.reorderSessions({
      scope: "make",
      projectId: "sbp-read",
      section: "scheduled",
      sessionIds: ["ses-scheduled-run", "ses-scheduled-title"],
    })
    expect(reordered).toEqual(["ses-scheduled-run", "ses-scheduled-title"])
    const scheduled = SidebarQuery.projectSessions({ projectId: "sbp-read", scope: "make", section: "scheduled" })
    expect(scheduled.items.map((item) => item.id)).toEqual(["ses-scheduled-run", "ses-scheduled-title"])
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "pinned",
        sessionIds: ["ses-grouped"],
      }),
    ).rejects.toMatchObject({ code: "SESSION_TARGET_MISMATCH" })
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "pinned",
        sessionIds: ["ses-archived"],
      }),
    ).rejects.toMatchObject({ code: "SESSION_TARGET_MISMATCH" })
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "recent",
        sessionIds: ["ses-child"],
      }),
    ).rejects.toMatchObject({ code: "SESSION_NOT_ROOT" })
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "recent",
        sessionIds: ["ses-scheduled-run"],
      }),
    ).rejects.toMatchObject({ code: "SESSION_TARGET_MISMATCH" })
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "scheduled",
        sessionIds: ["ses-scheduled-run", "ses-scheduled-run"],
      }),
    ).rejects.toMatchObject({ code: "INVALID_BODY" })
    await expect(
      SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "scheduled",
        sessionIds: ["ses-missing"],
      }),
    ).rejects.toMatchObject({ code: "SESSION_TARGET_MISMATCH" })
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
  })

  test("emits sidebar session change events for pin and reorder writes", async () => {
    seed()
    const events: Array<{ payload?: { type?: string; properties?: Record<string, unknown> } }> = []
    const handler = (event: { payload?: { type?: string; properties?: Record<string, unknown> } }) => {
      if (event.payload?.type === "sidebar.session.changed") events.push(event)
    }
    GlobalBus.on("event", handler)
    try {
      await SidebarQuery.updateSession({
        sessionId: "ses-recent",
        scope: "make",
        projectId: "sbp-read",
        pinned: true,
      })
      await SidebarQuery.reorderSessions({
        scope: "make",
        projectId: "sbp-read",
        section: "scheduled",
        sessionIds: ["ses-scheduled-run", "ses-scheduled-title"],
      })
      expect(events.some((event) => event.payload?.properties?.action === "pinned")).toBe(true)
      expect(events.some((event) => event.payload?.properties?.action === "reordered")).toBe(true)
    } finally {
      GlobalBus.off("event", handler)
    }
  })

  test("search stays inside the scope and excludes archived or hidden projects", async () => {
    seed()
    const projects = SidebarQuery.search({ type: "project", q: "Read", scope: "make" })
    expect(projects.items.map((item) => item.id)).toContain("sbp-read")
    expect(projects.items.map((item) => item.id)).not.toContain("sbp-hidden")

    const groups = SidebarQuery.search({ type: "group", q: "Group", scope: "make" })
    expect(groups.items.map((item) => item.id)).toEqual(["grp-one", "grp-two"])
    const insightGroups = SidebarQuery.search({ type: "group", q: "Group", scope: "insight" })
    expect(insightGroups.items.map((item) => item.id)).toEqual(["grp-insight"])

    const sessions = SidebarQuery.search({ type: "session", q: "root", scope: "make" })
    expect(sessions.items.map((item) => item.id).sort()).toEqual([
      "ses-pinned",
      "ses-recent",
    ])
    expect(sessions.items.map((item) => item.id)).not.toContain("ses-archived")
    expect(sessions.items.map((item) => item.id)).not.toContain("ses-child")
    const archived = SidebarQuery.search({ type: "session", q: "root", scope: "make", includeArchived: true })
    expect(archived.items.map((item) => item.id)).toContain("ses-archived")
    const grouped = SidebarQuery.search({ type: "session", q: "Grouped", scope: "make" })
    expect(grouped.items.map((item) => item.id)).toEqual(["ses-grouped"])
    const insightSessions = SidebarQuery.search({ type: "session", q: "root", scope: "insight" })
    expect(insightSessions.items.map((item) => item.id)).toEqual(["ses-insight"])
    expect(() => SidebarQuery.search({ type: "group", q: "x", scope: "pattern" })).not.toThrow()
  })

  test("all read endpoints stay free of instance bootstrap and aggregate pending activity", async () => {
    seed()
    const permissionID = PermissionID.ascending()
    trackPermission(permissionID, {
      directory: "/tmp/read-project",
      project: "proj-read",
      info: {
        id: permissionID,
        sessionID: sid("ses-pinned"),
        permission: "read",
        patterns: ["*"],
        metadata: {},
        always: [],
      },
    })
    const questionID = QuestionID.ascending()
    trackQuestion(questionID, {
      directory: "/tmp/read-project",
      project: "proj-read",
      info: {
        id: questionID,
        sessionID: sid("ses-recent"),
        questions: [],
      },
    })

    InstanceLoadMonitor.reset()
    SidebarQuery.bootstrap({ scope: "make" })
    await SidebarQuery.projectSummary({ projectId: "sbp-read", scope: "make" })
    SidebarQuery.projectGroups({ projectId: "sbp-read", scope: "make" })
    SidebarQuery.projectSessions({ projectId: "sbp-read", scope: "make", section: "pinned" })
    SidebarQuery.groupSessions({ groupId: "grp-one", scope: "make" })
    SidebarQuery.sessionLocation({ sessionId: "ses-pinned", scope: "make" })
    SidebarQuery.search({ type: "session", q: "root", scope: "make" })
    SidebarQuery.conflicts()
    const activity = await SidebarQuery.activity({ scope: "make" })
    expect(activity.projects.find((item) => item.projectId === "sbp-read")).toEqual({
      projectId: "sbp-read",
      running: 0,
      pending: 2,
    })
    expect(activity.items.map((item) => item.sessionId).sort()).toEqual(["ses-pinned", "ses-recent"])
    expect(activity.items.every((item) => item.state === "pending")).toBe(true)
    expect(await SidebarQuery.projectHasActiveTasks("sbp-read")).toBe(true)
    expect(await SidebarQuery.projectHasActiveTasks("sbp-hidden")).toBe(false)
    expect(activity.items.find((item) => item.sessionId === "ses-pinned")).toMatchObject({
      title: "Pinned root",
      directory: "/tmp/octo-read-project",
    })
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
  })

  test("rejects invalid scope, section and cursor codes", async () => {
    seed()
    expect(() => SidebarQuery.projectSessions({ projectId: "sbp-read", scope: "make", section: "nope" })).toThrow(
      "Invalid session section",
    )
    expect(() => SidebarQuery.search({ type: "session", q: "x", scope: "nope" })).toThrow("A valid sidebar scope")
    expect(() =>
      SidebarQuery.projectGroups({ projectId: "sbp-read", scope: "make", cursor: "not-a-cursor" }),
    ).toThrow(SidebarError)
  })
})
