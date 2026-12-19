export function isTargetUserMessagePersisted(
  messages: readonly { id: string; role?: string }[] | undefined,
  expectedID: string,
): boolean {
  if (!expectedID) return false
  return !!messages?.some((message) => message.id === expectedID && message.role === "user")
}
