import { afterEach, beforeEach, describe, expect, test } from "bun:test"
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
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    }
  })
})
