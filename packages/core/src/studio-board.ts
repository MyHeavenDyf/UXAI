import { StudioTemplateUsage, styleTemplateError, supportsStyleTemplate, templateFixedImages } from "./studio-style-template"
import z from "zod"
import { StudioOutpaintMetrics, STUDIO_OUTPAINT_RATIOS, studioOutpaintMetricsError } from "./studio-outpaint"
import { isStudioCustomSizeValid } from "./studio-image-size"
import { defaultStudioStyleModel, studioModelUnavailableMessage, studioStyleModelIdentity } from "./studio/model-availability"

const point = z.object({ x: z.number().finite(), y: z.number().finite() })
export const BOARD_TITLE_LIMIT = 200
export const BoardSettings = z.object({
  styleModel: z
    .string()
    .min(1)
    .default(() => defaultStudioStyleModel()),
  aspectRatio: z.enum(["1:1", "2:3", "3:4", "9:16", "3:2", "4:3", "16:9", "21:9"]).default("1:1"),
  count: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(1),
  isCustom: z.boolean().default(false),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  videoMode: z.enum(["text", "first_last_frame"]).default("text"),
  videoInputMode: z.enum(["first-last-frame", "multi-reference"]).optional(),
  duration: z
    .string()
    .regex(/^(?:[4-9]|1[0-5])$/)
    .default("5"),
  quality: z.enum(["480", "720", "1080", "4k"]).default("720"),
  generateAudio: z.boolean().optional(),
})
export const BoardReference = z.object({
  sourceID: z.string(),
  generationID: z.string(),
  mediaID: z.string(),
  title: z.string(),
  image: z.string().min(1),
  role: z.enum(["reference", "firstFrame", "lastFrame"]).default("reference"),
})
export const BoardMention = BoardReference.pick({ sourceID: true, generationID: true, mediaID: true }).extend({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
})
export type BoardMention = z.infer<typeof BoardMention>
export const BoardUpscale = z.object({
  capability: z.literal("image.upscale"),
  mode: z.enum(["restoration_8k", "restoration", "super_resolution"]),
  source: BoardReference,
  sourceImage: z.string().min(1),
})
export const BoardImageOperation = z.discriminatedUnion("capability", [
  BoardUpscale,
  StudioOutpaintMetrics.extend({
    capability: z.literal("image.outpaint"),
    source: BoardReference,
    sourceImage: z.string().min(1),
    ratio: z.enum(STUDIO_OUTPAINT_RATIOS).optional(),
  }),
  z.object({
    capability: z.literal("image.cutout"),
    source: BoardReference,
    sourceImage: z.string().min(1),
  }),
  z.object({
    capability: z.literal("image.inpaint"),
    source: BoardReference,
    sourceImage: z.string().min(1),
    compositeImage: z.string().min(1),
    generateMode: z.enum(["qwen_image_edit", "erase"]),
    hasDrawing: z.boolean(),
    brushSize: z.number().int().min(10).max(126),
  }),
])
export function boardImageOperationName(capability: z.infer<typeof BoardImageOperation>["capability"]) {
  return capability === "image.upscale"
    ? "变清晰"
    : capability === "image.cutout"
      ? "抠图"
      : capability === "image.outpaint"
        ? "扩图"
        : "智能重绘"
}
export const BOARD_UPSCALE_PROMPT = "将当前图片变清晰，提升分辨率和细节"
export const BOARD_CUTOUT_PROMPT = "对当前图片进行抠图，移除背景并保留主体"
export const BoardStyleTemplate = StudioTemplateUsage.extend({
  mentions: z.object({ custom: z.array(BoardMention).optional(), mainPrompt: z.array(BoardMention).optional(), extraPrompt: z.array(BoardMention).optional() }).optional(),
})
export const BoardSnapshot = z.object({
  styleTemplate: BoardStyleTemplate.optional(),
  prompt: z.string(),
  settings: BoardSettings,
  references: z.array(BoardReference),
  operation: BoardImageOperation.optional(),
})
export const BoardTaskLink = z.object({
  generationID: z.string(),
  submissionID: z.string(),
  visible: z.boolean(),
  snapshot: BoardSnapshot,
})
export const BoardSubmission = z.object({
  cardID: z.string().min(1),
  submissionID: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  snapshot: BoardSnapshot,
  replacedGenerationID: z.string().optional(),
})
export type BoardSubmission = z.infer<typeof BoardSubmission>
export const BoardMediaRef = z.object({ generationID: z.string(), mediaID: z.string() })
export const BoardAsset = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string().min(1),
  role: z.enum(["reference", "firstFrame", "lastFrame"]),
})
export const BOARD_UPLOAD_LIMIT = 10
export const BOARD_CARD_LIMIT = 500
export const BOARD_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const BoardUploadedImage = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
export const BoardDraft = z.object({
  styleTemplate: BoardStyleTemplate.optional(),
  prompt: z.string().max(20000),
  mentions: z.array(BoardMention).optional(),
  settings: BoardSettings,
  assets: z.array(BoardAsset).max(10).default([]),
  // Only explicit references are submitted; the card's own media is never auto-referenced.
  references: z.array(BoardReference).max(10).optional(),
})
// Position is optional for older clients importing into an already saved blank card.
export const BoardImport = z.object({
  styleTemplate: StudioTemplateUsage.optional(),
  revision: z.number().int().nonnegative(),
  cardID: z.string().min(1),
  submissionID: z.string().min(1),
  generationID: z.string().min(1),
  mediaID: z.string().min(1),
  position: point.optional(),
  assets: z.array(BoardAsset).max(10).default([]),
})
export function boardImageUploadError(files: readonly { type: string; size: number }[], cardCount: number) {
  if (files.length > BOARD_UPLOAD_LIMIT) return "一次最多上传 10 张图片"
  if (files.length + cardCount > BOARD_CARD_LIMIT) return "画布最多支持 500 张卡片"
  if (
    files.some(
      (file) =>
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size <= 0 ||
        file.size > BOARD_IMAGE_MAX_BYTES,
    )
  )
    return "请选择 10MB 以内的 PNG、JPG 或 WebP 图片"
}
export const BoardCard = z.object({
  id: z.string().min(1),
  kind: z.enum(["image", "video"]),
  title: z.string().max(BOARD_TITLE_LIMIT),
  position: point,
  uploadedImage: BoardUploadedImage.optional(),
  mediaSource: BoardReference.optional(),
  initialMedia: BoardReference.optional(),
  // Read/write compatibility: never discard unsent drafts from the old material composer.
  continuation: BoardDraft.optional(),
  operation: BoardImageOperation.optional(),
  regeneration: z
    .object({
      sourceID: z.string().min(1),
      generationID: z.string().min(1),
      snapshot: BoardSnapshot,
    })
    .optional(),
  draft: BoardDraft,
  taskLinks: z.array(BoardTaskLink).max(2000),
  cover: BoardMediaRef.optional(),
  preview: BoardMediaRef.optional(),
  currentGenerationID: z.string().optional(),
})
export const BoardEdge = z.object({
  id: z.string(),
  sourceID: z.string(),
  targetID: z.string(),
  role: z.enum(["reference", "firstFrame", "lastFrame"]).default("reference"),
  purpose: z.literal("derivation").optional(),
  reference: BoardReference.optional(),
})
export const BOARD_MIN_ZOOM = 0.02
export const BOARD_MAX_ZOOM = 30
export const BoardGroup = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(BOARD_TITLE_LIMIT),
  cardIDs: z.array(z.string()).max(BOARD_CARD_LIMIT),
  bounds: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }).optional(),
})
export const BoardDocument = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).transform(() => 2 as const),
  viewport: z.object({ ...point.shape, zoom: z.number().min(BOARD_MIN_ZOOM).max(BOARD_MAX_ZOOM) }),
  cards: z.array(BoardCard).max(BOARD_CARD_LIMIT),
  draftEdges: z.array(BoardEdge).max(2000),
  removedCardIDs: z.array(z.string()).max(30000).default([]),
  groups: z.array(BoardGroup).max(BOARD_CARD_LIMIT).default([]),
  canvasCover: BoardMediaRef.extend({ cardID: z.string() }).optional(),
  archivedCards: z
    .array(z.object({ token: z.string().uuid(), card: BoardCard }))
    .max(15000)
    .default([]),
  restoreRequests: z
    .array(z.object({ cardID: z.string(), token: z.string().uuid() }))
    .max(BOARD_CARD_LIMIT)
    .default([]),
})
export type BoardDocument = z.infer<typeof BoardDocument>
export type BoardCard = z.infer<typeof BoardCard>
export type BoardDraft = z.infer<typeof BoardDraft>
export type BoardEdge = z.infer<typeof BoardEdge>
export type BoardReference = z.infer<typeof BoardReference>
export type BoardSnapshot = z.infer<typeof BoardSnapshot>
export type BoardTaskLink = z.infer<typeof BoardTaskLink>
export type BoardSettings = z.infer<typeof BoardSettings>

