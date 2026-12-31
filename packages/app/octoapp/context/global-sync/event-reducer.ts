import { octoLog } from "@/utils/octo-log"
import { Binary } from "@opencode-ai/core/util/binary"
import { produce, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import type {
  Message,
  Part,
  PermissionRequest,
  Project,
  QuestionRequest,
  Session,
  SessionStatus,
  SnapshotFileDiff,
  Todo,
} from "@opencode-ai/sdk/v2/client"
import type { State, VcsCache } from "./types"
import { activeSessions } from "./active-sessions"
import { trimSessions } from "./session-trim"
import { dropSessionCaches } from "./session-cache"
import { diffs as list, message as clean } from "@/utils/diffs"
import { INSIGHT_AGENT } from "@/constants/agent"
import { clearSessionSnapshots } from "@/pages/make/utils/snapshot-store"
import { clearSessionTabs } from "@/pages/make/utils/tab-state-store"

const SKIP_PARTS = new Set(["patch", "step-start", "step-finish"])

// ── Pending delta buffer ──────────────────────────────────────────────
// 当 store.part[messageID] 被 cleanup/evict 删除后,后续的 message.part.delta
// 事件会因 if (!parts) break 被静默丢弃,导致后续模型回复不显示。
// 此 buffer 暂存 parts 缺失期间的 delta,等 message.part.updated 重建数组后回放。
const pendingDeltas = new Map<string, Map<string, Array<{ field: string; delta: string }>>>()

function bufferDelta(messageID: string, partID: string, field: string, delta: string) {
  let partMap = pendingDeltas.get(messageID)
  if (!partMap) {
    partMap = new Map()
    pendingDeltas.set(messageID, partMap)
  }
  let entries = partMap.get(partID)
  if (!entries) {
    entries = []
    partMap.set(partID, entries)
  }
  // 上限兜底:parts 始终未重建的异常流(如 SSE 中断后残留)不应无限占用内存。
  // 正常路径下 part 结束快照到达即回放清空,远达不到此上限。
  let total = entries.reduce((sum, e) => sum + e.delta.length, 0)
  if (total + delta.length > 2_000_000) return
  entries.push({ field, delta })
}

function replayDeltas(part: Part): Part {
  const partMap = pendingDeltas.get(part.messageID)
  if (!partMap) return part
  const entries = partMap.get(part.id)
  if (!entries || entries.length === 0) return part
  const merged = { ...part }
  // SSE 保序:缓冲 delta 之后到达的 part.updated 快照必然已包含这些 delta
  // (服务端只在 part start/end 发全量快照,中间仅有 delta)。若快照字段已以
  // 累积缓冲内容结尾,跳过回放,否则会拼接出重复文本。
  const byField = new Map<string, string>()
  for (const { field, delta } of entries) {
    byField.set(field, (byField.get(field) ?? "") + delta)
  }
  for (const [field, delta] of byField) {
    const existing = (merged as Record<string, unknown>)[field] as string | undefined
    if (typeof existing === "string" && existing.endsWith(delta)) continue
    ;(merged as Record<string, unknown>)[field] = (typeof existing === "string" ? existing : "") + delta
  }
  partMap.delete(part.id)
  if (partMap.size === 0) pendingDeltas.delete(part.messageID)
  return merged
}

function clearPendingDeltas(messageID: string) {
  pendingDeltas.delete(messageID)
}

// 服务端默认标题格式:`New session - <iso>` / `Child session - <iso>`(见 opencode session.ts)
const DEFAULT_TITLE_RE = /^(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
function isDefaultSessionTitle(title: string | undefined): boolean {
  return !!title && DEFAULT_TITLE_RE.test(title)
}

// 标题单向护栏:已经是真标题时,不允许默认标题倒灌覆盖。
// 每个 session.updated SSE 带的是整条会话全量快照(server projectors getWithCategory),
// 任务型首轮 MCP 工具调用并发产生大量 session.updated,某条在标题写库前读出的快照会带默认
// 标题;若它晚于标题那条到达客户端,reconcile 全量替换就会把已生成的标题抹回默认值。
// 顺带打 [octo:title] 日志区分病因:看到 "set" 说明标题确已生成;看到 "kept" 说明确实发生
// 了默认标题倒灌(已被本护栏挡下)——外网控制台即可观察,无需抓 SSE。
// 仅对 insight 会话(agent === INSIGHT_AGENT)生效,不影响 make 等其它页面的会话标题行为。
function keepRealSessionTitle(prev: Session | undefined, next: Session): Session {
  if (next.agent !== INSIGHT_AGENT) return next
  if (prev && !isDefaultSessionTitle(prev.title) && isDefaultSessionTitle(next.title)) {
    octoLog("[octo:title] kept", { sessionID: next.id, kept: prev.title })
    return { ...next, title: prev.title }
  }
  if (!isDefaultSessionTitle(next.title) && next.title !== prev?.title) {
    octoLog("[octo:title] set", { sessionID: next.id, title: next.title })
  }
  return next
}

export function applyGlobalEvent(input: {
  event: { type: string; properties?: unknown }
  project: Project[]
  setGlobalProject: (next: Project[] | ((draft: Project[]) => Project[])) => void
  refresh: () => void
}) {
  if (input.event.type === "global.disposed" || input.event.type === "server.connected") {
    octoLog("[octo:evt] global event → refresh", { type: input.event.type, t: Date.now() })
    input.refresh()
    return
  }

  if (input.event.type !== "project.updated") return
  const properties = input.event.properties as Project
  const result = Binary.search(input.project, properties.id, (s) => s.id)
  if (result.found) {
    input.setGlobalProject(
      produce((draft) => {
        draft[result.index] = { ...draft[result.index], ...properties }
      }),
    )
    return
  }
  input.setGlobalProject(
    produce((draft) => {
      draft.splice(result.index, 0, properties)
    }),
  )
}

function cleanupSessionCaches(
  setStore: SetStoreFunction<State>,
  sessionID: string,
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void,
) {
  if (!sessionID) return
  setSessionTodo?.(sessionID, undefined)
  setStore(
    produce((draft) => {
      dropSessionCaches(draft, [sessionID])
    }),
  )
}

export function cleanupDroppedSessionCaches(
  store: Store<State>,
  setStore: SetStoreFunction<State>,
  next: Session[],
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void,
) {
  const keep = new Set(next.map((item) => item.id))
  // 保护正在 streaming (busy) 的 session 缓存不被 trim/cleanup 误删。
  // Make 页面会在 streaming 中创建子 session (octo_make_plan / ict_pattern),
  // session.created 事件会触发 trimSessions → cleanupDroppedSessionCaches,
  // 若不保护 busy session,其 store.message / store.part 会被删除,
  // 导致 InsightTurn 内容突然清空 + 后续 delta 被静默丢弃。
  for (const sid of Object.keys(store.session_status)) {
    if (store.session_status[sid]?.type === "busy") keep.add(sid)
  }
  const stale = [
    ...Object.keys(store.message),
    ...Object.keys(store.session_diff),
    ...Object.keys(store.todo),
    ...Object.keys(store.permission),
    ...Object.keys(store.question),
    ...Object.keys(store.session_status),
    ...Object.values(store.part)
      .map((parts) => parts?.find((part) => !!part?.sessionID)?.sessionID)
      .filter((sessionID): sessionID is string => !!sessionID),
  ].filter((sessionID, index, list) => !keep.has(sessionID) && list.indexOf(sessionID) === index)
  if (stale.length === 0) return
  for (const sessionID of stale) {
    setSessionTodo?.(sessionID, undefined)
    clearSessionSnapshots(sessionID)
    clearSessionTabs(sessionID)
  }
  setStore(
    produce((draft) => {
      dropSessionCaches(draft, stale)
    }),
  )
}

export function applyDirectoryEvent(input: {
  event: { type: string; properties?: unknown }
  store: Store<State>
  setStore: SetStoreFunction<State>
  push: (directory: string) => void
  directory: string
  loadLsp: () => void
  vcsCache?: VcsCache
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void
  invalidateMcp?: () => void
}) {
  const event = input.event
  switch (event.type) {
    case "server.instance.disposed": {
      input.push(input.directory)
      return
    }
    case "session.created": {
      const info = (event.properties as { info: Session }).info
      if (input.store.deleted?.[info.id]) input.setStore("deleted", info.id, undefined)
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (result.found) {
        input.setStore("session", result.index, reconcile(keepRealSessionTitle(input.store.session[result.index], info)))
        break
      }
      const next = input.store.session.slice()
      next.splice(result.index, 0, info)
      const trimmed = trimSessions(next, {
        limit: input.store.limit,
        permission: input.store.permission,
        active: activeSessions(input.directory),
      })
      input.setStore("session", reconcile(trimmed, { key: "id" }))
      cleanupDroppedSessionCaches(input.store, input.setStore, trimmed, input.setSessionTodo)
      if (!info.parentID) input.setStore("sessionTotal", (value) => value + 1)
      break
    }
    case "session.updated": {
      const info = (event.properties as { info: Session }).info
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (info.time.archived) {
        input.setStore("deleted", info.id, true)
        if (result.found) {
          input.setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 1)
            }),
          )
        }
        cleanupSessionCaches(input.setStore, info.id, input.setSessionTodo)
        if (info.parentID) break
        input.setStore("sessionTotal", (value) => Math.max(0, value - 1))
        break
      }
      if (input.store.deleted?.[info.id]) input.setStore("deleted", info.id, undefined)
      if (result.found) {
        input.setStore("session", result.index, reconcile(keepRealSessionTitle(input.store.session[result.index], info)))
        break
      }
      const next = input.store.session.slice()
      next.splice(result.index, 0, info)
      const trimmed = trimSessions(next, {
        limit: input.store.limit,
        permission: input.store.permission,
        active: activeSessions(input.directory),
      })
      input.setStore("session", reconcile(trimmed, { key: "id" }))
      cleanupDroppedSessionCaches(input.store, input.setStore, trimmed, input.setSessionTodo)
      break
    }
    case "session.deleted": {
      const info = (event.properties as { info: Session }).info
      input.setStore("deleted", info.id, true)
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (result.found) {
        input.setStore(
          "session",
          produce((draft) => {
            draft.splice(result.index, 1)
          }),
        )
      }
      cleanupSessionCaches(input.setStore, info.id, input.setSessionTodo)
      // 删除是终态:清理该 session 的 tab 恢复存档,防止 localStorage 泄漏
      clearSessionTabs(info.id)
      if (info.parentID) break
      input.setStore("sessionTotal", (value) => Math.max(0, value - 1))
      break
    }
    case "session.diff": {
      const props = event.properties as { sessionID: string; diff: SnapshotFileDiff[] }
      input.setStore("session_diff", props.sessionID, reconcile(list(props.diff), { key: "file" }))
      break
    }
    case "todo.updated": {
      const props = event.properties as { sessionID: string; todos: Todo[] }
      input.setStore("todo", props.sessionID, reconcile(props.todos, { key: "id" }))
      input.setSessionTodo?.(props.sessionID, props.todos)
      break
    }
    case "session.status": {
      const props = event.properties as { sessionID: string; status: SessionStatus }
      input.setStore("session_status", props.sessionID, reconcile(props.status))
      break
    }
    case "message.updated": {
      const info = clean((event.properties as { info: Message }).info)
      const messages = input.store.message[info.sessionID]
      if (!messages) {
        input.setStore("message", info.sessionID, [info])
        break
      }
      const result = Binary.search(messages, info.id, (m) => m.id)
      if (result.found) {
        input.setStore("message", info.sessionID, result.index, reconcile(info))
        break
      }
      input.setStore(
        "message",
        info.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, info)
        }),
      )
      break
    }
    case "message.removed": {
      const props = event.properties as { sessionID: string; messageID: string }
      clearPendingDeltas(props.messageID)
      input.setStore(
        produce((draft) => {
          const messages = draft.message[props.sessionID]
          if (messages) {
            const result = Binary.search(messages, props.messageID, (m) => m.id)
            if (result.found) messages.splice(result.index, 1)
          }
          delete draft.part[props.messageID]
        }),
      )
      break
    }
    case "message.part.updated": {
      const part = (event.properties as { part: Part }).part
      if (SKIP_PARTS.has(part.type)) break
      const parts = input.store.part[part.messageID]
      if (!parts) {
        // Fix 2: 重建 parts 数组时回放 buffer 中暂存的 delta
        input.setStore("part", part.messageID, [replayDeltas(part)])
        break
      }
      const result = Binary.search(parts, part.id, (p) => p.id)
      if (result.found) {
        const existing = parts[result.index]
        const merged = { ...part } as Record<string, unknown>
        // 思考迁移清零
        const incomingMeta = (part as Record<string, unknown>).metadata as
          | Record<string, unknown>
          | undefined
        const intentionalClear = incomingMeta?.thinking_cleared === true
        // Fix 4: 保留本地更长的 delta 累积文本,避免 message.part.updated
        // 用服务端快照(可能落后于 streaming)覆盖已累积的文本
        const existingText = (existing as Record<string, unknown>).text
        const partText = (part as Record<string, unknown>).text
        if (!intentionalClear && typeof existingText === "string") {
          if (typeof partText !== "string" || existingText.length > partText.length) {
            merged.text = existingText
          }
        }
        // Fix 2: 回放 buffer 中暂存的 delta
        input.setStore("part", part.messageID, result.index, reconcile(replayDeltas(merged as Part)))
        break
      }
      input.setStore(
        "part",
        part.messageID,
        produce((draft) => {
          draft.splice(result.index, 0, replayDeltas(part))
        }),
      )
      break
    }
    case "message.part.removed": {
      const props = event.properties as { messageID: string; partID: string }
      const parts = input.store.part[props.messageID]
      if (!parts) break
      const result = Binary.search(parts, props.partID, (p) => p.id)
      if (result.found) {
        input.setStore(
          produce((draft) => {
            const list = draft.part[props.messageID]
            if (!list) return
            const next = Binary.search(list, props.partID, (p) => p.id)
            if (!next.found) return
            list.splice(next.index, 1)
            if (list.length === 0) delete draft.part[props.messageID]
          }),
        )
      }
      break
    }
    case "message.part.delta": {
      const props = event.properties as { messageID: string; partID: string; field: string; delta: string }
      const parts = input.store.part[props.messageID]
      // Fix 2: parts 缺失时 buffer delta,等 message.part.updated 重建后回放,
      // 而非静默丢弃(原 if (!parts) break 会导致后续回复永久丢失)
      if (!parts) {
        bufferDelta(props.messageID, props.partID, props.field, props.delta)
        break
      }
      const result = Binary.search(parts, props.partID, (p) => p.id)
      if (!result.found) {
        bufferDelta(props.messageID, props.partID, props.field, props.delta)
        break
      }
      const part = parts[result.index]
      const field = props.field as keyof typeof part
      const existing = part[field] as string | undefined
      if (existing?.endsWith(props.delta)) break
      input.setStore(
        "part",
        props.messageID,
        produce((draft) => {
          const part = draft[result.index]
          const field = props.field as keyof typeof part
          const existing = part[field] as string | undefined
          ;(part[field] as string) = (existing ?? "") + props.delta
        }),
      )
      break
    }
    case "vcs.branch.updated": {
      const props = event.properties as { branch?: string }
      if (input.store.vcs?.branch === props.branch) break
      const next = { ...input.store.vcs, branch: props.branch }
      input.setStore("vcs", next)
      if (input.vcsCache) input.vcsCache.setStore("value", next)
      break
    }
    case "permission.asked": {
      const permission = event.properties as PermissionRequest
      const permissions = input.store.permission[permission.sessionID]
      if (!permissions) {
        input.setStore("permission", permission.sessionID, [permission])
        break
      }
      const result = Binary.search(permissions, permission.id, (p) => p.id)
      if (result.found) {
        input.setStore("permission", permission.sessionID, result.index, reconcile(permission))
        break
      }
      input.setStore(
        "permission",
        permission.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, permission)
        }),
      )
      break
    }
    case "permission.replied": {
      const props = event.properties as { sessionID: string; requestID: string }
      const permissions = input.store.permission[props.sessionID]
      if (!permissions) break
      const result = Binary.search(permissions, props.requestID, (p) => p.id)
      if (!result.found) break
      input.setStore(
        "permission",
        props.sessionID,
        produce((draft) => {
          draft.splice(result.index, 1)
        }),
      )
      break
    }
    case "question.asked": {
      const question = event.properties as QuestionRequest
      const questions = input.store.question[question.sessionID]
      if (!questions) {
        input.setStore("question", question.sessionID, [question])
        break
      }
      const result = Binary.search(questions, question.id, (q) => q.id)
      if (result.found) {
        input.setStore("question", question.sessionID, result.index, reconcile(question))
        break
      }
      input.setStore(
        "question",
        question.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, question)
        }),
      )
      break
    }
    case "question.replied":
    case "question.rejected": {
      const props = event.properties as { sessionID: string; requestID: string }
      const questions = input.store.question[props.sessionID]
      if (!questions) break
      const result = Binary.search(questions, props.requestID, (q) => q.id)
      if (!result.found) break
      input.setStore(
        "question",
        props.sessionID,
        produce((draft) => {
          draft.splice(result.index, 1)
        }),
      )
      break
    }
    case "lsp.updated": {
      input.loadLsp()
      break
    }
    case "mcp.tools.changed": {
      input.invalidateMcp?.()
      break
    }
    case "skill.used": {
      // skill 使用事件由前端 hook 消费（打点上报等）
      break
    }
  }
}
