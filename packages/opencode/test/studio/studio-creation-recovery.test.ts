import { afterAll, beforeAll, expect, test } from "bun:test"
import { emptyBoard, newBoardCard } from "@opencode-ai/core/studio-board"
import { Database, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionID } from "@/session/schema"
import { PartTable, SessionTable } from "@/session/session.sql"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { getBoard, saveBoard, validateBoardSubmission } from "@/studio/studio-board-service"
import {
  cancelGeneration,
  createGeneration,
  getGeneration,
  hasActiveStudioGenerationCreations,
  refreshGeneration,
  startStudioGenerationWorker,
} from "@/studio/studio-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

// Even an interrupted fixture must never fall back to production endpoints.
const endpoints = [
  "IMAGE_CREATE_TASK_URL",
  "IMAGE_QUERY_TASK_BASE_URL",
  "IMAGE_GET_HISTORY_URL",
  "IMAGE_CANCEL_TASK_URL",
]
const originalEndpoints = Object.fromEntries(endpoints.map((key) => [key, process.env[key]]))
beforeAll(() =>
  endpoints.forEach((key) => {
    process.env[key] = "http://127.0.0.1:1/"
  }),
)
afterAll(() =>
  Object.entries(originalEndpoints).forEach(([key, value]) => {
    if (value === undefined) {
      delete process.env[key]
      return
    }
    process.env[key] = value
  }),
)

function row(id: string) {
  const result = Database.use((db) =>
    db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, id)).get(),
  )
  if (!result) throw new Error(`Missing generation ${id}`)
  return result
}

async function fixture(
  mode:
    | "accepted"
    | "rejected"
    | "http-rejected"
    | "unknown"
    | "timeout"
    | "body-timeout"
    | "invalid"
    | "missing"
    | "history"
    | "concurrent-rejected"
    | "dispatch",
  fn: (context: {
    id: string
    input: Parameters<typeof createGeneration>[0]
    calls: { creates: number; queries: number; cancels: number }
    release: () => void
  }) => Promise<void>,
) {
  const calls = { creates: 0, queries: 0, cancels: 0 }
  const blocked = Promise.withResolvers<void>()
  using upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/create") {
        const attempt = ++calls.creates
        if (mode === "timeout" || mode === "dispatch") await blocked.promise
        if (mode === "body-timeout")
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"resp_code":200,'))
                void blocked.promise.then(() => controller.close()).catch(() => undefined)
              },
            }),
          )
        if (mode === "rejected") return Response.json({ resp_code: 5004 })
        if (mode === "concurrent-rejected" && calls.creates > 1) return Response.json({ resp_code: 5004 })
        if (mode === "http-rejected") return Response.json({ error: "invalid" }, { status: 400 })
        if (mode === "unknown") return Response.json({ error: "response lost" }, { status: 503 })
        if (mode === "invalid") return new Response("upstream returned partial JSON")
        if (mode === "missing") return Response.json({ resp_code: 200 })
        return Response.json({ resp_code: 200, task_id: attempt === 1 ? "accepted-task" : `accepted-task-${attempt}` })
      }
      if (route === "/history") {
        if (mode === "history") await blocked.promise
        return Response.json({ resp_code: 200, result: [] })
      }
      if (route === "/cancel") {
        calls.cancels++
        return Response.json({ resp_code: 200, result: true })
      }
      calls.queries++
      return Response.json({ resp_code: 200, result: { status: 1, progress: 20 } })
    },
  })
  const values = {
    IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
    IMAGE_QUERY_TASK_BASE_URL: new URL("/query", upstream.url).href,
    IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
    IMAGE_CANCEL_TASK_URL: new URL("/cancel", upstream.url).href,
    IMAGE_CREATE_TIMEOUT_MS: mode === "timeout" || mode === "body-timeout" ? "100" : "5000",
  }
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  using environment = {
    [Symbol.dispose]() {
      blocked.resolve()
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
        db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: Instance.project.id,
            slug: sessionID,
            directory: Instance.directory,
            title: "Creation recovery",
            version: "test",
            agent: "octo_studio",
            studio_mode: "board",
            time_created: Date.now(),
            time_updated: Date.now(),
          })
          .run(),
      )
      const card = newBoardCard("recovery-card", "image")
      card.draft.prompt = "本地恢复测试"
      saveBoard(sessionID, 0, { ...emptyBoard(), cards: [card] })
      const input = {
        sessionID,
        capability: "image.generate" as const,
        prompt: card.draft.prompt,
        displayPrompt: "再次生成",
        board: {
          cardID: card.id,
          revision: 1,
          submissionID: crypto.randomUUID(),
          snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
        },
      }
      const accepted = await createGeneration(input)
      try {
        if (mode !== "history" && mode !== "dispatch") {
          for (const attempt of Array.from({ length: 300 }, (_, index) => index)) {
            if (!hasActiveStudioGenerationCreations()) break
            if (attempt === 299) throw new Error("Creation did not settle")
            await Bun.sleep(10)
          }
        }
        await fn({ id: accepted.id, input, calls, release: () => blocked.resolve() })
      } finally {
        blocked.resolve()
        for (const attempt of Array.from({ length: 300 }, (_, index) => index)) {
          if (!hasActiveStudioGenerationCreations()) break
          if (attempt === 299) throw new Error("Creation did not finish before disposal")
          await Bun.sleep(10)
        }
      }
    },
  })
}

