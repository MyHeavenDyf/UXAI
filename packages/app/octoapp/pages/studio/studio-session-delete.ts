import type { OpencodeClient, Session } from "@opencode-ai/sdk/v2/client"
import { pickNextSession } from "@/utils/session-delete"

/** Shared by Studio's sidebar and conversation header; boards never change the current page. */
export async function navigateAfterStudioSessionDelete(input: {
  session: Session
  client: Pick<OpencodeClient, "experimental">
  activeID: () => string | undefined
  deleted: (id: string) => boolean
  fallback: () => Session[]
  onError: (error: unknown) => void
  openSession: (session: Session) => void
  openEmpty: () => void
}) {
  if (input.session.agent !== "octo_studio" || input.session.studio_mode === "board") return
  if (input.activeID() !== input.session.id) return

  async function load(cursor?: string): Promise<Session[]> {
    const result = await input.client.experimental.session.list(
      {
        directory: input.session.directory,
        agent: "octo_studio",
        studio_mode: "conversation",
        roots: true,
        order: "sort_order",
        limit: 100,
        cursor,
      },
      { throwOnError: true },
    )
    const next = result.response.headers.get("x-next-cursor")
    return [...(result.data ?? []), ...(next ? await load(next) : [])]
  }

  const sessions = await load().catch((error: unknown) => {
    input.onError(error)
    return input.fallback()
  })
  if (input.activeID() !== input.session.id) return
  const next = pickNextSession(
    [
      ...sessions.filter(
        (session) =>
          session.id !== input.session.id &&
          session.agent === "octo_studio" &&
          session.studio_mode !== "board" &&
          session.directory === input.session.directory &&
          !session.parentID &&
          !session.time.archived &&
          !input.deleted(session.id),
      ),
      input.session,
    ].sort(
      (a, b) =>
        Number(a.sort_order) - Number(b.sort_order) || b.time.updated - a.time.updated || b.id.localeCompare(a.id),
    ),
    input.session.id,
  )
  if (next) {
    input.openSession(next)
    return
  }
  input.openEmpty()
}
