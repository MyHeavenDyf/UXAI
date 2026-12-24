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
import { SidebarGroup } from "@/sidebar/group"
import { SidebarDraft } from "@/sidebar/draft"
import { SidebarProjectIndex } from "@/sidebar/project"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { resetDatabase } from "../fixture/db"

const PROJECTS = 50
const GROUPS = 10
const ROOT_SESSIONS = 100
const GROUP_SESSIONS = 20
const SESSIONS_PER_PROJECT = ROOT_SESSIONS + GROUPS * GROUP_SESSIONS
const SESSIONS = PROJECTS * SESSIONS_PER_PROJECT
const PATH = (index: number) => `/tmp/octo-sidebar-m3-${index}`

function seed() {
  const now = 1_700_000_000_000
  const started = performance.now()
  const baseProjectID = ProjectID.make("proj-sidebar-m3")
  Database.transaction((db) => {
    db.insert(ProjectTable)
      .values({
        id: baseProjectID,
        worktree: PATH(0),
        name: "M3 Integration Project",
        time_created: now,
        time_updated: now,
        sandboxes: [],
      })
      .run()
    db.insert(SidebarProjectTable)
      .values(
        Array.from({ length: PROJECTS }, (_, index) => ({
          id: `sbp-m3-${index}`,
          kind: "linked" as const,
          base_project_id: baseProjectID,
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
          sidebar_project_id: `sbp-m3-${index}`,
          path: PATH(index),
          path_key: normalizeSidebarPath(PATH(index)).pathKey,
          is_primary: 1,
          time_created: now,
        })),
      )
      .run()
    db.insert(SessionGroupTable)
      .values(
        Array.from({ length: PROJECTS * GROUPS }, (_, index) => {
          const project = Math.floor(index / GROUPS)
          const group = index % GROUPS
          return {
            id: `grp-m3-${project}-${group}`,
            project_id: baseProjectID,
            directory: PATH(project),
            namespace: "make" as const,
            sidebar_project_id: `sbp-m3-${project}`,
            name: `Group ${project}-${group}`,
            position: group,
            time_created: now,
            time_updated: now,
          }
        }),
      )
      .run()
    const sessions = Array.from({ length: SESSIONS }, (_, index) => {
      const project = Math.floor(index / SESSIONS_PER_PROJECT)
      const local = index % SESSIONS_PER_PROJECT
      const root = local < ROOT_SESSIONS
      const pinned = root && local < 5
      const scheduled = root && local >= 5 && local < 8
      const archived = root && local >= 8 && local < 10
      return {
        id: SessionID.make(`ses_m3_${index}`),
        project_id: baseProjectID,
        slug: `m3-${index}`,
        directory: PATH(project),
        title: scheduled ? `Scheduled: m3 task ${index}` : `Session ${index}`,
        version: "test",
        agent: "octo_make",
        scope: "make" as const,
        sidebar_project_id: `sbp-m3-${project}`,
        pinned: pinned ? 1 : 0,
        sort_order: local,
        time_created: now + index,
        time_updated: now + index,
        time_archived: archived ? now + index : null,
      }
    })
    for (let index = 0; index < sessions.length; index += 500) {
      db.insert(SessionTable).values(sessions.slice(index, index + 500)).run()
    }
    const mappings = Array.from({ length: PROJECTS * GROUPS * GROUP_SESSIONS }, (_, index) => {
      const project = Math.floor(index / (GROUPS * GROUP_SESSIONS))
      const withinProject = index % (GROUPS * GROUP_SESSIONS)
      const group = Math.floor(withinProject / GROUP_SESSIONS)
      const position = withinProject % GROUP_SESSIONS
      const session = project * SESSIONS_PER_PROJECT + ROOT_SESSIONS + withinProject
      return {
        session_id: SessionID.make(`ses_m3_${session}`),
        group_id: `grp-m3-${project}-${group}`,
        position,
        time_created: now,
        time_updated: now,
      }
    })
    for (let index = 0; index < mappings.length; index += 500) {
      db.insert(SessionGroupMappingTable).values(mappings.slice(index, index + 500)).run()
    }
  })
  return performance.now() - started
}

function p95(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * 0.95) - 1]
}

async function measure(count: number, fn: (index: number) => unknown) {
  const samples: number[] = []
  for (let index = 0; index < count; index++) {
    const started = performance.now()
    await fn(index)
    samples.push(performance.now() - started)
  }
  return { p95: p95(samples), samples }
}

