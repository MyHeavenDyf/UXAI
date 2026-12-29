/**
 * requestLiveHtmlSnapshot（宿主侧）+ inspect bridge od:get-html-snapshot（升级后）测试。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/html-snapshot.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { injectInspectStyleBridge } from "@opencode-ai/core/bridge-scripts"
import { requestLiveHtmlSnapshot, toStaticSnapshot } from "./html-snapshot"

describe("requestLiveHtmlSnapshot", () => {
  test("无 iframe：立即返回 null", async () => {
    expect(await requestLiveHtmlSnapshot(undefined)).toBeNull()
    expect(await requestLiveHtmlSnapshot(() => undefined)).toBeNull()
    expect(await requestLiveHtmlSnapshot(() => ({ contentWindow: null } as unknown as HTMLIFrameElement))).toBeNull()
  })

  test("bridge 回复：返回快照 HTML", async () => {
    const contentWindow = {
      postMessage: (data: unknown) => {
        window.dispatchEvent(new MessageEvent("message", { data, source: contentWindow as unknown as Window }))
      },
    }
    const iframe = { contentWindow } as unknown as HTMLIFrameElement
    const promise = requestLiveHtmlSnapshot(() => iframe)
    contentWindow.postMessage({ type: "od:html-snapshot", html: "<!DOCTYPE html><html><body>x</body></html>" })
    expect(await promise).toBe("<!DOCTYPE html><html><body>x</body></html>")
  })

  test("空内容回复视为无效，超时返回 null", async () => {
    const contentWindow = {
      postMessage: (data: unknown) => {
        window.dispatchEvent(new MessageEvent("message", { data, source: contentWindow as unknown as Window }))
      },
    }
    const iframe = { contentWindow } as unknown as HTMLIFrameElement
    const promise = requestLiveHtmlSnapshot(() => iframe, 50)
    contentWindow.postMessage({ type: "od:html-snapshot", html: "" })
    expect(await promise).toBeNull()
  })

  test("非目标来源的消息被忽略，超时返回 null", async () => {
    const foreign = {}
    const contentWindow = {
      postMessage: (data: unknown) => {
        window.dispatchEvent(new MessageEvent("message", { data, source: foreign as unknown as Window }))
      },
    }
    const iframe = { contentWindow } as unknown as HTMLIFrameElement
    expect(await requestLiveHtmlSnapshot(() => iframe, 50)).toBeNull()
  })

  test("无响应超时返回 null", async () => {
    const iframe = { contentWindow: { postMessage: () => {} } } as unknown as HTMLIFrameElement
    expect(await requestLiveHtmlSnapshot(() => iframe, 50)).toBeNull()
  })
})

describe("inspect bridge od:get-html-snapshot（升级后行为）", () => {
  function setupBridge(html: string) {
    const doc = new DOMParser().parseFromString(html, "text/html")
    const replies: { type: string; html?: string }[] = []
    const frame = Object.assign(new EventTarget(), {
      parent: { postMessage: (data: { type: string; html?: string }) => replies.push(data) },
    })
    const injected = new DOMParser().parseFromString(injectInspectStyleBridge("<body></body>"), "text/html")
    new Function("window", "document", injected.querySelector("script[data-od-inspect-style-bridge]")!.textContent!)(
      frame,
      doc,
    )
    return {
      doc,
      replies,
      post: (data: object) => frame.dispatchEvent(new MessageEvent("message", { data })),
    }
  }

  async function waitForReply(replies: unknown[], timeoutMs = 1000) {
    const started = Date.now()
    while (replies.length === 0 && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  test("返回当前 DOM 状态与真实 doctype", async () => {
    const { doc, replies, post } = setupBridge("<!DOCTYPE html><html><body><p>原始</p></body></html>")
    doc.body.appendChild(doc.createElement("div")).textContent = "运行时新增"
    post({ type: "od:get-html-snapshot" })
    await waitForReply(replies)
    expect(replies.length).toBe(1)
    expect(replies[0].type).toBe("od:html-snapshot")
    expect(replies[0].html!.startsWith("<!DOCTYPE html>")).toBe(true)
    expect(replies[0].html!).toContain("运行时新增")
  })

  test("blob: 引用（src/srcset/内联 style url）内联为 data: URL，且不污染真实 DOM", async () => {
    const realFetch = globalThis.fetch
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })
    globalThis.fetch = (async () => ({ ok: true, blob: async () => blob })) as unknown as typeof fetch
    try {
      const { doc, replies, post } = setupBridge(
        '<html><body>'
          + '<img src="blob:http://x/1" srcset="blob:http://x/2 2x">'
          + '<div style="background-image:url(blob:http://x/3)"></div>'
          + "</body></html>",
      )
      post({ type: "od:get-html-snapshot" })
      await waitForReply(replies)
      const html = replies[0].html!
      expect(html).not.toContain("blob:")
      expect((html.match(/data:image\/png;base64,/g) || []).length).toBe(3)
      // 内联只发生在克隆上，真实预览 DOM 保持原样
      expect(doc.querySelector("img")!.getAttribute("src")).toBe("blob:http://x/1")
      expect(doc.querySelector("div")!.getAttribute("style")).toBe("background-image:url(blob:http://x/3)")
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("blob fetch 失败时保留原引用（best-effort，不阻塞快照）", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => ({ ok: false })) as unknown as typeof fetch
    try {
      const { replies, post } = setupBridge('<html><body><img src="blob:http://x/dead"></body></html>')
      post({ type: "od:get-html-snapshot" })
      await waitForReply(replies)
      expect(replies[0].html).toContain('src="blob:http://x/dead"')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test("canvas 无法导出位图时保留原节点（tainted/空位图兜底）", async () => {
    const { replies, post } = setupBridge('<html><body><canvas width="100" height="50"></canvas></body></html>')
    post({ type: "od:get-html-snapshot" })
    await waitForReply(replies)
    expect(replies[0].html).toContain("<canvas")
  })
})

describe("toStaticSnapshot（快照静态化）", () => {
  test("移除 script / on* 事件属性 / javascript: 链接，保留其余内容与 doctype", () => {
    const html =
      '<!DOCTYPE html><html><head><script src="app.js"></script><script>var x=1</script></head>'
      + '<body><button onclick="openModal()" class="btn">按钮</button>'
      + '<a href="javascript:foo()">js链接</a><a href="https://example.com">外链</a>'
      + '<img src="a.png"><p>文本</p></body></html>'
    const out = toStaticSnapshot(html)
    expect(out.startsWith("<!DOCTYPE html>")).toBe(true)
    expect(out.toLowerCase()).not.toContain("<script")
    expect(out).not.toContain("onclick")
    expect(out).not.toContain("javascript:")
    expect(out).toContain('class="btn"')
    expect(out).toContain("按钮")
    expect(out).toContain('src="a.png"')
    expect(out).toContain('href="https://example.com"')
    // javascript: 链接的元素保留，仅移除 href 属性
    expect(out).toContain("js链接")
  })

  test("打开状态的弹窗标记被冻结保留（class/inline style 原样序列化）", () => {
    const out = toStaticSnapshot(
      '<!DOCTYPE html><html><body>'
      + '<div class="modal modal--open" style="display:block">弹窗内容</div>'
      + '<button id="trigger">打开</button>'
      + "</body></html>",
    )
    expect(out).toContain('class="modal modal--open"')
    expect(out).toContain('style="display:block"')
    expect(out).toContain("弹窗内容")
  })

  test("srcdoc 嵌套文档递归静态化", () => {
    const out = toStaticSnapshot(
      '<!DOCTYPE html><html><body><iframe srcdoc="<p>x</p><script>bad()</script>"></iframe></body></html>',
    )
    expect(out).toContain("<iframe")
    expect(out.toLowerCase()).not.toContain("<script")
    expect(out).toContain("<p>x</p>")
  })
})
