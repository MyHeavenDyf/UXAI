/**
 * shiki 高亮 RPC 客户端(P2b)——把 codeToHtml 下放到 Web Worker,主线程零 CPU。
 * SSR/测试环境(无 Worker / happy-dom)回退到主线程直接高亮(与 §3.3 的 P2a 守卫同模式)。
 */
import { createHighlighter, type Highlighter } from "shiki"
import { OPENCODE_THEME } from "./opencode-theme"

type HighlightRequest = { id: number; code: string; lang: string }
type HighlightResponse = { id: number; html: string | null }

let worker: Worker | undefined
let nextId = 1
let fallbackHighlighter: Highlighter | null = null
const pending = new Map<number, { resolve: (html: string | null) => void; reject: (err: Error) => void }>()

// SSR / 测试环境守卫(与 markdown.tsx 的 P2a 守卫同模式)
const workerSupported =
  typeof Worker === "function" && (globalThis as { happyDOM?: unknown }).happyDOM === undefined

function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL("./highlight-worker.ts", import.meta.url), { type: "module" })
  worker.onmessage = (e: MessageEvent) => {
    const { id, html } = e.data as HighlightResponse
    const entry = pending.get(id)
    if (entry) {
      pending.delete(id)
      entry.resolve(html)
    }
  }
  worker.onerror = (err) => {
    for (const [id, entry] of pending) {
      entry.reject(new Error(`highlight worker error: ${err.message ?? "unknown"}`))
      pending.delete(id)
    }
    worker = undefined
  }
  return worker
}

async function requestFallback(code: string, lang: string): Promise<string | null> {
  // SSR/测试环境: 主线程直接高亮(共享 OpenCode 主题,与原行为一致)
  try {
    if (!fallbackHighlighter) {
      fallbackHighlighter = await createHighlighter({ themes: [OPENCODE_THEME], langs: [] })
    }
    let language = lang || "text"
    if (language !== "text") {
      const { bundledLanguages } = await import("shiki")
      if (!(language in bundledLanguages)) language = "text"
      else if (!fallbackHighlighter.getLoadedLanguages().includes(language)) {
        await fallbackHighlighter.loadLanguage(bundledLanguages[language as keyof typeof bundledLanguages] as never)
      }
    }
    return fallbackHighlighter.codeToHtml(code, { lang: language, theme: "OpenCode", tabindex: false })
  } catch {
    return null
  }
}

function requestFromWorker(code: string, lang: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    getWorker().postMessage({ id, code, lang } satisfies HighlightRequest)
  })
}

/**
 * 请求高亮一段代码。返回 HTML 字符串或 null(失败时调用方回退纯文本)。
 * Worker 路径失败时也回退到主线程(双层兜底)。
 */
export async function highlightCode(code: string, lang: string): Promise<string | null> {
  if (!workerSupported) return requestFallback(code, lang)
  try {
    return await requestFromWorker(code, lang)
  } catch {
    return requestFallback(code, lang)
  }
}

/** 高亮结果带 data-language 属性(与原 markedShiki 集成的输出格式一致) */
export async function highlightCodeWithLang(code: string, lang: string): Promise<string> {
  const html = await highlightCode(code, lang)
  if (!html) {
    return `<pre data-language="text"><code>${code}</code></pre>`
  }
  const language = lang || "text"
  return html.replace("<pre ", `<pre data-language="${language}" `)
}
