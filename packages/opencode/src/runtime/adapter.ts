import { ControlPlane, ControlPlaneError } from "./control"
import * as Log from "@opencode-ai/core/util/log"
import { Approvals } from "./approval"
import { Questions } from "./question"
import { fromAssistantStreamFrame, fromSessionEvent, fromStatusNotification, type RuntimeEvent } from "./events"
import { startDsh, type DshProcess, type DshProcessOptions } from "./process"
import { createSubmitCache } from "./submit-cache"
import { createHash } from "node:crypto"
import {
  SubmitReceiptStore,
  placeholderFor,
  reconcilePendingReceipt,
  type LogEvent,
  type PendingPlaceholder,
  type StoredReceipt,
} from "./submit-receipt"

export type RuntimeStartOptions = DshProcessOptions & {
  provider: string
  model: string
  reasoningEffort?: string
  maxTokens?: number
  approvalRequests?: boolean
}

/** `reused` marks a receipt an earlier attempt produced: this call enqueued nothing. */
export type SubmitReceipt = { messageId: string; reused?: boolean }
export type Unsubscribe = () => void

const log = Log.create({ service: "runtime-adapter" })

/** Upper bound for the `initialize` round trip after the control-plane handshake. */
export const INITIALIZE_TIMEOUT_MS = 30_000
/** Upper bound for one prompt enqueue / resume round trip. */
const RPC_TIMEOUT_MS = 30_000
/** Upper bound for `session/wait`: turns can be long, but never unbounded. */
const WAIT_TIMEOUT_MS = 30 * 60_000
/** Reconnect backoff for the loopback control-plane stream. */
const STREAM_RETRY_MIN_MS = 250
const STREAM_RETRY_MAX_MS = 10_000

export class RuntimeError extends Error {
  readonly kind: "protocol" | "not-found" | "busy" | "unavailable" | "control" | "unknown"
  readonly code?: number | string

  constructor(kind: RuntimeError["kind"], message: string, code?: number | string) {
    super(message)
    this.name = "RuntimeError"
    this.kind = kind
    this.code = code
  }
}

function classify(error: unknown): RuntimeError {
  if (error instanceof ControlPlaneError) {
    if (error.status === 404) return new RuntimeError("not-found", error.message, error.code)
    if (error.status === 409) return new RuntimeError("busy", error.message, error.code)
    return new RuntimeError("control", error.message, error.code)
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: number } | undefined)?.code
  if (message.includes("unknown DeepSeek Harness SDK runtime method")) return new RuntimeError("protocol", message, code)
  if (message.includes("unknown SDK session") || message.includes("not found")) return new RuntimeError("not-found", message, code)
  if (message.includes("already owned by an active write handle")) return new RuntimeError("busy", message, code)
  if (message.includes("dsh runtime exited") || message.includes("not running")) return new RuntimeError("unavailable", message, code)
  return new RuntimeError("unknown", message, code)
}

type SessionEventNotification = { sessionId: string; event: unknown }

/**
 * Phase-2 Runtime Adapter: owns the DSH child process, the SDK stdio data plane
 * and the loopback control plane, and normalizes DSH events into runtime events.
 *
 * Business modules must never import DSH packages; they use this adapter only.
 */
/**
 * Dedupe key of one live `assistant-stream` chunk frame (D-AT05-1).
 *
 * A frame without a numeric `revision` cannot be told apart from another frame
 * of the same attempt, so it is **never** deduplicated: coercing the missing
 * value to `0` used to collapse every revision-less frame of an attempt into one
 * key and drop the rest.
 */
export function streamFrameKey(sessionId: string, attemptId: string, revision: unknown) {
  return typeof revision === "number" && Number.isFinite(revision) ? `${sessionId}:${attemptId}:${revision}` : undefined
}

