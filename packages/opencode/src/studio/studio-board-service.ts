import { restoreStyleTemplateUsage, templateUsageMetadata } from "@opencode-ai/core/studio-style-template"
import { boardTemplateContent, boardTemplateReferenceNames } from "@opencode-ai/core/studio-board-template"
import path from "node:path"
import z from "zod"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import {
  BoardDocument,
  BoardImport,
  BoardDraft,
  BoardReference,
  BoardSettings,
  BoardSnapshot,
  BoardSubmission,
  boardSavedEdgeError,
  boardEdgeIdentity,
  boardDraftReferences,
  boardGenerationError,
  boardImageOperationName,
  emptyBoard,
  boardCardMediaRef,
  BOARD_IMAGE_MAX_BYTES,
  BOARD_CARD_LIMIT,
  BOARD_EDGE_ARCHIVE_LIMIT,
  newBoardCard,
  boardReferenceLimit,
} from "@opencode-ai/core/studio-board"
import { selectBoardThumbnail } from "@opencode-ai/core/studio-board-thumbnail"
import { boardPrompt } from "@opencode-ai/core/studio-board-mention"
import { sniffAttachmentMime } from "@/util/media"
import { and, eq, inArray, sql, Database } from "@/storage/db"
import * as Log from "@opencode-ai/core/util/log"
import { SessionTable } from "@/session/session.sql"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { Instance } from "@/project/instance"
import { StudioBoardTable, StudioBoardSubmissionTable, StudioBoardOperationTable } from "./studio-board.sql"
import { StudioGenerationTable } from "./studio-generation.sql"
import { StudioHistoryExcludedTable } from "./studio-history.sql"
import { generationHistorySnapshot } from "./studio-history-service"
import { generationImageReferences, type ImageGenerationTask, type StudioCapability } from "./image-provider"

const log = Log.create({ service: "studio.board" })

export class BoardError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message)
  }
}

export function boardSession(sessionID: string) {
  const session = Database.use((db) =>
    db
      .select()
      .from(SessionTable)
      .where(eq(SessionTable.id, SessionID.make(sessionID)))
      .get(),
  )
  if (
    !session ||
    session.directory !== Instance.directory ||
    session.agent !== "octo_studio" ||
    session.studio_mode !== "board"
  )
    throw new BoardError("画布会话不存在或不属于当前目录", 404)
  return session
}

export function getBoard(sessionID: string) {
  const session = boardSession(sessionID)
  const row = Database.use((db) =>
    db.select().from(StudioBoardTable).where(eq(StudioBoardTable.session_id, session.id)).get(),
  )
  const document = row ? BoardDocument.parse(row.document) : emptyBoard()
  const pendingReboots = boardPendingReboots(sessionID).flatMap((operation) => {
    const card = document.cards.find((card) =>
      card.taskLinks.some((link) => link.generationID === operation.generation_id),
    )
    return card ? [{ cardID: card.id, generationID: operation.generation_id, operationID: operation.id }] : []
  })
  return { sessionID, revision: row?.revision ?? 0, document, pendingReboots }
}

export function boardPendingReboots(sessionID: string) {
  boardSession(sessionID)
  return Database.use((db) =>
    db
      .select()
      .from(StudioBoardOperationTable)
      .where(
        and(
          eq(StudioBoardOperationTable.session_id, SessionID.make(sessionID)),
          eq(StudioBoardOperationTable.status, "pending"),
        ),
      )
      .all(),
  )
}

export function boardCovers(sessionIDs: string[]) {
  if (!sessionIDs.length) return {}
  if (sessionIDs.length > 50) throw new BoardError("一次最多读取 50 张画布封面")
  const boards = Database.use((db) =>
    db
      .select({
        sessionID: SessionTable.id,
        document:
          sql`CASE WHEN json_valid(${StudioBoardTable.document}) THEN ${StudioBoardTable.document} ELSE 'null' END`.mapWith(
            (value: string) => JSON.parse(value) as unknown,
          ),
        revision: StudioBoardTable.revision,
        updatedAt: StudioBoardTable.updated_at,
        sessionUpdatedAt: SessionTable.time_updated,
      })
      .from(SessionTable)
      .leftJoin(
        StudioBoardTable,
        and(eq(SessionTable.id, StudioBoardTable.session_id), eq(StudioBoardTable.directory, Instance.directory)),
      )
      .where(
        and(
          eq(SessionTable.directory, Instance.directory),
          eq(SessionTable.agent, "octo_studio"),
          eq(SessionTable.studio_mode, "board"),
          inArray(
            SessionTable.id,
            sessionIDs.map((id) => SessionID.make(id)),
          ),
        ),
      )
      .all(),
  ).map((row) => {
    if (row.revision === null) return { ...row, document: emptyBoard() }
    const parsed = BoardDocument.safeParse(row.document)
    if (!parsed.success) log.warn("invalid board cover document", { sessionID: row.sessionID, revision: row.revision })
    // Cover reads may degrade to a placeholder; opening and saving the document
    // remain strict, so damaged data can never be silently replaced by an empty board.
    return { ...row, document: parsed.success ? parsed.data : emptyBoard() }
  })
  const ids = [
    ...new Set(
      boards.flatMap((board) =>
        board.document.cards.flatMap((card) =>
          [
            card.mediaSource?.generationID,
            card.initialMedia?.generationID,
            card.preview?.generationID,
            card.cover?.generationID,
            ...card.taskLinks.filter((link) => link.visible).map((link) => link.generationID),
          ].filter((id): id is string => !!id),
        ),
      ),
    ),
  ]
  const generations = new Map(
    Array.from({ length: Math.ceil(ids.length / 500) }, (_, index) =>
      Database.use((db) =>
        db
          .select({
            id: StudioGenerationTable.id,
            sessionID: StudioGenerationTable.session_id,
            result: StudioGenerationTable.result,
            completedAt: StudioGenerationTable.completed_at,
            updatedAt: StudioGenerationTable.time_updated,
            createdAt: StudioGenerationTable.time_created,
          })
          .from(StudioGenerationTable)
          .where(
            and(
              eq(StudioGenerationTable.directory, Instance.directory),
              eq(StudioGenerationTable.status, "succeeded"),
              inArray(StudioGenerationTable.id, ids.slice(index * 500, index * 500 + 500)),
              inArray(
                StudioGenerationTable.session_id,
                boards.map((board) => board.sessionID),
              ),
            ),
          )
          .all(),
      ),
    )
      .flat()
      .flatMap((record) => {
        const images = z
          .array(
            z.object({
              id: z.string(),
              url: z.string(),
              remoteUrl: z.string().optional(),
              thumbnailUrl: z.string().optional(),
              thumbnailStatus: z.string().optional(),
              kind: z.string().optional(),
            }),
          )
          .safeParse(record.result?.images)
        return images.success
          ? [
              [
                record.id,
                { ...record, images: images.data, status: "succeeded", completedAt: record.completedAt ?? undefined },
              ] as const,
            ]
          : []
      }),
  )
  return Object.fromEntries(
    boards.map((board) => [
      board.sessionID,
      {
        ...selectBoardThumbnail(board.document, (id) => {
          const generation = generations.get(id)
          return generation?.sessionID === board.sessionID ? generation : undefined
        }),
        revision: board.revision ?? 0,
        updatedAt: board.updatedAt ?? board.sessionUpdatedAt,
      },
    ]),
  )
}

