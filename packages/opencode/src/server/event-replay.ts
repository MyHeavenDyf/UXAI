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
// 病态上限:超大事件持续出现(淘汰水位线没机会推进)时,洞与 cursorSeq 会
// 无界增长。超过该数回退到旧语义——整段清空 scope。不能按数量丢老洞:
// 洞被丢掉后「洞之前的游标」会错误通过 has()(静默漏事件)。
const MAX_HOLES = 64

export type ReplayEntry = { id: string; data: string }

// 超大事件(>MAX_ENTRY_BYTES)无法回放,在缓冲里占一个 seq 槽位成为「洞」。
type Hole = { seq: number; id: string }

type ReplayBuffer = {
  // 只存真实可回放事件;seq 单调递增,含洞占用的槽位。
  entries: Array<ReplayEntry & { seq: number }>
  // id → seq 游标索引,含洞的 id(在线客户端收到过超大事件,游标可落在其上)。
  cursorSeq: Map<string, number>
  bytes: number
  nextSeq: number
  // 已被 trim 淘汰的最大 seq(水位线)。洞只在落后该水位线时修剪:
  // 此时比洞更早的游标必然已被淘汰,洞的失效作用不再命中任何在册游标。
  evictedUpTo: number
  // 升序;洞之后的游标仍可续传,洞之前的必须全量 bootstrap。
  // 水位线修剪之外有 MAX_HOLES 病态上限(超限整段清空回退旧语义):
  // 不能按数量丢老洞——那会让「洞之前的游标」错误地通过 has()(见上)。
  holes: Hole[]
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
  const created: ReplayBuffer = {
    entries: [],
    cursorSeq: new Map(),
    bytes: 0,
    nextSeq: 1,
    evictedUpTo: 0,
    holes: [],
  }
  buffers.set(scope, created)
  while (buffers.size > MAX_SCOPES) {
    const oldest = buffers.keys().next()
    if (oldest.done || oldest.value === scope) break
    buffers.delete(oldest.value)
  }
  return created
}

// 洞只影响「游标 seq < 洞 seq」的续传;只有当淘汰水位线越过洞之后,
// 比洞更早的游标才必然已不在册——此时修剪洞是安全的。
function pruneHoles(buffer: ReplayBuffer) {
  while (buffer.holes.length > 0 && buffer.holes[0]!.seq <= buffer.evictedUpTo) {
    const hole = buffer.holes.shift()!
    buffer.cursorSeq.delete(hole.id)
  }
}

function trim(buffer: ReplayBuffer) {
  // 同时限制条数与累计字节。被淘汰的 id 从索引移除，其游标随之失效 →
  // 下次重连 has() 为 false，走全量 bootstrap，不会出现「resumed 但不完整」。
  while (buffer.entries.length > MAX_REPLAY || (buffer.bytes > MAX_REPLAY_BYTES && buffer.entries.length > 1)) {
    const dropped = buffer.entries.shift()
    if (!dropped) break
    buffer.cursorSeq.delete(dropped.id)
    buffer.bytes -= Buffer.byteLength(dropped.data, "utf8")
    buffer.evictedUpTo = dropped.seq
  }
  pruneHoles(buffer)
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
  const buffer = bufferFor(scope)
  if (buffer.cursorSeq.has(parsed.id)) return
  const bytes = Buffer.byteLength(data, "utf8")
  if (bytes > MAX_ENTRY_BYTES) {
    // 超大事件占一个 seq 槽成为「洞」:游标在洞之前(断连中错过它)的客户端
    // has() 为 false → 全量 bootstrap,正确性与原「整段清空」一致;游标在洞
    // 之后(在线收到过它,包括恰好落在洞 id 上)仍可增量续传——不再被一次
    // 512KB+ 事件把所有重连客户端连坐成全量风暴(2026-12-17 卡顿 HAR)。
    const seq = buffer.nextSeq++
    buffer.holes.push({ seq, id: parsed.id })
    buffer.cursorSeq.set(parsed.id, seq)
    if (buffer.holes.length > MAX_HOLES) {
      // 病态流(超大事件持续出现、淘汰水位线推进不了)→ 回退旧语义整段清空:
      // 洞/cursorSeq 有界,所有客户端全量重同步,不出现「resumed 但漏事件」。
      buffers.delete(scope)
      log.warn("event too large to replay; too many holes, scope invalidated", { scope, bytes, holes: buffer.holes.length })
      return
    }
    log.warn("event too large to replay, gap recorded", { scope, bytes })
    return
  }
  const seq = buffer.nextSeq++
  buffer.entries.push({ id: parsed.id, data, seq })
  buffer.cursorSeq.set(parsed.id, seq)
  buffer.bytes += bytes
  trim(buffer)
}

/**
 * 返回 `lastEventId` 之后的事件。找不到该 id（进程重启 / 缓冲轮转 / 被淘汰）返回空数组。
 * 游标与当前之间隔着洞（超大事件未入缓冲）时同样返回空数组，且 `has()` 为 false——
 * 客户端必须全量 bootstrap，不能带着「resumed=true」漏事件。
 */
export function since(scope: string, lastEventId: string | undefined): ReplayEntry[] {
  if (!lastEventId) return []
  const buffer = buffers.get(scope)
  if (!buffer) return []
  const seq = buffer.cursorSeq.get(lastEventId)
  if (seq === undefined) return []
  if (buffer.holes.some((hole) => hole.seq > seq)) {
    log.debug("replay blocked by gap", { scope, lastEventId, holes: buffer.holes.length })
    return []
  }
  const replay = buffer.entries
    .filter((entry) => entry.seq > seq)
    .map(({ id, data }) => ({ id, data }))
  if (replay.length > 0) log.debug("replay", { scope, lastEventId, count: replay.length })
  return replay
}

/**
 * 客户端带来的 Last-Event-ID 是否仍在本进程缓冲内,且从它到当前的事件记录完整
 * (中途无洞)。false 表示无法增量续传（首次连接 / 服务端重启 / 缓冲已轮转 / 有洞），
 * 客户端必须全量重拉。
 */
export function has(scope: string, lastEventId: string | undefined): boolean {
  if (!lastEventId) return false
  const buffer = buffers.get(scope)
  if (!buffer) return false
  const seq = buffer.cursorSeq.get(lastEventId)
  if (seq === undefined) return false
  return !buffer.holes.some((hole) => hole.seq > seq)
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
  let holes = 0
  for (const buffer of buffers.values()) {
    entries += buffer.entries.length
    bytes += buffer.bytes
    holes += buffer.holes.length
  }
  return { scopes: buffers.size, entries, bytes, holes }
}
