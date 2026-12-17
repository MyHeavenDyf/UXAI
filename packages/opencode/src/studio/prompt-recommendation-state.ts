import { and, eq, inArray, Database } from "@/storage/db"
import type { MessageV2 } from "@/session/message-v2"
import { PartTable, SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { StudioGenerationTable } from "./studio-generation.sql"
import { resultSchema, RecommendationError } from "./prompt-recommendation-schema"
import { Context, Effect, Layer, ScopedCache } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { makeRuntime } from "@/effect/run-service"

class Submissions extends Context.Service<
  Submissions,
  {
    get: () => Effect.Effect<{ sessions: Set<string>; cards: Map<string, Set<string>>; closing: boolean }>
    active: () => Effect.Effect<boolean>
  }
>()("StudioSubmissions") {}
const layer = Layer.effect(
  Submissions,
  Effect.gen(function* () {
    const state = yield* InstanceState.make(() =>
      Effect.gen(function* () {
        const current = { sessions: new Set<string>(), cards: new Map<string, Set<string>>(), closing: false }
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            current.closing = true
          }),
        )
        return current
      }),
    )
    return Submissions.of({
      get: () => InstanceState.get(state),
      active: () => Effect.map(ScopedCache.values(state.cache), (items) => items.some((item) => item.sessions.size > 0)),
    })
  }),
)
const runtime = makeRuntime(Submissions, layer)
export const studioSubmissionState = () => runtime.runPromise((service) => service.get())
export const hasActiveStudioSubmissions = () => runtime.runPromise((service) => service.active())

export async function isStudioSessionGenerating(sessionID: string) {
  if ((await studioSubmissionState()).sessions.has(sessionID)) return true
  return !!Database.use((db) =>
    db
      .select({ id: StudioGenerationTable.id })
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioGenerationTable.status, ["creating", "queued", "running"]),
        ),
      )
      .get(),
  )
}

export async function withStudioSubmission<A>(sessionID: string, work: () => Promise<A>, cardID?: string) {
  const state = await studioSubmissionState()
  // A card scope is honored only for persisted canvas sessions. Conversations retain session-level exclusion.
  const card =
    cardID && Database.use((db) =>
      db.select({ mode: SessionTable.studio_mode })
        .from(SessionTable)
        .where(eq(SessionTable.id, SessionID.make(sessionID)))
        .get(),
    )?.mode === "board"
      ? cardID
      : undefined
  if (
    state.closing ||
    (state.sessions.has(sessionID) && (!card || !state.cards.has(sessionID))) ||
    (card && state.cards.get(sessionID)?.has(card))
  )
    throw new RecommendationError("SESSION_BUSY", 409)
  if (card) {
    const cards = state.cards.get(sessionID) ?? new Set<string>()
    cards.add(card)
    state.cards.set(sessionID, cards)
  }
  state.sessions.add(sessionID)
  try {
    return await work()
  } finally {
    if (card) {
      state.cards.get(sessionID)?.delete(card)
      if (!state.cards.get(sessionID)?.size) state.cards.delete(sessionID)
    }
    if (!state.cards.has(sessionID)) state.sessions.delete(sessionID)
  }
}

export function assertCanGenerate(sessionID: string) {
  const busy = Database.use((db) =>
    db
      .select()
      .from(PartTable)
      .where(eq(PartTable.session_id, SessionID.make(sessionID)))
      .all(),
  ).some((row) => {
    const part = row.data as Omit<MessageV2.TextPart, "id" | "messageID" | "sessionID">
    if (part.type !== "text") return false
    const result = resultSchema.safeParse(part.metadata?.studioPromptExpansion)
    return result.success && (result.data.status === "running" || result.data.status === "cancelling")
  })
  if (busy) throw new RecommendationError("SESSION_BUSY", 409)
}

export function assertNoGeneration(sessionID: string) {
  const busy = Database.use((db) =>
    db
      .select({ id: StudioGenerationTable.id })
      .from(StudioGenerationTable)
      .where(
        and(
          eq(StudioGenerationTable.session_id, SessionID.make(sessionID)),
          inArray(StudioGenerationTable.status, ["creating", "queued", "running", "abnormal"]),
        ),
      )
      .get(),
  )
  if (busy) throw new RecommendationError("SESSION_BUSY", 409)
}
