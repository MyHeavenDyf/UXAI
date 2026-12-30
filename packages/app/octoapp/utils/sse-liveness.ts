// SSE 心跳判活:全局事件流自带服务端 10s 心跳(服务端 global.ts streamEvents),
// 收到实际数据帧(含心跳)即可证明对应服务端活着。health HTTP 轮询在该服务端
// 有近期事件时让路:卡顿期 6 条 HTTP/1.1 连接全被业务/SSE 占满时,3s 超时的
// /global/health 只会加剧排队并误报「不健康」(2026-12-17 新建会话卡顿 HAR)。
//
// 语义约定(2026-12-17 复核):
// - 按服务器隔离:多服务器场景下 A 的事件流活性不该压制 B 的健康探测,
//   切换服务器不继承旧状态;
// - 只有实际数据帧才标记,建连不算——「连上但无帧」的服务端停摆由 SSE
//   watchdog(15s 无帧断开)与 HTTP 探测兜底,不被判活掩盖。
const lastAliveAt = new Map<string, number>()

export function markSSEAlive(server: string) {
  lastAliveAt.set(server, Date.now())
  // 服务器数量本应有界(通常 1-2 个);超界时清掉 5 分钟没动静的旧 key,防泄漏。
  if (lastAliveAt.size <= 8) return
  const now = Date.now()
  for (const [key, at] of lastAliveAt) {
    if (now - at > 300_000) lastAliveAt.delete(key)
  }
}

export function sseAliveWithin(server: string, ms: number) {
  const at = lastAliveAt.get(server)
  return at !== undefined && Date.now() - at <= ms
}
