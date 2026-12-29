import { expect, test } from "bun:test"
import { createOpencodeClient, type Session } from "@opencode-ai/sdk/v2/client"
import { navigateAfterStudioSessionDelete } from "./studio-session-delete"

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    slug: id,
    projectID: "project",
    directory: "/test",
    title: id,
    version: "test",
    agent: "octo_studio",
    scope: "studio",
    studio_mode: "conversation",
    pinned: false,
    sort_order: 0,
    time: { created: 1, updated: 1 },
    ...extra,
  }
}

function harness(fetchPage: (request: Request) => Promise<Response>) {
  const state = { active: "current", opened: [] as string[], errors: [] as unknown[], requests: [] as URL[] }
  const client = createOpencodeClient({
    baseUrl: "http://studio-delete.test",
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        state.requests.push(new URL(request.url))
        return fetchPage(request)
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  })
  const input = {
    session: session("current", { sort_order: 1 }),
    client,
    activeID: () => state.active,
    deleted: (id: string) => id === "already-deleted",
    fallback: () => [session("fallback", { sort_order: 2 })],
    onError: (error: unknown) => {
      state.errors.push(error)
    },
    openSession: (value: Session) => {
      state.opened.push(value.id)
    },
    openEmpty: () => {
      state.opened.push("empty")
    },
  }
  return { state, input }
}

test("deletion finds the next conversation across pages and excludes boards, children and unavailable sessions", async () => {
  const value = harness(async (request) =>
    new URL(request.url).searchParams.has("cursor")
      ? Response.json([session("next", { sort_order: 3 })])
      : Response.json(
          [
            session("previous"),
            session("board", { studio_mode: "board", sort_order: 2 }),
            session("foreign", { agent: "octo_design", sort_order: 2 }),
            session("another-directory", { directory: "/other", sort_order: 2 }),
            session("child", { parentID: "parent", sort_order: 2 }),
            session("archived", { time: { created: 1, updated: 1, archived: 2 }, sort_order: 2 }),
            session("already-deleted", { sort_order: 2 }),
          ],
          { headers: { "x-next-cursor": "page-2" } },
        ),
  )
  await navigateAfterStudioSessionDelete(value.input)
  expect(value.state.opened).toEqual(["next"])
  expect(value.state.requests).toHaveLength(2)
  expect(value.state.requests[1].searchParams.get("cursor")).toBe("page-2")
  expect(
    value.state.requests.every(
      (url) =>
        url.searchParams.get("studio_mode") === "conversation" &&
        url.searchParams.get("agent") === "octo_studio" &&
        url.searchParams.get("order") === "sort_order" &&
        url.searchParams.get("roots") === "true",
    ),
  ).toBe(true)
})

test("equal sort positions use update time and the server's ID tie breaker", async () => {
  const value = harness(async () =>
    Response.json([
      session("older", { time: { created: 1, updated: 2 } }),
      session("newer", { time: { created: 1, updated: 4 } }),
      session("current-a", { time: { created: 1, updated: 3 } }),
    ]),
  )
  value.input.session = session("current", { time: { created: 1, updated: 3 } })
  await navigateAfterStudioSessionDelete(value.input)
  expect(value.state.opened).toEqual(["older"])
})

test("list failures report the error and use known conversations as a fallback", async () => {
  const value = harness(async () => Response.json({ message: "offline" }, { status: 503 }))
  await navigateAfterStudioSessionDelete(value.input)
  expect(value.state.errors).toHaveLength(1)
  expect(value.state.opened).toEqual(["fallback"])
})

test("a delayed delete navigation does not override a newer page selection", async () => {
  const response = Promise.withResolvers<Response>()
  const value = harness(() => response.promise)
  const pending = navigateAfterStudioSessionDelete(value.input)
  value.state.active = "another-session"
  response.resolve(Response.json([session("next", { sort_order: 2 })]))
  await pending
  expect(value.state.opened).toEqual([])
})

test("deleting a board or an inactive conversation never requests navigation candidates", async () => {
  const value = harness(async () => Response.json([]))
  value.input.session = session("current", { studio_mode: "board" })
  await navigateAfterStudioSessionDelete(value.input)
  value.input.session = session("inactive")
  await navigateAfterStudioSessionDelete(value.input)
  expect(value.state.requests).toEqual([])
  expect(value.state.opened).toEqual([])
})
