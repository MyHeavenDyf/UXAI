import { describe, expect, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2/client"
import { getDefaultDimensions, getModelResolutionKey, isStudioGenerationStatusRegression, studioGenerationTitle, studioResultCardStatus, isPromptExpansionGeneration, studioRegenerationExtra } from "./studio-shared"
import { buildStudioConversationContext, buildStudioTurns, layerSeparationOriginalImage, parseToolMedia, parseToolImages, parseToolVideos, studioPendingTurnDisplayID } from "./turns"
import type { StudioGenerationResult } from "./types"

test("keeps imported local originals in legacy image and video outputs", () => {
  const image = "/Users/new/sessions/.octo/ses_new/outputs/图 #1.png"
  const video = "C:\\Users\\new\\sessions\\.octo\\ses_new\\outputs\\result.mp4"
  expect(parseToolImages(JSON.stringify({ images: [image] }))).toEqual([image])
  expect(parseToolVideos(JSON.stringify({ videos: [video] }))).toEqual([video])
  expect(parseToolMedia(JSON.stringify({ media: [{ id: "image", kind: "image", url: image }] }))[0].url).toBe(image)
})

test("ignores inline data and blob urls when resolving the layer separation original", () => {
  expect(layerSeparationOriginalImage({
    referenceImages: ["data:image/png;base64,AAAA"],
    sourceImage: "blob:http://localhost/1",
  })).toBeUndefined()
  expect(layerSeparationOriginalImage({
    referenceImages: ["data:image/png;base64,AAAA"],
    sourceImage: "https://example.com/original.png",
  })).toBe("https://example.com/original.png")
})

describe("Studio generation status merging", () => {
  test("rejects active states after a terminal state", () => {
    expect(isStudioGenerationStatusRegression("create_failed", "running")).toBe(true)
    expect(isStudioGenerationStatusRegression("create_failed", "queued")).toBe(true)
    expect(isStudioGenerationStatusRegression("failed", "running")).toBe(true)
    expect(isStudioGenerationStatusRegression("failed", "queued")).toBe(true)
    expect(isStudioGenerationStatusRegression("succeeded", "running")).toBe(true)
    expect(isStudioGenerationStatusRegression("succeeded", "queued")).toBe(true)
    expect(isStudioGenerationStatusRegression("abnormal", "running")).toBe(true)
    expect(isStudioGenerationStatusRegression("abnormal", "queued")).toBe(true)
  })

  test("rejects stale creation metadata after submission or cancellation", () => {
    for (const status of ["queued", "running", "succeeded", "create_failed", "failed", "abnormal"] as const) {
      expect(isStudioGenerationStatusRegression(status, "creating")).toBe(true)
    }
    expect(isStudioGenerationStatusRegression("creating", "running")).toBe(false)
    expect(isStudioGenerationStatusRegression("creating", "create_failed")).toBe(false)
  })

  test("allows active progress and terminal transitions", () => {
    expect(isStudioGenerationStatusRegression("queued", "running")).toBe(false)
    expect(isStudioGenerationStatusRegression("running", "queued")).toBe(false)
    expect(isStudioGenerationStatusRegression("running", "failed")).toBe(false)
    expect(isStudioGenerationStatusRegression("running", "succeeded")).toBe(false)
  })
})

describe("Studio generation titles", () => {
  test("labels layer separation states as layer separation", () => {
    expect(studioGenerationTitle("image.layer-separation", "running")).toBe("图层分离中")
    expect(studioGenerationTitle("image.layer-separation", "succeeded")).toBe("图层分离完成")
    expect(studioGenerationTitle("image.layer-separation", "create_failed")).toBe("图层分离创建失败")
    expect(studioGenerationTitle("image.layer-separation", "failed")).toBe("图层分离失败")
    expect(studioGenerationTitle("image.layer-separation", "abnormal")).toBe("图层分离状态异常")
  })

  test("keeps ordinary image and video generation titles unchanged", () => {
    expect(studioGenerationTitle("image.generate", "running")).toBe("图片生成中")
    expect(studioGenerationTitle("image.generate", "create_failed")).toBe("图片创建失败")
    expect(studioGenerationTitle("image.generate", "abnormal")).toBe("图片状态异常")
    expect(studioGenerationTitle("video.generate", "succeeded")).toBe("视频生成完成")
    expect(studioGenerationTitle("video.generate", "create_failed")).toBe("视频创建失败")
  })
})

describe("Studio result-card status", () => {
  test("preserves creation while the tool and page are busy", () => {
    expect(studioResultCardStatus({
      result: { status: "creating", images: [] },
      busy: true,
      toolRunning: true,
    })).toBe("creating")
  })

  test("keeps a running generation with a legacy transient error in the generating state", () => {
    expect(studioResultCardStatus({
      result: { status: "running", images: [], error: "query_task returned status=500" },
      busy: true,
      toolRunning: true,
    })).toBe("running")
  })

  test("shows an error only after the generation reaches a failure status", () => {
    expect(studioResultCardStatus({
      result: { status: "failed", images: [], error: "query_task returned failure" },
      busy: false,
      toolRunning: false,
    })).toBe("failed")
  })

  test("keeps an abnormal generation distinct from a real provider failure", () => {
    expect(studioResultCardStatus({
      result: { status: "abnormal", images: [], error: "供应商原始错误不应展示" },
      busy: false,
      toolRunning: false,
    })).toBe("abnormal")
  })
})

describe("Studio model resolution mapping", () => {
  test.each(["seedream-5-pro", "Seedream 5.0 Pro"])("recognizes %s", (model) => {
    expect(getModelResolutionKey(model)).toBe("2k")
    expect(getDefaultDimensions(model, "3:4")).toEqual({ width: 1728, height: 2304 })
    expect(getDefaultDimensions(model, "16:9")).toEqual({ width: 2848, height: 1600 })
  })

  test("recognizes the persisted Seedream display name", () => {
    expect(getModelResolutionKey("Seedream 5.0 Lite")).toBe("2k")
    expect(getDefaultDimensions("Seedream 5.0 Lite", "3:4")).toEqual({ width: 1728, height: 2304 })
  })
})

describe("Studio structured media", () => {
  test("preserves original and generated thumbnail fields", () => {
    expect(parseToolMedia(JSON.stringify({
      media: [{
        id: "studio_img_1",
        kind: "image",
        url: "https://example.com/original.png",
        remoteUrl: "https://example.com/original.png",
        thumbnailUrl: ".octo/ses_1/thumbnails/studio_gen_1-0.webp",
        thumbnailStatus: "ready",
        width: 2048,
        height: 1024,
      }],
    }))).toEqual([{
      id: "studio_img_1",
      kind: "image",
      url: "https://example.com/original.png",
      remoteUrl: "https://example.com/original.png",
      thumbnailUrl: ".octo/ses_1/thumbnails/studio_gen_1-0.webp",
      thumbnailStatus: "ready",
      width: 2048,
      height: 1024,
      duration: undefined,
    }])
  })
})

const userMessage = (id: string, time = 1) =>
  ({
    id,
    sessionID: "ses_1",
    role: "user",
    time: { created: time },
    agent: "assistant",
    model: { providerID: "openai", modelID: "gpt" },
  }) as Message

const assistantMessage = (id: string, time = 1, parentID = "msg_0") =>
  ({
    id,
    sessionID: "ses_1",
    role: "assistant",
    time: { created: time },
    agent: "assistant",
    model: { providerID: "openai", modelID: "gpt" },
    parentID,
    modelID: "gpt",
    providerID: "openai",
    mode: "default",
  }) as unknown as Message

const textPart = (id: string, messageID: string, text: string) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "text",
    text,
  }) as Part

