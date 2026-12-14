import { describe, expect, test } from "bun:test"
import { Session as SessionNs } from "@/session/session"
import { WithInstance } from "@/project/with-instance"
import { AppRuntime } from "@/effect/app-runtime"
import { tmpdir } from "../fixture/fixture"
import * as Log from "@opencode-ai/core/util/log"
import type { SessionID } from "@/session/schema"

void Log.init({ print: false })

function create(input?: SessionNs.CreateInput) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.create(input)))
}

function touch(id: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.touch(id)))
}

function children(id: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.children(id)))
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

describe("session.children ordering", () => {
  test("returns the most recently updated child first", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await create({ title: "parent" })
        const older = await create({ title: "older", parentID: parent.id })
        const newer = await create({ title: "newer", parentID: parent.id })

        await touch(older.id)
        await tick()
        await touch(newer.id)

        const result = await children(parent.id)
        expect(result.map((item) => item.id)).toEqual([newer.id, older.id])
      },
    })
  })

  test("children and list stay fast with many children", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await create({ title: "parent" })
        for (let i = 0; i < 120; i++) {
          await create({
            title: `child-${i}`,
            parentID: parent.id,
            agent: i % 2 === 0 ? "octo_make_plan" : "ict_pattern",
          })
        }

        const childrenStarted = performance.now()
        const result = await children(parent.id)
        const childrenMs = performance.now() - childrenStarted

        const listStarted = performance.now()
        const listed = await AppRuntime.runPromise(
          SessionNs.Service.use((svc) => svc.list({ roots: true, limit: 100 })),
        )
        const listMs = performance.now() - listStarted

        console.log(
          `[perf] session.children ${childrenMs.toFixed(1)}ms (${result.length} rows); session.list ${listMs.toFixed(1)}ms (${listed.length} rows)`,
        )
        expect(result.length).toBe(120)
        expect(childrenMs).toBeLessThan(1_000)
        expect(listMs).toBeLessThan(1_000)
      },
    })
  })

  test("orders multiple plan/pattern children by updated time", async () => {
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await create({ title: "parent" })
        const planOld = await create({ title: "plan-old", parentID: parent.id, agent: "octo_make_plan" })
        const patternNew = await create({ title: "pattern-new", parentID: parent.id, agent: "ict_pattern" })
        const planNew = await create({ title: "plan-new", parentID: parent.id, agent: "octo_make_plan" })

        await touch(planOld.id)
        await tick()
        await touch(patternNew.id)
        await tick()
        await touch(planNew.id)

        const result = await children(parent.id)
        expect(result.map((item) => item.id)).toEqual([planNew.id, patternNew.id, planOld.id])
        expect(result.find((item) => item.agent === "octo_make_plan")?.id).toBe(planNew.id)
        expect(result.find((item) => item.agent === "ict_pattern")?.id).toBe(patternNew.id)
      },
    })
  })
})
