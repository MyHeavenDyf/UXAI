import { expect, test } from "bun:test"
import { eq } from "@/storage/db"
import * as Database from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { createGeneration, getGeneration } from "@/studio/studio-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

test.each([
  { name: "ordinary reference image", doodleEdit: false },
  { name: "video reference image", doodleEdit: false, video: true },
  { name: "video first frame", doodleEdit: false, video: true, frame: "firstFrame" },
  { name: "video last frame", doodleEdit: false, video: true, frame: "lastFrame" },
  { name: "doodle edit with coordinates", doodleEdit: true },
])("$name ignores previous conversation context", async ({ doodleEdit, video, frame }) => {
  const requests: { args?: { prompt?: string } }[] = []
  using upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/create") {
        requests.push((await request.json()) as (typeof requests)[number])
        return Response.json({ resp_code: 200, task_id: "doodle-effective-prompt" })
      }
      if (route === "/history") return Response.json({ resp_code: 200, result: [] })
      return Response.json({ resp_code: 200, result: { status: 1, progress: 10 } })
    },
  })
  const values = {
    IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
    IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href,
    IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
    IMAGE_USER_IDX: "doodle-effective-prompt-test",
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
  await using directory = await tmpdir()
  await provideTestInstance({
    directory: directory.path,
    fn: async () => {
      const sessionID = SessionID.descending()
      Database.use((db) =>
        db.insert(SessionTable).values({
          id: sessionID,
          project_id: Instance.project.id,
          slug: sessionID,
          directory: Instance.directory,
          title: "Doodle edit prompt test",
          version: "test",
          agent: "octo_studio",
          time_created: Date.now(),
          time_updated: Date.now(),
        }).run(),
      )
      try {
        const prompt = doodleEdit ? "@主体1这里放一个圆形的扫地机器人" : "把扫地机器人改成白色"
        const effectivePrompt = doodleEdit ? "图1<bbox>500 0 999 500</bbox>这里放一个圆形的扫地机器人" : undefined
        const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
        const accepted = await createGeneration({
          sessionID,
          capability: video ? "video.generate" : "image.generate",
          styleModel: video ? undefined : "seedream-5-pro",
          prompt,
          displayPrompt: prompt,
          detailPrompt: prompt,
          detailTitle: prompt,
          effectivePrompt,
          referenceImages: frame ? [] : [image],
          promptRefineModels: [],
          extra: { ...(frame ? { [frame]: image } : {}), imageTool: "internel", doodleEdit, studioContext: "上一轮是一只猫", resolution: "1K" },
        })
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline && requests.length === 0) await Bun.sleep(25)
        expect(requests).toHaveLength(1)
        expect(requests[0]?.args?.prompt).toBe(effectivePrompt ?? prompt)
        expect((await getGeneration(accepted.id)).prompt).toBe(effectivePrompt ?? prompt)
        expect((await getGeneration(accepted.id)).displayPrompt).toBe(prompt)
        expect((await getGeneration(accepted.id)).detailPrompt).toBe(prompt)
      } finally {
        Database.use((db) => {
          db.delete(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, sessionID)).run()
          db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run()
        })
      }
    },
  })
}, 30_000)
