/**
 * 流式产物卡管线回归（Bug 1 / Bug 2 / Bug 2b）:
 * - scanArtifactHeaders 与 parser 同口径跳过代码块/未闭合 fence/嵌套开标签，属性解析一致
 * - matchStreamingArtifacts 支持无 identifier 的 link 卡按文档序匹配（旧 Map 匹配恒 miss 回归）
 * - dedupeArtifactCards 消除完成态重复卡（同 id 迭代重发 / 同路径 link 重复，keep-last）
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/artifact-cards.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import { dedupeArtifactCards, matchStreamingArtifacts, parseAllArtifactsFromText, scanArtifactHeaders } from "./artifact-cards"
import type { OutputCard } from "../components/insight-turn"

const linkCard = (content: string): Omit<OutputCard, "id" | "createdAt"> => ({
  title: "link",
  type: "link",
  content,
  artifactKind: "text/link",
})

describe("scanArtifactHeaders(fence 感知,与 parser 同口径)", () => {
  test("跳过代码块内的 artifact 示例,只认真实标签", () => {
    const text = [
      "说明:",
      "```html",
      '<artifact type="text/html" title="示例">',
      "```",
      "",
      '<artifact type="text/html" title="真实">内容</artifact>',
    ].join("\n")
    const headers = scanArtifactHeaders(text)
    expect(headers).toHaveLength(1)
    expect(headers[0].title).toBe("真实")
  })

  test("跳过未闭合 fence 之后的标签(流式期间代码块可能尚未闭合)", () => {
    const text = "```\n<artifact type=\"text/html\" title=\"x\">"
    expect(scanArtifactHeaders(text)).toHaveLength(0)
  })

  test("跳过行内代码里的 artifact", () => {
    const text = '用法 `<artifact type="text/html" title="demo">` 说明'
    expect(scanArtifactHeaders(text)).toHaveLength(0)
  })

  test("跳过 plan artifact(与 parseAllArtifactsFromText 行为一致)", () => {
    const text = [
      '<artifact identifier="plan-1" type="text/html" title="方案">内容</artifact>',
      '<artifact identifier="p2" type="text/design-plan" title="方案2">内容</artifact>',
      '<artifact type="text/html" title="页面">内容</artifact>',
    ].join("\n")
    const headers = scanArtifactHeaders(text)
    expect(headers).toHaveLength(1)
    expect(headers[0].title).toBe("页面")
  })

  test("单引号属性与 parser 的 parseAttrs 同口径", () => {
    const headers = scanArtifactHeaders("<artifact identifier='hero' type='text/html' title='组件'>x</artifact>")
    expect(headers).toHaveLength(1)
    expect(headers[0]).toEqual({ identifier: "hero", title: "组件", type: "html" })
  })

  test("缺 type 属性的标签跳过(parser 完成侧同样跳过,避免完成即消失的幽灵占位)", () => {
    expect(scanArtifactHeaders('<artifact title="t">内容</artifact>')).toHaveLength(0)
  })

  test("嵌套开标签按 parser 的『首个 close 结束』语义视为内容", () => {
    const text = [
      '<artifact identifier="a" type="text/html" title="外层">',
      '<artifact type="text/html" title="内层">',
      "</artifact>",
      "</artifact>",
      '<artifact identifier="b" type="text/html" title="后一个">y</artifact>',
    ].join("\n")
    const headers = scanArtifactHeaders(text)
    expect(headers.map((h) => h.identifier)).toEqual(["a", "b"])
  })

  test("进行中的未闭合 artifact 仍出占位 header", () => {
    const headers = scanArtifactHeaders('<artifact type="text/html" title="流式中">部分内容尚未闭合')
    expect(headers).toHaveLength(1)
    expect(headers[0].title).toBe("流式中")
  })
})

describe("matchStreamingArtifacts(顺序双指针)", () => {
  test("无 identifier 的 link 完成卡能匹配上(旧 Map 匹配恒 miss 的回归)", () => {
    const headers = [{ identifier: "", title: "a.gts", type: "link" as const }]
    const completed = [linkCard("D:/dir/a.gts.html")]
    expect(matchStreamingArtifacts(headers, completed)[0]?.content).toBe("D:/dir/a.gts.html")
  })

  test("多个无 identifier 卡按文档序各自匹配", () => {
    const headers = [
      { identifier: "", title: "x", type: "link" as const },
      { identifier: "", title: "y", type: "link" as const },
    ]
    const completed = [linkCard("p1.html"), linkCard("p2.html")]
    const matched = matchStreamingArtifacts(headers, completed)
    expect(matched[0]?.content).toBe("p1.html")
    expect(matched[1]?.content).toBe("p2.html")
  })

  test("有 identifier 时按 identifier 相等匹配", () => {
    const headers = [{ identifier: "hero", title: "t", type: "html" as const }]
    const completed = [{ title: "t", type: "html" as const, content: "c", artifactIdentifier: "hero" }]
    expect(matchStreamingArtifacts(headers, completed)[0]?.content).toBe("c")
  })

  test("identifier 错配时双方互不相认,降级为占位", () => {
    const headers = [
      { identifier: "x", title: "t", type: "html" as const },
      { identifier: "", title: "t2", type: "link" as const },
    ]
    const completed = [linkCard("p.html")]
    const matched = matchStreamingArtifacts(headers, completed)
    expect(matched[0]).toBeNull()
    expect(matched[1]?.content).toBe("p.html")
  })

  test("完成侧为空时全部占位", () => {
    const headers = [{ identifier: "a", title: "t", type: "html" as const }]
    expect(matchStreamingArtifacts(headers, [])).toEqual([null])
  })

  test("已完成 + 进行中混合:未闭合的 header 不抢占后面的完成卡", () => {
    const headers = [
      { identifier: "", title: "first", type: "link" as const },
      { identifier: "", title: "second", type: "link" as const },
    ]
    const completed = [linkCard("first.html")]
    const matched = matchStreamingArtifacts(headers, completed)
    expect(matched[0]?.content).toBe("first.html")
    expect(matched[1]).toBeNull()
  })
})

describe("dedupeArtifactCards(keep-last)", () => {
  test("同路径 link 重复多次收敛为一张,位置在最后一次", () => {
    const cards = [linkCard("p.html"), linkCard("p.html"), linkCard("p.html")]
    const deduped = dedupeArtifactCards(cards)
    expect(deduped).toHaveLength(1)
    expect(deduped[0].content).toBe("p.html")
  })

  test("同 identifier 迭代重发保留最新内容", () => {
    const cards = [
      { title: "t", type: "html" as const, content: "v1", artifactIdentifier: "hero" },
      { title: "t", type: "html" as const, content: "v2", artifactIdentifier: "hero" },
    ]
    expect(dedupeArtifactCards(cards)[0].content).toBe("v2")
  })

  test("不同路径互不去重", () => {
    const cards = [linkCard("p1.html"), linkCard("p2.html")]
    expect(dedupeArtifactCards(cards)).toHaveLength(2)
  })

  test("content 为空的占位卡不参与去重(进行中占位之间无身份信息)", () => {
    const cards = [
      { title: "t", type: "html" as const, content: "" },
      { title: "t", type: "html" as const, content: "" },
    ]
    expect(dedupeArtifactCards(cards)).toHaveLength(2)
  })

  test("有 identifier 与无 identifier 的卡不互相碰撞", () => {
    const cards = [
      { title: "t", type: "html" as const, content: "c", artifactIdentifier: "x" },
      { title: "t", type: "html" as const, content: "c" },
    ]
    expect(dedupeArtifactCards(cards)).toHaveLength(2)
  })

  test("全管线:parse + dedupe 消除模型重复输出的 link 与同 id 重发", () => {
    const text = [
      '<artifact type="text/link" title="改动">D:\\dir\\page.html</artifact>',
      '<artifact type="text/link" title="改动2">D:\\dir\\page.html</artifact>',
      '<artifact identifier="h" type="text/html" title="页面">内容1</artifact>',
      '<artifact identifier="h" type="text/html" title="页面">内容2</artifact>',
    ].join("\n")
    const cards = dedupeArtifactCards(parseAllArtifactsFromText(text))
    expect(cards).toHaveLength(2)
    expect(cards[0].content).toBe("D:\\dir\\page.html")
    expect(cards[1].content).toBe("内容2")
  })

  test("全管线:流式扫描 → 匹配 → 去重后与完成态卡数一致", () => {
    const text = [
      '<artifact type="text/link" title="a">D:\\dir\\a.html</artifact>',
      '<artifact type="text/link" title="b">D:\\dir\\b.html</artifact>',
      '<artifact type="text/link" title="a 重复">D:\\dir\\a.html</artifact>',
    ].join("\n")
    const headers = scanArtifactHeaders(text)
    const matched = matchStreamingArtifacts(headers, parseAllArtifactsFromText(text))
    const streaming: Array<Omit<OutputCard, "id" | "createdAt">> = matched.map((c) =>
      c ?? { title: "占位", type: "html", content: "" },
    )
    expect(dedupeArtifactCards(streaming)).toHaveLength(2)
  })
})

describe("parseAllArtifactsFromText 语义不回归", () => {
  test("link 卡标题从 content 派生", () => {
    const cards = parseAllArtifactsFromText('<artifact type="text/link" title="忽略">D:\\dir\\a.gts.html</artifact>')
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toBe("a.gts")
    expect(cards[0].artifactIdentifier).toBeUndefined()
  })

  test("plan artifact 跳过", () => {
    const text = [
      '<artifact identifier="plan-1" type="text/html" title="方案">内容</artifact>',
      '<artifact type="text/html" title="页面">内容</artifact>',
    ].join("\n")
    const cards = parseAllArtifactsFromText(text)
    expect(cards).toHaveLength(1)
    expect(cards[0].title).toBe("页面")
  })
})
