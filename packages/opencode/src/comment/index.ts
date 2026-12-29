import { Effect, Schema, Context, Layer } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import path from "path"
import * as Log from "@opencode-ai/core/util/log"
import { Instance, type InstanceContext } from "@/project/instance"
import * as InstanceState from "@/effect/instance-state"

const log = Log.create({ service: "comment" })

const CommentPosition = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  w: Schema.Number,
  h: Schema.Number,
})

const CommentAttachment = Schema.Struct({
  id: Schema.String,
  filename: Schema.String,
  mime: Schema.String,
  size: Schema.Number,
  filePath: Schema.String,
  uploadedAt: Schema.Number,
})

const FileComment = Schema.Struct({
  id: Schema.String,
  filePath: Schema.String,
  elementId: Schema.String,
  selector: Schema.String,
  contentSignature: Schema.optional(Schema.String),
  nativeId: Schema.optional(Schema.String),
  label: Schema.String,
  text: Schema.String,
  position: CommentPosition,
  htmlHint: Schema.String,
  note: Schema.String,
  attachments: Schema.optional(Schema.Array(CommentAttachment)),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  commenterAccount: Schema.optional(Schema.String),
  commenterName: Schema.optional(Schema.String),
  commenterAvatar: Schema.optional(Schema.String),
  /** 线程消息（画布直接编辑改版）；存量单条 note 在 load 时平移为 msgs[0] */
  msgs: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        who: Schema.String,
        text: Schema.String,
        at: Schema.optional(Schema.Boolean),
        t: Schema.Number,
        state: Schema.optional(Schema.String),
        edited: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  resolved: Schema.optional(Schema.Boolean),
  resolvedAt: Schema.optional(Schema.Number),
  resolvedBy: Schema.optional(Schema.String),
  /** 模块名（全部评论分组用） */
  section: Schema.optional(Schema.String),
})

export type CommentAttachment = Schema.Schema.Type<typeof CommentAttachment>
export type FileComment = Schema.Schema.Type<typeof FileComment>
export type CommentPosition = Schema.Schema.Type<typeof CommentPosition>

// scope="project" (代码类型工作区): 标注不随 session 隔离,统一存 <项目>/.octo/comments/<safeName>/。
// 缺省 (session scope): 存 <项目>/.octo/<sessionId>/comments/<safeName>/ (原行为)。
export type CommentScope = "project"

