import { expect, test } from "bun:test"
import {
  attachmentContentResponse,
  attachmentUploadResponse,
  readAttachmentBody,
} from "../../src/server/routes/instance/attachment-response"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { WithInstance } from "../../src/project/with-instance"
import { createAttachmentManager } from "../../src/attachment/attachment"
import { attachmentRoot } from "../../src/attachment/attachment-path"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"
import { Database, eq } from "../../src/storage/db"
import { StudioHistoryTable } from "../../src/studio/studio-history.sql"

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
          // Persisted history after its session was deleted (history deliberately has no session FK).
          Database.use((db) =>
            db
              .insert(StudioHistoryTable)
              .values({
                id: session.id,
                session_id: "ses_deleted_fixture",
                directory: tmp.path,
                generation_id: session.id,
                media_index: 0,
                kind: "image",
                url: "https://example.com/original",
                thumbnail_asset_id: asset.id,
                created_at: 1,
              })
              .run(),
          )
          yield* Effect.promise(async () => {
            const effect = HttpRouter.toWebHandler(
              ExperimentalHttpApiServer.routes.pipe(
                Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
              ),
              { disableLogger: true },
            )
            try {
              for (const app of [
                Server.Default().app,
                {
                  request: (url: string, init?: RequestInit) =>
                    effect.handler(
                      new Request(new URL(url, "http://localhost"), init),
                      ExperimentalHttpApiServer.context,
                    ),
                },
              ]) {
                const historyURL = `/attachment/${asset.id}/history/${session.id}/content?directory=${encodeURIComponent(tmp.path)}`
                const historical = await app.request(historyURL)
                expect(historical.status).toBe(200)
                expect(await historical.text()).toBe("hello")
                expect((await app.request(historyURL, { method: "HEAD" })).headers.get("Content-Length")).toBe("5")
                const range = await app.request(historyURL, { headers: { range: "bytes=1-3" } })
                expect(range.status).toBe(206)
                expect(await range.text()).toBe("ell")
                expect(
                  (await app.request(historyURL, { headers: { "if-none-match": historical.headers.get("etag")! } }))
                    .status,
                ).toBe(304)
                expect(
                  (await app.request(historyURL.replace(`/history/${session.id}/`, "/history/unknown/"))).status,
                ).toBe(404)
                const upload = `/attachment/upload?sessionID=${session.id}&mime=application%2Foctet-stream&directory=${encodeURIComponent(tmp.path)}`
                expect(
                  (
                    await app.request(upload, {
                      method: "POST",
                      headers: {
                        "content-type": "application/octet-stream",
                        "content-length": String(100 * 1024 * 1024 + 1),
                      },
                      body: "small body claiming an excessive length",
                    })
                  ).status,
                ).toBe(413)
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
                const originalRoot = process.env.OCTO_ATTACHMENT_DIR
                await Bun.write(`${tmp.path}/blocked-attachment-store`, "This is a file, not a storage directory")
                process.env.OCTO_ATTACHMENT_DIR = `${tmp.path}/blocked-attachment-store`
                try {
                  expect(
                    (
                      await app.request(upload, {
                        method: "POST",
                        headers: { "content-type": "application/octet-stream" },
                        body: "valid input with unavailable storage",
                      })
                    ).status,
                  ).toBe(500)
                } finally {
                  if (originalRoot === undefined) delete process.env.OCTO_ATTACHMENT_DIR
                  else process.env.OCTO_ATTACHMENT_DIR = originalRoot
                }
              }
            } finally {
              await effect.dispose()
            }
          })
          Database.use((db) => db.delete(StudioHistoryTable).where(eq(StudioHistoryTable.id, session.id)).run())
          yield* sessions.remove(session.id)
          yield* sessions.remove(other.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})

