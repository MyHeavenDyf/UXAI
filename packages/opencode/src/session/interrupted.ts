import { and, desc, eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@/storage/db"
import * as Log from "@opencode-ai/core/util/log"
import { MessageV2 } from "./message-v2"
import { MessageTable, PartTable } from "./session.sql"
import { Session } from "./session"
import { SessionStatus } from "./status"
import type { SessionID } from "./schema"

const log = Log.create({ service: "session-interrupted" })

/**
 * 进程被硬杀（关闭 App / 重启服务）时，正在执行的工具 part 会以 pending/running
 * 落库，但收尾逻辑永远不会再运行。重启后 session_status 是内存态、会回到 idle，
 * 这些 part 却一直停在 running，前端据此把历史轮次显示成「运行中」。
 *
 * 这里按“这一轮是否还可能继续执行”来收尾：
 * - 所属 assistant 消息已有 time.completed：请求已结束，不可能还有运行中的工具；
 * - 所属消息之后已有新的 assistant 消息：本轮已被新请求接续，旧的 part 不会再有结果；
 * - 会话当前不是 busy/retry：没有任何执行中的轮次，所有 pending/running 都是残留。
 *
 * 只更新工具状态并补消息的完成时间，不改 error/finish：这样历史产物与正文仍按
 * 正常轮次展示，不会被当成用户主动中止（isAborted 会隐藏 outputCards）。
 */
export const recoverSession = Effect.fn("SessionInterrupted.recover")(function* (sessionID: SessionID) {
  const session = yield* Session.Service
  const status = yield* SessionStatus.Service
  const active = (yield* status.get(sessionID)).type !== "idle"
  const now = Date.now()

  const candidates = Database.use((db) =>
    db
      .select({ part: PartTable, message: MessageTable })
      .from(PartTable)
      .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
      .where(
        and(
          eq(PartTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
          sql`json_extract(${PartTable.data}, '$.type') = 'tool'`,
          sql`json_extract(${PartTable.data}, '$.state.status') in ('pending','running')`,
        ),
      )
      .all(),
  )
  if (candidates.length === 0) return 0

  const latest = Database.use((db) =>
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get(),
  )

  let recovered = 0
  const finalized = new Set<string>()
  for (const row of candidates) {
    const part = row.part.data as MessageV2.Part
    if (part.type !== "tool") continue
    const message = row.message.data as MessageV2.Assistant
    const completed = message.time?.completed !== undefined
    // 仍是当前会话最新的 assistant 消息且会话正在运行：这是真正执行中的工具。
    if (!completed && active && row.message.id === latest?.id) continue

    const state = part.state
    const metadata = "metadata" in state ? state.metadata : undefined
    const start = state.status === "running" ? state.time.start : now
    const interrupted: MessageV2.ToolStateError = {
      status: "error",
      input: state.input,
      error: "Tool execution aborted",
      metadata: {
        ...(metadata ?? {}),
        interrupted: true,
        interruptedStage: state.status === "running" ? "execution" : "input",
        ...(state.status === "running" ? { resultUnknown: true } : {}),
      },
      time: { start, end: now },
    }

    yield* session.updatePart({
      ...part,
      id: row.part.id,
      sessionID: row.part.session_id,
      messageID: row.part.message_id,
      state: interrupted,
    })
    if (!completed && !finalized.has(row.message.id)) {
      yield* session.updateMessage({
        ...message,
        id: row.message.id,
        sessionID: row.message.session_id,
        time: { ...message.time, completed: now },
      })
      finalized.add(row.message.id)
    }
    recovered++
  }

  if (recovered > 0) log.warn("recovered interrupted tool parts", { sessionID, recovered })
  return recovered
})

export * as SessionInterrupted from "./interrupted"
