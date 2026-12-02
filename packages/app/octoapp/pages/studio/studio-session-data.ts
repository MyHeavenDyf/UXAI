import type { Message, Part, Session, SessionStatus } from "@opencode-ai/sdk/v2/client"
import { Binary } from "@opencode-ai/core/util/binary"
import { batch, createEffect, createMemo, on, onCleanup, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { SKIP_PART_TYPES } from "./studio-shared"
import { isExpansionReasoning, mergePromptPart, previewMetadata, promptMetadata } from "./studio-prompt-state"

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
  errorKind?: "request" | "sync" | "not-found" | "invalid-session"
}

export class StudioSnapshotCancelled extends Error {
  constructor() {
    super("Studio snapshot read superseded")
    this.name = "StudioSnapshotCancelled"
  }
}

export const isStudioSnapshotCancelled = (error: unknown) => error instanceof StudioSnapshotCancelled

class InvalidStudioSession extends Error {}
class UnconfirmedStudioSnapshot extends Error {
  constructor() {
    super("Studio messages changed during synchronization; retry the snapshot")
  }
}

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
    cancelled: Promise<never>
    recoveryVersion: number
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
  // These belong to a visit, not an HTTP request: replacing or retrying a read
  // must not discard increments which have not been persisted by the producer.
  const increments = new Map<
    string,
    {
      partID: string
      messageID: string
      field: string
      delta: string
      baseline?: Part
      overflow: boolean
    }
  >()
  const streamBaselines = new Map<string, Extract<Part, { type: "text" | "reasoning" }>>()
  let fullVersion = 0
  let deltaVersion = 0
  let streamOverflow = false
  let pendingSync = false
  let recoveryVersion = 0
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined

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
    clearTimeout(recoveryTimer)
    recoveryTimer = undefined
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
    increments.clear()
    streamBaselines.clear()
    streamOverflow = false
    fullVersion = 0
    deltaVersion = 0
    pendingSync = false
    recoveryVersion = 0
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

  async function readMessages(task: LoadTask, signal = task.controller.signal) {
    const result = await input.globalSDK.client.session.messages(
      { sessionID: task.sessionID },
      { signal, throwOnError: true },
    )
    if (!canCommit(task)) throw new StudioSnapshotCancelled()
    if (
      !Array.isArray(result.data) ||
      result.data.some(
        (item) =>
          !item?.info?.id ||
          item.info.sessionID !== task.sessionID ||
          !Array.isArray(item.parts) ||
          item.parts.some((part) => part.sessionID !== task.sessionID || part.messageID !== item.info.id),
      )
    )
      throw new Error("Invalid Studio message snapshot")
    return result.data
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
        readMessages(task, options.signal),
      ])
      return { session: detail.data, items: messages }
    } finally {
      // Abort a pending sibling without marking a genuine failure as user cancellation.
      siblings.abort()
    }
  }

  function forgetIncrements(matches: (entry: { partID: string; messageID: string }) => boolean) {
    increments.forEach((entry, key) => {
      if (matches(entry)) increments.delete(key)
    })
    streamBaselines.forEach((part, key) => {
      if (matches({ partID: part.id, messageID: part.messageID })) streamBaselines.delete(key)
    })
  }

  function isOpenStream(part: Part): part is Extract<Part, { type: "text" | "reasoning" }> {
    return (
      (part.type === "text" || part.type === "reasoning") &&
      part.time?.start !== undefined &&
      part.time.end === undefined &&
      !promptMetadata(part)
    )
  }

  function unconfirmedStream() {
    pendingSync = true
    setSnapshot("sessionID", undefined)
    if (!active || loadState.phase !== "loading")
      setLoadState(
        reconcile({
          sessionID: input.sessionID(),
          phase: "error",
          visibleLoading: false,
          errorKind: "sync",
        }),
      )
  }

  function prepareSnapshot(items: { info: Message; parts: Part[] }[]) {
    // Count overflow may have dropped entire streams. Only a new, stable,
    // fully closed snapshot can replace that lost bookkeeping safely.
    if (
      streamOverflow &&
      items.some(
        (item) =>
          !removedMessages.has(item.info.id) &&
          item.parts.some((part) => !removedParts.has(part.id) && isOpenStream(part)),
      )
    )
      throw new UnconfirmedStudioSnapshot()
    const baselines = new Map<string, Part>()
    const streams = new Map<string, Extract<Part, { type: "text" | "reasoning" }>>()
    const messages = items
      .filter((item) => !removedMessages.has(item.info.id))
      .map((item) => ({
        info: item.info,
        parts: item.parts
          .filter((part) => !SKIP_PART_TYPES.has(part.type) && !removedParts.has(part.id))
          .map((part) => {
            const known = streamBaselines.get(part.id)
            if (
              item.info.role === "assistant" &&
              isOpenStream(part) &&
              (part.text === "" ||
                (known?.type === part.type && known.time?.start === part.time?.start && known.text === part.text))
            )
              streams.set(part.id, { ...part })
            const pending = [...increments.entries()].filter(([, entry]) => entry.partID === part.id)
            if (pending.length === 0) return part
            // A completed full text is authoritative. Streaming text/reasoning is
            // persisted only at start (empty) and end by the current producers.
            if ((part.type === "text" || part.type === "reasoning") && part.time?.end !== undefined) {
              pending.forEach(([key]) => baselines.set(key, part))
              return part
            }
            if (item.info.role !== "assistant" || !isOpenStream(part) || !streams.has(part.id))
              throw new UnconfirmedStudioSnapshot()
            const entry = pending[0][1]
            if (
              pending.length !== 1 ||
              entry.field !== "text" ||
              entry.overflow ||
              (entry.baseline &&
                (entry.baseline.type !== part.type ||
                  entry.baseline.text !== part.text ||
                  entry.baseline.time?.start !== part.time?.start))
            )
              throw new UnconfirmedStudioSnapshot()
            baselines.set(pending[0][0], part)
            return { ...part, text: part.text + entry.delta }
          }),
      }))
    // Unknown Parts/fields cannot be recovered by concatenating arbitrary HTTP
    // text. Keep them unconfirmed until an authoritative full update arrives.
    if (baselines.size !== increments.size) throw new UnconfirmedStudioSnapshot()
    if (streams.size > 256) throw new UnconfirmedStudioSnapshot()
    return { messages, baselines, streams }
  }

  function applySnapshot(task: LoadTask, prepared: ReturnType<typeof prepareSnapshot>) {
    batch(() => {
      streamOverflow = false
      pendingSync = false
      streamBaselines.clear()
      prepared.streams.forEach((part, key) => streamBaselines.set(key, part))
      setDataStore(
        "message",
        task.sessionID,
        reconcile(
          prepared.messages.map((item) => item.info).sort((a, b) => a.id.localeCompare(b.id)),
          { key: "id" },
        ),
      )
      prepared.messages.forEach((item) => {
        setDataStore(
          "part",
          item.info.id,
          reconcile(
            item.parts.sort((a, b) => a.id.localeCompare(b.id)),
            { key: "id" },
          ),
        )
      })
      prepared.baselines.forEach((part, key) => {
        if ((part.type === "text" || part.type === "reasoning") && part.time?.end !== undefined) {
          increments.delete(key)
          return
        }
        const entry = increments.get(key)
        if (entry) entry.baseline = { ...part }
      })
    })
  }

  function scheduleRecovery() {
    // Remember completion even when it overlaps the last bounded attempt.
    recoveryVersion++
    if (!pendingSync || active || recoveryTimer || disposed || !currentSession || removedSessions.has(currentSession))
      return
    const targetVisit = visit
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      if (disposed || targetVisit !== visit || !pendingSync || active || !currentSession) return
      void loadSessionMessages(currentSession, { reason: "sync" }).catch(() => {})
    }, 100)
  }

  async function readSnapshot(task: LoadTask, full = false) {
    // Full updates are persisted before publication. Only a request started
    // after observing an update can confirm it; response order is insufficient.
    const version = fullVersion
    const streamVersion = deltaVersion
    const overflow = streamOverflow
    task.recoveryVersion = recoveryVersion
    const result = full ? await readFullSnapshot(task) : { items: await readMessages(task) }
    return { items: result.items, version, streamVersion, overflow }
  }

  async function confirmSnapshot(
    task: LoadTask,
    result: Awaited<ReturnType<typeof readSnapshot>>,
    attempt = 0,
  ): Promise<void> {
    if (!canCommit(task)) throw new StudioSnapshotCancelled()
    const changed =
      fullVersion !== result.version || (streamOverflow && (!result.overflow || deltaVersion !== result.streamVersion))
    const missing = [...increments.values()].some(
      (entry) => !result.items.some((item) => item.parts.some((part) => part.id === entry.partID)),
    )
    if (changed || (missing && attempt === 0)) {
      // One immediate confirmation, then two cancellable backoff attempts.
      if (attempt >= 3) throw new UnconfirmedStudioSnapshot()
      if (attempt > 0) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer)
            reject(new StudioSnapshotCancelled())
          }
          const timer = setTimeout(() => {
            task.controller.signal.removeEventListener("abort", abort)
            resolve()
          }, 100 * attempt)
          task.controller.signal.addEventListener("abort", abort, { once: true })
        })
      }
      if (!canCommit(task)) throw new StudioSnapshotCancelled()
      return Promise.race([readSnapshot(task), task.cancelled]).then((next) => confirmSnapshot(task, next, attempt + 1))
    }
    const prepared = prepareSnapshot(result.items)
    batch(() => {
      applySnapshot(task, prepared)
      setSnapshot({ sessionID: task.sessionID, loadedSessionID: task.sessionID })
      setLoadState(reconcile({ sessionID: task.sessionID, phase: "ready", visibleLoading: false }))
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
    const cancelled = Promise.withResolvers<never>()
    const task: LoadTask = {
      scope: input.scope(),
      sessionID,
      visit,
      epoch: ++epoch,
      controller: new AbortController(),
      cancelled: cancelled.promise,
      recoveryVersion,
    }
    active = task
    pendingSync = false
    const retryError = options.reason === "retry" ? loadState.errorKind : undefined
    batch(() => {
      setSnapshot("sessionID", undefined)
      setLoadState(reconcile({ sessionID, phase: "loading", visibleLoading: false, errorKind: retryError }))
    })
    task.timer = setTimeout(() => {
      if (canCommit(task)) setLoadState("visibleLoading", true)
    }, 250)
    const onAbort = () => cancelled.reject(new StudioSnapshotCancelled())
    task.controller.signal.addEventListener("abort", onAbort, { once: true })
    task.promise = Promise.race([readSnapshot(task, true), cancelled.promise])
      .then((result) => confirmSnapshot(task, result))
      .catch((error: unknown) => {
        if (!canCommit(task) || isStudioSnapshotCancelled(error)) throw new StudioSnapshotCancelled()
        pendingSync = error instanceof UnconfirmedStudioSnapshot
        const kind =
          error instanceof InvalidStudioSession
            ? "invalid-session"
            : typeof error === "object" &&
                error !== null &&
                (("status" in error && error.status === 404) || ("name" in error && error.name === "NotFoundError"))
              ? "not-found"
              : pendingSync
                ? "sync"
                : "request"
        batch(() => {
          if (kind === "not-found" || kind === "invalid-session") {
            increments.clear()
            streamBaselines.clear()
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
        if (active !== task) return
        active = undefined
        if (pendingSync && recoveryVersion !== task.recoveryVersion) scheduleRecovery()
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
    increments.clear()
    streamBaselines.clear()
  })

  const unsub = input.globalSDK.event.listen((event) => {
    const sessionID = input.sessionID()
    if (disposed || currentScope !== input.scope() || currentSession !== sessionID || !sessionID) return
    const payload = event.details

    if (payload.type === "message.removed" && payload.properties.sessionID === sessionID) {
      fullVersion++
      forgetIncrements((entry) => entry.messageID === payload.properties.messageID)
      removedMessages.add(payload.properties.messageID)
      setDataStore("message", sessionID, (messages) =>
        (messages ?? []).filter((message) => message.id !== payload.properties.messageID),
      )
      setDataStore("part", payload.properties.messageID, [])
      scheduleRecovery()
      return
    }
    if (payload.type === "message.part.removed" && payload.properties.sessionID === sessionID) {
      fullVersion++
      forgetIncrements((entry) => entry.partID === payload.properties.partID)
      removedParts.add(payload.properties.partID)
      setDataStore("part", payload.properties.messageID, (parts) =>
        (parts ?? []).filter((part) => part.id !== payload.properties.partID),
      )
      scheduleRecovery()
      return
    }
    if (payload.type === "session.deleted" && payload.properties.info.id === sessionID) {
      increments.clear()
      streamBaselines.clear()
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
      fullVersion++
      if (info.role === "assistant" && info.time.completed !== undefined) scheduleRecovery()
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
      const result = Binary.search(parts ?? [], part.id, (item: Part) => item.id)
      const previous = result.found ? parts[result.index] : undefined
      if (
        (previous?.type === "text" || previous?.type === "reasoning") &&
        previous.type === part.type &&
        previous.sessionID === part.sessionID &&
        previous.messageID === part.messageID &&
        previous.time?.end !== undefined &&
        part.time?.end === undefined
      ) {
        const before = previewMetadata(previous)
        const after = previewMetadata(part)
        // A snapshot can overtake an older stream-start event. Preview segments
        // never reopen: subsequent streams and repair attempts get new Part IDs.
        // Reject before changing either the event counter or the delta baselines.
        if (
          (before && after && before.resultPartID === after.resultPartID && before.attempt === after.attempt) ||
          (isExpansionReasoning(previous) && isExpansionReasoning(part))
        )
          return
      }
      fullVersion++
      if (
        ((part.type === "text" || part.type === "reasoning") && part.time?.end !== undefined) ||
        (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error"))
      )
        scheduleRecovery()
      // Full events cover preceding deltas in this ordered event stream.
      forgetIncrements((entry) => entry.partID === part.id)
      if (isOpenStream(part)) {
        if (streamBaselines.size >= 256) {
          streamOverflow = true
          unconfirmedStream()
        }
        if (streamBaselines.size < 256) streamBaselines.set(part.id, { ...part })
      }
      if (!parts) {
        setDataStore("part", part.messageID, [part])
        return
      }
      if (result.found) {
        setDataStore(
          "part",
          part.messageID,
          result.index,
          reconcile(
            promptMetadata(parts[result.index]) || promptMetadata(part)
              ? mergePromptPart(parts[result.index], part)
              : part,
          ),
        )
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
      if (nextStatus.type === "idle") scheduleRecovery()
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
    if (removedSessions.has(sessionID) || removedMessages.has(props.messageID) || removedParts.has(props.partID)) return
    const parts = dataStore.part[props.messageID] ?? []
    const result = Binary.search(parts, props.partID, (part: Part) => part.id)
    const current = result.found ? parts[result.index] : undefined
    if (
      current &&
      (current.sessionID !== sessionID || current.messageID !== props.messageID || SKIP_PART_TYPES.has(current.type))
    )
      return
    if ((current?.type === "text" || current?.type === "reasoning") && current.time?.end !== undefined) return
    if (!props.delta) return
    deltaVersion++
    const key = JSON.stringify([props.partID, props.field])
    const previous = increments.get(key)
    // Bound memory even if a producer never sends a full Part. Overflow is an
    // explicit unconfirmed state, never a silently truncated successful load.
    if (!previous && increments.size >= 256) {
      streamOverflow = true
      unconfirmedStream()
      return
    }
    const overflow =
      previous?.overflow === true ||
      [...increments.values()].reduce((size, entry) => size + entry.delta.length, props.delta.length) > 1_048_576
    const entry = {
      partID: props.partID,
      messageID: props.messageID,
      field: props.field,
      delta: overflow ? (previous?.delta ?? "") : (previous?.delta ?? "") + props.delta,
      baseline: previous?.baseline ?? streamBaselines.get(props.partID),
      overflow,
    }
    increments.set(key, entry)
    if (
      overflow ||
      props.field !== "text" ||
      (current && ((current.type !== "text" && current.type !== "reasoning") || promptMetadata(current)))
    ) {
      unconfirmedStream()
      return
    }
    if (!current || !entry.baseline) {
      if (!active) unconfirmedStream()
      return
    }
    setDataStore("part", props.messageID, result.index, reconcile({ ...current, text: current.text + props.delta }))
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
