import type { BoardDraft, BoardMention, BoardReference } from "./studio-board"
import {
  bindStudioMentionContent,
  resolveStudioMentionContent,
  studioMentionName,
  studioReferenceNames,
  studioMentionImages,
  type StudioMentionRange,
} from "./studio-mentions"

export function boardMentionKey(reference: Pick<BoardReference, "sourceID" | "generationID" | "mediaID">) {
  return JSON.stringify([reference.sourceID, reference.generationID, reference.mediaID])
}

export function boardReferenceNames(draft: Pick<BoardDraft, "prompt" | "mentions">, references: BoardReference[]) {
  const items = references.filter((reference) => reference.role === "reference")
  const names = studioReferenceNames(items.map((reference) => ({ id: boardMentionKey(reference), name: reference.title })),
    (draft.mentions ?? []).flatMap((mention) => {
      const reference = items.find((reference) => boardMentionKey(reference) === boardMentionKey(mention))
      const text = draft.prompt.slice(mention.start, mention.end)
      return reference && /^@[^\u200B]+\u200B?$/.test(text)
        ? [{ id: boardMentionKey(mention), name: text.slice(1).replace(/\u200B$/, "") + (reference.title.match(/\.[^.]+$/)?.[0] ?? "") }]
        : []
    }))
  return references.map((reference) => ({ ...reference,
    title: names.find((item) => item.id === boardMentionKey(reference))?.name ?? reference.title }))
}

export function boardMentionContent(draft: Pick<BoardDraft, "prompt" | "mentions">) {
  return {
    prompt: draft.prompt,
    mentions: (draft.mentions ?? []).map((mention) => ({
      key: boardMentionKey(mention),
      start: mention.start,
      end: mention.end,
    })),
  }
}

export function boardMentionDraft(
  content: { prompt: string; mentions: StudioMentionRange[] },
  references: Pick<BoardMention, "sourceID" | "generationID" | "mediaID">[],
) {
  return {
    prompt: content.prompt,
    mentions: content.mentions.flatMap((mention) => {
      const reference = references.find((reference) => boardMentionKey(reference) === mention.key)
      return reference
        ? [{
            start: mention.start,
            end: mention.end,
            sourceID: reference.sourceID,
            generationID: reference.generationID,
            mediaID: reference.mediaID,
          }]
        : []
    }),
  }
}

// Numeric markers are read only for compatibility. New drafts and generation
// snapshots use the same named, boundary-delimited encoding as conversations.
export function boardPrompt(
  draft: Pick<BoardDraft, "prompt" | "mentions">,
  references: BoardReference[],
  strict = false,
) {
  const refs = boardReferenceNames(draft, references).filter((reference) => reference.role === "reference")
  const items = refs.map((reference, index) => ({
    key: boardMentionKey(reference),
    name: studioMentionName(reference.title),
    aliases: [`参考图${index + 1}`],
  }))
  const content = draft.mentions
    ? boardMentionContent(draft)
    : bindStudioMentionContent(draft.prompt, items)
  const value = resolveStudioMentionContent(content, items)
  if (
    strict &&
    Array.from(value.prompt.matchAll(/@[^@\u200B]*\u200B|@参考图\d+/g)).some(
      (match) =>
        !value.mentions.some(
          (mention) => mention.start <= match.index && mention.end >= match.index + match[0].length,
        ),
    )
  )
    throw new Error("提示词中存在未绑定的参考图引用，请通过 @ 菜单重新选择")
  return boardMentionDraft(value, refs)
}

export function boardMentionImages(prompt: string, references: BoardReference[]) {
  return studioMentionImages(
    prompt,
    references
      .filter((reference) => reference.role === "reference")
      .map((reference) => ({ name: studioMentionName(reference.title), image: reference.image })),
  )
}
