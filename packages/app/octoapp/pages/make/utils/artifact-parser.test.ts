import { describe, expect, test } from "bun:test"
import { createArtifactParser, type ArtifactEvent } from "./artifact-parser"

function parse(text: string, final = true, deltas?: string[]) {
  const parser = createArtifactParser()
  const events: ArtifactEvent[] = []
  if (deltas) {
    for (const delta of deltas) events.push(...parser.feed(delta))
  } else {
    events.push(...parser.feed(text))
  }
  if (final) events.push(...parser.finish())
  return {
    events,
    text: events.filter((event) => event.type === "text").map((event) => event.delta).join(""),
    artifacts: events.filter((event) => event.type === "artifact:end"),
  }
}

describe("artifact parser final code fences", () => {
  const ocr = [
    "图片中的文本如下：",
    "",
    "```",
    "生成出错",
    'Type validation failed: Value: {"text":"[DONE]","error_code":"InferHub.002002010.429"}',
    "```",
  ].join("\n")

  test("keeps a complete trailing code block without a final newline", () => {
    expect(parse(ocr, false).text).toBe(ocr)
  })

  test("keeps a complete trailing code block with a final newline", () => {
    const input = `${ocr}\n`
    expect(parse(input, false).text).toBe(input)
  })

  test("keeps a single trailing code block without a final newline", () => {
    const input = "```\nhello\n```"
    expect(parse(input, false).text).toBe(input)
  })

  test.each([
    ["json", '```json\n{"error_code":"InferHub.002002010.429"}\n```'],
    ["html", "```html\n<div>生成出错</div>\n```"],
    ["markdown", "```markdown\n# 标题\n```"],
  ])("keeps a trailing %s code block", (_name, input) => {
    expect(parse(input, false).text).toBe(input)
  })

  test("keeps multiple code blocks when the last one has no final newline", () => {
    const input = ["```json", '{"a":1}', "```", "", "正文", "", "```", "last", "```"].join("\n")
    expect(parse(input, false).text).toBe(input)
  })

  test("keeps ordinary text after a code block", () => {
    const input = ["```", "code", "```", "", "后续正文"].join("\n")
    expect(parse(input, false).text).toBe(input)
  })

  test("does not classify error-looking code block text as an artifact", () => {
    const input = [
      "```",
      "[DONE]",
      "429",
      "error_msg: RPM",
      "Unauthorized",
      "Type validation failed",
      "```",
    ].join("\n")
    const result = parse(input, false)
    expect(result.text).toBe(input)
    expect(result.artifacts).toEqual([])
  })

  test("does not turn an artifact example inside a code block into an artifact", () => {
    const input = [
      "```html",
      '<artifact type="html" title="example"><div>demo</div></artifact>',
      "```",
    ].join("\n")
    const result = parse(input, false)
    expect(result.text).toBe(input)
    expect(result.artifacts).toEqual([])
  })

  test("still parses a real artifact outside code fences", () => {
    const input = '说明\n<artifact type="html" title="页面"><div>内容</div></artifact>'
    const result = parse(input, true)
    expect(result.text).toBe("说明\n")
    expect(result.artifacts).toHaveLength(1)
    expect(result.artifacts[0]!.fullContent).toBe("<div>内容</div>")
  })

  test("assembles a closing fence split across streaming deltas without duplication", () => {
    const deltas = [ocr.slice(0, -1), ocr.slice(-1)]
    const result = parse(ocr, false, deltas)
    expect(result.text).toBe(ocr)
  })

  test("releases an interrupted unclosed code block in the final pass", () => {
    const input = ["图片中的文本如下：", "", "```", "生成出错", "Type validation failed"].join("\n")
    expect(parse(input, false).text).toBe("图片中的文本如下：\n\n")
    expect(parse(input, true).text).toBe(input)
  })

  test("keeps an artifact example inside an unclosed code block as text", () => {
    const input = [
      "```html",
      '<artifact type="html"><div>demo</div></artifact>',
    ].join("\n")
    const result = parse(input, true)
    expect(result.text).toBe(input)
    expect(result.artifacts).toEqual([])
  })

  test("does not leak an unclosed real artifact's content as prose", () => {
    const result = parse('<artifact type="html">\n<div>secret</div>', true)
    expect(result.text).toBe("")
    expect(result.artifacts).toHaveLength(1)
    expect(result.artifacts[0]!.fullContent).toContain("secret")
  })

  test("keeps an unclosed JS code block ending with a less-than sign at final", () => {
    const input = "```js\nif (a <"
    expect(parse(input, true).text).toBe(input)
  })

  test("keeps an unclosed HTML code block ending with <art at final", () => {
    const input = "```html\n<div>\n<art"
    expect(parse(input, true).text).toBe(input)
  })

  test("keeps an unclosed code block ending with <artifact at final", () => {
    const input = "```\n<artifact"
    expect(parse(input, true).text).toBe(input)
  })

  test("still hides a trailing incomplete artifact tag in ordinary prose", () => {
    const result = parse("普通正文<art", true)
    expect(result.text).toBe("普通正文")
    expect(result.artifacts).toEqual([])
  })

  test("does not expose a trailing partial artifact prefix as prose", () => {
    const result = parse("正文\n<artifact", true)
    expect(result.text).toBe("正文\n")
  })
})
