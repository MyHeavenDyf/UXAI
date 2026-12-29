import { Hono } from "hono"
import { createMiddleware } from "hono/factory"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import { runRequest } from "./trace"
import { lazy } from "@/util/lazy"
import { Effect } from "effect"
import { Comment, type CommentAttachment } from "@/comment"

const CommentPositionSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
})

const CommentAttachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mime: z.string(),
  size: z.number(),
  filePath: z.string(),
  uploadedAt: z.number(),
})

const CommentMsgSchema = z.object({
  id: z.string(),
  who: z.string(),
  text: z.string(),
  at: z.boolean().optional(),
  t: z.number(),
  state: z.string().optional(),
  edited: z.boolean().optional(),
})

const FileCommentSchema = z.object({
  id: z.string(),
  filePath: z.string(),
  elementId: z.string(),
  selector: z.string(),
  contentSignature: z.string().optional(),
  nativeId: z.string().optional(),
  label: z.string(),
  text: z.string(),
  position: CommentPositionSchema,
  htmlHint: z.string(),
  note: z.string(),
  attachments: z.array(CommentAttachmentSchema).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  commenterAccount: z.string().optional(),
  commenterName: z.string().optional(),
  commenterAvatar: z.string().optional(),
  // 画布直接编辑改版：线程字段（与 httpapi/groups/comment.ts 对齐——漏写会被 zod 剥离）
  msgs: z.array(CommentMsgSchema).optional(),
  resolved: z.boolean().optional(),
  resolvedAt: z.number().optional(),
  resolvedBy: z.string().optional(),
  section: z.string().optional(),
})

// scope=project(代码工作区)时 sessionId 可缺省(标注按项目级存储);否则必填。
// 直接内联各字段的 z.object(...).refine(...) 写法(泛型封装会让 refine 回调的类型推导失效)。
const scopeRefine = (v: { sessionId?: string; scope?: "project" }) => v.scope === "project" || !!v.sessionId
const SCOPE_REFINE_MESSAGE = "sessionId is required unless scope=project"

// Accept the pre-rename `filePath` field name by rewriting it to
// `commentFilePath` before validation. Keeping the rewrite out of the zod
// schemas means the alias never leaks into the OpenAPI/SDK surface.
const legacyCommentFilePathAlias = createMiddleware(async (c, next) => {
  const contentType = c.req.header("Content-Type") ?? ""
  const json = /^application\/(?:[a-z0-9.-]+\+)?json/i.test(contentType)
  const url = new URL(c.req.url)
  const queryAlias = url.searchParams.get("filePath")
  const queryRewritten = queryAlias !== null && !url.searchParams.has("commentFilePath")
  if (queryRewritten) url.searchParams.set("commentFilePath", queryAlias)

  let body: string | undefined
  let changed = queryRewritten
  if (json) {
    body = await c.req.raw.clone().text()
    try {
      const data = JSON.parse(body) as Record<string, unknown>
      if (data && typeof data === "object" && typeof data.filePath === "string" && typeof data.commentFilePath !== "string") {
        data.commentFilePath = data.filePath
        body = JSON.stringify(data)
        changed = true
      }
    } catch {
      // Malformed JSON: leave it for the validator to report.
    }
  }

  if (changed) {
    const headers = new Headers(c.req.raw.headers)
    if (body !== undefined) headers.delete("content-length")
    c.req.raw = new Request(url.toString(), { method: c.req.raw.method, headers, body })
  }
  await next()
})

