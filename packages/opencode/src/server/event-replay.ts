import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "event-replay" })

// 断线补偿用的有界环形缓冲。服务端此前从不发 SSE `id:`，客户端 Last-Event-ID
// 因此永远是死代码，断连窗口内的事件零补偿。
//
// 关键：记录发生在**事件产生路径**（GlobalBus.emit / Bus.publish），而不是 SSE
// 发送路径。否则所有客户端断开期间产生的事件不会进入缓冲，重连时 has() 仍为真、
// since() 却为空，客户端会带着 resumed=true 跳过全量 bootstrap，造成状态永久不同步。
const MAX_REPLAY = 500
const MAX_REPLAY_BYTES = 4 * 1024 * 1024
const MAX_ENTRY_BYTES = 512 * 1024
const MAX_SCOPES = 64

export type ReplayEntry = { id: string; data: string }

type ReplayBuffer = {
  entries: ReplayEntry[]
  ids: Set<string>
  bytes: number
}

// Global 与 Instance 事件的数据结构、作用域都不同，必须分缓冲。
const buffers = new Map<string, ReplayBuffer>()

function bufferFor(scope: string) {
  const existing = buffers.get(scope)
  if (existing) {
    // LRU：刷新插入顺序，使 scope 淘汰不会误删活跃 scope。
    buffers.delete(scope)
    buffers.set(scope, existing)
    return existing
  }
  const created: ReplayBuffer = { entries: [], ids: new Set(), bytes: 0 }
  buffers.set(scope, created)
  while (buffers.size > MAX_SCOPES) {
    const oldest = buffers.keys().next()
    if (oldest.done || oldest.value === scope) break
    buffers.delete(oldest.value)
  }
  return created
}

function trim(buffer: ReplayBuffer) {
  // 同时限制条数与累计字节。被淘汰的 id 从索引移除，其游标随之失效 →
  // 下次重连 has() 为 false，走全量 bootstrap，不会出现「resumed 但不完整」。
  while (buffer.entries.length > MAX_REPLAY || (buffer.bytes > MAX_REPLAY_BYTES && buffer.entries.length > 1)) {
    const dropped = buffer.entries.shift()
    if (!dropped) break
    buffer.ids.delete(dropped.id)
    buffer.bytes -= Buffer.byteLength(dropped.data, "utf8")
  }
}

function parse(data: string): { id?: string; type?: string } | undefined {
  try {
    const parsed = JSON.parse(data) as {
      payload?: { id?: unknown; type?: unknown }
      id?: unknown
      type?: unknown
    }
    const id = parsed?.payload?.id ?? parsed?.id
    const type = parsed?.payload?.type ?? parsed?.type
    return {
      id: typeof id === "string" && id.length > 0 ? id : undefined,
      type: typeof type === "string" ? type : undefined,
    }
  } catch {
    return undefined
  }
}

/**
 * 取出事件自带 id（不写缓冲），用于 SSE id 字段。
 *
 * 心跳必须返回 undefined：客户端 SDK 只要看到 `id:` 行就会更新 Last-Event-ID，
 * 而心跳从不进入回放缓冲。若给心跳发 id，客户端游标会指向一个查不到的 id，
 * 下次重连 has() 恒为 false，resumed 判定失效，退化为每次全量 bootstrap。
 */
export function idOf(data: string): string | undefined {
  const parsed = parse(data)
  if (!parsed || parsed.type === "server.heartbeat") return undefined
  return parsed.id
}

/**
 * 记录一条**新产生**的事件。必须由事件产生路径调用（GlobalBus.emit / Bus.publish），
 * 不能由 SSE 发送路径调用，否则离线期间的事件会丢失。
 *
 * 幂等：同一 scope 的相同 id 只记录一次（多生产者重复上报时不会重复回放）。
 */
export function record(scope: string, data: string) {
  const parsed = parse(data)
  if (!parsed?.id) return
  // 心跳只保活，不参与断线补偿：记录它们只会污染缓冲并在重连时回放无用帧。
  if (parsed.type === "server.heartbeat") return
  if (Buffer.byteLength(data, "utf8") > MAX_ENTRY_BYTES) {
    // 单条超大事件无法安全缓存。清空该 scope 让所有游标失效，下次重连走全量
    // bootstrap，而不是让客户端带着「resumed=true」漏掉这条事件。
    buffers.delete(scope)
    log.warn("event too large to replay, scope invalidated", { scope, bytes: Buffer.byteLength(data, "utf8") })
    return
  }
  const buffer = bufferFor(scope)
  if (buffer.ids.has(parsed.id)) return
  buffer.entries.push({ id: parsed.id, data })
  buffer.ids.add(parsed.id)
  buffer.bytes += Buffer.byteLength(data, "utf8")
  trim(buffer)
}

/**
 * 返回 `lastEventId` 之后的事件。找不到该 id（进程重启 / 缓冲轮转 / 被淘汰）时返回空数组。
 */
export function since(scope: string, lastEventId: string | undefined): ReplayEntry[] {
  if (!lastEventId) return []
  const buffer = buffers.get(scope)
  if (!buffer) return []
  const index = buffer.entries.findLastIndex((entry) => entry.id === lastEventId)
  if (index === -1) return []
  const replay = buffer.entries.slice(index + 1)
  if (replay.length > 0) log.debug("replay", { scope, lastEventId, count: replay.length })
  return replay
}

/**
 * 客户端带来的 Last-Event-ID 是否仍在本进程缓冲内。
 * false 表示无法增量续传（首次连接 / 服务端重启 / 缓冲已轮转），客户端必须全量重拉。
 *
 * 由于记录发生在事件产生路径，`has()` 为 true 即代表「从该游标到当前的事件记录完整」。
 */
export function has(scope: string, lastEventId: string | undefined): boolean {
  if (!lastEventId) return false
  return buffers.get(scope)?.ids.has(lastEventId) ?? false
}

/** Instance 销毁时清理对应 scope，避免 buffers 随 workspace 切换无限增长。 */
export function clearScope(scope: string) {
  buffers.delete(scope)
}

export function size(scope: string) {
  return buffers.get(scope)?.entries.length ?? 0
}

export function stats() {
  let entries = 0
  let bytes = 0
  for (const buffer of buffers.values()) {
    entries += buffer.entries.length
    bytes += buffer.bytes
  }
  return { scopes: buffers.size, entries, bytes }
}