test("upload byte limit stops chunked and dishonest bodies and cancels the source", async () => {
  for (const declared of [undefined, "1"]) {
    let cancelled = false
    let pulled = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++
          controller.enqueue(new Uint8Array(4))
        },
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )
    const request = new Request("http://localhost/upload", {
      method: "POST",
      body,
      headers: declared ? { "content-length": declared } : {},
    })
    await expect(readAttachmentBody(request, 5)).rejects.toMatchObject({ status: 413 })
    expect(pulled).toBe(2)
    expect(cancelled).toBe(true)
    expect(body.locked).toBe(false)
  }
  let pulled = false
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        pulled = true
      },
    },
    { highWaterMark: 0 },
  )
  await expect(
    readAttachmentBody(
      new Request("http://localhost/upload", {
        method: "POST",
        body,
        headers: { "content-length": "6" },
      }),
      5,
    ),
  ).rejects.toMatchObject({ status: 413 })
  expect(pulled).toBe(false)
})

test("upload body accepts exact bounds and rejects length mismatch, stream failure and abort", async () => {
  expect(
    await readAttachmentBody(
      new Request("http://localhost/upload", {
        method: "POST",
        body: "hello",
        headers: { "content-length": "5" },
      }),
      5,
    ),
  ).toEqual(Buffer.from("hello"))
  await expect(
    readAttachmentBody(
      new Request("http://localhost/upload", {
        method: "POST",
        body: "hello",
        headers: { "content-length": "3" },
      }),
      5,
    ),
  ).rejects.toMatchObject({ status: 400 })
  await expect(
    readAttachmentBody(
      new Request("http://localhost/upload", {
        method: "POST",
        body: "hello",
        headers: { "content-length": "invalid" },
      }),
      5,
    ),
  ).rejects.toMatchObject({ status: 400 })
  await expect(
    readAttachmentBody(
      new Request("http://localhost/upload", {
        method: "POST",
        body: new ReadableStream({
          start(controller) {
            controller.error(new Error("network lost"))
          },
        }),
      }),
      5,
    ),
  ).rejects.toThrow("network lost")
  const abort = new AbortController()
  let cancelled = false
  const reading = readAttachmentBody(
    new Request("http://localhost/upload", {
      method: "POST",
      signal: abort.signal,
      body: new ReadableStream({
        cancel() {
          cancelled = true
        },
      }),
    }),
    5,
  )
  abort.abort()
  await expect(reading).rejects.toMatchObject({ status: 400 })
  expect(cancelled).toBe(true)
})

test("HTTP upload streams into the asset store and rejects a dishonest length", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const body = new ReadableStream<Uint8Array>(
            {
              start(controller) {
                controller.enqueue(Buffer.from([0, 1]))
                controller.enqueue(Buffer.from([255, 2]))
                controller.close()
              },
            },
            { highWaterMark: 0 },
          )
          const request = new Request("http://localhost/upload", {
            method: "POST",
            headers: { "content-length": "4" },
            body,
          })
          const response = yield* Effect.promise(() =>
            attachmentUploadResponse(request, session.id, "application/octet-stream"),
          )
          expect(response.status).toBe(200)
          const result = (yield* Effect.promise(() => response.json())) as { assetID: string; size: number }
          expect(result.size).toBe(4)
          const manager = createAttachmentManager({ root: attachmentRoot() })
          const content = yield* Effect.promise(async () =>
            new Uint8Array(
              await new Response(
                (await manager.openRead({ assetID: result.assetID, sessionID: session.id })).content.stream(),
              ).arrayBuffer(),
            ),
          )
          expect(content).toEqual(new Uint8Array([0, 1, 255, 2]))

          const mismatch = yield* Effect.promise(() =>
            attachmentUploadResponse(
              new Request("http://localhost/upload", {
                method: "POST",
                headers: { "content-length": "3" },
                body: "four",
              }),
              session.id,
              "application/octet-stream",
            ),
          )
          expect(mismatch.status).toBe(400)
          yield* sessions.remove(session.id)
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
