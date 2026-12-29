import { expect, test } from "bun:test"
import type { PermissionRequest, Session } from "@opencode-ai/sdk/v2/client"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { sessionPermissionRequest } from "../pages/session/composer/session-request-tree"
import {
  acceptKey,
  ensurePermissionLineage,
  permissionDecision,
  sessionAutoAcceptScope,
} from "./permission-auto-respond"
import { createPermissionRequests } from "./permission-requests"

const dir = "/repo"
const session = (id: string, parentID?: string) => ({ id, parentID }) as Session
const sort = (list: Session[]) => list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
const ask = (sessionID: string, id = "per_1") =>
  ({ id, sessionID, permission: "edit", patterns: [], always: [], metadata: {} }) as PermissionRequest
const network = { error: new TypeError("Failed to fetch") }

function lineage(input: { initial?: Session[]; meta?: Record<string, Session>; deleted?: Record<string, true> }) {
  const sessions = sort([...(input.initial ?? [])])
  const meta = input.meta ?? {}
  const deleted = input.deleted ?? {}
  const loads: string[] = []
  const inserted: Session[] = []
  const run = (sessionID: string, valid?: () => boolean) =>
    ensurePermissionLineage({
      session: () => sessions,
      sessionID,
      deleted: () => deleted,
      valid,
      load: async (id) => {
        loads.push(id)
        return meta[id]
      },
      insert: (item) => {
        inserted.push(item)
        if (!sessions.some((entry) => entry.id === item.id)) {
          sessions.push(item)
          sort(sessions)
        }
      },
    })
  return { sessions, deleted, loads, inserted, run }
}

test("explicit manual child loads metadata even though decision already returned false", async () => {
  const child = session("c", "a")
  const perm = ask("c")
  const prefs = { [acceptKey("c", dir)]: false }
  const ctx = lineage({ initial: [session("a")], meta: { c: child } })

  expect(permissionDecision(prefs, ctx.sessions, perm, dir)).toBe(false)
  expect(ctx.loads).toEqual([])
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toBeUndefined()

  expect(await ctx.run("c")).toBe("complete")
  expect(ctx.loads).toEqual(["c"])
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toEqual(perm)
})

test("auto failure restores the card and then loads the missing lineage", async () => {
  const child = session("c", "a")
  const perm = ask("c")
  const prefs = { [acceptKey("c", dir)]: true }
  const ctx = lineage({ initial: [session("a")], meta: { c: child } })
  const pending = new Set([perm.id])
  const calls: string[] = []
  const requests = createPermissionRequests({
    pending: (item, directory) => directory === dir && pending.has(item.id),
    allowed: (item, directory) => permissionDecision(prefs, ctx.sessions, item, directory) === true,
    remove: (item) => pending.delete(item.id),
    send: (_item, _directory, response) => {
      calls.push(response)
      return Promise.resolve(network)
    },
    wait: async () => {},
    waitingDelay: 60_000,
  })

  expect(permissionDecision(prefs, ctx.sessions, perm, dir)).toBe(true)
  await requests.run(perm, dir)
  expect(calls).toEqual(["once", "once", "once"])
  expect(pending.has(perm.id)).toBe(true)
  expect(requests.hidden(perm, dir)).toBe(false)
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toBeUndefined()

  expect(await ctx.run("c")).toBe("complete")
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toEqual(perm)
})

test("missing intermediate ancestors are loaded in child-to-parent order", async () => {
  const ctx = lineage({
    initial: [session("a")],
    meta: { c: session("c", "b"), b: session("b", "a") },
  })
  const perm = ask("c")

  expect(await ctx.run("c")).toBe("complete")
  expect(ctx.loads).toEqual(["c", "b"])
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toEqual(perm)
})

test("a failed ancestor load cannot authorize and leaves the pending request recoverable", async () => {
  const ctx = lineage({
    initial: [session("a")],
    meta: { c: session("c", "b") },
  })
  const perm = ask("c")
  const pending = new Set([perm.id])

  expect(await ctx.run("c")).toBe("missing")
  expect(ctx.loads).toEqual(["c", "b"])
  expect(pending.has(perm.id)).toBe(true)
  expect(permissionDecision({}, ctx.sessions, perm, dir, undefined, false)).toEqual({ missing: "b" })
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toBeUndefined()

  // A later reload can finish the chain without duplicating already cached metadata.
  ctx.loads.length = 0
  ctx.sessions.push(session("b", "a"))
  sort(ctx.sessions)
  expect(await ctx.run("c")).toBe("complete")
  expect(ctx.loads).toEqual([])
  expect(sessionPermissionRequest(ctx.sessions, { c: [perm] }, "a")).toEqual(perm)
})