test.each(["unknown", "timeout", "body-timeout", "invalid", "missing"] as const)(
  "%s create response stays unresolved and never issues a second create",
  async (mode) =>
    fixture(mode, async ({ id, input, calls }) => {
      expect(await getGeneration(id)).toMatchObject({
        status: "abnormal",
        error: expect.stringContaining("受理结果未知"),
      })
      expect((await refreshGeneration(id)).status).toBe("abnormal")
      expect((await createGeneration(input)).id).toBe(id)
      await expect(cancelGeneration(id)).rejects.toThrow("refreshed before cancellation")
      await expect(
        createGeneration({ ...input, board: { ...input.board!, revision: 2, submissionID: crypto.randomUUID() } }),
      ).rejects.toThrow("活动任务")
      const board = getBoard(input.sessionID!)
      const card = newBoardCard("other-card", "image")
      card.draft.prompt = "另一张卡片"
      const saved = saveBoard(input.sessionID!, board.revision, { ...board.document, cards: [...board.document.cards, card] })
      expect(validateBoardSubmission(input.sessionID!, {
        cardID: card.id, submissionID: crypto.randomUUID(), revision: saved.revision,
        snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
      }).card.id).toBe(card.id)
      expect(calls).toEqual({ creates: 1, queries: 0, cancels: 0 })
      const part = Database.use((db) =>
        db
          .select()
          .from(PartTable)
          .where(eq(PartTable.id, row(id).tool_part_id))
          .get(),
      )
      expect(part?.data).toMatchObject({ state: { status: "error", metadata: { studio: { status: "abnormal" } } } })
    }),
)

test("canvas cards create provider tasks concurrently and cancel independently", async () =>
  fixture("dispatch", async ({ id, input, calls, release }) => {
    const board = getBoard(input.sessionID!)
    const card = newBoardCard("concurrent-card", "image")
    card.draft.prompt = "第二个并行任务"
    const saved = saveBoard(input.sessionID!, board.revision, { ...board.document, cards: [...board.document.cards, card] })
    await expect(createGeneration({ ...input, board: { ...input.board!, revision: saved.revision, submissionID: crypto.randomUUID() } })).rejects.toThrow("活动任务")
    const request = { ...input, prompt: card.draft.prompt, board: {
      cardID: card.id, revision: saved.revision, submissionID: crypto.randomUUID(),
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
    } }
    const second = await createGeneration(request)
    for (const attempt of Array.from({ length: 300 }, (_, index) => index)) {
      if (calls.creates === 2) break
      if (attempt === 299) throw new Error("Provider creates did not overlap")
      await Bun.sleep(10)
    }
    expect((await getGeneration(id)).status).toBe("creating")
    expect((await getGeneration(second.id)).status).toBe("creating")
    expect((await createGeneration(request)).id).toBe(second.id)
    expect(calls.creates).toBe(2)
    release()
    for (const attempt of Array.from({ length: 300 }, (_, index) => index)) {
      if (!hasActiveStudioGenerationCreations()) break
      if (attempt === 299) throw new Error("Concurrent creation did not settle")
      await Bun.sleep(10)
    }
    expect((await getGeneration(id)).taskId).toBe("accepted-task")
    expect((await getGeneration(second.id)).taskId).toBe("accepted-task-2")
    expect((await cancelGeneration(id)).rawStatus).toBe("4")
    expect((await getGeneration(second.id)).status).toBe("running")
    expect(calls.cancels).toBe(1)
  }),
)

test("a provider concurrency rejection persists only on the second canvas card", async () =>
  fixture("concurrent-rejected", async ({ id, input, calls }) => {
    expect((await getGeneration(id)).status).toBe("running")
    const board = getBoard(input.sessionID!)
    const card = newBoardCard("rejected-card", "image")
    card.draft.prompt = "并行创建被拒绝"
    const saved = saveBoard(input.sessionID!, board.revision, { ...board.document, cards: [...board.document.cards, card] })
    const request = { ...input, prompt: card.draft.prompt, board: {
      cardID: card.id, revision: saved.revision, submissionID: crypto.randomUUID(),
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
    } }
    const accepted = await createGeneration(request)
    for (const attempt of Array.from({ length: 300 }, (_, index) => index)) {
      if (!hasActiveStudioGenerationCreations()) break
      if (attempt === 299) throw new Error("Concurrent creation did not settle")
      await Bun.sleep(10)
    }
    expect(await getGeneration(accepted.id)).toMatchObject({ status: "create_failed", error: "最多支持同时进行3个生成任务" })
    expect(row(accepted.id).error).toBe("最多支持同时进行3个生成任务")
    expect((await getGeneration(id)).status).toBe("running")
    expect((await createGeneration(request)).id).toBe(accepted.id)
    expect(calls.creates).toBe(2)
    expect(getBoard(input.sessionID!).document.cards.map((item) => item.currentGenerationID)).toEqual([id, accepted.id])
  }),
)

