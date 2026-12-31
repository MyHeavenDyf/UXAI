import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"
import { InitializePayload, ExpansionPayload, RecommendationState, RecommendationResponse, RecommendationErrorBody } from "@/studio/prompt-recommendation-schema"

const recommendationErrors = [400, 404, 409, 413, 429, 503].map((httpApiStatus) => RecommendationErrorBody.annotate({ httpApiStatus }))

const root = "/studio"

export class ApiStudioGenerationError extends Schema.ErrorClass<ApiStudioGenerationError>("StudioGenerationError")(
  {
    name: Schema.Literal("StudioGenerationError"),
    data: Schema.Struct({
      message: Schema.String,
      // false 表示确定性失败（重试不会成功），true/缺省表示可重试。
      // thumbnail-source 等代理远端拉取的路径用它区分瞬时错误，避免客户端误判终态。
      retryable: Schema.optional(Schema.Boolean),
    }),
  },
  { httpApiStatus: 400 },
) {}

export class ApiStudioBoardError extends Schema.ErrorClass<ApiStudioBoardError>("StudioBoardError")(
  { name: Schema.Literal("StudioBoardError"), data: Schema.Struct({ message: Schema.String }) },
  { httpApiStatus: 400 },
) {}
const boardErrors = [
  ApiStudioBoardError,
  ApiStudioBoardError.annotate({ httpApiStatus: 404 }),
  ApiStudioBoardError.annotate({ httpApiStatus: 409 }),
]

export const StudioPaths = {
  board: `${root}/sessions/:sessionID/board`,
  generations: `${root}/generations`,
  generation: `${root}/generations/:generationID`,
  generationCancel: `${root}/generations/:generationID/cancel`,
  generationReboot: `${root}/generations/:generationID/reboot`,
  generationRefresh: `${root}/generations/:generationID/refresh`,
  generationVideoPoster: `${root}/generations/:generationID/video-poster`,
  generationThumbnailSource: `${root}/generations/:generationID/media/:mediaIndex/thumbnail-source`,
  generationThumbnail: `${root}/generations/:generationID/media/:mediaIndex/thumbnail`,
  generationThumbnailInvalidate: `${root}/generations/:generationID/media/:mediaIndex/thumbnail/invalidate`,
  sessionThumbnailsEnsure: `${root}/sessions/:sessionID/thumbnails/ensure`,
  editorEntries: `${root}/editor-entries`,
  promptTags: `${root}/prompt-tags`,
  promptGen: `${root}/prompt-gen`,
  styleDescriptionGen: `${root}/style-description-gen`,
  templatePublish: `${root}/template-publish`,
  templateUpdate: `${root}/template-update/:templateID`,
  templateDelete: `${root}/template-delete/:templateID`,
  templateList: `${root}/template-list`,
  templateDetail: `${root}/template-detail/:templateID`,
  templateUserSearch: `${root}/template-user-search`,
  history: `${root}/history`,
  historySnapshot: `${root}/history/snapshot`,
  historyDelete: `${root}/history/delete`,
  historyExcluded: `${root}/history/excluded`,
  historyRevision: `${root}/history/revision`,
  layerDecompose: `${root}/layer-decompose`,
} as const

export const StudioPromptGenPayload = Schema.Struct({
  base64img: Schema.String,
})

// 涂鸦编辑的主体识别：一张图和输出分辨率，返回底图和各个图层
export const StudioLayerDecomposePayload = Schema.Struct({
  image: Schema.String,
  resolution: Schema.optional(Schema.String),
})