function generation(sessionID: string, id: string) {
  const row = Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.id, id),
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          eq(StudioGenerationTable.directory, Instance.directory),
        ),
      )
      .get(),
  )
  if (!row) throw new BoardError("画布引用的生成任务不存在")
  return row
}

function media(sessionID: string, ref: { generationID: string; mediaID: string }, lookup = generation) {
  const row = lookup(sessionID, ref.generationID)
  const images = row.result?.images
  const image = Array.isArray(images)
    ? (images.find(
        (item: unknown) => typeof item === "object" && item !== null && "id" in item && item.id === ref.mediaID,
      ) as { id: string; kind?: string; url: string; remoteUrl?: string } | undefined)
    : undefined
  if (row.status !== "succeeded" || !image) throw new BoardError("引用媒体不可用，请选择有效结果")
  return image
}

function referenceMedia(sessionID: string, document: BoardDocument, ref: BoardReference, lookup = generation) {
  if (ref.generationID) return media(sessionID, ref, lookup)
  const source = document.cards.find((card) => card.id === ref.sourceID)
  if (!source?.uploadedImage || source.uploadedImage.id !== ref.mediaID || source.uploadedImage.url !== ref.image)
    throw new BoardError("上传来源图片不一致")
  return { id: source.uploadedImage.id, url: source.uploadedImage.url, kind: "image" as const, remoteUrl: undefined }
}

