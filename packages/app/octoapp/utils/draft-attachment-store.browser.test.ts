import { expect, test } from "bun:test"
import { chromium } from "@playwright/test"
import { createServer } from "node:http"
import { once } from "node:events"

test("draft binary survives reload, supports Blob previews and uploads before explicit removal", async () => {
  const bundle = await Bun.build({
    entrypoints: [import.meta.dirname + "/draft-attachment-store.ts", import.meta.dirname + "/attachment-content.ts"],
    target: "browser",
  })
  if (!bundle.success) throw new Error("Draft attachment browser bundle failed")
  const storeOutput = bundle.outputs.find((output) => output.path.endsWith("draft-attachment-store.js"))
  const uploadOutput = bundle.outputs.find((output) => output.path.endsWith("attachment-content.js"))
  if (!storeOutput || !uploadOutput) throw new Error("Missing browser test module")
  const code = await storeOutput.text()
  const uploadCode = await uploadOutput.text()
  const received: Buffer[] = []
  const assetID = `ast_${"e".repeat(64)}`
  const server = createServer(async (request, response) => {
    if (request.method === "POST") {
      const url = new URL(request.url!, "http://localhost")
      expect(url.pathname).toBe("/attachment/upload")
      expect(url.searchParams.get("sessionID")).toBe("ses_browser")
      expect(url.searchParams.get("directory")).toBe("/browser workspace")
      for await (const chunk of request) received.push(Buffer.from(chunk))
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ assetID, url: `asset://${assetID}`, mime: "image/png", size: 3 }))
      return
    }
    if (request.url === "/upload.js") {
      response.setHeader("Content-Type", "text/javascript")
      response.end(uploadCode)
      return
    }
    response.setHeader("Content-Type", request.url === "/store.js" ? "text/javascript" : "text/html")
    response.end(request.url === "/store.js" ? code : "<!doctype html><title>Draft attachment test</title>")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No test address")
  try {
    const browser = await chromium.launch({ channel: "chrome", headless: true })
    try {
      const page = await browser.newPage()
      await page.goto(`http://127.0.0.1:${address.port}`)
      await page.evaluate(`(async () => {
        const { createDraftAttachmentStore } = await import('/store.js');
        await createDraftAttachmentStore().put('fixture', new Blob([new Uint8Array([0,255,7])], {type:'image/png'}));
      })()`)
      await page.reload()
      expect(
        await page.evaluate<{
          type: string
          bytes: number[]
          removed: boolean
          missing: boolean
          uploaded: string
          preview: number[]
        }>(`(async () => {
        const { createDraftAttachmentStore, draftAttachmentURL, readDraftAttachmentURL } = await import('/store.js');
        const store = createDraftAttachmentStore();
        const reference = JSON.parse(JSON.stringify({url:draftAttachmentURL('fixture')}));
        const blob = await readDraftAttachmentURL(reference.url);
        const result = {type:blob.type, bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))};
        const preview = URL.createObjectURL(blob);
        try { result.preview = Array.from(new Uint8Array(await (await fetch(preview)).arrayBuffer())); }
        finally { URL.revokeObjectURL(preview); }
        const { attachmentUploader } = await import('/upload.js');
        const upload = attachmentUploader({baseURL:location.origin, directory:'/browser workspace'});
        result.uploaded = (await upload(blob, 'ses_browser', blob.type)).url;
        await store.remove('fixture');
        result.removed = (await store.get('fixture')) === undefined;
        result.missing = await readDraftAttachmentURL(reference.url).then(() => false, error => error.message.includes('Select the file again'));
        return result;
      })()`),
      ).toEqual({
        type: "image/png",
        bytes: [0, 255, 7],
        removed: true,
        missing: true,
        preview: [0, 255, 7],
        uploaded: `asset://${assetID}`,
      })
      expect(Buffer.concat(received)).toEqual(Buffer.from([0, 255, 7]))
    } finally {
      await browser.close()
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  }
}, 30_000)