const toolPart = (id: string, messageID: string, output: string, tool = "jimeng_image_generate", input?: Record<string, unknown>) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    tool,
    state: {
      status: "completed",
      title: "图片生成",
      time: { start: 1, end: 2 },
      input,
      output,
    },
  }) as Part

const attachmentToolPart = (id: string, messageID: string, url: string, tool = "jimeng_image_generate", mime = "image/png") =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool,
    state: {
      status: "completed",
      title: "图片生成",
      time: { start: 1, end: 2 },
      output: JSON.stringify({ ok: true, imageCount: 1, primaryImage: "jimeng-1.png" }),
      attachments: [{ mime, url, filename: "jimeng-1.png" }],
    },
  }) as Part

const runningToolPart = (
  id: string,
  messageID: string,
  tool = "internel_image_generate",
  studio?: Record<string, unknown>,
  input: Record<string, unknown> = {},
) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool,
    state: {
      status: "running",
      title: "图片生成",
      time: { start: 1 },
      input: { capability: "image.generate", aspectRatio: "3:4", ...input },
      metadata: studio ? { studio } : undefined,
    },
  }) as Part

const erroredToolPart = (
  id: string,
  messageID: string,
  capability: "image.generate" | "video.generate" | "image.layer-separation",
  error = "用户取消生成",
  status: "create_failed" | "failed" | "abnormal" = "failed",
  input: Record<string, unknown> = {},
) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool: "internel_image_generate",
    state: {
      status: "error",
      time: { start: 1, end: 2 },
      input: { capability, aspectRatio: capability === "video.generate" ? "16:9" : "3:4", ...input },
      error,
      metadata: {
        studio: {
          generationID: `studio_gen_${id}`,
          status,
          rawStatus: 4,
          progress: 0,
        },
      },
    },
  }) as Part

const editorEntryToolPart = (
  id: string,
  messageID: string,
  capability: "image.upscale" | "image.cutout" | "image.inpaint" | "image.outpaint",
  entryID: string,
) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `studio_editor_entry_${entryID}`,
    tool: "studio_editor_entry",
    state: {
      status: "completed",
      title: "进入编辑区",
      time: { start: 1, end: 1 },
      input: { capability, entryID },
      output: JSON.stringify({ type: "editor_entry", capability, entryID }),
      metadata: {
        studio: {
          type: "editor_entry",
          capability,
          entryID,
        },
      },
    },
  }) as Part

const contentFileToolPart = (id: string, messageID: string, url: string, tool = "internel_image_generate") =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    tool,
    state: {
      status: "completed",
      title: "图片生成",
      time: { start: 1, end: 2 },
      output: JSON.stringify({ ok: true, imageCount: 1, primaryImage: "internel-1.png" }),
      content: [{ type: "file", uri: url, mime: "image/png", name: "internel-1.png" }],
    },
  }) as unknown as Part

const completedGenerationToolPart = (
  id: string,
  messageID: string,
  input: Record<string, unknown>,
  output: Record<string, unknown> = {},
  tool = "internel_image_generate",
  studio?: Record<string, unknown>,
) =>
  ({
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool,
    state: {
      status: "completed",
      title: "图片生成",
      time: { start: 1, end: 2 },
      input,
      output: JSON.stringify({
        ok: true,
        images: ["https://example.com/regenerate.png"],
        ...output,
      }),
      metadata: studio ? { studio } : undefined,
    },
  }) as Part

const pendingResult = (status: StudioGenerationResult["status"] = "succeeded"): StudioGenerationResult =>
  ({
    id: "studio_pending_1",
    status,
    capability: "image.generate",
    prompt: "生成一张卡通小猫的图",
    provider: "jimeng",
    model: "jimeng_t2i_v40",
    aspectRatio: "3:4",
    images: [],
    createdAt: 1,
    completedAt: status === "succeeded" ? 1 : undefined,
  }) as StudioGenerationResult

