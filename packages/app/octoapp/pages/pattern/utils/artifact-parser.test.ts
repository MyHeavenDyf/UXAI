import { describe, expect, test } from "bun:test"
import { createArtifactParser } from "./artifact-parser"

function parse(text: string, final = true) {
  const parser = createArtifactParser()
  let prose = ""
  let artifacts = 0
  const events = final
    ? [...parser.feed(text), ...parser.finish()]
    : [...parser.feed(text)]
  for (const event of events) {
    if (event.type === "text") prose += event.delta
    if (event.type === "artifact:end") artifacts += 1
  }
  return { text: prose, artifacts }
}

describe("pattern artifact parser final fences", () => {
  test("keeps an unclosed JS code block ending with a less-than sign at final", () => {
    const input = "```js\nif (a <"
    expect(parse(input).text).toBe(input)
  })

  test("keeps an unclosed HTML code block ending with <art at final", () => {
    const input = "```html\n<div>\n<art"
    expect(parse(input).text).toBe(input)
  })

  test("keeps an unclosed code block ending with <artifact at final", () => {
    const input = "```\n<artifact"
    expect(parse(input).text).toBe(input)
  })

  test("still hides a trailing incomplete artifact tag in ordinary prose", () => {
    expect(parse("普通正文<art")).toEqual({ text: "普通正文", artifacts: 0 })
  })

  test("does not leak an unclosed real artifact", () => {
    expect(parse('<artifact type="html">\n<div>secret</div>')).toEqual({ text: "", artifacts: 1 })
  })

  test("keeps a complete trailing code block without a final newline", () => {
    const input = "```\nhello\n```"
    expect(parse(input).text).toBe(input)
  })
})
