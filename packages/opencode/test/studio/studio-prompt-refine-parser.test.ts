import { refineFailureDetails } from "@/studio/studio-prompt-refine-failure"
import { expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import type { LLM } from "@/session/llm"
import { parsePromptRefineText, readPromptRefineLLMStream } from "@/studio/studio-prompt-refine-parser"

test("isolates examples and reasoning, preserves body and binds only the final reply", () => {
  const result = parsePromptRefineText(
    [
      "<refinedPrompt>first</refinedPrompt><assistantText>old</assistantText>",
      '< REFINEDPROMPT >灯牌 "你好"\n🌈</ refinedPrompt ><assistantText>new</assistantText>',
      "<think><refinedPrompt>thought</refinedPrompt></think>",
      "> <refinedPrompt>quote</refinedPrompt>",
      "```xml\n<refinedPrompt>example</refinedPrompt>\n```",
    ].join("\n"),
  )
  expect(result).toMatchObject({ refinedPrompt: '灯牌 "你好"\n🌈', assistantText: "new" })
})

test("recovers only at an explicit sibling boundary, keeps complete bodies first", () => {
  const partial = "<refinedPrompt>city<assistantText>done</assistantText>"
  expect(parsePromptRefineText(partial)).toMatchObject({ refinedPrompt: "city", assistantText: "done" })
  expect(parsePromptRefineText("<refinedPrompt>first</refinedPrompt>" + partial)?.refinedPrompt).toBe("first")
  expect(parsePromptRefineText("<refinedPrompt>city</refinedPrompt><assistantText>broken")?.refinedPrompt).toBe("city")
})

test("accepts legacy JSON without a valid reply", () => {
  const json = JSON.stringify({ refinedPrompt: "city", assistantText: null })
  for (const text of [json, "```json\n" + json + "\n```"])
    expect(parsePromptRefineText(text)).toMatchObject({ refinedPrompt: "city", assistantText: "" })
})

test.each([
  "explanation",
  "<refinedPrompt>outer<assistantText>nested</assistantText></refinedPrompt>",
  "<assistantText>示例：<refinedPrompt>示例猫</refinedPrompt></assistantText>",
  '示例：{"assistantText":"<refinedPrompt>示例猫</refinedPrompt>"}',
  '[{"refinedPrompt":"示例猫"}]',
  '解释 {"refinedPrompt":"示例猫"}',
  '{"refinedPrompt":"猫"} trailing',
  '{"result":{"refinedPrompt":"示例猫"}}',
  '```json\n[{"refinedPrompt":"示例猫"}]\n```',
  "“<refinedPrompt>引用</refinedPrompt>”",
  "<example><refinedPrompt>引用</refinedPrompt></example>",
  "<assistantText>done</assistantText>",
  "<refinedPrompt>cut",
  "<refinedPrompt>...</refinedPrompt>",
  "<refinedPrompt>a<refinedPrompt>b</refinedPrompt></refinedPrompt>",
  '{"assistantText":"<refinedPrompt>example</refinedPrompt>"}',
])("rejects ambiguous output %s", (text) => expect(parsePromptRefineText(text)).toBeUndefined())

const finish: LLM.Event = {
  type: "finish",
  finishReason: "stop",
  rawFinishReason: "stop",
  totalUsage: {
    inputTokens: 1,
    outputTokens: 1,
    totalTokens: 2,
    inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined },
    outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
  },
}
const run = (...events: LLM.Event[]) => Effect.runPromise(readPromptRefineLLMStream(Stream.fromIterable(events)))
const delta = (text: string): LLM.Event => ({ type: "text-delta", id: "text", text })

test("waits for stop across chunks and rejects late errors or truncation", async () => {
  const first = delta("<refinedPrompt>first</refinedPrompt>")
  expect((await run(first, delta("<refined"), delta("Prompt>final</refinedPrompt>"), finish)).effectivePrompt).toBe(
    "final",
  )
  await expect(run(first, { type: "error", error: new Error("late") })).rejects.toThrow()
  await expect(run(first, { ...finish, finishReason: "length" })).rejects.toThrow()
  await expect(run(first)).rejects.toThrow()
})

test.each([
  '示例："<refinedPrompt>示例猫</refinedPrompt>"',
  '示例：{"assistantText":"<refinedPrompt>示例猫</refinedPrompt>"}',
  "<assistantText>示例：<refinedPrompt>示例猫</refinedPrompt></assistantText>",
  "示例：‘<refinedPrompt>示例猫</refinedPrompt>’",
])("never replaces a valid body with %s", (sample) => {
  expect(parsePromptRefineText("<refinedPrompt>完整正文</refinedPrompt>\n" + sample)?.refinedPrompt).toBe("完整正文")
})

test("classifies failures without copying output into errors", async () => {
  await expect(run(delta("sensitive text"), finish)).rejects.toThrow("invalid_output")
  await expect(run(delta("<refinedPrompt>...</refinedPrompt>"), finish)).rejects.toThrow("meaningless_prompt")
  await expect(run(delta("x".repeat(65537)), finish)).rejects.toThrow("output_limit_exceeded")
  await expect(run(delta("partial"))).rejects.toThrow("stream_incomplete")
  await expect(run({ type: "error", error: new Error("private") })).rejects.toThrow("model_request_failed")
})

test("timeout wins over underlying errors and unknown errors stay private", () => {
  expect(refineFailureDetails(new Error("private"), "request", true)).toEqual({ stage: "request", reason: "timeout" })
  expect(refineFailureDetails(new Error("private"), "request", false)).toEqual({
    stage: "request",
    reason: "model_request_failed",
  })
})

