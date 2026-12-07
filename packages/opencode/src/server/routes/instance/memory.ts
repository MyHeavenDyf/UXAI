import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { MemoryItem } from "@/memory/item"
import { MemoryStore } from "@/memory/store"
import { NotFoundError } from "@/storage/storage"
import { InstanceState } from "@/effect/instance-state"
import { Effect } from "effect"
import z from "zod"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { jsonRequest } from "./trace"

export const MemoryRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List memories",
        description:
          "List all auto-extracted memories for the current project scope, sorted by update time. Secrets are redacted.",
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
      async (c) =>
        jsonRequest("MemoryRoutes.list", c, function* () {
          const ctx = yield* InstanceState.context
          return MemoryStore.list(MemoryStore.scopeID(ctx.directory))
        }),
    )
    .delete(
      "/topic/:topic",
      describeRoute({
        summary: "Remove a memory",
        description:
          "Delete a single memory topic from the current project scope (tombstoned so it cannot revive).",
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
      async (c) =>
        jsonRequest("MemoryRoutes.remove", c, function* () {
          const topic = c.req.param("topic")
          const ctx = yield* InstanceState.context
          const result = yield* Effect.promise(() => MemoryStore.remove(MemoryStore.scopeID(ctx.directory), topic))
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
          "Delete all memory topics of the current project scope. Returns true on success; returns false (HTTP 200) when clearing failed, e.g. on storage IO errors — data may remain. Callers must treat false as failure.",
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
      async (c) =>
        jsonRequest("MemoryRoutes.clear", c, function* () {
          const ctx = yield* InstanceState.context
          return MemoryStore.clear(MemoryStore.scopeID(ctx.directory))
        }),
    ),
)
