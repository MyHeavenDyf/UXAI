import type { Message, Part, Session, SessionStatus } from "@opencode-ai/sdk/v2/client"
import { Binary } from "@opencode-ai/core/util/binary"
import { batch, createEffect, createMemo, on, onCleanup, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { SKIP_PART_TYPES } from "./studio-shared"
import { isExpansionPreview, isExpansionReasoning, mergePromptPart, promptMetadata } from "./studio-prompt-state"

export type DataStore = {
  session: Session[]
  session_status: { [sessionID: string]: SessionStatus }
  message: { [sessionID: string]: Message[] }
  part: { [messageID: string]: Part[] }
}

export type StudioSessionLoadReason = "visit" | "sync" | "recommendation" | "mutation" | "retry"
export type StudioSessionLoadState = {
  sessionID?: string
  phase: "idle" | "loading" | "ready" | "error"
  visibleLoading: boolean
  errorKind?: "request" | "not-found" | "invalid-session"
}

export class StudioSnapshotCancelled extends Error {
  constructor() {
    super("Studio snapshot read superseded")
    this.name = "StudioSnapshotCancelled"
  }
}

export const isStudioSnapshotCancelled = (error: unknown) => error instanceof StudioSnapshotCancelled

class InvalidStudioSession extends Error {}

export function createStudioSessionData(input: {
  sessionID: () => string | undefined
  scope: () => string
  globalSDK: ReturnType<typeof import("@/context/global-sdk").useGlobalSDK>
}) {
  const [dataStore, setDataStore] = createStore<DataStore>({
    session: [],
    session_status: {},
    message: {},
    part: {},
  })
  const [snapshot, setSnapshot] = createStore<{ sessionID?: string; loadedSessionID?: string }>({})
  const [loadState, setLoadState] = createStore<StudioSessionLoadState>({ phase: "idle", visibleLoading: false })
  type LoadTask = {
    scope: string
    sessionID: string
    visit: number
    epoch: number
    controller: AbortController
    promise?: Promise<void>
    timer?: ReturnType<typeof setTimeout>
  }
  let active: LoadTask | undefined
  let visit = 0
  let epoch = 0
  let disposed = false
  let currentScope: string | undefined
  let currentSession: string | undefined
  const removedMessages = new Set<string>()
  const removedParts = new Set<string>()
  const removedSessions = new Set<string>()

  const canCommit = (task: LoadTask) =>
    !disposed &&
    active === task &&
    !task.controller.signal.aborted &&
    task.scope === input.scope() &&
    task.visit === visit &&
    task.epoch === epoch &&
    task.sessionID === input.sessionID() &&
    !removedSessions.has(task.sessionID)

  function cancelActive() {
    const task = active
    active = undefined
    if (!task) return
    clearTimeout(task.timer)
    task.controller.abort()
  }

  function updateVisit() {
    const scope = input.scope()
    const sessionID = input.sessionID()
    if (currentScope === scope && currentSession === sessionID) return
    const changedScope = currentScope !== undefined && currentScope !== scope
    currentScope = scope
    currentSession = sessionID
    visit++
    cancelActive()
    batch(() => {
      setSnapshot(reconcile({}))
      setDataStore("session", [])
      setLoadState(reconcile({ sessionID, phase: "idle", visibleLoading: false }))
      if (changedScope || !sessionID) {
        setDataStore("message", reconcile({}))
        setDataStore("part", reconcile({}))
      }
      if (changedScope) {
        setDataStore("session_status", reconcile({}))
        removedMessages.clear()
        removedParts.clear()
        removedSessions.clear()
      }
    })
  }

  async function readFullSnapshot(task: LoadTask) {
    const client = input.globalSDK.client
    const siblings = new AbortController()
    const options = { signal: AbortSignal.any([task.controller.signal, siblings.signal]), throwOnError: true as const }
    try {
      const [detail, messages] = await Promise.all([
        client.session.get({ sessionID: task.sessionID }, options).then((result) => {
          if (!canCommit(task)) throw new StudioSnapshotCancelled()
          if (!result.data || result.data.agent !== "octo_studio" || result.data.id !== task.sessionID)
            throw new InvalidStudioSession()
          // Keep menus available while the full message snapshot is still loading.
          setDataStore("session", [result.data])
          return result
        }),
        client.session.messages({ sessionID: task.sessionID }, options),
      ])
      if (
        !Array.isArray(messages.data) ||
        messages.data.some(
          (item) => !item?.info?.id || item.info.sessionID !== task.sessionID || !Array.isArray(item.parts),
        )
      )
        throw new Error("Invalid Studio message snapshot")
      return { session: detail.data, items: messages.data }
    } finally {
      // Abort a pending sibling without marking a genuine failure as user cancellation.
      siblings.abort()
    }
  }

  function applySnapshot(sessionID: string, items: { info: Message; parts: Part[] }[]) {
    const messages: Message[] = []
    const partMap: { [messageID: string]: Part[] } = {}
    for (const item of items) {
      if (removedMessages.has(item.info.id)) continue
      messages.push(item.info)
      partMap[item.info.id] = item.parts
        .filter((part) => !SKIP_PART_TYPES.has(part.type) && !removedParts.has(part.id))
        .map((part) =>
          mergePromptPart(
            dataStore.part[item.info.id]?.find((old) => old.id === part.id),
            part,
          ),
        )
    }
    // A recommendation event may already contain a newer turn than this snapshot.
    const current = dataStore.message[sessionID] ?? []
    const keep = new Set(
      current.flatMap((message) => {
        if (!(dataStore.part[message.id] ?? []).some((part) => promptMetadata(part))) return []
        return [message.id, ...(message.role === "assistant" ? [message.parentID] : [])]
      }),
    )
    current
      .filter((message) => keep.has(message.id) && !removedMessages.has(message.id))
      .forEach((message) => {
        if (!messages.some((item) => item.id === message.id)) messages.push(message)
        const old = dataStore.part[message.id] ?? []
        const next = partMap[message.id] ?? []
        partMap[message.id] = [
          ...next,
          ...old.filter((part) => !removedParts.has(part.id) && !next.some((item) => item.id === part.id)),
        ].sort((a, b) => a.id.localeCompare(b.id))
      })
    messages.sort((a, b) => a.id.localeCompare(b.id))
    batch(() => {
      setDataStore("message", sessionID, reconcile(messages, { key: "id" }))
      for (const [messageID, parts] of Object.entries(partMap)) {
        setDataStore("part", messageID, reconcile(parts, { key: "id" }))
      }
    })
  }

  function loadSessionMessages(sessionID: string, options: { reason?: StudioSessionLoadReason } = {}): Promise<void> {
    if (disposed) return Promise.reject(new StudioSnapshotCancelled())
    untrack(updateVisit)
    if (sessionID !== input.sessionID() || removedSessions.has(sessionID))
      return Promise.reject(new StudioSnapshotCancelled())
    if ((options.reason === "visit" || options.reason === "sync") && active && canCommit(active) && active.promise)
      return active.promise

    cancelActive()
    const task: LoadTask = { scope: input.scope(), sessionID, visit, epoch: ++epoch, controller: new AbortController() }
    active = task
    const retryError = options.reason === "retry" ? loadState.errorKind : undefined
    batch(() => {
      setSnapshot("sessionID", undefined)
      setLoadState(reconcile({ sessionID, phase: "loading", visibleLoading: false, errorKind: retryError }))
    })
    task.timer = setTimeout(() => {
      if (canCommit(task)) setLoadState("visibleLoading", true)
    }, 250)
    const cancelled = Promise.withResolvers<never>()
    const onAbort = () => cancelled.reject(new StudioSnapshotCancelled())
    task.controller.signal.addEventListener("abort", onAbort, { once: true })
    task.promise = Promise.race([readFullSnapshot(task), cancelled.promise])
      .then((result) => {
        if (!canCommit(task)) throw new StudioSnapshotCancelled()
        batch(() => {
          applySnapshot(sessionID, result.items)
          setSnapshot({ sessionID, loadedSessionID: sessionID })
          setLoadState(reconcile({ sessionID, phase: "ready", visibleLoading: false }))
        })
      })
      .catch((error: unknown) => {
        if (!canCommit(task) || isStudioSnapshotCancelled(error)) throw new StudioSnapshotCancelled()
        const kind =
          error instanceof InvalidStudioSession
            ? "invalid-session"
            : typeof error === "object" &&
                error !== null &&
                (("status" in error && error.status === 404) || ("name" in error && error.name === "NotFoundError"))
              ? "not-found"
              : "request"
        batch(() => {
          if (kind !== "request") {
            setSnapshot(reconcile({}))
            setDataStore("session", [])
            const ids = dataStore.message[sessionID]?.map((message) => message.id) ?? []
            setDataStore(
              produce((draft) => {
                delete draft.message[sessionID]
                ids.forEach((id) => delete draft.part[id])
              }),
            )
          }
          setLoadState(reconcile({ sessionID, phase: "error", visibleLoading: false, errorKind: kind }))
        })
        throw error
      })
      .finally(() => {
        clearTimeout(task.timer)
        task.controller.signal.removeEventListener("abort", onAbort)
        if (active === task) active = undefined
      })
    return task.promise
  }

  createEffect(
    on(
      () => [input.scope(), input.sessionID()] as const,
      ([, id]) => {
        updateVisit()
        if (!id) return
        if (removedSessions.has(id)) {
          setLoadState(reconcile({ sessionID: id, phase: "error", visibleLoading: false, errorKind: "not-found" }))
          return
        }
        void loadSessionMessages(id, { reason: "visit" }).catch(() => {})
      },
    ),
  )

  onCleanup(() => {
    disposed = true
    visit++
    cancelActive()
  })

  const unsub = input.globalSDK.event.listen((event) => {
    const sessionID = input.sessionID()
    if (disposed || currentScope !== input.scope() || !sessionID) return
    const payload = event.details

    if (payload.type === "message.removed" && payload.properties.sessionID === sessionID) {
      removedMessages.add(payload.properties.messageID)
      setDataStore("message", sessionID, (messages) =>
        (messages ?? []).filter((message) => message.id !== payload.properties.messageID),
      )
      setDataStore("part", payload.properties.messageID, [])
      return
    }
    if (payload.type === "message.part.removed" && payload.properties.sessionID === sessionID) {
      removedParts.add(payload.properties.partID)
      setDataStore("part", payload.properties.messageID, (parts) =>
        (parts ?? []).filter((part) => part.id !== payload.properties.partID),
      )
      return
    }
    if (payload.type === "session.deleted" && payload.properties.info.id === sessionID) {
      removedSessions.add(sessionID)
      setSnapshot(reconcile({}))
      cancelActive()
      setDataStore("session", [])
      setDataStore("message", sessionID, [])
      setLoadState(reconcile({ sessionID, phase: "error", visibleLoading: false, errorKind: "not-found" }))
      return
    }

    if (payload.type === "message.updated") {
      const info = payload.properties.info
      if (info.sessionID !== sessionID) return
      if (removedSessions.has(sessionID) || removedMessages.has(info.id)) return
      const messages = dataStore.message[sessionID]
      if (!messages) {
        setDataStore("message", sessionID, [info])
        return
      }
      const result = Binary.search(messages, info.id, (message: Message) => message.id)
      if (result.found) {
        setDataStore("message", sessionID, result.index, reconcile(info))
        return
      }
      setDataStore(
        "message",
        sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, info)
        }),
      )
      return
    }

    if (payload.type === "message.part.updated") {
      const part = payload.properties.part
      if (part.sessionID !== sessionID || SKIP_PART_TYPES.has(part.type)) return
      if (removedSessions.has(sessionID) || removedParts.has(part.id) || removedMessages.has(part.messageID)) return
      const parts = dataStore.part[part.messageID]
      if (!parts) {
        setDataStore("part", part.messageID, [part])
        return
      }
      const result = Binary.search(parts, part.id, (item: Part) => item.id)
      if (result.found) {
        setDataStore("part", part.messageID, result.index, reconcile(mergePromptPart(parts[result.index], part)))
        return
      }
      setDataStore(
        "part",
        part.messageID,
        produce((draft) => {
          draft.splice(result.index, 0, part)
        }),
      )
      return
    }

    if (payload.type === "session.status") {
      const { sessionID: nextSessionID, status: nextStatus } = payload.properties
      if (nextSessionID !== sessionID) return
      setDataStore("session_status", nextSessionID, reconcile(nextStatus))
      return
    }

    const raw = payload as unknown as { type: string; properties: Record<string, unknown> }
    if (raw.type !== "message.part.delta") return
    const props = raw.properties as {
      sessionID: string
      messageID: string
      partID: string
      field: string
      delta: string
    }
    if (props.sessionID !== sessionID) return
    const parts = dataStore.part[props.messageID]
    if (!parts) return
    const result = Binary.search(parts, props.partID, (part: Part) => part.id)
    if (!result.found) return
    const current = parts[result.index]
    if (
      (isExpansionReasoning(current) || isExpansionPreview(current)) &&
      (props.field !== "text" ||
        removedSessions.has(sessionID) ||
        removedMessages.has(props.messageID) ||
        removedParts.has(props.partID) ||
        current.time?.end !== undefined)
    )
      return
    setDataStore(
      "part",
      props.messageID,
      produce((draft) => {
        const part = draft[result.index] as Record<string, unknown>
        part[props.field] = `${part[props.field] ?? ""}${props.delta}`
      }),
    )
  })
  onCleanup(unsub)

  const sessionStatus = createMemo(() => {
    const id = input.sessionID()
    if (!id) return { type: "idle" } as SessionStatus
    return dataStore.session_status[id] ?? ({ type: "idle" } as SessionStatus)
  })

  return {
    dataStore,
    loadSessionMessages,
    loadState,
    // A failed background read does not invalidate this visit's validated snapshot.
    hasLoadedSnapshot: () =>
      !disposed &&
      currentScope === input.scope() &&
      Boolean(input.sessionID() && snapshot.loadedSessionID === input.sessionID()),
    retrySessionMessages: () => {
      const sessionID = input.sessionID()
      if (!sessionID || removedSessions.has(sessionID)) return Promise.resolve()
      if (active && canCommit(active) && active.promise) return active.promise
      return loadSessionMessages(sessionID, { reason: "retry" })
    },
    sessionStatus,
    snapshotReady: () =>
      !disposed &&
      currentScope === input.scope() &&
      Boolean(input.sessionID() && snapshot.sessionID === input.sessionID()),
  }
}
