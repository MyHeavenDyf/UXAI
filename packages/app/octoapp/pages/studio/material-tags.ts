/**
 * 素材标签在提示词中的添加/移除语义,成对放置让两个方向共用同一契约:
 * 标签永远以「，」分隔的整段追加(空提示词时为裸 "tag")。
 *
 * 移除优先匹配「与标签完全相等的段」:点选写入的标签必然是整段,而用户手输
 * 文本里恰好包含同名子串的段不会精确相等。多个精确段时删最后一个(追加发生
 * 在末尾,最后一个最可能是本次点选写入的,用户手输的同名段在前得以保留)。
 * 若用户已把提示词改得不存在精确段(把标签并进了手写文本),仅在全文唯一
 * 出现时按子串移除;多处出现时无法安全判定哪处是点选写入的,保持原文不动
 * ——宁可不移除,也不误删用户自己输入的内容。
 */

const SEP = "，"

export function appendTagToPrompt(prompt: string, tag: string): string {
  return prompt ? `${prompt}${SEP}${tag}` : tag
}

export function removeTagFromPrompt(prompt: string, tag: string): string {
  const segments = prompt.split(SEP)
  const exact = segments.findLastIndex((segment) => segment === tag)
  if (exact >= 0) return segments.toSpliced(exact, 1).join(SEP)
  if (prompt.indexOf(tag) === -1 || prompt.indexOf(tag) !== prompt.lastIndexOf(tag)) return prompt
  const at = prompt.indexOf(tag)
  const before = prompt.slice(0, at)
  const after = prompt.slice(at + tag.length)
  const trimmedBefore = before.endsWith(SEP) ? before.slice(0, -SEP.length) : before
  const trimmedAfter = trimmedBefore === "" && after.startsWith(SEP) ? after.slice(SEP.length) : after
  return trimmedBefore + trimmedAfter
}
