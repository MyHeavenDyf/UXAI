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
export function readExitCode(
  event: { meta?: unknown },
  toolName: string | undefined,
  message: { content?: unknown; isError?: unknown; metadata?: unknown },
): number | undefined {
  const meta = event.meta
  if (toolName === "bash" && meta && typeof meta === "object") {
    if ("timedOut" in meta && meta.timedOut === true) return undefined
    if ("exit" in meta && meta.exit === null) return undefined
  }
  const metadata = message.metadata
  if (metadata && typeof metadata === "object" && "exitCode" in metadata && typeof metadata.exitCode === "number")
    return metadata.exitCode
  if (meta && typeof meta === "object" && "exitCode" in meta && typeof meta.exitCode === "number")
    return meta.exitCode
  if (toolName !== "bash" || message.isError === true) return undefined
  if (meta && typeof meta === "object" && "exit" in meta && typeof meta.exit === "number") return meta.exit
  const text = Array.isArray(message.content)
    ? message.content
        .map((part) => (typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
        .join("\n")
    : String(message.content ?? "")
  if (/\[killed by signal: [^\]\n]+\]\s*$/.test(text)) return undefined
  const marker = /(?:^|\n)\[exit code:\s*(-?\d+)\]\s*$/.exec(text)
  if (marker?.[1] !== undefined) return Number(marker[1])
  return 0
}

export function toolFailed(name: string, data: Record<string, unknown>, message: Record<string, unknown>) {
  return message.isError === true || (name === "bash" && readExitCode(data, name, message) !== 0)
}
