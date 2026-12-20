import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import os from "node:os"
import path from "node:path"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Database } from "@/storage/db"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { ProjectID } from "@/project/schema"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { Server } from "@/server/server"
import { resetDatabase } from "../fixture/db"

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI

const projectIDs = Array.from({ length: 50 }, (_, index) => `m1-sidebar-project-${index}`)

function seedProjects() {
  const now = Date.now()
  Database.use((db) => {
    const paths = projectIDs.map((id, index) => path.join(os.tmpdir(), "octo-m0-missing-project", String(index)))
    const keys = paths.map((item) => normalizeSidebarPath(item).pathKey)
    db.insert(SidebarProjectTable)
      .values(
        projectIDs.map((id, index) => ({
          id,
          kind: "linked" as const,
          base_project_id: ProjectID.global,
          display_name: `M1 project ${index}`,
          pinned: 0,
          position: index,
          hidden_at: null,
          time_created: now + index,
          time_updated: now + index,
        })),
      )
      .run()
    db.insert(SidebarProjectPathTable)
      .values(
        projectIDs.map((id, index) => ({
          sidebar_project_id: id,
          path: paths[index],
          path_key: keys[index],
          is_primary: 1,
          time_created: now + index,
        })),
      )
      .run()
  })
}

function app(experimental: boolean) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

async function readBootstrap(experimental: boolean) {
  const target = app(experimental)
  InstanceLoadMonitor.reset()
  const response = await target.request("/global/sidebar/bootstrap?scope=make")
  return {
    response,
    monitor: InstanceLoadMonitor.snapshot(),
  }
}

beforeEach(async () => {
  await resetDatabase()
  seedProjects()
})

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await resetDatabase()
})

describe("global sidebar bootstrap", () => {
  test("serves 50 projects from SQLite without loading an instance (Hono)", async () => {
    const { response, monitor } = await readBootstrap(false)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { projects: { id: string; path: string }[] }
    expect(body.projects.length).toBeGreaterThanOrEqual(50)
    expect(new Set(body.projects.map((project) => project.id))).toEqual(new Set(projectIDs))
    expect(body.projects.every((project) => project.path.includes("octo-m0-missing-project"))).toBe(true)
    expect(monitor).toEqual({ loads: 0, bootstraps: 0 })
  })

  test("serves 50 projects from SQLite without loading an instance (HttpApi)", async () => {
    const { response, monitor } = await readBootstrap(true)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { projects: { id: string; path: string }[] }
    expect(body.projects.length).toBeGreaterThanOrEqual(50)
    expect(new Set(body.projects.map((project) => project.id))).toEqual(new Set(projectIDs))
    expect(monitor).toEqual({ loads: 0, bootstraps: 0 })
  })
})