export function emptyBoard(): BoardDocument {
  return {
    schemaVersion: 2,
    viewport: { x: 0, y: 0, zoom: 1 },
    cards: [],
    draftEdges: [],
    removedCardIDs: [],
    groups: [],
    archivedCards: [],
    restoreRequests: [],
  }
}

export function recoverBoardDraft(remote: BoardDocument, local: BoardDocument): BoardDocument {
  const cards = remote.cards
    .map((card) => {
      const draft = local.cards.find((item) => item.id === card.id && item.kind === card.kind)
      return draft
        ? {
            ...card,
            draft: draft.draft,
            continuation: draft.continuation ?? card.continuation,
            position: draft.position,
            title: draft.title,
            cover: draft.cover ?? card.cover,
            preview: draft.preview ?? card.preview,
          }
        : card
    })
    .concat(
      local.cards.filter(
        (card) =>
          !remote.cards.some((item) => item.id === card.id) &&
          !remote.removedCardIDs.includes(card.id) &&
          !card.taskLinks.length,
      ),
    )
  const previousEdges = remote.draftEdges
  const document: BoardDocument = {
    ...remote,
    cards,
    viewport: local.viewport,
    draftEdges: [],
    groups: local.groups.map((group) => ({ ...group, cardIDs: group.cardIDs.filter((id) => cards.some((card) => card.id === id)) })),
    canvasCover:
      local.canvasCover && cards.some((card) => card.id === local.canvasCover?.cardID)
        ? local.canvasCover
        : remote.canvasCover,
  }
  const candidates = [
    ...local.draftEdges,
    ...remote.draftEdges.filter((edge) => !local.cards.some((card) => card.id === edge.targetID)),
  ].toSorted((a, b) => Number(previousEdges.some((edge) => boardEdgeIdentity(edge) === boardEdgeIdentity(b))) -
    Number(previousEdges.some((edge) => boardEdgeIdentity(edge) === boardEdgeIdentity(a))))
  candidates.forEach((edge) => {
    if (!boardSavedEdgeError({ ...document, draftEdges: [...document.draftEdges, edge] }, edge, previousEdges))
      document.draftEdges.push(edge)
  })
  const normalized = document.cards.reduce((current, card) => {
    const previous = remote.cards.find((item) => item.id === card.id)
    if (card.kind !== "video" || !previous ||
      (card.draft.settings.videoInputMode ?? "first-last-frame") === (previous.draft.settings.videoInputMode ?? "first-last-frame") ||
      !current.draftEdges.some((edge, index, edges) => edge.targetID === card.id &&
        edges.some((item, other) => other !== index && item.sourceID === edge.sourceID && item.targetID === edge.targetID))) return current
    return changeBoardVideoInputMode(current, card.id, card.draft.settings.videoInputMode ?? "first-last-frame",
      boardDraftReferences(current, card.id, (source) => source?.id), true)
  }, document)
  return {
    ...normalized,
    cards: normalized.cards.map((card) => {
      if (!boardReferenceCapacityError(normalized, card.id, remote)) return card
      const previous = remote.cards.find((item) => item.id === card.id)
      return { ...card, draft: { ...card.draft,
        assets: card.draft.assets.filter((asset) => previous?.draft.assets.some((item) => JSON.stringify(item) === JSON.stringify(asset))),
        references: card.draft.references?.filter((reference) => previous?.draft.references?.some((item) => JSON.stringify(item) === JSON.stringify(reference))),
      } }
    }),
  }
}

