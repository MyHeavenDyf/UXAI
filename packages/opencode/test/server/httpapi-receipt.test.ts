import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import { SessionPaths } from "../../src/server/routes/instance/httpapi/groups/session"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { SubmitReceiptStore } from "../../src/runtime/submit-receipt"
import { WithInstance } from "../../src/project/with-instance"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { it } from "../lib/effect"

const originalApi = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI
const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES
const originalRuntime = process.env.OPENCODE_RUNTIME

const app = (experimental: boolean) => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

const request = (experimental: boolean, path: string, init?: RequestInit) =>
  Effect.promise(async () => app(experimental).request(path, init))

const pathFor = (path: string, params: Record<string, string>) =>
  Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)

function withTmp<A, E, R>(
  options: Parameters<typeof tmpdir>[0],
  fn: (tmp: Awaited<ReturnType<typeof tmpdir>>) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap(fn))
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = originalApi
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  if (originalRuntime === undefined) delete process.env.OPENCODE_RUNTIME
  else process.env.OPENCODE_RUNTIME = originalRuntime
  await disposeAllInstances()
  await resetDatabase()
})

describe("session receipt HttpApi", () => {
  it.live(
    "reports committed and unknown receipt states through both backends",
    withTmp({}, (tmp) =>
      Effect.gen(function* () {
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        process.env.OPENCODE_RUNTIME = "dsh"
        const sessionID = `ses_receipt_${Date.now().toString(36)}`
        yield* Effect.promise(() =>
          WithInstance.provide({
            directory: tmp.path,
            fn: () => {
              RuntimeSessionMap.upsert({
                dshSessionID: sessionID,
                octoSessionID: sessionID,
                directory: tmp.path,
                migrated: false,
              })
              SubmitReceiptStore.commit(sessionID, "message:msg_committed", "hash", { messageId: "msg_committed" })
              SubmitReceiptStore.begin(sessionID, "message:msg_pending", "hash")
            },
          }),
        )

        for (const experimental of [true, false]) {
          const committed = yield* request(
            experimental,
            `${pathFor(SessionPaths.receipt, { sessionID })}?messageID=msg_committed`,
            { headers: { "x-opencode-directory": tmp.path } },
          )
          expect(committed.status).toBe(200)
          expect(yield* Effect.promise(() => committed.json())).toEqual({
            status: "queued",
            messageId: "msg_committed",
          })

          // A placeholder without a message id cannot be reconciled: never guess retry.
          const pending = yield* request(
            experimental,
            `${pathFor(SessionPaths.receipt, { sessionID })}?messageID=msg_pending`,
            { headers: { "x-opencode-directory": tmp.path } },
          )
          expect(pending.status).toBe(200)
          expect(yield* Effect.promise(() => pending.json())).toEqual({ status: "unknown" })

          const missing = yield* request(
            experimental,
            `${pathFor(SessionPaths.receipt, { sessionID })}?messageID=msg_missing`,
            { headers: { "x-opencode-directory": tmp.path } },
          )
          expect(missing.status).toBe(200)
          expect(yield* Effect.promise(() => missing.json())).toEqual({ status: "missing" })
        }
      }),
    ),
  )
})
