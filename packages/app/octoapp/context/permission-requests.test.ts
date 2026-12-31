import { createMemo, createRoot } from "solid-js"
import { sessionPermissionRequest } from "../pages/session/composer/session-request-tree"
import { expect, test } from "bun:test"
import { createOpencodeClient, type PermissionRequest } from "@opencode-ai/sdk/v2/client"
import { autoRespondsPermission, directoryAcceptKey, directoryDecision, permissionDecision } from "./permission-auto-respond"
import { createPermissionRequests } from "./permission-requests"

const ask: PermissionRequest = {
  id: "per_1",
  sessionID: "child",
  permission: "edit",
  patterns: [],
  always: [],
  metadata: {},
}
const dir = "/repo"
const ok = { data: true }
const network = { error: new TypeError("Failed to fetch") }

function setup(
  send: Parameters<typeof createPermissionRequests>[0]["send"],
  wait?: () => Promise<void>,
  waitingDelay?: number,
) {
  const delays: number[] = []
  const calls: string[] = []
  const prefs = { root: true }
  const pending = new Set([ask.id, "per_2"])
  const requests = createPermissionRequests({
    allowed: (perm, directory) => autoRespondsPermission(prefs, [{ id: "child", parentID: "root" }], perm, directory),
    pending: (perm, directory) => directory === dir && pending.has(perm.id),
    remove: (perm) => pending.delete(perm.id),
    send: (...args) => {
      calls.push(args[2])
      return send(...args)
    },
    wait: async (ms) => {
      delays.push(ms)
      await wait?.()
    },
    waitingDelay,
  })
  return { ...requests, delays, calls, prefs, pending }
}

test("one automatic response across concurrent arrivals, hidden throughout both retries", async () => {
  let count = 0
  const state = setup(
    async () => {
      if (++count === 1) throw new TypeError("Failed to fetch")
      if (count === 2) return { error: "busy", response: { status: 503 } }
      return ok
    },
    async () => {
      expect(state.hidden(ask, dir)).toBe(true)
      await state.run(ask, dir)
    },
  )
  await Promise.all([state.run(ask, dir), state.run(ask, dir)])
  expect(state.delays).toEqual([500, 1500])
  expect(state.calls).toEqual(["once", "once", "once"])
  expect(state.pending.has(ask.id)).toBe(false)
  state.pending.add(ask.id)
  await state.run(ask, dir)
  expect(state.calls).toHaveLength(3)
  expect(state.pending.has(ask.id)).toBe(false)
})

test("exhaustion restores only this card, manual answer works and future asks still auto-approve", async () => {
  const state = setup(async (perm, _, reply) => (perm.id === ask.id && reply === "once" ? network : ok))
  await state.run(ask, dir)
  await state.run(ask, dir)
  expect(state.calls).toHaveLength(3)
  expect(state.hidden(ask, dir)).toBe(false)
  expect(state.pending.has(ask.id)).toBe(true)
  await state.run({ ...ask, id: "per_2" }, dir)
  await state.run(ask, dir, "reject")
  expect(state.pending.size).toBe(0)
  expect(state.calls.slice(3)).toEqual(["once", "reject"])
  expect(state.prefs.root).toBe(true)
})

test.each(["manual", "ancestor", "deleted", "replied", "disposed"])("stops retry after %s", async (action) => {
  const state = setup(
    async (_, __, response) => (response === "once" ? network : ok),
    async () => {
      if (action === "manual") await state.run(ask, dir, "reject")
      if (action === "ancestor") {
        state.prefs.root = false
        state.recheck()
        state.prefs.root = true
      }
      if (action === "deleted") state.pending.clear()
      if (action === "replied") state.finish(ask, dir)
      if (action === "disposed") state.dispose()
    },
  )
  await state.run(ask, "/other")
  await state.run(ask, dir)
  expect(state.calls).toEqual(action === "manual" ? ["once", "reject"] : ["once"])
})

test("the composer reactively restores the card on failure without another SSE event", async () => {
  const state = setup(async () => network)
  await createRoot(async (dispose) => {
    const card = createMemo(() =>
      sessionPermissionRequest([], { child: [ask] }, "child", (item) => !state.hidden(item, dir)),
    )
    const running = state.run(ask, dir)
    expect(card()).toBeUndefined()
    await running
    expect(card()).toEqual(ask)
    dispose()
  })
})

test("a late failure cannot retry after switching to manual during a send", async () => {
  const state = setup(async () => network)
  const running = state.run(ask, dir)
  state.prefs.root = false
  state.recheck()
  await running
  expect(state.hidden(ask, dir)).toBe(false)
  expect(state.calls).toEqual(["once"])
  expect(state.delays).toEqual([])
})

