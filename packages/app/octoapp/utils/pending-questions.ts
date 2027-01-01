import type { QuestionRequest } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"

/**
 * Pending questions live in an event-fed store, and that store can miss one:
 * the `question.asked` event may arrive before the store is ready or be lost
 * on a reconnect, after which the UI only shows the read-only history card
 * while the server still waits for an answer (D8). The server list is the
 * authority, so it is merged over the store's buckets by id.
 */
export function mergePendingQuestions(
  store: Record<string, QuestionRequest[] | undefined>,
  listed: ReadonlyArray<QuestionRequest | undefined>,
) {
  const merged: Record<string, QuestionRequest[] | undefined> = { ...store }
  const bySession = new Map<string, QuestionRequest[]>()
  for (const item of listed) {
    if (!item?.id || !item.sessionID) continue
    const bucket = bySession.get(item.sessionID) ?? []
    bucket.push(item)
    bySession.set(item.sessionID, bucket)
  }
  for (const [sessionID, questions] of bySession) {
    const known = store[sessionID] ?? []
    const ids = new Set(known.map((item) => item.id))
    merged[sessionID] = [...known, ...questions.filter((item) => !ids.has(item.id))].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    )
  }
  return merged
}

/**
 * The store's question buckets with the server's pending list merged in. While
 * `active` is true the list is polled every second (and once right away); ids the user already
 * answered are never brought back by a poll that raced the reply.
 */
export function useReconciledQuestions(input: {
  store: () => Record<string, QuestionRequest[] | undefined>
  sessionID: () => string | undefined
  active: () => boolean
  answered: () => ReadonlySet<string>
  list: () => Promise<ReadonlyArray<QuestionRequest | undefined> | undefined>
}) {
  const [listed, setListed] = createSignal<QuestionRequest[]>([])
  createEffect(() => {
    if (!input.active() || !input.sessionID()) {
      setListed([])
      return
    }
    const poll = () => {
      input
        .list()
        .then((items) =>
          setListed(
            (items ?? []).filter(
              (item): item is QuestionRequest => !!item?.id && !!item.sessionID && !input.answered().has(item.id),
            ),
          ),
        )
        .catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 1000)
    onCleanup(() => clearInterval(timer))
  })
  return createMemo(() => mergePendingQuestions(input.store(), listed()))
}
