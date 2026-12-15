import type { BoardCard, BoardDocument } from "./studio-board"

export type BoardThumbnailMedia = {
  id: string
  url: string
  remoteUrl?: string
  kind?: string
  thumbnailUrl?: string
  thumbnailStatus?: string
}

export type BoardThumbnail = {
  manual: boolean
  media?: BoardThumbnailMedia
  generationAt?: number
  generationID?: string
  mediaIndex?: number
}

type Generation = {
  status: string
  images: BoardThumbnailMedia[]
  createdAt?: number
  updatedAt?: number
  completedAt?: number
}

// Select from the current document, rather than messages that may belong to
// removed cards or hidden executions. Both the editor and list API use this rule.
export function selectBoardThumbnail(
  document: BoardDocument,
  generation: (id: string) => Generation | undefined,
): BoardThumbnail {
  function resolve(card: BoardCard, ref?: { generationID: string; mediaID: string }) {
    if (!ref) return
    if (card.uploadedImage) {
      if (ref.mediaID !== card.uploadedImage.id || ref.generationID) return
      return { media: { ...card.uploadedImage, kind: "image" }, generationAt: 0 }
    }
    if (
      ![
        card.mediaSource,
        card.initialMedia,
        ...card.taskLinks.filter((link) => link.visible).map((link) => ({ generationID: link.generationID })),
      ].some((source) => source?.generationID === ref.generationID)
    )
      return
    const result = generation(ref.generationID)
    if (result?.status !== "succeeded") return
    const mediaIndex = result.images.findIndex(
      (media) => media.id === ref.mediaID && (media.kind ?? "image") === card.kind,
    )
    const media = result.images[mediaIndex]
    if (!media?.url) return
    return {
      media: { ...media, kind: media.kind ?? "image" },
      generationAt: result.completedAt ?? result.updatedAt ?? result.createdAt ?? 0,
      generationID: ref.generationID,
      mediaIndex,
    }
  }
  const manual = document.canvasCover
  const card = manual && document.cards.find((card) => card.id === manual.cardID)
  const pinned = card && resolve(card, manual)
  if (pinned?.media.kind === "image") return { ...pinned, manual: true }
  const candidates = document.cards
    .flatMap((card) => {
      const chosen = [
        card.uploadedImage && { generationID: "", mediaID: card.uploadedImage.id },
        card.mediaSource,
        card.preview,
        card.cover,
        card.initialMedia,
      ].flatMap((ref) => {
        const selected = resolve(card, ref || undefined)
        return selected ? [selected] : []
      })[0]
      if (chosen) return [chosen]
      return card.taskLinks
        .filter((link) => link.visible)
        .flatMap((link) => {
          const media = generation(link.generationID)?.images.find((media) => (media.kind ?? "image") === card.kind)
          const selected = media && resolve(card, { generationID: link.generationID, mediaID: media.id })
          return selected ? [selected] : []
        })
        .sort((a, b) => b.generationAt - a.generationAt)
        .slice(0, 1)
    })
    .sort((a, b) => b.generationAt - a.generationAt)
  return { ...candidates[0], manual: false }
}