test("non-retryable failures and unrelated 404s preserve the pending ask", async () => {
  for (const result of [
    { data: false },
    { error: { name: "NotFoundError" }, response: { status: 404 } },
    { error: "Permission request not found: per_2", response: { status: 404 } },
    { error: "denied", response: { status: 403 } },
    { error: new Error("unknown") },
  ]) {
    const state = setup(async () => result)
    await state.run(ask, dir)
    expect(state.calls).toHaveLength(1)
    expect(state.pending.has(ask.id)).toBe(true)
    expect(state.hidden(ask, dir)).toBe(false)
  }
})

test("SDK preserves exact stale permission response and transport failures", async () => {
  let count = 0
  const sdk = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: Object.assign(
      async () => {
        if (++count === 1) throw new TypeError("Failed to fetch")
        return new Response("Permission request not found: per_1", { status: 404 })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  const state = setup((perm, directory, response) =>
    sdk.permission.respond(
      { sessionID: perm.sessionID, permissionID: perm.id, directory, response },
      { throwOnError: false },
    ),
  )
  await state.run(ask, dir)
  expect(state.delays).toEqual([500])
  expect(state.pending.has(ask.id)).toBe(false)
})

test("long automatic approval exposes waiting feedback only while active", async () => {
  const gate = Promise.withResolvers<{ data: boolean }>()
  const state = setup(() => gate.promise, undefined, 5)
  const running = state.run(ask, dir)
  expect(state.waiting(ask, dir)).toBe(false)
  expect(state.hidden(ask, dir)).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 15))
  expect(state.waiting(ask, dir)).toBe(true)
  gate.resolve(ok)
  await running
  expect(state.waiting(ask, dir)).toBe(false)
  expect(state.hidden(ask, dir)).toBe(false)
  expect(state.pending.has(ask.id)).toBe(false)
})

test("switching to manual clears waiting feedback before the late send settles", async () => {
  const gate = Promise.withResolvers<{ error: TypeError }>()
  const state = setup(() => gate.promise, undefined, 5)
  const running = state.run(ask, dir)
  await new Promise((resolve) => setTimeout(resolve, 15))
  expect(state.waiting(ask, dir)).toBe(true)
  state.prefs.root = false
  state.recheck()
  expect(state.waiting(ask, dir)).toBe(false)
  gate.resolve(network)
  await running
  expect(state.pending.has(ask.id)).toBe(true)
  expect(state.hidden(ask, dir)).toBe(false)
})

test("cancelling before the waiting delay does not expose stale feedback", async () => {
  const gate = Promise.withResolvers<{ error: TypeError }>()
  const state = setup(() => gate.promise, undefined, 10)
  const running = state.run(ask, dir)
  state.prefs.root = false
  state.recheck()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(state.waiting(ask, dir)).toBe(false)
  gate.resolve(network)
  await running
  expect(state.pending.has(ask.id)).toBe(true)
  expect(state.hidden(ask, dir)).toBe(false)
})

test.each([
  { name: "unset preference with allow", preference: undefined, configStatus: "ready", responses: [] },
  { name: "unset preference with failed config", preference: undefined, configStatus: "failed", responses: [] },
  { name: "unset preference while config loads", preference: undefined, configStatus: undefined, responses: [] },
  { name: "explicit directory auto-approval", preference: true, configStatus: undefined, responses: ["once"] },
  { name: "explicit directory manual approval", preference: false, configStatus: "ready", responses: [] },
] as const)("$name decides whether a response is submitted", async ({ preference, configStatus, responses }) => {
  const directory = "/repo"
  const request = { ...ask, sessionID: "root" }
  const pending = new Set([request.id])
  const sent: string[] = []
  const prefs = preference === undefined ? {} : { [directoryAcceptKey(directory)]: preference }
  const requests = createPermissionRequests({
    allowed: (perm, target) =>
      permissionDecision(prefs, [{ id: "root" }], perm, target, undefined, directoryDecision(preference, configStatus)) ===
      true,
    pending: (perm, target) => target === directory && pending.has(perm.id),
    remove: (perm) => pending.delete(perm.id),
    send: (_perm, _target, response) => {
      sent.push(response)
      return Promise.resolve(ok)
    },
  })

  // Bootstrapping can re-evaluate the same pending request more than once.
  await Promise.all([requests.run(request, directory), requests.run(request, directory)])

  expect(sent).toEqual([...responses])
  expect(pending.size).toBe(responses.length === 0 ? 1 : 0)
})

test("H07 interrupted operations stay visible even with automatic permissions", async () => {
  const state = setup(async () => ok)
  const retry = { ...ask, permission: "retry_interrupted_tool" }
  await state.run(retry, dir)
  expect(state.calls).toEqual([])
  expect(state.hidden(retry, dir)).toBe(false)
  await state.run(retry, dir, "once")
  expect(state.calls).toEqual(["once"])
})
