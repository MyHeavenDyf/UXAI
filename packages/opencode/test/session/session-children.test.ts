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

  test("children stays fast with many children", async () => {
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

        const started = performance.now()
        const result = await children(parent.id)
        const elapsed = performance.now() - started

        console.log(`[perf] session.children ${elapsed.toFixed(1)}ms (${result.length} rows)`)
        expect(result.length).toBe(120)
        expect(elapsed).toBeLessThan(1_000)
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