describe("buildStudioTurns", () => {
  test("matches the first assistant after a user, ignoring earlier and later alternatives", () => {
    const user = userMessage("user", 2)
    const before = assistantMessage("before", 1, user.id)
    const first = assistantMessage("first", 3, user.id)
    const last = assistantMessage("last", 4, user.id)
    const turns = buildStudioTurns({
      messages: [last, before, user, first],
      parts: {
        [user.id]: [textPart("u", user.id, "问题")],
        [before.id]: [textPart("b", before.id, "之前")],
        [first.id]: [textPart("f", first.id, "正确回复")],
        [last.id]: [textPart("l", last.id, "之后")],
      },
    })
    expect(turns).toHaveLength(1)
    expect(turns[0].assistantText).toBe("正确回复")
    expect(turns[0].isLatest).toBe(true)
  })

  test("hidden guides use the first assistant in original input order", () => {
    const user = userMessage("user", 1)
    const visible = assistantMessage("visible", 2, user.id)
    const hidden = assistantMessage("hidden", 3, user.id)
    const parts = {
      [user.id]: [textPart("u", user.id, "问题")],
      [visible.id]: [textPart("v", visible.id, "普通回复")],
      [hidden.id]: [{
        ...textPart("g", hidden.id, "推荐"),
        metadata: { studioPromptRecommendation: { version: 1, kind: "guide", revision: 1, status: "armed", visible: false } },
      } as Part],
    }
    expect(buildStudioTurns({ messages: [hidden, user, visible], parts })).toEqual([])
    expect(buildStudioTurns({ messages: [visible, hidden, user], parts })[0].assistantText).toBe("普通回复")
  })

  test("same timestamps preserve ID ordering and missing assistants remain empty", () => {
    const user = userMessage("b", 1)
    const before = assistantMessage("a", 1, user.id)
    const after = assistantMessage("c", 1, user.id)
    const missing = userMessage("d", 1)
    const turns = buildStudioTurns({
      messages: [after, missing, before, user],
      parts: { [after.id]: [textPart("p", after.id, "正确回复")] },
    })
    expect(turns.map((turn) => [turn.id, turn.assistantText, turn.isLatest]))
      .toEqual([["studio_b", "正确回复", false], ["studio_d", "", true]])
  })

  test("uses the persisted generation id for completed media", () => {
    const user = userMessage("msg_completed_user")
    const assistant = assistantMessage("msg_completed_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_completed_user", user.id, "生成图片")],
        [assistant.id]: [
          completedGenerationToolPart(
            "prt_completed",
            assistant.id,
            { capability: "image.generate" },
            { media: [{ id: "media_1", kind: "image", url: "https://example.com/result.png" }] },
            "internel_image_generate",
            { generationID: "studio_gen_completed", status: "succeeded", progress: 100 },
          ),
        ],
      },
    })

    expect(turns[0].result?.id).toBe("studio_gen_completed")
  })

  test("restores layer separation layers from the completed tool output, sorted and without the base layer", () => {
    const user = userMessage("msg_layer_user")
    const assistant = assistantMessage("msg_layer_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_layer_user", user.id, "分层")],
        [assistant.id]: [
          completedGenerationToolPart(
            "prt_layer_tool",
            assistant.id,
            { capability: "image.layer-separation" },
            {
              capability: "image.layer-separation",
              images: ["https://example.com/base.png"],
              media: [{ id: "base", kind: "image", url: "https://example.com/base.png" }],
              layers: [
                { image: "https://example.com/base.png", zIndex: 0, name: "底图" },
                { image: "https://example.com/layer-2.png", zIndex: 2, name: "素材 2" },
                { image: "https://example.com/layer-1.png", zIndex: 1, name: "素材 1" },
              ],
            },
            "internel_image_generate",
            { generationID: "studio_gen_layer", status: "succeeded", progress: 100 },
          ),
        ],
      },
    })

    expect(turns[0].result?.capability).toBe("image.layer-separation")
    expect(turns[0].toolTitle).toBe("图层分离完成")
    expect(turns[0].result?.images.map((image) => image.url)).toEqual(["https://example.com/base.png"])
    expect(turns[0].result?.layers?.map((layer) => [layer.zIndex, layer.image])).toEqual([
      [1, "https://example.com/layer-1.png"],
      [2, "https://example.com/layer-2.png"],
    ])
  })

  test("restores layer separation turns that only contain layers without result images", () => {
    const user = userMessage("msg_layer_only_user")
    const assistant = assistantMessage("msg_layer_only_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_layer_only_user", user.id, "分层")],
        [assistant.id]: [
          completedGenerationToolPart(
            "prt_layer_only_tool",
            assistant.id,
            {
              capability: "image.layer-separation",
              referenceImages: [".octo/ses_1/uploads/reference-1.png"],
            },
            {
              capability: "image.layer-separation",
              images: [],
              media: [],
              layers: [{ image: "layer-1.png", zIndex: 1, name: "素材 1" }],
            },
            "internel_image_generate",
            { generationID: "studio_gen_layer_only", status: "succeeded", progress: 100 },
          ),
        ],
      },
    })

    expect(turns[0].result?.capability).toBe("image.layer-separation")
    expect(turns[0].toolTitle).toBe("图层分离完成")
    expect(turns[0].result?.images).toEqual([])
    expect(turns[0].result?.layers?.map((layer) => [layer.zIndex, layer.image])).toEqual([
      [1, "layer-1.png"],
    ])
    expect(buildStudioConversationContext({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_layer_only_user", user.id, "分层")],
        [assistant.id]: [completedGenerationToolPart(
          "prt_layer_only_tool",
          assistant.id,
          { capability: "image.layer-separation", prompt: "把主体和背景分层" },
          {
            capability: "image.layer-separation",
            images: [],
            media: [],
            layers: [{ image: "layer-1.png", zIndex: 1, name: "素材 1" }],
          },
          "internel_image_generate",
          { generationID: "studio_gen_layer_only", status: "succeeded", progress: 100 },
        )],
      },
    })).toBe("把主体和背景分层")
  })

  test("restores persisted editor entry turns", () => {
    const user = userMessage("msg_editor_user")
    const assistant = assistantMessage("msg_editor_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_editor_user", user.id, "变清晰")],
        [assistant.id]: [
          textPart("p_editor_assistant", assistant.id, "点击前往编辑区"),
          editorEntryToolPart("p_editor_tool", assistant.id, "image.upscale", "entry_1"),
        ],
      },
    })

    expect(turns).toHaveLength(1)
    expect(turns[0].editCapability).toBe("image.upscale")
    expect(turns[0].editorEntryID).toBe("entry_1")
    expect(turns[0].result).toBeUndefined()
    expect(turns[0].toolTitle).toBeUndefined()
    expect(turns[0].isLatest).toBe(true)
  })

  test("keeps multiple editor entry turns in order", () => {
    const user1 = userMessage("msg_editor_user_1", 1)
    const assistant1 = assistantMessage("msg_editor_assistant_1", 2, user1.id)
    const user2 = userMessage("msg_editor_user_2", 3)
    const assistant2 = assistantMessage("msg_editor_assistant_2", 4, user2.id)
    const turns = buildStudioTurns({
      messages: [user2, assistant2, user1, assistant1],
      parts: {
        [user1.id]: [textPart("p_editor_user_1", user1.id, "变清晰")],
        [assistant1.id]: [editorEntryToolPart("p_editor_tool_1", assistant1.id, "image.upscale", "entry_1")],
        [user2.id]: [textPart("p_editor_user_2", user2.id, "扩图")],
        [assistant2.id]: [editorEntryToolPart("p_editor_tool_2", assistant2.id, "image.outpaint", "entry_2")],
      },
    })

    expect(turns.map((turn) => turn.editCapability)).toEqual(["image.upscale", "image.outpaint"])
    expect(turns[0].isLatest).toBe(false)
    expect(turns[1].isLatest).toBe(true)
  })

  test("keeps earlier turns when a second user message arrives", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)
    const m2 = userMessage("msg_3", 3)
    const a2 = assistantMessage("msg_4", 4, m2.id)

    const turns = buildStudioTurns({
      messages: [m1, a1, m2, a2],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "第一轮")],
        [a1.id]: [
          textPart("p_2", a1.id, "第一轮回复"),
          toolPart("p_3", a1.id, JSON.stringify({ images: ["https://example.com/one.png"] })),
        ],
        [m2.id]: [textPart("p_4", m2.id, "第二轮")],
        [a2.id]: [textPart("p_5", a2.id, "第二轮回复")],
      },
    })

    expect(turns).toHaveLength(2)
    expect(turns[0].userText).toBe("第一轮")
    expect(turns[0].assistantText).toBe("第一轮回复")
    expect(turns[0].result?.images[0]?.url).toBe("https://example.com/one.png")
    expect(turns[0].isLatest).toBe(false)
    expect(turns[1].userText).toBe("第二轮")
    expect(turns[1].assistantText).toBe("第二轮回复")
    expect(turns[1].isLatest).toBe(true)
  })

  test("sorts messages before building turns", () => {
    const m1 = userMessage("msg_1", 1)
    const a1 = assistantMessage("msg_2", 2, m1.id)
    const m2 = userMessage("msg_3", 3)
    const a2 = assistantMessage("msg_4", 4, m2.id)

    const turns = buildStudioTurns({
      messages: [a2, m2, a1, m1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "第一轮")],
        [a1.id]: [textPart("p_2", a1.id, "第一轮回复"), toolPart("p_3", a1.id, JSON.stringify({ images: ["https://example.com/one.png"] }))],
        [m2.id]: [textPart("p_4", m2.id, "第二轮")],
        [a2.id]: [textPart("p_5", a2.id, "第二轮回复")],
      },
    })

    expect(turns).toHaveLength(2)
    expect(turns[0].userText).toBe("第一轮")
    expect(turns[1].userText).toBe("第二轮")
  })

  test("hides internal tool settings from studio center user text", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [
          textPart(
            "p_1",
            m1.id,
            [
              "用户需求：生成一张卡通小猫的图",
              "能力：image.generate",
              "风格模型：千问",
              "画幅比例：3:4",
              "生成数量：1",
              "当前选中的生图工具：internel_image_generate",
              '工具参数JSON：{"styleModel":"千问","aspectRatio":"3:4","count":1}',
              "调用生图工具时必须使用工具参数JSON中的 styleModel、aspectRatio、count。",
              "输出时先简短说明，再调用对应工具。",
            ].join("\n"),
          ),
        ],
        [a1.id]: [textPart("p_2", a1.id, "好的")],
      },
    })

    expect(turns[0].userText).toBe("生成一张卡通小猫的图")
  })

  test("falls back to the pending generation when messages are still empty", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: pendingResult(),
    })

    expect(turns).toHaveLength(1)
    expect(turns[0].userText).toBe("生成一张卡通小猫的图")
    expect(turns[0].isLatest).toBe(true)
  })

  test("marks fallback pending generations as running", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: pendingResult("running"),
    })

    expect(turns[0].toolTitle).toBe("图片生成中")
    expect(turns[0].toolRunning).toBe(true)
    expect(turns[0].result?.status).toBe("running")
  })

  test("keeps queued video fallback labelled as video generation", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: {
        ...pendingResult("queued"),
        capability: "video.generate",
        aspectRatio: "16:9",
      },
    })

    expect(turns[0].toolTitle).toBe("视频生成中")
    expect(turns[0].toolRunning).toBe(true)
    expect(turns[0].result?.capability).toBe("video.generate")
  })

  test("labels layer separation fallback as layer separation instead of image generation", () => {
    const running = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: { ...pendingResult("running"), capability: "image.layer-separation", aspectRatio: "auto" },
    })
    const failed = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: { ...pendingResult("failed"), capability: "image.layer-separation", aspectRatio: "auto" },
    })

    expect(running[0].toolTitle).toBe("图层分离中")
    expect(failed[0].toolTitle).toBe("图层分离失败")
  })

  test("rejects a fallback scoped to a different session", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: { ...pendingResult("running"), sessionID: "ses_other" },
      currentSessionID: "ses_current",
    })

    expect(turns).toHaveLength(0)
  })

  test("rejects a session-scoped fallback on the blank new-conversation page", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: { ...pendingResult("running"), sessionID: "ses_previous" },
    })

    expect(turns).toHaveLength(0)
  })

  test("keeps an unscoped fallback on the blank new-conversation page", () => {
    const turns = buildStudioTurns({
      messages: [],
      parts: {},
      fallback: { ...pendingResult("creating") },
    })

    expect(turns).toHaveLength(1)
    expect(turns[0].toolRunning).toBe(true)
  })

  test("restores queued generation progress from running tool metadata", () => {
    const user = userMessage("msg_progress_user")
    const assistant = assistantMessage("msg_progress_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_progress_text", user.id, "生成视频")],
        [assistant.id]: [
          runningToolPart("p_progress_tool", assistant.id, "internel_image_generate", {
            generationID: "studio_gen_1",
            status: "queued",
            progress: 12,
            order: 3,
            rawStatus: 6,
          }),
        ],
      },
    })

    expect(turns[0].result?.id).toBe("studio_gen_1")
    expect(turns[0].result?.status).toBe("queued")
    expect(turns[0].result?.progress).toBe(12)
    expect(turns[0].result?.order).toBe(3)
    expect(turns[0].result?.rawStatus).toBe(6)
  })

  test("restores creating generation state from running tool metadata", () => {
    const user = userMessage("msg_progress_user")
    const assistant = assistantMessage("msg_progress_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_progress_text", user.id, "生成视频")],
        [assistant.id]: [
          runningToolPart("p_progress_tool", assistant.id, "internel_image_generate", {
            generationID: "studio_gen_1",
            status: "creating",
            progress: 0,
          }),
        ],
      },
    })

    expect(turns[0].result?.id).toBe("studio_gen_1")
    expect(turns[0].result?.status).toBe("creating")
    expect(turns[0].result?.progress).toBe(0)
    expect(turns[0].result?.order).toBeUndefined()
    expect(turns[0].result?.rawStatus).toBeUndefined()
  })

  test("preserves video capability after cancelling the first generation", () => {
    const user = userMessage("msg_video_user")
    const assistant = assistantMessage("msg_video_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_video_text", user.id, "生成一段海边日落视频")],
        [assistant.id]: [erroredToolPart("p_video_tool", assistant.id, "video.generate")],
      },
    })

    expect(turns[0].toolTitle).toBe("视频生成失败")
    expect(turns[0].toolError).toBe("用户取消生成")
    expect(turns[0].result?.id).toBe("studio_gen_p_video_tool")
    expect(turns[0].result?.status).toBe("failed")
    expect(turns[0].result?.capability).toBe("video.generate")
    expect(turns[0].result?.aspectRatio).toBe("16:9")
    expect(turns[0].result?.error).toBe("用户取消生成")
  })

  test("keeps image capability for failed image generations", () => {
    const user = userMessage("msg_image_user")
    const assistant = assistantMessage("msg_image_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_image_text", user.id, "生成一张海报")],
        [assistant.id]: [erroredToolPart("p_image_tool", assistant.id, "image.generate", "生成失败")],
      },
    })

    expect(turns[0].toolTitle).toBe("图片生成失败")
    expect(turns[0].result?.status).toBe("failed")
    expect(turns[0].result?.capability).toBe("image.generate")
    expect(turns[0].result?.error).toBe("生成失败")
  })

  test("labels failed layer separation generations as layer separation", () => {
    const user = userMessage("msg_layer_failed_user")
    const assistant = assistantMessage("msg_layer_failed_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_layer_failed_text", user.id, "分层")],
        [assistant.id]: [erroredToolPart("p_layer_failed_tool", assistant.id, "image.layer-separation", "生成失败")],
      },
    })

    expect(turns[0].toolTitle).toBe("图层分离失败")
    expect(turns[0].result?.capability).toBe("image.layer-separation")
  })

  test("restores timeout exceptions with the fixed abnormal copy", () => {
    const user = userMessage("msg_abnormal_user")
    const assistant = assistantMessage("msg_abnormal_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_abnormal_text", user.id, "生成一张海报")],
        [assistant.id]: [erroredToolPart(
          "p_abnormal_tool",
          assistant.id,
          "image.generate",
          "生成耗时较长，状态异常，请刷新状态",
          "abnormal",
        )],
      },
    })

    expect(turns[0].toolTitle).toBe("图片状态异常")
    expect(turns[0].result?.status).toBe("abnormal")
    expect(turns[0].result?.error).toBe("生成耗时较长，状态异常，请刷新状态")
  })

  test("uses display prompt for regenerated turns while keeping the effective generation prompt", () => {
    const user = userMessage("msg_regenerate_user")
    const assistant = assistantMessage("msg_regenerate_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_regenerate_text", user.id, "一只大黄狗，阳光草地，胶片质感")],
        [assistant.id]: [
          textPart("p_regenerate_assistant", assistant.id, "好的，我会按当前结果的配置重新生成。"),
          completedGenerationToolPart("p_regenerate_tool", assistant.id, {
            capability: "image.generate",
            prompt: "一只大黄狗",
            displayPrompt: "再次生成",
            detailPrompt: "一只大黄狗在草地上奔跑",
            detailTitle: "草地大黄狗",
            refinedPrompt: "一只大黄狗，阳光草地，胶片质感",
            effectivePrompt: "一只大黄狗，阳光草地，胶片质感",
            aspectRatio: "3:4",
          }),
        ],
      },
    })

    expect(turns[0].userText).toBe("再次生成")
    expect(turns[0].assistantText).toBe("好的，我会按当前结果的配置重新生成。")
    expect(turns[0].result?.prompt).toBe("一只大黄狗，阳光草地，胶片质感")
    expect(turns[0].result?.displayPrompt).toBe("再次生成")
    expect(turns[0].result?.detailPrompt).toBe("一只大黄狗在草地上奔跑")
    expect(turns[0].result?.detailTitle).toBe("草地大黄狗")
  })

  test("uses the original user bubble as the detail prompt for legacy turns", () => {
    const user = userMessage("msg_legacy_detail_user")
    const assistant = assistantMessage("msg_legacy_detail_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_legacy_detail_text", user.id, "雨中的木屋")],
        [assistant.id]: [completedGenerationToolPart("p_legacy_detail_tool", assistant.id, {
          capability: "image.generate",
          prompt: "雨中的木屋",
          refinedPrompt: "一座坐落在雨幕中的温暖木屋，电影感光影",
          aspectRatio: "3:4",
        })],
      },
    })

    expect(turns[0].result?.prompt).toBe("一座坐落在雨幕中的温暖木屋，电影感光影")
    expect(turns[0].result?.detailPrompt).toBe("雨中的木屋")
  })

  test("preserves an empty detail prompt for frame-based video generation", () => {
    const user = userMessage("msg_empty_video_detail_user")
    const assistant = assistantMessage("msg_empty_video_detail_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_empty_video_detail_text", user.id, "根据首尾帧生成自然连贯的视频")],
        [assistant.id]: [completedGenerationToolPart("p_empty_video_detail_tool", assistant.id, {
          capability: "video.generate",
          prompt: "根据首尾帧生成自然连贯的视频",
          detailPrompt: "",
          aspectRatio: "16:9",
        }, {
          videos: ["https://example.com/frame-video.mp4"],
        })],
      },
    })

    expect(turns[0].userText).toBe("根据首尾帧生成自然连贯的视频")
    expect(turns[0].result?.prompt).toBe("根据首尾帧生成自然连贯的视频")
    expect(turns[0].result?.detailPrompt).toBe("")
  })

  test("preserves an empty detail prompt for regenerated turns", () => {
    const user = userMessage("msg_empty_regenerate_detail_user")
    const assistant = assistantMessage("msg_empty_regenerate_detail_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_empty_regenerate_detail_text", user.id, "再次生成")],
        [assistant.id]: [completedGenerationToolPart("p_empty_regenerate_detail_tool", assistant.id, {
          capability: "video.generate",
          prompt: "根据首尾帧生成自然连贯的视频",
          displayPrompt: "再次生成",
          detailPrompt: "",
          aspectRatio: "16:9",
        }, {
          videos: ["https://example.com/regenerated-frame-video.mp4"],
        })],
      },
    })

    expect(turns[0].userText).toBe("再次生成")
    expect(turns[0].result?.displayPrompt).toBe("再次生成")
    expect(turns[0].result?.detailPrompt).toBe("")
  })

  test("preserves an empty detail prompt while generation is running or failed", () => {
    const runningUser = userMessage("msg_empty_running_detail_user", 1)
    const runningAssistant = assistantMessage("msg_empty_running_detail_assistant", 2, runningUser.id)
    const failedUser = userMessage("msg_empty_failed_detail_user", 3)
    const failedAssistant = assistantMessage("msg_empty_failed_detail_assistant", 4, failedUser.id)
    const turns = buildStudioTurns({
      messages: [runningUser, runningAssistant, failedUser, failedAssistant],
      parts: {
        [runningUser.id]: [textPart("p_empty_running_detail_text", runningUser.id, "根据首尾帧生成自然连贯的视频")],
        [runningAssistant.id]: [runningToolPart(
          "p_empty_running_detail_tool",
          runningAssistant.id,
          "internel_image_generate",
          { generationID: "studio_gen_empty_running", status: "running", progress: 20 },
          { capability: "video.generate", aspectRatio: "16:9", detailPrompt: "" },
        )],
        [failedUser.id]: [textPart("p_empty_failed_detail_text", failedUser.id, "根据首尾帧生成自然连贯的视频")],
        [failedAssistant.id]: [erroredToolPart(
          "p_empty_failed_detail_tool",
          failedAssistant.id,
          "video.generate",
          "生成失败",
          "failed",
          { detailPrompt: "" },
        )],
      },
    })

    expect(turns[0].result?.status).toBe("running")
    expect(turns[0].result?.detailPrompt).toBe("")
    expect(turns[1].result?.status).toBe("failed")
    expect(turns[1].result?.detailPrompt).toBe("")
  })

  test("keeps a user-entered prompt that matches the frame-video default text", () => {
    const user = userMessage("msg_matching_default_detail_user")
    const assistant = assistantMessage("msg_matching_default_detail_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_matching_default_detail_text", user.id, "根据首尾帧生成自然连贯的视频")],
        [assistant.id]: [completedGenerationToolPart("p_matching_default_detail_tool", assistant.id, {
          capability: "video.generate",
          prompt: "根据首尾帧生成自然连贯的视频",
          detailPrompt: "根据首尾帧生成自然连贯的视频",
          aspectRatio: "16:9",
        }, {
          videos: ["https://example.com/user-prompt-frame-video.mp4"],
        })],
      },
    })

    expect(turns[0].result?.detailPrompt).toBe("根据首尾帧生成自然连贯的视频")
  })

  test("restores create failure separately from generation failure", () => {
    const user = userMessage("msg_create_failed_user")
    const assistant = assistantMessage("msg_create_failed_assistant", 2, user.id)
    const turns = buildStudioTurns({
      messages: [user, assistant],
      parts: {
        [user.id]: [textPart("p_create_failed_text", user.id, "生成一张海报")],
        [assistant.id]: [
          erroredToolPart(
            "p_create_failed_tool",
            assistant.id,
            "image.generate",
            "最多支持同时进行3个生成任务",
            "create_failed",
          ),
        ],
      },
    })

    expect(turns[0].toolTitle).toBe("图片创建失败")
    expect(turns[0].result?.status).toBe("create_failed")
    expect(turns[0].result?.error).toBe("最多支持同时进行3个生成任务")
  })

  test("builds a continuity summary from the latest completed turn", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const summary = buildStudioConversationContext({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小猫的图")],
        [a1.id]: [
          textPart("p_2", a1.id, "保持可爱风格，背景更明亮"),
          toolPart("p_3", a1.id, JSON.stringify({ images: ["https://example.com/one.png"] }), "jimeng_image_generate", {
            prompt: "生成一张卡通小猫的图",
            effectivePrompt: "一张可爱的卡通小猫插画，背景明亮，整体风格温暖",
          }),
        ],
      },
    })

    expect(summary).toBe("一张可爱的卡通小猫插画，背景明亮，整体风格温暖")
    expect(summary).not.toContain("上一轮助手说明")
    expect(summary).not.toContain("3:4")
    expect(summary).not.toContain("https://example.com/one.png")
  })

  test("uses the last successful generation when the latest turn is not completed", () => {
    const m1 = userMessage("msg_1", 1)
    const a1 = assistantMessage("msg_2", 2, m1.id)
    const m2 = userMessage("msg_3", 3)
    const a2 = assistantMessage("msg_4", 4, m2.id)

    const summary = buildStudioConversationContext({
      messages: [m1, a1, m2, a2],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小猫的图")],
        [a1.id]: [
          textPart("p_2", a1.id, "第一轮完成"),
          toolPart("p_3", a1.id, JSON.stringify({ images: ["https://example.com/one.png"] }), "jimeng_image_generate", {
            prompt: "生成一张卡通小猫的图",
            effectivePrompt: "一张可爱的卡通小猫插画，背景明亮，整体风格温暖",
          }),
        ],
        [m2.id]: [textPart("p_4", m2.id, "把它改成夜景")],
        [a2.id]: [runningToolPart("p_5", a2.id)],
      },
    })

    expect(summary).toBe("一张可爱的卡通小猫插画，背景明亮，整体风格温暖")
    expect(summary).not.toContain("https://example.com/one.png")
    expect(summary).not.toContain("把它改成夜景")
  })

  test("marks internel tool results with the internel provider", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小狗的图")],
        [a1.id]: [
          toolPart("p_2", a1.id, JSON.stringify({ images: ["https://example.com/two.png"] }), "internel_image_generate"),
        ],
      },
    })

    expect(turns[0].result?.provider).toBe("internel")
  })

  test("restores studio generation metadata from unified tool output", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "将当前图片变清晰，提升分辨率和细节")],
        [a1.id]: [
          ({
            id: "p_2",
            sessionID: "ses_1",
            messageID: a1.id,
            type: "tool",
            callID: "call_p_2",
            tool: "internel_image_generate",
            state: {
              status: "completed",
              title: "图片生成",
              input: {
                capability: "image.upscale",
                aspectRatio: "16:9",
              },
              time: { start: 1, end: 2 },
              output: JSON.stringify({
                ok: true,
                capability: "image.upscale",
                toolAction: "super_resolution",
                taskId: "task_1",
                model: "magnify",
                aspectRatio: "16:9",
                width: 1280,
                height: 720,
                images: ["https://example.com/upscaled.png"],
              }),
            },
          }) as unknown as Part,
        ],
      },
    })

    expect(turns[0].result?.capability).toBe("image.upscale")
    expect(turns[0].result?.toolAction).toBe("super_resolution")
    expect(turns[0].result?.taskId).toBe("task_1")
    expect(turns[0].result?.model).toBe("magnify")
    expect(turns[0].result?.aspectRatio).toBe("16:9")
    expect(turns[0].result?.images[0]?.width).toBe(1280)
  })

  test("restores mentions from a style-template generation", () => {
    const m1 = userMessage("msg_template_user")
    const a1 = assistantMessage("msg_template_assistant", 2, m1.id)
    const mention = "@人物\u200B制作一张海报"
    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_template_user", m1.id, mention)],
        [a1.id]: [toolPart(
          "p_template_tool",
          a1.id,
          JSON.stringify({ images: ["https://example.com/result.png"] }),
          "internel_image_generate",
          {
            capability: "image.generate",
            prompt: mention,
            displayPrompt: mention,
            referenceImages: ["https://example.com/person.png"],
            extra: {
              mentionImages: { 人物: "https://example.com/person.png" },
              referenceImageNames: ["人物.png"],
              template: { id: 1, prompt: { custom: mention } },
            },
          },
        )],
      },
    })

    expect(turns[0].userText).toBe(mention)
    expect(turns[0].mentionImages).toEqual({ 人物: "https://example.com/person.png" })
    expect(turns[0].inputImages?.map((image) => image.url)).toEqual(["https://example.com/person.png"])
    // 不是涂鸦编辑发送的消息：没有 doodleEdit 标记
    expect(turns[0].doodleEdit).toBe(false)
  })

  test("marks a turn sent from the doodle edit dialog so its subject mentions render as doodle chips", () => {
    const m1 = userMessage("msg_doodle_1")
    const a1 = assistantMessage("msg_doodle_2", 2, m1.id)
    const mention = "@主体1换成蓝色"

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_doodle_user", m1.id, mention)],
        [a1.id]: [toolPart(
          "p_doodle_tool",
          a1.id,
          JSON.stringify({ images: ["https://example.com/edited.png"] }),
          "internel_image_generate",
          {
            capability: "image.generate",
            prompt: mention,
            displayPrompt: mention,
            effectivePrompt: "图 1 <bbox>200 200 500 500</bbox>换成蓝色",
            referenceImages: ["https://example.com/annotated.png"],
            extra: {
              doodleEdit: true,
              mentionImages: { 主体1: "https://example.com/subject-1.png" },
            },
          },
        )],
      },
    })

    // 气泡里显示用户输入的内容（不是带坐标的提示词），主体物的名称对应它的图片，并带有涂鸦编辑的标记
    expect([turns[0].userText, turns[0].doodleEdit]).toEqual([mention, true])
    expect(turns[0].mentionImages).toEqual({ 主体1: "https://example.com/subject-1.png" })
  })

  test("ignores request urls when extracting images from tool output", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小猫的图")],
        [a1.id]: [
          toolPart(
            "p_2",
            a1.id,
            JSON.stringify({
              ok: true,
              request: {
                url: "https://visual.volcengineapi.com?Action=CVProcess&Version=2022-08-31",
              },
              images: [
                "https://visual.volcengineapi.com?Action=CVProcess&Version=2022-08-31",
                "https://example.com/final.png",
              ],
              primaryImage: "https://example.com/final.png",
            }),
          ),
        ],
      },
    })

    expect(turns[0].result?.images[0]?.url).toBe("https://example.com/final.png")
  })

  test("extracts input thumbnails from image reference images", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "参考这两张图生成")],
        [a1.id]: [
          toolPart(
            "p_2",
            a1.id,
            JSON.stringify({ images: ["https://example.com/final.png"] }),
            "internel_image_generate",
            {
              capability: "image.generate",
              referenceImages: [
                "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/reference-1.png",
                "data:image/png;base64,QUJDREVGRw==",
              ],
            },
          ),
        ],
      },
    })

    expect(turns[0].inputImages?.map((image) => image.url)).toEqual([
      "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/reference-1.png",
      "data:image/png;base64,QUJDREVGRw==",
    ])
  })

  test("extracts input thumbnails from video frames and dedupes references", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)
    const firstFrame = "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/first-frame.png"
    const lastFrame = "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/last-frame.png"

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "用首尾帧生成视频")],
        [a1.id]: [
          toolPart(
            "p_2",
            a1.id,
            JSON.stringify({ videos: ["https://example.com/final.mp4"] }),
            "internel_image_generate",
            {
              capability: "video.generate",
              referenceImages: [firstFrame, lastFrame],
              extra: {
                firstFrame,
                lastFrame,
              },
            },
          ),
        ],
      },
    })

    expect(turns[0].inputImages?.map((image) => image.url)).toEqual([firstFrame, lastFrame])
  })

  test("extracts input thumbnail from edit source image", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "重绘所选区域")],
        [a1.id]: [
          toolPart(
            "p_2",
            a1.id,
            JSON.stringify({ images: ["https://example.com/inpaint.png"] }),
            "internel_image_generate",
            {
              capability: "image.inpaint",
              sourceImage: "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/source.png",
              extra: {
                compositeImage: "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/inpaint-composite.png",
              },
            },
          ),
        ],
      },
    })

    expect(turns[0].inputImages?.map((image) => image.url)).toEqual([
      "/Users/me/project/.octo/artifacts/make/ses_1/studio-inputs/source.png",
    ])
  })

  test("does not extract input thumbnails from provider request only", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张图")],
        [a1.id]: [
          ({
            id: "p_2",
            sessionID: "ses_1",
            messageID: a1.id,
            type: "tool",
            tool: "internel_image_generate",
            state: {
              status: "completed",
              title: "图片生成",
              time: { start: 1, end: 2 },
              input: { capability: "image.generate" },
              metadata: {
                request: {
                  args: {
                    image_base64: "data:image/png;base64,QUJDREVGRw==",
                  },
                },
              },
              output: JSON.stringify({ images: ["https://example.com/final.png"] }),
            },
          }) as unknown as Part,
        ],
      },
    })

    expect(turns[0].inputImages).toEqual([])
  })

  test("uses tool attachments when present", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小狗的图")],
        [a1.id]: [attachmentToolPart("p_2", a1.id, "data:image/png;base64,QUJDREVGRw==")],
      },
    })

    expect(turns[0].result?.images[0]?.url).toBe("data:image/png;base64,QUJDREVGRw==")
    expect(turns[0].result?.images[0]?.kind).toBe("image")
    expect(turns[0].toolTitle).toBe("图片生成完成")
  })

  test("keeps remove_bg png attachment as an image", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "抠图")],
        [a1.id]: [attachmentToolPart("p_2", a1.id, "http://localhost:3000/static/images/remove_bg/test4.png")],
      },
    })

    expect(turns[0].result?.images[0]?.url).toBe("http://localhost:3000/static/images/remove_bg/test4.png")
    expect(turns[0].result?.images[0]?.kind).toBe("image")
  })

  test("keeps remove_bg png tool output as an image", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "抠图")],
        [a1.id]: [
          toolPart(
            "p_2",
            a1.id,
            JSON.stringify({
              images: ["http://localhost:3000/static/images/remove_bg/test4.png"],
              primaryImage: "http://localhost:3000/static/images/remove_bg/test4.png",
            }),
          ),
        ],
      },
    })

    expect(turns[0].result?.images).toHaveLength(1)
    expect(turns[0].result?.images[0]?.kind).toBe("image")
  })

  test("keeps image mime authoritative when url contains mov", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成海报")],
        [a1.id]: [attachmentToolPart("p_2", a1.id, "https://example.com/movie/poster.png")],
      },
    })

    expect(turns[0].result?.images[0]?.kind).toBe("image")
  })

  test("recognizes video attachments by extension and mime", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)
    const m2 = userMessage("msg_3", 3)
    const a2 = assistantMessage("msg_4", 4, m2.id)

    const turns = buildStudioTurns({
      messages: [m1, a1, m2, a2],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成视频")],
        [a1.id]: [attachmentToolPart("p_2", a1.id, "https://example.com/result.MOV?token=1", "internel_image_generate", "")],
        [m2.id]: [textPart("p_3", m2.id, "生成视频")],
        [a2.id]: [attachmentToolPart("p_4", a2.id, "https://example.com/download?id=1", "internel_image_generate", "video/mp4")],
      },
    })

    expect(turns[0].result?.images[0]?.kind).toBe("video")
    expect(turns[1].result?.images[0]?.kind).toBe("video")
  })

  test("uses file content urls when attachments are omitted from tool state", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "生成一张卡通小狗的图")],
        [a1.id]: [contentFileToolPart("p_2", a1.id, "data:image/png;base64,QUJDREVGRw==")],
      },
    })

    expect(turns[0].result?.provider).toBe("internel")
    expect(turns[0].result?.images[0]?.url).toBe("data:image/png;base64,QUJDREVGRw==")
  })

  test("marks the latest running image tool turn", () => {
    const m1 = userMessage("msg_1")
    const a1 = assistantMessage("msg_2", 1, m1.id)

    const turns = buildStudioTurns({
      messages: [m1, a1],
      parts: {
        [m1.id]: [textPart("p_1", m1.id, "继续生成一张卡通小狗的图")],
        [a1.id]: [runningToolPart("p_2", a1.id)],
      },
    })

    expect(turns[0].toolRunning).toBe(true)
    expect(turns[0].toolTitle).toBe("图片生成中")
    expect(turns[0].isLatest).toBe(true)
  })
})


