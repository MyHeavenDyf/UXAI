// SSE 心跳判活:全局事件流自带服务端 10s 心跳(服务端 global.ts streamEvents),
// 收到任何事件即可证明服务端活着。health HTTP 轮询在有近期事件时让路:
// 卡顿期 6 条 HTTP/1.1 连接全被业务/SSE 占满时,3s 超时的 /global/health
// 只会加剧排队并误报「不健康」(2026-12-17 新建会话卡顿 HAR 对账)。
let lastAliveAt = 0

export function markSSEAlive() {
  lastAliveAt = Date.now()
}

export function sseAliveWithin(ms: number) {
  return lastAliveAt > 0 && Date.now() - lastAliveAt <= ms
}
