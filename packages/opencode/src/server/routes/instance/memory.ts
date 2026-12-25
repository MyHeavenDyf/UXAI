import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { HTTPException } from "hono/http-exception"
import { MemoryItem } from "@/memory/item"
import { MemoryStore } from "@/memory/store"
import { NotFoundError } from "@/storage/storage"
import { Session } from "@/session/session"
import { InstanceState } from "@/effect/instance-state"
import { Effect } from "effect"
import z from "zod"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { jsonRequest } from "./trace"

// scope 查询参数:缺省 project(当前实例目录派生)| personal(全局个人记忆,
// 任意实例访问的都是同一份);列表额外支持 all(两者合并)
const ListQuery = z.object({ scope: z.enum(["project", "personal", "all"]).optional() })
// 分页列表:q 为搜索词(名称、正文、来源对话标题),limit/offset 为页大小与偏移(条数)
const PageQuery = ListQuery.extend({
  q: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})
const ScopeQuery = z.object({ scope: z.enum(["project", "personal"]).optional() })

const scopeOf = (scope: "project" | "personal" | undefined, directory: string) =>
  scope === "personal" ? MemoryStore.PERSONAL_SCOPE_ID : MemoryStore.scopeID(directory)

// 400 响应体携带稳定原因码(reason,如 topic-conflict / session-not-found / invalid-title),
// 与 Effect HttpApi 的 MemoryBadRequestError 保持同一形状,供 SDK/前端展示可理解的提示
const badRequest = (message: string, reason?: string) =>
  new HTTPException(400, { res: Response.json({ message, ...(reason ? { reason } : {}) }, { status: 400 }) })
const notFound = (message: string) =>
  new HTTPException(404, { res: Response.json(new NotFoundError({ message }).toObject(), { status: 404 }) })

// 关联对话的标题快照由服务端解析(不信任客户端传入);会话不存在则 400(session-not-found)。
// 只有明确的 NotFoundError 才视为"会话不存在":数据库/磁盘等服务异常原样传播为服务端错误,
// 不得被 catch-all 伪装成会话不存在。导出仅供测试直接验证该映射
export const memoryLinkedTitle = (sessionID: string | undefined, sessions: Session.Interface) =>
  Effect.gen(function* () {
    if (!sessionID) return ""
    const info = yield* sessions.get(sessionID as never).pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)))
    if (!info) return yield* Effect.fail(badRequest(`Session not found: ${sessionID}`, "session-not-found"))
    return info.title ?? ""
  })

const createBody = (body: MemoryItem.Input, sessionTitle: string): MemoryStore.SaveInput => ({
  title: body.title,
  content: body.content,
  type: body.type,
  source: body.source ?? "",
  sessionId: body.session_id || undefined,
  sessionTitle,
})

const itemResponse = (description: string) => ({
  description,
  content: {
    "application/json": {
      schema: resolver(MemoryItem.Item.zod),
    },
  },
})