export class AgentRuntime {
  private readonly process: DshProcess
  /** Model this runtime was started with; used to honor a later UI selection. */
  readonly provider: string
  readonly model: string
  /** Control-plane client (loopback HTTP) for migrations, listing and replay. */
  readonly control: ControlPlane
  private readonly listeners = new Map<string, Set<(event: RuntimeEvent) => void>>()
  private readonly anyListeners = new Set<(event: RuntimeEvent) => void>()
  /** Per-session serialization: DSH allows one writer per session (R-41). */
  private readonly sessionLocks = new Map<string, Promise<void>>()
  private readonly idleHandlers = new Set<(sessionId: string) => void>()
  private readonly exitHandlers = new Set<(detail: { code: number | null; signal: NodeJS.Signals | null }) => void>()
  /** Set once the child process has exited; the runtime must then be replaced. */
  private exited = false
  /** Idempotent submits: a retried request must not enqueue the turn twice (P0-05). */
  private readonly receipts = createSubmitCache<SubmitReceipt>({ ttlMs: 10 * 60_000 })
  /** Sessions this runtime touched; dispose only cancels their approvals (P1-03). */
  private readonly sessions = new Set<string>()
  /**
   * Sessions this runtime is known to own a live Agent for.
   *
   * `ensureLive` used to answer "does this session have a live Agent?" with
   * `control.listAllSessions()` on **every** prompt and query — DSH's list has no
   * pagination and computes a projection snapshot per session, so one boolean
   * cost O(all sessions) on the hot path of every message.
   *
   * A positive answer is stable for the lifetime of this runtime (an Agent only
   * goes away when the process does, or when another process releases it), so it
   * is cached here: the first prompt of a session still asks the control plane,
   * later ones skip it. Staleness is covered by the existing fallbacks — a prompt
   * that answers `already exists` still resumes and retries, and any other
   * failure drops the entry so the next attempt re-checks.
   */
  private readonly liveSessions = new Set<string>()
  private streamAbort: AbortController | undefined
  private streamTask: Promise<void> | undefined

  private constructor(process: DshProcess, provider: string, model: string) {
    this.process = process
    this.provider = provider
    this.model = model
    this.control = new ControlPlane(process.control)
    process.transport.onNotification((method, params) => this.onNotification(method, params))
    // A crashed child must be noticed by its owner, not just fail every later
    // call (ninth review P1-01).
    process.transport.on("exit", (detail: { code: number | null; signal: NodeJS.Signals | null }) => {
      this.exited = true
      // The Agents died with the child; a later prompt must re-ask the control plane.
      this.liveSessions.clear()
      for (const handler of this.exitHandlers) {
        try {
          handler(detail)
        } catch {
          // an exit observer must never break teardown
        }
      }
    })
    process.transport.onRequest(async (method, params) => {
      // P0-06: route DSH approvals into the product's own permission UI.
      if (method === "approval/request") {
        const request = params as { sessionId?: unknown; toolName?: unknown; callId?: unknown; reason?: unknown }
        return {
          outcome: await Approvals.request({
            sessionId: String(request.sessionId ?? ""),
            toolName: String(request.toolName ?? "unknown"),
            ...(typeof request.callId === "string" ? { callId: request.callId } : {}),
            ...(typeof request.reason === "string" ? { reason: request.reason } : {}),
          }),
        }
      }
      // P1-08: route runtime questions through the product's question dock.
      if (method === "user-question/ask") {
        const request = params as { sessionId?: unknown; questions?: unknown }
        return Questions.request({
          sessionId: String(request.sessionId ?? ""),
          questions: Array.isArray(request.questions) ? (request.questions as never[]) : [],
        })
      }
      throw new Error(`unsupported runtime request: ${method}`)
    })
  }

