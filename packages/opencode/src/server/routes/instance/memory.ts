import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { MemoryItem } from "@/memory/item"
import { MemoryStore } from "@/memory/store"
import { NotFoundError } from "@/storage/storage"
import { InstanceState } from "@/effect/instance-state"
import { Effect } from "effect"
import z from "zod"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { jsonRequest } from "./trace"

// scope 查询参数:缺省 project(当前实例目录派生)| personal(全局个人记忆,
// 任意实例访问的都是同一份)
const ScopeQuery = z.object({ scope: z.enum(["project", "personal"]).optional() })

export const MemoryRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List memories",
        description:
          "List all auto-extracted memories for the current project scope (default) or the personal cross-project scope (scope=personal), sorted by update time. Secrets are redacted.",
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
      validator("query", ScopeQuery),
      async (c) =>
        jsonRequest("MemoryRoutes.list", c, function* () {
          const ctx = yield* InstanceState.context
          const scope = c.req.valid("query").scope === "personal" ? MemoryStore.PERSONAL_SCOPE_ID : MemoryStore.scopeID(ctx.directory)
          return MemoryStore.list(scope)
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
          const scope = c.req.valid("query").scope === "personal" ? MemoryStore.PERSONAL_SCOPE_ID : MemoryStore.scopeID(ctx.directory)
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
          "Delete all memory topics of the current project scope (default) or the personal cross-project scope (scope=personal). Returns true on success; returns false (HTTP 200) when clearing failed, e.g. on storage IO errors — data may remain. Callers must treat false as failure.",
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
          const scope = c.req.valid("query").scope === "personal" ? MemoryStore.PERSONAL_SCOPE_ID : MemoryStore.scopeID(ctx.directory)
          return MemoryStore.clear(scope)
        }),
    ),
)
