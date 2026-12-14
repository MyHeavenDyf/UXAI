import { expect, test } from "bun:test"
import { chromium } from "@playwright/test"
import { createServer } from "node:http"
import { once } from "node:events"

test("draft binary survives reload, supports Blob previews and uploads before reference cleanup", async () => {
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
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII="
  const expected = Buffer.from(png, "base64")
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
        .end(JSON.stringify({ assetID, url: `asset://${assetID}`, mime: "image/png", size: expected.length }))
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
        const bytes = Uint8Array.from(atob('${png}'), value => value.charCodeAt(0));
        await createDraftAttachmentStore().put('fixture', new File([bytes], 'fixture.png', {type:'image/png'}));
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
          dimensions: number[]
        }>(`(async () => {
        const { createDraftAttachmentStore, draftAttachmentURL, readDraftAttachmentURL, removeDraftAttachmentURLs } = await import('/store.js');
        const store = createDraftAttachmentStore();
        const reference = JSON.parse(JSON.stringify({url:draftAttachmentURL('fixture')}));
        const blob = await readDraftAttachmentURL(reference.url);
        const result = {type:blob.type, bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))};
        const preview = URL.createObjectURL(blob);
        try {
          const image = new Image(); image.src = preview; await image.decode();
          result.dimensions = [image.naturalWidth, image.naturalHeight];
          result.preview = Array.from(new Uint8Array(await (await fetch(preview)).arrayBuffer()));
        }
        finally { URL.revokeObjectURL(preview); }
        const { attachmentUploader } = await import('/upload.js');
        const upload = attachmentUploader({baseURL:location.origin, directory:'/browser workspace'});
        result.uploaded = (await upload(blob, 'ses_browser', blob.type)).url;
        await removeDraftAttachmentURLs([reference.url, 'draft-attachment://../invalid', 'data:image/png;base64,AAAA']);
        result.removed = (await store.get('fixture')) === undefined;
        result.missing = await readDraftAttachmentURL(reference.url).then(() => false, error => error.message.includes('Select the file again'));
        return result;
      })()`),
      ).toEqual({
        type: "image/png",
        bytes: Array.from(expected),
        removed: true,
        missing: true,
        preview: Array.from(expected),
        dimensions: [1, 1],
        uploaded: `asset://${assetID}`,
      })
      expect(Buffer.concat(received)).toEqual(expected)
      const write = await page.evaluate<{ milliseconds: number; referenceBytes: number }>(`(async () => {
        const { createDraftAttachmentStore, draftAttachmentURL } = await import('/store.js');
        const start = performance.now();
        const file = new File([new Uint8Array(100 * 1024 * 1024).fill(23)], 'large.bin', {type:'application/octet-stream'});
        await createDraftAttachmentStore().put('large-fixture', file);
        return {milliseconds:performance.now()-start, referenceBytes:new TextEncoder().encode(JSON.stringify({url:draftAttachmentURL('large-fixture')})).length};
      })()`)
      await page.reload()
      const large = await page.evaluate<{
        size: number
        bytes: number
        valid: boolean
        removed: boolean
        milliseconds: number
      }>(`(async () => {
        const { createDraftAttachmentStore, draftAttachmentURL, readDraftAttachmentURL } = await import('/store.js');
        const start = performance.now();
        const blob = await readDraftAttachmentURL(draftAttachmentURL('large-fixture'));
        const reader = blob.stream().getReader();
        let bytes = 0, valid = true;
        while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.length; valid = valid && chunk.value.every(value => value === 23); }
        const store = createDraftAttachmentStore();
        await store.remove('large-fixture');
        return {size:blob.size, bytes, valid, removed:(await store.get('large-fixture')) === undefined, milliseconds:performance.now()-start};
      })()`)
      expect(large).toMatchObject({ size: 100 * 1024 * 1024, bytes: 100 * 1024 * 1024, valid: true, removed: true })
      expect(write.referenceBytes).toBeLessThan(128)
      console.log("DRAFT_BLOB_100MIB_BROWSER", JSON.stringify({ write, read: large, browser: browser.version() }))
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
