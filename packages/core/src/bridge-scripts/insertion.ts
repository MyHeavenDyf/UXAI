/**
 * Context-aware HTML insertion point finder.
 *
 */

const RAW_TEXT_TAGS = ["script", "style", "textarea", "title"] as const

type TagMatch = { start: number; end: number }

function isTagBoundary(ch: string | undefined): boolean {
  return (
    ch === undefined ||
    ch === ">" ||
    ch === "/" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f"
  )
}

function isTagNameStart(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z]/.test(ch)
}

function matchesTagOpenAt(lower: string, i: number, name: string): boolean {
  const open = "<" + name
  return lower.startsWith(open, i) && isTagBoundary(lower[i + open.length])
}

// Find `</name` starting at `from`, requiring a tag boundary after it (so
// `</scriptx` does not close a `<script>`).
function findCloseTag(lower: string, name: string, from: number): number {
  const closeTag = "</" + name
  let idx = lower.indexOf(closeTag, from)
  while (idx !== -1 && !isTagBoundary(lower[idx + closeTag.length])) {
    idx = lower.indexOf(closeTag, idx + 1)
  }
  return idx
}

/**
 * Scan a tag starting at `doc[start] === "<"` up to and past its closing ">".
 * Quoted attribute values are opaque. Returns the index after ">", or -1 when
 * the tag or a quote is unterminated.
 */
function skipTagEnd(doc: string, start: number): number {
  let i = start + 1
  while (i < doc.length) {
    const ch = doc[i]
    if (ch === ">") return i + 1
    if (ch === '"' || ch === "'") {
      const closeQuote = doc.indexOf(ch, i + 1)
      if (closeQuote === -1) return -1
      i = closeQuote + 1
      continue
    }
    i++
  }
  return -1
}

// Scan doc for open/close tags of `target` that sit in real HTML context
// (outside raw-text elements, comments, and every tag's attribute region).
// Every recorded match is guaranteed to be in a text position: the scanner only
// reaches a match through valid state transitions, so inserting there can never
// land inside a tag or attribute value.
function scanHtmlTags(doc: string, target: "body" | "head", close: boolean): TagMatch[] {
  const lower = doc.toLowerCase()
  const prefix = (close ? "</" : "<") + target
  const matches: TagMatch[] = []

  let i = 0
  while (i < doc.length) {
    i = lower.indexOf("<", i)
    if (i === -1) return matches

    if (lower.startsWith("<!--", i)) {
      const end = lower.indexOf("-->", i + 4)
      if (end === -1) return matches
      i = end + 3
      continue
    }

    // Raw-text element: skip the open tag's attribute region first (a value
    // like data-x="</script>" must not end the element), then the content up
    // to the real `</name`.
    const rawTag = RAW_TEXT_TAGS.find((name) => matchesTagOpenAt(lower, i, name))
    if (rawTag) {
      const openEnd = skipTagEnd(doc, i)
      if (openEnd === -1) return matches
      const closeIdx = findCloseTag(lower, rawTag, openEnd)
      if (closeIdx === -1) return matches
      const gt = lower.indexOf(">", closeIdx)
      if (gt === -1) return matches
      i = gt + 1
      continue
    }

    if (lower.startsWith(prefix, i) && isTagBoundary(lower[i + prefix.length])) {
      const end = skipTagEnd(doc, i)
      if (end === -1) return matches
      matches.push({ start: i, end })
      i = end
      continue
    }

    // Any other tag-like "<" (open/close tag, doctype, processing
    // instruction): skip its whole attribute region. "<" that starts plain
    // text (e.g. `a < b`) is not tag-like and just steps over.
    const next = doc[i + 1]
    if (isTagNameStart(next) || next === "/" || next === "!" || next === "?") {
      const end = skipTagEnd(doc, i)
      if (end === -1) return matches
      i = end
      continue
    }

    i++
  }

  return matches
}

function insertAt(doc: string, index: number, payload: string): string {
  return doc.slice(0, index) + payload + doc.slice(index)
}

/**
 * Insert payload before the real closing `</tag>` (the last valid match — the
 * document's real close tag is virtually always the last one). Returns null
 * when no real closing tag exists, so callers can fall back to appending.
 */
export function insertBeforeCloseTag(doc: string, tag: "body" | "head", payload: string): string | null {
  const match = scanHtmlTags(doc, tag, true).at(-1)
  if (!match) return null
  return insertAt(doc, match.start, payload)
}

/**
 * Insert payload right after the real opening `<tag ...>` (first valid match).
 * Returns null when no real opening tag exists.
 */
export function insertAfterOpenTag(doc: string, tag: "body" | "head", payload: string): string | null {
  const match = scanHtmlTags(doc, tag, false)[0]
  if (!match) return null
  return insertAt(doc, match.end, payload)
}
