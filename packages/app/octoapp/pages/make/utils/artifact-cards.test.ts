import { describe, expect, test } from "bun:test"
import { parseAllArtifactsFromText, scanArtifactHeaders } from "./artifact-cards"

describe("parseAllArtifactsFromText", () => {
  test("unknown complete artifact keeps a readable fallback card", () => {
    const cards = parseAllArtifactsFromText(
      '<artifact type="custom-widget">\n# 登录页面设计方案\n</artifact>',
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]!.type).toBe("text")
    expect(cards[0]!.title).toBe("custom-widget")
    expect(cards[0]!.content).toContain("# 登录页面设计方案")
    expect(cards[0]!.artifactKind).toBe("custom-widget")
  })

  test("unknown artifact is not forced into html or svg", () => {
    const cards = parseAllArtifactsFromText(
      '<artifact type="custom-widget"><div class="fallback">内容</div></artifact>',
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]!.type).toBe("text")
    expect(cards[0]!.content).toContain("fallback")
  })

  test("markdown artifact aliases map to markdown document", () => {
    for (const type of ["markdown", "md", "text/markdown", "markdown-document"]) {
      const cards = parseAllArtifactsFromText(
        `<artifact title="设计说明" type="${type}"># 标题</artifact>`,
      )
      expect(cards, type).toHaveLength(1)
      expect(cards[0]!.type, type).toBe("markdown-document")
      expect(cards[0]!.title, type).toBe("设计说明")
    }
  })

  test("markdown artifact header is visible while streaming", () => {
    expect(
      scanArtifactHeaders(
        '<artifact type="markdown" identifier="doc-design" title="设计说明">\n# 标题',
      ),
    ).toEqual([{ identifier: "doc-design", title: "设计说明", type: "markdown-document" }])
  })

  test("design-plan and plan- prefixed artifacts stay filtered", () => {
    const designPlan = parseAllArtifactsFromText(
      '<artifact type="text/design-plan" identifier="plan-login"># 方案</artifact>',
    )
    expect(designPlan).toEqual([])

    const prefixed = parseAllArtifactsFromText(
      '<artifact type="markdown" identifier="plan-login"># 方案</artifact>',
    )
    expect(prefixed).toEqual([])
  })

  test("known artifact types keep their original card mapping", () => {
    const cards = parseAllArtifactsFromText(
      '<artifact title="页面" type="html"><div>内容</div></artifact>',
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]!.type).toBe("html")
    expect(cards[0]!.title).toBe("页面")
    expect(cards[0]!.content).toBe("<div>内容</div>")
  })

  test("streaming alignment can exclude fallback cards", () => {
    const cards = parseAllArtifactsFromText(
      '<artifact type="custom-widget"># 内容</artifact>',
      { includeFallback: false },
    )
    expect(cards).toEqual([])
  })

  test("incomplete artifacts are not materialized", () => {
    const cards = parseAllArtifactsFromText('<artifact type="markdown"># 未闭合')
    expect(cards).toEqual([])
  })
})

describe("plain-text deliverable fallback", () => {
  test("a delivered path after an explicit phrase becomes a card", () => {
    const cards = parseAllArtifactsFromText("已完成。可打开的文件：output/T0-abc123.md")
    expect(cards).toHaveLength(1)
    expect(cards[0]!.filePath).toBe("output/T0-abc123.md")
    expect(cards[0]!.type).toBe("markdown-document")
    expect(cards[0]!.title).toBe("T0-abc123")
    expect(cards[0]!.content).toBe("")
  })

  test("a bare file name after a creation phrase becomes a card", () => {
    const cards = parseAllArtifactsFromText("已完成。我已读取需求.md，并在 output 目录中只新建了 T0-e4d424ce.md，其中写入：项目编号 ALPHA-71")
    expect(cards).toHaveLength(1)
    expect(cards[0]!.filePath).toBe("T0-e4d424ce.md")
    expect(cards[0]!.type).toBe("markdown-document")
  })

  test("ordinary prose that mentions a path stays prose", () => {
    expect(parseAllArtifactsFromText("我参考了 output/other.md 的写法")).toEqual([])
  })

  test("an artifact block still wins over the fallback", () => {
    const cards = parseAllArtifactsFromText('<artifact type="html">x</artifact> 可打开的文件：output/a.md')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.type).toBe("html")
  })

  test("the same path is only carded once", () => {
    const cards = parseAllArtifactsFromText("已新建 output/a.md。已新建 output/a.md。")
    expect(cards).toHaveLength(1)
  })
})
