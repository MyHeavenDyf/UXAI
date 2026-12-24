import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { ProjectID } from "@/project/schema"
import { SessionTable } from "@/session/session.sql"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SessionID } from "@/session/schema"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { SidebarQuery } from "@/sidebar/query"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { resetDatabase } from "../fixture/db"

const PROJECTS = 50
const SESSIONS = 15_000
const PATH = (index: number) => `/tmp/octo-sidebar-perf-${index}`

function seed() {
  const now = 1_700_000_000_000
  const projectID = ProjectID.make("proj-sidebar-perf")
  const started = performance.now()
  Database.transaction((db) => {
    db.insert(ProjectTable)
      .values({
        id: projectID,
        worktree: PATH(0),
        name: "Performance Project",
        time_created: now,
        time_updated: now,
        sandboxes: [],
      })
      .run()
    db.insert(SidebarProjectTable)
      .values(
        Array.from({ length: PROJECTS }, (_, index) => ({
          id: `sbp-perf-${index}`,
          kind: "linked" as const,
          base_project_id: projectID,
          display_name: `Project ${index}`,
          pinned: 0,
          position: index,
          hidden_at: null,
          time_created: now,
          time_updated: now,
        })),
      )
      .run()
    db.insert(SidebarProjectPathTable)
      .values(
        Array.from({ length: PROJECTS }, (_, index) => ({
          sidebar_project_id: `sbp-perf-${index}`,
          path: PATH(index),
          path_key: normalizeSidebarPath(PATH(index)).pathKey,
          is_primary: 1,
          time_created: now,
        })),
      )
      .run()
    db.insert(SessionGroupTable)
      .values(
        Array.from({ length: PROJECTS * 2 }, (_, index) => {
          const project = Math.floor(index / 2)
          const group = index % 2
          return {
            id: `grp-perf-${project}-${group}`,
            project_id: projectID,
            directory: PATH(project),
            namespace: "make" as const,
            sidebar_project_id: `sbp-perf-${project}`,
            name: `Group ${project}-${group}`,
            position: group,
            time_created: now,
            time_updated: now,
          }
        }),
      )
      .run()
    const sessions = Array.from({ length: SESSIONS }, (_, index) => {
      const project = Math.floor(index / (SESSIONS / PROJECTS))
      const local = index % (SESSIONS / PROJECTS)
      return {
        id: SessionID.make(`ses_perf_${index}`),
        project_id: projectID,
        slug: `perf-${index}`,
        directory: PATH(project),
        title: `Session ${index}`,
        version: "test",
        agent: "octo_make",
        scope: "make" as const,
        sidebar_project_id: `sbp-perf-${project}`,
        pinned: local % 100 === 0 ? 1 : 0,
        sort_order: local,
        time_created: now + index,
        time_updated: now + index,
      }
    })
    for (let index = 0; index < sessions.length; index += 500) {
      db.insert(SessionTable).values(sessions.slice(index, index + 500)).run()
    }
    const mappings = Array.from({ length: PROJECTS }, (_, project) =>
      Array.from({ length: 60 }, (_, position) => ({
        session_id: SessionID.make(`ses_perf_${project * (SESSIONS / PROJECTS) + position}`),
        group_id: `grp-perf-${project}-0`,
        position,
        time_created: now,
        time_updated: now,
      })),
    ).flat()
    for (let index = 0; index < mappings.length; index += 500) {
      db.insert(SessionGroupMappingTable).values(mappings.slice(index, index + 500)).run()
    }
  })
  return performance.now() - started
}

beforeEach(async () => {
  await resetDatabase()
})
afterEach(async () => {
  await resetDatabase()
})

describe("global sidebar read performance baseline", () => {
  test("serves 50 projects and 15k sessions without instance bootstrap", async () => {
    const insertMs = seed()
    InstanceLoadMonitor.reset()
    const started = performance.now()
    const bootstrap = SidebarQuery.bootstrap({ scope: "make" })
    const summary = await SidebarQuery.projectSummary({ projectId: "sbp-perf-0", scope: "make" })
    const page = SidebarQuery.projectSessions({
      projectId: "sbp-perf-0",
      scope: "make",
      section: "recent",
      limit: 20,
    })
    const search = SidebarQuery.search({ scope: "make", q: "Session 149", type: "session", limit: 20 })
    const activity = await SidebarQuery.activity({ scope: "make" })
    const elapsedMs = performance.now() - started

    expect(bootstrap.projects).toHaveLength(PROJECTS)
    expect(summary.groups.items).toHaveLength(2)
    expect(summary.groups.total).toBe(2)
    expect(summary.pinned.total).toBe(2)
    expect(summary.recent.total).toBe(238)
    expect(page.items).toHaveLength(20)
    expect(search.items.length).toBeGreaterThan(0)
    expect(activity.items).toEqual([])
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    expect(elapsedMs).toBeLessThan(15_000)
    console.log(`[sidebar perf] insert=${Math.round(insertMs)}ms read=${Math.round(elapsedMs)}ms`)
  })
})

test("searches 15k session titles within the p95 budget", async () => {
  const insertMs = seed()
  InstanceLoadMonitor.reset()
  const samples: number[] = []
  for (let i = 0; i < 20; i++) {
    const started = performance.now()
    const result = SidebarQuery.search({
      scope: "make",
      q: `Session ${i * 700}`,
      type: "session",
      limit: 20,
    })
    samples.push(performance.now() - started)
    expect(result.items.length).toBeGreaterThanOrEqual(0)
  }
  samples.sort((a, b) => a - b)
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
  console.log(`[sidebar perf] search insert=${Math.round(insertMs)}ms p95=${p95.toFixed(2)}ms`)
  expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
  expect(p95).toBeLessThan(100)
})
