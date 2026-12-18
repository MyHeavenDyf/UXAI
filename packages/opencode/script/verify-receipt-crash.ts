#!/usr/bin/env bun
/**
 * M10-A-9 / R-103: process-level SIGKILL evidence for the placeholder receipt
 * window (`SubmitReceiptStore.begin` ↔ `commit`, `src/runtime/adapter.ts:261-291`).
 *
 * Real OS processes, the real SQLite database, the real DSH runtime and the
 * real `AgentRuntime.submit` recovery path:
 *
 * - `--phase=crash --window=<1|2|3|4>` replays the persistence sequence of
 *   `adapter.submit` and SIGKILLs its own process at one window:
 *     1 — after `begin`, before the enqueue leaves the host;
 *     2 — after the enqueue answered, before `markQueued`;
 *     3 — after `markQueued`, before `commit`;
 *     4 — after `begin`, before the enqueue, with *another* prompt logged after
 *         the reservation (the reconciliation must then refuse to guess);
 * - `--phase=live` calls the real `runtime.submit(session, blocks, key)` and
 *   leaves the kill to the parent, which SIGKILLs the child as soon as the
 *   placeholder row is visible (which window that is cannot be chosen; the
 *   verify phase classifies it from the durable state);
 * - `--phase=verify` opens the same database in a new process and calls the
 *   **real** `runtime.submit(session, blocks, key)`: it reports how many
 *   prompts DSH holds before and after, what the recovery answered, and what
 *   the receipt row looks like afterwards.
 *
 * The crash phase replays the sequence instead of calling `adapter.submit`
 * because a crash has to land *between* two writes; the verify phase always
 * runs the real function (same trade-off as `script/verify-dispatch-crash.ts`).
 *
 * Run (see `test/runtime/m10-receipt-crash.test.ts` for the harness):
 *   OPENCODE_DB=<file> … bun run script/verify-receipt-crash.ts --phase=crash --window=2
 *   OPENCODE_DB=<file> … bun run script/verify-receipt-crash.ts --phase=verify --session=<id> --key=<key> --marker=<text>
 */
import { createHash } from "node:crypto"
import { writeSync } from "node:fs"
import { collectRuntimeEvents } from "../src/runtime/event-log"
import { RuntimeSessionMap } from "../src/runtime/session-map"
import { bindRuntimeSession, getRuntime } from "../src/runtime/service"
import { SubmitReceiptStore, placeholderFor, type PendingPlaceholder } from "../src/runtime/submit-receipt"

const args = process.argv.slice(2)
const arg = (name: string) => args.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3)
const phase = arg("phase") ?? "crash"
const window = Number(arg("window") ?? "0")
const sessionID = arg("session") ?? `ses_receipt_w${window}`
const key = arg("key") ?? `receipt-key-w${window}`
const marker = arg("marker") ?? `receipt-marker-w${window}`
/** Prompt of window 4: a different submission logged after our reservation. */
const otherMarker = `other-prompt-${Date.now()}`

const workspace = process.env.OCTO_FAULT_WORKSPACE
if (!workspace) throw new Error("OCTO_FAULT_WORKSPACE is required")
const route = {
  provider: process.env.OPENCODE_RUNTIME_PROVIDER ?? "",
  model: process.env.OPENCODE_RUNTIME_MODEL ?? "",
}
if (!route.provider || !route.model) throw new Error("OPENCODE_RUNTIME_PROVIDER / OPENCODE_RUNTIME_MODEL are required")

const blocks = [{ type: "text", text: marker }]
const payloadHash = createHash("sha256").update(JSON.stringify(blocks)).digest("hex")

const say = (tag: string, payload: unknown) => writeSync(1, `${tag} ${JSON.stringify(payload)}\n`)

/** Die the way a crash dies: no cleanup, no graceful shutdown. */
function crash(payload: unknown): never {
  say("CRASHED", payload)
  process.kill(process.pid, "SIGKILL")
  while (true) {}
}

/**
 * How many distinct prompts carrying `text` DSH holds.
 *
 * A prompt reaches the log as an `agent/inbox/spliced` entry (with its own id)
 * and, once the turn materializes it, as a `user/message`; a prompt that is
 * still queued shows up in the session state. The ids are deduplicated, so one
 * enqueue counts once and a second enqueue would count twice.
 */
