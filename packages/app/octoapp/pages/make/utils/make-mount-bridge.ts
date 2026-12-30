/**
 * MakeContent 挂载状态与跨页回复推送的待补地址标记（Runner ↔ MakeContent 桥）。
 *
 */

let mounted = false
const pendingAddressSessions = new Set<string>()

export function setMakeContentMounted(value: boolean): void {
  mounted = value
}

export function isMakeContentMounted(): boolean {
  return mounted
}

export function markPendingAddressSession(sessionID: string): void {
  pendingAddressSessions.add(sessionID)
}

export function consumePendingAddressSession(sessionID: string): boolean {
  return pendingAddressSessions.delete(sessionID)
}
