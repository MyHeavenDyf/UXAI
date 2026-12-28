/**
 * Shared command classification for the Make and Insight composers.
 *
 * The composer and the runtime must agree on which DSH commands are pure
 * control commands: those carry no model-facing workspace context and must not
 * consume attachments. `/goal <objective>` and `/plan <message>` are the body
 * forms that may start a model turn and therefore need the session context.
 */
export function isPureControlCommand(name: string, args: string): boolean {
  const command = name.toLowerCase()
  const input = args.trim()
  if (command === "goal") return input.length === 0 || /^(?:pause|resume|clear)$/i.test(input)
  if (command === "plan") return input.length === 0 || /^off$/i.test(input)
  if (command === "permission") return input.length === 0 || /^[a-z0-9-]+$/i.test(input)
  return command === "compact" || command === "summarize"
}

/**
 * M14 T1: a command part that is model context, not command input. The
 * runtime stores it on the session prompt context and excludes it from the
 * command's raw text.
 */
export function commandContextPart(text: string | undefined) {
  const value = text?.trim()
  if (!value) return undefined
  return {
    type: "text" as const,
    text: value,
    synthetic: true as const,
    metadata: { context: true as const },
  }
}

/**
 * M15 T2: an upload manifest belongs to exactly one model turn. It must not
 * join the session-stable workspace context, or the files would be injected
 * again on every later message and Goal continuation.
 */
export function uploadManifestContextPart(text: string | undefined) {
  const value = text?.trim()
  if (!value) return undefined
  return {
    type: "text" as const,
    text: value,
    synthetic: true as const,
    metadata: { context: true as const, turnContext: true as const, uploadManifest: true as const },
  }
}

/**
 * Remove the leading `/name` and one separator. The rest is the command body;
 * no trimming or whitespace collapsing is applied so indentation and repeated
 * spaces reach DSH intact.
 */
export function stripHostCommand(text: string, name: string): string {
  const prefix = `/${name}`
  if (!text.startsWith(prefix)) return text
  const rest = text.slice(prefix.length)
  return rest.startsWith(" ") ? rest.slice(1) : rest
}

/**
 * DSH advertising for image input is the provider model's `attachment`
 * capability. A model without it would silently omit command images, so the
 * command path refuses and leaves the draft in the composer.
 */
export function modelSupportsCommandImages(
  model: { capabilities?: { attachment?: boolean } } | undefined,
): boolean {
  return model?.capabilities?.attachment === true
}
