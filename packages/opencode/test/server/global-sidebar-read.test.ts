import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Database } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { ProjectID } from "@/project/schema"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { Server } from "@/server/server"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"
import { SidebarSubmission } from "@/sidebar/submission"
import { SidebarMigrationService } from "@/sidebar/migration-service"
import { trackPendingAsk as trackPermission, clearPendingAsks as clearPermissions } from "@/permission/pending-registry"
import { PermissionID } from "@/permission/schema"

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI
const projectID = ProjectID.make("proj-route-read")
const sessionID = SessionID.make("ses_route_read")
const projectPath = "/tmp/octo-route-read"

function seed() {
  const now = Date.now()
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({
        id: projectID,
        worktree: projectPath,
        name: "Route Project",
        time_created: now,
        time_updated: now,
        sandboxes: [],
      })
      .run()
    db.insert(SidebarProjectTable)
      .values({
        id: "sbp-route",
        kind: "linked",
        base_project_id: projectID,
        display_name: "Route Project",
        pinned: 0,
        position: 0,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SidebarProjectPathTable)
      .values({
        sidebar_project_id: "sbp-route",
        path: projectPath,
        path_key: normalizeSidebarPath(projectPath).pathKey,
        is_primary: 1,
        time_created: now,
      })
      .run()
    db.insert(SessionGroupTable)
      .values({
        id: "grp-route",
        project_id: projectID,
        directory: projectPath,
        namespace: "make",
        sidebar_project_id: "sbp-route",
        name: "Route Group",
        position: 0,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SessionTable)
      .values([
        {
          id: sessionID,
          project_id: projectID,
          slug: "route-root",
          directory: projectPath,
          title: "Route Root",
          version: "test",
          agent: "octo_make",
          scope: "make",
          sidebar_project_id: "sbp-route",
          pinned: 1,
          sort_order: 0,
          time_created: now,
          time_updated: now,
        },
        {
          id: SessionID.make("ses_route_grouped"),
          project_id: projectID,
          slug: "route-grouped",
          directory: projectPath,
          title: "Route Grouped",
          version: "test",
          agent: "octo_make",
          scope: "make",
          sidebar_project_id: "sbp-route",
          pinned: 0,
          sort_order: 1,
          time_created: now,
          time_updated: now + 1,
        },
        {
          id: SessionID.make("ses_route_archived"),
          project_id: projectID,
          slug: "route-archived",
          directory: projectPath,
          title: "Route Archived",
          version: "test",
          agent: "octo_make",
          scope: "make",
          sidebar_project_id: "sbp-route",
          pinned: 0,
          sort_order: 2,
          time_created: now,
          time_updated: now + 2,
          time_archived: now + 3,
        },
      ])
      .run()
    db.insert(SessionGroupMappingTable)
      .values({
        session_id: SessionID.make("ses_route_grouped"),
        group_id: "grp-route",
        position: 0,
        time_created: now,
        time_updated: now,
      })
      .run()
  })
}

function app(experimental: boolean) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

async function request(target: ReturnType<typeof app>, path: string, init?: RequestInit) {
  const response = await target.request(path, init)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : undefined }
}

beforeEach(async () => {
  await resetDatabase()
  seed()
})

afterEach(async () => {
  clearPermissions()
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await resetDatabase()
})