export function saveBoard(sessionID: string, revision: number, value: unknown) {
  const document = BoardDocument.parse(value)
  return Database.transaction((db) => {
    const previous = getBoard(sessionID)
    if (previous.revision !== revision) throw new BoardError("画板已被其他窗口更新，请重新加载后恢复修改", 409)
    const generations = new Map<string, ReturnType<typeof generation>>()
    const lookup = (id: string, taskID: string) => {
      const cached = generations.get(taskID)
      if (cached) return cached
      const row = generation(id, taskID)
      generations.set(taskID, row)
      return row
    }
    if (typeof value === "object" && value !== null && "schemaVersion" in value && value.schemaVersion === 1) {
      const stored = db
        .select({ document: StudioBoardTable.document })
        .from(StudioBoardTable)
        .where(eq(StudioBoardTable.session_id, SessionID.make(sessionID)))
        .get()
      if (stored?.document.schemaVersion === 2) throw new BoardError("画布格式已升级，请更新客户端后重新打开", 409)
    }
    const cards = new Map(document.cards.map((card) => [card.id, card]))
    const previousCards = new Map(previous.document.cards.map((card) => [card.id, card]))
    const archivedCards = new Map(previous.document.archivedCards.map((item) => [item.card.id, item]))
    const restored = document.restoreRequests.map((request) => {
      const archived = archivedCards.get(request.cardID)
      if (
        !archived ||
        archived.token !== request.token ||
        !cards.has(request.cardID) ||
        previousCards.has(request.cardID)
      )
        throw new BoardError("删除恢复凭据无效，请重新加载画布")
      return archived.card
    })
    const known = [...previous.document.cards, ...restored]
    const knownIDs = new Set(known.map((card) => card.id))
    const restoredIDs = new Set(restored.map((card) => card.id))
    if (
      cards.size !== document.cards.length ||
      new Set(document.draftEdges.map((edge) => edge.id)).size !== document.draftEdges.length
    )
      throw new BoardError("画板存在重复标识")
    known.forEach((old) => {
      const card = cards.get(old.id)
      if (
        card &&
        (card.kind !== old.kind ||
          JSON.stringify(card.operation) !== JSON.stringify(old.operation) ||
          JSON.stringify(card.regeneration) !== JSON.stringify(old.regeneration) ||
          JSON.stringify(card.uploadedImage) !== JSON.stringify(old.uploadedImage) ||
          JSON.stringify(card.mediaSource) !== JSON.stringify(old.mediaSource) ||
          JSON.stringify(card.initialMedia) !== JSON.stringify(old.initialMedia) ||
          card.currentGenerationID !== old.currentGenerationID ||
          JSON.stringify(card.taskLinks) !== JSON.stringify(old.taskLinks))
      )
        throw new BoardError("卡片类型和任务历史不能由保存操作改写")
      if (
        !card &&
        old.taskLinks.some(
          (link) =>
            ["creating", "queued", "running", "abnormal"].includes(lookup(sessionID, link.generationID).status) ||
            previous.pendingReboots.some((operation) => operation.generationID === link.generationID),
        )
      )
        throw new BoardError("请先确认活动任务结束再移除卡片")
    })
    const frames = new Map(
      document.cards.map((card) => [
        card.id,
        {
          firstFrame: [...(card.draft.references ?? []), ...card.draft.assets].filter(
            (item) => item.role === "firstFrame",
          ).length,
          lastFrame: [...(card.draft.references ?? []), ...card.draft.assets].filter(
            (item) => item.role === "lastFrame",
          ).length,
        },
      ]),
    )
    document.draftEdges.forEach((edge) => {
      const count = frames.get(edge.targetID)
      if (count && (edge.role === "firstFrame" || edge.role === "lastFrame")) count[edge.role]++
    })
    document.cards.forEach((card) => {
      if (!knownIDs.has(card.id) && card.taskLinks.length) throw new BoardError("新卡片不能导入历史任务")
      const count = frames.get(card.id)!
      if (count.firstFrame > 1 || count.lastFrame > 1) throw new BoardError("同一帧槽位不能存在多个来源")
      const uploads = path.join(Instance.directory, ".octo", sessionID, "uploads")
      if (card.initialMedia) {
        if (card.uploadedImage || card.mediaSource || !card.initialMedia.generationID)
          throw new BoardError("初始媒体来源无效")
        const initial = media(sessionID, card.initialMedia, lookup)
        if ((initial.kind ?? "image") !== card.kind || (initial.remoteUrl ?? initial.url) !== card.initialMedia.image)
          throw new BoardError("初始媒体与原始结果不一致")
      }
      if (card.mediaSource) {
        if (
          !card.mediaSource.generationID ||
          card.uploadedImage ||
          card.operation ||
          card.regeneration ||
          card.taskLinks.length ||
          card.currentGenerationID ||
          card.cover ||
          card.preview ||
          card.draft.styleTemplate || card.draft.prompt ||
          card.draft.assets.length ||
          card.draft.references?.length
        )
          throw new BoardError("结果素材不能包含生成任务或输入草稿")
        const source = media(sessionID, card.mediaSource, lookup)
        if ((source.kind ?? "image") !== card.kind || (source.remoteUrl ?? source.url) !== card.mediaSource.image)
          throw new BoardError("结果素材与原始媒体不一致")
      }
      if (card.uploadedImage) {
        if (
          card.kind !== "image" ||
          card.operation ||
          card.regeneration ||
          card.taskLinks.length ||
          card.currentGenerationID ||
          card.cover ||
          card.preview ||
          card.draft.styleTemplate || card.draft.prompt ||
          card.draft.assets.length ||
          card.draft.references?.length
        )
          throw new BoardError("上传图片卡片不能包含生成任务或输入草稿")
        const resolved = path.resolve(Instance.directory, card.uploadedImage.url)
        if (!resolved.startsWith(uploads + path.sep)) throw new BoardError("上传图片不属于当前会话")
        if (!knownIDs.has(card.id)) {
          if (!existsSync(resolved)) throw new BoardError("上传图片文件不存在，请重新上传")
          if (!realpathSync(resolved).startsWith(realpathSync(uploads) + path.sep))
            throw new BoardError("上传图片不属于当前会话")
          const stat = statSync(resolved)
          // Accept supported image contents even when the browser's MIME follows a renamed extension.
          if (
            !stat.isFile() ||
            !stat.size ||
            stat.size > BOARD_IMAGE_MAX_BYTES ||
            !["image/png", "image/jpeg", "image/webp"].includes(sniffAttachmentMime(readFileSync(resolved), ""))
          )
            throw new BoardError("请选择 10MB 以内的 PNG、JPG 或 WebP 图片")
        }
      }
      if (card.regeneration && !knownIDs.has(card.id)) {
        const origin = previousCards.get(card.regeneration.sourceID)
        const link = origin?.taskLinks.find(
          (item) => item.visible && item.generationID === card.regeneration!.generationID,
        )
        if (!link || origin?.kind !== card.kind || lookup(sessionID, link.generationID).status !== "succeeded")
          throw new BoardError("再次生成来源任务不可用")
        if (
          JSON.stringify(card.regeneration.snapshot) !== JSON.stringify(link.snapshot) ||
          card.draft.prompt !== (link.snapshot.styleTemplate?.input.custom ?? link.snapshot.prompt) ||
          JSON.stringify(card.draft.styleTemplate) !== JSON.stringify(link.snapshot.styleTemplate) ||
          JSON.stringify(card.draft.settings) !== JSON.stringify(link.snapshot.settings) ||
          JSON.stringify(card.operation) !== JSON.stringify(link.snapshot.operation) ||
          JSON.stringify(card.draft.references ?? []) !== JSON.stringify(link.snapshot.references) ||
          card.draft.assets.length
        )
          throw new BoardError("再次生成参数与原任务不一致")
      }
      if (
        (card.draft.references ?? []).some(
          (reference) =>
            !card.regeneration?.snapshot.references.some(
              (original) =>
                JSON.stringify(original) ===
                JSON.stringify({
                  ...reference,
                  role: card.kind === "video" ? original.role : reference.role,
                }),
            ),
        )
      )
        throw new BoardError("固定参考图不属于原任务")
      if (card.operation) {
        const name = boardImageOperationName(card.operation.capability)
        if (card.kind !== "image") throw new BoardError(`${name}只能生成图片卡片`)
        if (!path.resolve(Instance.directory, card.operation.sourceImage).startsWith(uploads + path.sep))
          throw new BoardError(`${name}输入不属于当前会话`)
        if (
          card.operation.capability === "image.inpaint" &&
          !path.resolve(Instance.directory, card.operation.compositeImage).startsWith(uploads + path.sep)
        )
          throw new BoardError("智能重绘合成图不属于当前会话")
        const origin = cards.get(card.operation.source.sourceID)
        // A saved operation retains its immutable source snapshot after the source card is removed.
        if (card.operation.source.generationID || origin || (!card.regeneration && !knownIDs.has(card.id))) {
          const source = referenceMedia(sessionID, document, card.operation.source, lookup)
          if ((source.kind ?? "image") !== "image" || (source.remoteUrl ?? source.url) !== card.operation.source.image)
            throw new BoardError(`${name}来源图片不一致`)
        }
        if (!card.regeneration && !knownIDs.has(card.id)) {
          if (
            !origin ||
            (card.operation.source.generationID
              ? !origin.taskLinks.some(
                  (link) => link.visible && link.generationID === card.operation!.source.generationID,
                ) &&
                ![origin.mediaSource, origin.initialMedia].some(
                  (ref) =>
                    ref?.generationID === card.operation!.source.generationID &&
                    ref.mediaID === card.operation!.source.mediaID,
                )
              : origin.uploadedImage?.id !== card.operation.source.mediaID)
          )
            throw new BoardError(`${name}来源不属于上游卡片`)
          if (
            !document.draftEdges.some(
              (edge) => edge.purpose === "derivation" && edge.sourceID === origin.id && edge.targetID === card.id,
            )
          )
            throw new BoardError(`${name}卡片缺少来源连线`)
        }
      }
      if (card.continuation?.references?.length) throw new BoardError("素材续创不能包含固定任务引用")
      ;[...card.draft.assets, ...(card.continuation?.assets ?? [])].forEach((asset) => {
        const resolved = path.resolve(Instance.directory, asset.url)
        if (!resolved.startsWith(uploads + path.sep)) throw new BoardError("上传素材不属于当前会话")
        if (card.kind === "image" && asset.role !== "reference") throw new BoardError("图片卡片不能设置视频帧")
      })
      if (
        card.currentGenerationID &&
        !card.taskLinks.some((link) => link.visible && link.generationID === card.currentGenerationID)
      )
        throw new BoardError("当前任务关联无效")
      ;[card.cover, card.preview]
        .filter((ref) => ref !== undefined)
        .forEach((ref) => {
          if (
            !card.taskLinks.some((link) => link.visible && link.generationID === ref.generationID) &&
            !(card.initialMedia?.generationID === ref.generationID && card.initialMedia.mediaID === ref.mediaID)
          )
            throw new BoardError("媒体不属于当前卡片")
          if ((media(sessionID, ref, lookup).kind ?? "image") !== card.kind)
            throw new BoardError("媒体类型与卡片不匹配")
        })
    })
    const edgeRequests = document.restoreEdgeRequests ?? []
    if (new Set(edgeRequests.map((item) => item.edgeID)).size !== edgeRequests.length)
      throw new BoardError("连线恢复凭据无效，请重新加载画布")
    const restoredEdges = edgeRequests.map((request) => {
      const archived = previous.document.archivedEdges?.find((item) => item.token === request.token && item.edge.id === request.edgeID)
      if (!archived || !document.draftEdges.some((edge) => JSON.stringify(edge) === JSON.stringify(archived.edge)))
        throw new BoardError("连线恢复凭据无效，请重新加载画布")
      if (document.draftEdges.filter((edge) => edge.sourceID === archived.edge.sourceID && edge.targetID === archived.edge.targetID)
        .some((edge) => !archived.peers.includes(boardEdgeIdentity(edge))))
        throw new BoardError("连线恢复凭据与原有关系不一致")
      return archived.edge
    })
    const previousEdges = previous.document.draftEdges.filter((edge) =>
      !restoredEdges.some((restored) => restored.id === edge.id) &&
      (cards.get(edge.targetID)?.draft.settings.videoInputMode ?? "first-last-frame") ===
        (previousCards.get(edge.targetID)?.draft.settings.videoInputMode ?? "first-last-frame"),
    ).concat(restoredEdges)
    document.draftEdges.forEach((edge) => {
      const error = boardSavedEdgeError(document, edge, previousEdges)
      if (error) throw new BoardError(error)
      if (edge.reference) {
        const source = cards.get(edge.sourceID)
        if (
          !source ||
          (edge.reference.generationID
            ? !source.taskLinks.some((link) => link.visible && link.generationID === edge.reference!.generationID) &&
              ![source.mediaSource, source.initialMedia].some(
                (ref) => ref?.generationID === edge.reference!.generationID && ref.mediaID === edge.reference!.mediaID,
              )
            : source.uploadedImage?.id !== edge.reference.mediaID)
        )
          throw new BoardError("固定引用不属于上游卡片")
        const image = referenceMedia(sessionID, document, edge.reference, lookup)
        if ((image.kind ?? "image") !== "image" || (image.remoteUrl ?? image.url) !== edge.reference.image)
          throw new BoardError("固定引用图片不一致")
      }
    })
    const members = document.groups.flatMap((group) => group.cardIDs)
    if (
      new Set(document.groups.map((group) => group.id)).size !== document.groups.length ||
      new Set(members).size !== members.length ||
      members.some((id) => !cards.has(id))
    )
      throw new BoardError("编组成员或标识无效")
    if (document.canvasCover) {
      const cover = document.canvasCover
      const source = cards.get(cover.cardID)
      const valid =
        source &&
        (source.uploadedImage
          ? !cover.generationID && source.uploadedImage.id === cover.mediaID
          : source.mediaSource
            ? source.mediaSource.generationID === cover.generationID && source.mediaSource.mediaID === cover.mediaID
            : source.taskLinks.some((link) => link.visible && link.generationID === cover.generationID) ||
              (source.initialMedia?.generationID === cover.generationID &&
                source.initialMedia.mediaID === cover.mediaID))
      if (!valid) throw new BoardError("画布封面来源无效")
      if (cover.generationID && (media(sessionID, cover, lookup).kind ?? "image") !== "image")
        throw new BoardError("画布封面必须是图片")
    }
    const removed = new Set(
      [
        ...previous.document.removedCardIDs,
        ...document.removedCardIDs,
        ...previous.document.cards.filter((card) => !cards.has(card.id)).map((card) => card.id),
      ].filter((id) => !restoredIDs.has(id)),
    )
    if (document.cards.some((card) => removed.has(card.id))) throw new BoardError("已移除卡片不能被旧草稿恢复")
    document.removedCardIDs = [...removed]
    document.archivedCards = [
      ...previous.document.archivedCards.filter((item) => !restoredIDs.has(item.card.id)),
      ...previous.document.cards
        .filter((card) => !cards.has(card.id))
        .map((card) => ({ token: crypto.randomUUID(), card })),
    ].slice(-15000)
    document.restoreRequests = []
    const archivedEdges = [
      ...(previous.document.archivedEdges ?? []).filter((item) => !edgeRequests.some((request) => request.token === item.token)),
      ...previous.document.draftEdges.filter((edge) =>
        previous.document.draftEdges.some((other) => other.id !== edge.id && other.sourceID === edge.sourceID && other.targetID === edge.targetID) &&
        !document.draftEdges.some((current) => JSON.stringify(current) === JSON.stringify(edge)),
      ).map((edge) => ({ token: crypto.randomUUID(), edge, peers: previous.document.draftEdges
        .filter((item) => item.sourceID === edge.sourceID && item.targetID === edge.targetID).map(boardEdgeIdentity) })),
    ].slice(-BOARD_EDGE_ARCHIVE_LIMIT)
    if (archivedEdges.length) document.archivedEdges = archivedEdges
    if (!archivedEdges.length) delete document.archivedEdges
    delete document.restoreEdgeRequests
    const result = { sessionID, revision: revision + 1, document }
    db.insert(StudioBoardTable)
      .values({
        session_id: SessionID.make(sessionID),
        directory: Instance.directory,
        revision: result.revision,
        document,
        updated_at: Date.now(),
      })
      .onConflictDoUpdate({
        target: StudioBoardTable.session_id,
        set: { revision: result.revision, document, updated_at: Date.now() },
      })
      .run()
    db.update(SessionTable)
      .set({ time_updated: Date.now() })
      .where(eq(SessionTable.id, SessionID.make(sessionID)))
      .run()
    return result
  })
}

