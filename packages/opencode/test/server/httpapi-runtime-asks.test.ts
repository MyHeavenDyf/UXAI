import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Question } from "../../src/question"
import { Permission } from "../../src/permission"
import { Approvals } from "../../src/runtime/approval"
import { Questions } from "../../src/runtime/question"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { Server } from "../../src/server/server"
import { GlobalBus, type GlobalEvent } from "../../src/bus/global"
import { clearPendingAsks as clearPendingQuestions } from "../../src/question/pending-registry"
import { clearPendingAsks as clearPendingPermissions } from "../../src/permission/pending-registry"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances } from "../fixture/fixture"

void Log.init({ print: false })

// Server.listen is deliberate here: the effect-httpapi backend builds its HTTP
// routes with a fresh Effect memoMap, so its Question/Permission services are
// not the AppRuntime services the DSH runtime bridge asks through. That split
// is the regression this test covers; an in-process layer fixture would share
// the memoMap and miss it. Run both backends to keep Hono parity covered.
const original = {
  httpApi: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
  password: Flag.OPENCODE_SERVER_PASSWORD,
  username: Flag.OPENCODE_SERVER_USERNAME,
  envPassword: process.env.OPENCODE_SERVER_PASSWORD,
  envUsername: process.env.OPENCODE_SERVER_USERNAME,
}

const session = "dsh-runtime-asks"
const octoSession = "ses_runtime_asks"

let directory: string
let listener: Awaited<ReturnType<typeof Server.listen>> | undefined
const pending: Promise<unknown>[] = []

async function start(backend: "effect-httpapi" | "hono") {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "effect-httpapi"
  Flag.OPENCODE_SERVER_PASSWORD = undefined
  Flag.OPENCODE_SERVER_USERNAME = undefined
  delete process.env.OPENCODE_SERVER_PASSWORD
  delete process.env.OPENCODE_SERVER_USERNAME
  listener = await Server.listen({ hostname: "127.0.0.1", port: 0 })
  return listener
}

const headers = (dir: string) => ({
  "x-opencode-directory": encodeURIComponent(dir),
})

const askQuestion = () => {
  const decision = Questions.request({
    sessionId: session,
    questions: [{ id: "q1", question: "Which environment?", options: [{ label: "staging" }] }],
  })
  pending.push(decision)
  return decision
}

const askApproval = () => {
  const decision = Approvals.request({ sessionId: session, toolName: "bash" })
  pending.push(decision)
  return decision
}

const listQuestions = async () => {
  const items = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const question = yield* Question.Service
          return yield* question.list()
        }),
      ),
  })
  return items
}

const listPermissions = async () => {
  const items = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          return yield* permission.list()
        }),
      ),
  })
  return items
}

async function waitFor<T>(read: () => Promise<readonly T[]>, count: number) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const items = await read()
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return read()
}

beforeEach(async () => {
  await resetDatabase()
  directory = await mkdtemp(path.join(os.tmpdir(), "octo-runtime-asks-"))
  await Bun.write(
    path.join(directory, "opencode.json"),
    JSON.stringify({
      agent: {
        approval: { mode: "subagent", permission: { bash: "ask" } },
      },
    }),
  )
  RuntimeSessionMap.upsert({
    dshSessionID: session,
    octoSessionID: octoSession,
    directory,
    agent: "approval",
    migrated: false,
  })
})

afterEach(async () => {
  Questions.cancelSession(session)
  Approvals.cancelSession(session)
  await Promise.allSettled(pending)
  pending.length = 0
  await listener?.stop(true)
  listener = undefined
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.httpApi
  Flag.OPENCODE_SERVER_PASSWORD = original.password
  Flag.OPENCODE_SERVER_USERNAME = original.username
  if (original.envPassword === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
  else process.env.OPENCODE_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.OPENCODE_SERVER_USERNAME
  else process.env.OPENCODE_SERVER_USERNAME = original.envUsername
  await disposeAllInstances()
  await resetDatabase()
  clearPendingQuestions()
  clearPendingPermissions()
  await rm(directory, { recursive: true, force: true }).catch(() => {})
})

for (const backend of ["effect-httpapi", "hono"] as const) {
  describe(`runtime asks over the ${backend} HTTP API`, () => {
    test("lists and answers a pending DSH question", async () => {
      const events: GlobalEvent[] = []
      const onEvent = (event: GlobalEvent) => events.push(event)
      GlobalBus.on("event", onEvent)
      try {
        const server = await start(backend)
        const decision = askQuestion()
        const items = await waitFor(listQuestions, 1)
        const request = items[0]

        const listed = await fetch(new URL("/question", server.url), { headers: headers(directory) })
        expect(listed.status).toBe(200)
        expect(await listed.json()).toContainEqual(
          expect.objectContaining({ id: request.id, sessionID: octoSession }),
        )

        const reply = await fetch(
          new URL(`/question/${String(request.id)}/reply`, server.url),
          {
            method: "POST",
            headers: { ...headers(directory), "content-type": "application/json" },
            body: JSON.stringify({ answers: [["staging"]] }),
          },
        )
        expect(reply.status).toBe(200)
        await expect(decision).resolves.toEqual({ answers: [{ id: "q1", selected: ["staging"] }] })
        expect(
          events.some(
            (event) =>
              event.payload?.type === "question.replied" &&
              event.payload.properties?.requestID === request.id,
          ),
        ).toBe(true)
      } finally {
        GlobalBus.off("event", onEvent)
      }
    }, 60_000)

    test("lists and answers a pending DSH approval", async () => {
      const events: GlobalEvent[] = []
      const onEvent = (event: GlobalEvent) => events.push(event)
      GlobalBus.on("event", onEvent)
      try {
        const server = await start(backend)
        const decision = askApproval()
        const items = await waitFor(listPermissions, 1)
        const request = items[0]

        const listed = await fetch(new URL("/permission", server.url), { headers: headers(directory) })
        expect(listed.status).toBe(200)
        expect(await listed.json()).toContainEqual(
          expect.objectContaining({ id: request.id, sessionID: octoSession }),
        )

        const reply = await fetch(
          new URL(`/permission/${String(request.id)}/reply`, server.url),
          {
            method: "POST",
            headers: { ...headers(directory), "content-type": "application/json" },
            body: JSON.stringify({ reply: "once" }),
          },
        )
        expect(reply.status).toBe(200)
        await expect(decision).resolves.toBe("allowed-once")
        expect(
          events.some(
            (event) =>
              event.payload?.type === "permission.replied" &&
              event.payload.properties?.requestID === request.id,
          ),
        ).toBe(true)
      } finally {
        GlobalBus.off("event", onEvent)
      }
    }, 60_000)
  })
}
