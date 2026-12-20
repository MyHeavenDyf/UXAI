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

const inputsHaveLabels = (html: string) =>
  inputTags(html).every((tag) => /\baria-label\s*=\s*["'][^"']+["']/i.test(tag)) ||
  /<label\b[^>]*\bfor\s*=\s*["'][^"']+["']/i.test(html)

const hasControls = (html: string) => /<(?:button|a|input|select|textarea)\b/i.test(html)

/** Run static checks on one HTML deliverable. Missing optional controls do not fail. */
export function checkHtmlDeliverable(path: string, html: string): UiCheckResult {
  const lower = html.toLowerCase()
  return {
    path,
    checks: [
      { id: "viewport", category: "design", passed: /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(html) },
      { id: "styling", category: "design", passed: /<style\b/i.test(lower) || /rel\s*=\s*["']stylesheet["']/i.test(html) },
      { id: "alt", category: "design", passed: imagesHaveAlt(html) },
      { id: "doctype", category: "functional", passed: /<!doctype\s+html/i.test(html) },
      { id: "heading", category: "functional", passed: /<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/i.test(html) },
      { id: "hover", category: "interaction", passed: hasControls(html) ? /:hover\b/i.test(html) : true },
      { id: "focus", category: "interaction", passed: hasControls(html) ? /:focus(?:-visible)?\b/i.test(html) : true },
      { id: "labels", category: "interaction", passed: inputsHaveLabels(html) },
    ],
  }
}
