import { describe, expect, test } from "bun:test"
import { hasExecutableScript, renderedDiffersFromSource } from "./is-static-html"
import { cleanBridgeContent } from "./bridge-cleaner"

describe("hasExecutableScript", () => {
  test("空内容视为无脚本", () => {
    expect(hasExecutableScript("")).toBe(false)
    expect(hasExecutableScript("   ")).toBe(false)
  })

  test("纯 HTML/CSS 无脚本", () => {
    expect(hasExecutableScript("<html><body><div>hello</div></body></html>")).toBe(false)
    expect(hasExecutableScript('<html><head><style>body{color:red}</style></head></html>')).toBe(false)
  })

  test("普通 script 标签", () => {
    expect(hasExecutableScript("<html><body><script>console.log(1)<\/script></body></html>")).toBe(true)
    expect(hasExecutableScript('<script type="text/javascript">alert(1)<\/script>')).toBe(true)
  })

  test("外部脚本 src", () => {
    expect(hasExecutableScript('<script src="https://cdn.example.com/react.umd.js"></script>')).toBe(true)
  })

  test("module 脚本", () => {
    expect(hasExecutableScript('<script type="module">import x from "./a.js"<\/script>')).toBe(true)
  })

  test("无引号/单引号 type 属性", () => {
    expect(hasExecutableScript("<script type=text/javascript>a()<\/script>")).toBe(true)
    expect(hasExecutableScript("<script type='application/javascript'>a()<\/script>")).toBe(true)
  })

  test("非执行类型不算脚本", () => {
    expect(hasExecutableScript('<script type="application/ld+json">{"@context":"x"}<\/script>')).toBe(false)
    expect(hasExecutableScript('<script type="importmap">{"imports":{}}<\/script>')).toBe(false)
    expect(hasExecutableScript('<script type="speculationrules">{"prerender":[{"source":"list"}]}<\/script>')).toBe(false)
    expect(hasExecutableScript('<script type="application/json">[1,2]<\/script>')).toBe(false)
  })

  test("执行与非执行类型混用时判定为有脚本", () => {
    expect(
      hasExecutableScript(
        '<html><head><script type="application/ld+json">{}<\/script></head><body><script>a()<\/script></body></html>',
      ),
    ).toBe(true)
  })
})

describe("renderedDiffersFromSource", () => {
  test("静态页面：渲染 body 与源码一致（快照带文档壳也不影响）", () => {
    const source = "<div><p>hello</p></div>"
    const snapshot = '<!doctype html><html><head><meta charset="utf-8"></head><body><div><p>hello</p></p></div></body></html>'
    expect(renderedDiffersFromSource(source, snapshot)).toBe(false)
  })

  test("解析期 inline 脚本渲染的内容导致差异（observer 的判定缺口）", () => {
    const source = '<div id="app"></div><script>document.getElementById("app").innerHTML="<h1>hi</h1>"<\/script>'
    const snapshot = "<body><div id=\"app\"><h1>hi</h1></div><script>...<\/script></body>"
    expect(renderedDiffersFromSource(source, snapshot)).toBe(true)
  })

  test("tbody 自动插入在两边解析后抵消", () => {
    const source = "<table><tr><td>a</td></tr></table>"
    const snapshot = "<table><tbody><tr><td>a</td></tr></tbody></table>"
    expect(renderedDiffersFromSource(source, snapshot)).toBe(false)
  })

  test("脚本修改属性（如加 class）判为差异（保守方向）", () => {
    const source = '<div id="x"></div>'
    const snapshot = '<div id="x" class="active"></div>'
    expect(renderedDiffersFromSource(source, snapshot)).toBe(true)
  })

  test("脚本新增/删除元素判为差异", () => {
    const source = "<ul></ul>"
    const snapshot = "<ul><li>a</li></ul>"
    expect(renderedDiffersFromSource(source, snapshot)).toBe(true)
    expect(renderedDiffersFromSource("<ul><li>a</li></ul>", "<ul></ul>")).toBe(true)
  })

  test("空内容不判差异", () => {
    expect(renderedDiffersFromSource("", "")).toBe(false)
    expect(renderedDiffersFromSource("", "<body></body>")).toBe(false)
  })

  test("向后兼容：源码含历史 bridge 残留时两侧对称清理后判静态", () => {
    // 旧版写回产物残留 data-od-id（页面本体是静态的）
    const source = '<div data-od-id="el-3" id="app"><p>hello</p></div>'
    // iframe 渲染了同样的残留（运行时 annotate 也会再标一次），快照侧同样清理
    const snapshot = `<!DOCTYPE html><html><head></head><body><div data-od-id="el-3" id="app"><p>hello</p></div></body></html>`
    expect(renderedDiffersFromSource(cleanBridgeContent(source), cleanBridgeContent(snapshot))).toBe(false)
  })

  test("残留清理对称性：即使残留不可剥（cleaner 不认识的标记），两侧都留 → 仍判静态", () => {
    const marker = 'data-legacy-marker="x"' // cleaner 规则之外的历史标记
    const source = `<div ${marker}><p>a</p></div>`
    const snapshot = `<!DOCTYPE html><html><head></head><body><div ${marker}><p>a</p></div></body></html>`
    expect(renderedDiffersFromSource(cleanBridgeContent(source), cleanBridgeContent(snapshot))).toBe(false)
  })
})
