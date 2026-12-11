import { expect, test } from "bun:test"
import { decodeAttachmentDataURL } from "../../src/attachment/attachment-data"

test("decodes binary Data URLs and enforces limits before allocating bytes", () => {
  expect(decodeAttachmentDataURL("data:application/pdf;base64,AP8=")).toEqual({
    mime: "application/pdf",
    bytes: Buffer.from([0, 255]),
  })
  expect(() => decodeAttachmentDataURL("data:application/pdf;base64,AP8=", 1)).toThrow("size limit")
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,").bytes.length).toBe(0)
})

test("rejects malformed, noncanonical and mislabeled image input", () => {
  for (const url of [
    "file:///etc/passwd",
    "data:image/png;base64,!!!!",
    "data:image/png;base64,YQ",
    "data:text/plain;base64,YR==",
    "data:image/png;base64,YQ==",
    "data:image/jpeg;base64,YQ==",
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
  ]) {
    expect(() => decodeAttachmentDataURL(url)).toThrow()
  }
})