export function newBoardCard(id: string, kind: BoardCard["kind"], position = { x: 0, y: 0 }): BoardCard {
  return {
    id,
    kind,
    title: kind === "image" ? "图片" : "视频",
    position,
    draft: { prompt: "", settings: BoardSettings.parse({}), assets: [] },
    taskLinks: [],
  }
}

export function boardCardMediaRef(card: BoardCard) {
  return card.uploadedImage
    ? { generationID: "", mediaID: card.uploadedImage.id }
    : (card.mediaSource ?? card.preview ?? card.cover ?? card.initialMedia)
}

export function uniqueBoardReferences(references: BoardReference[]) {
  return references.filter(
    (ref, index) =>
      references.findIndex(
        (item) =>
          item.sourceID === ref.sourceID &&
          item.generationID === ref.generationID &&
          item.mediaID === ref.mediaID &&
          item.role === ref.role,
      ) === index,
  )
}

export function boardReferenceLimit(styleModel: string) {
  const id = studioStyleModelIdentity(styleModel)?.id ?? styleModel
  return id.startsWith("seedream-") ? 4 : id === "qwen" ? 3 : 1
}

export const BOARD_VIDEO_REFERENCE_LIMIT = 4

export function boardReferenceActive(kind: BoardCard["kind"], settings: BoardSettings, role: string) {
  if (kind !== "video" || !settings.videoInputMode) return true
  return settings.videoInputMode === "multi-reference" ? role === "reference" : role !== "reference"
}

