import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import z from "zod"
import { Effect } from "effect"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { jsonRequest, runRequest } from "./trace"
import { ModelStatus } from "@/model-status/manager"
import { ModelStatusProviders } from "@/model-status/providers"
import { ModelStatusSchema } from "@/model-status/schema"
import { configureModelsApiHeaders } from "@/plugin/model-headers"
import { NotFoundError } from "@/storage/storage"

export const ModelStatusRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List model status",
        description: "Status of every configured model: local usage plus the latest provider health check.",
        operationId: "modelStatus.list",
        responses: {
          200: {
            description: "Model status snapshot",
            content: { "application/json": { schema: resolver(ModelStatusSchema.SnapshotResponse.zod) } },
          },
        },
      }),
      async (c) =>
        jsonRequest("ModelStatusRoutes.list", c, function* () {
          configureModelsApiHeaders(Object.fromEntries(c.req.raw.headers.entries()))
          const { ctx } = yield* ModelStatusProviders.sync
          // snapshot 与 sequence 在同一步内取,保证原子一致
          const snapshot = ModelStatus.snapshot(ctx)
          return {
            sequence: snapshot.sequence,
            updatedAt: Date.now(),
            enabled: ModelStatus.enabled(ctx),
            models: snapshot.models,
          }
        }),
    )
    .get(
      "/:modelKey",
      describeRoute({
        summary: "Get model status",
        description: "Status of a single model. The modelKey path segment must be URL encoded.",
        operationId: "modelStatus.get",
        responses: {
          200: {
            description: "Model status",
            content: { "application/json": { schema: resolver(ModelStatusSchema.ModelStatus.zod) } },
          },
          404: { description: "Unknown model", content: { "application/json": { schema: resolver(NotFoundError.Schema) } } },
        },
      }),
      validator("param", z.object({ modelKey: z.string() })),
      async (c) => {
        const modelKey = c.req.valid("param").modelKey
        const status = await runRequest(
          "ModelStatusRoutes.get",
          c,
          Effect.gen(function* () {
            configureModelsApiHeaders(Object.fromEntries(c.req.raw.headers.entries()))
            const { ctx } = yield* ModelStatusProviders.sync
            return ModelStatus.get(modelKey, ctx)
          }),
        )
        // 与 HttpApi 后端保持同一错误体（SDK 契约是 NotFoundError）。
        if (!status) return c.json(new NotFoundError({ message: `Unknown model: ${modelKey}` }).toObject(), 404)
        return c.json(status)
      },
    )
    .post(
      "/refresh",
      describeRoute({
        summary: "Refresh model status",
        description: "Trigger provider health probes. In-flight probes are reused, never duplicated.",
        operationId: "modelStatus.refresh",
        responses: {
          200: {
            description: "Triggered probe tasks",
            content: { "application/json": { schema: resolver(ModelStatusSchema.RefreshResponse.zod) } },
          },
          ...errors(400),
        },
      }),
      validator("json", ModelStatusSchema.RefreshPayload.zod),
      async (c) => {
        const body = c.req.valid("json")
        const empty = !body.all && !body.modelKeys?.length && !body.providerInstanceIds?.length
        // 与 HttpApi 后端 / SDK 声明的 BadRequestError 形状保持一致。
        if (empty) {
          return c.json(
            { data: { message: "Provide modelKeys, providerInstanceIds or all: true" }, errors: [], success: false },
            400,
          )
        }
        return jsonRequest("ModelStatusRoutes.refresh", c, function* () {
          configureModelsApiHeaders(Object.fromEntries(c.req.raw.headers.entries()))
          const { checker } = yield* ModelStatusProviders.sync
          if (!checker) return { tasks: [] }
          const tasks = yield* Effect.promise(() =>
            checker.refresh({
              modelKeys: body.modelKeys,
              providerInstanceIds: body.providerInstanceIds,
              all: body.all,
              manual: true,
            }),
          )
          return { tasks }
        })
      },
    ),
)
