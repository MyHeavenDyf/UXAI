/**
 * Text-stream thinking splitter: rescues model thinking that the LLM gateway
 * failed to separate into a reasoning channel.
 *
 * This deployment's openai-compatible gateways merge reasoning into the content
 * stream (see `cleanTitleText` in session/prompt.ts for the same symptom on the
 * title path). Gateways commonly strip the opening `<think>` tag but leave the
 * closing `</think>` behind, so the text part arrives as:
 *
 * ```
 * [thinking...]
 * </think>
 * [actual answer...]
 * ```
 *
 * The splitter is a pure, stateful delta processor inserted between the
 * `text-delta` stream events and the text part (session/processor.ts). It has
 * no side effects and returns decision events:
 *
 * - `text`         — append `delta` to the text part (same as a raw text-delta)
 * - `text-rewrite` — replace the whole text part content (bare-close migration:
 *                    everything streamed so far belonged to thinking, the text
 *                    part restarts from after the tag)
 * - `thinking`     — move `text` into a reasoning part (one-shot; the processor
 *                    creates a settled reasoning part and dual-writes v2 events)
 *
 * Modes:
 *
 * - `text` (initial) — deltas stream through verbatim, minus a small holdback
 *   tail so a tag straddling a chunk boundary is never committed as text.
 *   - bare `</think>` (opening tag stripped by the gateway): the first bare
 *     close per assistant message migrates all preceding content of the current
 *     text part into a reasoning part. Later bare closes are kept as literal
 *     text — after the first block, pre-content mixes real answers with
 *     thinking and migrating would misroute the answer.
 *   - explicit `<think>` open (some gateways forward it): switch to `think`,
 *     buffering thinking until the close tag.
 * - `think` — deltas buffer as thinking (no text events; the migration is
 *   one-shot at close, not live-streamed). A text part ending while still in
 *   `think` flushes the buffer — matches `cleanTitleText`'s "unclosed open tag
 *   runs to the end" semantics.
 *
 * Known limitation (shared with `cleanTitleText`): literal `<think>`/`</think>`
 * inside genuine answer text (e.g. code blocks documenting the tag) is treated
 * as a delimiter.
 *
 * One splitter instance per assistant message; `resetTextPart()` is called at
 * each `text-start` (a message may interleave several text parts around tool
 * calls), while mode and the bare-close latch persist across parts.
 */

const OPEN_RE = /<(think|thinking)\s*>/i
const CLOSE_RE = /<\/(think|thinking)\s*>/i

/** A full tag never exceeds this length ("<thinking>" / "</thinking>"); the
 * last length-1 chars of a chunk stay uncommitted so a tag split across chunk
 * boundaries is still recognized. */
const HOLDBACK = "</thinking>".length - 1

export type ThinkingSplitterEvent =
  | { type: "text"; delta: string }
  | { type: "text-rewrite"; text: string }
  | {
      type: "thinking"
      text: string
      /** What triggered the migration — surfaced for console debugging in processor.ts. */
      reason: "bare-close" | "explicit-close" | "unclosed-flush"
    }

type Tag = { kind: "open" | "close"; index: number; length: number }

function findOpen(text: string): Tag | undefined {
  const m = OPEN_RE.exec(text)
  return m ? { kind: "open", index: m.index, length: m[0].length } : undefined
}

function findClose(text: string): Tag | undefined {
  const m = CLOSE_RE.exec(text)
  return m ? { kind: "close", index: m.index, length: m[0].length } : undefined
}

/** A partial `<think...>`/`</think...>` suffix at the end of an interrupted stream. */
const INCOMPLETE_TAG_PREFIX = /^<(?:\/)?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?\s*$/i

function stripIncompleteTagSuffix(text: string) {
  const max = "</thinking>".length
  for (let length = Math.min(text.length, max); length > 0; length--) {
    if (INCOMPLETE_TAG_PREFIX.test(text.slice(-length))) return text.slice(0, -length)
  }
  return text
}