export function boardEdgeRole(
  kind: BoardCard["kind"],
  settings: BoardSettings,
  edge: Pick<BoardEdge, "role" | "reference">,
) {
  // In multi-reference mode every frame slot collapses to a plain reference, whether the
  // edge is pinned to a frozen reference or still follows the live upstream cover.
  return kind === "video" && settings.videoInputMode === "multi-reference" ? "reference" : edge.role
}

export function boardGenerationError(kind: BoardCard["kind"], snapshot: BoardSnapshot) {
  if (snapshot.styleTemplate) {
    if (kind !== "image" || snapshot.operation || !supportsStyleTemplate(snapshot.settings.styleModel)) return "当前模型或能力不支持风格模板"
    const error = styleTemplateError(snapshot.styleTemplate, snapshot.references.length, boardReferenceLimit(snapshot.settings.styleModel))
    if (error) return error
  }
  if (snapshot.operation) {
    const name = boardImageOperationName(snapshot.operation.capability)
    if (kind !== "image") return `${name}只能生成图片卡片`
    if (snapshot.references.length || snapshot.settings.count !== 1) return `${name}仅支持单张源图`
    if (snapshot.operation.capability === "image.outpaint") {
      if (!snapshot.prompt.trim() || snapshot.prompt.length > 2000) return "请输入不超过 2000 字的扩图提示词"
      if (
        Math.min(snapshot.operation.sourceWidth, snapshot.operation.sourceHeight) < 300 ||
        Math.max(snapshot.operation.sourceWidth, snapshot.operation.sourceHeight) > 7500
      )
        return "扩图源图尺寸不符合要求"
      return studioOutpaintMetricsError(snapshot.operation)
    }
    if (snapshot.operation.capability === "image.inpaint")
      return !snapshot.prompt.trim() || snapshot.prompt.length > 2000 ? "请输入不超过 2000 字的重绘提示词" : undefined
    if (
      snapshot.prompt !==
      (snapshot.operation.capability === "image.upscale" ? BOARD_UPSCALE_PROMPT : BOARD_CUTOUT_PROMPT)
    )
      return `${name}任务提示词不一致`
    return
  }
  const settings = snapshot.settings
  const unavailableModelMessage = kind === "image" && studioModelUnavailableMessage(settings.styleModel)
  if (unavailableModelMessage) return unavailableModelMessage
  if (
    kind === "image" &&
    settings.isCustom &&
    !isStudioCustomSizeValid(settings.styleModel, settings.width, settings.height)
  )
    return "自定义尺寸不完整或不符合模型要求"
  if (
    snapshot.references.length >
    (kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardReferenceLimit(settings.styleModel))
  )
    return "参考图数量超过模型上限"
  if (snapshot.references.some((ref) => !boardReferenceActive(kind, settings, ref.role)))
    return "参考图与当前视频输入模式不匹配"
  if (
    kind === "video" &&
    ["firstFrame", "lastFrame"].some((role) => snapshot.references.filter((ref) => ref.role === role).length > 1)
  )
    return "每个首尾帧槽位仅支持一张图片"
  if (
    kind === "video" &&
    snapshot.references.some((ref) => ref.role === "lastFrame") &&
    !snapshot.references.some((ref) => ref.role === "firstFrame" || ref.role === "reference")
  )
    return "请先添加首帧图片"
  if (kind === "video" && settings.quality === "4k" && settings.count !== 1) return "4K 视频仅支持一次生成一份"
  if (!snapshot.styleTemplate && !snapshot.prompt.trim() && kind !== "video") return "请输入提示词"
}

