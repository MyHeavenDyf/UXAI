import { sniffAttachmentMime } from "../util/media"

const MAGIC_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/webp",
  "application/pdf",
  "application/zip",
  "audio/wav",
  "audio/mpeg",
  "video/mp4",
])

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
  const detected = sniffAttachmentMime(bytes, "")
  if (MAGIC_MIMES.has(mime) && detected !== mime) throw new Error("Attachment MIME mismatch")
  if (detected && mime !== "application/octet-stream" && detected !== mime) throw new Error("Attachment MIME mismatch")
  return detected || mime
}
