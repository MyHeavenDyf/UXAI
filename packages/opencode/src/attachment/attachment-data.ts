/** Strict legacy input decoder; Buffer.from alone silently accepts corrupt base64. */
export function decodeAttachmentDataURL(url: string, maxBytes = 100 * 1024 * 1024) {
  const match = /^data:([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(
    url,
  )
  if (!match) throw new Error("Invalid attachment Data URL")
  const encoded = match[2]!
  if (encoded.length % 4 !== 0) throw new Error("Invalid attachment base64 padding")
  if ((encoded.length / 4) * 3 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0) > maxBytes) {
    throw new Error("Attachment exceeds size limit")
  }
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.toString("base64") !== encoded) throw new Error("Invalid attachment base64 content")
  const mime = validateAttachmentBytes(bytes, match[1]!)
  return { bytes, mime }
}

export function validateAttachmentBytes(bytes: Uint8Array, value: string) {
  const mime = value.toLowerCase()
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime)) throw new Error("Invalid attachment MIME")
  if (
    mime === "image/png" &&
    bytes.length &&
    !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    throw new Error("Attachment MIME mismatch")
  }
  if (mime === "image/jpeg" && bytes.length && !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) {
    throw new Error("Attachment MIME mismatch")
  }
  return mime
}
