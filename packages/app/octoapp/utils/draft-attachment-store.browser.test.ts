import { expect, test } from "bun:test"
import { chromium } from "@playwright/test"
import { createServer } from "node:http"
import { once } from "node:events"

test("draft binary survives a page reload and is explicitly removable in real IndexedDB", async () => {
  const bundle = await Bun.build({
    entrypoints: [import.meta.dirname + "/draft-attachment-store.ts"],
    target: "browser",
  })
  if (!bundle.success) throw new Error("Draft attachment browser bundle failed")
  const code = await bundle.outputs[0]!.text()
  const server = createServer((request, response) => {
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
        await page.evaluate<{ type: string; bytes: number[]; removed: boolean; missing: boolean }>(`(async () => {
        const { createDraftAttachmentStore, draftAttachmentURL, readDraftAttachmentURL } = await import('/store.js');
        const store = createDraftAttachmentStore();
        const reference = JSON.parse(JSON.stringify({url:draftAttachmentURL('fixture')}));
        const blob = await readDraftAttachmentURL(reference.url);
        const result = {type:blob.type, bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))};
        await store.remove('fixture');
        result.removed = (await store.get('fixture')) === undefined;
        result.missing = await readDraftAttachmentURL(reference.url).then(() => false, error => error.message.includes('Select the file again'));
        return result;
      })()`),
      ).toEqual({ type: "image/png", bytes: [0, 255, 7], removed: true, missing: true })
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