export const CommentRoutes = lazy(() =>
  new Hono()
    .use(legacyCommentFilePathAlias)
    .get(
      "/file",
      describeRoute({
        summary: "Load comments for artifact file",
        description: "Load all comments associated with an artifact file from .comments.json",
        operationId: "comment.load",
        responses: {
          200: {
            description: "Comments loaded successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  comments: z.array(FileCommentSchema),
                })),
              },
            },
          },
        },
      }),
      validator("query", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        scope: z.enum(["project"]).optional(),
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { sessionId, commentFilePath, scope } = c.req.valid("query")

        return runRequest("comment.load", c, Effect.gen(function* () {
          const comment = yield* Comment.Service
          const comments = yield* comment.load(sessionId ?? "", commentFilePath, scope)

          return c.json({ comments })
        }))
      }
    )
    .post(
      "/file",
      describeRoute({
        summary: "Save comment",
        description: "Create or update a comment for an artifact file",
        operationId: "comment.save",
        responses: {
          200: {
            description: "Comment saved successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  ok: z.boolean(),
                })),
              },
            },
          },
        },
      }),
      validator("json", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        scope: z.enum(["project"]).optional(),
        comment: FileCommentSchema,
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { sessionId, commentFilePath, comment, scope } = c.req.valid("json")

        return runRequest("comment.save", c, Effect.gen(function* () {
          const commentService = yield* Comment.Service
          yield* commentService.save(sessionId ?? "", commentFilePath, comment, scope)

          return c.json({ ok: true })
        }))
      }
    )
    .delete(
      "/file",
      describeRoute({
        summary: "Delete comment",
        description: "Delete a comment and its attachments",
        operationId: "comment.delete",
        responses: {
          200: {
            description: "Comment deleted successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  ok: z.boolean(),
                })),
              },
            },
          },
        },
      }),
      validator("query", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        commentId: z.string(),
        scope: z.enum(["project"]).optional(),
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { sessionId, commentFilePath, commentId, scope } = c.req.valid("query")

        return runRequest("comment.delete", c, Effect.gen(function* () {
          const comment = yield* Comment.Service
          yield* comment.delete(sessionId ?? "", commentFilePath, commentId, scope)

          return c.json({ ok: true })
        }))
      }
    )
    // Legacy path (commentId as a path param) kept for backward compatibility;
    // hidden from the OpenAPI document.
    .delete(
      "/file/:commentId",
      describeRoute({
        hide: true,
        summary: "Delete comment (legacy path)",
        description: "Delete a comment using the pre-rename path parameter.",
        operationId: "comment.deleteLegacy",
        responses: {
          200: {
            description: "Comment deleted successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  ok: z.boolean(),
                })),
              },
            },
          },
        },
      }),
      validator("param", z.object({
        commentId: z.string(),
      })),
      validator("query", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        scope: z.enum(["project"]).optional(),
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { commentId } = c.req.valid("param")
        const { sessionId, commentFilePath, scope } = c.req.valid("query")

        return runRequest("comment.deleteLegacy", c, Effect.gen(function* () {
          const comment = yield* Comment.Service
          yield* comment.delete(sessionId ?? "", commentFilePath, commentId, scope)

          return c.json({ ok: true })
        }))
      }
    )
    .post(
      "/file/attachment",
      describeRoute({
        summary: "Upload comment attachment",
        description: "Upload an attachment file for a comment (copy from source path)",
        operationId: "comment.uploadAttachment",
        responses: {
          200: {
            description: "Attachment uploaded successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  ok: z.boolean(),
                  attachment: CommentAttachmentSchema.optional(),
                })),
              },
            },
          },
        },
      }),
      validator("json", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        scope: z.enum(["project"]).optional(),
        commentId: z.string(),
        sourceFilePath: z.string(),
        filename: z.string(),
        mime: z.string(),
        size: z.number(),
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { sessionId, commentFilePath, commentId, sourceFilePath, filename, mime, size, scope } = c.req.valid("json")

        return runRequest("comment.uploadAttachment", c, Effect.gen(function* () {
          const comment = yield* Comment.Service

          const attachment = yield* comment.uploadAttachment(sessionId ?? "", commentFilePath, commentId, {
            sourceFilePath,
            filename,
            mime,
            size,
          }, scope)

          return c.json({ ok: true, attachment })
        }))
      }
    )
    .delete(
      "/file/attachment/:attachmentId",
      describeRoute({
        summary: "Delete comment attachment",
        description: "Delete an attachment file from a comment",
        operationId: "comment.deleteAttachment",
        responses: {
          200: {
            description: "Attachment deleted successfully",
            content: {
              "application/json": {
                schema: resolver(z.object({
                  ok: z.boolean(),
                })),
              },
            },
          },
        },
      }),
      validator("param", z.object({
        attachmentId: z.string(),
      })),
      validator("query", z.object({
        sessionId: z.string().optional(),
        commentFilePath: z.string(),
        commentId: z.string(),
        scope: z.enum(["project"]).optional(),
      }).refine(scopeRefine, { message: SCOPE_REFINE_MESSAGE })),
      async (c) => {
        const { attachmentId } = c.req.valid("param")
        const { sessionId, commentFilePath, commentId, scope } = c.req.valid("query")

        return runRequest("comment.deleteAttachment", c, Effect.gen(function* () {
          const comment = yield* Comment.Service
          yield* comment.deleteAttachment(sessionId ?? "", commentFilePath, commentId, attachmentId, scope)

          return c.json({ ok: true })
        }))
      }
    )
)