describe("Studio expansion button user bubbles", () => {
  test("hides a persisted button-generated user message before assistant parts arrive", () => {
    const user = userMessage("msg_0")
    const parts: Part[] = [{
      id: "text", messageID: user.id, sessionID: "ses_1", type: "text", text: "采用扩写内容生成",
      metadata: { studioPromptExpansionSource: { assistantMessageID: "expansion-assistant" } },
    }]
    const turns = buildStudioTurns({ messages: [user], parts: { [user.id]: parts } })
    expect(turns[0]?.hideUserBubble).toBe(true)
    expect(turns[0]?.userText).toBe("采用扩写内容生成")
  })

  test("waits for the user text part instead of flashing a placeholder bubble", () => {
    const user = userMessage("msg_0")
    expect(buildStudioTurns({ messages: [user], parts: {} })[0]?.hideUserBubble).toBe(true)
    expect(buildStudioTurns({ messages: [user], parts: {
      [user.id]: [textPart("text", user.id, "普通生成")],
    } })[0]?.hideUserBubble).toBe(false)
  })

  test("restores button origin from a persisted generation request while retaining results", () => {
    const user = userMessage("msg_0")
    const assistant = assistantMessage("msg_1", 2, user.id)
    const turns = buildStudioTurns({ messages: [user, assistant], parts: {
      [user.id]: [textPart("text", user.id, "扩写正文")],
      [assistant.id]: [toolPart("tool", assistant.id, JSON.stringify({ images: ["https://example.com/generated.png"] }),
        "internel_image_generate", {
          capability: "image.generate", prompt: "扩写正文",
          referenceImages: ["https://example.com/reference.png"],
          extra: { skipPromptRefine: true, promptExpansionSource: { assistantMessageID: "expansion-assistant" } },
        })],
    } })
    expect(turns[0]?.hideUserBubble).toBe(true)
    expect(turns[0]?.result?.images).toHaveLength(1)
    expect(turns[0]?.result?.prompt).toBe("扩写正文")
    expect(turns[0]?.inputImages?.map((image) => image.url)).toEqual(["https://example.com/reference.png"])
  })

  test("regeneration removes only button origin and preserves its existing user bubble", () => {
    const original = {
      promptExpansionSource: { assistantMessageID: "expansion-assistant" },
      referenceImageNames: ["reference.webp"], userIdx: "account",
    }
    const extra = studioRegenerationExtra(original)
    expect(isPromptExpansionGeneration(original)).toBe(true)
    expect(isPromptExpansionGeneration(extra)).toBe(false)
    expect(extra).toMatchObject({ skipPromptRefine: true, referenceImageNames: ["reference.webp"], userIdx: "account" })
    expect(original.promptExpansionSource.assistantMessageID).toBe("expansion-assistant")
    const user = userMessage("msg_0")
    const assistant = assistantMessage("msg_1", 2, user.id)
    const turns = buildStudioTurns({ messages: [user, assistant], parts: {
      [user.id]: [textPart("text", user.id, "再次生成")],
      [assistant.id]: [toolPart("tool", assistant.id, JSON.stringify({ images: ["https://example.com/regenerated.png"] }),
        "internel_image_generate", {
          capability: "image.generate", prompt: "扩写正文", displayPrompt: "再次生成", extra,
          referenceImages: ["https://example.com/reference.png"],
        })],
    } })
    expect(turns[0]?.hideUserBubble).toBe(false)
    expect(turns[0]?.userText).toBe("再次生成")
    expect(turns[0]?.inputImages?.map((image) => image.url)).toEqual(["https://example.com/reference.png"])
  })

  test.each(["creating", "create_failed", "failed", "succeeded"] as const)("%s optimistic button tasks retain their hidden user bubble", (status) => {
    const turns = buildStudioTurns({ messages: [], parts: {}, fallback: {
      ...pendingResult(status), hideUserBubble: true,
    } })
    expect(turns[0]?.hideUserBubble).toBe(true)
    expect(turns[0]?.result?.status).toBe(status)
  })
})