export function previousBoardSubmission(sessionID: string, input: BoardSubmission) {
  boardSession(sessionID)
  const row = Database.use((db) =>
    db.select().from(StudioBoardSubmissionTable).where(eq(StudioBoardSubmissionTable.id, input.submissionID)).get(),
  )
  if (!row) return
  if (row.session_id !== sessionID || row.card_id !== input.cardID) throw new BoardError("提交标识不属于当前卡片", 409)
  const link = getBoard(sessionID)
    .document.cards.find((card) => card.id === input.cardID)
    ?.taskLinks.find((item) => item.submissionID === input.submissionID)
  if (!link || JSON.stringify(link.snapshot) !== JSON.stringify(BoardSubmission.parse(input).snapshot))
    throw new BoardError("不能使用同一提交标识修改输入", 409)
  return row.generation_id
}

function assertBoardCardsAvailable(sessionID: string, cards: BoardDocument["cards"]) {
  const ids = cards.flatMap((card) => card.taskLinks.map((link) => link.generationID))
  const busy = Database.use((db) =>
    db
      .select({ id: StudioGenerationTable.id })
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioGenerationTable.id, ids),
          inArray(StudioGenerationTable.status, ["creating", "queued", "running", "abnormal"]),
        ),
      )
      .get(),
  )
  if (busy) throw new BoardError("当前卡片仍有活动任务，请等待或核对状态", 409)
  const pending = Database.use((db) =>
    db
      .select({ id: StudioBoardOperationTable.id })
      .from(StudioBoardOperationTable)
      .where(
        and(
          eq(StudioBoardOperationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioBoardOperationTable.generation_id, ids),
          eq(StudioBoardOperationTable.status, "pending"),
        ),
      )
      .get(),
  )
  if (pending) throw new BoardError("已有重启操作等待核对", 409)
}