describe("global sidebar HTTP API", () => {
  test("serves summary, paging and errors consistently on Hono and HttpApi", async () => {
    for (const experimental of [false, true]) {
      const target = app(experimental)
      InstanceLoadMonitor.reset()
      const summary = await request(target, "/global/sidebar/projects/sbp-route/summary?scope=make")
      expect(summary.status).toBe(200)
      expect(summary.body.project.id).toBe("sbp-route")
      expect(summary.body.groups.items.map((item: { id: string }) => item.id)).toEqual(["grp-route"])
      expect(summary.body.pinned.items.map((item: { id: string }) => item.id)).toEqual([sessionID])

      const pinned = await request(target, "/global/sidebar/projects/sbp-route/sessions?scope=make&section=pinned")
      expect(pinned.status).toBe(200)
      expect(pinned.body.items.map((item: { id: string }) => item.id)).toEqual([sessionID])

      const group = await request(target, "/global/sidebar/groups/grp-route/sessions?scope=make")
      expect(group.status).toBe(200)
      expect(group.body.items.map((item: { id: string }) => item.id)).toEqual(["ses_route_grouped"])

      const search = await request(target, "/global/sidebar/search?scope=make&q=Route&type=session")
      expect(search.status).toBe(200)
      expect(search.body.items.map((item: { id: string }) => item.id).sort()).toEqual([
        "ses_route_grouped",
        sessionID,
      ])
      const archivedSearch = await request(
        target,
        "/global/sidebar/search?scope=make&q=Route%20Archived&type=session",
      )
      expect(archivedSearch.status).toBe(200)
      expect(archivedSearch.body.items).toEqual([])
      const includeArchived = await request(
        target,
        "/global/sidebar/search?scope=make&q=Route%20Archived&type=session&includeArchived=true",
      )
      expect(includeArchived.status).toBe(200)
      expect(includeArchived.body.items.map((item: { id: string }) => item.id)).toEqual(["ses_route_archived"])
      const archivedTitle = await request(
        target,
        "/global/sidebar/projects/sbp-route/sessions?scope=make&section=archived&q=Archived",
      )
      expect(archivedTitle.status).toBe(200)
      expect(archivedTitle.body.items.map((item: { id: string }) => item.id)).toEqual(["ses_route_archived"])
      const archivedTitleMiss = await request(
        target,
        "/global/sidebar/projects/sbp-route/sessions?scope=make&section=archived&q=NoSuchTitle",
      )
      expect(archivedTitleMiss.status).toBe(200)
      expect(archivedTitleMiss.body.items).toEqual([])

      const located = await request(target, "/global/sidebar/sessions/ses_route_grouped?scope=make")
      expect(located.status).toBe(200)
      expect(located.body.group.id).toBe("grp-route")

      const invalid = await request(target, "/global/sidebar/projects/sbp-route/sessions?scope=make&section=nope")
      expect(invalid.status).toBe(400)
      expect(invalid.body.name).toBe("SidebarError")
      expect(invalid.body.data.code).toBe("SESSION_SECTION_INVALID")

      const wrongScope = await request(target, "/global/sidebar/sessions/ses_route_grouped?scope=insight")
      expect(wrongScope.status).toBe(400)
      expect(wrongScope.body.data.code).toBe("SESSION_SCOPE_MISMATCH")

      Database.use((db) => {
        const at = Date.now()
        db.insert(SessionTable)
          .values([
            {
              id: SessionID.make("ses_route_recent_a"),
              project_id: projectID,
              slug: "route-recent-a",
              directory: projectPath,
              title: "Route Recent A",
              version: "test",
              agent: "octo_make",
              scope: "make",
              sidebar_project_id: "sbp-route",
              pinned: 0,
              sort_order: 3,
              time_created: at,
              time_updated: at,
            },
            {
              id: SessionID.make("ses_route_recent_b"),
              project_id: projectID,
              slug: "route-recent-b",
              directory: projectPath,
              title: "Route Recent B",
              version: "test",
              agent: "octo_make",
              scope: "make",
              sidebar_project_id: "sbp-route",
              pinned: 0,
              sort_order: 4,
              time_created: at,
              time_updated: at,
            },
          ])
          .run()
      })
      const reorderedSessions = await request(target, "/global/sidebar/sessions/reorder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "make",
          projectId: "sbp-route",
          section: "recent",
          sessionIds: ["ses_route_recent_b", "ses_route_recent_a"],
        }),
      })
      expect(reorderedSessions.status).toBe(200)
      expect(reorderedSessions.body.sessionIds).toEqual(["ses_route_recent_b", "ses_route_recent_a"])
      const updatedSession = await request(target, "/global/sidebar/sessions/ses_route_recent_a", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "make", projectId: "sbp-route", pinned: true, sortOrder: 1 }),
      })
      expect(updatedSession.status).toBe(200)
      expect(updatedSession.body.pinned).toBe(true)
      expect(updatedSession.body.sortOrder).toBe(1)
      const archivedSession = await request(target, "/global/sidebar/sessions/ses_route_recent_b", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "make", projectId: "sbp-route", archived: true }),
      })
      expect(archivedSession.status).toBe(200)
      expect(archivedSession.body.archived).toBe(true)
      const archivedList = await request(
        target,
        "/global/sidebar/projects/sbp-route/sessions?scope=make&section=archived",
      )
      expect(archivedList.status).toBe(200)
      expect(archivedList.body.items.map((item: { id: string }) => item.id)).toContain("ses_route_recent_b")
      const wrongScopeSession = await request(target, "/global/sidebar/sessions/ses_route_recent_b", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "insight", projectId: "sbp-route", pinned: true }),
      })
      expect(wrongScopeSession.status).toBe(400)
      expect(wrongScopeSession.body.data.code).toBe("SESSION_SCOPE_MISMATCH")

      await using workspace = await tmpdir({ git: true })
      const associated = await request(target, "/global/sidebar/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: workspace.path }),
      })
      expect(associated.status).toBe(200)
      expect(associated.body.status).toBe("created")
      const projectId = associated.body.project.id

      const legacyOrder = await request(target, "/global/sidebar/migration/import-legacy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: `route-test-${experimental}`, paths: [workspace.path] }),
      })
      expect(legacyOrder.status).toBe(200)
      expect(legacyOrder.body.imported).toBe(1)
      expect(legacyOrder.body.created).toBe(0)
      const legacyOrderAgain = await request(target, "/global/sidebar/migration/import-legacy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: `route-test-${experimental}`, paths: [workspace.path] }),
      })
      expect(legacyOrderAgain.status).toBe(200)
      expect(legacyOrderAgain.body.skipped).toBe(true)

      const updated = await request(target, `/global/sidebar/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: "API Project", pinned: true }),
      })
      expect(updated.status).toBe(200)
      expect(updated.body.pinned).toBe(true)
      expect(updated.body.displayName).toBe("API Project")

      const reordered = await request(target, "/global/sidebar/projects/reorder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ zone: "pinned", ids: [projectId] }),
      })
      expect(reordered.status).toBe(200)
      expect(reordered.body.ids).toEqual([projectId])

      const removed = await request(target, `/global/sidebar/projects/${projectId}/remove`, { method: "POST" })
      expect(removed.status).toBe(200)
      expect(removed.body.hiddenAt).toBeDefined()
      const restored = await request(target, `/global/sidebar/projects/${projectId}/restore`, { method: "POST" })
      expect(restored.status).toBe(200)
      expect(restored.body.hiddenAt == null).toBe(true)

      const duplicate = await request(target, "/global/sidebar/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: workspace.path }),
      })
      expect(duplicate.status).toBe(200)
      expect(duplicate.body.status).toBe("existing")
      expect(duplicate.body.project.id).toBe(projectId)
      const unpinned = await request(target, `/global/sidebar/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: false }),
      })
      expect(unpinned.status).toBe(200)
      expect(unpinned.body.pinned).toBe(false)

      await using relocatedWorkspace = await tmpdir({ git: true })
      const relocated = await request(target, `/global/sidebar/projects/${projectId}/relocate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: relocatedWorkspace.path }),
      })
      expect(relocated.status).toBe(200)
      expect(relocated.body.path).toBe(relocatedWorkspace.path)
      const relocatedDuplicate = await request(target, "/global/sidebar/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: relocatedWorkspace.path }),
      })
      expect(relocatedDuplicate.status).toBe(200)
      expect(relocatedDuplicate.body.status).toBe("existing")
      expect(relocatedDuplicate.body.project.id).toBe(projectId)

      const draftId = experimental ? "draft-api-http" : "draft-api-hono"
      const savedDraft = await request(target, `/global/sidebar/drafts/${draftId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "make",
          projectId: "sbp-route",
          groupId: "grp-route",
          content: { text: "hello draft" },
          previewText: "hello draft",
        }),
      })
      expect(savedDraft.status).toBe(200)
      expect(savedDraft.body.revision).toBe(1)
      expect(savedDraft.body.projectId).toBe("sbp-route")
      const draftList = await request(
        target,
        "/global/sidebar/drafts?scope=make&projectId=sbp-route&groupId=grp-route",
      )
      expect(draftList.status).toBe(200)
      expect(draftList.body.items.map((item: { id: string }) => item.id)).toContain(draftId)
      const readDraft = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(readDraft.status).toBe(200)
      expect(readDraft.body.content).toEqual({ text: "hello draft" })

      const attachmentPath = `${workspace.path}/attachment.txt`
      await Bun.write(attachmentPath, "hello")
      const attachment = await request(target, `/global/sidebar/drafts/${draftId}/attachments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: "local", path: attachmentPath }),
      })
      expect(attachment.status).toBe(200)
      expect(attachment.body.filename).toBe("attachment.txt")
      const withAttachment = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(withAttachment.body.attachments).toHaveLength(1)
      const removedAttachment = await request(
        target,
        `/global/sidebar/drafts/${draftId}/attachments/${attachment.body.id}`,
        { method: "DELETE" },
      )
      expect(removedAttachment.status).toBe(200)
      const afterAttachment = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(afterAttachment.body.attachments).toHaveLength(0)

      const updatedDraft = await request(target, `/global/sidebar/drafts/${draftId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "make",
          projectId: "sbp-route",
          groupId: "grp-route",
          content: { text: "updated draft" },
          previewText: "updated draft",
          baseRevision: 1,
        }),
      })
      expect(updatedDraft.status).toBe(200)
      expect(updatedDraft.body.revision).toBe(2)
      const staleDraft = await request(target, `/global/sidebar/drafts/${draftId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "make",
          content: { text: "stale" },
          baseRevision: 1,
        }),
      })
      expect(staleDraft.status).toBe(409)
      expect(staleDraft.body.data.code).toBe("DRAFT_REVISION_CONFLICT")
      const deletedDraft = await request(target, `/global/sidebar/drafts/${draftId}`, { method: "DELETE" })
      expect(deletedDraft.status).toBe(200)
      const missingDraft = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(missingDraft.status).toBe(400)
      expect(missingDraft.body.data.code).toBe("DRAFT_TARGET_INVALID")

      const legacyKey = experimental ? "octo:make:prompt:http" : "octo:make:prompt:hono"
      const imported = await request(target, "/global/sidebar/drafts/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          legacyKey,
          scope: "make",
          projectId: "sbp-route",
          content: { text: "legacy draft", files: [] },
          previewText: "legacy draft",
        }),
      })
      expect(imported.status).toBe(200)
      expect(imported.body.legacyKey).toBe(legacyKey)
      const importedAgain = await request(target, "/global/sidebar/drafts/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          legacyKey,
          scope: "make",
          projectId: "sbp-route",
          content: { text: "changed", files: [] },
          previewText: "changed",
        }),
      })
      expect(importedAgain.status).toBe(200)
      expect(importedAgain.body.id).toBe(imported.body.id)
      expect(importedAgain.body.content).toEqual({ text: "legacy draft", files: [] })

      const consumeId = experimental ? "draft-consume-http" : "draft-consume-hono"
      const consumedDraft = await request(target, `/global/sidebar/drafts/${consumeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "make", content: { text: "consume me" } }),
      })
      expect(consumedDraft.status).toBe(200)
      const consumed = await request(target, `/global/sidebar/drafts/${consumeId}/consume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: 1 }),
      })
      expect(consumed.status).toBe(200)
      const consumedAgain = await request(target, `/global/sidebar/drafts/${consumeId}`)
      expect(consumedAgain.status).toBe(400)

      const submissionId = experimental ? "submission-http" : "submission-hono"
      SidebarSubmission.open({
        id: submissionId,
        scope: "make",
        sidebarProjectId: "sbp-route",
        directory: projectPath,
        requestHash: "route-test-hash",
      })
      const submission = await request(target, `/global/sidebar/submissions/${submissionId}`)
      expect(submission.status).toBe(200)
      expect(submission.body.state).toBe("session_created")
      expect(submission.body.sidebarProjectId).toBe("sbp-route")

      const created = await request(target, "/global/sidebar/groups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "sbp-route", scope: "make", name: "API Group" }),
      })
      expect(created.status).toBe(200)
      expect(created.body.name).toBe("API Group")

      const mapped = await request(target, `/global/sidebar/sessions/${sessionID}/group`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "make", projectId: "sbp-route", groupId: created.body.id }),
      })
      expect(mapped.status).toBe(200)
      expect(mapped.body.groupId).toBe(created.body.id)

      const grouped = await request(target, `/global/sidebar/groups/${created.body.id}/sessions?scope=make`)
      expect(grouped.status).toBe(200)
      expect(grouped.body.items.map((item: { id: string }) => item.id)).toContain(sessionID)

      const dissolved = await request(target, `/global/sidebar/groups/${created.body.id}/dissolve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "sbp-route", scope: "make" }),
      })
      expect(dissolved.status).toBe(200)
      expect(dissolved.body.sessionIds).toContain(sessionID)
      Database.use((db) => {
        db.delete(SessionTable).where(eq(SessionTable.id, SessionID.make("ses_route_recent_a"))).run()
        db.delete(SessionTable).where(eq(SessionTable.id, SessionID.make("ses_route_recent_b"))).run()
      })
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    }
  })
  test("serves the insight scope with project/group/session operations and rejects cross-scope mapping", async () => {
    const previous = process.env.OCTO_SIDEBAR_V2_SCOPES
    const insightSession = SessionID.make("ses_route_insight")
    const now = Date.now()
    Database.use((db) => {
      db.insert(SessionGroupTable)
        .values({
          id: "grp-insight",
          project_id: projectID,
          directory: projectPath,
          namespace: "insight",
          sidebar_project_id: "sbp-route",
          name: "Insight Group",
          position: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(SessionTable)
        .values({
          id: insightSession,
          project_id: projectID,
          slug: "route-insight",
          directory: projectPath,
          title: "Insight Root",
          version: "test",
          agent: "octo_insight",
          scope: "insight",
          sidebar_project_id: "sbp-route",
          pinned: 0,
          sort_order: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(SessionGroupMappingTable)
        .values({
          session_id: insightSession,
          group_id: "grp-insight",
          position: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
    })
    try {
      process.env.OCTO_SIDEBAR_V2_SCOPES = "insight"
      const target = app(false)
      const bootstrap = await request(target, "/global/sidebar/bootstrap?scope=insight")
      expect(bootstrap.status).toBe(200)
      expect(bootstrap.body.enabledScopes).toEqual(["insight"])
      const summary = await request(target, "/global/sidebar/projects/sbp-route/summary?scope=insight")
      expect(summary.status).toBe(200)
      expect(summary.body.groups.items.some((item: { id: string }) => item.id === "grp-insight")).toBe(true)
      const groupSessions = await request(target, "/global/sidebar/groups/grp-insight/sessions?scope=insight")
      expect(groupSessions.status).toBe(200)
      expect(groupSessions.body.items.some((item: { id: string }) => item.id === "ses_route_insight")).toBe(true)
      const update = await request(target, "/global/sidebar/sessions/ses_route_insight", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "insight", projectId: "sbp-route", pinned: true }),
      })
      expect(update.status).toBe(200)
      expect(update.body.pinned).toBe(true)
      const wrongGroup = await request(target, "/global/sidebar/sessions/ses_route_insight/group", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "insight", projectId: "sbp-route", groupId: "grp-route" }),
      })
      expect(wrongGroup.status).not.toBe(200)
      expect(wrongGroup.body.data.code).toBe("GROUP_SCOPE_MISMATCH")
      const draft = await request(target, "/global/sidebar/drafts/draft-insight-route", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "insight",
          projectId: "sbp-route",
          groupId: "grp-insight",
          content: { text: "insight draft", files: [] },
          previewText: "insight draft",
        }),
      })
      expect(draft.status).toBe(200)
      expect(draft.body.scope).toBe("insight")
      const archived = await request(target, "/global/sidebar/sessions/ses_route_insight", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "insight", projectId: "sbp-route", archived: true }),
      })
      expect(archived.status).toBe(200)
      expect(archived.body.archived).toBe(true)
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    } finally {
      if (previous === undefined) delete process.env.OCTO_SIDEBAR_V2_SCOPES
      else process.env.OCTO_SIDEBAR_V2_SCOPES = previous
    }
  })

  test("keeps new project/group/draft/session data across V2 switch off and on", async () => {
    const previous = process.env.OCTO_SIDEBAR_V2_SCOPES
    try {
      process.env.OCTO_SIDEBAR_V2_SCOPES = "make"
      const target = app(false)
      const enabled = await request(target, "/global/sidebar/bootstrap?scope=make")
      expect(enabled.body.enabledScopes).toEqual(["make"])
      const draft = await request(target, "/global/sidebar/drafts/draft-switch-1", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "make",
          projectId: "sbp-route",
          content: { text: "switch roundtrip", files: [] },
          previewText: "switch roundtrip",
        }),
      })
      expect(draft.status).toBe(200)
      const group = await request(target, "/global/sidebar/groups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "sbp-route", scope: "make", name: "Switch Group" }),
      })
      expect(group.status).toBe(200)
      const draftId = draft.body.id

      delete process.env.OCTO_SIDEBAR_V2_SCOPES
      const off = await request(target, "/global/sidebar/bootstrap?scope=make")
      expect(off.body.enabledScopes).toEqual([])
      expect(off.body.projects.some((project: { id: string }) => project.id === "sbp-route")).toBe(true)
      const draftOff = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(draftOff.status).toBe(200)
      const groupsOff = await request(target, "/global/sidebar/projects/sbp-route/groups?scope=make")
      expect(groupsOff.body.items.some((item: { name: string }) => item.name === "Switch Group")).toBe(true)

      process.env.OCTO_SIDEBAR_V2_SCOPES = "make"
      const on = await request(target, "/global/sidebar/bootstrap?scope=make")
      expect(on.body.enabledScopes).toEqual(["make"])
      expect(on.body.projects.some((project: { id: string }) => project.id === "sbp-route")).toBe(true)
      expect(on.body.projects.filter((project: { id: string }) => project.id === "sbp-route").length).toBe(1)
      const draftOn = await request(target, `/global/sidebar/drafts/${draftId}`)
      expect(draftOn.status).toBe(200)
      const groupsOn = await request(target, "/global/sidebar/projects/sbp-route/groups?scope=make")
      expect(groupsOn.body.items.filter((item: { name: string }) => item.name === "Switch Group").length).toBe(1)
      const sessions = await request(target, "/global/sidebar/projects/sbp-route/sessions?scope=make&section=root")
      expect(sessions.body.items.some((item: { id: string }) => item.id === "ses_route_read")).toBe(true)
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    } finally {
      if (previous === undefined) delete process.env.OCTO_SIDEBAR_V2_SCOPES
      else process.env.OCTO_SIDEBAR_V2_SCOPES = previous
    }
  })

  test("retries sidebar migration and exposes step stats without loading instances", async () => {
    for (const experimental of [false, true]) {
      SidebarMigrationService.resetForTests()
      InstanceLoadMonitor.reset()
      const target = app(experimental)
      const retry = await request(target, "/global/sidebar/migration/retry", { method: "POST" })
      expect(retry.status).toBe(200)
      expect(retry.body.state).toBe("done")
      expect(retry.body.projects?.stats?.candidates).toBeGreaterThanOrEqual(0)
      expect(retry.body.links?.stats?.sessionsLinked).toBeGreaterThanOrEqual(0)
      const bootstrap = await request(target, "/global/sidebar/bootstrap?scope=make")
      expect(bootstrap.status).toBe(200)
      expect(bootstrap.body.migration.state).toBe("done")
      expect(bootstrap.body.migration.projects).toBeDefined()
      expect(bootstrap.body.migration.conflicts).toBeDefined()
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    }
  })

  test("blocks project removal while a permission request is pending", async () => {
    for (const experimental of [false, true]) {
      const permissionID = PermissionID.ascending()
      trackPermission(permissionID, {
        directory: projectPath,
        project: projectID,
        info: {
          id: permissionID,
          sessionID,
          permission: "read",
          patterns: ["*"],
          metadata: {},
          always: [],
        },
      })
      const target = app(experimental)
      const blocked = await request(target, "/global/sidebar/projects/sbp-route/remove", { method: "POST" })
      expect(blocked.status).toBe(409)
      expect(blocked.body.data.code).toBe("PROJECT_BUSY")
      clearPermissions()
      const removed = await request(target, "/global/sidebar/projects/sbp-route/remove", { method: "POST" })
      expect(removed.status).toBe(200)
      expect(removed.body.hiddenAt).toBeNumber()
      const restored = await request(target, "/global/sidebar/projects/sbp-route/restore", { method: "POST" })
      expect(restored.status).toBe(200)
      expect(restored.body.hiddenAt ?? null).toBeNull()
    }
  })

})