export function boardDraftReferences(
  document: BoardDocument,
  targetID: string,
  coverURL: (source: BoardCard | undefined) => string | undefined,
): BoardReference[] {
  const target = document.cards.find((card) => card.id === targetID)
  if (!target) return []
  const references = uniqueBoardReferences([
    ...(target.draft.references ?? [])
      .map((reference) => ({
        ...reference,
        role: boardEdgeRole(target.kind, target.draft.settings, { role: reference.role, reference }),
      }))
      .filter((reference) => boardReferenceActive(target.kind, target.draft.settings, reference.role)),
    ...document.draftEdges
      .filter(
        (edge) =>
          edge.purpose !== "derivation" &&
          edge.targetID === targetID &&
          boardReferenceActive(
            target.kind,
            target.draft.settings,
            boardEdgeRole(target.kind, target.draft.settings, edge),
          ),
      )
      .flatMap((edge) => {
        if (edge.reference)
          return [{ ...edge.reference, role: boardEdgeRole(target.kind, target.draft.settings, edge) }]
        const source = document.cards.find((card) => card.id === edge.sourceID)
        if (!source) return []
        const image = coverURL(source)
        const ref = boardCardMediaRef(source)
        return ref && image
          ? [
              {
                sourceID: source.id,
                generationID: ref.generationID,
                mediaID: ref.mediaID,
                title: source.title,
                image,
                role: boardEdgeRole(target.kind, target.draft.settings, edge),
              },
            ]
          : []
      }),
    ...target.draft.assets
      .filter((asset) => boardReferenceActive(target.kind, target.draft.settings, asset.role))
      .map((asset) => ({
        sourceID: `upload:${asset.id}`,
        generationID: "",
        mediaID: asset.id,
        title: asset.name,
        image: asset.url,
        role: asset.role,
      })),
  ])
  return references
}