beforeEach(async () => {
  await resetDatabase()
})
afterEach(async () => {
  await resetDatabase()
})

describe("M3 global sidebar integration and stress", () => {
  test(
    "serves bootstrap, summaries, groups, search, activity, drafts, group CRUD and project removal on a 50-project/15k-session fixture",
    async () => {
      const insertMs = seed()
      InstanceLoadMonitor.reset()

      const bootstrap = await measure(50, () => SidebarQuery.bootstrap({ scope: "make" }))
      expect(bootstrap.samples.length).toBe(50)
      const coldBootstrap = bootstrap.samples[0]
      const summaries = await measure(50, (index) =>
        SidebarQuery.projectSummary({ projectId: `sbp-m3-${index}`, scope: "make" }),
      )
      const groups = await measure(50, (index) =>
        SidebarQuery.groupSessions({ groupId: `grp-m3-${index}-0`, scope: "make" }),
      )
      const search = await measure(50, (index) =>
        SidebarQuery.search({ scope: "make", q: `Session ${index * 300}`, type: "session", limit: 20 }),
      )
      const activity = await measure(50, () => SidebarQuery.activity({ scope: "make" }))
      const drafts = await measure(50, (index) => {
        const saved = SidebarDraft.save({
          id: `draft-m3-${index}`,
          scope: "make",
          projectId: `sbp-m3-${index}`,
          content: { text: `draft ${index}`, files: [] },
          previewText: `draft ${index}`,
        })
        expect(saved.revision).toBe(1)
      })

      const groupCrud = await measure(50, async (index) => {
        const projectId = "sbp-m3-0"
        const created = SidebarGroup.create({ projectId, scope: "make", name: `Stress group ${index}` })
        const all = SidebarQuery.projectGroups({ projectId, scope: "make", limit: 100 })
        const ids = all.items.map((item) => item.id)
        SidebarGroup.reorder({ projectId, scope: "make", ids })
        SidebarGroup.rename({ id: created.id, projectId, scope: "make", name: `Renamed group ${index}` })
        SidebarGroup.dissolve({ id: created.id, projectId, scope: "make" })
      })

      const projectRemoval = await measure(50, () => {
        const removed = SidebarProjectIndex.remove("sbp-m3-0")
        const restored = SidebarProjectIndex.restore("sbp-m3-0")
        expect(removed.hiddenAt).toBeDefined()
        expect(restored.hiddenAt).toBeUndefined()
      })

      const summary = await SidebarQuery.projectSummary({ projectId: "sbp-m3-0", scope: "make" })
      const group = SidebarQuery.groupSessions({ groupId: "grp-m3-0-0", scope: "make" })
      const archived = SidebarQuery.projectSessions({
        projectId: "sbp-m3-0",
        scope: "make",
        section: "archived",
      })
      expect(summary.groups.total).toBe(GROUPS)
      expect(summary.pinned.total).toBe(5)
      expect(summary.scheduled.total).toBe(3)
      expect(summary.recent.total).toBe(90)
      expect(group.total).toBe(GROUP_SESSIONS)
      expect(archived.total).toBe(2)

      const concurrent = await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          SidebarQuery.projectSummary({ projectId: `sbp-m3-${index}`, scope: "make" }),
        ),
      )
      expect(concurrent).toHaveLength(50)
      expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })

      console.log(
        `[m3 perf] insert=${Math.round(insertMs)}ms bootstrapP95=${bootstrap.p95.toFixed(2)} cold=${coldBootstrap.toFixed(2)} summaryP95=${summaries.p95.toFixed(2)} groupP95=${groups.p95.toFixed(2)} searchP95=${search.p95.toFixed(2)} activityP95=${activity.p95.toFixed(2)} draftP95=${drafts.p95.toFixed(2)} groupCrudP95=${groupCrud.p95.toFixed(2)} removalP95=${projectRemoval.p95.toFixed(2)}`,
      )
      expect(bootstrap.p95).toBeLessThan(100)
      expect(summaries.p95).toBeLessThan(150)
      expect(groups.p95).toBeLessThan(100)
      expect(search.p95).toBeLessThan(200)
      expect(activity.p95).toBeLessThan(100)
      expect(drafts.p95).toBeLessThan(100)
      expect(groupCrud.p95).toBeLessThan(200)
      expect(projectRemoval.p95).toBeLessThan(200)
    },
    120_000,
  )
})
