import type { ArtifactExportKind, OutputCard } from "../components/insight-turn"
import { createArtifactParser, parseAttrs, type ArtifactEvent } from "./artifact-parser"
import { computeSkipRanges, rangeContains } from "./artifact-markdown-context"
import { extractSubtypeFromTitle } from "./subtype-extractor"
import { parseFastuiPreview } from "./fastui-export"

export const ARTIFACT_TYPE_MAP: Record<string, OutputCard["type"]> = {
  html: "html",
  "text/html": "html",
  "text/html+deck": "deck",
  deck: "deck",
  svg: "svg",
  "image/svg+xml": "svg",
  markdown: "markdown-document",
  md: "markdown-document",
  "text/markdown": "markdown-document",
  "markdown-document": "markdown-document",
  "code-snippet": "code-snippet",
  "react-component": "react-component",
  diagram: "diagram",
  "text/design-plan": "design-plan",
  "text/link": "link",
}

// 从 link artifact 的 content(URL 或磁盘路径)提取卡片标题
// URL:        提取最后的文件名(含扩展名),无路径时回退到 host
//             "https://a.com/path/file.html" → "file.html"
//             "https://a.com/"               → "a.com"
// 磁盘路径:   取最后一段并去掉格式后缀,保留 subtype
//             "D:\\dir\\a.shadcn.html" → "a.shadcn"
//             "D:\\dir\\report.pdf"    → "report"
export function extractLinkTitle(content: string): string {
  const trimmed = (content ?? "").trim()
  if (!trimmed) return ""

  // fastui 预览卡片 fastui://<产物名>(SPEC-DES-004):标题就是产物名
  const fastuiName = parseFastuiPreview(trimmed)
  if (fastuiName !== null) return fastuiName || "本地预览"

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      const segments = u.pathname.split("/").filter(Boolean)
      if (segments.length > 0) {
        const last = segments[segments.length - 1]
        try { return decodeURIComponent(last) } catch { return last }
      }
      return u.host
    } catch {
      // fall through to path handling
    }
  }

  const parts = trimmed.split(/[/\\]/).filter(Boolean)
  const filename = parts.length > 0 ? parts[parts.length - 1] : trimmed
  const lastDot = filename.lastIndexOf(".")
  if (lastDot > 0) return filename.slice(0, lastDot)
  return filename
}

/**
 * A model that answers with a plain-text path instead of an `<artifact>` block
 * still names a deliverable the user should be able to open. Only an explicit
 * delivery phrase is honoured, so ordinary prose that mentions a path does not
 * turn into a card.
 */
const PLAINTEXT_DELIVERABLE =
  /(?:可打开的文件|文件已生成|已新建|新建了|已创建|创建了|已保存|保存了|生成的文件|生成了|已输出|输出到)[^\n]{0,24}?(?:[：:]\s*|\s+)`?([^\s`，。；、"'<>]+?\.[a-z0-9]{1,8})`?/gi

function parsePlaintextDeliverables(text: string): Omit<OutputCard, "id" | "createdAt">[] {
  const cards: Omit<OutputCard, "id" | "createdAt">[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(PLAINTEXT_DELIVERABLE)) {
    const filePath = match[1]
    if (!filePath || seen.has(filePath)) continue
    seen.add(filePath)
    const extension = filePath.split(".").pop()?.toLowerCase() ?? ""
    cards.push({
      title: extractLinkTitle(filePath),
      type: ARTIFACT_TYPE_MAP[extension] ?? "file",
      // The renderer reads the file from disk and shows the "file missing"
      // placeholder when it is gone, so no existence check is needed here.
      content: "",
      filePath,
      designSystemId: null,
    })
  }
  return cards
}

export function parseAllArtifactsFromText(
  text: string,
  options?: { includeFallback?: boolean },
): Omit<OutputCard, "id" | "createdAt">[] {
  if (!/<artifact/i.test(text)) return parsePlaintextDeliverables(text)
  const results: Omit<OutputCard, "id" | "createdAt">[] = []
  const includeFallback = options?.includeFallback !== false

  try {
    const parser = createArtifactParser()
    let startEvent: Extract<ArtifactEvent, { type: "artifact:start" }> | null = null
    let fullContent = ""
    function handleEvent(ev: ArtifactEvent) {
      if (ev.type === "artifact:start") {
        startEvent = ev
        fullContent = ""
      } else if (ev.type === "artifact:chunk") {
        fullContent += ev.delta
      } else if (ev.type === "artifact:end") {
        fullContent = ev.fullContent
        if (!startEvent) return
        const mappedType = ARTIFACT_TYPE_MAP[startEvent.artifactType]
        // design-plan 或 identifier 以 "plan-" 开头的 artifact 不在消息流中显示卡片。
        // 它们是方案阶段产物,只通过输入框上方的 plan banner 入口进入 ResultViewer。
        // 双重兜底:type 正确时 mappedType === "design-plan";agent 把 type 写错时
        // (例如写成 markdown-document) identifier 前缀仍然能识别出来。
        const isPlanArtifact =
          mappedType === "design-plan" ||
          (startEvent.identifier || "").startsWith("plan-")
        if (isPlanArtifact) {
          startEvent = null
          return
        }
        if (!mappedType) {
          // 完整闭合但未识别的 artifact 不能静默消失：降级为纯文本查看卡，
          // 不猜测为 HTML/SVG，也不把源码直接铺到消息正文。
          if (!includeFallback) {
            startEvent = null
            return
          }
          if (!fullContent.trim()) {
            startEvent = null
            return
          }
          const fallbackTitle =
            startEvent.title || startEvent.artifactType || startEvent.identifier || "未识别产物"
          results.push({
            title: fallbackTitle,
            type: "text",
            subtype: extractSubtypeFromTitle(fallbackTitle),
            content: fullContent,
            artifactKind: startEvent.artifactType,
            artifactIdentifier: startEvent.identifier || undefined,
            designSystemId: startEvent.designSystemId || null,
          })
          startEvent = null
          return
        }
        const explicitExports = startEvent.exports
          ? startEvent.exports.split(",").map((s) => s.trim() as ArtifactExportKind)
          : undefined
        // link 类型:始终从 content(URL 或磁盘路径)派生标题,忽略 artifact 标签的 title 属性
        // 原因:content 是路径,标题应为文件名(磁盘路径去格式后缀保留 subtype,URL 取文件名含扩展名)
        // 模型声明的 title 可能带后缀或含异常字符,不可靠
        let resolvedTitle = startEvent.title
        if (mappedType === "link") {
          const fromContent = extractLinkTitle(fullContent)
          if (fromContent) resolvedTitle = fromContent
        }
        results.push({
          title: resolvedTitle || mappedType,
          type: mappedType,
          subtype: extractSubtypeFromTitle(resolvedTitle),
          content: fullContent,
          artifactKind: startEvent.artifactType,
          artifactIdentifier: startEvent.identifier || undefined,
          exports: explicitExports,
          designSystemId: startEvent.designSystemId || null,
        })
        startEvent = null
      }
    }
    for (const ev of parser.feed(text)) handleEvent(ev)
    // 不调用 flush() — 未闭合的 artifact 不应该被输出，避免中断时生成混乱卡片
  } catch {
    // ignore parse errors
  }
  return results
}