export function boardReferenceSlots(document: BoardDocument, targetID: string, references: BoardReference[]) {
  const target = document.cards.find((card) => card.id === targetID)
  if (!target) return references
  return [
    ...references,
    ...document.draftEdges
      .filter((edge) => edge.targetID === targetID && edge.purpose !== "derivation")
      .map((edge) => ({
        edgeID: edge.id,
        sourceID: edge.sourceID,
        title: document.cards.find((card) => card.id === edge.sourceID)?.title || "上游图片",
        role: boardEdgeRole(target.kind, target.draft.settings, edge),
        pending: true as const,
      }))
      .filter((slot, index, slots) =>
        boardReferenceActive(target.kind, target.draft.settings, slot.role) &&
        !references.some((ref) => ref.sourceID === slot.sourceID && ref.role === slot.role) &&
        slots.findIndex((item) => item.sourceID === slot.sourceID && item.role === slot.role) === index,
      ),
  ]
}

export function changeBoardVideoInputMode(
  document: BoardDocument,
  cardID: string,
  mode: NonNullable<BoardSettings["videoInputMode"]>,
  references: BoardReference[],
  normalize = false,
) {
  const card = document.cards.find((item) => item.id === cardID)
  if (!card || card.kind !== "video" || (!normalize && (card.draft.settings.videoInputMode ?? "first-last-frame") === mode)) return document
  const inputs = [
    ...(card.draft.references ?? []).map((ref, index) => ({ kind: "reference" as const, key: String(index), ...ref,
      role: boardEdgeRole(card.kind, card.draft.settings, ref) })),
    ...document.draftEdges.filter((edge) => edge.targetID === cardID && edge.purpose !== "derivation").map((edge) => {
      const source = document.cards.find((item) => item.id === edge.sourceID)
      const media = edge.reference ?? (source && boardCardMediaRef(source))
      return { kind: "edge" as const, key: edge.id, sourceID: edge.sourceID, generationID: media?.generationID,
        mediaID: media?.mediaID, role: boardEdgeRole(card.kind, card.draft.settings, edge) }
    }),
    ...card.draft.assets.map((asset) => ({ kind: "asset" as const, key: asset.id, sourceID: `upload:${asset.id}`,
      generationID: "", mediaID: asset.id, role: asset.role })),
  ]
  const roles = mode === "multi-reference"
    ? Array.from({ length: BOARD_VIDEO_REFERENCE_LIMIT }, () => "reference" as const)
    : ["firstFrame", "lastFrame"] as const
  const kept = boardReferenceSlots(document, cardID, references)
    .toSorted((a, b) => card.draft.settings.videoInputMode === "multi-reference" ? 0
      : ["firstFrame", "lastFrame", "reference"].indexOf(a.role) - ["firstFrame", "lastFrame", "reference"].indexOf(b.role))
    .flatMap((slot) => {
      const input = inputs.find((item) => item.sourceID === slot.sourceID && item.role === slot.role &&
        ("pending" in slot ? item.kind === "edge" && item.key === slot.edgeID
          : item.generationID === slot.generationID && item.mediaID === slot.mediaID))
      return input ? [input] : []
    })
    .filter((input, index, inputs) => input.kind !== "edge" ||
      inputs.findIndex((item) => item.kind === "edge" && item.sourceID === input.sourceID) === index)
    .slice(0, roles.length)
    .map((input, index) => ({ ...input, role: roles[index]! }))
  return {
    ...document,
    cards: document.cards.map((item) => item.id !== cardID ? item : { ...item, draft: {
      ...item.draft,
      settings: { ...item.draft.settings, videoInputMode: mode },
      assets: kept.filter((input) => input.kind === "asset").map((input) => ({
        ...item.draft.assets.find((asset) => asset.id === input.key)!, role: input.role,
      })),
      references: item.draft.references && kept.filter((input) => input.kind === "reference").map((input) => ({
        ...item.draft.references![Number(input.key)]!, role: input.role,
      })),
    } }),
    draftEdges: [
      ...document.draftEdges.filter((edge) => edge.targetID !== cardID || edge.purpose === "derivation"),
      ...kept.filter((input) => input.kind === "edge").map((input) => {
        const edge = document.draftEdges.find((edge) => edge.id === input.key)!
        return { ...edge, role: input.role, ...(edge.reference ? { reference: { ...edge.reference, role: input.role } } : {}) }
      }),
    ],
  }
}

