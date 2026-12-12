import type { MessageV2 } from "../session/message-v2"
import { createAttachmentManager } from "./attachment"
import { attachmentHash } from "./attachment-store"
import { attachmentRoot } from "./attachment-path"
import { readLegacyAttachmentFile } from "./attachment-legacy-file"

export function attachmentEventNeedsIngest(type: string, data: unknown) {
  if (type !== "message.part.updated" || !data || typeof data !== "object" || !("part" in data)) return false
  const part = data.part as MessageV2.Part | undefined
  if (!part) return false
  const files =
    part.type === "file"
      ? [part]
      : part.type === "tool" && part.state.status === "completed"
        ? (part.state.attachments ?? [])
        : []
  return files.some((file) => !!file.assetID || file.url?.startsWith("data:") || file.url?.startsWith("asset://"))
}

export async function ingestAttachmentEvent<T>(type: string, data: T): Promise<T> {
  if (type !== "message.part.updated") return data
  const event = data as { part: MessageV2.Part }
  const manager = createAttachmentManager({ root: attachmentRoot() })
  if (event.part.type === "file") return { ...data, part: await ingestFilePart(manager, event.part) }
  if (event.part.type !== "tool" || event.part.state.status !== "completed" || !event.part.state.attachments?.length)
    return data
  return {
    ...data,
    part: {
      ...event.part,
      state: {
        ...event.part.state,
        attachments: await Promise.all(
          event.part.state.attachments.map((part) =>
            ingestFilePart(manager, { ...part, sessionID: event.part.sessionID }),
          ),
        ),
      },
    },
  }
}

/** Prepare a new file without mutating the caller or storing binary data in the Part. */
export async function ingestFilePart(
  manager: ReturnType<typeof createAttachmentManager>,
  part: MessageV2.FilePart,
  options?: { localFiles: boolean },
) {
  if (options?.localFiles && part.url.startsWith("file:") && part.mime !== "text/plain") {
    const asset = await manager.ingestBytes(await readLegacyAttachmentFile(part.url, manager.maxBytes), part.mime)
    manager.grant(asset.id, part.sessionID)
    return { ...part, assetID: asset.id, url: `asset://${asset.id}` }
  }
  if (!part.url.startsWith("data:")) {
    if (part.assetID || part.url.startsWith("asset://")) {
      const id = part.assetID ?? part.url.slice("asset://".length)
      attachmentHash(id)
      if (part.url !== `asset://${id}`) throw new Error("Attachment reference mismatch")
      const content = await manager.read({ assetID: id, sessionID: part.sessionID })
      if (content.asset.mime !== part.mime.toLowerCase()) throw new Error("Attachment MIME mismatch")
      return { ...part, assetID: id, mime: content.asset.mime }
    }
    return part
  }
  const asset = await manager.ingest(part.url)
  if (asset.mime !== part.mime.toLowerCase()) throw new Error("Attachment MIME mismatch")
  manager.grant(asset.id, part.sessionID)
  return { ...part, assetID: asset.id, url: `asset://${asset.id}` }
}

/** Resolve only for the model request. This copy must never be written back to storage. */
export async function resolveModelFilePart(
  manager: ReturnType<typeof createAttachmentManager>,
  part: MessageV2.FilePart,
) {
  if (!part.assetID && !part.url.startsWith("asset://")) return part
  const assetID = part.assetID ?? part.url.slice("asset://".length)
  if (part.url !== `asset://${assetID}`) throw new Error("Attachment reference mismatch")
  const result = await manager.read({ assetID, sessionID: part.sessionID })
  return { ...part, mime: result.asset.mime, url: `data:${result.asset.mime};base64,${result.bytes.toString("base64")}` }
}
