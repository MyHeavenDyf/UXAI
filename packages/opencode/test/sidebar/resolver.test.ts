import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "@/storage/db"
import { Session as SessionNs } from "@/session/session"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Instance } from "@/project/instance"
import type { SessionID } from "@/session/schema"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

function create(input?: SessionNs.CreateInput) {
  return AppRuntime.runPromise(SessionNs.Service.use((service) => service.create(input)))
}

function fork(sessionID: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((service) => service.fork({ sessionID })))
}

beforeEach(() => resetDatabase())
afterEach(() => resetDatabase())

describe("new session sidebar target", () => {
  test("resolves old-client root/child/fork scopes and links to the target project", async () => {
    await using directory = await tmpdir({ git: true })
    const sidebarProjectID = "sbp-resolver"
    await WithInstance.provide({
      directory: directory.path,
      fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()
        Database.use((db) => {
          db.insert(SidebarProjectTable)
            .values({
              id: sidebarProjectID,
              kind: "linked",
              base_project_id: projectID,
              display_name: "Resolver project",
              pinned: 0,
              position: 0,
              hidden_at: null,
              time_created: now,
              time_updated: now,
            })
            .run()
          db.insert(SidebarProjectPathTable)
            .values({
              sidebar_project_id: sidebarProjectID,
              path: directory.path,
              path_key: normalizeSidebarPath(directory.path).pathKey,
              is_primary: 1,
              time_created: now,
            })
            .run()
        })

        const oldClientRoot = await create({ agent: "octo_make" })
        expect(oldClientRoot.scope).toBe("make")
        expect(oldClientRoot.sidebar_project_id).toBe(sidebarProjectID)

        const explicitRoot = await create({ agent: "octo_make", scope: "insight" })
        expect(explicitRoot.scope).toBe("insight")
        expect(explicitRoot.sidebar_project_id).toBe(sidebarProjectID)

        const unknownRoot = await create({ agent: "future_unknown_agent" })
        expect(unknownRoot.scope).toBe("general")

        const child = await create({ parentID: oldClientRoot.id, agent: "ict_pattern" })
        expect(child.scope).toBe("make")
        expect(child.sidebar_project_id).toBe(sidebarProjectID)

        await expect(create({ parentID: oldClientRoot.id, scope: "insight" })).rejects.toThrow("SESSION_SCOPE_MISMATCH")
        await expect(create({ scope: "legacy", agent: "octo_make" })).rejects.toThrow("SESSION_SCOPE_INVALID")

        const forked = await fork(oldClientRoot.id)
        expect(forked.forkedFrom).toBe(oldClientRoot.id)
        expect(forked.scope).toBe("make")
        expect(forked.sidebar_project_id).toBe(sidebarProjectID)
      },
    })
  })
})
