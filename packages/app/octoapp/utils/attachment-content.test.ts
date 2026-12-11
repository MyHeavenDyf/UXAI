import { expect, test } from "bun:test"
import { attachmentContentReader } from "./attachment-content"
import { createServer } from "node:http"
import { once } from "node:events"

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
    if (url.searchParams.get("sessionID") !== "ses_allowed") {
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
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  }
})