export function boardCardReferenceInputs(document: BoardDocument, cardID: string) {
  const card = document.cards.find((card) => card.id === cardID)
  if (!card) return
  return {
    assets: card.draft.assets,
    references: card.draft.references,
    edges: document.draftEdges.filter((edge) => edge.targetID === cardID && edge.purpose !== "derivation"),
  }
}

export function boardReferenceCapacityError(document: BoardDocument, cardID: string, previous?: BoardDocument) {
  const card = document.cards.find((card) => card.id === cardID)
  if (!card || card.operation) return
  const template = card.draft.styleTemplate?.definition
  const limit = template?.reference_image_setting === "not_supported" ? 0
    : template ? Math.max(0, Math.min(template.reference_image_count, boardReferenceLimit(card.draft.settings.styleModel) - templateFixedImages(template).length))
      : card.kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardReferenceLimit(card.draft.settings.styleModel)
  if (boardReferenceSlots(document, cardID, boardDraftReferences(document, cardID, (source) => source?.id)).length <= limit) return
  const inputs = (value: BoardDocument) => {
    const target = value.cards.find((card) => card.id === cardID)
    if (!target) return []
    return [
      ...value.draftEdges.filter((edge) => edge.targetID === cardID && edge.purpose !== "derivation" &&
        boardReferenceActive(target.kind, target.draft.settings, boardEdgeRole(target.kind, target.draft.settings, edge)))
        .map((edge) => JSON.stringify(["edge", edge])),
      ...target.draft.assets.filter((asset) => boardReferenceActive(target.kind, target.draft.settings, asset.role))
        .map((asset) => JSON.stringify(["asset", asset])),
      ...(target.draft.references ?? []).filter((reference) =>
        boardReferenceActive(target.kind, target.draft.settings, boardEdgeRole(target.kind, target.draft.settings, reference)))
        .map((reference) => JSON.stringify(["reference", reference])),
    ]
  }
  const known = previous && inputs(previous)
  if (known && inputs(document).every((input) => known.includes(input))) return
  return template ? "参考图数量超过当前模板上限" : "参考图数量超过当前模型上限"
}

export function boardClearsLegacyReferences(before: BoardDocument, after: BoardDocument) {
  return before.cards.some((card) => {
    const inputs = boardCardReferenceInputs(before, card.id)!
    if (!boardReferenceCapacityError(before, card.id) && !inputs.edges.some((edge, index, edges) =>
      edges.some((item, other) => index !== other && item.sourceID === edge.sourceID))) return false
    const next = boardCardReferenceInputs(after, card.id)
    if (!next) return true
    return inputs.edges.some((edge) => !next.edges.some((item) => boardEdgeIdentity(item) === boardEdgeIdentity(edge))) ||
      inputs.assets.some((asset) => !next.assets.some((item) => JSON.stringify(item) === JSON.stringify(asset))) ||
      inputs.references?.some((reference) => !next.references?.some((item) => JSON.stringify(item) === JSON.stringify(reference))) === true
  })
}

export function boardFrameSourceCount(document: BoardDocument, cardID: string, role: string) {
  return (
    document.draftEdges.filter((edge) => edge.targetID === cardID && edge.role === role).length +
    (document.cards.find((card) => card.id === cardID)?.draft.references?.filter((reference) => reference.role === role)
      .length ?? 0) +
    (document.cards.find((card) => card.id === cardID)?.draft.assets.filter((asset) => asset.role === role).length ?? 0)
  )
}

export function boardEdgeIdentity(edge: BoardEdge) {
  // Frame roles can be swapped; legacy ownership stays tied to the original edge and media.
  return JSON.stringify([edge.id, edge.sourceID, edge.targetID, edge.purpose, edge.reference && [
    edge.reference.sourceID, edge.reference.generationID, edge.reference.mediaID, edge.reference.image, edge.reference.title,
  ]])
}

