import z from "zod"
import { studioStyleModelIdentity } from "./studio/model-availability"

export const StudioTemplateDescription = z.object({ overview: z.string() }).catchall(z.string())
const definition = z.object({
  idx: z.number().int().positive(),
  title: z.string().min(1),
  usage_instructions: z.string(),
  example_images: z.array(z.object({ url: z.string().min(1) })),
  prompt_setting: z.enum(["required", "optional", "not_supported"]),
  reference_image_setting: z.enum(["fixed", "optional", "not_supported"]),
  reference_image_count: z.number().int().min(0).max(3),
})
export const StudioTemplateDefinition = z.discriminatedUnion("template_type", [
  definition.extend({ template_type: z.literal("extract_style"), style_description: StudioTemplateDescription }),
  definition.extend({
    template_type: z.literal("preset_recipe"),
    play_description: z.string(),
    fixed_reference_images: z.array(z.object({ url: z.string().min(1) })).max(3),
  }),
])
export const StudioTemplateInput = z.object({
  custom: z.string().max(20000),
  mainPrompt: z.string().max(20000),
  extraPrompt: z.string().max(20000),
})
export const StudioTemplateUsage = z.object({
  definition: StudioTemplateDefinition,
  input: StudioTemplateInput,
  descriptionDraft: StudioTemplateDescription.optional(),
})
export type StudioTemplateDefinition = z.infer<typeof StudioTemplateDefinition>
export type StudioTemplateInput = z.infer<typeof StudioTemplateInput>
export type StudioTemplateUsage = z.infer<typeof StudioTemplateUsage>

// Only the persisted inputs needed to restore an asset; provider requests have a different shape.
export const StudioGenerationRestorationInput = z.object({
  referenceImages: z.array(z.string()).optional(),
  extra: z.object({
    template: z.object({ id: z.union([z.string(), z.number()]), prompt: z.record(z.string(), z.unknown()) }).optional(),
    referenceImageNames: z.array(z.string()).optional(),
    mode: z.string().optional(),
    resolution: z.string().optional(),
  }).optional(),
  board: z.object({
    snapshot: z.object({ styleTemplate: StudioTemplateUsage.optional() }),
  }).optional(),
})
export type StudioGenerationRestorationInput = z.infer<typeof StudioGenerationRestorationInput>

export function templateUsageMetadata(request: unknown) {
  const parsed = z
    .object({
      input: z.object({
        extra: z
          .object({
            template: z.object({ id: z.union([z.string(), z.number()]), prompt: z.record(z.string(), z.unknown()) }),
          })
          .optional(),
      }),
    })
    .safeParse(request)
  return parsed.success ? parsed.data.input.extra?.template : undefined
}

export function templateReferenceImageUrls(request: unknown, fallback: string[]) {
  const parsed = z.object({ input: z.object({ referenceImages: z.array(z.string()) }) }).safeParse(request)
  return parsed.success ? parsed.data.input.referenceImages : fallback
}

export function restoreStyleTemplateUsage(request: unknown, definition?: StudioTemplateDefinition) {
  const saved = z
    .object({
      input: z.object({ board: z.object({ snapshot: z.object({ styleTemplate: StudioTemplateUsage.optional() }) }) }),
    })
    .safeParse(request)
  const template = (saved.success ? saved.data.input.board.snapshot.styleTemplate?.definition : undefined) ?? definition
  const metadata = templateUsageMetadata(request)
  if (!template || !metadata || String(template.idx) !== String(metadata.id)) return
  const text = (key: string) => (typeof metadata.prompt[key] === "string" ? (metadata.prompt[key] as string) : "")
  return StudioTemplateUsage.parse({
    definition: template,
    input:
      template.prompt_setting === "not_supported"
        ? { custom: "", mainPrompt: "", extraPrompt: "" }
        : {
            custom: template.template_type === "extract_style" ? text("custom") : "",
            mainPrompt: template.template_type === "preset_recipe" ? text("mainPrompt") : "",
            extraPrompt: template.template_type === "preset_recipe" ? text("extraPrompt") : "",
          },
    descriptionDraft:
      template.template_type === "extract_style"
        ? {
            ...template.style_description,
            ...Object.fromEntries(
              Object.entries(metadata.prompt).filter(([key, value]) => key !== "custom" && typeof value === "string"),
            ),
          }
        : undefined,
  })
}

export function supportsStyleTemplate(value?: string) {
  const id = studioStyleModelIdentity(value)?.id
  return id === "qwen" || !!id?.startsWith("seedream-")
}

export function splitStyleTemplatePlayDescription(text: string) {
  const chars = Array.from(text)
  const start = chars.indexOf("【")
  if (start < 0) return { prefix: text, placeholder: "输入内容", suffix: "" }
  const end = chars.slice(start).reduce(
    (state, char, index) => {
      if (state.end >= 0) return state
      const depth = state.depth + (char === "【" ? 1 : char === "】" ? -1 : 0)
      return { depth, end: depth === 0 ? start + index : -1 }
    },
    { depth: 0, end: -1 },
  ).end
  if (end < 0) return { prefix: text, placeholder: "输入内容", suffix: "" }
  return {
    prefix: chars.slice(0, start).join(""),
    placeholder: chars.slice(start + 1, end).join("") || "输入内容",
    suffix: chars.slice(end + 1).join(""),
  }
}

export function styleTemplateFinalPrompt(template: StudioTemplateDefinition, input: StudioTemplateInput) {
  if (template.template_type === "extract_style")
    return `${input.custom}${JSON.stringify(template.style_description ?? {})}`
  const parts = splitStyleTemplatePlayDescription(template.play_description ?? "")
  return `${parts.prefix}${input.mainPrompt}${parts.suffix}${input.extraPrompt}`
}

export function styleTemplatePromptPayload(template: StudioTemplateDefinition, input: StudioTemplateInput) {
  if (template.template_type === "extract_style") return { ...template.style_description, custom: input.custom }
  return {
    custom: `${input.mainPrompt}${input.extraPrompt}`,
    extraPrompt: input.extraPrompt,
    mainPrompt: input.mainPrompt,
  }
}

export function effectiveStyleTemplate(usage: StudioTemplateUsage) {
  return usage.definition.template_type === "extract_style"
    ? { ...usage.definition, style_description: usage.descriptionDraft ?? usage.definition.style_description }
    : usage.definition
}

export function templateFixedImages(template: StudioTemplateDefinition) {
  return template.template_type === "preset_recipe" ? template.fixed_reference_images.map((image) => image.url) : []
}

export function styleTemplateError(usage: StudioTemplateUsage, count: number, limit: number) {
  const template = usage.definition
  const input =
    template.template_type === "extract_style"
      ? usage.input.custom
      : `${usage.input.mainPrompt}${usage.input.extraPrompt}`
  if (template.prompt_setting === "required" && !input.trim()) return "请输入提示词。"
  if (template.prompt_setting === "not_supported" && Object.values(usage.input).some((value) => value.trim()))
    return "该风格模板不支持输入提示词"
  if (template.reference_image_setting === "not_supported" && count) return "该风格模板不支持参考图"
  if (template.reference_image_setting === "fixed" && count !== template.reference_image_count)
    return `请上传 ${template.reference_image_count} 张参考图。`
  if (template.reference_image_setting === "optional" && count > template.reference_image_count)
    return `最多上传 ${template.reference_image_count} 张参考图。`
  if (count + templateFixedImages(template).length > limit)
    return `当前模型最多支持 ${limit} 张参考图，请调整模板或参考图`
}