test.each(["creating", "running", "failed", "succeeded"] as const)("fallback retains its own mention snapshot while %s", (status) => {
  const mentionImages = { 人物: "https://example.test/first.png" }
  const request = { input: { extra: { mentionImages: { 人物: "https://example.test/other.png" } } } }
  const snapshot = buildStudioTurns({ messages: [], parts: {}, fallback: { ...pendingResult(status), mentionImages, request } })
  expect(snapshot[0].mentionImages).toEqual(mentionImages)
  const persisted = buildStudioTurns({ messages: [], parts: {}, fallback: { ...pendingResult(status), request } })
  expect(persisted[0].mentionImages).toEqual(request.input.extra.mentionImages)
  expect(buildStudioTurns({ messages: [], parts: {}, fallback: pendingResult(status) })[0].mentionImages).toBeUndefined()
})

describe("studioPendingTurnDisplayID", () => {
  test("keeps the pending row id stable when the local pending id becomes a generation id", () => {
    const displayTurnID = "studio_pending_1"
    const before = { id: "studio_pending_1", displayTurnID }
    const after = { id: "studio_gen_1", displayTurnID }
    expect(studioPendingTurnDisplayID({ id: "studio_pending_1" }, before)).toBe(displayTurnID)
    expect(studioPendingTurnDisplayID({ id: "studio_studio_gen_1" }, after)).toBe(displayTurnID)
    expect(studioPendingTurnDisplayID({ id: "studio_msg_user", result: { ...pendingResult(), id: "studio_gen_1" } as StudioGenerationResult }, after)).toBe(displayTurnID)
  })

  test("leaves historical turns and pending rows without a display id unchanged", () => {
    const pending = { id: "studio_gen_1", displayTurnID: "studio_pending_1" }
    expect(studioPendingTurnDisplayID({ id: "studio_msg_old" }, pending)).toBe("studio_msg_old")
    expect(studioPendingTurnDisplayID({ id: "studio_msg_user", result: { ...pendingResult(), id: "studio_gen_old" } as StudioGenerationResult }, pending)).toBe("studio_msg_user")
    expect(studioPendingTurnDisplayID({ id: "studio_studio_gen_2" }, { id: "studio_gen_2" })).toBe("studio_studio_gen_2")
  })
})
