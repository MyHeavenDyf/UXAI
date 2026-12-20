/**
 * G-2 first slice: deterministic static checks over a delivered HTML file.
 *
 * These checks describe what the source actually contains. They are not a
 * design-system comparison or a browser rendering audit; those remain open.
 */
export type UiCheckCategory = "design" | "functional" | "interaction"

export type UiCheck = {
  id: string
  category: UiCheckCategory
  passed: boolean
}

export type UiCheckResult = {
  path: string
  checks: UiCheck[]
}

const imageTags = (html: string) => [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0])
const inputTags = (html: string) =>
  [...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)].map((match) => match[0])

const imagesHaveAlt = (html: string) =>
  imageTags(html).every((tag) => /\balt\s*=\s*["'][^"']*["']/i.test(tag))

const inputsHaveLabels = (html: string) => {
  const tags = inputTags(html)
  if (tags.length === 0) return true
  const forIds = new Set(
    [...html.matchAll(/<label\b[^>]*\bfor\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]),
  )
  const wrapped = [...html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)].map((match) => match[1] ?? "")
  return tags.every((tag) => {
    if (/\baria-label(?:ledby)?\s*=\s*["'][^"']+["']/i.test(tag)) return true
    const id = tag.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]
    if (id !== undefined && forIds.has(id)) return true
    return wrapped.some((fragment) => fragment.includes(tag))
  })
}

const hasControls = (html: string) => /<(?:button|a|input|select|textarea)\b/i.test(html)
const buttonTags = (html: string) => [...html.matchAll(/<button\b[^>]*>/gi)].map((match) => match[0])
const buttonsHaveType = (html: string) =>
  buttonTags(html).every((tag) => /\btype\s*=\s*["'](?:button|submit|reset)["']/i.test(tag))
const ids = (html: string) => [...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1])
const idsAreUnique = (html: string) => {
  const values = ids(html)
  return values.length === new Set(values).size
}
const hasMotion = (html: string) => /(?:transition|animation)\s*:/i.test(html)
const respectsReducedMotion = (html: string) => !hasMotion(html) || /prefers-reduced-motion/i.test(html)

/** Run static checks on one HTML deliverable. Missing optional controls do not fail. */
export function checkHtmlDeliverable(path: string, html: string): UiCheckResult {
  const lower = html.toLowerCase()
  return {
    path,
    checks: [
      { id: "viewport", category: "design", passed: /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(html) },
      { id: "styling", category: "design", passed: /<style\b/i.test(lower) || /rel\s*=\s*["']stylesheet["']/i.test(html) },
      { id: "alt", category: "design", passed: imagesHaveAlt(html) },
      { id: "lang", category: "design", passed: /<html\b[^>]*\blang\s*=/i.test(html) },
      { id: "reduced-motion", category: "design", passed: respectsReducedMotion(html) },
      { id: "doctype", category: "functional", passed: /<!doctype\s+html/i.test(html) },
      { id: "title", category: "functional", passed: /<title\b[^>]*>[\s\S]*?\S[\s\S]*?<\/title>/i.test(html) },
      { id: "heading", category: "functional", passed: /<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/i.test(html) },
      { id: "duplicate-ids", category: "functional", passed: idsAreUnique(html) },
      { id: "hover", category: "interaction", passed: hasControls(html) ? /:hover\b/i.test(html) : true },
      { id: "focus", category: "interaction", passed: hasControls(html) ? /:focus(?:-visible)?\b/i.test(html) : true },
      { id: "labels", category: "interaction", passed: inputsHaveLabels(html) },
      { id: "button-type", category: "interaction", passed: buttonsHaveType(html) },
    ],
  }
}
