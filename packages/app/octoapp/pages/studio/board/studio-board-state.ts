import { supportsStyleTemplate } from "@opencode-ai/core/studio-style-template"
import { boardTemplateReferenceNames, changeBoardTemplate } from "@opencode-ai/core/studio-board-template"
import {
  BoardDocument,
  BOARD_MIN_ZOOM,
  BOARD_MAX_ZOOM,
  boardEdgeError,
  boardEdgeRole,
  boardDraftReferences,
  boardFrameSourceCount,
  boardReferenceActive,
  type BoardCard,
  type BoardReference,
  type BoardSettings,
} from "@opencode-ai/core/studio-board"
import type { StudioGenerationResult, StudioImage } from "../types"
import { isStyleModelAvailable, styleModelRequiresSeedreamPermission } from "../data"
import { isStudioCustomSizeValid, studioGenerationModelUnavailableMessage } from "../studio-shared"
export { boardEdgeError, emptyBoard, newBoardCard } from "@opencode-ai/core/studio-board"
export type {
  BoardCard,
  BoardDocument,
  BoardEdge,
  BoardReference,
  BoardSettings,
  BoardSnapshot,
} from "@opencode-ai/core/studio-board"
export type BoardResults = Record<string, StudioGenerationResult>

// Keep older documents with longer titles readable until the user renames the card.
export const BOARD_CARD_TITLE_LIMIT = 100

export function boardCardSize(width?: number, height?: number) {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return { width: 300, height: 300 }
  return width >= height
    ? { width: (width / height) * 300, height: 300 }
    : { width: 300, height: (height / width) * 300 }
}

export function boardNextCardPosition(
  source: { x: number; y: number; width: number },
  obstacles: { x: number; y: number; width: number; height: number }[],
  size = { width: 300, height: 300 },
) {
  return {
    x: obstacles
      .filter((rect) => source.y + size.height + 24 >= rect.y && source.y <= rect.y + rect.height + 24)
      .sort((a, b) => a.x - b.x)
      .reduce(
        (x, rect) => (x + size.width + 40 < rect.x || x > rect.x + rect.width + 40 ? x : rect.x + rect.width + 120),
        source.x + source.width + 120,
      ),
    y: source.y,
  }
}

export function boardDocumentSnapshot(document: unknown) {
  return BoardDocument.parse(document)
}

export function boardDocumentJSON(document: BoardDocument) {
  return JSON.stringify(boardDocumentSnapshot(document))
}

export function normalizeBoardSettings(settings: BoardSettings) {
  if (!settings.isCustom || isStudioCustomSizeValid(settings.styleModel, settings.width, settings.height))
    return settings
  return { ...settings, isCustom: false, width: undefined, height: undefined }
}

export function normalizeBoardDraft(document: BoardDocument): BoardDocument {
  const normalized = document.cards.reduce((current, card) => card.draft.styleTemplate && !supportsStyleTemplate(card.draft.settings.styleModel) ? changeBoardTemplate(current, card.id, [], undefined, card.draft.settings.styleModel) : current, document)
  return {
    ...normalized,
    cards: normalized.cards.map((card) =>
      card.kind === "image"
        ? { ...card, draft: { ...card.draft, settings: normalizeBoardSettings(card.draft.settings) } }
        : card,
    ),
  }
}

export function boardCanGenerate(card: BoardCard, permission: { status: string; seedream: boolean; video: boolean }) {
  if (card.uploadedImage || card.mediaSource) return false
  if (permission.status !== "ready") return false
  if (card.kind === "video") return permission.video
  if (!isStyleModelAvailable(card.draft.settings.styleModel)) return false
  return !styleModelRequiresSeedreamPermission(card.draft.settings.styleModel) || permission.seedream
}

