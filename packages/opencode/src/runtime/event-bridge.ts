import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Bus } from "@/bus"
import { MessageV2 } from "@/session/message-v2"
import { SessionStatus } from "@/session/status"
import { Todo } from "@/session/todo"
import { SessionCompaction } from "@/session/compaction"
import * as Log from "@opencode-ai/core/util/log"
import type { AgentRuntime } from "./adapter"
import { isConversationUserEvent, toWithParts } from "./memory"
import { compactionEstimates, withCompactionEstimates } from "./compaction-estimate"
import { RuntimeSessionMap } from "./session-map"
import { Evidence } from "./evidence"
import { TaskPlan, type ActiveClaim } from "./task-plan"
import { RuntimeTurns } from "./runtime-registry"
import { Session } from "@/session/session"
import { readSessionDiff } from "./workspace-diff"
import { captureScheduledResources } from "@/schedule/insight-resources"

const log = Log.create({ service: "runtime-event-bridge" })

type Publishable = ReadonlyArray<readonly [unknown, unknown]>

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Tail of each directory's publish queue (M8 B-10).
 *
 * `publish` used to be fire-and-forget: every call awaited the instance load on
 * its own, so two publishes of the same session could reach the bus out of
 * order — a delta arriving before the part snapshot it belongs to is dropped by
 * the reducer and the streamed text is lost. The queue is keyed by directory
 * (stronger than per session: it also keeps busy/idle and todo events of one
 * workspace in order) and its entry is removed once the queue has drained, so
 * the map never grows with the number of workspaces seen.
 */
const publishQueues = new Map<string, Promise<void>>()

/**
 * Run `run` after every publish already enqueued for `directory`, in enqueue
 * order. A failure is logged and never breaks the queue: the next event is
 * still published.
 */
export function enqueuePublish(directory: string, run: () => Promise<unknown>) {
  const previous = publishQueues.get(directory) ?? Promise.resolve()
  const next = previous
    .then(() => run())
    .catch((error) => log.warn("runtime event bridge publish failed", { directory, error: String(error) }))
    .then(() => {
      if (publishQueues.get(directory) === next) publishQueues.delete(directory)
    })
  publishQueues.set(directory, next)
}

/**
 * How long a session may stay silent before its bridge state is released
 * (M10-A-3). The state is a live-stream cache — every entry can be rebuilt from
 * the durable event log — so an idle session has no reason to keep it.
 */
export const SESSION_STATE_IDLE_MS = 30 * 60 * 1000

/** The per-session state one attached bridge holds, and how to release it. */
type BridgeState = {
  sessions: () => string[]
  forget: (sessionId: string) => void
  sweep: (cutoff: number) => number
  activity: (sessionId: string) => RuntimeSessionActivity | undefined
}

/**
 * What the host can prove about an active DSH session right now (M11-B-5).
 *
 * `openToolCalls` and `pendingApprovals` come from the live event stream, so
 * they can tell a running agent that is waiting from one that is working.
 * `lastTurnEnd` carries DSH's own turn/end kind (completed / error / aborted /
 * blocked …) for the instance status; it is not a product guess.
 */
export type RuntimeSessionActivity = {
  openToolCalls: Array<{ callId: string; name: string }>
  pendingApprovals: number
  lastTurnEnd?: { turn?: number; kind?: string; at?: number }
}

/**
 * Bridges that currently hold per-session state (M10-A-3).
 *
 * Every map below used to grow for the whole life of the process: nothing
 * removed a session's entries, so a long-lived host kept one entry per session
 * it had ever seen. Deletion and idle expiry now reach every attached bridge
 * through this registry.
 */
const attachedBridges = new Set<BridgeState>()

/** DSH sessions that still own state in at least one attached bridge. */
export function trackedSessionState() {
  return [...new Set([...attachedBridges].flatMap((bridge) => bridge.sessions()))]
}

/** The live activity evidence of one DSH session, when a bridge has seen it. */
export function runtimeSessionActivity(dshSessionID: string) {
  for (const bridge of attachedBridges) {
    const activity = bridge.activity(dshSessionID)
    if (activity !== undefined) return activity
  }
  return undefined
}

/** Release every per-session entry of a deleted session (M10-A-3). */
export function releaseSessionState(dshSessionID: string) {
  for (const bridge of attachedBridges) bridge.forget(dshSessionID)
}

/** Release the state of sessions that have been silent past the idle expiry. */
export function sweepSessionState(now = Date.now()) {
  const cutoff = now - SESSION_STATE_IDLE_MS
  let released = 0
  for (const bridge of attachedBridges) released += bridge.sweep(cutoff)
  return released
}

/** Publish one batch on the bus of `directory`, in the caller's queue position. */
function publishNow(directory: string, events: Publishable) {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          for (const [definition, payload] of events) yield* bus.publish(definition as never, payload as never)
        }),
      ),
  })
}

function publish(directory: string, events: Publishable) {
  if (events.length === 0) return
  enqueuePublish(directory, () => publishNow(directory, events))
}

/** Update the product session-status map (busy/idle) and emit its events. */
function publishStatus(directory: string, sessionID: string, status: "busy" | "idle") {
  enqueuePublish(directory, () =>
    WithInstance.provide({
      directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const service = yield* SessionStatus.Service
            yield* service.set(sessionID as never, { type: status })
          }),
        ),
    }),
  )
}

/** Mirror DSH's todo/write event into the product todo.updated dock event. */
function publishTodos(directory: string, sessionID: string, raw: unknown) {
  if (!Array.isArray(raw)) return
  const todos = raw.flatMap((item) => {
    const record = asRecord(item)
    const content = typeof record.content === "string" ? record.content : ""
    if (content.length === 0) return []
    const status = typeof record.status === "string" ? record.status : "pending"
    return [{ content, status, priority: "medium" }]
  })
  // DSH sessions have no product session row, so the FK-backed todo table
  // cannot store them. Publish the product event directly; history reads
  // recompute the latest todo/write from the DSH event log instead.
  publish(directory, [[Todo.Event.Updated, { sessionID, todos }]])
}

/**
 * Read one session's changed files from the runtime and publish them as the
 * product's `session.diff` event (M10-C-1).
 *
 * A failed read is logged and dropped: the diff panel keeps its previous
 * content and the next announcement refreshes it again.
 */