test.each(["rejected", "http-rejected"] as const)("%s permits a fresh submission", async (mode) =>
  fixture(mode, async ({ id, input, calls }) => {
    expect((await getGeneration(id)).status).toBe("create_failed")
    expect(
      validateBoardSubmission(input.sessionID!, { ...input.board, revision: 2, submissionID: crypto.randomUUID() }).card
        .id,
    ).toBe("recovery-card")
    expect((await createGeneration(input)).id).toBe(id)
    expect(calls.creates).toBe(1)
  }),
)

test.each(["preparing", "dispatching", "legacy", "accepted", "task-snapshot"] as const)(
  "expired %s creation is recovered without replaying the provider request",
  async (phase) =>
    fixture("accepted", async ({ id, input, calls }) => {
      const before = row(id)
      const request =
        phase === "accepted" || phase === "task-snapshot"
          ? before.request
          : {
              input: before.request.input,
              ...(phase === "legacy" ? {} : { creation: { phase } }),
            }
      Database.use((db) =>
        db
          .update(StudioGenerationTable)
          .set({
            status: "creating",
            provider_task_id: phase === "accepted" ? before.provider_task_id : null,
            request,
            next_poll_at: phase === "legacy" ? Number.MAX_SAFE_INTEGER : Date.now() - 1,
            time_updated: Date.now() - 600_000,
          })
          .where(eq(StudioGenerationTable.id, id))
          .run(),
      )
      const recovered = await refreshGeneration(id)
      expect(recovered.status).toBe(
        phase === "accepted" || phase === "task-snapshot"
          ? "running"
          : phase === "preparing"
            ? "create_failed"
            : "abnormal",
      )
      if (phase === "preparing") expect(recovered.error).toContain("尚未提交到上游")
      if (phase === "accepted" || phase === "task-snapshot") expect(recovered.taskId).toBe("accepted-task")
      if (phase === "dispatching" || phase === "legacy") expect(recovered.error).toContain("受理结果未知")
      expect((await createGeneration(input)).id).toBe(id)
      expect(getBoard(input.sessionID!).document.cards[0].taskLinks).toHaveLength(1)
      expect(calls.creates).toBe(1)
    }),
)

test("worker recovers orphaned creations and does not touch a live lease", async () =>
  fixture("accepted", async ({ id }) => {
    const before = row(id)
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({
          status: "creating",
          provider_task_id: null,
          request: { input: before.request.input, creation: { phase: "preparing" } },
          next_poll_at: Date.now() + 60_000,
        })
        .where(eq(StudioGenerationTable.id, id))
        .run(),
    )
    expect((await getGeneration(id)).status).toBe("creating")
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({ next_poll_at: Date.now() - 1 })
        .where(eq(StudioGenerationTable.id, id))
        .run(),
    )
    startStudioGenerationWorker()
    for (const attempt of Array.from({ length: 150 }, (_, index) => index)) {
      if (row(id).status !== "creating") break
      if (attempt === 149) throw new Error("Worker did not recover the orphan")
      await Bun.sleep(10)
    }
    expect(row(id).status).toBe("create_failed")
  }))

test("accepted task is durable before history enrichment completes", async () =>
  fixture("history", async ({ id, calls, release }) => {
    for (const attempt of Array.from({ length: 100 }, (_, index) => index)) {
      if (row(id).provider_task_id) break
      if (attempt === 99) throw new Error("Accepted task was not persisted")
      await Bun.sleep(10)
    }
    expect(row(id)).toMatchObject({
      status: "creating",
      provider_task_id: "accepted-task",
      request: { task: { taskId: "accepted-task" } },
    })
    expect(hasActiveStudioGenerationCreations()).toBe(true)
    expect(calls.creates).toBe(1)
    release()
  }))

test("in-flight dispatch cannot be cancelled into a retryable failure or recovered as an orphan", async () =>
  fixture("dispatch", async ({ id, calls, release }) => {
    for (const attempt of Array.from({ length: 100 }, (_, index) => index)) {
      if (calls.creates) break
      if (attempt === 99) throw new Error("Provider request was not dispatched")
      await Bun.sleep(10)
    }
    await expect(cancelGeneration(id)).rejects.toThrow("暂不能取消或重新提交")
    Database.use((db) =>
      db
        .update(StudioGenerationTable)
        .set({ next_poll_at: Date.now() - 1 })
        .where(eq(StudioGenerationTable.id, id))
        .run(),
    )
    expect((await refreshGeneration(id)).status).toBe("creating")
    expect(calls).toEqual({ creates: 1, queries: 0, cancels: 0 })
    release()
  }))
