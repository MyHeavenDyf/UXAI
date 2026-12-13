import { expect, test } from "bun:test"
import { attachmentContentReader, attachmentUploader } from "./attachment-content"
import { createServer } from "node:http"
import { once } from "node:events"

test("uploads raw binary with workspace, session and server authorization", async () => {
  const id = `ast_${"b".repeat(64)}`
  const received: Buffer[] = []
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    if (request.method === "OPTIONS") {
      response
        .writeHead(204, {
          "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
        })
        .end()
      return
    }
    const url = new URL(request.url!, "http://localhost")
    expect(url.pathname).toBe("/attachment/upload")
    expect(url.searchParams.get("sessionID")).toBe("ses_upload")
    expect(url.searchParams.get("directory")).toBe("/中文 repo")
    expect(url.search).not.toContain("secret")
    expect(request.headers.authorization).toBe(`Basic ${btoa("user:secret")}`)
    for await (const chunk of request) received.push(Buffer.from(chunk))
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ assetID: id, url: `asset://${id}`, mime: "application/octet-stream", size: 3 }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing server address")
  try {
    const upload = attachmentUploader({
      baseURL: `http://127.0.0.1:${address.port}`,
      directory: "/中文 repo",
      username: "user",
      password: "secret",
    })
    expect(
      await upload(new Blob([new Uint8Array([0, 255, 7])]), "ses_upload", "application/octet-stream"),
    ).toMatchObject({ assetID: id, url: `asset://${id}`, size: 3 })
    expect(Buffer.concat(received)).toEqual(Buffer.from([0, 255, 7]))
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  }
})

test("reads bytes through session-authorized HTTP with existing server credentials", async () => {
  const assetID = `ast_${"a".repeat(64)}`
  const requests: URL[] = []
  // Node's server emits actual HTTP bytes; HappyDOM's Response must not be used by Bun.serve.
  const server = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    if (request.method === "OPTIONS") {
      response
        .writeHead(204, { "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "Authorization" })
        .end()
      return
    }
    const url = new URL(request.url!, "http://localhost")
    requests.push(url)
    if (request.headers.authorization !== `Basic ${btoa("user:secret")}`) {
      response.writeHead(401).end()
      return
    }
    if (url.searchParams.get("sessionID") !== "ses_allowed" && !url.pathname.includes("/history/row_history/")) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "Content-Type": "image/png", "Content-Length": "3" }).end(Buffer.from([0, 255, 7]))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing test server address")
  try {
    const read = attachmentContentReader({
      baseURL: `http://127.0.0.1:${address.port}`,
      directory: "/中文 repo",
      username: "user",
      password: "secret",
    })
    const blob = await read(
      { assetID, url: `asset://${assetID}`, sessionID: "ses_allowed" },
      new AbortController().signal,
    )
    expect(blob.type).toBe("image/png")
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0, 255, 7]))
    expect(requests[0]!.pathname).toBe(`/attachment/${assetID}/content`)
    expect(requests[0]!.searchParams.get("directory")).toBe("/中文 repo")
    expect(requests[0]!.search).not.toContain("secret")
    await expect(
      read({ assetID, url: `asset://${assetID}`, sessionID: "ses_denied" }, new AbortController().signal),
    ).rejects.toThrow("HTTP 404")
    await expect(
      read({ assetID, url: "asset://../../etc/passwd", sessionID: "ses_allowed" }, new AbortController().signal),
    ).rejects.toThrow("Invalid attachment")
    expect(requests).toHaveLength(2)
    const historical = await read(
      { assetID, url: `asset://${assetID}`, historyID: "row_history" },
      new AbortController().signal,
    )
    expect(new Uint8Array(await historical.arrayBuffer())).toEqual(new Uint8Array([0, 255, 7]))
    expect(requests[2]!.pathname).toBe(`/attachment/${assetID}/history/row_history/content`)
    expect(requests[2]!.searchParams.has("sessionID")).toBe(false)
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  }
})