export function validateBoardSubmission(sessionID: string, value: unknown) {
  const input = BoardSubmission.parse(value)
  const board = getBoard(sessionID)
  if (board.revision !== input.revision) throw new BoardError("画板已更新，请重新保存后发送", 409)
  const card = board.document.cards.find((item) => item.id === input.cardID)
  if (!card) throw new BoardError("卡片不存在")
  if (card.uploadedImage) throw new BoardError("上传图片卡片不支持生成任务")
  if (card.mediaSource) throw new BoardError("结果素材不支持生成任务")
  assertBoardCardsAvailable(sessionID, [card])
  const error = boardGenerationError(card.kind, input.snapshot)
  if (error) throw new BoardError(error)
  if (JSON.stringify(card.operation) !== JSON.stringify(input.snapshot.operation))
    throw new BoardError("变清晰参数与提交快照不一致")
  const sources = boardDraftReferences(board.document, card.id, (source) => {
    if (source?.uploadedImage) return source.uploadedImage.url
    const ref = source && boardCardMediaRef(source)
    if (!ref) throw new BoardError("来源封面不存在")
    const image = media(sessionID, ref)
    const url = image.remoteUrl ?? image.url
    if (!url) throw new BoardError("引用媒体不可用，请选择有效结果")
    return url
  })
  const expected = card.kind === "image" ? boardTemplateReferenceNames(card.draft, sources) : sources
  const submitted = card.kind === "image" ? boardTemplateReferenceNames(card.draft, input.snapshot.references) : input.snapshot.references
  if (JSON.stringify(BoardReference.array().parse(expected)) !== JSON.stringify(submitted))
    throw new BoardError("参考图已变化，请重新确认后发送")
  const prompt = (() => {
    try {
      if (JSON.stringify(card.draft.styleTemplate) !== JSON.stringify(input.snapshot.styleTemplate)) throw new BoardError("模板使用参数与当前草稿不一致")
      if (card.draft.styleTemplate) return boardTemplateContent(card.draft.styleTemplate, expected, true).prompt
      if (card.kind !== "image") return card.draft.prompt
      const prompt = boardPrompt(card.draft, expected, true).prompt
      if (prompt === input.snapshot.prompt) return prompt
      // Accepted legacy clients still submit numbered markers. Compare decoded
      // references before accepting them, rather than comparing marker spellings.
      return boardPrompt({ prompt: input.snapshot.prompt }, expected, true).prompt === prompt ? input.snapshot.prompt : prompt
    } catch (error) {
      throw new BoardError(error instanceof Error ? error.message : "引用标记已失效")
    }
  })()
  if (
    prompt.trim() !== input.snapshot.prompt.trim() ||
    JSON.stringify(card.draft.settings) !== JSON.stringify(input.snapshot.settings)
  )
    throw new BoardError("提交内容与当前草稿不一致")
  if (
    input.replacedGenerationID &&
    (card.currentGenerationID !== input.replacedGenerationID ||
      !["failed", "create_failed"].includes(generation(sessionID, input.replacedGenerationID).status))
  )
    throw new BoardError("待替换任务不是当前失败任务")
  return { input, board, card }
}

