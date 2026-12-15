import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "server" })

// 断线补偿用的有界环形缓冲。服务端此前从不发 SSE `id:`，客户端 Last-Event-ID
// 因此永远是死代码，断连窗口内的事件零补偿（本次日志 5 次连接全部无补偿）。
const MAX_REPLAY = 500

type ReplayEntry = { id: string; data: string }

const buffer: ReplayEntry[] = []

function extractId(data: string): string | undefined {
  try {
    const parsed = JSON.parse(data) as { payload?: { id?: unknown }; id?: unknown }
    const id = parsed?.payload?.id ?? parsed?.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  } catch {
    return undefined
  }
}

/** 记录一条已下发的事件，返回可写入 SSE `id:` 字段的值。 */
export function record(data: string): string | undefined {
  const id = extractId(data)
  if (!id) return undefined
  buffer.push({ id, data })
  if (buffer.length > MAX_REPLAY) buffer.splice(0, buffer.length - MAX_REPLAY)
  return id
}

/**
 * 返回 `lastEventId` 之后的事件。找不到该 id（进程重启或缓冲已轮转）时返回空数组，
 * 宁可少补也不重放客户端可能已经处理过的事件。
 */
export function since(lastEventId: string | undefined): ReplayEntry[] {
  if (!lastEventId) return []
  const index = buffer.findIndex((entry) => entry.id === lastEventId)
  if (index === -1) return []
  const replay = buffer.slice(index + 1)
  if (replay.length > 0) {
    log.info("global event replay", { lastEventId, count: replay.length })
  }
  return replay
}

/**
 * 客户端带来的 Last-Event-ID 是否仍在本进程缓冲内。
 * false 表示无法增量续传（首次连接 / 服务端重启 / 缓冲已轮转），客户端必须全量重拉。
 */
export function has(lastEventId: string | undefined): boolean {
  if (!lastEventId) return false
  return buffer.some((entry) => entry.id === lastEventId)
}

export function size() {
  return buffer.length
}
