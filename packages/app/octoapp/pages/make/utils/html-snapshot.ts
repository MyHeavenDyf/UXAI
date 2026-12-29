/**
 * 请求预览 iframe 的当前状态静态快照。
 *
 * 失败（无 iframe / bridge 未响应 / 超时）返回 null，调用方回退磁盘读取。
 */

/** blob 内联 + canvas 转图可能耗时，超时须显著大于旧快照流程的 500ms */
export const HTML_SNAPSHOT_TIMEOUT_MS = 3000

export function requestLiveHtmlSnapshot(
  iframeGetter?: () => HTMLIFrameElement | undefined,
  timeoutMs: number = HTML_SNAPSHOT_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    const iframe = iframeGetter?.()
    const contentWindow = iframe?.contentWindow
    if (!iframe || !contentWindow) {
      console.warn("[html-snapshot] 无可用 iframe:", { hasGetter: !!iframeGetter, hasIframe: !!iframe })
      resolve(null)
      return
    }

    let done = false
    const finish = (value: string | null) => {
      if (done) return
      done = true
      window.removeEventListener("message", handleSnapshot)
      clearTimeout(timer)
      resolve(value)
    }

    const handleSnapshot = (e: MessageEvent) => {
      if (e.source !== contentWindow) return
      const d = e.data
      if (d && d.type === "od:html-snapshot" && typeof d.html === "string" && d.html) {
        finish(d.html)
      }
    }

    const timer = setTimeout(() => {
      console.warn("[html-snapshot] 等待 od:html-snapshot 回复超时")
      finish(null)
    }, timeoutMs)

    window.addEventListener("message", handleSnapshot)
    contentWindow.postMessage({ type: "od:get-html-snapshot" }, "*")
  })
}

/**
 * 把 live DOM 快照静态化。
 */
export function toStaticSnapshot(html: string, depth: number = 2): string {
  if (typeof DOMParser === "undefined") return html
  const doc = new DOMParser().parseFromString(html, "text/html")

  doc.querySelectorAll("script").forEach((el) => el.remove())

  const dynamicUrlAttrs = ["href", "src", "action", "formaction", "xlink:href"]
  doc.querySelectorAll("*").forEach((el) => {
    for (let i = el.attributes.length - 1; i >= 0; i--) {
      const attr = el.attributes[i]
      const name = attr.name.toLowerCase()
      const value = attr.value.trim().toLowerCase()
      if (/^on[a-z]+$/.test(name) || (dynamicUrlAttrs.includes(name) && value.startsWith("javascript:"))) {
        el.removeAttribute(attr.name)
      }
    }
    if (el instanceof HTMLIFrameElement && depth > 0) {
      const srcdoc = el.getAttribute("srcdoc")
      if (srcdoc) el.setAttribute("srcdoc", toStaticSnapshot(srcdoc, depth - 1))
    }
  })

  const doctypeMatch = /<!doctype[^>]*>/i.exec(html)
  return (doctypeMatch ? doctypeMatch[0] : "") + doc.documentElement.outerHTML
}
