export type PersistedPartLike = {
  type?: string
  text?: string
  synthetic?: boolean
  filename?: string
  mime?: string
}

export type ExpectedPersistedPart = {
  messageId: string
  text?: string
  manifestText?: string
  files?: ReadonlyArray<{ filename: string; mime: string }>
}

export function areExpectedPartsPersisted(
  parts: readonly PersistedPartLike[] | undefined,
  expected: Omit<ExpectedPersistedPart, "messageId">,
): boolean {
  if (!parts) return false
  if (expected.text !== undefined) {
    if (!parts.some((part) => part.type === "text" && part.text === expected.text)) return false
  }
  if (expected.manifestText !== undefined) {
    if (!parts.some((part) => part.type === "text" && part.text === expected.manifestText)) return false
  }
  const remaining = [...parts]
  for (const file of expected.files ?? []) {
    const index = remaining.findIndex(
      (part) =>
        part.type === "file" &&
        part.filename === file.filename &&
        part.mime === file.mime,
    )
    if (index === -1) return false
    remaining.splice(index, 1)
  }
  return true
}

export function isTargetUserMessagePersisted(
  messages: readonly { id: string; role?: string }[] | undefined,
  parts: readonly PersistedPartLike[] | undefined,
  expected: ExpectedPersistedPart,
): boolean {
  if (!expected.messageId) return false
  if (!messages?.some((message) => message.id === expected.messageId && message.role === "user")) return false
  return areExpectedPartsPersisted(parts, expected)
}
