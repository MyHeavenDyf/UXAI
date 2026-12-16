import { describe, expect, test } from "bun:test"
import { Session as SessionNs } from "@/session/session"
import { WithInstance } from "@/project/with-instance"
import { AppRuntime } from "@/effect/app-runtime"
import { tmpdir } from "../fixture/fixture"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionCategoryTable } from "@/session/session-category.sql"
import type { SessionID } from "@/session/schema"
import type { ProjectID } from "@/project/schema"
import * as Log from "@opencode-ai/core/util/log"

void Log.init({ print: false })

const list = (input: SessionNs.ListInput) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.list(input)))

const create = (input?: SessionNs.CreateInput) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.create(input)))

function seedRoots(input: {
  projectID: ProjectID
  directory: string
  start: number
  count: number
  base: number
}) {
  const batchSize = 50
  for (let offset = 0; offset < input.count; offset += batchSize) {
    const rows = Array.from({ length: Math.min(batchSize, input.count - offset) }, (_, index) => {
      const n = input.start + offset + index
      return {
        id: `ses_perf_${n}` as SessionID,
        project_id: input.projectID,
        directory: input.directory,
        slug: `perf-${n}`,
        title: `perf-${n}`,
        version: "1",
        agent: "octo_make",
        sort_order: 0,
        pinned: 0,
        time_created: input.base - n,
        time_updated: input.base - n,
      }
    })
    Database.use((db) => db.insert(SessionTable).values(rows).run())
  }
}

function seedCategories(start: number, count: number) {
  const rows = Array.from({ length: count }, (_, index) => ({
    session_id: `ses_perf_${start + index}` as SessionID,
    category: "prototype" as const,
  }))
  Database.use((db) => db.insert(SessionCategoryTable).values(rows).run())
}

describe("session list performance", () => {
  test("measures 100 / 300 / 500 root sessions and roots filtering", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await create({ title: "perf-parent" })
        const base = Date.now()
        const directory = tmp.path

        const measure = async (label: string, total: number) => {
          const started = performance.now()
          const roots = await list({ roots: true, limit: 100, directory })
          const rootsMs = performance.now() - started

          const allStarted = performance.now()
          const all = await list({ roots: false, limit: 100, directory })
          const allMs = performance.now() - allStarted

          const filteredStarted = performance.now()
          const filtered = await list({ roots: true, limit: 100, directory, category: "prototype" })
          const filteredMs = performance.now() - filteredStarted

          console.log(
            `[perf] session.list ${label} total=${total} roots=${rootsMs.toFixed(1)}ms rows=${roots.length}; all=${allMs.toFixed(1)}ms rows=${all.length}; category=${filteredMs.toFixed(1)}ms rows=${filtered.length}`,
          )
          expect(roots.length).toBe(100)
          expect(roots.every((item) => item.parentID === undefined)).toBe(true)
          expect(filtered.every((item) => item.category === "prototype")).toBe(true)
          expect(rootsMs).toBeLessThan(1_000)
          expect(allMs).toBeLessThan(1_000)
          expect(filteredMs).toBeLessThan(1_000)
        }

        seedRoots({ projectID: parent.projectID, directory, start: 0, count: 100, base })
        seedCategories(0, 50)
        // 子 Session 不应出现在 roots=true 结果中。
        for (let i = 0; i < 120; i++) {
          await create({ title: `child-${i}`, parentID: parent.id, agent: "octo_make_plan" })
        }
        await measure("100", 100)

        seedRoots({ projectID: parent.projectID, directory, start: 100, count: 200, base })
        seedCategories(50, 100)
        await measure("300", 300)

        seedRoots({ projectID: parent.projectID, directory, start: 300, count: 200, base })
        seedCategories(150, 100)
        await measure("500", 500)
      },
    })
  })
})
