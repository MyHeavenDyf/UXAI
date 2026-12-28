export type SessionCommandOutcome = "accepted" | "rejected" | "unknown"

export type SessionCommandInfo = {
  error?: unknown
  summary?: unknown
  finish?: unknown
}

export type SessionCommandResultLike = {
  data?: {
    info?: SessionCommandInfo
    result?: { kind?: string; text?: string }
    /** DSH `session/query` returns `{ kind: "command", execution: { result } }`. */
    execution?: { result?: { kind?: string; text?: string } }
    kind?: string
    text?: string
  }
  error?: unknown
}

export type SessionCommandInterpretation = {
  outcome: SessionCommandOutcome
  error?: string
  info?: SessionCommandInfo
}

function errorText(error: unknown): string | undefined {
  if (typeof error === "string") return error
  if (!error || typeof error !== "object") return undefined
  const value = error as { data?: { message?: string }; message?: string }
  return value.data?.message ?? value.message
}

/**
 * M15 T5: keep a command's explicit rejection distinct from acceptance.
 *
 * The DSH host returns `{ result: { kind, text } }`, while the in-tree engine
 * returns `{ info: { error, summary, finish } }`. A missing acknowledgement is
 * not an error; a `kind: "error"` acknowledgement is.
 */
export function interpretSessionCommandResult(result: SessionCommandResultLike): SessionCommandInterpretation {
  const data = result.data
  const outcome = data?.result ?? data?.execution?.result ?? data
  const rejected = outcome?.kind === "error" ? outcome.text : undefined
  if (rejected) return { outcome: "rejected", error: rejected }
  const infoError = errorText(data?.info?.error)
  if (infoError) return { outcome: "rejected", error: infoError, info: data?.info }
  const transportError = errorText(result.error)
  if (transportError) return { outcome: "rejected", error: transportError }
  const hasReceipt =
    data?.result !== undefined ||
    data?.execution?.result !== undefined ||
    data?.info !== undefined ||
    data?.kind === "success" ||
    data?.kind === "error"
  if (!hasReceipt) return { outcome: "unknown" }
  return { outcome: "accepted", info: data?.info }
}

export type CommandStateReader = {
  plan(sessionID: string): Promise<{ active?: boolean } | undefined>
  goal(
    sessionID: string,
  ): Promise<
    | {
        live?: boolean
        goal?: { phase?: string; objective?: string; activation?: "armed" | "disarmed" } | null
      }
    | undefined
  >
  permissions(sessionID: string): Promise<{ currentValue?: string } | undefined>
}

/**
 * M15 T5: after a command timeout, compare the native session state with the
 * state the command was asked to reach. A mismatch is "unknown", never a
 * rejection: the command may still be in flight and must not be replayed.
 */
export async function verifyCommandState(
  input: { sessionID: string; command: string; arguments?: string },
  read: CommandStateReader,
): Promise<SessionCommandOutcome> {
  const args = (input.arguments ?? "").trim()
  const command = input.command.toLowerCase()
  try {
    if (command === "plan") {
      const state = await read.plan(input.sessionID)
      const expected = args.toLowerCase() !== "off"
      return state?.active === expected ? "accepted" : "unknown"
    }
    if (command === "goal") {
      if (args.length === 0) return "unknown"
      const state = await read.goal(input.sessionID)
      const goal = state?.goal
      const control = args.toLowerCase()
      if (control === "clear") return state?.goal === null ? "accepted" : "unknown"
      if (control === "pause") return goal?.phase === "paused" ? "accepted" : "unknown"
      // DSH's `/goal resume` is only complete when the goal is live and its
      // activation is armed. A cold projection or an active-but-disarmed
      // goal means the target is preserved, not that the resume succeeded.
      if (control === "resume") {
        return state?.live === true && goal?.phase === "active" && goal?.activation === "armed"
          ? "accepted"
          : "unknown"
      }
      if (control === "edit") return "unknown"
      const objective = /^edit\s/iu.test(args) ? args.slice(4).trim() : args
      return goal?.objective === objective ? "accepted" : "unknown"
    }
    if (command === "permission") {
      if (args.length === 0) return "unknown"
      const state = await read.permissions(input.sessionID)
      return state?.currentValue === args ? "accepted" : "unknown"
    }
    return "unknown"
  } catch {
    return "unknown"
  }
}
