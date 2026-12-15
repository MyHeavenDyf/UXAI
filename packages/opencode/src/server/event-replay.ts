import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "server" })

// 断线补偿用的有界环形缓冲。服务端此前从不发 SSE `id:`，客户端 Last-Event-ID
// 因此永远是死代码，断连窗口内的事件零补偿（2026-12-15 日志 5 次连接全部无补偿）。
const MAX_REPLAY = 500

export type ReplayEntry = { id: string; data: string }

// Global 与 Instance 事件的数据结构、作用域都不同，必须分缓冲。
// 共用一个进程级 buffer 会让全局重连回放出其他 Instance 的事件。
const buffers = new Map<string, ReplayEntry[]>()

function bufferFor(scope: string) {
  const existing = buffers.get(scope)
  if (existing) return existing
  const created: ReplayEntry[] = []
  buffers.set(scope, created)
  return created
}

function extractId(data: string): string | undefined {
  try {
    const parsed = JSON.parse(data) as { payload?: { id?: unknown }; id?: unknown }
    const id = parsed?.payload?.id ?? parsed?.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  } catch {
    return undefined
  }
}

/** 取出事件自带 id（不写缓冲），用于回放与实时事件去重。 */
export function idOf(data: string): string | undefined {
  return extractId(data)
}

/** 记录一条**新**下发的事件，返回可写入 SSE `id:` 字段的值。回放事件不得再次调用。 */
export function record(scope: string, data: string): string | undefined {
  const id = extractId(data)
  if (!id) return undefined
  const buffer = bufferFor(scope)
  buffer.push({ id, data })
  if (buffer.length > MAX_REPLAY) buffer.splice(0, buffer.length - MAX_REPLAY)
  return id
}

/**
 * 返回 `lastEventId` 之后的事件。找不到该 id（进程重启或缓冲已轮转）时返回空数组，
 * 宁可少补也不重放客户端可能已经处理过的事件。
 *
 * 用 findLastIndex：即便缓冲中因异常出现重复 ID，也从最后一次出现之后开始回放，
 * 避免把同一事件重复投递给客户端。
 */
export function since(scope: string, lastEventId: string | undefined): ReplayEntry[] {
  if (!lastEventId) return []
  const buffer = bufferFor(scope)
  const index = buffer.findLastIndex((entry) => entry.id === lastEventId)
  if (index === -1) return []
  const replay = buffer.slice(index + 1)
  if (replay.length > 0) {
    log.info("event replay", { scope, lastEventId, count: replay.length })
  }
  return replay
}

/**
 * 客户端带来的 Last-Event-ID 是否仍在本进程缓冲内。
 * false 表示无法增量续传（首次连接 / 服务端重启 / 缓冲已轮转），客户端必须全量重拉。
 */
export function has(scope: string, lastEventId: string | undefined): boolean {
  if (!lastEventId) return false
  return bufferFor(scope).some((entry) => entry.id === lastEventId)
}

export function size(scope: string) {
  return bufferFor(scope).length
}
