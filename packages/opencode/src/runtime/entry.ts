import { abortRuntimeSession, createRuntimeSession, promptRuntimeSession, selectRuntimeModel } from "./session-view"
import { getRuntime, runtimeDefaultAgent } from "./service"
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
export async function runBackgroundEntry(input: EntryPromptInput): Promise<{ sessionID: string }> {
  if (input.agent !== undefined) {
    // DSH's SDK session path always starts with the profile's default agent
    // preset; a per-session preset selection is not exposed (fifth review
    // P0-03). Running a scheduled `octo_insight`/`octo_design` task under the
    // default preset would silently change its behaviour, so fail closed unless
    // the deployment explicitly accepts that.
    await getRuntime(input.directory)
    const preferred = runtimeDefaultAgent(input.directory)
    const accepted = preferred === input.agent || process.env.OCTO_SCHEDULE_ALLOW_DEFAULT_AGENT === "1"
    if (!accepted) {
      throw new Error(
        `background entry requested agent "${input.agent}" but the DSH runtime only starts sessions with the ` +
          `default preset "${preferred ?? "unknown"}"; set OCTO_SCHEDULE_ALLOW_DEFAULT_AGENT=1 to accept the default ` +
          `agent for scheduled runs`,
      )
    }
    if (preferred !== input.agent) {
      log.warn("background entry runs under the default agent preset", { requested: input.agent, preset: preferred })
    }
  }

  const created = await createRuntimeSession({
    directory: input.directory,
    title: input.title,
    ...(input.agent === undefined ? {} : { agent: input.agent }),
  })
  if (input.model !== undefined) {
    await selectRuntimeModel(created.id, {
      model: { providerID: input.model.providerID, modelID: input.model.modelID },
      ...(input.model.variant === undefined ? {} : { variant: input.model.variant }),
    })
  }

  const turn = promptRuntimeSession(created.id, input.parts)
  if (input.timeoutMs === undefined || input.timeoutMs <= 0) {
    await turn
    return { sessionID: created.id }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void abortRuntimeSession(created.id).catch(() => {})
      reject(new Error(`background entry timed out after ${input.timeoutMs} ms`))
    }, input.timeoutMs)
  })
  try {
    await Promise.race([turn, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  return { sessionID: created.id }
}

export * as RuntimeEntry from "./entry"