async function countPrompts(
  control: {
    events: (id: string, from?: number, limit?: number) => Promise<{ events: unknown[] }>
    state: (id: string) => Promise<{ queue?: unknown; pendingInput?: unknown }>
  },
  text: string,
) {
  const ids = new Map<string, string[]>()
  const note = (id: string, type: string) => ids.set(id, [...(ids.get(id) ?? []), type])
  const idOf = (value: unknown) => (typeof value === "string" ? value.replace(/^msg_/, "") : undefined)
  const events = (await collectRuntimeEvents(control, sessionID)) as Array<{ type?: string; data?: unknown }>
  for (const event of events) {
    if (!JSON.stringify(event.data ?? {}).includes(text)) continue
    const data = event.data as { id?: unknown; inserted?: Array<{ id?: unknown }> } | undefined
    const own = idOf(data?.id)
    if (own !== undefined) note(own, event.type ?? "unknown")
    for (const item of data?.inserted ?? []) {
      const inserted = idOf(item?.id)
      if (inserted !== undefined) note(inserted, `${event.type ?? "unknown"}.inserted`)
    }
  }
  const state = await control.state(sessionID).catch(() => undefined)
  const queued = [...((state?.queue as unknown[] | null) ?? []), ...((state?.pendingInput as unknown[] | null) ?? [])]
  for (const item of queued) {
    const serialized = JSON.stringify(item ?? {})
    if (serialized.includes(text)) note(`queued:${serialized.slice(0, 120)}`, "state.queue")
  }
  return [...ids.entries()].map(([id, types]) => ({ id, types }))
}

/** The first event of the log that carries `text`, as the reconciler would see it. */
async function sampleEvent(runtime: Awaited<ReturnType<typeof getRuntime>>, text: string) {
  const events = (await collectRuntimeEvents(runtime.control, sessionID)) as Array<{ type?: string; data?: unknown }>
  const event = events.find((entry) => JSON.stringify(entry.data ?? {}).includes(text))
  if (!event) return undefined
  return { type: event.type, data: JSON.stringify(event.data ?? {}).slice(0, 2000) }
}

/** What the reconciler sees before the recovery call runs (evidence, not a decision). */
async function describeReconciliation(runtime: Awaited<ReturnType<typeof getRuntime>>) {
  const stored = SubmitReceiptStore.get(sessionID, key)
  if (!stored) return { stored: false as const }
  const pending = (stored.receipt ?? {}) as Partial<PendingPlaceholder>
  const { scanForPlaceholderMessage } = await import("../src/runtime/submit-receipt")
  const scan = await scanForPlaceholderMessage(
    async (from, limit) => {
      try {
        const page = await runtime.control.events(sessionID, from, limit)
        return page.events as never
      } catch {
        return []
      }
    },
    { ...pending, createdAt: pending.createdAt ?? stored.createdAt },
  )
  const state = await runtime.control.state(sessionID).catch(() => undefined)
  return {
    stored: true as const,
    pending,
    scanOutcome: scan.outcome,
    found: scan.found !== undefined,
    sinceReservation: scan.sinceReservation,
    sessionActive: state ? state.running === true || (state.queue?.length ?? 0) > 0 : "unknown",
  }
}

const receiptState = () => {
  const stored = SubmitReceiptStore.get(sessionID, key)
  if (!stored) return "missing"
  const receipt = (stored.receipt ?? {}) as { pending?: boolean; messageId?: string }
  if (receipt.pending !== true) return "committed"
  return receipt.messageId === undefined ? "placeholder" : "placeholder+messageId"
}

