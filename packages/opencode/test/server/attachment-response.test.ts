import { expect, test } from "bun:test"
import { attachmentContentResponse } from "../../src/server/routes/instance/attachment-response"
import { Effect } from "effect"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { WithInstance } from "../../src/project/with-instance"
import { createAttachmentManager } from "../../src/attachment/attachment"
import { attachmentRoot } from "../../src/attachment/attachment-path"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"

test("HTTP content endpoint requires current workspace session and asset reference", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const other = yield* sessions.create({})
          const messageID = MessageID.ascending()
          const partID = PartID.ascending()
          yield* sessions.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            agent: "test",
            time: { created: Date.now() },
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          })
          yield* sessions.updatePart({
            id: partID,
            sessionID: session.id,
            messageID,
            type: "file",
            mime: "text/plain",
            url: "data:text/plain;base64,aGVsbG8=",
          })
          const manager = createAttachmentManager({ root: attachmentRoot() })
          const asset = yield* Effect.promise(() => manager.ingest("data:text/plain;base64,aGVsbG8="))
          manager.reference({ assetID: asset.id, sessionID: session.id, messageID, partID })
          const app = Server.Default().app
          yield* Effect.promise(async () => {
            const upload = `/attachment/upload?sessionID=${session.id}&mime=application%2Foctet-stream&directory=${encodeURIComponent(tmp.path)}`
            const uploaded = await app.request(upload, {
              method: "POST",
              headers: { "content-type": "application/octet-stream" },
              body: Buffer.from([0, 255, 1]),
            })
            expect(uploaded.status).toBe(200)
            const result = (await uploaded.json()) as { assetID: string; url: string }
            expect(result.url).toBe(`asset://${result.assetID}`)
            const repeat = await app.request(upload, {
              method: "POST",
              headers: { "content-type": "application/octet-stream" },
              body: Buffer.from([0, 255, 1]),
            })
            expect(await repeat.json()).toMatchObject({ assetID: result.assetID })
            const uploadedContent = await app.request(
              `/attachment/${result.assetID}/content?sessionID=${session.id}&directory=${encodeURIComponent(tmp.path)}`,
            )
            expect(new Uint8Array(await uploadedContent.arrayBuffer())).toEqual(new Uint8Array([0, 255, 1]))
            expect(
              (
                await app.request(upload.replace("mime=application%2Foctet-stream", "mime=image%2Fpng"), {
                  method: "POST",
                  headers: { "content-type": "application/octet-stream" },
                  body: "not png",
                })
              ).status,
            ).toBe(400)
            expect(
              (
                await app.request(upload.replace(session.id, "ses_missing"), {
                  method: "POST",
                  headers: { "content-type": "application/octet-stream" },
                  body: "not allowed",
                })
              ).status,
            ).toBe(404)
            const url = `/attachment/${asset.id}/content?sessionID=${session.id}&directory=${encodeURIComponent(tmp.path)}`
            const full = await app.request(url)
            expect(full.status).toBe(200)
            expect(await full.text()).toBe("hello")
            const head = await app.request(url, { method: "HEAD" })
            expect(head.status).toBe(200)
            expect(await head.text()).toBe("")
            expect((await app.request(url, { headers: { range: "bytes=1-3" } })).status).toBe(206)
            expect(
              (
                await app.request(
                  `/attachment/${asset.id}/content?sessionID=${other.id}&directory=${encodeURIComponent(tmp.path)}`,
                )
              ).status,
            ).toBe(404)
            expect(
              (
                await app.request(
                  `/attachment/${asset.id}/content?sessionID=${session.id}&directory=${encodeURIComponent("/different-workspace")}`,
                )
              ).status,
            ).toBe(404)
            expect((await app.request(`/attachment/ast_invalid/content?sessionID=${session.id}`)).status).toBe(400)
          })
          yield* sessions.remove(session.id)
          yield* sessions.remove(other.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})

const asset = { mime: "video/mp4", sha256: "a".repeat(64) }
const bytes = Buffer.from("0123456789")
const request = (method: string, headers?: Record<string, string>) =>
  new Request("http://localhost/attachment/asset/content", { method, headers })

test("content and HEAD expose verified MIME, length and ETag", async () => {
  const full = attachmentContentResponse(request("GET"), asset, bytes)
  expect(full.status).toBe(200)
  expect(full.headers.get("content-type")).toBe("video/mp4")
  expect(full.headers.get("content-length")).toBe("10")
  expect(full.headers.get("x-content-type-options")).toBe("nosniff")
  expect(await full.text()).toBe("0123456789")
  const head = attachmentContentResponse(request("HEAD"), asset, bytes)
  expect(await head.text()).toBe("")
  expect(head.headers.get("content-length")).toBe("10")
  expect(attachmentContentResponse(request("GET", { "if-none-match": `"${asset.sha256}"` }), asset, bytes).status).toBe(
    304,
  )
})

test("video single ranges, suffixes and If-Range preserve HTTP semantics", async () => {
  for (const [range, expected, location] of [
    ["bytes=2-4", "234", "bytes 2-4/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-2", "89", "bytes 8-9/10"],
  ]) {
    const response = attachmentContentResponse(request("GET", { range: range! }), asset, bytes)
    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe(location)
    expect(await response.text()).toBe(expected)
  }
  expect(
    attachmentContentResponse(request("GET", { range: "bytes=0-1", "if-range": '"old"' }), asset, bytes).status,
  ).toBe(200)
  for (const range of [
    "bytes=12-",
    "bytes=5-3",
    "bytes=-0",
    "bytes=",
    "bytes=0-1,4-5",
    "bytes=999999999999999999999-",
  ]) {
    const response = attachmentContentResponse(request("GET", { range }), asset, bytes)
    expect(response.status).toBe(416)
    expect(response.headers.get("content-range")).toBe("bytes */10")
  }
})
