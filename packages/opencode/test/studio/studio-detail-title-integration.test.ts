import { configureModelsApi } from "@/plugin/model-headers"
import { expect, test } from "bun:test"
import { eq } from "@/storage/db"
import * as Database from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { createGeneration, getGeneration } from "@/studio/studio-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

test.each(["image.generate", "video.generate"] as const)(
  "%s uses the dedicated model, retries and falls back once without changing the media request",
  async (capability) => {
    const requests: { args?: { prompt?: string } }[] = []
    const calls: string[] = []
    const gate = Promise.withResolvers<void>()
    const slow = Promise.withResolvers<void>()
    const late = Promise.withResolvers<void>()
    using upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        const route = url.pathname
        if (route === "/models")
          return Response.json({
            gateway: {
              id: "gateway",
              name: "Gateway",
              api: url.origin + "/v1",
              npm: "@ai-sdk/openai-compatible",
              title_model: ["missing", "hidden", "dedicated"],
              models: {
                hidden: { name: "Hidden" },
                dedicated: { name: "Dedicated" },
                "gpt-5-nano": { name: "Small" },
                regular: { name: "Regular" },
              },
            },
          })
        if (route.endsWith("/chat/completions")) {
          const body = (await request.json()) as { model: string; messages: { role: string; content: string }[] }
          calls.push(body.model)
          if (body.model === "dedicated" && calls.length <= 2) {
            return Response.json(
              { error: { message: "temporary" } },
              { status: 503, headers: { "retry-after-ms": "30" } },
            )
          }
          const message = body.messages.find((m) => m.role === "user")?.content ?? ""
          if (message.includes("超时") && body.model === "dedicated") await slow.promise
          if (message.includes("第二轮")) await gate.promise
          if (message.includes("改名前")) await late.promise
          const content = message.includes("第二轮") ? "白猫" : message.includes("改名前") ? "改名前结果" : "窗台橘猫"
          const events = [
            { delta: { role: "assistant", content }, finish_reason: null },
            { delta: {}, finish_reason: "stop" },
          ]
          const lines = events.map(
            (choice) =>
              "data: " +
              JSON.stringify({
                id: "chatcmpl-test",
                model: body.model,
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
      IMAGE_USER_IDX: "title-test",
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
    configureModelsApi({ url: new URL("/models", upstream.url).href })
    using restore = {
      [Symbol.dispose]() {
        gate.resolve()
        late.resolve()
        slow.resolve()
        configureModelsApi({ source: "local" })
      },
    }
    await using directory = await tmpdir()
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
              title: "临时标题",
              model: { providerID: "gateway", id: "regular" },
              version: "test",
              agent: "octo_studio",
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .run(),
        )
        const sessionTitle = () =>
          Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()?.title)
        const generate = (prompt: string, first: boolean) =>
          createGeneration({
            sessionID,
            capability,
            prompt,
            detailTitle: "临时标题",
            initialSessionTitle: "临时标题",
            shouldSetSessionTitle: first,
            promptRefineModels: ["regular", "gpt-5-nano", "dedicated"].map((modelID) => ({
              providerID: "gateway",
              modelID,
            })),
            extra: { imageTool: "internel", skipPromptRefine: true },
          })
        const waitFor = async (check: () => Promise<boolean>) => {
          const deadline = Date.now() + 12000
          while (Date.now() < deadline) {
            if (await check()) return
            await Bun.sleep(30)
          }
          throw new Error("Title not ready: " + JSON.stringify(calls))
        }
        try {
          const first = await generate("第一轮橘猫", true)
          await waitFor(async () => (await getGeneration(first.id)).detailTitle === "窗台橘猫")
          expect(calls).toEqual(["dedicated", "dedicated", "gpt-5-nano"])
          expect(sessionTitle()).toBe("窗台橘猫")
          expect(requests.map((item) => item.args?.prompt)).toEqual(["第一轮橘猫"])
          const next = await generate("第二轮白猫", false)
          await waitFor(async () => calls.length === 4)
          expect(requests).toHaveLength(2)
          expect((await getGeneration(next.id)).detailTitle).toBe("临时标题")
          Database.use((db) =>
            db
              .update(StudioGenerationTable)
              .set({ status: "succeeded", completed_at: Date.now() })
              .where(eq(StudioGenerationTable.id, first.id))
              .run(),
          )
          const third = await generate("第三轮", false)
          await waitFor(async () => (await getGeneration(third.id)).detailTitle === "窗台橘猫")
          expect((await getGeneration(next.id)).detailTitle).toBe("临时标题")
          gate.resolve()
          await waitFor(async () => (await getGeneration(next.id)).detailTitle === "白猫")
          expect(sessionTitle()).toBe("窗台橘猫")
          expect(calls.at(-1)).toBe("dedicated")
          expect(requests).toHaveLength(3)
          expect((await getGeneration(third.id)).detailTitle).toBe("窗台橘猫")

          Database.use((db) =>
            db.update(SessionTable).set({ title: "临时标题" }).where(eq(SessionTable.id, sessionID)).run(),
          )
          const renamed = await generate("改名前的创作", true)
          await waitFor(async () => calls.length === 6)
          Database.use((db) =>
            db.update(SessionTable).set({ title: "用户手动改名" }).where(eq(SessionTable.id, sessionID)).run(),
          )
          late.resolve()
          await waitFor(async () => (await getGeneration(renamed.id)).detailTitle === "改名前结果")
          expect(sessionTitle()).toBe("用户手动改名")
          expect(requests).toHaveLength(4)
          if (capability === "image.generate") {
            Database.use((db) =>
              db
                .update(StudioGenerationTable)
                .set({ status: "succeeded", completed_at: Date.now() })
                .where(eq(StudioGenerationTable.session_id, sessionID))
                .run(),
            )
            const timed = await generate("超时标题", false)
            await waitFor(async () => (await getGeneration(timed.id)).detailTitle === "窗台橘猫")
            expect(calls.slice(6)).toEqual(["dedicated", "gpt-5-nano"])
            slow.resolve()
            expect(requests).toHaveLength(5)
          }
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