async function publishWorkspaceChanges(runtime: AgentRuntime, directory: string, octoSessionID: string, dshSessionID: string) {
  try {
    const diffs = await readSessionDiff(runtime.control, dshSessionID)
    publish(directory, [[Session.Event.Diff, { sessionID: octoSessionID, diff: diffs }]])
  } catch (error) {
    log.warn("runtime event bridge could not read the workspace changes", { session: dshSessionID, error: String(error) })
  }
}

/** Assistant info for a provisional streaming row (same shape as the history projection). */
function assistantInfo(
  runtime: AgentRuntime,
  sessionID: string,
  messageID: string,
  directory: string,
  time: number,
  parentID?: string,
  created = time,
  agent?: string,
) {
  const [row] = toWithParts(
    [
      {
        type: "assistant/message",
        seq: 0,
        time,
        data: {
          message: {
            id: messageID,
            source: { kind: "model", provider: runtime.provider, model: runtime.model },
            content: [],
          },
        },
      },
    ],
    sessionID,
    { directory, ...(agent === undefined ? {} : { agent }) },
  )
  // The product builds the transcript as a parent/child tree. A provisional
  // assistant row without its real user parent is dropped as an orphan, so
  // bind it to the latest committed user message.
  if (parentID) (row!.info as { parentID?: string }).parentID = parentID
  ;(row!.info as { time?: { created: number; completed: number } }).time = { created, completed: time }
  return row!.info
}

function emptyPart(sessionID: string, messageID: string, index: number, type: "text" | "reasoning", time: number) {
  return {
    id: `prt_${messageID}_${index}`,
    sessionID,
    messageID,
    type,
    text: "",
    time: { start: time, end: time },
  } as unknown as MessageV2.Part
}

type StreamState = {
  messageID: string
  attemptID: string
  parts: Map<string, { id: string }>
  deltas: number
}

/**
 * Bridge DSH runtime events onto the product event bus (review §3.4).
 *
 * History reads and live events share one projection: every committed message is
 * materialized with `toWithParts`, so the ids in `message.updated` /
 * `message.part.updated` are exactly the ids a later history request returns.
 *
 * Live streaming: DSH publishes `agent/assistant-stream` chunks in-process
 * (R-42) before the message is committed, but the durable message id is only
 * known at commit. The bridge streams into a provisional message id and removes
 * it when the committed row arrives; the committed row then carries the
 * authoritative ids. If no live chunk arrived (older runtime / control stream
 * unavailable) the durable `stream` records are replayed as catch-up deltas
 * instead, preserving the previous behaviour.
 */
export function attachRuntimeEventBridge(runtime: AgentRuntime) {
  const streams = new Map<string, StreamState>()
  /**
   * Attempts whose committed message has already been published while the
   * control-plane stream may still deliver its frames (the SDK notification can
   * beat the loopback SSE). Drop those late chunks; a new turn clears the marks.
   *
   * Keyed per attempt, not per session: DSH runs several attempts inside one
   * turn and each one commits its own assistant message, so a session-wide mark
   * muted every attempt after the first — the final answer of a turn only
   * appeared on commit (eleventh review B13).
   */
  const committed = new Set<string>()
  const committedKey = (sessionId: string, attemptId: string) => `${sessionId}\0${attemptId}`
  /**
   * Chunk frames already delivered per session (AT-05).
   *
   * DSH allocates a fresh `revision` for every emitted frame from one counter
   * per attached session and an `index` per chunk inside an attempt, so
   * `(attemptId, revision, index)` identifies exactly one frame. The same frame
   * delivered twice — a control-plane reconnect replaying it, or one frame
   * published twice — must not append its text twice. A frame that carries
   * neither number is never deduplicated: it cannot be told apart from a
   * legitimate repeat of the same text.
   */
  const deliveredFrames = new Map<string, Set<string>>()
  const rememberFrame = (sessionId: string, attemptId: string, frameRevision: number, frameIndex: number) => {
    let frames = deliveredFrames.get(sessionId)
    if (!frames) deliveredFrames.set(sessionId, (frames = new Set()))
    const key = `${attemptId}\0${frameRevision}\0${frameIndex}`
    if (frames.has(key)) return false
    frames.add(key)
    if (frames.size > 5_000) {
      for (const old of frames) {
        frames.delete(old)
        if (frames.size <= 2_500) break
      }
    }
    return true
  }
  /** Attempt ids seen per session, so a turn can clear exactly its own marks. */
  const committedAttempts = new Map<string, Set<string>>()
  /**
   * Sessions whose live stream is expired until the next attempt or turn starts
   * (M9-38). An assistant commit that lands while no live row exists settles an
   * attempt this bridge never saw, so a per-attempt mark cannot match its late
   * frames — not even the empty-attempt mark, because the frames carry an
   * attempt id. Every frame of such a session is noise: the authoritative row is
   * already on the bus.
   *
   * The mark is armed only when the commit carries its durable position (DSH
   * persists `assistant/message` as `{ message, turn, step }`, all required).
   * Without a position a replayed frame and a new attempt are indistinguishable,
   * so the legacy per-attempt mark stands alone and a second attempt of the same
   * turn keeps streaming (B13-1).
   *
   * The mark is lifted only by positive evidence that a new attempt began:
   * a durable `turn.started` / `step.started` of a later `seq` (same ordered log
   * as the commit), or an `attempt.start` frame whose turn/step is strictly
   * after the settled one — a control-plane frame carries no cursor and a
   * reconnect replays it, so a frame alone must not lift the mark.
   */
  const staleStreams = new Map<string, { seq: number; turn: number; step: number }>()
  /** Lift an expired-stream mark when a durable event proves a later position. */
  const liftStale = (sessionId: string, seq: number) => {
    const stale = staleStreams.get(sessionId)
    if (stale && seq > stale.seq) staleStreams.delete(sessionId)
  }
  /**
   * Tool calls of each session, by call id. Keyed per session on purpose: a
   * call id is only unique inside one session, so a global map let a parent
   * and a child session overwrite each other's arguments (B05).
   */
  const toolCalls = new Map<string, Map<string, { name: string; input: string; startedAt: number; turn?: number; step?: number }>>()
  /**
   * The attempt a tool call started under, bound when the call starts. The
   * result is written against this binding — never against whatever claim
   * happens to be active when the result arrives (B05).
   */
  const callBindings = new Map<string, Map<string, { planId: string; stepId: string; fence: number; octoSessionID: string }>>()

  const sessionCalls = (sessionId: string) => {
    let calls = toolCalls.get(sessionId)
    if (!calls) toolCalls.set(sessionId, (calls = new Map()))
    return calls
  }
  const sessionBindings = (sessionId: string) => {
    let bindings = callBindings.get(sessionId)
    if (!bindings) callBindings.set(sessionId, (bindings = new Map()))
    return bindings
  }

/**
 * Quota / network failures: the turn may succeed later unchanged.
 *
 * Reading the whole serialized reason once flagged permanent failures as
 * transient (a token count containing "429", an exit code, an id), and reading
 * only the top level missed every real DSH failure, whose payload is
 * `{ kind: "error", error: LlmFailure }`. The rules below are deliberately
 * narrow:
 *
 * - the numeric status/code decides: 408/429/5xx are transient, every other 4xx
 *   is permanent (a context-length or policy error must not be retried);
 * - `providerRetryAfterMs` means the provider asked for a delay: transient;
 * - the message only contributes network-level words that cannot collide with
 *   business text ("429 tokens" must not read as a rate limit);
 * - anything unclassifiable is **not** transient: a real failure must never be
 *   silently retried.
 */
function isTransientFailure(reason: Record<string, unknown>) {
  const failure = asRecord(reason.error)
  const codes = [reason.code, failure.code]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toLowerCase())
  const statuses = [reason.status, failure.status].filter((value): value is number => typeof value === "number")
  const messages = [reason.message, failure.message]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toLowerCase())
  // Billing and policy failures are permanent even though they mention quota.
  if (codes.some((code) => code.includes("insufficient_quota") || code.includes("billing"))) return false
  if (typeof failure.providerRetryAfterMs === "number" && failure.providerRetryAfterMs > 0) return true
  for (const status of statuses) {
    if (status === 408 || status === 429 || status >= 500) return true
    if (status >= 400) return false
  }
  if (codes.some((code) => /\b(408|429|503)\b/.test(code) || code.includes("rate_limit") || code.includes("ratelimit")))
    return true
  // DSH reports a throttled provider as `{ code: "MODEL_ERROR", message: "Rate
  // limit reached for requests" }` — no status, a generic code — so the
  // rate-limit signal only exists in the message. The phrases below are
  // unambiguous enough not to collide with business text, and a misclassified
  // permanent failure is bounded by the wait cap in the state machine.
  return messages.some((message) =>
    [
      "econnreset",
      "econnrefused",
      "etimedout",
      "fetch failed",
      "socket hang up",
      "network error",
      "rate limit",
      "rate_limit",
      "ratelimit",
      "too many requests",
      "overloaded",
      "service unavailable",
    ].some((word) => message.includes(word)),
  )
}