export function attachBoardGeneration(sessionID: string, input: BoardSubmission, generationID: string) {
  const board = getBoard(sessionID)
  if (board.revision !== input.revision) throw new BoardError("画板版本冲突", 409)
  const document: BoardDocument = {
    ...board.document,
    cards: board.document.cards.map((card) =>
      card.id !== input.cardID
        ? card
        : {
            ...card,
            currentGenerationID: generationID,
            taskLinks: [
              ...card.taskLinks.map((link) =>
                link.generationID === input.replacedGenerationID ? { ...link, visible: false } : link,
              ),
              { generationID, submissionID: input.submissionID, visible: true, snapshot: input.snapshot },
            ],
          },
    ),
  }
  Database.use((db) => {
    db.update(StudioBoardTable)
      .set({ document, revision: board.revision + 1, updated_at: Date.now() })
      .where(eq(StudioBoardTable.session_id, SessionID.make(sessionID)))
      .run()
    db.insert(StudioBoardSubmissionTable)
      .values({
        id: input.submissionID,
        session_id: SessionID.make(sessionID),
        card_id: input.cardID,
        generation_id: generationID,
      })
      .run()
  })
}

type ImportedMedia = { id: string; kind?: string; url: string; remoteUrl?: string }

// 资产库置入的来源：优先读同目录下仍存在的生成任务，原会话删除后回退到资产库的历史快照。
function importSource(generationID: string, mediaID: string) {
  const row = Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.id, generationID),
          eq(StudioGenerationTable.directory, Instance.directory),
          eq(StudioGenerationTable.status, "succeeded"),
        ),
      )
      .get(),
  )
  if (row) {
    const request = row.request as { input?: Record<string, unknown> & { referenceImages?: string[] }; task?: ImageGenerationTask }
    const references = generationImageReferences(request.input ?? {}, request.task)
    const input: Record<string, unknown> = { ...request.input, ...(references !== undefined ? { referenceImages: references } : {}) }
    const image = ((row.result as { images?: ImportedMedia[] } | undefined)?.images ?? []).find(
      (item) => item.id === mediaID,
    )
    return {
      provider: row.provider,
      capability: row.capability,
      prompt: typeof input.prompt === "string" ? input.prompt : "",
      styleModel: typeof input.styleModel === "string" ? input.styleModel : undefined,
      aspectRatio: typeof input.aspectRatio === "string" ? input.aspectRatio : undefined,
      count: input.count,
      input,
      image,
    }
  }
  const history = generationHistorySnapshot(Instance.directory, generationID)
  const provider = history?.provider === "jimeng" ? ("jimeng" as const) : ("internel" as const)
  const capability = (history?.capability ?? "image.generate") as StudioCapability
  const prompt = history?.prompt ?? ""
  const styleModel = history?.styleModel
  const aspectRatio = history?.aspectRatio
  return {
    provider,
    capability,
    prompt,
    styleModel,
    aspectRatio,
    count: undefined,
    // 历史快照不保留原始请求参数，按快照里有的字段重建。
    input: { capability, prompt, styleModel, aspectRatio },
    image: history?.images.find((item) => item.id === mediaID),
  }
}

