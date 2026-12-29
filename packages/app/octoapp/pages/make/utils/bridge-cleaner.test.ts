import { describe, expect, test } from "bun:test"
import { cleanBridgeContent } from "./bridge-cleaner"

describe("cleanBridgeContent - 完整文档（DOM 路径）", () => {
  const doc = (body: string) => `<!DOCTYPE html><html><head><title>t</title></head><body>${body}</body></html>`

  test("移除带标记的 bridge script 标签", () => {
    const out = cleanBridgeContent(doc('<script data-od-model-edit-bridge>var x=1<\/script><p>hi</p>'))
    expect(out).not.toContain("data-od-model-edit-bridge")
    expect(out).not.toContain("var x=1")
    expect(out).toContain("<p>hi</p>")
  })

  test("标记不是第一个属性也能识别（向前兼容）", () => {
    const out = cleanBridgeContent(doc('<p>keep</p><script type="module" data-od-newbridge>a()<\/script>'))
    expect(out).not.toContain("data-od-newbridge")
    expect(out).not.toContain("a()")
    expect(out).toContain("<p>keep</p>")
  })

  test("含数字/下划线的标记也能识别（向前兼容）", () => {
    const out = cleanBridgeContent(doc('<div data-od-v2_x="1">a</div>'))
    expect(out).not.toContain("data-od-v2_x")
    expect(out).toContain(">a<")
  })

  test("保留 deck-bridge script（功能属性），但其标记属性照常剥离", () => {
    const out = cleanBridgeContent(doc('<script data-od-deck-bridge>deckNav()<\/script>'))
    expect(out).toContain("deckNav()")
    expect(out).not.toContain("data-od-deck-bridge")
  })

  test("移除带标记的 bridge style 标签", () => {
    const out = cleanBridgeContent(doc('<style data-od-edit-style>.x{}</style><p>ok</p>'))
    expect(out).not.toContain(".x{}")
    expect(out).toContain("<p>ok</p>")
  })

  test("整元素移除 comment pin（含嵌套子元素，无孤儿闭合标签残留）", () => {
    const out = cleanBridgeContent(
      doc('<div data-od-comment-pin="c1"><div style="width:32px">张</div></div><p>page</p>'),
    )
    expect(out).not.toContain("data-od-comment-pin")
    expect(out).not.toContain("张")
    expect(out).not.toContain("</div></div>")
    expect(out).toContain("<p>page</p>")
  })

  test("整元素移除 assessment pin（此前属性剥离后残留壳+子元素的问题）", () => {
    const out = cleanBridgeContent(
      doc('<div data-od-assessment-pin="3"><div class="od-assessment-pin-outer"><span>A</span></div></div><p>x</p>'),
    )
    expect(out).not.toContain("od-assessment-pin-outer")
    expect(out).not.toContain("<span>")
    expect(out).toContain("<p>x</p>")
  })

  test("剥离所有 data-od-* 属性，保留用户内容与非 bridge 标签", () => {
    const out = cleanBridgeContent(
      doc('<div id="a" data-od-id="el-3" data-user-x="keep"><script>userFn()<\/script></div>'),
    )
    expect(out).toContain('id="a"')
    expect(out).not.toContain("data-od-id")
    expect(out).toContain("data-user-x")
    expect(out).toContain("userFn()")
  })

  test("doctype 无损保留", () => {
    expect(cleanBridgeContent(doc("<p>a</p>"))).toMatch(/^<!DOCTYPE html>/i)
  })
})

describe("cleanBridgeContent - 片段（正则兜底路径）", () => {
  test("片段不补全文档壳，输出仍是片段", () => {
    const out = cleanBridgeContent('<div data-od-id="el-1">a</div>')
    expect(out).not.toContain("<html")
    expect(out).not.toContain("data-od-id")
    expect(out).toContain("<div")
  })

  test("片段移除 bridge script 与属性", () => {
    const out = cleanBridgeContent('<p>x</p><script data-od-x>y()<\/script>')
    expect(out).toContain("<p>x</p>")
    expect(out).not.toContain("y()")
  })

  test("片段中标记非首位属性同样处理（向前兼容）", () => {
    const out = cleanBridgeContent('<div><script type="module" data-od-nb>z()<\/script></div>')
    expect(out).not.toContain("z()")
  })
})