/** How long a plan waits before it is continued again, and how often it may. */
const TRANSIENT_RETRY_MS = 60_000
const TRANSIENT_MAX_RETRY_MS = 10 * 60_000

/**
 * Mark the plan as waiting out a transient provider failure, or leave it alone
 * when the failure is permanent or the plan already waited too often — an
 * unbounded wait/retry loop would keep a broken plan alive forever.
 */
function markTransientWait(planId: string, reason: Record<string, unknown>) {
  const failure = asRecord(reason.error)
  const asked = typeof failure.providerRetryAfterMs === "number" ? failure.providerRetryAfterMs : undefined
  const retryAt = Date.now() + Math.min(Math.max(asked ?? TRANSIENT_RETRY_MS, TRANSIENT_RETRY_MS), TRANSIENT_MAX_RETRY_MS)
  // The cap on consecutive waits lives in the state machine itself.
  TaskPlan.markWaiting(planId, JSON.stringify(reason).slice(0, 200), retryAt)
}

/**
 * The exit code the executor really reported (M2).
 *
 * DSH's `tool/result` message carries no structured exit code: the shell tool
 * renders it as a trailing `[exit code: N]` marker, and only for a non-zero
 * exit — a clean run has no marker at all. So, in order of trust:
 *
 *  1. `message.metadata.exitCode` — what host-side tools report;
 *  2. `meta.exitCode` — a tool's structured presentation payload, when present;
 *  3. the bash renderer's own trailing marker. Its absence on a non-error bash
 *     result is DSH's rendering of a clean exit.
 *
 * A command whose output merely *contains* such a line cannot fake success: a
 * non-zero exit appends DSH's own marker last, and a signal kill yields no exit
 * code at all. Anything else stays unknown, so it can never be command evidence.
 */