export type ArtifactHeader = { identifier: string; title: string; type: OutputCard["type"] }

/** 流式占位卡骨架扫描：找出所有真实的 <artifact> 开标签（已完成 + 进行中）。
 *  与 parser 同口径跳过 markdown 代码块/行内代码（computeSkipRanges），未闭合 fence
 *  之后不认；属性解析复用 parseAttrs（单/双引号一致）；缺 type 属性同样跳过
 *  （ARTIFACT_TYPE_MAP 查不到，与 parseAllArtifactsFromText 的完成侧行为对齐，
 *  避免完成即消失的幽灵占位卡）；被外层 artifact 包裹的嵌套开标签按 parser 的
 *  「首个 </artifact> 结束」语义视为内容而非新 header。 */
export function scanArtifactHeaders(text: string): ArtifactHeader[] {
  if (!/<artifact/i.test(text)) return []
  const results: ArtifactHeader[] = []
  const { ranges, unclosedFenceStart } = computeSkipRanges(text)
  const openRe = /<artifact\s+([^>]*)>/gi
  const closeRe = /<\/artifact>/gi
  let m: RegExpExecArray | null
  while ((m = openRe.exec(text)) !== null) {
    if (rangeContains(ranges, m.index)) continue
    if (unclosedFenceStart !== null && m.index >= unclosedFenceStart) break
    const attrs = parseAttrs(m[1])
    const identifier = attrs["identifier"] ?? ""
    const mappedType = ARTIFACT_TYPE_MAP[attrs["type"] ?? ""]
    const isPlanArtifact =
      mappedType === "design-plan" || identifier.startsWith("plan-")
    if (mappedType && !isPlanArtifact) {
      results.push({ identifier, title: attrs["title"] || mappedType, type: mappedType })
    }
    closeRe.lastIndex = m.index + m[0].length
    const close = closeRe.exec(text)
    if (!close) break
    openRe.lastIndex = close.index + close[0].length
  }
  return results
}

/** 流式占位卡 ↔ 已完成产物匹配。headers（scan 产物，含进行中）与 completed（parse 产物）
 *  同为文档序、跳过规则一致，completed 是 headers 的子序列，按顺序双指针对齐：
 *  header 带 identifier 时按 identifier 相等匹配；identifier 缺失（link 卡常态）时
 *  顺序匹配下一个无 identifier 的完成产物。每个 header 返回匹配的完成卡或 null（占位）。 */
export function matchStreamingArtifacts(
  headers: ArtifactHeader[],
  completed: Array<Omit<OutputCard, "id" | "createdAt">>,
): Array<Omit<OutputCard, "id" | "createdAt"> | null> {
  let j = 0
  return headers.map((h) => {
    const cand = completed[j]
    if (!cand) return null
    const matched = h.identifier
      ? cand.artifactIdentifier === h.identifier
      : !cand.artifactIdentifier
    if (!matched) return null
    j++
    return cand
  })
}

function cardDedupeKey(card: Omit<OutputCard, "id" | "createdAt">): string | null {
  if (card.artifactIdentifier) return `id:${card.artifactIdentifier}`
  if (card.content) return `content:${card.type}:${card.content}`
  return null
}

/** 展示层产物卡去重（keep-last，位置与取值均在最后一次出现，对齐 insight 页
 *  findWriteCards「同一 filePath 多次写 → 去重保留最后一次」语义）：
 *  有 identifier 按 identifier 归并（同 id 迭代重发保留最新内容）；无 identifier
 *  按 type+content 归并（link 同路径重复、逐字重复）。content 为空的占位卡不参与
 *  去重——进行中的占位之间没有可区分身份的信息。parser（parseAllArtifactsFromText）
 *  保持纯净不去重，由展示层（outputCards / streamingArtifacts）调用本函数。 */
export function dedupeArtifactCards<T extends Omit<OutputCard, "id" | "createdAt">>(cards: T[]): T[] {
  const lastByKey = new Map<string, T>()
  for (const card of cards) {
    const key = cardDedupeKey(card)
    if (key === null) continue
    lastByKey.set(key, card)
  }
  return cards.filter((card) => {
    const key = cardDedupeKey(card)
    return key === null || lastByKey.get(key) === card
  })
}
