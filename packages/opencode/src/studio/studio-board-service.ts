import path from "node:path"
import z from "zod"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import {
  BoardDocument,
  BoardReference,
  BoardSubmission,
  boardEdgeError,
  boardFrameSourceCount,
  boardDraftReferences,
  boardGenerationError,
  boardImageOperationName,
  emptyBoard,
  boardCardMediaRef,
  BOARD_IMAGE_MAX_BYTES,
} from "@opencode-ai/core/studio-board"
import { selectBoardThumbnail } from "@opencode-ai/core/studio-board-thumbnail"
import { sniffAttachmentMime } from "@/util/media"
import { and, eq, inArray, Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { Instance } from "@/project/instance"
import { StudioBoardTable, StudioBoardSubmissionTable, StudioBoardOperationTable } from "./studio-board.sql"
import { StudioGenerationTable } from "./studio-generation.sql"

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
        document: StudioBoardTable.document,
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
  ).map((row) => ({ ...row, document: row.document ? BoardDocument.parse(row.document) : emptyBoard() }))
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

function media(sessionID: string, ref: { generationID: string; mediaID: string }) {
  const row = generation(sessionID, ref.generationID)
  const images = row.result?.images
  const image = Array.isArray(images)
    ? (images.find(
        (item: unknown) => typeof item === "object" && item !== null && "id" in item && item.id === ref.mediaID,
      ) as { id: string; kind?: string; url: string; remoteUrl?: string } | undefined)
    : undefined
  if (row.status !== "succeeded" || !image) throw new BoardError("引用媒体不可用，请选择有效结果")
  return image
}

