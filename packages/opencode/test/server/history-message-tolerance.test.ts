import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { WithInstance } from "../../src/project/with-instance"
import { Server } from "../../src/server/server"
import { Session as SessionNs } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import * as Log from "@opencode-ai/core/util/log"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const originalHttpApi = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI

function run<A, E>(fx: Effect.Effect<A, E, SessionNs.Service>) {
  return Effect.runPromise(fx.pipe(Effect.provide(SessionNs.defaultLayer)))
}

const svc = {
  create(input?: SessionNs.CreateInput) {
    return run(SessionNs.Service.use((service) => service.create(input)))
  },
  remove(id: SessionID) {
    return run(SessionNs.Service.use((service) => service.remove(id)))
  },
  updateMessage<T extends MessageV2.Info>(msg: T) {
    return run(SessionNs.Service.use((service) => service.updateMessage(msg)))
  },
  updatePart<T extends MessageV2.Part>(part: T) {
    return run(SessionNs.Service.use((service) => service.updatePart(part)))
  },
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = originalHttpApi
  await disposeAllInstances()
})

async function validMessage(sessionID: SessionID, text: string) {
  const id = MessageID.ascending()
  await svc.updateMessage({
    id,
    sessionID,
    role: "user",
    time: { created: Date.now() },
    agent: "test",
    model: { providerID: "test", modelID: "test" },
    tools: {},
    mode: "",
  } as unknown as MessageV2.Info)
  await svc.updatePart({
    id: PartID.ascending(),
    sessionID,
    messageID: id,
    type: "text",
    text,
  })
  return id
}

/**
 * A historical row that no longer matches the current schema: the write path
 * stores raw JSON without validation, so rows like this exist in real
 * databases (D-005 / R-25).
 */
async function dirtyMessage(sessionID: SessionID) {
  const id = MessageID.ascending()
  await svc.updateMessage({
    id,
    sessionID,
    role: "assistant",
    time: { created: Date.now() },
    // `assistant` requires parentID / path / mode / agent / modelID / providerID /
    // tokens / cost, all of which are missing here.
  } as unknown as MessageV2.Info)
  await svc.updatePart({
    id: PartID.ascending(),
    sessionID,
    messageID: id,
    // unknown part discriminator
    type: "legacy-unknown-part",
    text: "legacy",
  } as unknown as MessageV2.Part)
  return id
}

describe("history message tolerance", () => {
  for (const backend of ["effect-httpapi", "hono"] as const) {
    const app = () => {
      Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "effect-httpapi"
      return backend === "effect-httpapi" ? Server.Default().app : Server.Legacy().app
    }

    test(`${backend}: a schema-invalid historical row does not fail the page`, async () => {
      await using tmp = await tmpdir({ git: true })
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const first = await validMessage(session.id, "first")
          const dirty = await dirtyMessage(session.id)
          const last = await validMessage(session.id, "last")
          const server = app()

          const full = await server.request(`/session/${session.id}/message`)
          expect(full.status).toBe(200)
          const fullBody = (await full.json()) as MessageV2.WithParts[]
          expect(fullBody.map((item) => item.info.id)).toEqual([first, last])
          expect(full.headers.get("x-opencode-invalid-messages")).toBe(dirty)

          const paged = await server.request(`/session/${session.id}/message?limit=10`)
          expect(paged.status).toBe(200)
          const pagedBody = (await paged.json()) as MessageV2.WithParts[]
          expect(pagedBody.map((item) => item.info.id)).toEqual([first, last])
          expect(paged.headers.get("x-opencode-invalid-messages")).toBe(dirty)

          const single = await server.request(`/session/${session.id}/message/${dirty}`)
          expect(single.status).toBe(200)
          const singleBody = (await single.json()) as MessageV2.WithParts
          expect(singleBody.info.id).toBe(dirty)
          expect(single.headers.get("x-opencode-invalid-messages")).toBe(dirty)

          await svc.remove(session.id)
        },
      })
    })

    test(`${backend}: clean history reports no invalid messages`, async () => {
      await using tmp = await tmpdir({ git: true })
      await WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const first = await validMessage(session.id, "first")
          const last = await validMessage(session.id, "last")
          const server = app()

          const res = await server.request(`/session/${session.id}/message`)
          expect(res.status).toBe(200)
          const body = (await res.json()) as MessageV2.WithParts[]
          expect(body.map((item) => item.info.id)).toEqual([first, last])
          expect(res.headers.get("x-opencode-invalid-messages")).toBeNull()

          await svc.remove(session.id)
        },
      })
    })
  }
})
