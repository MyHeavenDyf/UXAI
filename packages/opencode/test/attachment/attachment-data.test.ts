import { expect, test } from "bun:test"
import { decodeAttachmentDataURL } from "../../src/attachment/attachment-data"

test("decodes binary Data URLs and enforces limits before allocating bytes", () => {
  const pdf = Buffer.from("%PDF-1.7\n")
  expect(decodeAttachmentDataURL(`data:application/pdf;base64,${pdf.toString("base64")}`)).toEqual({
    mime: "application/pdf",
    bytes: pdf,
  })
  expect(() => decodeAttachmentDataURL(`data:application/pdf;base64,${pdf.toString("base64")}`, 1)).toThrow(
    "size limit",
  )
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,").bytes.length).toBe(0)
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,iVBORw0KGgo=").mime).toBe("image/png")
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,UklGRgAAAABXQVZF").mime).toBe("audio/wav")
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,SUQz").mime).toBe("audio/mpeg")
  expect(decodeAttachmentDataURL("data:application/octet-stream;base64,AAAAGGZ0eXA=").mime).toBe("video/mp4")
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
    "data:application/pdf;base64,AP8=",
    "data:image/gif;base64,/9j/4AA=",
    "data:audio/wav;base64,UklGRgAAAABXRUFF",
    "data:video/mp4;base64,UklGRgAAAABXQVZF",
  ]) {
    expect(() => decodeAttachmentDataURL(url)).toThrow()
  }
})
