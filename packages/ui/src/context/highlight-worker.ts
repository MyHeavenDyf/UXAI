/**
 * shiki 代码高亮 Web Worker(P2b)。
 * 消息协议:
 *   主线程 → worker: { id: number; code: string; lang: string }
 *   worker → 主线程: { id: number; html: string | null }
 * null 表示高亮失败(未知语言/worker 内部异常),调用方回退纯文本。
 */
import { createHighlighter, type Highlighter } from "shiki"
import { OPENCODE_THEME } from "./opencode-theme"

let highlighter: Highlighter | null = null
const loadedLangs = new Set<string>()

async function ensureHighlighter(): Promise<Highlighter> {
  if (highlighter) return highlighter
  highlighter = await createHighlighter({
    themes: [OPENCODE_THEME],
    langs: [],
  })
  return highlighter
}

async function highlight(code: string, lang: string): Promise<string | null> {
  try {
    const h = await ensureHighlighter()
    let language = lang || "text"
    if (language !== "text" && language !== "ansi" && !loadedLangs.has(language)) {
      try {
        const { bundledLanguages } = await import("shiki")
        if (language in bundledLanguages) {
          await h.loadLanguage(bundledLanguages[language as keyof typeof bundledLanguages] as never)
          loadedLangs.add(language)
        } else {
          language = "text"
        }
      } catch {
        language = "text"
      }
    }
    return h.codeToHtml(code, { lang: language, theme: "OpenCode", tabindex: false })
  } catch {
    return null
  }
}

self.onmessage = async (e: MessageEvent) => {
  const { id, code, lang } = e.data as { id: number; code: string; lang: string }
  const html = await highlight(code, lang)
  self.postMessage({ id, html })
}