function referenceMedia(sessionID: string, document: BoardDocument, ref: BoardReference) {
  if (ref.generationID) return media(sessionID, ref)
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
    if (typeof value === "object" && value !== null && "schemaVersion" in value && value.schemaVersion === 1) {
      const stored = db
        .select({ document: StudioBoardTable.document })
        .from(StudioBoardTable)
        .where(eq(StudioBoardTable.session_id, SessionID.make(sessionID)))
        .get()
      if (stored?.document.schemaVersion === 2) throw new BoardError("画布格式已升级，请更新客户端后重新打开", 409)
    }
    const restored = document.restoreRequests.map((request) => {
      const archived = previous.document.archivedCards.find(
        (item) => item.card.id === request.cardID && item.token === request.token,
      )
      if (
        !archived ||
        !document.cards.some((card) => card.id === request.cardID) ||
        previous.document.cards.some((card) => card.id === request.cardID)
      )
        throw new BoardError("删除恢复凭据无效，请重新加载画布")
      return archived.card
    })
    const known = [...previous.document.cards, ...restored]
    if (
      new Set(document.cards.map((card) => card.id)).size !== document.cards.length ||
      new Set(document.draftEdges.map((edge) => edge.id)).size !== document.draftEdges.length
    )
      throw new BoardError("画板存在重复标识")
    known.forEach((old) => {
      const card = document.cards.find((item) => item.id === old.id)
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
            ["creating", "queued", "running", "abnormal"].includes(generation(sessionID, link.generationID).status) ||
            previous.pendingReboots.some((operation) => operation.generationID === link.generationID),
        )
      )
        throw new BoardError("请先确认活动任务结束再移除卡片")
    })
    document.cards.forEach((card) => {
      if (!known.some((old) => old.id === card.id) && card.taskLinks.length)
        throw new BoardError("新卡片不能导入历史任务")
      if (["firstFrame", "lastFrame"].some((role) => boardFrameSourceCount(document, card.id, role) > 1))
        throw new BoardError("同一帧槽位不能存在多个来源")
      const uploads = path.join(Instance.directory, ".octo", sessionID, "uploads")
      if (card.initialMedia) {
        if (card.uploadedImage || card.mediaSource || !card.initialMedia.generationID)
          throw new BoardError("初始媒体来源无效")
        const initial = media(sessionID, card.initialMedia)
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
          card.draft.prompt ||
          card.draft.assets.length ||
          card.draft.references?.length
        )
          throw new BoardError("结果素材不能包含生成任务或输入草稿")
        const source = media(sessionID, card.mediaSource)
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
          card.draft.prompt ||
          card.draft.assets.length ||
          card.draft.references?.length
        )
          throw new BoardError("上传图片卡片不能包含生成任务或输入草稿")
        const resolved = path.resolve(Instance.directory, card.uploadedImage.url)
        if (!resolved.startsWith(uploads + path.sep)) throw new BoardError("上传图片不属于当前会话")
        if (!known.some((old) => old.id === card.id)) {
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
      if (card.regeneration && !known.some((old) => old.id === card.id)) {
        const origin = previous.document.cards.find((item) => item.id === card.regeneration!.sourceID)
        const link = origin?.taskLinks.find(
          (item) => item.visible && item.generationID === card.regeneration!.generationID,
        )
        if (!link || origin?.kind !== card.kind || generation(sessionID, link.generationID).status !== "succeeded")
          throw new BoardError("再次生成来源任务不可用")
        if (
          JSON.stringify(card.regeneration.snapshot) !== JSON.stringify(link.snapshot) ||
          card.draft.prompt !== link.snapshot.prompt ||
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
                  role:
                    card.kind === "video" && original.role !== "reference" && reference.role !== "reference"
                      ? original.role
                      : reference.role,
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
        const origin = document.cards.find((item) => item.id === card.operation!.source.sourceID)
        // A saved operation retains its immutable source snapshot after the source card is removed.
        if (
          card.operation.source.generationID ||
          origin ||
          (!card.regeneration && !known.some((old) => old.id === card.id))
        ) {
          const source = referenceMedia(sessionID, document, card.operation.source)
          if ((source.kind ?? "image") !== "image" || (source.remoteUrl ?? source.url) !== card.operation.source.image)
            throw new BoardError(`${name}来源图片不一致`)
        }
        if (!card.regeneration && !known.some((old) => old.id === card.id)) {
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
          if ((media(sessionID, ref).kind ?? "image") !== card.kind) throw new BoardError("媒体类型与卡片不匹配")
        })
    })
    document.draftEdges.forEach((edge, index) => {
      const error = boardEdgeError(
        { ...document, draftEdges: document.draftEdges.slice(0, index) },
        edge.sourceID,
        edge.targetID,
        edge.role,
        edge.purpose,
        edge.reference,
      )
      if (error) throw new BoardError(error)
      if (edge.reference) {
        const source = document.cards.find((card) => card.id === edge.sourceID)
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
        const image = referenceMedia(sessionID, document, edge.reference)
        if ((image.kind ?? "image") !== "image" || (image.remoteUrl ?? image.url) !== edge.reference.image)
          throw new BoardError("固定引用图片不一致")
      }
    })
    const members = document.groups.flatMap((group) => group.cardIDs)
    if (
      new Set(document.groups.map((group) => group.id)).size !== document.groups.length ||
      new Set(members).size !== members.length ||
      members.some((id) => !document.cards.some((card) => card.id === id))
    )
      throw new BoardError("编组成员或标识无效")
    if (document.canvasCover) {
      const cover = document.canvasCover
      const source = document.cards.find((card) => card.id === cover.cardID)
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
      if (cover.generationID && (media(sessionID, cover).kind ?? "image") !== "image")
        throw new BoardError("画布封面必须是图片")
    }
    const removed = [
      ...new Set([
        ...previous.document.removedCardIDs,
        ...document.removedCardIDs,
        ...previous.document.cards
          .filter((card) => !document.cards.some((item) => item.id === card.id))
          .map((card) => card.id),
      ]),
    ].filter((id) => !restored.some((card) => card.id === id))
    if (document.cards.some((card) => removed.includes(card.id))) throw new BoardError("已移除卡片不能被旧草稿恢复")
    document.removedCardIDs = removed
    document.archivedCards = [
      ...previous.document.archivedCards.filter((item) => !restored.some((card) => card.id === item.card.id)),
      ...previous.document.cards
        .filter((card) => !document.cards.some((item) => item.id === card.id))
        .map((card) => ({ token: crypto.randomUUID(), card })),
    ].slice(-15000)
    document.restoreRequests = []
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

export function validateBoardSubmission(sessionID: string, value: unknown) {
  const input = BoardSubmission.parse(value)
  const board = getBoard(sessionID)
  if (board.revision !== input.revision) throw new BoardError("画板已更新，请重新保存后发送", 409)
  const card = board.document.cards.find((item) => item.id === input.cardID)
  if (!card) throw new BoardError("卡片不存在")
  if (card.uploadedImage) throw new BoardError("上传图片卡片不支持生成任务")
  if (card.mediaSource) throw new BoardError("结果素材不支持生成任务")
  const busy = Database.use((db) =>
    db
      .select({ id: StudioGenerationTable.id })
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioGenerationTable.status, ["creating", "queued", "running", "abnormal"]),
        ),
      )
      .get(),
  )
  if (busy) throw new BoardError("当前会话仍有活动任务，请等待或核对状态", 409)
  const pending = Database.use((db) =>
    db
      .select({ id: StudioBoardOperationTable.id })
      .from(StudioBoardOperationTable)
      .where(
        and(
          eq(StudioBoardOperationTable.session_id, SessionID.make(sessionID)),
          eq(StudioBoardOperationTable.status, "pending"),
        ),
      )
      .get(),
  )
  if (pending) throw new BoardError("已有重启操作等待核对", 409)
  const error = boardGenerationError(card.kind, input.snapshot)
  if (error) throw new BoardError(error)
  if (JSON.stringify(card.operation) !== JSON.stringify(input.snapshot.operation))
    throw new BoardError("变清晰参数与提交快照不一致")
  if (
    card.draft.prompt.trim() !== input.snapshot.prompt.trim() ||
    JSON.stringify(card.draft.settings) !== JSON.stringify(input.snapshot.settings)
  )
    throw new BoardError("提交内容与当前草稿不一致")
  const expected = boardDraftReferences(board.document, card.id, (source) => {
    if (source?.uploadedImage) return source.uploadedImage.url
    const ref = source && boardCardMediaRef(source)
    if (!ref) throw new BoardError("来源封面不存在")
    const image = media(sessionID, ref)
    const url = image.remoteUrl ?? image.url
    if (!url) throw new BoardError("引用媒体不可用，请选择有效结果")
    return url
  })
  if (JSON.stringify(BoardReference.array().parse(expected)) !== JSON.stringify(input.snapshot.references))
    throw new BoardError("参考图已变化，请重新确认后发送")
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
    const busy = db
      .select({ id: StudioGenerationTable.id })
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioGenerationTable.status, ["creating", "queued", "running", "abnormal"]),
        ),
      )
      .get()
    if (busy) throw new BoardError("当前会话仍有活动任务", 409)
    const pending = db
      .select()
      .from(StudioBoardOperationTable)
      .where(
        and(
          eq(StudioBoardOperationTable.session_id, SessionID.make(sessionID)),
          eq(StudioBoardOperationTable.status, "pending"),
        ),
      )
      .get()
    if (pending) throw new BoardError("已有重启操作等待核对", 409)
    const linked = getBoard(sessionID).document.cards.some((card) =>
      card.taskLinks.some((link) => link.visible && link.generationID === generationID),
    )
    if (!linked) throw new BoardError("该任务已不在画布可见关联中")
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