const StudioStyleDimensionId = Schema.Literals([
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

export const StudioStyleDescriptionGenPayload = Schema.Struct({
  style_keywords: Schema.String,
  style_images: Schema.Array(
    Schema.Struct({
      url: Schema.String,
    }),
  ),
  style_dimensions: Schema.Array(StudioStyleDimensionId),
})

const StudioTemplateImagePayload = Schema.Struct({
  url: Schema.String,
})

const StudioStyleDescriptionPayload = Schema.Struct({
  overview: Schema.String,
  tonal: Schema.optional(Schema.String),
  composition: Schema.optional(Schema.String),
  volume: Schema.optional(Schema.String),
  surface: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  linework: Schema.optional(Schema.String),
  shape_structure: Schema.optional(Schema.String),
  role_design: Schema.optional(Schema.String),
  lettering: Schema.optional(Schema.String),
  post_processing: Schema.optional(Schema.String),
})

const StudioTemplatePublishBaseFields = {
  allowed_user_ids: Schema.NullOr(Schema.String),
  creator_user_id: Schema.String,
  example_images: Schema.Array(StudioTemplateImagePayload),
  permission_type: Schema.Union([Schema.Literal("all_users"), Schema.Literal("specified_users")]),
  prompt_setting: Schema.Union([Schema.Literal("required"), Schema.Literal("optional"), Schema.Literal("not_supported")]),
  reference_image_count: Schema.Union([Schema.Literal(0), Schema.Literal(1), Schema.Literal(2), Schema.Literal(3)]),
  reference_image_setting: Schema.Union([Schema.Literal("fixed"), Schema.Literal("optional"), Schema.Literal("not_supported")]),
  title: Schema.String,
  usage_instructions: Schema.String,
}

const StudioStyleTemplatePublishPayload = Schema.Struct({
  ...StudioTemplatePublishBaseFields,
  template_type: Schema.Literal("extract_style"),
  style_description: StudioStyleDescriptionPayload,
  style_images: Schema.Array(StudioTemplateImagePayload),
  style_keywords: Schema.String,
})

const StudioRecipeTemplatePublishPayload = Schema.Struct({
  ...StudioTemplatePublishBaseFields,
  template_type: Schema.Literal("preset_recipe"),
  fixed_reference_images: Schema.Array(StudioTemplateImagePayload),
  play_description: Schema.String,
})

export const StudioTemplatePublishPayload = Schema.Union([
  StudioStyleTemplatePublishPayload,
  StudioRecipeTemplatePublishPayload,
])

export const StudioTemplateUpdatePayload = Schema.Union([
  Schema.Struct({
    ...StudioTemplatePublishBaseFields,
    idx: Schema.Finite,
    template_type: Schema.Literal("extract_style"),
    style_description: StudioStyleDescriptionPayload,
    style_images: Schema.Array(StudioTemplateImagePayload),
    style_keywords: Schema.String,
  }),
  Schema.Struct({
    ...StudioTemplatePublishBaseFields,
    idx: Schema.Finite,
    template_type: Schema.Literal("preset_recipe"),
    fixed_reference_images: Schema.Array(StudioTemplateImagePayload),
    play_description: Schema.String,
  }),
])

export const StudioTemplateListQuery = Schema.Struct({
  user_id: Schema.String,
  only_public: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
  page: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  page_size: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(20), Schema.isLessThanOrEqualTo(20)),
})

export const StudioTemplateDetailQuery = Schema.Struct({
  user_id: Schema.String,
})

export const StudioTemplateUserSearchPayload = Schema.Struct({
  query: Schema.String,
  size: Schema.Literal(3),
})

export const StudioGenerationPayload = Schema.Struct({
  sessionID: Schema.optional(Schema.String),
  board: Schema.optional(Schema.Unknown),
  capability: Schema.Literals([
    "image.generate",
    "video.generate",
    "image.upscale",
    "image.cutout",
    "image.inpaint",
    "image.outpaint",
    "image.fusion",
    "image.layer-separation",
  ]),
  prompt: Schema.String,
  displayPrompt: Schema.optional(Schema.String),
  detailPrompt: Schema.optional(Schema.String),
  detailTitle: Schema.optional(Schema.String),
  initialSessionTitle: Schema.optional(Schema.String),
  shouldSetSessionTitle: Schema.optional(Schema.Boolean),
  refinedPrompt: Schema.optional(Schema.String),
  effectivePrompt: Schema.optional(Schema.String),
  promptRefineModels: Schema.optional(
    Schema.Array(
      Schema.Struct({
        providerID: Schema.String,
        modelID: Schema.String,
      }),
    ),
  ),
  styleModel: Schema.optional(Schema.String),
  aspectRatio: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Int),
  imageTool: Schema.optional(Schema.Union([Schema.Literal("jimeng"), Schema.Literal("internel")])),
  referenceImages: Schema.optional(Schema.Array(Schema.String)),
  sourceImage: Schema.optional(Schema.String),
  extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export const StudioEditorEntryPayload = Schema.Struct({
  sessionID: Schema.String,
  capability: Schema.Literals([
    "image.upscale",
    "image.cutout",
    "image.inpaint",
    "image.outpaint",
  ]),
  entryID: Schema.String,
})

const StudioEditorEntryResult = Schema.Struct({
  entryID: Schema.String,
  userMessageID: Schema.String,
  assistantMessageID: Schema.String,
})

const StudioGenerationImage = Schema.Struct({
  id: Schema.String,
  kind: Schema.optional(Schema.Union([Schema.Literal("image"), Schema.Literal("video")])),
  url: Schema.String,
  thumbnailUrl: Schema.optional(Schema.String),
  thumbnailStatus: Schema.optional(Schema.Union([
    Schema.Literal("pending"),
    Schema.Literal("ready"),
    Schema.Literal("failed"),
  ])),
  remoteUrl: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  duration: Schema.optional(Schema.Number),
})

const StudioGenerationLayer = Schema.Struct({
  image: Schema.String,
  zIndex: Schema.Number,
  size: Schema.optional(Schema.String),
  outputFormat: Schema.optional(Schema.String),
  boundingBox: Schema.optional(Schema.Struct({
    absolute: Schema.optional(Schema.Array(Schema.Number)),
    normalized: Schema.optional(Schema.Array(Schema.Number)),
  })),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
})

const StudioGenerationResult = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  status: Schema.Union([
    Schema.Literal("creating"),
    Schema.Literal("queued"),
    Schema.Literal("running"),
    Schema.Literal("succeeded"),
    Schema.Literal("create_failed"),
    Schema.Literal("failed"),
    Schema.Literal("abnormal"),
  ]),
  capability: StudioGenerationPayload.fields.capability,
  prompt: Schema.String,
  displayPrompt: Schema.optional(Schema.String),
  detailPrompt: Schema.optional(Schema.String),
  detailTitle: Schema.optional(Schema.String),
  provider: Schema.Union([Schema.Literal("jimeng"), Schema.Literal("internel")]),
  toolAction: Schema.optional(Schema.Union([
    Schema.Literal("generate_image"),
    Schema.Literal("generate_video"),
    Schema.Literal("super_resolution"),
    Schema.Literal("cutout"),
    Schema.Literal("inpainting"),
    Schema.Literal("outpainting"),
  ])),
  taskType: Schema.optional(Schema.String),
  task_type: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  model: Schema.String,
  // getGeneration 历史快照回退会带上这两个生成级字段（详情面板模型名/自定义比例用）。
  styleModel: Schema.optional(Schema.String),
  aspectRatio: Schema.String,
  isCustom: Schema.optional(Schema.Boolean),
  // 自定义尺寸生成：详情面板据此展示「自定义」比例与像素分辨率，与会话详情一致。
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  videoMode: Schema.optional(Schema.Union([Schema.Literal("text"), Schema.Literal("first_last_frame")])),
  duration: Schema.optional(Schema.String),
  videoQualityMode: Schema.optional(Schema.Union([Schema.Literal("480"), Schema.Literal("720"), Schema.Literal("1080"), Schema.Literal("4k")])),
  images: Schema.Array(StudioGenerationImage),
  layers: Schema.optional(Schema.Array(StudioGenerationLayer)),
  referenceImageUrls: Schema.optional(Schema.Array(Schema.String)),
  progress: Schema.Number,
  order: Schema.optional(Schema.Number),
  rawStatus: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  error: Schema.optional(Schema.String),
  request: Schema.optional(Schema.Unknown),
  restorationInput: Schema.optional(Schema.Unknown),
  restorationError: Schema.optional(Schema.String),
  response: Schema.optional(Schema.Unknown),
  rawBody: Schema.optional(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
})

export const StudioHistoryMediaItemSchema = Schema.Struct({
  source: Schema.optional(Schema.Literals(["conversation", "board"])),
  id: Schema.String,
  sessionID: Schema.String,
  generationID: Schema.String,
  mediaIndex: Schema.Number,
  kind: Schema.Union([Schema.Literal("image"), Schema.Literal("video")]),
  url: Schema.String,
  thumbnailUrl: Schema.optional(Schema.String),
  thumbnailStatus: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  aspectRatio: Schema.optional(Schema.String),
  capability: Schema.optional(Schema.String),
  duration: Schema.optional(Schema.String),
  // 生成级文案快照列：会话删除后详情面板靠它们复原（与 Hono 路由返回的服务层字段对齐）。
  prompt: Schema.optional(Schema.String),
  displayPrompt: Schema.optional(Schema.String),
  detailPrompt: Schema.optional(Schema.String),
  detailTitle: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  styleModel: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  videoMode: Schema.optional(Schema.String),
  videoQualityMode: Schema.optional(Schema.String),
  toolAction: Schema.optional(Schema.String),
  isCustom: Schema.optional(Schema.Boolean),
  createdAt: Schema.Number,
})

export const StudioHistoryListResult = Schema.Struct({
  items: Schema.Array(StudioHistoryMediaItemSchema),
  nextCursor: Schema.optional(Schema.String),
})

export const StudioHistoryRevisionResult = Schema.Struct({
  revision: Schema.String,
  count: Schema.Number,
  headId: Schema.optional(Schema.String),
  headCreatedAt: Schema.optional(Schema.Number),
})

export const StudioHistoryListQuery = Schema.Struct({
  source: Schema.optional(Schema.Literals(["conversation", "board"])),
  kind: Schema.optional(Schema.Union([Schema.Literal("image"), Schema.Literal("video")])),
  resolution: Schema.optional(Schema.String),
  ratio: Schema.optional(Schema.String),
  sort: Schema.optional(Schema.Union([Schema.Literal("desc"), Schema.Literal("asc")])),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(
    Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(200),
    ),
  ),
})