if (phase === "crash") {
  process.env.OCTO_TASK_AUTO_CONTINUE = "0"
  RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })
  RuntimeSessionMap.setRoute(sessionID, route)
  const runtime = await getRuntime(workspace, route)
  bindRuntimeSession(sessionID, runtime)
  const where = { phase, window, sessionID, key, marker }

  if (window === 0) {
    // The real function; the parent decides when this process dies.
    const receipt = await runtime.submit(sessionID, blocks, key)
    say("DONE", { ...where, messageId: receipt.messageId })
    process.exit(0)
  }

  const placeholder = placeholderFor(blocks)
  if (!SubmitReceiptStore.begin(sessionID, key, payloadHash, placeholder)) throw new Error("begin refused the reservation")
  if (window === 1) crash(where)
  if (window === 4) {
    // A different submission lands after our reservation and really runs: the
    // reconciler can no longer prove that no prompt of ours was logged.
    await runtime.submit(sessionID, [{ type: "text", text: otherMarker }])
    await runtime.wait(sessionID).catch(() => undefined)
    crash(where)
  }
  // The real enqueue of `adapter.submit`, without the receipt store around it.
  const receipt = await runtime.submit(sessionID, blocks)
  if (window === 2) crash(where)
  SubmitReceiptStore.markQueued(sessionID, key, payloadHash, receipt.messageId, placeholder)
  if (window === 3) crash(where)
  SubmitReceiptStore.commit(sessionID, key, payloadHash, receipt)
  say("DONE", { ...where, messageId: receipt.messageId })
  process.exit(0)
}

if (phase === "verify") {
  process.env.OCTO_TASK_AUTO_CONTINUE = "0"
  RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: sessionID, directory: workspace, migrated: false })
  RuntimeSessionMap.setRoute(sessionID, route)
  const runtime = await getRuntime(workspace, route)
  bindRuntimeSession(sessionID, runtime)

  const before = await countPrompts(runtime.control, marker)
  const stateBefore = receiptState()
  const reconciliation = await describeReconciliation(runtime)
  const sample = await sampleEvent(runtime, marker)
  let outcome = "accepted"
  let messageId: string | undefined
  let reused: boolean | undefined
  try {
    const receipt = await runtime.submit(sessionID, blocks, key)
    messageId = receipt.messageId
    reused = receipt.reused === true
  } catch (error) {
    const code = (error as { code?: string }).code
    outcome = `error:${typeof code === "string" ? code : (error as Error).message}`
  }
  // The prompt is durable at enqueue; waiting for the turn only makes the log
  // complete, and a turn that never starts must not hang the verification.
  await Promise.race([runtime.wait(sessionID).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000))])
  const after = await countPrompts(runtime.control, marker)
  const stateAfter = receiptState()
  // Does the stale enqueue of the crashed attempt ever become a turn?
  const followup = args.includes("--followup")
    ? await (async () => {
        await runtime.submit(sessionID, [{ type: "text", text: `${marker}-followup` }])
        await Promise.race([runtime.wait(sessionID).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000))])
        return countPrompts(runtime.control, marker)
      })()
    : undefined

  // The product-side reconciliation entry point (`session-view.ts:1277`).
  const { getRuntimeReceiptStatus } = await import("../src/runtime/session-view")
  const reconcile = await Promise.race([
    getRuntimeReceiptStatus(sessionID, key).catch((error: unknown) => ({ status: `error:${(error as Error).message}` })),
    new Promise((resolve) => setTimeout(() => resolve({ status: "timeout" }), 20_000)),
  ])

  const delta = after.length - before.length
  const verdict =
    after.length > 1
      ? "duplicated"
      : outcome.startsWith("error")
        ? "unconfirmed"
        : after.length === 1
          ? "not-duplicated"
          : "not-enqueued"
  say("VERIFY", {
    sessionID,
    key,
    marker,
    window,
    before: before.length,
    beforeIds: before,
    after: after.length,
    afterIds: after,
    delta,
    outcome,
    reused: reused ?? false,
    messageId,
    stateBefore,
    stateAfter,
    sample,
    followup,
    reconciliation,
    reconcile,
    verdict,
  })
  process.exit(0)
}

if (phase === "dump") {
  const runtime = await getRuntime(workspace, route)
  const events = (await collectRuntimeEvents(runtime.control, sessionID)) as Array<{ type?: string; seq?: number; data?: unknown }>
  for (const event of events) {
    say("EVENT", { seq: event.seq, type: event.type, data: event.data })
  }
  const state = await runtime.control.state(sessionID).catch(() => undefined)
  say("STATE", state ?? null)
  process.exit(0)
}

throw new Error(`unknown phase: ${phase}`)