  static async start(options: RuntimeStartOptions): Promise<AgentRuntime> {
    const runtimeProcess = await startDsh(options)
    const runtime = new AgentRuntime(runtimeProcess, options.provider, options.model)
    try {
      // Bounded: a runtime that prints the handshake but never answers must not
      // hold this workspace's start forever (ninth review P1-04).
      await runtimeProcess.transport.request(
        "initialize",
        {
          cwd: options.cwd,
          provider: options.provider,
          model: options.model,
          ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
          ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
          ...(options.approvalRequests ? { approvalRequests: true } : {}),
          capabilities: { userQuestions: true },
        },
        INITIALIZE_TIMEOUT_MS,
      )
    } catch (error) {
      // The caller never receives the runtime; stop the child it would leak.
      await runtimeProcess.dispose().catch(() => {})
      throw error
    }
    runtime.startControlStream()
    return runtime
  }

  get pid() {
    return this.process.pid
  }

  async health() {
    return this.control.health()
  }

  private async withSessionLock<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const chain = previous.then(() => gate)
    this.sessionLocks.set(sessionId, chain)
    await previous.catch(() => {})
    try {
      return await task()
    } finally {
      release()
      // M9-40: a session nobody waits for any more must not keep a promise chain
      // for the lifetime of the runtime. A later waiter replaces the entry, so
      // only the chain that is still current is dropped.
      if (this.sessionLocks.get(sessionId) === chain) this.sessionLocks.delete(sessionId)
    }
  }

  /**
   * Make sure a persisted session owns a live agent before prompting it.
   *
   * A session that exists in the log but has no live agent — after a runtime
   * restart, for instance — must be resumed first; the SDK answers
   * `already exists` otherwise. The decision is taken from the control plane
   * (`agentAvailable`), not from an error string (review §2.5).
   */
  /** Host controls (goal actions after a restart) need the same live-agent decision. */
  async ensureLiveSession(sessionId: string) {
    await this.ensureLive(sessionId)
  }

  /**
   * Whether this runtime currently owns a live Agent for one session.
   *
   * The SDK's `session/prompt` only attaches to Agents its own server created.
   * A session resumed through the DSH control plane (`session/select-model`,
   * `session/rename`, ...) has an Agent in the shared registry but no record in
   * the SDK server, so a later SDK prompt answers `already exists` and its
   * resume fallback fails with `already owned by an active write handle`. A
   * caller that is about to open a session must therefore not do it through
   * the control plane while the session is cold.
   */
  async hasLiveAgent(sessionId: string) {
    const items = await this.control.listAllSessions()
    const item = (items as Array<{ sessionId?: string; agentAvailable?: boolean }>).find(
      (entry) => entry.sessionId === sessionId,
    )
    return item?.agentAvailable === true
  }

  private async ensureLive(sessionId: string) {
    // Known-live sessions skip the control-plane list entirely (see `liveSessions`).
    if (this.liveSessions.has(sessionId)) return
    const items = await this.control.listAllSessions()
    const item = (
      items as Array<{ sessionId?: string; agentAvailable?: boolean; blank?: boolean }>
    ).find((entry) => entry.sessionId === sessionId)
    // An unknown id is created lazily by the SDK prompt itself. A blank
    // never-prompted session must also take that lazy path: resuming it has no
    // persisted Agent to attach to and fails with SESSION_NOT_LIVE.
    if (item === undefined || item.agentAvailable === true || item.blank === true) return
    await this.resume(sessionId)
  }

  /**
   * Queue one prompt; the SDK returns a durable enqueue receipt, not the turn
   * result.
   *
   * When the caller supplies an idempotency key the receipt is cached, so a
   * retried HTTP request (timeout, duplicate click, client retry) reuses the
   * first enqueue instead of submitting the turn twice (P0-05).
   */
  async submit(sessionId: string, contentBlocks: unknown[], idempotencyKey?: string): Promise<SubmitReceipt> {
    this.sessions.add(sessionId)
    const enqueue = () => this.enqueue(sessionId, contentBlocks)
    if (idempotencyKey === undefined) return enqueue()

    // Durable receipts (fifth review P1-07): a retry after a server restart must
    // reuse the first enqueue, and the same key with a different payload is a
    // conflict rather than a second submission.
    const payloadHash = createHash("sha256").update(JSON.stringify(contentBlocks)).digest("hex")
    const stored = SubmitReceiptStore.get(sessionId, idempotencyKey)
    if (stored) {
      if (stored.hash !== payloadHash) {
        throw Object.assign(new Error("idempotency key reused with a different payload"), {
          code: "idempotency/conflict",
        })
      }
      // A placeholder means a previous attempt may already have enqueued the
      // turn and crashed before writing its receipt. Reconcile against the DSH
      // event log: a recorded enqueue becomes a committed receipt; only a
      // provably absent, idle enqueue may be retried.
      if ((stored.receipt as { pending?: boolean } | undefined)?.pending === true) {
        const reconciled = await this.reconcilePending(sessionId, idempotencyKey, payloadHash, stored)
        if (reconciled === "retry") {
          // Placeholder cleared by the reconciler; continue with a fresh begin.
        } else if (reconciled !== undefined) {
          return reconciled
        } else {
          throw Object.assign(new Error("the submission may already be queued (receipt pending); poll the session"), {
            code: "idempotency/pending",
          })
        }
      } else {
        return { ...(stored.receipt as SubmitReceipt), reused: true }
      }
    }

    // The placeholder remembers the prompt text and the reservation time so a
    // retry can recognise the turn even if the crash happened before the
    // enqueue answered with its message id.
    const placeholder = placeholderFor(contentBlocks)
    if (!SubmitReceiptStore.begin(sessionId, idempotencyKey, payloadHash, placeholder)) {
      // Another process owns the placeholder: never enqueue a second time.
      const current = SubmitReceiptStore.get(sessionId, idempotencyKey)
      if (current && current.hash !== payloadHash) {
        throw Object.assign(new Error("idempotency key reused with a different payload"), {
          code: "idempotency/conflict",
        })
      }
      throw Object.assign(new Error("the submission may already be queued (receipt pending); poll the session"), {
        code: "idempotency/pending",
      })
    }
    try {
      const enqueueWithMark = async () => {
        const receipt = await enqueue()
        if (typeof receipt?.messageId !== "string" || receipt.messageId.length === 0) {
          // The turn was taken but the receipt carries no verifiable id (M8-02):
          // keep the placeholder, so a later reconciliation recognises the turn
          // by its text instead of a committed receipt nobody can check.
          throw Object.assign(new Error("the runtime accepted the turn without a message id"), {
            code: "idempotency/pending",
          })
        }
        // Record the enqueue id while the turn is still pending so a crash can
        // be reconciled instead of leaving an opaque placeholder.
        SubmitReceiptStore.markQueued(sessionId, idempotencyKey, payloadHash, receipt.messageId, placeholder)
        return receipt
      }
      const receipt = await this.receipts.run(`${sessionId}:${idempotencyKey}`, enqueueWithMark)
      SubmitReceiptStore.commit(sessionId, idempotencyKey, payloadHash, receipt)
      SubmitReceiptStore.prune(10 * 60_000)
      return receipt
    } catch (error) {
      // A definite rejection (unknown session, busy, protocol error) did not
      // enqueue anything, so release the placeholder. Ambiguous failures
      // (transport gone, unknown) keep it: the turn may already be queued and a
      // retry must not duplicate it (sixth review P1-04).
      const kind = error instanceof RuntimeError ? error.kind : "unknown"
      if (kind === "not-found" || kind === "busy" || kind === "protocol" || kind === "control") {
        SubmitReceiptStore.clear(sessionId, idempotencyKey)
      }
      throw error
    }
  }

  /**
   * Resolve a pending receipt against the durable DSH event log.
   *
   * @returns the committed receipt when the enqueue is visible, `"retry"` when
   *   it is provably absent and the session is idle, or `undefined` when it
   *   cannot be proven either way (keep the placeholder).
   */
  private async reconcilePending(
    sessionId: string,
    key: string,
    hash: string,
    stored: StoredReceipt,
  ): Promise<SubmitReceipt | "retry" | undefined> {
    const pending = (stored.receipt ?? {}) as Partial<PendingPlaceholder>
    // Read the log in pages: a 50k-turn session has ~300k events, so a fixed
    // first-page scan would misreport an existing enqueue. An incomplete read
    // must stay unknown (never retry).
    const outcome = await reconcilePendingReceipt({
      read: async (from, limit) => {
        try {
          const page = await this.control.events(sessionId, from, limit)
          return page.events as LogEvent[]
        } catch (error) {
          // A session that was never materialized cannot contain the message and
          // is safe to treat as absent.
          if (error instanceof ControlPlaneError && error.code === "session/not-found") return []
          throw error
        }
      },
      // M9-09: `agentAvailable` means "this Session currently owns a live
      // Agent", not "a turn is running". An attached idle agent must not keep a
      // provably absent submission from ever being retried.
      sessionActive: async () => {
        const state = await this.control.state(sessionId).catch(() => undefined)
        if (state) return state.running === true || (state.queue?.length ?? 0) > 0
        return (await this.control.listAllSessions()).some(
          (item) =>
            (item as { sessionId?: string; running?: boolean }).sessionId === sessionId &&
            (item as { running?: boolean }).running === true,
        )
      },
      // Placeholders written before the text hash existed still carry the row time.
      pending: { ...pending, createdAt: pending.createdAt ?? stored.createdAt },
    })
    if (outcome.decision === "queued" && outcome.messageId !== undefined) {
      SubmitReceiptStore.commit(sessionId, key, hash, { messageId: outcome.messageId })
      return { messageId: outcome.messageId, reused: true }
    }
    if (outcome.decision === "retry") {
      SubmitReceiptStore.clear(sessionId, key)
      return "retry"
    }
    return undefined
  }

  private async enqueue(sessionId: string, contentBlocks: unknown[]): Promise<SubmitReceipt> {
    // Concurrent submits on one session are serialized: resuming and prompting
    // at the same time makes DSH answer "SDK session is already open or opening".
    return this.withSessionLock(sessionId, async () => {
      try {
        await this.ensureLive(sessionId)
        const receipt = await this.process.transport.request<SubmitReceipt>("session/prompt", { sessionId, contentBlocks }, RPC_TIMEOUT_MS)
        // A prompt that went through proves the session owns a live Agent.
        this.liveSessions.add(sessionId)
        return receipt
      } catch (error) {
        // Any failure drops the cached liveness, so the next attempt asks the
        // control plane again instead of trusting a stale positive.
        this.liveSessions.delete(sessionId)
        // Fallback for a race between the availability check and the prompt
        // (another process may have released the agent in between).
        if (!(error instanceof Error) || !error.message.includes("already exists")) throw classify(error)
        await this.resume(sessionId)
        try {
          const receipt = await this.process.transport.request<SubmitReceipt>("session/prompt", { sessionId, contentBlocks }, RPC_TIMEOUT_MS)
          this.liveSessions.add(sessionId)
          return receipt
        } catch (retryError) {
          this.liveSessions.delete(sessionId)
          throw classify(retryError)
        }
      }
    })
  }

  /**
   * Submit content through the SDK's ordinary-input and slash-command entry
   * (`session/query`). Native commands such as `/compact` settle with a
   * `session.query.completed` notification.
   *
   * A slash command needs a live Agent. The SDK creates a brand-new session
   * lazily, but it cannot attach to a persisted session that has no live Agent
   * after a runtime restart, so the same ensure-live step as a prompt runs
   * first. Concurrent commands and prompts on one session stay serialized.
   */
  async query(sessionId: string, contentBlocks: unknown[]) {
    this.sessions.add(sessionId)
    return this.withSessionLock(sessionId, async () => {
      try {
        await this.ensureLive(sessionId)
        const result = await this.process.transport.request<{ kind: string } & Record<string, unknown>>("session/query", {
          sessionId,
          contentBlocks,
        })
        this.liveSessions.add(sessionId)
        return result
      } catch (error) {
        this.liveSessions.delete(sessionId)
        throw classify(error)
      }
    })
  }

  async wait(sessionId: string) {
    this.sessions.add(sessionId)
    try {
      await this.process.transport.request("session/wait", { sessionId }, WAIT_TIMEOUT_MS)
    } catch (error) {
      throw classify(error)
    }
  }

  async resume(sessionId: string) {
    this.sessions.add(sessionId)
    try {
      await this.process.transport.request("session/resume", { sessionId }, RPC_TIMEOUT_MS)
      // A resumed session owns a live Agent from here on.
      this.liveSessions.add(sessionId)
    } catch (error) {
      this.liveSessions.delete(sessionId)
      throw classify(error)
    }
  }

  async setWorkingDirectory(sessionId: string, path: string) {
    this.sessions.add(sessionId)
    try {
      return await this.process.transport.request<{ cwd: string }>("session/working-directory/set", { sessionId, path })
    } catch (error) {
      throw classify(error)
    }
  }

  async getWorkingDirectory(sessionId: string) {
    this.sessions.add(sessionId)
    try {
      return await this.process.transport.request<{ cwd: string }>("session/working-directory/get", { sessionId })
    } catch (error) {
      throw classify(error)
    }
  }

  /** Session-level cancellation (control plane); cold sessions fail with `not-found`. */
  async cancel(sessionId: string) {
    try {
      return await this.control.cancel(sessionId)
    } catch (error) {
      throw classify(error)
    }
  }

  async list(cursor?: string) {
    try {
      return await this.control.listSessions(cursor)
    } catch (error) {
      throw classify(error)
    }
  }

  async fork(sessionId: string, atSeq?: number) {
    try {
      return await this.control.fork(sessionId, atSeq)
    } catch (error) {
      throw classify(error)
    }
  }

  async selectModel(sessionId: string, provider: string, model: string, reasoningEffort?: string) {
    try {
      return await this.control.selectModel(sessionId, provider, model, reasoningEffort)
    } catch (error) {
      throw classify(error)
    }
  }

  /** Replay durable events from a logical sequence offset (no wire offset exists). */
  async replay(sessionId: string, fromSeq = 0, limit = 500) {
    try {
      const page = await this.control.events(sessionId, fromSeq, limit)
      return page.events.map((event) => fromSessionEvent(sessionId, event))
    } catch (error) {
      throw classify(error)
    }
  }

  /** Observe every session transitioning to idle (used by memory extraction). */
  onSessionIdle(handler: (sessionId: string) => void): Unsubscribe {
    this.idleHandlers.add(handler)
    return () => this.idleHandlers.delete(handler)
  }

  /** Called once when the DSH child process exits (crash or shutdown). */
  onExit(handler: (detail: { code: number | null; signal: NodeJS.Signals | null }) => void): Unsubscribe {
    this.exitHandlers.add(handler)
    return () => this.exitHandlers.delete(handler)
  }

  /** Whether the child is still running; a false runtime must not be reused. */
  get alive() {
    return !this.exited && !this.process.transport.isClosed
  }

  subscribe(sessionId: string, listener: (event: RuntimeEvent) => void): Unsubscribe {
    const set = this.listeners.get(sessionId) ?? new Set()
    set.add(listener)
    this.listeners.set(sessionId, set)
    return () => {
      const current = this.listeners.get(sessionId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(sessionId)
    }
  }

  /** Observe every runtime event, regardless of session (used by the product event bridge). */
  onAnyEvent(listener: (event: RuntimeEvent) => void): Unsubscribe {
    this.anyListeners.add(listener)
    return () => this.anyListeners.delete(listener)
  }

  private emit(sessionId: string, event: RuntimeEvent) {
    for (const listener of this.anyListeners) {
      try {
        listener(event)
      } catch {
        // a broken listener must not break the runtime stream
      }
    }
    const set = this.listeners.get(sessionId)
    if (!set) return
    for (const listener of set) {
      try {
        listener(event)
      } catch {
        // a broken listener must not break the runtime stream
      }
    }
  }

  private onNotification(method: string, params: Record<string, unknown>) {
    if (method === "session.status") {
      const event = fromStatusNotification(params)
      this.emit(event.sessionId, event)
      if (event.type === "session.status" && event.status === "idle") {
        for (const handler of this.idleHandlers) {
          try {
            handler(event.sessionId)
          } catch {
            // an idle observer must never break the runtime stream
          }
        }
      }
      return
    }
    if (method !== "session.event") return
    const notification = params as unknown as SessionEventNotification
    this.emit(notification.sessionId, fromSessionEvent(notification.sessionId, notification.event))
  }

  /**
   * Consume the loopback SSE stream until dispose. A dropped stream must not
   * silently end live deltas for the rest of this runtime's life, so every
   * failure reconnects with a bounded backoff (ninth review P1-05/P1-19).
   */
  private startControlStream() {
    this.streamAbort = new AbortController()
    const signal = this.streamAbort.signal
    // The control-plane stream carries no cursor and frames are transient, so a
    // reconnect may replay chunks; `(attemptId, revision)` identifies one
    // frame (ninth review P1-19).
    const seenRevisions = new Set<string>()
    const rememberRevision = (key: string) => {
      if (seenRevisions.has(key)) return false
      seenRevisions.add(key)
      if (seenRevisions.size > 5_000) {
        for (const old of seenRevisions) {
          seenRevisions.delete(old)
          if (seenRevisions.size <= 2_500) break
        }
      }
      return true
    }
    this.streamTask = (async () => {
      let delay = STREAM_RETRY_MIN_MS
      while (!signal.aborted) {
        try {
          for await (const frame of this.control.stream(signal)) {
            // A delivered frame proves the link is healthy again.
            delay = STREAM_RETRY_MIN_MS
            if (frame.event !== "assistant-stream") continue
            const payload = frame.data as { sessionId?: string; frame?: unknown }
            const raw = payload.frame as { type?: string; attemptId?: string; revision?: number } | undefined
            if (raw?.type === "chunk") {
              const key = streamFrameKey(String(payload.sessionId ?? ""), String(raw.attemptId ?? ""), raw.revision)
              if (key !== undefined && !rememberRevision(key)) continue
            }
            const event = fromAssistantStreamFrame(String(payload.sessionId ?? ""), payload.frame)
            if (event) this.emit(event.sessionId, event)
          }
          if (signal.aborted) return
          log.warn("control-plane stream ended; reconnecting", { delay })
        } catch (error) {
          if (signal.aborted) return
          log.warn("control-plane stream failed; reconnecting", { delay, error: String(error) })
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, delay)
          signal.addEventListener("abort", () => {
            clearTimeout(timer)
            resolve(undefined)
          }, { once: true })
        })
        delay = Math.min(delay * 2, STREAM_RETRY_MAX_MS)
      }
    })()
  }

  async dispose() {
    // Fail closed, but only for sessions this runtime owns: releasing workspace A
    // must not cancel workspace B's pending approval (P1-03).
    for (const entry of Approvals.pending()) {
      if (this.sessions.has(entry.dshSessionID)) Approvals.cancelSession(entry.dshSessionID)
    }
    for (const entry of Questions.pending()) {
      if (this.sessions.has(entry.dshSessionID)) Questions.cancelSession(entry.dshSessionID)
    }
    this.streamAbort?.abort()
    await this.streamTask?.catch(() => {})
    // Every Agent of this process goes away with it, so no cached liveness survives.
    this.liveSessions.clear()
    await this.process.dispose()
  }
}
