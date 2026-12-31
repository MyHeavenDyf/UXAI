import { BoardImport, BoardSubmission } from "@opencode-ai/core/studio-board"
import {
  BoardError,
  getBoard,
  importBoardGeneration,
  saveBoard,
  boardCovers,
} from "@/studio/studio-board-service"
import { Hono } from "hono"
import type { Context } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { lazy } from "@/util/lazy"
import { cancelGeneration, createEditorEntry, createGeneration, createPromptGen, createStyleDescriptionGenStream, decomposeLayers, deleteTemplate, getGeneration, getTemplateDetail, listTemplates, publishTemplate, rebootGeneration, refreshGeneration, searchTemplateUsers, updateTemplate } from "@/studio/studio-service"
import { deleteStudioHistoryMedia, listStudioHistoryExcludedIds, listStudioHistoryMedia, rematerializeStudioSessionMedia, snapshotSessionMedia, splitHistoryFilter, studioHistoryRevision } from "@/studio/studio-history-service"
import { Instance } from "@/project/instance"
import {
  ensureStudioSessionThumbnails,
  invalidateStudioMediaThumbnail,
  isStudioThumbnailTerminalError,
  loadStudioThumbnailSource,
  saveStudioMediaThumbnail,
  saveStudioVideoPoster,
  STUDIO_THUMBNAIL_SOURCE_HEADER,
} from "@/studio/studio-media-thumbnail"
import { fetchPromptTags } from "@/tool/internel_image_generate"
import { errors } from "../../error"
import { configureModelsApiHeaders } from "@/plugin/model-headers"
import { recommendationRequest } from "@/studio/prompt-recommendation-http"
import { InitializePayload, ExpansionPayload, RecommendationState, RecommendationResponse, RecommendationErrorBody, RecommendationError, initializeSchema, submissionSchema } from "@/studio/prompt-recommendation-schema"
import { zod } from "@/util/effect-zod"

const StudioPromptGenInput = z.object({
  base64img: z.string().min(1),
})

const StudioLayerDecomposeInput = z.object({
  image: z.string().min(1),
  resolution: z.string().optional(),
})

const StudioStyleDimensionId = z.enum([
  "tonal",
  "composition",
  "volume",
  "surface",
  "color",
  "linework",
  "shape_structure",
  "role_design",
  "lettering",
  "post_processing",
])

const StudioStyleDescriptionGenInput = z.object({
  style_keywords: z.string(),
  style_images: z.array(z.object({ url: z.string().min(1) })).min(3),
  style_dimensions: z.array(StudioStyleDimensionId),
})

const StudioTemplateImageInput = z.object({
  url: z.string().min(1),
})

const StudioTemplatePublishBaseInput = z.object({
  allowed_user_ids: z.string().nullable(),
  creator_user_id: z.string(),
  example_images: z.array(StudioTemplateImageInput).min(1).max(20),
  permission_type: z.enum(["all_users", "specified_users"]),
  prompt_setting: z.enum(["required", "optional", "not_supported"]),
  reference_image_count: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  reference_image_setting: z.enum(["fixed", "optional", "not_supported"]),
  title: z.string().min(1),
  usage_instructions: z.string().min(1),
})

const StudioStyleTemplatePublishInput = StudioTemplatePublishBaseInput.extend({
  template_type: z.literal("extract_style"),
  style_description: z.object({
    overview: z.string(),
    tonal: z.string().optional(),
    composition: z.string().optional(),
    volume: z.string().optional(),
    surface: z.string().optional(),
    color: z.string().optional(),
    linework: z.string().optional(),
    shape_structure: z.string().optional(),
    role_design: z.string().optional(),
    lettering: z.string().optional(),
    post_processing: z.string().optional(),
  }),
  style_images: z.array(StudioTemplateImageInput).min(3).max(30),
  style_keywords: z.string(),
})

const StudioRecipeTemplatePublishInput = StudioTemplatePublishBaseInput.extend({
  template_type: z.literal("preset_recipe"),
  fixed_reference_images: z.array(StudioTemplateImageInput).max(3),
  play_description: z.string().min(1),
})

