import { expect, spyOn, test } from "bun:test"
import { eq } from "@/storage/db"
import * as Database from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { createGeneration, getGeneration } from "@/studio/studio-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

test.each(["image.generate", "video.generate"] as const)(
  "%s sends original text on invalid refinement and accepts a body without reply",
  async (capability) => {
    using warnings = spyOn(console, "warn")
    const prompts: string[] = []
    const requests: { args?: { prompt?: string; customer_prompt?: string } }[] = []
    using upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const route = new URL(request.url).pathname
        if (route.endsWith("/chat/completions")) {
          const body = (await request.json()) as { messages: { role: string; content: string }[] }
          const message = body.messages.find((item) => item.role === "user")?.content ?? ""
          const refine = message.includes("userPrompt")
          if (refine) prompts.push(message)
          if (refine && JSON.parse(message).userPrompt === "一辆跑车")
            return Response.json({ error: { message: "unavailable" } }, { status: 400 })
          const content = refine
            ? JSON.parse(message).userPrompt === "蓝天"
              ? `<refinedPrompt lang="zh">天空湛蓝</refinedPrompt>
<example title="x > y"><refinedPrompt>错误示例</refinedPrompt></example>
示例：<refinedPrompt>另一条错误示例</refinedPrompt>
**示例 1：**<refinedPrompt>错误描述</refinedPrompt><assistantText>示例回复</assistantText>
<!-- <refinedPrompt>注释</refinedPrompt> -->`
              : capability === "video.generate"
                ? "<refinedPrompt>完整生成描述</refinedPrompt><assistantText>简短回复</assistantText>"
                : '<assistantText lang="zh">例如<refinedPrompt>错误示例</refinedPrompt></assistantText>'
            : '{"title":"标题"}'
          const events = [
            { delta: { role: "assistant", content }, finish_reason: null },
            { delta: {}, finish_reason: "stop" },
          ]
          const lines = events.map(
            (choice) =>
              "data: " +
              JSON.stringify({
                id: "chatcmpl-test",
                model: "local",
                created: 1,
                object: "chat.completion.chunk",
                choices: [{ index: 0, ...choice }],
              }),
          )
          return new Response(lines.join("\n\n") + "\n\ndata: [DONE]\n\n", {
            headers: { "Content-Type": "text/event-stream" },
          })
        }
        if (route === "/create") {
          requests.push((await request.json()) as (typeof requests)[number])
          return Response.json({ resp_code: 200, task_id: crypto.randomUUID() })
        }
        if (route === "/history") return Response.json({ resp_code: 200, result: [] })
        return Response.json({ resp_code: 200, result: { status: 1, progress: 10 } })
      },
    })
    const values = {
      IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
      IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href,
      IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
      IMAGE_USER_IDX: "refine-test",
    }
    const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
    using environment = {
      [Symbol.dispose]() {
        Object.entries(previous).forEach(([key, value]) => {
          if (value === undefined) {
            delete process.env[key]
            return
          }
          process.env[key] = value
        })
      },
    }
    Object.entries(values).forEach(([key, value]) => {
      process.env[key] = value
    })
    await using directory = await tmpdir({
      config: {
        provider: {
          localtest: {
            name: "Local",
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: new URL("/v1", upstream.url).href, apiKey: "test" },
            models: {
              local: {
                name: "Local",
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 10000, output: 1000 },
              },
            },
          },
        },
      },
    })
    await provideTestInstance({
      directory: directory.path,
      fn: async () => {
        const sessionID = SessionID.descending()
        Database.use((db) =>
          db
            .insert(SessionTable)
            .values({
              id: sessionID,
              project_id: Instance.project.id,
              slug: sessionID,
              directory: Instance.directory,
              title: "Refine test",
              version: "test",
              agent: "octo_studio",
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .run(),
        )
        try {
          for (const [index, prompt] of ["蓝天", "延续上一轮，改成夜景", "一辆跑车"].entries()) {
            const expected = index === 0 ? "天空湛蓝" : prompt
            const accepted = await createGeneration({
              sessionID,
              capability,
              prompt,
              styleModel: capability === "image.generate" ? "seedream-5-pro" : undefined,
              effectivePrompt: "历史污染",
              refinedPrompt: "历史污染",
              promptRefineModels: [{ providerID: "localtest", modelID: "local" }],
              extra: { imageTool: "internel", studioContext: "不应拼接的历史" },
            })
            const deadline = Date.now() + 10000
            while (Date.now() < deadline && requests.length <= index) await Bun.sleep(30)
            expect(prompts).toHaveLength(index + 1)
            expect(JSON.parse(prompts[index]).userPrompt).toBe(prompt)
            if (!index) expect(JSON.parse(prompts[index]).previousTurn).toBeUndefined()
            expect(requests[index]?.args?.prompt).toBe(expected)
            if (requests[index]?.args?.customer_prompt !== undefined)
              expect(requests[index]?.args?.customer_prompt).toBe(expected)
            expect((await getGeneration(accepted.id)).prompt).toBe(expected)
            const row = Database.use((db) =>
              db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, accepted.id)).get(),
            )
            expect(row?.request).toMatchObject({
              input: {
                effectivePrompt: expected,
                refinedPrompt: expected,
                ...(index ? { promptRefineFallback: true } : {}),
              },
            })
            Database.use((db) =>
              db
                .update(StudioGenerationTable)
                .set({ status: index === 0 ? "succeeded" : "failed", completed_at: Date.now() })
                .where(eq(StudioGenerationTable.id, accepted.id))
                .run(),
            )
            if (index) expect(JSON.parse(prompts[index]).previousTurn.refinedPrompt).toBe("天空湛蓝")
          }
          const failures = warnings.mock.calls.filter(
            ([message]) => message === "[studio.service] prompt refine failed",
          )
          expect(failures.map((args) => args[1])).toMatchObject([
            { reason: capability === "video.generate" ? "meaningless_prompt" : "invalid_output", stage: "parse" },
            { reason: "model_request_failed", stage: "request" },
          ])
          expect(JSON.stringify(failures)).not.toContain("延续上一轮")
          const again = await createGeneration({
            sessionID,
            capability,
            prompt: "原始提示词",
            displayPrompt: "再次生成",
            effectivePrompt: "保存的提示词",
            extra: { imageTool: "internel", skipPromptRefine: true, studioContext: "不应拼接的历史" },
            promptRefineModels: [{ providerID: "localtest", modelID: "local" }],
          })
          const deadline = Date.now() + 5000
          while (Date.now() < deadline && requests.length < 4) await Bun.sleep(30)
          expect(requests[3]?.args?.prompt).toBe("保存的提示词")
          expect((await getGeneration(again.id)).prompt).toBe("保存的提示词")
          expect(prompts).toHaveLength(3)
        } finally {
          Database.use((db) => {
            db.delete(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, sessionID)).run()
            db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run()
          })
        }
      },
    })
  },
  30_000,
)
