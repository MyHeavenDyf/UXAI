import z from "zod"

export function studioMentionText(name: string) {
  return `@${name}\u200B`
}

export function studioMentionName(name: string) {
  return name.replace(/\.[^.]+$/, "")
}

// Preserve unique historical names and repair collisions in historical identity order.
export function studioReferenceNames<T extends { id: string; name: string }>(
  items: T[],
  previous: { id: string; name: string }[] = [],
) {
  const existing = new Map(previous.filter((item) => items.some((next) => next.id === item.id)).map((item) => [item.id, item.name]))
  const reserved = new Set(items.map((item) => studioMentionName(existing.get(item.id) ?? item.name)))
  const used = new Set(Array.from(existing.values(), studioMentionName))
  const available = (base: string, index = 1): string =>
    used.has(`${base}_${index}`) || reserved.has(`${base}_${index}`) ? available(base, index + 1) : `${base}_${index}`
  // Collect before mutating so every identity sharing a name receives its own alias.
  const collisions = Array.from(existing).filter(([id, name]) =>
    Array.from(existing).some(([otherID, otherName]) => otherID !== id && studioMentionName(otherName) === studioMentionName(name)),
  )
  collisions.forEach(([id, name]) => {
    const renamed = available(studioMentionName(name)) + (name.match(/\.[^.]+$/)?.[0] ?? "")
    existing.set(id, renamed)
    used.add(studioMentionName(renamed))
  })
  return items.map((item) => {
    const known = existing.get(item.id)
    if (known) return { ...item, name: known }
    const base = studioMentionName(item.name)
    const name = used.has(base) || Array.from(used).some((name) => name.startsWith(`${base}_`) && /^\d+$/.test(name.slice(base.length + 1))) ||
      items.some((other) => other.id !== item.id && studioMentionName(other.name) === base)
      ? available(base) + (item.name.match(/\.[^.]+$/)?.[0] ?? "")
      : item.name
    used.add(studioMentionName(name))
    return { ...item, name }
  })
}

export function parseStudioMentions(text: string, images: Record<string, string>) {
  const names = Object.keys(images)
    .filter((name) => name && images[name])
    .sort((a, b) => b.length - a.length)
  const result: { text?: string; mention?: string }[] = []
  const regex = /@/g
  let last = 0
  for (const match of text.matchAll(regex)) {
    if (match.index < last) continue
    const token = text.slice(0, match.index).match(/\S*$/)?.[0] ?? ""
    // 这个 @ 紧跟在一个完整的引用（@名称）后面：两个引用相邻（例如 @主体1@主体2），这个 @ 开始一个新的引用
    const followsMention = names.some((name) => token.endsWith(`@${name}`))
    const explicit = names.find((name) => text.startsWith(studioMentionText(name), match.index))
    const unknown = text.slice(match.index).match(/^@([^@\u200B]*)\u200B/)
    const name =
      explicit !== undefined
        ? explicit
        : unknown
          ? unknown[1]
          : !followsMention && (/[a-z0-9_.%+/-]$/i.test(token) || /:\/\/|^www\./i.test(token))
            ? undefined
            : names.find((name) => text.startsWith(name, match.index + 1))
    if (name === undefined) continue
    if (match.index > last) result.push({ text: text.slice(last, match.index).replace(/\u200B/g, "") })
    result.push({ mention: name })
    last = match.index + name.length + 1 + (text[match.index + name.length + 1] === "\u200B" ? 1 : 0)
  }
  if (last < text.length) result.push({ text: text.slice(last).replace(/\u200B/g, "") })
  return result
}

export type StudioMentionRange = { key: string; start: number; end: number }
export function studioMentionImages(prompt: string, items: { name: string; image: string }[]) {
  const images = Object.fromEntries(
    items.filter((item) => item.name && item.image &&
      !items.some((other) => other.name === item.name && other.image !== item.image)).map((item) => [item.name, item.image]),
  )
  const names = new Set(
    parseStudioMentions(prompt, images).flatMap((part) => (part.mention === undefined ? [] : [part.mention])),
  )
  return Object.fromEntries(Object.entries(images).filter(([name]) => names.has(name)))
}
export function bindStudioMentionContent(text: string, items: { key: string; name: string; aliases?: string[] }[]) {
  const names = Object.fromEntries(
    items.flatMap((item) => [item.name, ...(item.aliases ?? [])].map((name) => [name, "known"])),
  )
  return parseStudioMentions(text, names).reduce(
    (result, part) => {
      if (part.mention === undefined) return { ...result, prompt: result.prompt + (part.text ?? "") }
      const matches = items.filter((item) => item.name === part.mention || item.aliases?.includes(part.mention!))
      const item = matches.length === 1 ? matches[0] : undefined
      const token = studioMentionText(item?.name ?? part.mention)
      return {
        prompt: result.prompt + token,
        mentions: item
          ? [
              ...result.mentions,
              { key: item.key, start: result.prompt.length, end: result.prompt.length + token.length },
            ]
          : result.mentions,
      }
    },
    { prompt: "", mentions: [] as StudioMentionRange[] },
  )
}
export const StudioMentionContent = z.object({
  prompt: z.string().max(20000),
  mentions: z.array(
    z.object({ key: z.string(), start: z.number().int().nonnegative(), end: z.number().int().positive() }),
  ),
})

export function resolveStudioMentionContent(
  content: z.infer<typeof StudioMentionContent>,
  items: { key: string; name: string }[],
) {
  const result = content.mentions.reduce(
    (result, mention) => {
      if (
        mention.start < result.end ||
        mention.end <= mention.start ||
        mention.end > content.prompt.length ||
        !/^@[^\u200B]+\u200B?$/.test(content.prompt.slice(mention.start, mention.end))
      )
        throw new Error("引用标记已失效，请重新选择参考图")
      const before = result.prompt + content.prompt.slice(result.end, mention.start)
      const item = items.find((item) => item.key === mention.key)
      const text = item ? studioMentionText(item.name) : ""
      return {
        prompt: before + text,
        end: mention.end,
        mentions: item
          ? [...result.mentions, { key: mention.key, start: before.length, end: before.length + text.length }]
          : result.mentions,
      }
    },
    { prompt: "", end: 0, mentions: [] as StudioMentionRange[] },
  )
  return { prompt: result.prompt + content.prompt.slice(result.end), mentions: result.mentions }
}
