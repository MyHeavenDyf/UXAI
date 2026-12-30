import { abortRuntimeSession, createRuntimeSession, promptRuntimeSession, selectRuntimeModel } from "./session-view"
import { getRuntime, runtimeDefaultAgent } from "./service"
import { Approvals } from "./approval"
import type { Ruleset } from "@/permission"
import type { Session } from "@/session/session"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "runtime-entry" })

export type EntryPart = { type?: string; text?: string; filename?: string; url?: string; mime?: string }

export type EntryPromptInput = {
  directory: string
  title: string
  parts: readonly EntryPart[]
  agent?: string
  model?: { providerID: string; modelID: string; variant?: string }
  timeoutMs?: number
  /** Frozen headless permission rules (schedule rows). */
  permission?: Ruleset
  /** Extra per-session context for this run only (cleared after the turn). */
  context?: (sessionID: string) => string | undefined
  /** Runs once after the product session exists; may return a cleanup callback. */
  onCreated?: (session: Session.Info) => (() => void) | void
}

/**
 * Run one background entry (scheduled task, headless job) through the DSH
 * runtime (P0-08).
 *
 * The entry creates a real product session (so it appears in the session list
 * and can be inspected afterwards), selects the requested model when the row
 * pins one, and waits for the turn. A timeout aborts the DSH turn instead of
 * leaving it running after the run row has been marked errored.
 */
export async function runBackgroundEntry(
  input: EntryPromptInput,
): Promise<{ sessionID: string; session: Session.Info }> {
  if (input.agent !== undefined) {
    // The DSH session still starts with the profile's default agent preset, but
    // the model bridge injects the requested OctoAgent agent's prompt/persona
    // (D-080). Log the difference so an operator can see which persona ran.
    await getRuntime(
      input.directory,
      input.model === undefined ? undefined : { provider: input.model.providerID, model: input.model.modelID },
    )
    const preferred = runtimeDefaultAgent(input.directory)
    if (preferred !== input.agent) {
      log.info("background entry injects the requested agent persona over the default preset", {
        requested: input.agent,
        preset: preferred,
      })
    }
  }

  const created = await createRuntimeSession({
    directory: input.directory,
    title: input.title,
    ...(input.agent === undefined ? {} : { agent: input.agent }),
  })
  const cleanup = input.onCreated?.(created)
  const finish = () => {
    if (input.permission !== undefined) Approvals.clearPolicy(created.id)
    cleanup?.()
  }
  try {
    // A scheduled run must not wait for a human: the frozen rules decide every
    // approval, and anything not explicitly allowed is rejected (fail closed).
    if (input.permission !== undefined) Approvals.registerPolicy(created.id, input.permission)
    if (input.model !== undefined) {
      await selectRuntimeModel(created.id, {
        model: { providerID: input.model.providerID, modelID: input.model.modelID },
        ...(input.model.variant === undefined ? {} : { variant: input.model.variant }),
      })
    }
    const context = input.context?.(created.id)
    const turn = promptRuntimeSession(created.id, input.parts, {
      ...(input.model === undefined
        ? {}
        : { route: { provider: input.model.providerID, model: input.model.modelID } }),
      ...(context === undefined ? {} : { context }),
    })
    if (input.timeoutMs === undefined || input.timeoutMs <= 0) {
      await turn
      return { sessionID: created.id, session: created }
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Settle only once the abort has gone through, so the policy is still in
        // place for any approval DSH raises while it is being cancelled.
        void abortRuntimeSession(created.id)
          .catch(() => {})
          .finally(() => reject(new Error(`background entry timed out after ${input.timeoutMs} ms`)))
      }, input.timeoutMs)
    })
    try {
      await Promise.race([turn, timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    return { sessionID: created.id, session: created }
  } finally {
    finish()
  }
}

export * as RuntimeEntry from "./entry"