// 资产库置入：把别的会话里已成功的生成任务在当前画布会话登记一份副本（只含选中的媒体），
// 与完整卡片草稿一起提交。副本属于当前会话，因此满足画布只能引用本会话任务的校验，
// 卡片此后与普通生成卡片完全一致。任务历史只能由服务端写入，保存画布时无法添加。
export function importBoardGeneration(
  sessionID: string,
  value: z.input<typeof BoardImport>,
) {
  const input = BoardImport.parse(value)
  return Database.transaction((db) => {
    const board = getBoard(sessionID)
    // Replays must be checked before revision/card validation: a lost response has
    // already changed both. Do not resurrect a card deleted after a successful import.
    const previous = db.select().from(StudioBoardSubmissionTable)
      .where(eq(StudioBoardSubmissionTable.id, input.submissionID)).get()
    if (previous) {
      const generation = db.select().from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, previous.generation_id)).get()
      const original = (generation?.request as { boardImport?: unknown } | undefined)?.boardImport
      if (previous.session_id !== sessionID || previous.card_id !== input.cardID ||
        JSON.stringify(original) !== JSON.stringify(input))
        throw new BoardError("提交标识已使用", 409)
      return { ...board, generationID: previous.generation_id }
    }
    if (board.revision !== input.revision) throw new BoardError("画板已被其他窗口更新，请重新加载后恢复修改", 409)
    const existing = board.document.cards.find((item) => item.id === input.cardID)
    if (!existing && board.document.cards.length >= BOARD_CARD_LIMIT) throw new BoardError("画布最多支持 500 张卡片")
    if (!existing && board.document.removedCardIDs.includes(input.cardID)) throw new BoardError("置入目标卡片已被删除")
    const card = existing ?? (input.position && newBoardCard(input.cardID, "image", input.position))
    const defaults = BoardSettings.parse({})
    if (!card || card.kind !== "image" || card.uploadedImage || card.mediaSource || card.initialMedia ||
      card.operation || card.regeneration || card.taskLinks.length || card.currentGenerationID || card.cover || card.preview ||
      card.continuation || card.draft.styleTemplate || card.draft.prompt.trim() || card.draft.mentions?.length || card.draft.assets.length ||
      card.draft.references?.length || board.document.draftEdges.some((edge) => edge.targetID === card.id) ||
      Object.entries(defaults).some(([key, value]) => card.draft.settings[key as keyof typeof card.draft.settings] !== value) ||
      Object.keys(card.draft.settings).some((key) => !(key in defaults)))
      throw new BoardError("置入目标必须是空白的图片草稿卡片")
    const source = importSource(input.generationID, input.mediaID)
    const image = source.image
    if (!image || image.kind === "video") throw new BoardError("引用媒体不可用，请选择有效结果")
    if (source.capability !== "image.generate") throw new BoardError("请选择普通生图素材")
    const uploads = path.resolve(Instance.directory, ".octo", sessionID, "uploads")
    input.assets.forEach((asset) => {
      const resolved = path.resolve(Instance.directory, asset.url)
      if (asset.role !== "reference" || !resolved.startsWith(uploads + path.sep) ||
        !existsSync(resolved) || !realpathSync(resolved).startsWith(realpathSync(uploads) + path.sep))
        throw new BoardError("上传素材不属于当前会话")
      const stat = statSync(resolved)
      if (!stat.isFile() || !stat.size || stat.size > BOARD_IMAGE_MAX_BYTES ||
        !["image/png", "image/jpeg", "image/webp"].includes(sniffAttachmentMime(readFileSync(resolved), "")))
        throw new BoardError("请选择 10MB 以内的 PNG、JPG 或 WebP 图片")
    })

    const parsed = BoardSettings.safeParse({
      ...source.input,
      styleModel: source.styleModel,
      aspectRatio: source.aspectRatio,
      count: source.count,
    })
    const extra = "extra" in source.input && source.input.extra && typeof source.input.extra === "object" ? source.input.extra as Record<string, unknown> : undefined
    const names = Array.isArray(extra?.referenceImageNames) ? extra.referenceImageNames : []
    const usage = restoreStyleTemplateUsage({ input: source.input }, input.styleTemplate?.definition)
    if (templateUsageMetadata({ input: source.input }) && !usage) throw new BoardError("原任务模板不可用，无法恢复模板输入")
    if (JSON.stringify(usage) !== JSON.stringify(input.styleTemplate)) throw new BoardError("导入模板参数与原任务不一致")
    const draft = BoardDraft.parse({ ...(usage ? { styleTemplate: usage } : {}), prompt: usage?.input.custom ?? source.prompt, settings: parsed.success ? parsed.data : {}, assets: input.assets.map((asset, index) => ({
      ...asset, name: typeof names[index] === "string" && names[index] ? names[index] : asset.name,
    })) })
    const references = boardDraftReferences({ ...emptyBoard(), cards: [{ ...card, draft }] }, card.id, () => undefined)
    const templateContent = draft.styleTemplate && boardTemplateContent(draft.styleTemplate, references, true)
    if (templateContent && templateContent.prompt !== source.prompt.trim()) throw new BoardError("原任务模板配置已变化，无法完整恢复")
    if (draft.styleTemplate && templateContent) {
      draft.styleTemplate = { ...draft.styleTemplate, input: templateContent.input, mentions: templateContent.mentions }
      draft.prompt = templateContent.input.custom
      draft.mentions = templateContent.mentions.custom
    }
    if (input.assets.length > boardReferenceLimit(draft.settings.styleModel))
      throw new BoardError("参考图数量超过模型上限")
    const generationID = crypto.randomUUID()
    const now = Date.now()
    db.insert(StudioGenerationTable)
      .values({
        id: generationID,
        session_id: SessionID.make(sessionID),
        directory: Instance.directory,
        // 副本不对应任何对话消息：使用全新 ID，避免缩略图回写等功能改到原会话的消息。
        assistant_message_id: MessageID.ascending(),
        tool_part_id: PartID.ascending(),
        provider: source.provider,
        capability: source.capability,
        status: "succeeded",
        progress: 100,
        request: {
          input: { ...source.input, importedFrom: { generationID: input.generationID, mediaID: image.id } },
          boardImport: input,
        },
        result: {
          id: generationID,
          status: "succeeded",
          capability: source.capability,
          prompt: source.prompt,
          images: [image],
        },
        next_poll_at: Number.MAX_SAFE_INTEGER,
        completed_at: now,
        time_created: now,
        time_updated: now,
      })
      .run()
    // 副本不是新的资产：登记到补录排除名单，避免资产库补录时出现同一张图的重复条目。
    db.insert(StudioHistoryExcludedTable)
      .values({ media_id: `imported-${generationID}`, directory: Instance.directory, generation_id: generationID })
      .onConflictDoNothing()
      .run()

    const document: BoardDocument = {
      ...board.document,
      cards: (existing ? board.document.cards : [...board.document.cards, card]).map((item) =>
        item.id !== input.cardID
          ? item
          : {
              ...item,
              draft,
              cover: { generationID, mediaID: image.id },
              preview: { generationID, mediaID: image.id },
              currentGenerationID: generationID,
              taskLinks: [
                ...item.taskLinks,
                {
                  generationID,
                  submissionID: input.submissionID,
                  visible: true,
                  snapshot: BoardSnapshot.parse({
                    prompt: templateContent?.prompt ?? draft.prompt,
                    ...(draft.styleTemplate ? { styleTemplate: draft.styleTemplate } : {}),
                    settings: draft.settings,
                    references,
                  }),
                },
              ],
            },
      ),
    }
    // Match the database JSON representation, including optional nested template fields.
    // Effect's JSON codec rejects undefined properties even though JSON.stringify omits them.
    const persisted: BoardDocument = JSON.parse(JSON.stringify(document))
    db.insert(StudioBoardTable)
      .values({ session_id: SessionID.make(sessionID), directory: Instance.directory,
        document: persisted, revision: board.revision + 1, updated_at: now })
      .onConflictDoUpdate({ target: StudioBoardTable.session_id,
        set: { document: persisted, revision: board.revision + 1, updated_at: now } })
      .run()
    db.insert(StudioBoardSubmissionTable)
      .values({
        id: input.submissionID,
        session_id: SessionID.make(sessionID),
        card_id: input.cardID,
        generation_id: generationID,
      })
      .run()
    db.update(SessionTable)
      .set({ time_updated: now })
      .where(eq(SessionTable.id, SessionID.make(sessionID)))
      .run()
    return { sessionID, revision: board.revision + 1, document: persisted, generationID }
  })
}

