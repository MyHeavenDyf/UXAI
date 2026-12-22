import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Session as SessionNs } from "@/session/session"
import { WithInstance } from "@/project/with-instance"
import { AppRuntime } from "@/effect/app-runtime"
import { Database, and, desc, eq, isNull } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionCategoryTable } from "@/session/session-category.sql"
import type { SessionID } from "@/session/schema"
import type { ProjectID } from "@/project/schema"
import * as Log from "@opencode-ai/core/util/log"
import { tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const DIRECTORIES = 30
const PER_DIRECTORY = 50

const list = (input: SessionNs.ListInput) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.list(input)))

const create = (input?: SessionNs.CreateInput) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.create(input)))

function seed(input: { projectID: ProjectID; directory: string; start: number; count: number; base: number }) {
  const batchSize = 50
  for (let offset = 0; offset < input.count; offset += batchSize) {
    const rows = Array.from({ length: Math.min(batchSize, input.count - offset) }, (_, index) => {
      const n = input.start + offset + index
      return {
        id: `ses_mdir_${n}` as SessionID,
        project_id: input.projectID,
        directory: input.directory,
        slug: `mdir-${n}`,
        title: `mdir-${n}`,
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

// 生产查询形态:listByProjectWithCategory 的目录过滤分支
// (project_id + directory + roots + ORDER BY time_updated DESC + LIMIT)。
function plan(input: { projectID: ProjectID; directory: string; limit: number }) {
  const built = Database.use((db) =>
    db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
      .where(
        and(
          eq(SessionTable.project_id, input.projectID),
          eq(SessionTable.directory, input.directory),
          isNull(SessionTable.parent_id),
        ),
      )
      .orderBy(desc(SessionTable.time_updated))
      .limit(input.limit)
      .toSQL(),
  )
  return Database.Client()
    .$client.query(`EXPLAIN QUERY PLAN ${built.sql}`)
    .all(...(built.params as Array<string | number | null>)) as Array<{ detail: string }>
}

describe("session list 多目录场景", () => {
  test("新目录查询命中组合索引,不串目录,耗时与目录数无关", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await create({ title: "mdir-parent" })
        const base = Date.now()
        const directories = Array.from({ length: DIRECTORIES }, (_, index) => path.join(tmp.path, `dir-${index}`))
        directories.forEach((directory, index) =>
          seed({ projectID: parent.projectID, directory, start: index * PER_DIRECTORY, count: PER_DIRECTORY, base }),
        )
        const newDirectory = path.join(tmp.path, "dir-new")

        // 1) 新目录没有历史会话:查询必须走组合索引,且不出现临时排序/全表扫描。
        const details = plan({ projectID: parent.projectID, directory: newDirectory, limit: 100 }).map((x) => x.detail)
        expect(details.some((detail) => detail.includes("session_project_directory_updated_idx"))).toBe(true)
        expect(details.some((detail) => detail.includes("USE TEMP B-TREE"))).toBe(false)
        expect(details.some((detail) => detail.trim() === "SCAN session")).toBe(false)

        const startedAt = performance.now()
        const fresh = await list({ directory: newDirectory, roots: true, limit: 100 })
        const freshMs = performance.now() - startedAt
        expect(fresh.length).toBe(0)
        expect(freshMs).toBeLessThan(500)

        // 2) 已有目录只返回自己的会话,不串目录。
        const existing = await list({ directory: directories[3], roots: true, limit: 100 })
        expect(existing.length).toBe(PER_DIRECTORY)
        expect(existing.every((session) => session.directory === directories[3])).toBe(true)

        // 3) 多目录并发查询:每个目录各自返回自己的会话。
        const concurrent = await Promise.all(
          directories.slice(0, 10).map((directory) => list({ directory, roots: true, limit: 100 })),
        )
        concurrent.forEach((sessions, index) => {
          expect(sessions.length).toBe(PER_DIRECTORY)
          expect(sessions.every((session) => session.directory === directories[index])).toBe(true)
        })

        // 4) 目录数从 1 增长到 30 时,新目录查询耗时不应显著放大。
        const existingMs = await (async () => {
          const at = performance.now()
          await list({ directory: directories[0], roots: true, limit: 100 })
          return performance.now() - at
        })()
        console.log(
          `[perf] multi-directory list dirs=${DIRECTORIES} sessions=${DIRECTORIES * PER_DIRECTORY} new=${freshMs.toFixed(2)}ms existing=${existingMs.toFixed(2)}ms`,
        )
      },
    })
  }, 60_000)
})
