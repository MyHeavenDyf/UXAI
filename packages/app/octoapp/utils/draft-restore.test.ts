import { expect, test } from "bun:test"
import { restoreDraftParts } from "./draft-restore"

const image = { id: "img-1", filename: "photo.png", mime: "image/png", path: "/tmp/photo.png" }
const file = { id: "file-1", filename: "report.pdf", mime: "application/pdf", path: "/tmp/report.pdf" }

test("T46: a server draft with only attachments restores them without text or doc", () => {
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "",
    serverAttachments: [image, file],
    fromText: () => undefined,
  })
  expect(restored.text).toBe("")
  expect(restored.doc).toBeUndefined()
  expect(restored.attachments).toEqual([image, file])
})

test("T46: local pending content still wins over the server copy", () => {
  const restored = restoreDraftParts({
    useLocal: true,
    local: { doc: { type: "doc" }, text: "local text", attachments: [image] },
    serverDoc: { type: "doc" },
    serverText: "server text",
    serverAttachments: [file],
    fromText: () => undefined,
  })
  expect(restored.text).toBe("local text")
  expect(restored.attachments).toEqual([image])
})

test("T46: a text-only server draft still derives the doc and restores attachments", () => {
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "hello",
    serverAttachments: [image],
    fromText: (value) => ({ type: "doc", value }),
  })
  expect(restored.text).toBe("hello")
  expect(restored.doc).toEqual({ type: "doc", value: "hello" })
  expect(restored.attachments).toEqual([image])
})

test("T46: multiple attachments are restored without loss", () => {
  const attachments = [image, file, { ...image, id: "img-2" }]
  const restored = restoreDraftParts({
    useLocal: false,
    serverText: "",
    serverAttachments: attachments,
    fromText: () => undefined,
  })
  expect(restored.attachments.map((a) => a.id)).toEqual(["img-1", "file-1", "img-2"])
})