const StudioTemplatePublishInput = z.discriminatedUnion("template_type", [
  StudioStyleTemplatePublishInput,
  StudioRecipeTemplatePublishInput,
])

const StudioTemplateUpdateInput = z.discriminatedUnion("template_type", [
  StudioStyleTemplatePublishInput.extend({ idx: z.number() }),
  StudioRecipeTemplatePublishInput.extend({ idx: z.number() }),
])

const StudioTemplateListQuery = z.object({
  user_id: z.string(),
  only_public: z.coerce.number().int().pipe(z.union([z.literal(0), z.literal(1)])),
  page: z.coerce.number().int().min(1),
  page_size: z.coerce.number().int().pipe(z.literal(20)),
})

const StudioTemplateDetailQuery = z.object({
  user_id: z.string(),
})

const StudioTemplateUserSearchInput = z.object({
  query: z.string(),
  size: z.literal(3),
})

const StudioGenerationInput = z.object({
  sessionID: z.string().optional(),
  board: BoardSubmission.optional(),
  capability: z.enum([
    "image.generate",
    "video.generate",
    "image.upscale",
    "image.cutout",
    "image.inpaint",
    "image.outpaint",
    "image.fusion",
    "image.layer-separation",
  ]),
  prompt: z.string(),
  displayPrompt: z.string().optional(),
  detailPrompt: z.string().optional(),
  detailTitle: z.string().optional(),
  initialSessionTitle: z.string().optional(),
  shouldSetSessionTitle: z.boolean().optional(),
  refinedPrompt: z.string().optional(),
  effectivePrompt: z.string().optional(),
  promptRefineModels: z
    .array(
      z.object({
        providerID: z.string(),
        modelID: z.string(),
      }),
    )
    .optional(),
  styleModel: z.string().optional(),
  aspectRatio: z.string().optional(),
  count: z.number().int().min(1).max(4).optional(),
  imageTool: z.enum(["jimeng", "internel"]).optional(),
  referenceImages: z.array(z.string()).optional(),
  sourceImage: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
}).superRefine((value, ctx) => {
  if (value.capability !== "image.layer-separation" && value.prompt.length < 1) {
    ctx.addIssue({ code: "custom", message: "String must contain at least 1 character(s)", path: ["prompt"] })
  }
})

const StudioEditorEntryInput = z.object({
  sessionID: z.string(),
  capability: z.enum([
    "image.upscale",
    "image.cutout",
    "image.inpaint",
    "image.outpaint",
  ]),
  entryID: z.string().min(1),
})

async function studioResponse(work: () => Promise<unknown>, status = 200) {
  try { return Response.json(await work(), { status }) }
  catch (error) {
    if (error instanceof BoardError) return Response.json({ name: "StudioBoardError", data: { message: error.message } }, { status: error.status })
    if (error instanceof RecommendationError) return Response.json(error.body(), { status: error.status })
    throw error
  }
}

// 缩略图相关端点在 HttpApi 侧标记为 exclude，不进入 OpenAPI/SDK；legacy 路由保持同样的隐藏行为，
// 但错误体与 retryable 语义和 HttpApi 的 ApiStudioGenerationError 一致。
function studioThumbnailFailure(c: Context, error: unknown) {
  return c.json({
    name: "StudioGenerationError",
    data: {
      message: error instanceof Error ? error.message : String(error),
      retryable: !isStudioThumbnailTerminalError(error),
    },
  }, 400)
}

function recommendationBody(schema: typeof initializeSchema | typeof submissionSchema) {
  return { required: false, content: { "application/json": { schema: z.toJSONSchema(schema, { io: "input" }) } } } as NonNullable<Parameters<typeof describeRoute>[0]["requestBody"]>
}

function recommendationResponses(status: number, state: boolean) {
  return {
    [status]: { description: "Studio prompt recommendation", content: { "application/json": { schema: resolver(zod(state ? RecommendationState : RecommendationResponse)) } } },
    ...Object.fromEntries([400, 404, 409, 413, 429, 503].map((code) => [code, {
      description: "Studio prompt recommendation error", content: { "application/json": { schema: resolver(zod(RecommendationErrorBody)) } },
    }])),
  }
}