test("a request handled during metadata loading is not inserted later", async () => {
  const child = session("c", "a")
  const loading = Promise.withResolvers<Session | undefined>()
  const sessions: Session[] = [session("a")]
  const inserted: Session[] = []
  let pending = true
  const result = ensurePermissionLineage({
    session: () => sessions,
    sessionID: "c",
    valid: () => pending,
    load: () => loading.promise,
    insert: (item) => {
      inserted.push(item)
      sessions.push(item)
      sort(sessions)
    },
  })

  pending = false
  loading.resolve(child)
  expect(await result).toBe("cancelled")
  expect(inserted).toEqual([])
})

test("a deleted session is never reinserted after its metadata load races with deletion", async () => {
  const deleted: Record<string, true> = {}
  const child = session("c", "a")
  const ctx = lineage({ initial: [session("a")] })
  const result = await ensurePermissionLineage({
    session: () => ctx.sessions,
    sessionID: "c",
    deleted: () => deleted,
    load: async () => {
      deleted.c = true
      return child
    },
    insert: (item) => ctx.inserted.push(item),
  })

  expect(result).toBe("deleted")
  expect(ctx.inserted).toEqual([])
})

test("cyclic lineage exits safely without loading sessions", async () => {
  const ctx = lineage({
    initial: [session("a", "b"), session("b", "a")],
  })

  expect(await ctx.run("a")).toBe("cycle")
  expect(ctx.loads).toEqual([])
})

test("complete lineage does not issue session metadata requests", async () => {
  const ctx = lineage({
    initial: [session("a"), session("b", "a"), session("c", "b")],
  })

  expect(await ctx.run("c")).toBe("complete")
  expect(ctx.loads).toEqual([])
})

test("session-level scope follows the root subtree and inheritance boundary", () => {
  const sessions = sort([
    session("a"),
    session("b", "a"),
    session("c", "b"),
    session("d", "a"),
    session("x"),
    session("y", "x"),
  ])
  const prefs = {
    [acceptKey("a", dir)]: true,
    [acceptKey("c", dir)]: false,
    [acceptKey("d", dir)]: true,
    [acceptKey("y", dir)]: true,
  }

  expect(sessionAutoAcceptScope(prefs, sessions, "a", "a", dir)).toBe(true)
  expect(sessionAutoAcceptScope(prefs, sessions, "b", "a", dir)).toBe(true)
  expect(sessionAutoAcceptScope(prefs, sessions, "c", "a", dir)).toBe(false)
  expect(sessionAutoAcceptScope(prefs, sessions, "d", "a", dir)).toBe(false)
  expect(sessionAutoAcceptScope(prefs, sessions, "x", "a", dir)).toBe(false)
  expect(sessionAutoAcceptScope(prefs, sessions, "y", "a", dir)).toBe(false)
})

test("session-level scope does not cross directories and reports missing ancestry", () => {
  const sessions = sort([session("a"), session("b", "a"), session("c", "b")])
  const prefs = { [acceptKey("a", "/one")]: true }

  expect(sessionAutoAcceptScope(prefs, sessions, "c", "a", "/one")).toBe(true)
  expect(sessionAutoAcceptScope(prefs, sessions, "c", "a", "/two")).toBe(false)
  expect(sessionAutoAcceptScope({}, [], "c", "a", dir)).toEqual({ missing: "c" })
})

test("SSE and reconnect processing still respect an unrelated session's own auto approval", () => {
  const sessions = sort([session("a"), session("b", "a"), session("x")])
  const prefs = { [acceptKey("x", dir)]: true }

  expect(permissionDecision(prefs, sessions, ask("x"), dir)).toBe(true)
  expect(permissionDecision({ ...prefs, [acceptKey("a", dir)]: true }, sessions, ask("x"), dir)).toBe(true)
})

test("session-level stored keys are scoped to the directory", () => {
  const sessions = sort([session("a"), session("b", "a")])
  const prefs = { [`${base64Encode(dir)}/a`]: true }

  expect(sessionAutoAcceptScope(prefs, sessions, "b", "a", dir)).toBe(true)
  expect(sessionAutoAcceptScope(prefs, sessions, "b", "a", "/else")).toBe(false)
})
