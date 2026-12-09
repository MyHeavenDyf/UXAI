import { expect, spyOn, test } from "bun:test"
import { emptyBoard, newBoardCard } from "@opencode-ai/core/studio-board"
import { Database } from "@/storage/db"
import { Instance } from "@/project/instance"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { SessionTable } from "@/session/session.sql"
import { StudioBoardTable } from "@/studio/studio-board.sql"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { boardCovers, getBoard, saveBoard } from "@/studio/studio-board-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

const observations: object[] = []

function fixture(count: number) {
  const sessionID = SessionID.descending()
  const generationID = crypto.randomUUID()
  Database.use((db) => {
    db.insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Instance.project.id,
        slug: sessionID,
        directory: Instance.directory,
        title: "Isolated performance board",
        version: "test",
        agent: "octo_studio",
        studio_mode: "board",
        time_created: 1,
        time_updated: 1,
      })
      .run()
    db.insert(StudioGenerationTable)
      .values({
        id: generationID,
        session_id: sessionID,
        directory: Instance.directory,
        assistant_message_id: MessageID.ascending(),
        tool_part_id: PartID.ascending(),
        provider: "internel",
        capability: "image.generate",
        status: "succeeded",
        request: {},
        result: {
          images: [
            { id: "photo", url: "https://example.test/image.png", kind: "image" },
            { id: "clip", url: "https://example.test/video.mp4", kind: "video" },
          ],
        },
        next_poll_at: Number.MAX_SAFE_INTEGER,
        completed_at: 1,
        time_created: 1,
        time_updated: 1,
      })
      .run()
  })
  const cards = Array.from({ length: count }, (_, index) => {
    const card = newBoardCard(`node-${index}`, index % 5 === 1 ? "video" : "image", {
      x: (index % 10) * 300,
      y: Math.floor(index / 10) * 240,
    })
    if (index % 5 === 4) return card
    card.mediaSource = {
      sourceID: "original",
      generationID,
      mediaID: card.kind === "image" ? "photo" : "clip",
      title: "Existing result",
      image: `https://example.test/${card.kind === "image" ? "image.png" : "video.mp4"}`,
      role: "reference",
    }
    return card
  })
  const document = {
    ...emptyBoard(),
    cards,
    draftEdges: cards.flatMap((card, index) =>
      index % 5 === 4
        ? [{ id: `edge-${index}`, sourceID: cards[index - 1].id, targetID: card.id, role: "reference" as const }]
        : [],
    ),
    groups: Array.from({ length: Math.floor(count / 10) }, (_, index) => ({
      id: `group-${index}`,
      title: "Group",
      cardIDs: cards.slice(index * 10, index * 10 + 10).map((card) => card.id),
    })),
  }
  Database.use((db) =>
    db
      .insert(StudioBoardTable)
      .values({
        session_id: sessionID,
        directory: Instance.directory,
        revision: 1,
        document,
        updated_at: 1,
      })
      .run(),
  )
  return { sessionID, document }
}

async function report(name: string, samples: number[], extra: object) {
  const sorted = samples.toSorted((a, b) => a - b)
  const result = {
    name,
    samples: samples.length,
    p50Ms: sorted[Math.floor(sorted.length * 0.5)],
    p95Ms: sorted[Math.floor(sorted.length * 0.95)],
    maxMs: sorted.at(-1),
    ...extra,
  }
  observations.push(result)
  console.log("[studio-performance]", JSON.stringify(result))
  await Bun.write(
    ".artifacts/studio-canvas/backend-performance.json",
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        runtime: Bun.version,
        platform: process.platform,
        source: "working-tree",
        acceptance: "observational; no hardware-independent time threshold",
        observations,
      },
      null,
      2,
    ),
  )
}

test("50 complex board covers use two batched SELECTs and preserve every preview", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const ids = Array.from({ length: 50 }, () => fixture(100).sessionID)
      const samples: number[] = []
      for (const iteration of Array.from({ length: 6 }, (_, index) => index)) {
        using queries = spyOn(Database.Client().$client, "prepare")
        const start = performance.now()
        const covers = boardCovers(ids)
        const duration = performance.now() - start
        expect(Object.keys(covers)).toHaveLength(50)
        expect(Object.values(covers).every((cover) => cover.media?.url && cover.revision === 1)).toBe(true)
        expect(queries.mock.calls.filter(([query]) => /^select/i.test(query)).length).toBe(2)
        if (iteration) samples.push(duration)
      }
      await report("50 covers / 100 mixed nodes per board", samples, {
        boards: 50,
        nodesPerBoard: 100,
        selectQueries: 2,
      })
    },
  })
}, 30_000)

test("500 mixed nodes save with one generation read and retain edges groups and revisions", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const value = fixture(500)
      const samples: number[] = []
      for (const iteration of Array.from({ length: 6 }, (_, index) => index)) {
        using queries = spyOn(Database.Client().$client, "prepare")
        const start = performance.now()
        const saved = saveBoard(value.sessionID, iteration + 1, value.document)
        const duration = performance.now() - start
        expect(saved.revision).toBe(iteration + 2)
        expect(saved.document.cards).toHaveLength(500)
        expect(saved.document.draftEdges).toHaveLength(100)
        expect(saved.document.groups).toHaveLength(50)
        expect(queries.mock.calls.filter(([query]) => /from ["`]studio_generation["`]/i.test(query))).toHaveLength(1)
        if (iteration) samples.push(duration)
      }
      expect(getBoard(value.sessionID).document).toEqual({ ...value.document, restoreRequests: [] })
      await report("500-node save", samples, { nodes: 500, edges: 100, groups: 50, generationReadsPerSave: 1 })
    },
  })
}, 30_000)