type Interface = {
  load: (sessionId: string, filePath: string, scope?: CommentScope) => Effect.Effect<FileComment[], PlatformError, AppFileSystem.Service>
  save: (sessionId: string, filePath: string, comment: FileComment, scope?: CommentScope) => Effect.Effect<void, PlatformError, AppFileSystem.Service>
  delete: (sessionId: string, filePath: string, commentId: string, scope?: CommentScope) => Effect.Effect<void, PlatformError, AppFileSystem.Service>
  uploadAttachment: (sessionId: string, filePath: string, commentId: string, file: { sourceFilePath: string; filename: string; mime: string; size: number }, scope?: CommentScope) => Effect.Effect<CommentAttachment, PlatformError, AppFileSystem.Service>
  deleteAttachment: (sessionId: string, filePath: string, commentId: string, attachmentId: string, scope?: CommentScope) => Effect.Effect<void, PlatformError, AppFileSystem.Service>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Comment") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service

const getCommentsFilePath = (sessionId: string, commentFilePath: string, instance: InstanceContext, scope?: CommentScope): string => {
  const safeFolderName = commentFilePath.replace(/[/\\]/g, "_")

  return path.join(
    instance.directory,
    ".octo",
    ...(scope === "project" ? [] : [sessionId]),
    "comments",
    safeFolderName,
    "comments.json"
  )
}

const getAttachmentDir = (sessionId: string, commentFilePath: string, commentId: string, instance: InstanceContext, scope?: CommentScope): string => {
  const safeFolderName = commentFilePath.replace(/[/\\]/g, "_")

  return path.join(
    instance.directory,
    ".octo",
    ...(scope === "project" ? [] : [sessionId]),
    "comments",
    safeFolderName,
    commentId
  )
}

const load = Effect.fn("Comment.load")(function* (sessionId: string, commentFilePath: string, scope?: CommentScope) {
  const instance = yield* InstanceState.context
  const commentsPath = getCommentsFilePath(sessionId, commentFilePath, instance, scope)
  
  const exists = yield* fs.exists(commentsPath)
  if (!exists) {
    log.debug("Comments file does not exist", { path: commentsPath })
    return []
  }

  const content = yield* fs.readFileString(commentsPath)
  const comments = yield* Effect.sync(() => JSON.parse(content) as FileComment[]).pipe(
    Effect.catch((err) => {
      log.warn("Failed to parse comments file, resetting", { path: commentsPath, error: String(err) })
      return Effect.gen(function* () {
        yield* fs.remove(commentsPath).pipe(Effect.catch(() => Effect.void))
        return []
      })
    })
  )

  // 存量单条评论平移为线程（msgs[0]），向后兼容；写回 note = msgs[0].text 维持旧客户端可读
  const migrated = comments.map((c) => {
    if (c.msgs && c.msgs.length > 0) return c
    return {
      ...c,
      msgs: [
        {
          id: `${c.id}-m0`,
          who: c.commenterName || "me",
          text: c.note || c.text,
          at: false,
          t: c.createdAt,
        },
      ],
    } satisfies FileComment
  })

  log.debug("Loaded comments", { count: migrated.length, path: commentsPath })
  return migrated
})

const save = Effect.fn("Comment.save")(function* (sessionId: string, commentFilePath: string, comment: FileComment, scope?: CommentScope) {
  const instance = yield* InstanceState.context
  const commentsPath = getCommentsFilePath(sessionId, commentFilePath, instance, scope)

  const comments = yield* load(sessionId, commentFilePath, scope)
  const mutableComments = [...comments]
  
  const now = Date.now()
  const index = mutableComments.findIndex(c => c.id === comment.id)
  
  if (index >= 0) {
    mutableComments[index] = { ...comment, updatedAt: now }
  } else {
    mutableComments.push({ ...comment, createdAt: now, updatedAt: now })
  }

  const commentsDir = path.dirname(commentsPath)
  yield* fs.makeDirectory(commentsDir, { recursive: true })
  
  yield* fs.writeFileString(commentsPath, JSON.stringify(mutableComments, null, 2))
})

const deleteComment = Effect.fn("Comment.delete")(function* (sessionId: string, commentFilePath: string, commentId: string, scope?: CommentScope) {
  const instance = yield* InstanceState.context
  const commentsPath = getCommentsFilePath(sessionId, commentFilePath, instance, scope)

  const comments = yield* load(sessionId, commentFilePath, scope)
  const filtered = comments.filter(c => c.id !== commentId)

  yield* fs.writeFileString(commentsPath, JSON.stringify(filtered, null, 2))

  const attachmentDir = getAttachmentDir(sessionId, commentFilePath, commentId, instance, scope)
  const attachExists = yield* fs.exists(attachmentDir)
  if (attachExists) {
    yield* fs.remove(attachmentDir, { recursive: true })
    log.debug("Deleted attachment directory", { dir: attachmentDir })
  }
  
  log.debug("Deleted comment", { id: commentId })
})

const uploadAttachment = Effect.fn("Comment.uploadAttachment")(function* (
  sessionId: string,
  commentFilePath: string,
  commentId: string,
  file: { sourceFilePath: string; filename: string; mime: string; size: number },
  scope?: CommentScope,
) {
  const instance = yield* InstanceState.context
  const attachmentDir = getAttachmentDir(sessionId, commentFilePath, commentId, instance, scope)
  yield* fs.makeDirectory(attachmentDir, { recursive: true })
  
  const attachmentId = crypto.randomUUID()
  const ext = path.extname(file.filename)
  const attachmentFilename = `${attachmentId}${ext}`
  const attachmentPath = path.join(attachmentDir, attachmentFilename)
  
  yield* fs.copyFile(file.sourceFilePath, attachmentPath)
  
  const relativePath = path.relative(instance.directory, attachmentPath)
  
  const attachment: CommentAttachment = {
    id: attachmentId,
    filename: file.filename,
    mime: file.mime,
    size: file.size,
    filePath: relativePath,
    uploadedAt: Date.now()
  }
  
  const comments = yield* load(sessionId, commentFilePath, scope)
  const mutableComments = [...comments]
  const commentIndex = mutableComments.findIndex(c => c.id === commentId)

  if (commentIndex >= 0) {
    const comment = mutableComments[commentIndex]
    const mutableAttachments = [...(comment.attachments || [])]
    mutableAttachments.push(attachment)
    mutableComments[commentIndex] = { ...comment, attachments: mutableAttachments }

    const commentsPath = getCommentsFilePath(sessionId, commentFilePath, instance, scope)
    yield* fs.writeFileString(commentsPath, JSON.stringify(mutableComments, null, 2))
  }
  
  log.debug("Uploaded attachment", { 
    attachmentId, 
    filename: file.filename, 
    size: file.size,
    sourcePath: file.sourceFilePath,
    destPath: attachmentPath 
  })
  
  return attachment
})

const deleteAttachment = Effect.fn("Comment.deleteAttachment")(function* (
  sessionId: string,
  commentFilePath: string,
  commentId: string,
  attachmentId: string,
  scope?: CommentScope,
) {
  const instance = yield* InstanceState.context
  const attachmentDir = getAttachmentDir(sessionId, commentFilePath, commentId, instance, scope)

  const files = yield* fs.readDirectory(attachmentDir)
  const attachmentFile = files.find((f: string) => f.startsWith(attachmentId))

  if (attachmentFile) {
    const attachmentPath = path.join(attachmentDir, attachmentFile)
    yield* fs.remove(attachmentPath)
    log.debug("Deleted attachment file", { path: attachmentPath })
  }

  const comments = yield* load(sessionId, commentFilePath, scope)
  const mutableComments = [...comments]
  const commentIndex = mutableComments.findIndex(c => c.id === commentId)

  if (commentIndex >= 0) {
    const comment = mutableComments[commentIndex]
    const filteredAttachments = (comment.attachments || []).filter((a: CommentAttachment) => a.id !== attachmentId)
    mutableComments[commentIndex] = { ...comment, attachments: filteredAttachments }

    const commentsPath = getCommentsFilePath(sessionId, commentFilePath, instance, scope)
    yield* fs.writeFileString(commentsPath, JSON.stringify(mutableComments, null, 2))
  }
  
  log.debug("Deleted attachment", { attachmentId, commentId })
})

    return Service.of({
      load,
      save,
      delete: deleteComment,
      uploadAttachment,
      deleteAttachment
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(AppFileSystem.defaultLayer))

export * as Comment from "."