export const MemoryRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List memories",
        description:
          "List memories sorted by update time: the current project scope (default), the personal cross-project scope (scope=personal), or both merged (scope=all). Secrets are redacted.",
        operationId: "memory.list",
        responses: {
          200: {
            description: "List of memories",
            content: {
              "application/json": {
                schema: resolver(MemoryItem.Item.zod.array()),
              },
            },
          },
        },
      }),
      validator("query", ListQuery),
      async (c) =>
        jsonRequest("MemoryRoutes.list", c, function* () {
          const ctx = yield* InstanceState.context
          return MemoryStore.listScoped(c.req.valid("query").scope ?? "project", MemoryStore.scopeID(ctx.directory))
        }),
    )
    .get(
      "/page",
      describeRoute({
        summary: "List one page of memories",
        description:
          "Return one page of memories sorted by update time (newest first): the current project scope (default), the personal cross-project scope (scope=personal), or both merged (scope=all). Optional q filters by title, content or linked session title (case-insensitive substring). Returns the page items and the total number of matching memories, so the table never has to load every memory. Secrets are redacted.",
        operationId: "memory.page",
        responses: {
          200: {
            description: "One page of memories",
            content: {
              "application/json": {
                schema: resolver(MemoryItem.Page.zod),
              },
            },
          },
        },
      }),
      validator("query", PageQuery),
      async (c) =>
        jsonRequest("MemoryRoutes.page", c, function* () {
          const ctx = yield* InstanceState.context
          return MemoryStore.pageScoped(
            c.req.valid("query").scope ?? "project",
            MemoryStore.scopeID(ctx.directory),
            c.req.valid("query"),
          )
        }),
    )
    .post(
      "/",
      describeRoute({
        summary: "Create a memory",
        description:
          "Create a memory manually (origin=user, protected from later automatic updates and deletion). scope selects the target scope: the current project (default) or the personal cross-project scope.",
        operationId: "memory.create",
        responses: {
          200: itemResponse("Created memory"),
          ...errors(400),
        },
      }),
      validator("json", MemoryItem.Input.zod),
      async (c) =>
        jsonRequest("MemoryRoutes.create", c, function* () {
          const ctx = yield* InstanceState.context
          const sessions = yield* Session.Service
          const body = c.req.valid("json")
          const sessionTitle = yield* memoryLinkedTitle(body.session_id, sessions)
          const result = yield* Effect.promise(() =>
            MemoryStore.create(scopeOf(body.scope, ctx.directory), createBody(body, sessionTitle)),
          )
          if (!result.ok) return yield* Effect.fail(badRequest(MemoryStore.REASON_MESSAGES[result.reason] ?? result.reason, result.reason))
          return result.item
        }),
    )
    .patch(
      "/topic/:topic",
      describeRoute({
        summary: "Update a memory",
        description:
          "Update the title, content, type, source or linked session of a memory in the given scope (default: current project). The saved memory becomes user-protected. A different body scope moves the memory to that scope.",
        operationId: "memory.update",
        responses: {
          200: itemResponse("Updated memory"),
          ...errors(400),
          ...errors(404),
        },
      }),
      validator("query", ScopeQuery),
      validator("json", MemoryItem.Input.zod),
      async (c) =>
        jsonRequest("MemoryRoutes.update", c, function* () {
          const topic = c.req.param("topic")
          const ctx = yield* InstanceState.context
          const sessions = yield* Session.Service
          const body = c.req.valid("json")
          const sessionTitle = yield* memoryLinkedTitle(body.session_id, sessions)
          const current = scopeOf(c.req.valid("query").scope, ctx.directory)
          const target = scopeOf(body.scope ?? c.req.valid("query").scope, ctx.directory)
          const result = yield* Effect.promise(() =>
            MemoryStore.update({ scopeID: current, topic }, target, createBody(body, sessionTitle)),
          )
          if (result.ok) return result.item
          if (result.reason === "not-found") return yield* Effect.fail(notFound(`Memory topic not found: ${topic}`))
          return yield* Effect.fail(badRequest(MemoryStore.REASON_MESSAGES[result.reason] ?? result.reason, result.reason))
        }),
    )
    .delete(
      "/topic/:topic",
      describeRoute({
        summary: "Remove a memory",
        description:
          "Delete a single memory topic from the current project scope (default) or the personal cross-project scope (scope=personal). Tombstoned so it cannot revive.",
        operationId: "memory.remove",
        responses: {
          200: {
            description: "Memory removed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("query", ScopeQuery),
      async (c) =>
        jsonRequest("MemoryRoutes.remove", c, function* () {
          const topic = c.req.param("topic")
          const ctx = yield* InstanceState.context
          const scope = scopeOf(c.req.valid("query").scope, ctx.directory)
          const result = yield* Effect.promise(() => MemoryStore.remove(scope, topic))
          if (result.applied === 0) {
            const reason = result.rejections[0]?.reason
            return yield* Effect.fail(
              new NotFoundError({
                message:
                  reason === "invalid-topic"
                    ? `Invalid memory topic: ${topic}`
                    : `Memory topic not found: ${topic}`,
              }),
            )
          }
          return true
        }),
    )
    .delete(
      "/",
      describeRoute({
        summary: "Clear memories",
        description:
          "Delete all memory topics of the current project scope (default) or the personal cross-project scope (scope=personal). Returns true on success; returns false (HTTP 200) when clearing failed, e.g. on storage IO errors or when another process held the storage lock until the timeout — data may remain. Callers must treat false as failure.",
        operationId: "memory.clear",
        responses: {
          200: {
            description: "Memory cleared",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      validator("query", ScopeQuery),
      async (c) =>
        jsonRequest("MemoryRoutes.clear", c, function* () {
          const ctx = yield* InstanceState.context
          // 异步锁:锁竞争期间等待不阻塞事件循环;超时/写入失败返回 false
          return yield* Effect.promise(() => MemoryStore.clear(scopeOf(c.req.valid("query").scope, ctx.directory)))
        }),
    ),
)