export function boardRebootOperation(
  sessionID: string,
  generationID: string,
  providerTaskID: string,
  operationID: string,
  canStart = true,
  baseline?: typeof StudioBoardOperationTable.$inferInsert.execution_baseline,
) {
  boardSession(sessionID)
  return Database.transaction((db) => {
    const previous = db
      .select()
      .from(StudioBoardOperationTable)
      .where(eq(StudioBoardOperationTable.id, operationID))
      .get()
    if (previous) {
      if (previous.session_id !== sessionID || previous.generation_id !== generationID)
        throw new BoardError("重启操作不属于当前任务", 409)
      if (previous.status === "rejected") throw new BoardError(previous.error ?? "上次重启已被拒绝，请重新操作")
      if (previous.status === "completed" || previous.provider_task_id !== providerTaskID) return "replay" as const
      return "pending" as const
    }
    if (!canStart) throw new BoardError("当前任务不支持重新生成")
    const cards = getBoard(sessionID).document.cards.filter((card) =>
      card.taskLinks.some((link) => link.visible && link.generationID === generationID),
    )
    if (!cards.length) throw new BoardError("该任务已不在画布可见关联中")
    assertBoardCardsAvailable(sessionID, cards)
    db.insert(StudioBoardOperationTable)
      .values({
        id: operationID,
        session_id: SessionID.make(sessionID),
        generation_id: generationID,
        provider_task_id: providerTaskID,
        execution_baseline: baseline,
        status: "pending",
      })
      .run()
    return "new" as const
  })
}

export function finishBoardReboot(operationID: string, error?: string) {
  Database.use((db) =>
    db
      .update(StudioBoardOperationTable)
      .set({ status: error ? "rejected" : "completed", error: error ?? null })
      .where(eq(StudioBoardOperationTable.id, operationID))
      .run(),
  )
}

export * as StudioBoard from "./studio-board-service"