export function boardBusy(result?: StudioGenerationResult) {
  return !!result && ["creating", "queued", "running", "abnormal"].includes(result.status)
}
export function boardFailed(result?: StudioGenerationResult) {
  return result?.status === "failed" || result?.status === "create_failed"
}
export function boardRebootable(result?: StudioGenerationResult) {
  return (
    result?.status === "failed" &&
    result.provider === "internel" &&
    !!result.taskId &&
    !studioGenerationModelUnavailableMessage(result)
  )
}
export function boardMedia(
  card: BoardCard,
  results: BoardResults,
): { generationID: string; mediaID: string; media: StudioImage }[] {
  if (card.uploadedImage) return [{ generationID: "", mediaID: card.uploadedImage.id, media: card.uploadedImage }]
  if (card.mediaSource) {
    const media = results[card.mediaSource.generationID]?.images.find((image) => image.id === card.mediaSource?.mediaID)
    return media ? [{ generationID: card.mediaSource.generationID, mediaID: media.id, media }] : []
  }
  const initial =
    card.initialMedia &&
    results[card.initialMedia.generationID]?.images.find((image) => image.id === card.initialMedia?.mediaID)
  return [
    ...(initial && card.initialMedia
      ? [{ generationID: card.initialMedia.generationID, mediaID: initial.id, media: initial }]
      : []),
    ...card.taskLinks
      .filter((link) => link.visible)
      .flatMap((link) => {
        const result = results[link.generationID]
        if (result?.status !== "succeeded") return []
        return result.images
          .filter((media) => (media.kind ?? "image") === card.kind)
          .map((media) => ({
            generationID: link.generationID,
            mediaID: media.id,
            media,
          }))
      }),
  ]
}
export function boardCover(card: BoardCard, results: BoardResults): StudioImage | undefined {
  if (card.uploadedImage) return card.uploadedImage
  if (card.mediaSource) return boardMedia(card, results)[0]?.media
  const cover = card.cover ?? card.initialMedia
  return boardMedia(card, results).find(
    (item) => item.generationID === cover?.generationID && item.mediaID === cover.mediaID,
  )?.media
}
export function boardDisplayedMedia(card: BoardCard, results: BoardResults) {
  return (
    boardMedia(card, results).find(
      (item) => item.generationID === card.preview?.generationID && item.mediaID === card.preview.mediaID,
    )?.media ?? boardCover(card, results)
  )
}
export function boardReferences(document: BoardDocument, targetID: string, results: BoardResults): BoardReference[] {
  const references = boardDraftReferences(document, targetID, (source) => {
    const image = source && boardDisplayedMedia(source, results)
    return image?.remoteUrl ?? image?.url
  })
  const card = document.cards.find((card) => card.id === targetID)
  return card?.kind === "image" ? boardTemplateReferenceNames(card.draft, references) : references
}
export function boardReferencesPending(document: BoardDocument, card: BoardCard, results: BoardResults) {
  return document.draftEdges.some((edge) => {
    if (
      edge.targetID !== card.id ||
      edge.purpose === "derivation" ||
      !boardReferenceActive(card.kind, card.draft.settings, boardEdgeRole(card.kind, card.draft.settings, edge))
    ) return false
    const source = document.cards.find((source) => source.id === edge.sourceID)
    return !source || (!edge.reference && !boardDisplayedMedia(source, results))
  })
}
export function boardConnectionRole(document: BoardDocument, id: string): "reference" | "firstFrame" | "lastFrame" {
  const target = document.cards.find((card) => card.id === id)
  if (target?.kind !== "video" || target.draft.settings.videoInputMode === "multi-reference") return "reference"
  // First-last-frame video: fill the first free slot so a second upstream connection lands
  // on the last frame instead of colliding with the already occupied first frame.
  return boardFrameSourceCount(document, id, "firstFrame") ? "lastFrame" : "firstFrame"
}

export function boardVideoInputReady(card: BoardCard, references: BoardReference[]) {
  if (card.kind !== "video") return !!card.draft.styleTemplate || !!card.draft.prompt.trim()
  const multi = card.draft.settings.videoInputMode === "multi-reference"
  // First-last-frame mode forbids a last frame without a first frame, matching conversation rules.
  if (
    !multi &&
    references.some((ref) => ref.role === "lastFrame") &&
    !references.some((ref) => ref.role === "firstFrame")
  )
    return false
  // A video may send without a prompt when it has usable references / frames.
  return !!card.draft.prompt.trim() || references.length > 0
}

export function boardConnectionError(
  document: BoardDocument,
  results: BoardResults,
  sourceID: string,
  targetID: string,
  role = "reference",
) {
  const error = boardEdgeError(document, sourceID, targetID, role)
  if (error) return error
  const target = document.cards.find((card) => card.id === targetID)!
  if (!boardReferenceActive(target.kind, target.draft.settings, role)) return "引用类型与当前视频输入模式不匹配"
  if (boardBusy(results[target.currentGenerationID ?? ""])) return "请等待目标任务结束后修改引用"
}

export function boardWheelZoom(zoom: number, deltaY: number, deltaMode: number, height: number) {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? height : 1)
  return Math.max(
    BOARD_MIN_ZOOM,
    Math.min(BOARD_MAX_ZOOM, zoom * Math.exp(-Math.max(-60, Math.min(60, pixels)) * 0.012)),
  )
}