/** Emit `pending` as text, keeping only the tag-straddle holdback tail. */
function emitText(pending: string): { delta: string; pending: string } {
  if (pending.length <= HOLDBACK) return { delta: "", pending }
  const safe = pending.slice(0, pending.length - HOLDBACK)
  return { delta: safe, pending: pending.slice(safe.length) }
}

export function createThinkingSplitter() {
  let mode: "text" | "think" = "text"
  let pending = ""
  let committed = ""
  let thinkingBuf = ""
  let bareCloseUsed = false

  const migrateThinking = (
    content: string,
    reason: "bare-close" | "explicit-close" | "unclosed-flush",
  ): ThinkingSplitterEvent[] => {
    const trimmed = content.trim()
    return trimmed ? [{ type: "thinking", text: trimmed, reason }] : []
  }

  const push = (delta: string): ThinkingSplitterEvent[] => {
    pending += delta
    const events: ThinkingSplitterEvent[] = []

    for (;;) {
      if (mode === "text") {
        const open = findOpen(pending)
        const close = bareCloseUsed ? undefined : findClose(pending)
        const tag = open && close ? (open.index <= close.index ? open : close) : (open ?? close)
        if (!tag) {
          const emitted = emitText(pending)
          pending = emitted.pending
          if (emitted.delta) {
            committed += emitted.delta
            events.push({ type: "text", delta: emitted.delta })
          }
          return events
        }
        if (tag.kind === "close") {
          // Bare close: everything streamed so far in this text part is thinking.
          const pre = committed + pending.slice(0, tag.index)
          pending = pending.slice(tag.index + tag.length)
          committed = ""
          bareCloseUsed = true
          events.push(...migrateThinking(pre, "bare-close"))
          events.push({ type: "text-rewrite", text: "" })
          continue
        }
        // Explicit open: stream preceding text, then buffer thinking.
        const pre = pending.slice(0, tag.index)
        pending = pending.slice(tag.index + tag.length)
        if (pre) {
          committed += pre
          events.push({ type: "text", delta: pre })
        }
        mode = "think"
        continue
      }

      // think mode: buffer thinking until the close tag (one-shot migration, not live-streamed)
      const close = findClose(pending)
      if (!close) {
        const emitted = emitText(pending)
        pending = emitted.pending
        thinkingBuf += emitted.delta
        return events
      }
      const pre = thinkingBuf + pending.slice(0, close.index)
      pending = pending.slice(close.index + close.length)
      thinkingBuf = ""
      mode = "text"
      events.push(...migrateThinking(pre, "explicit-close"))
    }
  }

  /** Flush at `text-end`: release the holdback (text mode) or the unclosed
   * thinking buffer (think mode), then prepare for the next text part.
   *
   * `interrupted` is used when the stream ends without a normal text-end
   * (SSE timeout, connection reset, abort). A trailing partial thinking tag is
   * dropped instead of being committed as answer text; everything before it is
   * still released. The call is idempotent so failure and cleanup paths can
   * both invoke it safely. */
  const endTextPart = (options: { interrupted?: boolean } = {}): ThinkingSplitterEvent[] => {
    const events: ThinkingSplitterEvent[] = []
    if (mode === "text") {
      if (options.interrupted) pending = stripIncompleteTagSuffix(pending)
      if (pending) events.push({ type: "text", delta: pending })
      pending = ""
    } else {
      // Unclosed explicit open tag: everything buffered is thinking; keep
      // think mode for later parts of this message.
      thinkingBuf = stripIncompleteTagSuffix(thinkingBuf + pending)
      pending = ""
      events.push(...migrateThinking(thinkingBuf, "unclosed-flush"))
      thinkingBuf = ""
    }
    committed = ""
    return events
  }

  /** New text part within the same assistant message (text-start). */
  const resetTextPart = () => {
    committed = ""
  }

  return { push, endTextPart, resetTextPart }
}

export * as ThinkingSplitter from "./thinking-splitter"