export function boardSavedEdgeError(document: BoardDocument, edge: BoardEdge, previous: readonly BoardEdge[]) {
  const siblings = document.draftEdges.filter((item) => item.sourceID === edge.sourceID && item.targetID === edge.targetID)
  const known = previous.filter((item) => item.sourceID === edge.sourceID && item.targetID === edge.targetID)
  const legacy = document.cards.find((card) => card.id === edge.targetID)?.kind === "video" && siblings.length > 1 && known.length > 1 &&
    siblings.every((item) => known.some((saved) => boardEdgeIdentity(saved) === boardEdgeIdentity(item)))
  if (siblings.length > 1 && !legacy) return "参考连接已存在"
  if (legacy && edge.role !== "reference" && boardFrameSourceCount(document, edge.targetID, edge.role) > 1)
    return "该帧已有引用，请先移除"
  // Keep unchanged persisted edges editable; new or rebound edges still enforce capacity.
  return boardEdgeError({ ...document, draftEdges: document.draftEdges.filter((item) => item.id !== edge.id &&
    (!legacy || item.sourceID !== edge.sourceID || item.targetID !== edge.targetID)) },
    edge.sourceID, edge.targetID, edge.role, edge.purpose, edge.reference,
    !known.some((saved) => JSON.stringify(saved) === JSON.stringify(edge)))
}

export function boardEdgeError(
  document: BoardDocument,
  sourceID: string,
  targetID: string,
  role = "reference",
  purpose?: "derivation",
  reference?: BoardReference,
  checkCapacity = true,
) {
  if (sourceID === targetID) return "不能连接到自身"
  const source = document.cards.find((card) => card.id === sourceID)
  const target = document.cards.find((card) => card.id === targetID)
  if (source?.kind !== "image") return "请选择有效的上游图片封面"
  if (!target) return "目标卡片不存在"
  if (target.uploadedImage) return "上传图片卡片不接受输入连线"
  if (target.mediaSource) return "结果素材不接受输入连线"
  if (reference && (purpose || target.kind !== "video" || reference.sourceID !== sourceID || reference.role !== role))
    return "固定引用与连线不一致"
  if (purpose === "derivation" && target.operation?.source.sourceID !== sourceID) return "派生连线与任务来源不一致"
  if (purpose !== "derivation" && target.operation) return "派生卡片不接受参考图连线"
  if (target.kind === "image" && role !== "reference") return "图片卡片仅支持参考图"
  if (document.draftEdges.some((edge) => edge.sourceID === sourceID && edge.targetID === targetID))
    return "参考连接已存在"
  if (target.draft.styleTemplate && purpose !== "derivation") {
    const template = target.draft.styleTemplate.definition
    if (template.reference_image_setting === "not_supported") return "该风格模板不支持参考图"
    const limit = Math.min(template.reference_image_count, boardReferenceLimit(target.draft.settings.styleModel) - templateFixedImages(template).length)
    if (checkCapacity && boardReferenceSlots(document, targetID, boardDraftReferences(document, targetID, (source) => source?.id)).length >= limit) return "参考图数量超过当前模板上限"
  }
  if (!target.draft.styleTemplate && purpose !== "derivation" && role === "reference") {
    const limit = target.kind === "video" ? BOARD_VIDEO_REFERENCE_LIMIT : boardReferenceLimit(target.draft.settings.styleModel)
    if (checkCapacity && boardReferenceSlots(document, targetID, boardDraftReferences(document, targetID, (source) => source?.id)).length >= limit)
      return "参考图数量超过当前模型上限"
  }
  if (role !== "reference" && boardFrameSourceCount(document, targetID, role)) return "该帧已有引用，请先移除"
  const visited = new Set<string>()
  const reaches = (id: string): boolean => {
    if (id === sourceID) return true
    if (visited.has(id)) return false
    visited.add(id)
    return document.draftEdges.filter((edge) => edge.sourceID === id).some((edge) => reaches(edge.targetID))
  }
  if (reaches(targetID)) return "不能创建循环连接"
}