export const StudioHistorySnapshotPayload = Schema.Struct({
  sessionID: Schema.String,
})

export const StudioHistoryDeletePayload = Schema.Struct({
  mediaIds: Schema.Array(Schema.String),
})

export const StudioHistoryExcludedIdsResult = Schema.Struct({
  ids: Schema.Array(Schema.String),
})

export const StudioApi = HttpApi.make("studio")
  .add(
    HttpApiGroup.make("studio")
      .add(
        HttpApiEndpoint.get("getBoard", StudioPaths.board, {
          params: { sessionID: Schema.String },
          success: Schema.Unknown,
          error: [ApiStudioGenerationError, ...boardErrors],
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.board.get", summary: "Read Studio board" })),
        HttpApiEndpoint.put("saveBoard", StudioPaths.board, {
          params: { sessionID: Schema.String },
          payload: Schema.Struct({ revision: Schema.Int, document: Schema.Unknown }),
          success: Schema.Unknown,
          error: [ApiStudioGenerationError, ...boardErrors],
        }).annotateMerge(
          OpenApi.annotations({ identifier: "studio.board.save", summary: "Save Studio board with revision check" }),
        ),
        HttpApiEndpoint.post("importBoardGeneration", `${StudioPaths.board}/imports`, {
          params: { sessionID: Schema.String },
          payload: Schema.Struct({
            revision: Schema.Int,
            cardID: Schema.String,
            submissionID: Schema.String,
            generationID: Schema.String,
            mediaID: Schema.String,
            styleTemplate: Schema.optional(Schema.Unknown),
            position: Schema.optional(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
            assets: Schema.optional(Schema.Array(Schema.Struct({
              id: Schema.String,
              name: Schema.String,
              url: Schema.String,
              role: Schema.Literals(["reference", "firstFrame", "lastFrame"]),
            }))),
          }),
          success: Schema.Unknown,
          error: [ApiStudioGenerationError, ...boardErrors],
        }).annotateMerge(
          OpenApi.annotations({ identifier: "studio.board.import", summary: "Import an asset generation into a board card" }),
        ),
        HttpApiEndpoint.post("boardCovers", `${root}/boards/covers`, {
          payload: Schema.Struct({ sessionIDs: Schema.Array(Schema.String).check(Schema.isMaxLength(50)) }),
          success: Schema.Unknown,
          error: [ApiStudioGenerationError, ...boardErrors],
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.board.covers", summary: "Read Studio board cover summaries" })),
      )
      .add(
        HttpApiEndpoint.post("initializeRecommendation", "/studio/prompt-recommendations", {
          payload: InitializePayload, success: RecommendationResponse, error: recommendationErrors,
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.prompt-recommendations.initialize", summary: "Initialize Studio prompt recommendation" })),
        HttpApiEndpoint.post("dismissRecommendation", "/studio/sessions/:sessionID/prompt-recommendations/:guidePartID/dismiss", {
          params: { sessionID: Schema.String, guidePartID: Schema.String }, success: RecommendationResponse, error: recommendationErrors,
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.prompt-recommendations.dismiss", summary: "Dismiss unused Studio prompt recommendation" })),
        HttpApiEndpoint.post("submitExpansion", "/studio/prompt-expansions", {
          payload: ExpansionPayload, success: RecommendationResponse.annotate({ httpApiStatus: 202 }), error: recommendationErrors,
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.prompt-expansions.create", summary: "Submit Studio prompt expansion" })),
        HttpApiEndpoint.get("getRecommendationState", "/studio/sessions/:sessionID/prompt-recommendation", {
          params: { sessionID: Schema.String }, query: { guidePartID: Schema.optional(Schema.String) }, success: RecommendationState, error: recommendationErrors,
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.prompt-recommendations.get", summary: "Read Studio prompt recommendation" })),
        HttpApiEndpoint.post("cancelExpansion", "/studio/sessions/:sessionID/prompt-expansions/:assistantMessageID/cancel", {
          params: { sessionID: Schema.String, assistantMessageID: Schema.String }, success: RecommendationResponse, error: recommendationErrors,
        }).annotateMerge(OpenApi.annotations({ identifier: "studio.prompt-expansions.cancel", summary: "Cancel Studio prompt expansion" })),
      )
      .add(
        HttpApiEndpoint.get("listPromptTags", StudioPaths.promptTags, {
          success: described(Schema.Unknown, "Prompt tags list"),
          error: ApiStudioGenerationError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.prompt-tags.list",
            summary: "Get prompt tags",
            description: "Returns prompt tag categories from the internal image API.",
          }),
        ),
        HttpApiEndpoint.post("createPromptGen", StudioPaths.promptGen, {
          payload: StudioPromptGenPayload,
          success: described(Schema.Unknown, "Prompt generation result"),
          error: ApiStudioGenerationError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.prompt-gen.create",
            summary: "Generate prompt from reference image",
            description: "Returns generated prompt text from the internal image prompt generation API.",
          }),
        ),
        HttpApiEndpoint.post("createLayerDecompose", StudioPaths.layerDecompose, {
          payload: StudioLayerDecomposePayload,
          success: described(Schema.Unknown, "Layer decomposition result"),
          error: ApiStudioGenerationError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.layer-decompose.create",
            summary: "Decompose an image into layers",
            description: "Creates a layer decomposition task for a single image, waits for it to finish, and returns the base image and the layers.",
          }),
        ),
        HttpApiEndpoint.post("createStyleDescriptionGen", StudioPaths.styleDescriptionGen, {
          payload: StudioStyleDescriptionGenPayload,
          success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.style-description-gen.create",
            summary: "Generate style description",
            description: "Streams style description fields from the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.post("publishTemplate", StudioPaths.templatePublish, {
          payload: StudioTemplatePublishPayload,
          success: described(Schema.Unknown, "Studio template publish result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-publish.create",
            summary: "Publish Studio template",
            description: "Publishes a Studio style template or preset recipe using the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.put("updateTemplate", StudioPaths.templateUpdate, {
          params: { templateID: Schema.String },
          query: StudioTemplateDetailQuery,
          payload: StudioTemplateUpdatePayload,
          success: described(Schema.Unknown, "Studio template update result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-update.update",
            summary: "Update Studio template",
            description: "Updates a Studio style template or preset recipe using the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.delete("deleteTemplate", StudioPaths.templateDelete, {
          params: { templateID: Schema.String },
          query: StudioTemplateDetailQuery,
          success: described(Schema.Unknown, "Studio template delete result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-delete.delete",
            summary: "Delete Studio template",
            description: "Deletes a Studio template using the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.get("listTemplates", StudioPaths.templateList, {
          query: StudioTemplateListQuery,
          success: described(Schema.Unknown, "Studio template list result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-list.list",
            summary: "List Studio templates",
            description: "Returns paged Studio style templates from the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.get("getTemplateDetail", StudioPaths.templateDetail, {
          params: { templateID: Schema.String },
          query: StudioTemplateDetailQuery,
          success: described(Schema.Unknown, "Studio template detail result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-detail.get",
            summary: "Get Studio template detail",
            description: "Returns a Studio template by id from the internal Studio style template API.",
          }),
        ),
        HttpApiEndpoint.post("searchTemplateUsers", StudioPaths.templateUserSearch, {
          payload: StudioTemplateUserSearchPayload,
          success: described(Schema.Unknown, "Studio template user search result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.template-user-search.create",
            summary: "Search Studio template visible users",
            description: "Searches users for Studio template permission settings.",
          }),
        ),
        HttpApiEndpoint.post("createGeneration", StudioPaths.generations, {
          payload: StudioGenerationPayload,
          success: described(StudioGenerationResult, "Studio generation result"),
          error: [
            HttpApiError.BadRequest,
            ApiStudioGenerationError,
            ...boardErrors,
            RecommendationErrorBody.annotate({ httpApiStatus: 409 }),
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.create",
            summary: "Create Studio image generation",
            description: "Generate images using the built-in Studio image generation tool.",
          }),
        ),
        HttpApiEndpoint.post("createEditorEntry", StudioPaths.editorEntries, {
          payload: StudioEditorEntryPayload,
          success: described(StudioEditorEntryResult, "Studio editor entry result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError, RecommendationErrorBody.annotate({ httpApiStatus: 409 })],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.editor-entries.create",
            summary: "Create Studio editor entry",
            description: "Persists a Studio editor entry conversation turn without starting a generation.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.post("cancelGeneration", StudioPaths.generationCancel, {
          params: { generationID: Schema.String },
          success: described(StudioGenerationResult, "Cancelled Studio generation"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.cancel",
            summary: "Cancel Studio generation",
            description: "Cancels an active asynchronous Studio generation.",
          }),
        ),
        HttpApiEndpoint.post("rebootGeneration", StudioPaths.generationReboot, {
          params: { generationID: Schema.String },
          query: { operationID: Schema.optional(Schema.String) },
          success: described(StudioGenerationResult, "Rebooted Studio generation"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError, ...boardErrors, RecommendationErrorBody.annotate({ httpApiStatus: 409 })],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.reboot",
            summary: "Reboot Studio generation",
            description: "Reboots a failed asynchronous Studio generation with an existing provider task id.",
          }),
        ),
        HttpApiEndpoint.get("getGeneration", StudioPaths.generation, {
          params: { generationID: Schema.String },
          success: described(StudioGenerationResult, "Studio generation status"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.get",
            summary: "Get Studio generation",
            description: "Get the current status and result of an asynchronous Studio generation.",
          }),
        ),
        HttpApiEndpoint.post("saveGenerationVideoPoster", StudioPaths.generationVideoPoster, {
          params: { generationID: Schema.String },
          payload: Schema.Struct({
            mediaIndex: Schema.Number,
            content: Schema.String,
            sourceToken: Schema.optional(Schema.String),
          }),
          success: described(Schema.Struct({ thumbnailUrl: Schema.String }), "Saved Studio video poster"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.video-poster.save",
            summary: "Save Studio video poster",
            description: "Persists a browser-captured video frame without changing generation status.",
            exclude: true,
          }),
        ),
        HttpApiEndpoint.get("getGenerationThumbnailSource", StudioPaths.generationThumbnailSource, {
          params: { generationID: Schema.String, mediaIndex: Schema.String },
          success: described(Schema.String.pipe(HttpApiSchema.asText({ contentType: "*" })), "Studio thumbnail source"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.thumbnail-source.get",
            summary: "Read Studio thumbnail source",
            description: "Returns the persisted generation image bytes for same-origin browser thumbnail generation.",
            exclude: true,
          }),
        ),
        HttpApiEndpoint.post("saveGenerationThumbnail", StudioPaths.generationThumbnail, {
          params: { generationID: Schema.String, mediaIndex: Schema.String },
          payload: Schema.Struct({ content: Schema.String, sourceToken: Schema.optional(Schema.String) }),
          success: described(Schema.Struct({ thumbnailUrl: Schema.String }), "Saved Studio media thumbnail"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.thumbnail.save",
            summary: "Save Studio media thumbnail",
            description: "Persists a browser-generated WebP thumbnail without changing generation status.",
            exclude: true,
          }),
        ),
        HttpApiEndpoint.post("invalidateGenerationThumbnail", StudioPaths.generationThumbnailInvalidate, {
          params: { generationID: Schema.String, mediaIndex: Schema.String },
          success: described(Schema.Struct({ invalidated: Schema.Boolean }), "Invalidated Studio media thumbnail"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.thumbnail.invalidate",
            summary: "Invalidate Studio media thumbnail",
            description: "Removes a thumbnail that the browser could not decode and queues it for regeneration.",
            exclude: true,
          }),
        ),
        HttpApiEndpoint.post("ensureSessionThumbnails", StudioPaths.sessionThumbnailsEnsure, {
          params: { sessionID: Schema.String },
          success: described(Schema.Struct({ queued: Schema.Number }), "Queued Studio thumbnail jobs"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.sessions.thumbnails.ensure",
            summary: "Ensure Studio session thumbnails",
            description: "Queues missing image thumbnails for a Studio session without waiting for processing.",
            exclude: true,
          }),
        ),
      )
      .add(
        HttpApiEndpoint.post("refreshGeneration", StudioPaths.generationRefresh, {
          params: { generationID: Schema.String },
          success: described(StudioGenerationResult, "Refreshed Studio generation"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError, ...boardErrors, RecommendationErrorBody.annotate({ httpApiStatus: 409 })],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.generations.refresh",
            summary: "Refresh Studio generation",
            description: "Queries an abnormal Studio generation or reconciles an unresolved board reboot.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.get("listHistory", StudioPaths.history, {
          query: StudioHistoryListQuery,
          success: described(StudioHistoryListResult, "Studio history media list"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.history.list",
            summary: "List Studio history media",
            description: "Returns all Studio media across sessions, including media from deleted sessions.",
          }),
        ),
        HttpApiEndpoint.post("snapshotSession", StudioPaths.historySnapshot, {
          payload: StudioHistorySnapshotPayload,
          success: described(Schema.Struct({ snapshotted: Schema.Number }), "Snapshot result"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.history.snapshot",
            summary: "Snapshot session media to history",
            description: "Copies a session's media to the history table before session deletion, and re-materializes imported session parts so re-opening a share restores assets deleted from history.",
          }),
        ),
        HttpApiEndpoint.post("deleteHistoryMedia", StudioPaths.historyDelete, {
          payload: StudioHistoryDeletePayload,
          success: described(Schema.Struct({ deleted: Schema.Number }), "Deleted media count"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.history.delete",
            summary: "Delete Studio history media",
            description: "Permanently removes history media entries. The underlying session generation data and files are not deleted.",
          }),
        ),
        HttpApiEndpoint.get("listExcludedHistoryIds", StudioPaths.historyExcluded, {
          success: described(StudioHistoryExcludedIdsResult, "Excluded media IDs"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.history.excluded.list",
            summary: "List excluded Studio history media IDs",
            description: "Returns media IDs that were deleted from Studio history and must stay excluded.",
          }),
        ),
        HttpApiEndpoint.get("getHistoryRevision", StudioPaths.historyRevision, {
          success: described(StudioHistoryRevisionResult, "Studio history revision"),
          error: [HttpApiError.BadRequest, ApiStudioGenerationError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "studio.history.revision",
            summary: "Get Studio history revision",
            description: "Returns a lightweight fingerprint of a directory's Studio history so clients can skip refetching unchanged data.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "studio",
          description: "Experimental HttpApi Studio routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