function readExitCode(
  event: { meta?: unknown },
  toolName: string | undefined,
  message: { content?: unknown; isError?: boolean; metadata?: Record<string, unknown> },
): number | undefined {
  if (typeof message.metadata?.exitCode === "number") return message.metadata.exitCode as number
  const meta = event.meta
  if (typeof meta === "object" && meta !== null && typeof (meta as { exitCode?: unknown }).exitCode === "number") {
    return (meta as { exitCode: number }).exitCode
  }
  if (toolName !== "bash" || message.isError === true) return undefined
  const text = Array.isArray(message.content)
    ? message.content
        .map((part) => (typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
        .join("\n")
    : String(message.content ?? "")
  if (/\[killed by signal: [^\]\n]+\]\s*$/.test(text)) return undefined
  const marker = /\[exit code: (\d+)\]\s*$/.exec(text)
  return marker?.[1] === undefined ? 0 : Number(marker[1])
}

  /**
   * Bind a tool call to the attempt it belongs to. Only an unambiguous claim is
   * accepted: one active claim for the executing session, or the claim whose
   * DSH turn/step matches the call. Anything else records no evidence instead
   * of guessing.
   */
  const bindCall = (
    sessionId: string,
    call: { callId: string; startedAt: number; turn?: number; step?: number },
  ) => {
    const mapping = RuntimeSessionMap.get(sessionId)
    if (!mapping) return
    const claims = TaskPlan.claimsForSession(mapping.octoSessionID).filter((claim) => claim.claimedAt <= call.startedAt)
    // Narrow from the most specific correlation to the least, and refuse only
    // when it stays ambiguous: a claim is usually taken in an earlier step of
    // the same turn than the tool call it authorizes, so an exact step match
    // cannot be required.
    const byStep = call.turn === undefined ? [] : claims.filter((claim) => claim.turn === call.turn && claim.step === call.step)
    const byTurn = call.turn === undefined ? [] : claims.filter((claim) => claim.turn === call.turn)
    // A claim is usually taken in an earlier step of the same turn than the
    // tool call it authorizes, so an exact step match cannot be required: a
    // single claim taken before the call binds it. With two claims both
    // preceding the call the attribution is a guess (the model may claim two
    // ready steps and then run the first one's command), so that case — like
    // two claims in the same step — is refused: evidence is never guessed.
    const preceding =
      call.turn === undefined || call.step === undefined
        ? []
        : byTurn.filter((claim) => claim.step !== undefined && claim.step <= (call.step ?? Number.MAX_SAFE_INTEGER))
    // Only a single claim taken before the call is unambiguous. With two claims
    // both preceding the call the newest one is a guess — the tool call may
    // belong to the older step (a model may claim two ready steps and then run
    // the first one's command) — so that case is refused, as before.
    const candidates: ActiveClaim[] =
      byStep.length === 1
        ? byStep
        : preceding.length === 1
          ? preceding
          : byTurn.length === 1
            ? byTurn
            : claims.length === 1
              ? claims
              : []
    if (candidates.length !== 1) return
    const claim = candidates[0]!
    sessionBindings(sessionId).set(call.callId, {
      planId: claim.planId,
      stepId: claim.stepId,
      fence: claim.fence,
      octoSessionID: mapping.octoSessionID,
    })
  }
  const lastUser = new Map<string, string>()
  /** Last committed assistant event of each session, for live tool-part updates. */
  const prefixes = new Map<string, { event: unknown; id: string }>()
  const activeAssistantEvent = new Map<string, unknown>()
  /** Whether the last committed assistant message already carried an error. */
  const lastAssistantHadError = new Map<string, boolean>()
  /**
   * DSH-shaped tool events of the current step, per session. They are folded
   * into the assistant row at commit time so the live row carries the same
   * tool parts as the history projection (ninth review P1-16).
   */
  const turnToolEvents = new Map<string, Array<{ type: string; time: number; data: Record<string, unknown> }>>()
  /** Raw compaction events plus the checkpoint user message, replayed until the continuation commits. */
  const compactionEvents = new Map<string, unknown[]>()
  /** Input tokens (input + cache read/write) of each session's last committed request. */
  const lastUsageTokens = new Map<string, number>()
  /** M13: DSH command/run + command/done events, projected into command bubbles. */
  const commandEvents = new Map<string, unknown[]>()
  /** Last DSH status seen per session, to avoid duplicate/initial-idle product events. */
  const runtimeStatuses = new Map<string, "running" | "idle">()
  /** DSH approval ids awaiting a decision, per session (approval/asked/decided). */
  const pendingApprovals = new Map<string, Set<string>>()
  /** DSH's own last turn/end kind, per session; cleared when a new turn starts. */
  const lastTurnEnd = new Map<string, { turn?: number; kind?: string; at?: number }>()
  /** DSH event time of the latest committed user message (turn start for the UI). */
  const lastUserTime = new Map<string, number>()
  /**
   * Time of the last user/assistant/tool event of a session — the same boundary
   * the history projection advances (B13). The live path used to project every
   * commit with the *turn* boundary, so a later assistant row of the same turn
   * got a different `created` live than from history.
   */
  const lastBoundary = new Map<string, number>()
  /**
   * `created` of the last row published for a session. Each committed event is
   * projected on its own, so without this the first assistant row of a turn
   * lands on its user row's `created`; consumers break that tie by id (DSH ids
   * are UUIDs) and the assistant row then sorts before its user row and
   * disappears from the turn.
   */
  const lastRowCreated = new Map<string, number>()
  /** Last event seen per session, so an idle session's state can expire (M10-A-3). */
  const sessionActivity = new Map<string, number>()

  /**
   * Every per-session container of this bridge (M10-A-3). A deleted or expired
   * session must leave nothing behind in any of them — including the expired
   * stream mark of M9-38 and the committed-attempt marks.
   */
  const perSession: Array<Map<string, unknown>> = [
    streams,
    deliveredFrames,
    committedAttempts,
    staleStreams,
    toolCalls,
    callBindings,
    lastUser,
    activeAssistantEvent,
    prefixes,
    lastAssistantHadError,
    turnToolEvents,
    compactionEvents,
    lastUsageTokens,
    commandEvents,
    runtimeStatuses,
    pendingApprovals,
    lastTurnEnd,
    lastUserTime,
    lastBoundary,
    lastRowCreated,
    sessionActivity,
  ]
  const forgetSession = (sessionId: string) => {
    for (const container of perSession) container.delete(sessionId)
    for (const key of [...committed]) if (key.startsWith(`${sessionId}\0`)) committed.delete(key)
  }
  const bridgeState: BridgeState = {
    sessions: () => [...new Set(perSession.flatMap((container) => [...container.keys()]))],
    forget: forgetSession,
    sweep: (cutoff) => {
      const expired = [...sessionActivity].filter(([, at]) => at < cutoff).map(([sessionId]) => sessionId)
      for (const sessionId of expired) forgetSession(sessionId)
      return expired.length
    },
    activity: (sessionId) => {
      const calls = toolCalls.get(sessionId)
      const pending = pendingApprovals.get(sessionId)?.size ?? 0
      const ended = lastTurnEnd.get(sessionId)
      if (calls === undefined && pending === 0 && ended === undefined) return undefined
      return {
        openToolCalls: calls === undefined ? [] : [...calls].map(([callId, call]) => ({ callId, name: call.name })),
        pendingApprovals: pending,
        ...(ended === undefined ? {} : { lastTurnEnd: ended }),
      }
    },
  }

  const projectionOptions = (mapping: { dshSessionID: string; directory: string; agent?: string }) => ({
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    after: lastRowCreated.get(mapping.dshSessionID) ?? 0,
    resolveSessionID: (dshSessionID: string) => RuntimeSessionMap.get(dshSessionID)?.octoSessionID,
    // A compaction transaction is projected on its own, so the post-compaction
    // estimate needs the routed usage of the request before it.
    ...(lastUsageTokens.has(mapping.dshSessionID) ? { usageBaseline: lastUsageTokens.get(mapping.dshSessionID) } : {}),
  })

  const rememberRows = (sessionID: string, rows: readonly MessageV2.WithParts[]) => {
    for (const row of rows) {
      lastRowCreated.set(sessionID, Math.max(lastRowCreated.get(sessionID) ?? 0, row.info.time.created))
    }
  }

  const removeProvisional = (directory: string, sessionID: string, messageID: string) =>
    publish(directory, [[MessageV2.Event.Removed, { sessionID, messageID }]])

  const rowEvents = (rows: readonly MessageV2.WithParts[]) => {
    const events: Array<readonly [unknown, unknown]> = []
    for (const row of rows) {
      events.push([MessageV2.Event.Updated, { sessionID: row.info.sessionID, info: row.info }])
      for (const part of row.parts) {
        events.push([
          MessageV2.Event.PartUpdated,
          { sessionID: row.info.sessionID, part, time: row.info.time.created },
        ])
      }
    }
    return events
  }

  const publishRows = (directory: string, rows: readonly MessageV2.WithParts[]) => {
    publish(directory, rowEvents(rows))
  }

  /**
   * Publish one finished compaction transaction: its rows, the product's
   * `session.compacted` on success, and `session.compaction.estimated` for every
   * complete post-compaction estimate (the context ring reads it). The
   * estimate's limit comes from the workspace's model catalog, so the rows are
   * enriched first — inside the directory's publish queue, which keeps the
   * order with the surrounding row events.
   */
  const publishCompactionRows = (directory: string, octoSessionID: string, rows: MessageV2.WithParts[]) => {
    if (rows.length === 0) return
    enqueuePublish(directory, async () => {
      const enriched = await withCompactionEstimates(directory, rows)
      const events = rowEvents(enriched)
      const compacted = enriched.some(
        (row) =>
          row.info.role === "assistant" &&
          (row.info as { summary?: boolean }).summary === true &&
          (row.info as { finish?: string }).finish === "stop" &&
          (row.info as { error?: unknown }).error === undefined,
      )
      if (compacted) events.push([SessionCompaction.Event.Compacted, { sessionID: octoSessionID }])
      for (const estimate of compactionEstimates(enriched)) {
        events.push([SessionCompaction.Event.Estimated, { sessionID: octoSessionID, ...estimate }])
      }
      await publishNow(directory, events)
    })
  }

  const detach = runtime.onAnyEvent((event) => {
    // Any event proves the session is alive; the idle sweep reads this.
    sessionActivity.set(event.sessionId, Date.now())
    if (event.type === "turn.started") {
      for (const attempt of committedAttempts.get(event.sessionId) ?? []) {
        committed.delete(committedKey(event.sessionId, attempt))
      }
      committedAttempts.delete(event.sessionId)
      liftStale(event.sessionId, event.seq)
      turnToolEvents.delete(event.sessionId)
      compactionEvents.delete(event.sessionId)
      prefixes.delete(event.sessionId)
      activeAssistantEvent.delete(event.sessionId)
      lastAssistantHadError.delete(event.sessionId)
      pendingApprovals.delete(event.sessionId)
      lastTurnEnd.delete(event.sessionId)
      // Claims made in this turn record the position, so a later tool call can
      // be tied to the attempt that started it (M2).
      RuntimeTurns.set(event.sessionId, event.turn, 0)
      return
    }
    if (event.type === "step.started") {
      // A step that starts after the settled commit belongs to a live attempt.
      liftStale(event.sessionId, event.seq)
      RuntimeTurns.set(event.sessionId, event.turn, event.step)
      return
    }
    if (event.type === "attempt.start") {
      // Only a frame that is strictly after the settled position starts a new
      // attempt; a replayed frame of the settled attempt must not lift the mark.
      const stale = staleStreams.get(event.sessionId)
      if (stale && (event.turn > stale.turn || (event.turn === stale.turn && event.step > stale.step))) {
        staleStreams.delete(event.sessionId)
      }
      return
    }
    if (event.type === "session.status") {
      const mapping = RuntimeSessionMap.get(event.sessionId)
      if (!mapping) return
      const previous = runtimeStatuses.get(event.sessionId)
      if (previous === event.status) return
      runtimeStatuses.set(event.sessionId, event.status)
      if (event.status === "idle" && previous === undefined) return
      publishStatus(mapping.directory, mapping.octoSessionID, event.status === "running" ? "busy" : "idle")
      return
    }
    if (event.type === "raw") {
      if (event.eventType === "approval/asked" || event.eventType === "approval/decided") {
        const data = asRecord(event.data)
        const id = typeof data.id === "string" ? data.id : undefined
        const set = pendingApprovals.get(event.sessionId) ?? new Set<string>()
        if (event.eventType === "approval/asked") set.add(id ?? `seq:${event.seq}`)
        else if (id === undefined) set.clear()
        else set.delete(id)
        if (set.size > 0) pendingApprovals.set(event.sessionId, set)
        else pendingApprovals.delete(event.sessionId)
      }
      const mapping = RuntimeSessionMap.get(event.sessionId)
      if (!mapping) return
      if (event.eventType === "todo/write") {
        publishTodos(mapping.directory, mapping.octoSessionID, asRecord(event.data).todos)
        return
      }
      if (event.eventType === "command/run" || event.eventType === "command/done") {
        const list = commandEvents.get(event.sessionId) ?? []
        list.push({ type: event.eventType, seq: event.seq, time: Date.now(), data: asRecord(event.data) })
        commandEvents.set(event.sessionId, list.slice(-500))
        const rows = toWithParts(list, mapping.octoSessionID, projectionOptions(mapping))
        rememberRows(event.sessionId, rows)
        publishRows(mapping.directory, rows)
        return
      }
      if (event.eventType === "workspace/changes") {
        // M10-C-1: DSH announces one changed-file summary per top-level turn;
        // the summary itself is served by the `workspaceChanges` service, so the
        // product diff panel is refreshed from the runtime instead of waiting
        // for the next explicit read.
        void publishWorkspaceChanges(runtime, mapping.directory, mapping.octoSessionID, event.sessionId)
        return
      }
      if (
        event.eventType === "compaction/start" ||
        event.eventType === "compaction/summary" ||
        event.eventType === "compaction/end"
      ) {
        const list = compactionEvents.get(event.sessionId) ?? []
        list.push({ type: event.eventType, seq: event.seq, time: Date.now(), data: asRecord(event.data) })
        compactionEvents.set(event.sessionId, list)
        if (event.eventType === "compaction/end") {
          const rows = toWithParts(list, mapping.octoSessionID, projectionOptions(mapping))
          rememberRows(event.sessionId, rows)
          publishCompactionRows(mapping.directory, mapping.octoSessionID, rows)
        }
      }
      return
    }
    if (event.type === "part.delta") {
      const mapping = RuntimeSessionMap.get(event.sessionId)
      if (!mapping) return
      const attemptID = String((event as { attemptId?: string }).attemptId ?? "")
      // The attempt a commit settled never streams again: its authoritative row
      // is already on the bus. This holds even while another attempt of the turn
      // is live — otherwise a late frame would evict that live row and rebuild a
      // provisional one for an attempt that is already committed.
      if (committed.has(committedKey(event.sessionId, attemptID))) return
      // A commit without prior live chunks means the stream lost the race and
      // the settled attempt is unknown, so every frame is late until the next
      // attempt or turn starts (M9-38).
      if (staleStreams.has(event.sessionId)) return
      // AT-05: the same frame delivered twice is one chunk, not two — dropping
      // it here keeps the text from being appended twice. Frames without a frame
      // revision/index are never deduplicated (see `deliveredFrames`).
      const frameRevision = asNumber((event as { revision?: unknown }).revision)
      const frameIndex = asNumber((event as { index?: unknown }).index)
      if (
        frameRevision !== undefined &&
        frameIndex !== undefined &&
        !rememberFrame(event.sessionId, attemptID, frameRevision, frameIndex)
      )
        return
      const chunk = (event as { chunk?: { type?: string; index?: number; text?: string } }).chunk
      if (!chunk || (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta")) return
      const type = chunk.type === "text-delta" ? "text" : "reasoning"
      const index = Number(chunk.index ?? 0)
      const time = Date.now()

      let state = streams.get(event.sessionId)
      if (!state || state.attemptID !== attemptID) {
        if (state) {
          removeProvisional(mapping.directory, mapping.octoSessionID, state.messageID)
          streams.delete(event.sessionId)
        }
        const messageID = `msg_stream_${attemptID || `${event.sessionId}_${time}`}`
        state = { messageID, attemptID, parts: new Map(), deltas: 0 }
        // Keyed by the DSH session id, like every read below: the product id
        // differs from it for forked and DSH-native sessions (ninth review P0-04).
        streams.set(event.sessionId, state)
        publish(mapping.directory, [
          [
            MessageV2.Event.Updated,
            {
              sessionID: mapping.octoSessionID,
              info: assistantInfo(
                runtime,
                mapping.octoSessionID,
                messageID,
                mapping.directory,
                time,
                lastUser.get(event.sessionId),
                // Strictly after the user row, like the committed projection.
                (lastUserTime.get(event.sessionId) ?? time) + 1,
                mapping.agent,
              ),
            },
          ],
        ])
      }

      const key = `${type}:${index}`
      if (!state.parts.has(key)) {
        state.parts.set(key, { id: `prt_${state.messageID}_${index}` })
        publish(mapping.directory, [
          [
            MessageV2.Event.PartUpdated,
            {
              sessionID: mapping.octoSessionID,
              part: emptyPart(mapping.octoSessionID, state.messageID, index, type, time),
              time,
            },
          ],
        ])
      }
      const delta = String(chunk.text ?? "")
      if (delta.length === 0) return
      state.deltas += 1
      publish(mapping.directory, [
        [
          MessageV2.Event.PartDelta,
          {
            sessionID: mapping.octoSessionID,
            messageID: state.messageID,
            partID: state.parts.get(key)!.id,
            field: "text",
            delta,
          },
        ],
      ])
      return
    }

    if (event.type === "attempt.end") {
      const state = streams.get(event.sessionId)
      if (!state) return
      // A failed attempt may end without a committed message; do not leave a
      // ghost streaming row behind if the commit never arrives.
      const timer = setTimeout(() => {
        const current = streams.get(event.sessionId)
        if (current !== state) return
        const mapping = RuntimeSessionMap.get(event.sessionId)
        if (mapping) removeProvisional(mapping.directory, mapping.octoSessionID, state.messageID)
        streams.delete(event.sessionId)
      }, 5_000)
      timer.unref?.()
      return
    }

    if (event.type === "tool.called") {
      if (typeof event.time === "number") lastBoundary.set(event.sessionId, event.time)
      const call = {
        name: event.name,
        input: event.arguments,
        startedAt: Date.now(),
        ...(event.turn === undefined ? {} : { turn: event.turn }),
        ...(event.step === undefined ? {} : { step: event.step }),
      }
      sessionCalls(event.sessionId).set(event.callId, call)
      // Bind now: by the time the result arrives the session may be running a
      // different attempt (B05).
      bindCall(event.sessionId, { callId: event.callId, ...call })
      const list = turnToolEvents.get(event.sessionId) ?? []
      list.push({
        type: "tool/call",
        // The durable event time, so a row projected live carries the same
        // `created` as the same log read from history (B13).
        time: event.time ?? Date.now(),
        data: { callId: event.callId, name: event.name, arguments: event.arguments },
      })
      turnToolEvents.set(event.sessionId, list)
      return
    }
    if (event.type === "tool.result") {
      const list = turnToolEvents.get(event.sessionId) ?? []
      const resultMessage = (event as { message?: unknown }).message
      const record = (resultMessage ?? {}) as Record<string, unknown>
      const rawMeta = (event as { meta?: unknown }).meta
      list.push({
        type: "tool/result",
        time: event.time ?? Date.now(),
        // The memory projection keys tool results by `message.toolCallId`.
        data: {
          message: { toolCallId: event.callId, ...record },
          ...(rawMeta === undefined ? {} : { meta: rawMeta }),
        },
      })
      turnToolEvents.set(event.sessionId, list)
      const mapping = RuntimeSessionMap.get(event.sessionId)
      const assistantEvent = activeAssistantEvent.get(event.sessionId)
      // The committed assistant row already carries running tool parts (its
      // message content advertises every tool call). As each result arrives,
      // re-project that row and publish the updated tool parts so the UI moves
      // running → completed without waiting for the next assistant commit.
      if (mapping !== undefined && assistantEvent !== undefined) {
        const rows = toWithParts([assistantEvent, ...list], mapping.octoSessionID, projectionOptions(mapping))
        const updates: Array<readonly [unknown, unknown]> = []
        for (const row of rows) {
          if (row.info.role !== "assistant") continue
          for (const part of row.parts) {
            if (part.type !== "tool") continue
            updates.push([
              MessageV2.Event.PartUpdated,
              { sessionID: mapping.octoSessionID, part, time: row.info.time.created },
            ])
          }
        }
        publish(mapping.directory, updates)
      }
      if (typeof event.time === "number") lastBoundary.set(event.sessionId, event.time)
      const call = sessionCalls(event.sessionId).get(event.callId)
      if (mapping !== undefined) {
        const content = record.content
        captureScheduledResources(mapping.octoSessionID, call?.name ?? "tool", {
          content: Array.isArray(content)
            ? content
            : typeof content === "string"
              ? [{ type: "text", text: content }]
              : [],
          isError: record.isError === true,
          ...(record.structuredContent === undefined ? {} : { structuredContent: record.structuredContent }),
        })
      }
      // Release the cached call whether or not this session tracks evidence.
      sessionCalls(event.sessionId).delete(event.callId)
      // Plan control tools (`octo_plan_*`) are not work: recording them would
      // let a completion attempt become the evidence for its own step.
      if (call?.name.startsWith("octo_plan_")) {
        callBindings.get(event.sessionId)?.delete(event.callId)
        return
      }
      const bindings = callBindings.get(event.sessionId)
      let binding = bindings?.get(event.callId)
      bindings?.delete(event.callId)
      if (!binding && call) {
        // The claim or the session mapping may only have become visible after
        // the call started (a delegated child session). Bind late, still
        // against the attempt that was live when the call started.
        bindCall(event.sessionId, { callId: event.callId, ...call })
        binding = callBindings.get(event.sessionId)?.get(event.callId)
        callBindings.get(event.sessionId)?.delete(event.callId)
      }
      if (!mapping || !binding) return
      const message = (event as {
        message?: { content?: unknown; isError?: boolean; metadata?: Record<string, unknown> }
      }).message ?? {}
      const parsed = (() => {
        try {
          return JSON.parse(call?.input ?? "{}") as Record<string, unknown>
        } catch {
          return {}
        }
      })()
      const command = typeof parsed.command === "string" ? parsed.command : typeof parsed.cmd === "string" ? parsed.cmd : undefined
      // Only a real exit code counts. A general tool result — or an error
      // without one — must not be recorded as a successful command (M2).
      const exitCode = readExitCode(event, call?.name, message)
      const output = Array.isArray(message.content)
        ? message.content
            .map((part) => (typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
            .join("\n")
        : String(message.content ?? "")
      Evidence.record({
        planId: binding.planId,
        stepId: binding.stepId,
        sessionID: binding.octoSessionID,
        fence: binding.fence,
        tool: call?.name ?? "tool",
        ...(command === undefined ? {} : { command }),
        ...(exitCode === undefined ? {} : { exitCode }),
        output,
      })
      return
    }

    if (event.type === "turn.ended") {
      prefixes.delete(event.sessionId)
      const reason = asRecord((event as { reason?: unknown }).reason)
      const kind = typeof reason.kind === "string" ? reason.kind : ""
      lastTurnEnd.set(event.sessionId, {
        ...(typeof event.turn === "number" ? { turn: event.turn } : {}),
        ...(kind.length > 0 ? { kind } : {}),
        at: typeof event.time === "number" ? event.time : Date.now(),
      })
      pendingApprovals.delete(event.sessionId)
      const mapping = RuntimeSessionMap.get(event.sessionId)
      if (!mapping) return
      // AT19: a quota or network failure is a wait, not a failure. The plan
      // keeps its goal and checkpoint and is continued again after a backoff;
      // nothing is failed and no limit is worked around.
      if (kind === "error" && isTransientFailure(reason)) {
        // One wait per plan: a session may hold several claims of the same
        // plan, and marking it twice would open two generations.
        for (const planId of new Set(TaskPlan.claimsForSession(mapping.octoSessionID).map((claim) => claim.planId))) {
          markTransientWait(planId, reason)
        }
      }
      if (
        (kind === "error" || kind === "aborted" || kind === "interrupted") &&
        lastAssistantHadError.get(event.sessionId) !== true
      ) {
        const errorRows = toWithParts(
          [
            {
              type: "turn/end",
              seq: event.seq,
              time: Date.now(),
              data: { reason: (event as { reason?: unknown }).reason },
            },
          ],
          mapping.octoSessionID,
          { ...projectionOptions(mapping), parentID: lastUser.get(event.sessionId) },
        )
        rememberRows(event.sessionId, errorRows)
        for (const row of errorRows) {
          publish(mapping.directory, [
            [MessageV2.Event.Updated, { sessionID: mapping.octoSessionID, info: row.info }],
            ...row.parts.map(
              (part) =>
                [
                  MessageV2.Event.PartUpdated,
                  { sessionID: mapping.octoSessionID, part, time: row.info.time.created },
                ] as const,
            ),
          ])
        }
      }
      return
    }

    if (event.type !== "message.committed" || event.event === undefined) return
    const mapping = RuntimeSessionMap.get(event.sessionId)
    if (!mapping) return
    // Only the assistant settlement suppresses late chunks. System/user message
    // commits happen before the assistant stream and must not mute it.
    const state = streams.get(event.sessionId)
    if ((event.event as { type?: string }).type === "assistant/message") {
      // Mark the attempt this commit settles (the one currently streaming).
      const attempt = state?.attemptID ?? ""
      committed.add(committedKey(event.sessionId, attempt))
      const attempts = committedAttempts.get(event.sessionId) ?? new Set<string>()
      attempts.add(attempt)
      committedAttempts.set(event.sessionId, attempts)
      // No live row: the settled attempt was never seen, so a per-attempt mark
      // cannot match its late frames. Expire the session's stream instead.
      if (!state) {
        const data = asRecord((event.event as { data?: unknown }).data)
        const turn = asNumber(data.turn)
        const step = asNumber(data.step)
        if (turn !== undefined && step !== undefined) {
          staleStreams.set(event.sessionId, { seq: event.seq, turn, step })
        }
      }
    }
    const live = (state?.deltas ?? 0) > 0
    if (state) streams.delete(event.sessionId)

    const innerType = (event.event as { type?: string }).type
    if (innerType === "assistant/message") {
      const usage = asRecord(asRecord((event.event as { data?: unknown }).data).usage)
      const tokens =
        (asNumber(usage.inputTokens) ?? 0) + (asNumber(usage.cacheReadTokens) ?? 0) + (asNumber(usage.cacheWriteTokens) ?? 0)
      if (tokens > 0) lastUsageTokens.set(event.sessionId, tokens)
    }
    if (innerType === "user/message") {
      const eventData = asRecord((event.event as { data?: unknown }).data)
      const source = asRecord(eventData.source)
      if (isConversationUserEvent(event.event)) {
        const data = (event.event as { data?: { id?: string; message?: { id?: string } } }).data
        const id = data?.id ?? data?.message?.id
        if (typeof id === "string" && id.length > 0) lastUser.set(event.sessionId, id.startsWith("msg") ? id : `msg_${id}`)
        const time = (event.event as { time?: number }).time
        if (typeof time === "number") lastUserTime.set(event.sessionId, time)
        lastAssistantHadError.set(event.sessionId, false)
        compactionEvents.delete(event.sessionId)
      } else if (source.kind === "compact-checkpoint") {
        const list = compactionEvents.get(event.sessionId) ?? []
        list.push(event.event)
        compactionEvents.set(event.sessionId, list)
      }
    }
    const raw = event.event as { data?: { stream?: unknown[] }; time?: number }
    const stream = innerType !== "assistant/attempt" && Array.isArray(raw?.data?.stream) ? raw.data.stream : []
    // A live commit carries only the assistant message; seed the projection with
    // the user message time so the turn duration is not "0 秒" and the real user
    // parent id. Tool events from the previous step were already applied to that
    // step's assistant row; only out-of-order events are folded into this row.
    const hadActiveAssistant = activeAssistantEvent.has(event.sessionId)
    const toolEvents =
      innerType === "assistant/message" && !hadActiveAssistant ? (turnToolEvents.get(event.sessionId) ?? []) : []
    const replayCompaction =
      innerType === "assistant/message" ? (compactionEvents.get(event.sessionId) ?? []) : []
    const committedTime = Number(asRecord(event.event).time)
    const prefix = innerType === "assistant/message" ? prefixes.get(event.sessionId) : undefined
    const rows = toWithParts(
      [...replayCompaction, ...toolEvents, ...(prefix ? [prefix.event] : []), event.event],
      mapping.octoSessionID,
      {
        ...projectionOptions(mapping),
        boundary: lastBoundary.get(event.sessionId) ?? lastUserTime.get(event.sessionId),
        parentID: lastUser.get(event.sessionId),
      },
    )
    if (innerType === "assistant/attempt" && rows[0])
      prefixes.set(event.sessionId, { event: event.event, id: rows[0].info.id })
    if (prefix) {
      prefixes.delete(event.sessionId)
      if (!rows.some((row) => row.info.id === prefix.id))
        removeProvisional(mapping.directory, mapping.octoSessionID, prefix.id)
    }
    if (Number.isFinite(committedTime)) lastBoundary.set(event.sessionId, committedTime)
    rememberRows(event.sessionId, rows)
    if (replayCompaction.length > 0) {
      compactionEvents.delete(event.sessionId)
      const continuation = rows.find(
        (row) =>
          row.info.role === "user" &&
          row.parts.some(
            (part) =>
              part.type === "text" && asRecord((part as { metadata?: unknown }).metadata).compaction_continue === true,
          ),
      )
      if (continuation !== undefined) {
        lastUser.set(event.sessionId, continuation.info.id)
        lastUserTime.set(event.sessionId, continuation.info.time.created)
      }
    }
    // The step's tool events are now part of the committed row.
    if (toolEvents.length > 0) turnToolEvents.delete(event.sessionId)
    const eventData = asRecord((event.event as { data?: unknown }).data)
    const message = asRecord(eventData.message)
    const rawMessageID = typeof message.id === "string" ? message.id : undefined
    const committedMessageID =
      rawMessageID === undefined ? undefined : rawMessageID.startsWith("msg") ? rawMessageID : `msg_${rawMessageID}`
    if (innerType === "assistant/message") {
      activeAssistantEvent.set(event.sessionId, event.event)
      turnToolEvents.delete(event.sessionId)
      lastAssistantHadError.set(
        event.sessionId,
        rows.some(
          (row) =>
            row.info.role === "assistant" &&
            (committedMessageID === undefined || row.info.id === committedMessageID) &&
            (row.info as { error?: unknown }).error !== undefined,
        ),
      )
    }
    for (const row of rows) {
      const deltas =
        row.info.role === "assistant" &&
        !live &&
        (innerType !== "assistant/message" || committedMessageID === undefined || row.info.id === committedMessageID)
          ? deltaEvents(row, stream)
          : []
      // Remove the provisional streaming row in the same publish batch, before
      // the authoritative message, so the UI never shows both at once.
      const events: Array<readonly [unknown, unknown]> = state
        ? [[MessageV2.Event.Removed, { sessionID: mapping.octoSessionID, messageID: state.messageID }]]
        : []
      events.push([MessageV2.Event.Updated, { sessionID: row.info.sessionID, info: row.info }])
      const withDeltas = new Set(deltas.map((delta) => delta.partID))
      // The app reducer appends deltas to the part text, so the empty snapshot
      // must come first, then the deltas, then the authoritative full snapshot.
      for (const part of row.parts) {
        if (!withDeltas.has(part.id)) continue
        events.push([
          MessageV2.Event.PartUpdated,
          { sessionID: row.info.sessionID, part: { ...part, text: "" }, time: row.info.time.created },
        ])
      }
      for (const delta of deltas) {
        events.push([
          MessageV2.Event.PartDelta,
          {
            sessionID: row.info.sessionID,
            messageID: row.info.id,
            partID: delta.partID,
            field: "text",
            delta: delta.delta,
          },
        ])
      }
      for (const part of row.parts) {
        events.push([MessageV2.Event.PartUpdated, { sessionID: row.info.sessionID, part, time: row.info.time.created }])
      }
      // A compaction turn replayed into this commit is published a second time
      // here; its estimate's limit has to be resolved first, or this snapshot
      // would overwrite the enriched one the `compaction/end` publish queued.
      if (replayCompaction.length > 0 && row.parts.some((part) => part.type === "compaction")) {
        enqueuePublish(mapping.directory, async () => {
          await withCompactionEstimates(mapping.directory, [row])
          await publishNow(mapping.directory, events)
        })
        continue
      }
      publish(mapping.directory, events)
    }
  })

  attachedBridges.add(bridgeState)
  return () => {
    // A stopped runtime takes its state with it (M10-A-3).
    attachedBridges.delete(bridgeState)
    detach()
  }
}

/**
 * Map the durable stream records of one committed assistant message onto the
 * projected parts, so catch-up deltas carry the ids the history model returns.
 */
function deltaEvents(row: MessageV2.WithParts, stream: readonly unknown[]) {
  const parts = row.parts.filter((part) => part.type === "text" || part.type === "reasoning")
  const records = stream
    .map((record) => record as { type?: string; index?: number; texts?: readonly string[] })
    .filter((record) => record.type === "text-chunks" || record.type === "reasoning-chunks")
    .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))

  const deltas: Array<{ partID: string; delta: string }> = []
  records.forEach((record, position) => {
    const part = parts[position]
    if (!part) return
    for (const text of record.texts ?? []) deltas.push({ partID: part.id, delta: String(text) })
  })
  return deltas
}

export * as RuntimeEventBridge from "./event-bridge"
