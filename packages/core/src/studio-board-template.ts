import type { BoardDraft, BoardReference, BoardDocument, BoardMention } from "./studio-board"
import { studioStyleModelIdentity } from "./studio/model-availability"
import { boardReferenceLimit } from "./studio-board"
import { boardPrompt, boardReferenceNames } from "./studio-board-mention"
import {
  effectiveStyleTemplate,
  styleTemplateFinalPrompt,
  supportsStyleTemplate,
  templateFixedImages,
  StudioTemplateDefinition,
} from "./studio-style-template"

function plainTemplateInput(prompt: string, mentions: BoardMention[] = []) {
  return mentions
    .toSorted((a, b) => b.start - a.start)
    .reduce((text, mention) => {
      const token = text.slice(mention.start, mention.end)
      if (mention.start < 0 || mention.end > text.length || !/^@[^\u200B]+\u200B?$/.test(token)) return text
      return text.slice(0, mention.start) + token.slice(1).replace(/\u200B/g, "") + text.slice(mention.end)
    }, prompt)
    .replace(/\u200B/g, "")
}

export function changeBoardTemplate(
  document: BoardDocument,
  cardID: string,
  references: BoardReference[],
  definition?: StudioTemplateDefinition,
  model?: string,
) {
  const card = document.cards.find((item) => item.id === cardID)
  if (!card) return document
  const incompatible = !!card.draft.styleTemplate && !!model && !supportsStyleTemplate(model)
  const selected: BoardDraft["styleTemplate"] = definition
    ? {
        definition: StudioTemplateDefinition.parse(definition),
        input: {
          custom:
            definition.template_type === "extract_style" && definition.prompt_setting !== "not_supported"
              ? (card.draft.styleTemplate?.input.custom ?? card.draft.prompt)
              : "",
          mainPrompt: "",
          extraPrompt: "",
        },
        descriptionDraft:
          definition.template_type === "extract_style" ? { ...definition.style_description } : undefined,
        mentions: {
          custom:
            definition.template_type === "extract_style" && definition.prompt_setting !== "not_supported"
              ? (card.draft.styleTemplate?.mentions?.custom ?? card.draft.mentions)
              : [],
        },
      }
    : model && !incompatible
      ? card.draft.styleTemplate
      : undefined
  const usage =
    selected &&
    model &&
    studioStyleModelIdentity(model)?.id === "qwen" &&
    Object.values(selected.mentions ?? {}).some((mentions) => mentions?.length)
      ? {
          ...selected,
          input: {
            custom: plainTemplateInput(selected.input.custom, selected.mentions?.custom),
            mainPrompt: plainTemplateInput(selected.input.mainPrompt, selected.mentions?.mainPrompt),
            extraPrompt: plainTemplateInput(selected.input.extraPrompt, selected.mentions?.extraPrompt),
          },
          mentions: { custom: [], mainPrompt: [], extraPrompt: [] },
        }
      : selected
  const draft: BoardDraft = {
    ...card.draft,
    styleTemplate: usage,
    prompt: incompatible ? "" : usage ? usage.input.custom : card.draft.prompt,
    mentions: incompatible ? [] : usage ? usage.mentions?.custom : card.draft.mentions,
    settings: { ...card.draft.settings, ...(model ? { styleModel: model } : {}) },
  }
  const kept = references.slice(0, incompatible ? 0 : boardTemplateReferenceLimit(draft))
  const pending = document.draftEdges
    .filter(
      (edge) =>
        edge.targetID === cardID &&
        edge.purpose !== "derivation" &&
        !references.some((ref) => ref.sourceID === edge.sourceID),
    )
    .slice(0, incompatible ? 0 : Math.max(0, boardTemplateReferenceLimit(draft) - kept.length))
  return {
    ...document,
    cards: document.cards.map((item) =>
      item.id !== cardID
        ? item
        : {
            ...item,
            draft: {
              ...draft,
              assets: draft.assets.filter((asset) => kept.some((ref) => ref.mediaID === asset.id)),
              references: draft.references?.filter((ref) =>
                kept.some((keep) => keep.sourceID === ref.sourceID && keep.mediaID === ref.mediaID),
              ),
            },
          },
    ),
    draftEdges: document.draftEdges.filter(
      (edge) =>
        edge.targetID !== cardID ||
        edge.purpose === "derivation" ||
        kept.some((ref) => ref.sourceID === edge.sourceID) ||
        pending.some((item) => item.id === edge.id),
    ),
  }
}

export function boardTemplateReferenceLimit(draft: BoardDraft) {
  const template = draft.styleTemplate?.definition
  const limit = boardReferenceLimit(draft.settings.styleModel)
  if (!template) return limit
  if (template.reference_image_setting === "not_supported") return 0
  return Math.max(0, Math.min(limit - templateFixedImages(template).length, template.reference_image_count))
}

export function boardTemplateReferenceNames(draft: BoardDraft, references: BoardReference[]) {
  if (!draft.styleTemplate) return boardReferenceNames(draft, references)
  const fields = ["custom", "mainPrompt", "extraPrompt"] as const
  const combined = fields.reduce(
    (result, field) => ({
      prompt: result.prompt + draft.styleTemplate!.input[field] + "\n",
      mentions: [
        ...result.mentions,
        ...(draft.styleTemplate!.mentions?.[field] ?? []).map((mention) => ({
          ...mention,
          start: mention.start + result.prompt.length,
          end: mention.end + result.prompt.length,
        })),
      ],
    }),
    { prompt: "", mentions: [] as NonNullable<BoardDraft["mentions"]> },
  )
  return boardReferenceNames(combined, references)
}

export function boardTemplateContent(
  usage: NonNullable<BoardDraft["styleTemplate"]>,
  references: BoardReference[],
  strict = false,
) {
  const fields = ["custom", "mainPrompt", "extraPrompt"] as const
  const resolved = fields.map((field) => ({
    field,
    value: boardPrompt({ prompt: usage.input[field], mentions: usage.mentions?.[field] }, references, strict),
  }))
  const input = {
    custom: resolved[0].value.prompt,
    mainPrompt: resolved[1].value.prompt,
    extraPrompt: resolved[2].value.prompt,
  }
  return {
    input,
    mentions: Object.fromEntries(resolved.map((item) => [item.field, item.value.mentions])),
    submissionInput: {
      custom: input.custom.trim(),
      mainPrompt: input.mainPrompt.trim(),
      extraPrompt: input.extraPrompt.trim(),
    },
    prompt: styleTemplateFinalPrompt(effectiveStyleTemplate(usage), {
      custom: input.custom.trim(),
      mainPrompt: input.mainPrompt.trim(),
      extraPrompt: input.extraPrompt.trim(),
    }).trim(),
  }
}
