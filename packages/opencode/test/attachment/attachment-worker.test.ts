import { expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { tmpdir } from "../fixture/fixture"
import { WithInstance } from "../../src/project/with-instance"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Database } from "../../src/storage/db"
import { PartTable } from "../../src/session/session.sql"
import { InstanceState } from "../../src/effect/instance-state"
import { makeAttachmentWorker } from "../../src/attachment/attachment-worker"

test("scoped worker migrates asynchronously and stops when its instance scope closes", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const messageID = MessageID.ascending()
          yield* sessions.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            time: { created: 1 },
            agent: "test",
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          })
          const insert = () => {
            const id = PartID.ascending()
            Database.use((db) =>
              db
                .insert(PartTable)
                .values({
                  id,
                  session_id: session.id,
                  message_id: messageID,
                  time_created: 1,
                  time_updated: 1,
                  data: {
                    type: "file",
                    mime: "text/plain",
                    url: "data:text/plain;base64,aGVsbG8=",
                  } as typeof PartTable.$inferInsert.data,
                })
                .run(),
            )
            return id
          }
          const first = insert()
          const read = (id: PartID) =>
            Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, id)).get())!.data
          yield* Effect.scoped(
            Effect.gen(function* () {
              const worker = yield* makeAttachmentWorker({ delay: 10, interval: 20 })
              yield* InstanceState.get(worker)
              expect(JSON.stringify(read(first))).toContain("data:text/plain")
              for (let attempt = 0; attempt < 100 && !JSON.stringify(read(first)).includes("asset://"); attempt++)
                yield* Effect.sleep(10)
              expect(JSON.stringify(read(first))).toContain("asset://")
            }),
          )
          const afterClose = insert()
          yield* Effect.sleep(100)
          expect(JSON.stringify(read(afterClose))).toContain("data:text/plain")
          yield* sessions.remove(session.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})