const StudioHistorySnapshotInput = z.object({
  sessionID: z.string(),
})

const StudioHistoryDeleteInput = z.object({
  mediaIds: z.array(z.string()),
})

const StudioHistoryListQuery = z.object({
  source: z.enum(["conversation", "board"]).optional(),
  kind: z.enum(["image", "video"]).optional(),
  resolution: z.string().optional(),
  ratio: z.string().optional(),
  sort: z.enum(["desc", "asc"]).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

export const StudioRoutes = lazy(() =>
  new Hono()
    .get(
      "/sessions/:sessionID/board",
      describeRoute({
        operationId: "studio.board.get",
        parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }],
        responses: {
          200: { description: "Studio board", content: { "application/json": { schema: resolver(z.unknown()) } } },
        },
      }),
      (c) => {
        return Promise.resolve()
          .then(() => c.json(getBoard(c.req.param("sessionID"))))
          .catch((error: unknown) => {
            if (error instanceof BoardError)
              return c.json({ name: "StudioBoardError", data: { message: error.message } }, error.status)
            throw error
          })
      },
    )
    .post(
      "/boards/covers",
      describeRoute({ operationId: "studio.board.covers", responses: { 200: { description: "Studio board covers", content: { "application/json": { schema: resolver(z.unknown()) } } } } }),
      validator("json", z.object({ sessionIDs: z.array(z.string()).max(50) })),
      (c) => c.json(boardCovers(c.req.valid("json").sessionIDs)),
    )
    .put(
      "/sessions/:sessionID/board",
      describeRoute({
        operationId: "studio.board.save",
        parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }],
        responses: {
          200: {
            description: "Saved Studio board",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
        },
      }),
      validator("json", z.object({ revision: z.number().int().nonnegative(), document: z.unknown() })),
      (c) => {
        return Promise.resolve()
          .then(() =>
            c.json(saveBoard(c.req.param("sessionID"), c.req.valid("json").revision, c.req.valid("json").document)),
          )
          .catch((error: unknown) => {
            if (error instanceof BoardError)
              return c.json({ name: "StudioBoardError", data: { message: error.message } }, error.status)
            if (error instanceof z.ZodError)
              return c.json({ name: "StudioBoardError", data: { message: "画板数据格式无效" } }, 400)
            throw error
          })
      },
    )
    .post(
      "/sessions/:sessionID/board/imports",
      describeRoute({
        operationId: "studio.board.import",
        parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }],
        responses: {
          200: {
            description: "Studio board with the imported generation attached",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
        },
      }),
      validator("json", BoardImport),
      (c) => {
        return Promise.resolve()
          .then(() => c.json(importBoardGeneration(c.req.param("sessionID"), c.req.valid("json"))))
          .catch((error: unknown) => {
            if (error instanceof BoardError)
              return c.json({ name: "StudioBoardError", data: { message: error.message } }, error.status)
            if (error instanceof z.ZodError)
              return c.json({ name: "StudioBoardError", data: { message: "画板数据格式无效" } }, 400)
            throw error
          })
      },
    )
    .post("/prompt-recommendations", describeRoute({
      operationId: "studio.prompt-recommendations.initialize", summary: "Initialize Studio prompt recommendation",
      requestBody: recommendationBody(initializeSchema),
      responses: recommendationResponses(200, false),
    }), (c) => recommendationRequest(c.req.raw, "initialize"))
    .post("/sessions/:sessionID/prompt-recommendations/:guidePartID/dismiss", describeRoute({
      operationId: "studio.prompt-recommendations.dismiss", summary: "Dismiss unused Studio prompt recommendation",
      parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }, { in: "path", name: "guidePartID", required: true, schema: { type: "string" } }],
      responses: recommendationResponses(200, false),
    }), (c) => recommendationRequest(c.req.raw, "dismiss", { sessionID: c.req.param("sessionID"), guidePartID: c.req.param("guidePartID") }))
    .post("/prompt-expansions", describeRoute({
      operationId: "studio.prompt-expansions.create", summary: "Submit Studio prompt expansion",
      requestBody: recommendationBody(submissionSchema),
      responses: recommendationResponses(202, false),
    }), (c) => recommendationRequest(c.req.raw, "submit"))
    .get("/sessions/:sessionID/prompt-recommendation", describeRoute({
      operationId: "studio.prompt-recommendations.get", summary: "Read Studio prompt recommendation",
      parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }, { in: "query", name: "guidePartID", required: false, schema: { type: "string" } }],
      responses: recommendationResponses(200, true),
    }), (c) => recommendationRequest(c.req.raw, "state", { sessionID: c.req.param("sessionID") }))
    .post("/sessions/:sessionID/prompt-expansions/:assistantMessageID/cancel", describeRoute({
      operationId: "studio.prompt-expansions.cancel", summary: "Cancel Studio prompt expansion",
      parameters: [{ in: "path", name: "sessionID", required: true, schema: { type: "string", pattern: "^ses.*" } }, { in: "path", name: "assistantMessageID", required: true, schema: { type: "string" } }],
      responses: recommendationResponses(200, false),
    }), (c) => recommendationRequest(c.req.raw, "cancel", { sessionID: c.req.param("sessionID"), assistantMessageID: c.req.param("assistantMessageID") }))
    .get(
      "/prompt-tags",
      describeRoute({
        summary: "Get prompt tags",
        description: "Returns prompt tag categories from the internal image API.",
        operationId: "studio.prompt-tags.list",
        responses: {
          200: {
            description: "Prompt tags list",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(502),
        },
      }),
      async (c) => {
        const data = await fetchPromptTags()
        return c.json(data)
      },
    )
    .post(
      "/prompt-gen",
      describeRoute({
        summary: "Generate prompt from reference image",
        description: "Returns generated prompt text from the internal image prompt generation API.",
        operationId: "studio.prompt-gen.create",
        responses: {
          200: {
            description: "Prompt generation result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("json", StudioPromptGenInput),
      async (c) => c.json(await createPromptGen(c.req.valid("json"))),
    )
    .post(
      "/layer-decompose",
      describeRoute({
        summary: "Decompose an image into layers",
        description: "Creates a layer decomposition task for a single image, waits for it to finish, and returns the base image and the layers.",
        operationId: "studio.layer-decompose.create",
        responses: {
          200: {
            description: "Layer decomposition result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("json", StudioLayerDecomposeInput),
      async (c) => c.json(await decomposeLayers(c.req.valid("json"))),
    )
    .post(
      "/style-description-gen",
      describeRoute({
        summary: "Generate style description",
        description: "Streams style description fields from the internal Studio style template API.",
        operationId: "studio.style-description-gen.create",
        responses: {
          200: {
            description: "Style description generation stream",
            content: {
              "text/event-stream": {
                schema: resolver(z.unknown()),
              },
            },
          },
          ...errors(400, 502),
        },
      }),
      validator("json", StudioStyleDescriptionGenInput),
      async (c) => {
        c.header("Cache-Control", "no-cache, no-transform")
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        const input = c.req.valid("json")
        return streamSSE(c, async (stream) => {
          const controller = new AbortController()
          stream.onAbort(() => controller.abort())

          try {
            await createStyleDescriptionGenStream(input, {
              signal: controller.signal,
              onEvent: (event) => stream.writeSSE({ data: JSON.stringify(event) }),
            })
          } catch (error) {
            if (!controller.signal.aborted) {
              await stream.writeSSE({
                data: JSON.stringify({
                  type: "error",
                  content: error instanceof Error ? error.message : String(error),
                }),
              })
            }
          }
        })
      },
    )
    .post(
      "/template-publish",
      describeRoute({
        summary: "Publish Studio template",
        description: "Publishes a Studio style template or preset recipe using the internal Studio style template API.",
        operationId: "studio.template-publish.create",
        responses: {
          200: {
            description: "Studio template publish result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("json", StudioTemplatePublishInput),
      async (c) => c.json(await publishTemplate(c.req.valid("json"))),
    )
    .put(
      "/template-update/:templateID",
      describeRoute({
        summary: "Update Studio template",
        description: "Updates a Studio style template or preset recipe using the internal Studio style template API.",
        operationId: "studio.template-update.update",
        responses: {
          200: {
            description: "Studio template update result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", StudioTemplateDetailQuery),
      validator("json", StudioTemplateUpdateInput),
      async (c) => {
        const template = c.req.valid("json")
        if (template.idx !== Number(c.req.param("templateID"))) return c.json({ error: "Template id does not match request body." }, 400)
        return c.json(await updateTemplate({
          user_id: c.req.valid("query").user_id,
          template,
        }))
      },
    )
    .delete(
      "/template-delete/:templateID",
      describeRoute({
        summary: "Delete Studio template",
        description: "Deletes a Studio template using the internal Studio style template API.",
        operationId: "studio.template-delete.delete",
        responses: {
          200: {
            description: "Studio template delete result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", StudioTemplateDetailQuery),
      async (c) => {
        const templateID = Number(c.req.param("templateID"))
        if (!Number.isFinite(templateID)) return c.json({ error: "Template id must be a number." }, 400)
        return c.json(await deleteTemplate({
          template_id: templateID,
          user_id: c.req.valid("query").user_id,
        }))
      },
    )
    .get(
      "/template-list",
      describeRoute({
        summary: "List Studio templates",
        description: "Returns paged Studio style templates from the internal Studio style template API.",
        operationId: "studio.template-list.list",
        responses: {
          200: {
            description: "Studio template list result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", StudioTemplateListQuery),
      async (c) => c.json(await listTemplates(c.req.valid("query"))),
    )
    .get(
      "/template-detail/:templateID",
      describeRoute({
        summary: "Get Studio template detail",
        description: "Returns a Studio template by id from the internal Studio style template API.",
        operationId: "studio.template-detail.get",
        responses: {
          200: {
            description: "Studio template detail result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", StudioTemplateDetailQuery),
      async (c) =>
        c.json(await getTemplateDetail({
          template_id: c.req.param("templateID"),
          user_id: c.req.valid("query").user_id,
        })),
    )
    .post(
      "/template-user-search",
      describeRoute({
        summary: "Search Studio template visible users",
        description: "Searches users for Studio template permission settings.",
        operationId: "studio.template-user-search.create",
        responses: {
          200: {
            description: "Studio template user search result",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("json", StudioTemplateUserSearchInput),
      async (c) => c.json(await searchTemplateUsers(c.req.valid("json"))),
    )
    .post(
      "/editor-entries",
      describeRoute({
        summary: "Create Studio editor entry",
        description: "Persists a Studio editor entry conversation turn without starting a generation.",
        operationId: "studio.editor-entries.create",
        responses: {
          200: {
            description: "Studio editor entry created",
            content: { "application/json": { schema: resolver(z.unknown()) } },
          },
          ...errors(400),
          409: { description: "Studio session busy", content: { "application/json": { schema: resolver(zod(RecommendationErrorBody)) } } },
        },
      }),
      validator("json", StudioEditorEntryInput),
      (c) => studioResponse(() => createEditorEntry(c.req.valid("json"))),
    )
    .post(
      "/generations",
      describeRoute({
        summary: "Create Studio image generation",
        description: "Generate images using the built-in Studio image generation tool.",
        operationId: "studio.generations.create",
        responses: {
          202: {
            description: "Studio generation accepted",
            content: {
              "application/json": {
                schema: resolver(z.unknown()),
              },
            },
          },
          ...errors(400),
          409: { description: "Studio session busy", content: { "application/json": { schema: resolver(zod(RecommendationErrorBody)) } } },
        },
      }),
      validator("json", StudioGenerationInput),
      async (c) => {
        configureModelsApiHeaders(Object.fromEntries(c.req.raw.headers.entries()))
        const input = c.req.valid("json")
        console.log("[studio.route] POST /studio/generations", {
          sessionID: input.sessionID,
          capability: input.capability,
          prompt: input.prompt,
          styleModel: input.styleModel,
          aspectRatio: input.aspectRatio,
          count: input.count,
          imageTool: input.imageTool,
          referenceImageCount: input.referenceImages?.length ?? 0,
          hasSourceImage: Boolean(input.sourceImage),
        })
        return studioResponse(() => createGeneration(input), 202)
      },
    )
  .post("/generations/:generationID/cancel", async (c) => c.json(await cancelGeneration(c.req.param("generationID"))))
  .post("/generations/:generationID/reboot", (c) => studioResponse(() => rebootGeneration(c.req.param("generationID"), c.req.query("operationID"))))
  .post("/generations/:generationID/refresh", (c) => studioResponse(() => refreshGeneration(c.req.param("generationID"))))
  .post(
    "/generations/:generationID/video-poster",
    describeRoute({
      hide: true,
      summary: "Save Studio video poster",
      description: "Persists a browser-captured video frame without changing generation status.",
      operationId: "studio.generations.video-poster.save",
      responses: { 200: { description: "Saved Studio video poster" } },
    }),
    validator("json", z.object({ mediaIndex: z.number(), content: z.string(), sourceToken: z.string().optional() })),
    async (c) => {
      const payload = c.req.valid("json")
      try {
        return c.json(await saveStudioVideoPoster({
          generationID: c.req.param("generationID"),
          mediaIndex: payload.mediaIndex,
          content: payload.content,
          sourceToken: payload.sourceToken,
        }))
      } catch (error) {
        return studioThumbnailFailure(c, error)
      }
    },
  )
  .get(
    "/generations/:generationID/media/:mediaIndex/thumbnail-source",
    describeRoute({
      hide: true,
      summary: "Read Studio thumbnail source",
      description: "Returns the persisted generation image bytes for same-origin browser thumbnail generation.",
      operationId: "studio.generations.thumbnail-source.get",
      responses: { 200: { description: "Studio thumbnail source" } },
    }),
    async (c) => {
      try {
        const source = await loadStudioThumbnailSource({
          generationID: c.req.param("generationID"),
          mediaIndex: Number(c.req.param("mediaIndex")),
        })
        return new Response(new Uint8Array(source.bytes), {
          status: 200,
          headers: {
            "Content-Type": source.contentType,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            [STUDIO_THUMBNAIL_SOURCE_HEADER]: source.sourceToken,
          },
        })
      } catch (error) {
        return studioThumbnailFailure(c, error)
      }
    },
  )
  .post(
    "/generations/:generationID/media/:mediaIndex/thumbnail",
    describeRoute({
      hide: true,
      summary: "Save Studio media thumbnail",
      description: "Persists a browser-generated WebP thumbnail without changing generation status.",
      operationId: "studio.generations.thumbnail.save",
      responses: { 200: { description: "Saved Studio media thumbnail" } },
    }),
    validator("json", z.object({ content: z.string(), sourceToken: z.string().optional() })),
    async (c) => {
      const payload = c.req.valid("json")
      try {
        return c.json(await saveStudioMediaThumbnail({
          generationID: c.req.param("generationID"),
          mediaIndex: Number(c.req.param("mediaIndex")),
          content: payload.content,
          sourceToken: payload.sourceToken,
        }))
      } catch (error) {
        return studioThumbnailFailure(c, error)
      }
    },
  )
  .post(
    "/generations/:generationID/media/:mediaIndex/thumbnail/invalidate",
    describeRoute({
      hide: true,
      summary: "Invalidate Studio media thumbnail",
      description: "Removes a thumbnail that the browser could not decode and queues it for regeneration.",
      operationId: "studio.generations.thumbnail.invalidate",
      responses: { 200: { description: "Invalidated Studio media thumbnail" } },
    }),
    async (c) => {
      try {
        return c.json(await invalidateStudioMediaThumbnail({
          generationID: c.req.param("generationID"),
          mediaIndex: Number(c.req.param("mediaIndex")),
        }))
      } catch (error) {
        return studioThumbnailFailure(c, error)
      }
    },
  )
  .post(
    "/sessions/:sessionID/thumbnails/ensure",
    describeRoute({
      hide: true,
      summary: "Ensure Studio session thumbnails",
      description: "Queues missing image thumbnails for a Studio session without waiting for processing.",
      operationId: "studio.sessions.thumbnails.ensure",
      responses: { 200: { description: "Queued Studio thumbnail jobs" } },
    }),
    async (c) => {
      try {
        return c.json(await ensureStudioSessionThumbnails(c.req.param("sessionID")))
      } catch (error) {
        return studioThumbnailFailure(c, error)
      }
    },
  )
  .get("/generations/:generationID", async (c) => c.json(await getGeneration(c.req.param("generationID"))))
  .get(
    "/history",
    describeRoute({
      summary: "List Studio history media",
      description: "Returns all Studio media across sessions, including media from deleted sessions.",
      operationId: "studio.history.list",
      responses: {
        200: {
          description: "Studio history media list",
          content: { "application/json": { schema: resolver(z.unknown()) } },
        },
        ...errors(400),
      },
    }),
    validator("query", StudioHistoryListQuery),
    async (c) => {
      const query = c.req.valid("query")
      return c.json(
        listStudioHistoryMedia(Instance.directory, {
          kind: query.kind,
          source: query.source,
          resolutions: splitHistoryFilter(query.resolution),
          ratios: splitHistoryFilter(query.ratio),
          sort: query.sort,
          cursor: query.cursor,
          limit: query.limit,
        }),
      )
    },
  )
  .post(
    "/history/snapshot",
    describeRoute({
      summary: "Snapshot session media to history",
      description: "Copies a session's media to the history table before session deletion, and re-materializes imported session parts so re-opening a share restores assets deleted from history.",
      operationId: "studio.history.snapshot",
      responses: {
        200: {
          description: "Snapshot result",
          content: { "application/json": { schema: resolver(z.unknown()) } },
        },
        ...errors(400),
      },
    }),
    validator("json", StudioHistorySnapshotInput),
    async (c) =>
      c.json({
        snapshotted:
          snapshotSessionMedia(Instance.directory, c.req.valid("json").sessionID)
          + rematerializeStudioSessionMedia(Instance.directory, c.req.valid("json").sessionID),
      }),
  )
  .post(
    "/history/delete",
    describeRoute({
      summary: "Delete Studio history media",
      description: "Permanently removes history media entries. The underlying session generation data and files are not deleted.",
      operationId: "studio.history.delete",
      responses: {
        200: {
          description: "Deleted media count",
          content: { "application/json": { schema: resolver(z.unknown()) } },
        },
        ...errors(400),
      },
    }),
    validator("json", StudioHistoryDeleteInput),
    async (c) => c.json({ deleted: await deleteStudioHistoryMedia(Instance.directory, c.req.valid("json").mediaIds) }),
  )
  .get(
    "/history/excluded",
    describeRoute({
      summary: "List excluded Studio history media IDs",
      description: "Returns media IDs that were deleted from Studio history and must stay excluded.",
      operationId: "studio.history.excluded.list",
      responses: {
        200: {
          description: "Excluded media IDs",
          content: { "application/json": { schema: resolver(z.unknown()) } },
        },
        ...errors(400),
      },
    }),
    async (c) => c.json({ ids: listStudioHistoryExcludedIds(Instance.directory) }),
  )
  .get(
    "/history/revision",
    describeRoute({
      summary: "Get Studio history revision",
      description: "Returns a lightweight fingerprint of a directory's Studio history so clients can skip refetching unchanged data.",
      operationId: "studio.history.revision",
      responses: {
        200: {
          description: "Studio history revision",
          content: { "application/json": { schema: resolver(z.unknown()) } },
        },
        ...errors(400),
      },
    }),
    async (c) => c.json(studioHistoryRevision(Instance.directory)),
  ),
)
