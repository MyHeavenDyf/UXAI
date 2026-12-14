// Runs only in isolated test children, never in the user's application process.
import { emptyBoard, newBoardCard } from "@opencode-ai/core/studio-board"
import { Database, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionID } from "@/session/schema"
import { SessionTable } from "@/session/session.sql"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { createGeneration, getGeneration, startStudioGenerationWorker } from "@/studio/studio-service"
import { getBoard, saveBoard } from "@/studio/studio-board-service"
import { initProjectors } from "@/server/projectors"
import { provideTestInstance } from "./fixture"

const action = process.argv[2]
const phase = process.argv[3]
const directory = process.argv[4]
if (!directory || !process.env.OPENCODE_DB?.startsWith(directory)) throw new Error("An isolated database is required")
const ready = `${directory}/ready.json`
initProjectors()

await provideTestInstance({
  directory,
  fn: async () => {
    if (action === "create") {
      const sessionID = SessionID.descending()
      Database.use((db) =>
        db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: Instance.project.id,
            slug: sessionID,
            directory,
            title: "Isolated restart test",
            version: "test",
            agent: "octo_studio",
            studio_mode: "board",
            time_created: Date.now(),
            time_updated: Date.now(),
          })
          .run(),
      )
      const card = newBoardCard("restart-card", "image")
      card.draft.prompt = "Local restart test"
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
      for (const attempt of Array.from({ length: 400 }, (_, index) => index)) {
        const row = Database.use((db) =>
          db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, accepted.id)).get(),
        )
        const creation = row?.request.creation as { phase?: string } | undefined
        if (phase === "accepted" ? !!row?.provider_task_id : creation?.phase === "dispatching") break
        if (attempt === 399) throw new Error("The test creation did not reach its interruption point")
        await Bun.sleep(25)
      }
      // Accelerate the 45-second persisted lease; recovery still runs in a new OS process.
      Database.use((db) =>
        db
          .update(StudioGenerationTable)
          .set({ next_poll_at: Date.now() - 1 })
          .where(eq(StudioGenerationTable.id, accepted.id))
          .run(),
      )
      await Bun.write(ready, JSON.stringify({ id: accepted.id, input }))
      await new Promise(() => {})
      return
    }
    const context = (await Bun.file(ready).json()) as { id: string; input: Parameters<typeof createGeneration>[0] }
    startStudioGenerationWorker()
    for (const attempt of Array.from({ length: 400 }, (_, index) => index)) {
      const result = await getGeneration(context.id)
      if (phase === "accepted" ? result.status === "running" && result.progress === 20 : result.status === "abnormal")
        break
      if (attempt === 399) throw new Error(`Restart recovery stalled at ${result.status}`)
      await Bun.sleep(25)
    }
    const replay = await createGeneration(context.input)
    await Bun.write(
      `${directory}/recovered.json`,
      JSON.stringify({
        generation: await getGeneration(context.id),
        replayID: replay.id,
        links: getBoard(context.input.sessionID!).document.cards[0].taskLinks,
      }),
    )
  },
})
Database.close()
process.exit(0)