test.each([
  '<assistantText lang="zh">例如<refinedPrompt>示例猫</refinedPrompt></assistantText>',
  "<example type='xml' title='x > y'><refinedPrompt>示例猫</refinedPrompt></example>",
  '<example title="x > y"><refinedPrompt>示例猫</refinedPrompt></example>',
  "示例：<refinedPrompt>示例猫</refinedPrompt>",
  "例如：\n<refinedPrompt>示例猫</refinedPrompt>",
  "Example: <refinedPrompt>示例猫</refinedPrompt>",
  '"<refinedPrompt>示例猫</refinedPrompt>"',
  "‘<refinedPrompt>示例猫</refinedPrompt>’",
])("ignores standalone or trailing example %s", (sample) => {
  expect(parsePromptRefineText(sample)).toBeUndefined()
  const answer = "<refinedPrompt>正式描述</refinedPrompt><assistantText>已完成</assistantText>"
  expect(parsePromptRefineText(answer + "\n" + sample)).toMatchObject({
    refinedPrompt: "正式描述",
    assistantText: "已完成",
  })
  expect(parsePromptRefineText(sample + "\n" + answer)?.refinedPrompt).toBe("正式描述")
})

test.each([
  ["A cat's shadow", "I'll draw that."],
  ['The sign reads "open" and “你好”', "Here's the result."],
  ["A cat’s shadow", "I’ll draw that."],
  ["标牌上写着‘示例：’和「猫」", "保留原文。"],
])("preserves literal punctuation across fields: %s", (body, reply) => {
  expect(
    parsePromptRefineText("<refinedPrompt>" + body + "</refinedPrompt><assistantText>" + reply + "</assistantText>"),
  ).toMatchObject({ refinedPrompt: body, assistantText: reply })
})

test("scans quoted attributes across chunks without treating their contents as fields", async () => {
  const result = await run(
    delta('<refinedPrompt title="a > '),
    delta("b\" lang='en'>A cat's shadow</refinedPrompt>"),
    delta('<assistantText lang="en">I\'ll draw that.</assistantText>'),
    finish,
  )
  expect(result).toMatchObject({ refinedPrompt: "A cat's shadow", assistantText: "I'll draw that." })
})

test("rejects a malformed wrapper and keeps a valid answer before it", () => {
  const broken = '<example title="unclosed><refinedPrompt>example</refinedPrompt>'
  expect(parsePromptRefineText(broken)).toBeUndefined()
  expect(parsePromptRefineText("<refinedPrompt>real</refinedPrompt>" + broken)?.refinedPrompt).toBe("real")
})

test("keeps attribute values out of the body and does not hide later fields after a self-closing tag", () => {
  const sample = '<example text="<refinedPrompt>wrong</refinedPrompt>" />'
  expect(parsePromptRefineText(sample)).toBeUndefined()
  expect(parsePromptRefineText(sample + "<refinedPrompt>real</refinedPrompt>")?.refinedPrompt).toBe("real")
})

const complete = "<refinedPrompt>正式描述</refinedPrompt><assistantText>已完成</assistantText>"
test.each(["**示例：**", "示例 1：", "[示例]", "Example 2:"])("rejects decorated examples %s", (label) => {
  const sample = label + "\n<refinedPrompt>示例猫</refinedPrompt><assistantText>示例回复</assistantText>"
  expect(parsePromptRefineText(sample)).toBeUndefined()
  expect(parsePromptRefineText(complete + "\n" + sample)?.refinedPrompt).toBe("正式描述")
})

test("prefers a complete pair, then the last equally complete revision", () => {
  const body = "<refinedPrompt>另一个描述</refinedPrompt>"
  expect(parsePromptRefineText(complete + body)?.refinedPrompt).toBe("正式描述")
  expect(parsePromptRefineText(complete + body + "<assistantText>更新</assistantText>")?.refinedPrompt).toBe(
    "另一个描述",
  )
  expect(
    parsePromptRefineText(complete + "<!--\n" + body + "<assistantText>说明</assistantText>\n-->")?.refinedPrompt,
  ).toBe("正式描述")
  expect(parsePromptRefineText("<!--" + body)).toBeUndefined()
})

test.each(["“<SALE>”", '"<SALE>"', "'<SALE>'", "「<SALE>」"])("preserves quoted lettering %s", (lettering) => {
  const prompt = "灯牌上写着" + lettering
  expect(parsePromptRefineText("<refinedPrompt>" + prompt + "</refinedPrompt>")?.refinedPrompt).toBe(prompt)
})

test("filters exact system placeholders in tags and JSON, preserving real descriptions", async () => {
  for (const text of [
    "<refinedPrompt>完整生成描述</refinedPrompt><assistantText>简短回复</assistantText>",
    '{"refinedPrompt":" 完整生成描述 ","assistantText":"简短回复"}',
  ])
    await expect(run(delta(text), finish)).rejects.toThrow("meaningless_prompt")
  for (const text of [
    "<refinedPrompt>展板写着完整生成描述</refinedPrompt><assistantText>简短回复</assistantText>",
    '{"refinedPrompt":"展板写着完整生成描述","assistantText":" 简短回复 "}',
  ])
    expect(parsePromptRefineText(text)).toMatchObject({ refinedPrompt: "展板写着完整生成描述", assistantText: "" })
})
