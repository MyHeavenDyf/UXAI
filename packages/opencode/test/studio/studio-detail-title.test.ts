import { expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import type { LLM } from "@/session/llm"
import { parseStudioDetailTitle, readStudioDetailTitleStream, runTitleStages } from "@/studio/studio-detail-title"
import { studioDetailTitleText } from "@/studio/studio-service"

test.each([
  ["雨后白鹭", "雨后白鹭"],
  ["<think>inner</think>\n**标题：雨后白鹭**", "雨后白鹭"],
  ["<thinking>inner</thinking>\n“AI 城市”", "AI 城市"],
  ["```thinking\ninner\n```\n夜色", "夜色"],
  ['```json\n{"title":"旧格式"}\n```', "旧格式"],
  [JSON.stringify({ title: "一二三四五六七八九十12345🌙" + "夜".repeat(20) }), "一二三四五六七八九十12345🌙"],
])("parses %s", (text, expected) => expect(parseStudioDetailTitle(text)?.title).toBe(expected))

test.each([
  "",
  "...",
  "null",
  "以下是我的分析",
  "简短标题",
  "<thinking>unfinished",
  "<think>hidden</think>",
  '{"title":null}',
  '{"title":"broken"',
  '[{"title":"bad"}]',
  '{"nested":{"title":"bad"}}',
  '{"title":"bad"} trailing',
])("rejects invalid output %s", (text) => expect(parseStudioDetailTitle(text)).toBeUndefined())

test("doodle titles use readable text and never expose coordinates", () => {
  const prompt = "图1<bbox>1 2 3 4</bbox>换成白色"
  const refined = { refinedPrompt: prompt, effectivePrompt: prompt }
  const input = { prompt, extra: { doodleEdit: true } }
  expect(studioDetailTitleText({ ...input, detailPrompt: "猫变白" }, refined)).toBe("猫变白")
  expect(studioDetailTitleText(input, refined)).toBe("换成白色")
  expect(studioDetailTitleText({ prompt: "换成白色" }, { ...refined, refinedPrompt: "窗台上的白猫" })).toBe(
    "窗台上的白猫",
  )
})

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
const run = (...events: LLM.Event[]) => Effect.runPromise(readStudioDetailTitleStream(Stream.fromIterable(events)))
const delta = (text: string): LLM.Event => ({ type: "text-delta", id: "text", text })

test("accepts only completed streams and never returns a partial title after a late error", async () => {
  const body = delta('{"title":"白鹭"}')
  expect((await run(body, finish))?.title).toBe("白鹭")
  expect(await run(body)).toBeUndefined()
  expect(await run(body, { ...finish, finishReason: "length" })).toBeUndefined()
  await expect(run(body, { type: "error", error: new Error("late") })).rejects.toThrow()
})

test("dedicated timeout aborts only that stage and the general stage has a fresh signal", async () => {
  const attempts: boolean[] = []
  const title = await runTitleStages(
    new AbortController().signal,
    true,
    async (dedicated, signal) => {
      attempts.push(dedicated)
      if (!dedicated) return signal.aborted ? "bad" : "fallback"
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
      return "late"
    },
    { total: 500, dedicated: 10 },
  )
  expect(title).toBe("fallback")
  expect(attempts).toEqual([true, false])
})

test("no dedicated stage gives Studio the entire budget; invalid output never retries", async () => {
  const signal = new AbortController().signal
  const attempts: boolean[] = []
  expect(
    await runTitleStages(
      signal,
      false,
      async (first) => {
        attempts.push(first)
        await Bun.sleep(25)
        return "ok"
      },
      { total: 500, dedicated: 5 },
    ),
  ).toBe("ok")
  expect(
    await runTitleStages(signal, true, async (first) => {
      attempts.push(first)
      return undefined
    }),
  ).toBeUndefined()
  expect(attempts).toEqual([false, true])
})

test("cancel and total timeout prevent fallback and late results", async () => {
  const controller = new AbortController()
  const calls: boolean[] = []
  expect(
    await runTitleStages(controller.signal, true, async (first) => {
      calls.push(first)
      controller.abort()
      throw new Error("cancelled")
    }),
  ).toBeUndefined()
  expect(
    await runTitleStages(
      new AbortController().signal,
      true,
      async (first) => {
        calls.push(first)
        if (first) throw new Error("unavailable")
        await Bun.sleep(35)
        return "late"
      },
      { total: 10, dedicated: 5 },
    ),
  ).toBeUndefined()
  expect(calls).toEqual([true, true, false])
})
