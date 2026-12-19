import { batch, createEffect, createMemo, onCleanup, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { Binary } from "@opencode-ai/core/util/binary"
import { retry } from "@opencode-ai/core/util/retry"
import { createSimpleContext } from "@opencode-ai/ui/context"
import {
  clearSessionPrefetch,
  getSessionPrefetch,
  getSessionPrefetchPromise,
  setSessionPrefetch,
} from "./global-sync/session-prefetch"
import { useGlobalSync } from "./global-sync"
import { useGlobalSDK } from "./global-sdk"
import { useSDK } from "./sdk"
import type { Message, Part, Session } from "@opencode-ai/sdk/v2/client"
import { SESSION_CACHE_LIMIT, dropSessionCaches, pickSessionCacheEvictions } from "./global-sync/session-cache"
import { createSessionPinRegistry } from "./global-sync/session-pin"
import { diffs as list, message as clean } from "@/utils/diffs"
import { createSessionMetaLoader } from "./global-sync/session-meta"
import { createPerfLogger, disposePerfLogger, newPerfTraceId, PERF_PREFIX, PERF_TRACE_HEADER } from "@/utils/perf-log"

const SKIP_PARTS = new Set(["patch", "step-start", "step-finish"])

function sortParts(parts: Part[]) {
  return parts.filter((part) => !!part?.id).sort((a, b) => cmp(a.id, b.id))
}

function runInflight(map: Map<string, Promise<void>>, key: string, task: () => Promise<void>, opts?: { force?: boolean }) {
  const pending = map.get(key)
  if (pending && !opts?.force) return pending
  // force 不能直接复用 pending:普通同步命中缓存会提前返回,force 语义被吞掉
  // (重连补拉正撞上普通同步时,断连窗口内丢的事件就补不回来了)。改为排在
  // pending 之后串行执行,保住强制重取又不并发写同一会话的 store;pending
  // 失败不阻断 force——恢复动作不应因上一次尝试报错而跳过。
  const chained = pending ? pending.catch(() => {}) : Promise.resolve()
  const promise = chained
    .then(() => task())
    .finally(() => {
      if (map.get(key) === promise) map.delete(key)
    })
  map.set(key, promise)
  return promise
}

const keyFor = (directory: string, id: string) => `${directory}\n${id}`

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function merge<T extends { id: string }>(a: readonly T[], b: readonly T[]) {
  const map = new Map(a.map((item) => [item.id, item] as const))
  for (const item of b) map.set(item.id, item)
  return [...map.values()].sort((x, y) => cmp(x.id, y.id))
}

type OptimisticStore = {
  message: Record<string, Message[] | undefined>
  part: Record<string, Part[] | undefined>
}

type OptimisticAddInput = {
  sessionID: string
  message: Message
  parts: Part[]
}

type OptimisticRemoveInput = {
  sessionID: string
  messageID: string
}

type OptimisticItem = {
  message: Message
  parts: Part[]
}

type MessagePage = {
  session: Message[]
  part: { id: string; part: Part[] }[]
  cursor?: string
  complete: boolean
}

const hasParts = (parts: Part[] | undefined, want: Part[]) => {
  if (!parts) return want.length === 0
  return want.every((part) => Binary.search(parts, part.id, (item) => item.id).found)
}

const mergeParts = (parts: Part[] | undefined, want: Part[]) => {
  if (!parts) return sortParts(want)
  const next = [...parts]
  let changed = false
  for (const part of want) {
    const result = Binary.search(next, part.id, (item) => item.id)
    if (result.found) continue
    next.splice(result.index, 0, part)
    changed = true
  }
  if (!changed) return parts
  return next
}

export function mergeOptimisticPage(page: MessagePage, items: OptimisticItem[]) {
  if (items.length === 0) return { ...page, confirmed: [] as string[] }

  const session = [...page.session]
  const part = new Map(page.part.map((item) => [item.id, sortParts(item.part)]))
  const confirmed: string[] = []

  for (const item of items) {
    const result = Binary.search(session, item.message.id, (message) => message.id)
    const found = result.found
    if (!found) session.splice(result.index, 0, item.message)

    const current = part.get(item.message.id)
    if (found && hasParts(current, item.parts)) {
      confirmed.push(item.message.id)
      continue
    }

    part.set(item.message.id, mergeParts(current, item.parts))
  }

  return {
    cursor: page.cursor,
    complete: page.complete,
    session,
    part: [...part.entries()].sort((a, b) => cmp(a[0], b[0])).map(([id, part]) => ({ id, part })),
    confirmed,
  }
}

export function resolveMessagePage(input: {
  mode?: "replace" | "prepend"
  fetched: Message[]
  existing: Message[] | undefined
  busy?: boolean
}): Message[] {
  const existing = input.existing ?? []
  if (input.mode === "prepend") return merge(existing, input.fetched)
  if (existing.length === 0) return input.fetched
  // Fix 7: replace 模式下,busy 期间的快照可能落后于 SSE(同 Fix 3 保护 parts 的理由),
  // 空页则几乎必然是「初始 GET 先于 prompt POST 发出」的过期快照;
  // 两者都 merge 保留本地已有消息,避免整体替换把 SSE 刚写入的消息擦除
  // (擦除后空数组被视为已加载/已缓存,InsightTurn 永久空白)
  if (input.busy || input.fetched.length === 0) return merge(existing, input.fetched)
  return input.fetched
}

export function applyOptimisticAdd(draft: OptimisticStore, input: OptimisticAddInput) {
  const messages = draft.message[input.sessionID]
  if (messages) {
    const result = Binary.search(messages, input.message.id, (m) => m.id)
    messages.splice(result.index, 0, input.message)
  } else {
    draft.message[input.sessionID] = [input.message]
  }
  draft.part[input.message.id] = sortParts(input.parts)
}

export function applyOptimisticRemove(draft: OptimisticStore, input: OptimisticRemoveInput) {
  const messages = draft.message[input.sessionID]
  if (messages) {
    const result = Binary.search(messages, input.messageID, (m) => m.id)
    if (result.found) messages.splice(result.index, 1)
  }
  delete draft.part[input.messageID]
}

function setOptimisticAdd(setStore: (...args: unknown[]) => void, input: OptimisticAddInput) {
  setStore("message", input.sessionID, (messages: Message[] | undefined) => {
    if (!messages) return [input.message]
    const result = Binary.search(messages, input.message.id, (m) => m.id)
    const next = [...messages]
    next.splice(result.index, 0, input.message)
    return next
  })
  setStore("part", input.message.id, sortParts(input.parts))
}

function setOptimisticRemove(setStore: (...args: unknown[]) => void, input: OptimisticRemoveInput) {
  setStore("message", input.sessionID, (messages: Message[] | undefined) => {
    if (!messages) return messages
    const result = Binary.search(messages, input.messageID, (m) => m.id)
    if (!result.found) return messages
    const next = [...messages]
    next.splice(result.index, 1)
    return next
  })
  setStore("part", (part: Record<string, Part[] | undefined>) => {
    if (!(input.messageID in part)) return part
    const next = { ...part }
    delete next[input.messageID]
    return next
  })
}

export const { use: useSync, provider: SyncProvider } = createSimpleContext({
  name: "Sync",
  init: () => {
    const globalSync = useGlobalSync()
    const globalSDK = useGlobalSDK()
    const sdk = useSDK()
    // 快照 client：sdk.client 是随 directory 变化的 getter，dispose 时必须释放创建 logger 的那一个。
    const perfClient = sdk.client
    const perf = createPerfLogger(perfClient, { directory: sdk.directory, identity: sdk.logIdentity })

    type Child = ReturnType<(typeof globalSync)["child"]>
    type Setter = Child[1]

    // 首次渲染期 child() 会同步触发 onBootstrap,必须先同步上报活跃目录,
    // 否则首条消息所在目录会被当成普通目录入队、排在后台补拉之后。
    untrack(() => globalSync.setActiveDirectory(sdk.directory))
    const current = createMemo(() => globalSync.child(sdk.directory))
    // 后续路由切换由 effect 跟进。
    createEffect(() => {
      globalSync.setActiveDirectory(sdk.directory)
    })
    onCleanup(() => {
      globalSync.setActiveDirectory(undefined)
      disposePerfLogger(perf)
    })
    const target = (directory?: string) => {
      if (!directory || directory === sdk.directory) return current()
      return globalSync.child(directory)
    }
    const absolute = (path: string) => (current()[0].path.directory + "/" + path).replace("//", "/")
    const initialMessagePageSize = 800
    const historyMessagePageSize = 2000
    const inflight = new Map<string, Promise<void>>()
    const inflightDiff = new Map<string, Promise<void>>()
    const inflightTodo = new Map<string, Promise<void>>()
    const optimistic = new Map<string, Map<string, OptimisticItem>>()
    const maxDirs = 30
    const seen = new Map<string, Set<string>>()
    const [meta, setMeta] = createStore({
      limit: {} as Record<string, number>,
      cursor: {} as Record<string, string | undefined>,
      complete: {} as Record<string, boolean>,
      loading: {} as Record<string, boolean>,
      initial: {} as Record<string, number>,
    })

    const getSession = (sessionID: string) => {
      const store = current()[0]
      const match = Binary.search(store.session, sessionID, (s) => s.id)
      if (match.found) return store.session[match.index]
      return undefined
    }

    const writeSession = (setStore: Setter, sessionID: string, data: Session) => {
      setStore(
        "session",
        produce((draft) => {
          const match = Binary.search(draft, sessionID, (s) => s.id)
          if (match.found) {
            draft[match.index] = data
            return
          }
          draft.splice(match.index, 0, data)
        }),
      )
    }

    // Session 元数据唯一加载入口：store 命中直接返回，未命中按 directory+sessionID
    // 合并 in-flight 请求并写回同一 Store，供页面 Resource 与 syncSession 共用。
    const sessionMeta = createSessionMetaLoader({
      read: (directory, sessionID) => {
        const [store] = globalSync.child(directory, { bootstrap: false })
        const match = Binary.search(store.session, sessionID, (s) => s.id)
        return match.found ? store.session[match.index] : undefined
      },
      load: async (_directory, sessionID) => {
        const response = await retry(() => sdk.client.session.get({ sessionID }))
        return (response.data as Session | undefined) ?? undefined
      },
      apply: (directory, sessionID, session, canApply) => {
        if (canApply && !canApply()) return
        const [, setStore] = globalSync.child(directory)
        writeSession(setStore, sessionID, session)
      },
      key: keyFor,
    })

    const loadSessionMeta = (
      directory: string,
      sessionID: string,
      opts?: { force?: boolean; canApply?: () => boolean },
    ) => sessionMeta.ensure(directory, sessionID, opts)

    const setOptimistic = (directory: string, sessionID: string, item: OptimisticItem) => {
      const key = keyFor(directory, sessionID)
      const list = optimistic.get(key)
      if (list) {
        list.set(item.message.id, { message: item.message, parts: sortParts(item.parts) })
        return
      }
      optimistic.set(key, new Map([[item.message.id, { message: item.message, parts: sortParts(item.parts) }]]))
    }

    const clearOptimistic = (directory: string, sessionID: string, messageID?: string) => {
      const key = keyFor(directory, sessionID)
      if (!messageID) {
        optimistic.delete(key)
        return
      }

      const list = optimistic.get(key)
      if (!list) return
      list.delete(messageID)
      if (list.size === 0) optimistic.delete(key)
    }

    const getOptimistic = (directory: string, sessionID: string) => [
      ...(optimistic.get(keyFor(directory, sessionID))?.values() ?? []),
    ]

    const seenFor = (directory: string) => {
      const existing = seen.get(directory)
      if (existing) {
        seen.delete(directory)
        seen.set(directory, existing)
        return existing
      }
      const created = new Set<string>()
      seen.set(directory, created)
      while (seen.size > maxDirs) {
        const first = seen.keys().next().value
        if (!first) break
        const stale = [...(seen.get(first) ?? [])]
        seen.delete(first)
        const [, setStore] = globalSync.child(first, { bootstrap: false })
        evict(first, setStore, stale)
      }
      return created
    }

    const clearMeta = (directory: string, sessionIDs: string[]) => {
      if (sessionIDs.length === 0) return
      for (const sessionID of sessionIDs) {
        clearOptimistic(directory, sessionID)
      }
      setMeta(
        produce((draft) => {
          for (const sessionID of sessionIDs) {
            const key = keyFor(directory, sessionID)
            delete draft.limit[key]
            delete draft.cursor[key]
            delete draft.complete[key]
            delete draft.loading[key]
            delete draft.initial[key]
          }
        }),
      )
    }

    const evict = (directory: string, setStore: Setter, sessionIDs: string[]) => {
      if (sessionIDs.length === 0) return
      clearSessionPrefetch(directory, sessionIDs)
      for (const sessionID of sessionIDs) {
        globalSync.todo.set(sessionID, undefined)
      }
      setStore(
        produce((draft) => {
          dropSessionCaches(draft, sessionIDs)
        }),
      )
      clearMeta(directory, sessionIDs)
    }

    const pendingShrinkDirs = new Set<string>()
    let shrinkTimer: ReturnType<typeof setTimeout> | undefined
    let pinDisposed = false
    const SHRINK_BATCH_SIZE = 8
    const shrinkDirectory = (directory: string) => {
      const seenSet = seen.get(directory)
      if (!seenSet || seenSet.size <= SESSION_CACHE_LIMIT) return
      const [store, setStore] = globalSync.child(directory, { bootstrap: false })
      const preserve = new Set([
        ...Object.keys(store.session_status).filter((sid) => store.session_status[sid]?.type === "busy"),
        ...pinRegistry.pinnedFor(directory),
      ])
      const stale: string[] = []
      for (const id of seenSet) {
        if (stale.length >= SHRINK_BATCH_SIZE) break
        if (seenSet.size - stale.length <= SESSION_CACHE_LIMIT) break
        if (preserve.has(id)) continue
        stale.push(id)
      }
      for (const id of stale) seenSet.delete(id)
      if (stale.length > 0) evict(directory, setStore, stale)
      if (stale.length > 0 && seenSet.size > SESSION_CACHE_LIMIT) scheduleShrink(directory)
    }
    const scheduleShrink = (directory: string) => {
      if (pinDisposed) return
      pendingShrinkDirs.add(directory)
      if (shrinkTimer !== undefined) return
      shrinkTimer = setTimeout(() => {
        shrinkTimer = undefined
        const dirs = [...pendingShrinkDirs]
        pendingShrinkDirs.clear()
        for (const dir of dirs) shrinkDirectory(dir)
      }, 0)
    }
    const pinRegistry = createSessionPinRegistry({
      onRelease: (directory) => scheduleShrink(directory),
    })
    onCleanup(() => {
      pinDisposed = true
      if (shrinkTimer !== undefined) clearTimeout(shrinkTimer)
      pendingShrinkDirs.clear()
    })

    const touch = (directory: string, setStore: Setter, sessionID: string) => {
      // LRU 驱逐同样不能删 busy/pinned session 的缓存(streaming 中被驱逐会出现与
      // trim cleanup 相同的 InsightTurn 清空问题，回退/当前视图也需要固定证据)，传入 preserve 保护。
      const [store] = globalSync.child(directory, { bootstrap: false })
      const preserve = [
        ...Object.keys(store.session_status).filter((sid) => store.session_status[sid]?.type === "busy"),
        ...pinRegistry.pinnedFor(directory),
      ]
      const stale = pickSessionCacheEvictions({
        seen: seenFor(directory),
        keep: sessionID,
        limit: SESSION_CACHE_LIMIT,
        preserve,
      })
      evict(directory, setStore, stale)
    }

    const pinSession = (
      sessionID: string,
      directory = sdk.directory,
      mode: "view" | "evidence" = "view",
    ) => pinRegistry.pin(sessionID, directory, mode)

    const fetchMessages = async (input: {
      client: typeof sdk.client
      sessionID: string
      limit: number
      before?: string
      signal?: AbortSignal
    }) => {
      const traceId = newPerfTraceId()
      const startedAt = performance.now()
      const messages = await retry(() =>
        input.client.session.messages(
          { sessionID: input.sessionID, limit: input.limit, before: input.before },
          { headers: { [PERF_TRACE_HEADER]: traceId }, ...(input.signal ? { signal: input.signal } : {}) },
        ),
      )
      const items = (messages.data ?? []).filter((x) => !!x?.info?.id)
      const session = items.map((x) => clean(x.info)).sort((a, b) => cmp(a.id, b.id))
      const part = items.map((message) => ({ id: message.info.id, part: sortParts(message.parts) }))
      const cursor = messages.response.headers.get("x-next-cursor") ?? undefined
      const totalMs = Math.round((performance.now() - startedAt) * 10) / 10
      perf.info(PERF_PREFIX.message, "request.complete", {
        traceId,
        status: messages.response.status,
        totalDurationMs: totalMs,
        resultCount: items.length,
        limit: input.limit,
        hasBefore: !!input.before,
        hasMore: !!cursor,
        trigger: input.before ? "history" : "session-open",
      })
      if (totalMs > 2000) perf.warn(PERF_PREFIX.slow, "message.request", { traceId, totalMs, resultCount: items.length })
      return {
        session,
        part,
        cursor,
        complete: !cursor,
      }
    }

    const tracked = (directory: string, sessionID: string) => seen.get(directory)?.has(sessionID) ?? false

    const loadMessages = async (input: {
      directory: string
      client: typeof sdk.client
      setStore: Setter
      sessionID: string
      limit: number
      before?: string
      mode?: "replace" | "prepend"
      shouldContinue?: () => boolean
      signal?: AbortSignal
    }) => {
      const key = keyFor(input.directory, input.sessionID)
      if (meta.loading[key]) return
      if (input.shouldContinue && !input.shouldContinue()) return
      if (input.signal?.aborted) return

      setMeta("loading", key, true)
      await fetchMessages(input)
        .then((page) => {
          if (!tracked(input.directory, input.sessionID)) return
          if (input.shouldContinue && !input.shouldContinue()) return
          if (input.signal?.aborted) return
          const next = mergeOptimisticPage(page, getOptimistic(input.directory, input.sessionID))
          for (const messageID of next.confirmed) {
            clearOptimistic(input.directory, input.sessionID, messageID)
          }
          const [store] = globalSync.child(input.directory, { bootstrap: false })
          const busy = store.session_status[input.sessionID]?.type === "busy"
          const message = resolveMessagePage({
            mode: input.mode,
            fetched: next.session,
            existing: store.message[input.sessionID],
            busy,
          })
          batch(() => {
            input.setStore("message", input.sessionID, reconcile(message, { key: "id" }))
            // Fix 3: busy session 期间不整体替换 parts,改为 merge:
            // 保留本地更长的 delta 累积文本,避免服务端快照(可能落后于 streaming)覆盖
            for (const p of next.part) {
              const filtered = p.part.filter((x) => !SKIP_PARTS.has(x.type))
              if (!filtered.length) continue
              if (busy) {
                const existing = store.part[p.id] ?? []
                if (existing.length > 0) {
                  const localById = new Map(existing.map((ep) => [ep.id, ep] as const))
                  const merged = filtered.map((fp) => {
                    const local = localById.get(fp.id)
                    const localText = (local as Record<string, unknown> | undefined)?.text
                    const fpText = (fp as Record<string, unknown>).text
                    if (typeof localText === "string") {
                      if (typeof fpText !== "string" || localText.length > fpText.length) {
                        return { ...fp, text: localText } as Part
                      }
                    }
                    return fp
                  })
                  const filteredIds = new Set(filtered.map((fp) => fp.id))
                  for (const ep of existing) {
                    if (!filteredIds.has(ep.id)) merged.push(ep)
                  }
                  input.setStore("part", p.id, sortParts(merged))
                  continue
                }
              }
              input.setStore("part", p.id, filtered)
            }
            setMeta("limit", key, message.length)
            setMeta("cursor", key, next.cursor)
            setMeta("complete", key, next.complete)
            setSessionPrefetch({
              directory: input.directory,
              sessionID: input.sessionID,
              limit: message.length,
              cursor: next.cursor,
              complete: next.complete,
            })
          })
        })
        .finally(() => {
          setMeta(
            produce((draft) => {
              if (!tracked(input.directory, input.sessionID)) {
                delete draft.loading[key]
                return
              }
              draft.loading[key] = false
            }),
          )
        })
    }

    async function syncSession(sessionID: string, opts?: { force?: boolean; limit?: number }) {
      const directory = sdk.directory
      const client = sdk.client
      const [store, setStore] = globalSync.child(directory)
      // 删除/归档是终态:session 已从 store 移除且缓存被清理,重取会 404。
      // 设计页等处的 missing 重试 effect 可能在 session.deleted 事件之后触发,
      // 这里直接短路,避免 GET /session/:id 与 /session/:id/message 404。
      if (store.deleted?.[sessionID]) return
      const key = keyFor(directory, sessionID)

      touch(directory, setStore, sessionID)

      // 真分页:首次同步可用小初始页(limit),记录到 meta.initial —— 后续无 limit 参数的
      // force 重取(SSE 重连等)沿用该会话的初始页而非全局默认,防止分页会话被意外扩成 800。
      if (opts?.limit !== undefined && meta.initial[key] === undefined) {
        setMeta("initial", key, opts.limit)
      }

      const seeded = getSessionPrefetch(directory, sessionID)
      if (seeded && store.message[sessionID] !== undefined && meta.limit[key] === undefined) {
        batch(() => {
          setMeta("limit", key, seeded.limit)
          setMeta("cursor", key, seeded.cursor)
          setMeta("complete", key, seeded.complete)
          setMeta("loading", key, false)
        })
      }

      return runInflight(inflight, key, async () => {
        const pending = getSessionPrefetchPromise(directory, sessionID)
        if (pending) {
          await pending
          const seeded = getSessionPrefetch(directory, sessionID)
          if (seeded && store.message[sessionID] !== undefined && meta.limit[key] === undefined) {
            batch(() => {
              setMeta("limit", key, seeded.limit)
              setMeta("cursor", key, seeded.cursor)
              setMeta("complete", key, seeded.complete)
              setMeta("loading", key, false)
            })
          }
        }

        const hasSession = Binary.search(store.session, sessionID, (s) => s.id).found
        const cached = store.message[sessionID] !== undefined && meta.limit[key] !== undefined
        if (cached && hasSession && !opts?.force) return

        // meta.limit 是上次 loadMessages 的快照,SSE 增长不更新它;store 实际长度是当前
        // 已加载量的真值(防历史 meta 快照偏低时 force 重取把 store 缩小——「对话清空」教训)。
        // 初始页优先级:调用方显式 limit > 该会话首次记录的 meta.initial > 全局默认(800,非分页消费者)。
        const limit = Math.max(
          meta.limit[key] ?? 0,
          store.message[sessionID]?.length ?? 0,
          opts?.limit ?? meta.initial[key] ?? initialMessagePageSize,
        )
        const sessionReq =
          hasSession && !opts?.force
            ? Promise.resolve()
            : loadSessionMeta(directory, sessionID, {
                force: opts?.force,
                canApply: () => tracked(directory, sessionID),
              })

        const messagesReq =
          cached && !opts?.force
            ? Promise.resolve()
            : loadMessages({
                directory,
                client,
                setStore,
                sessionID,
                limit,
              })

        await Promise.all([sessionReq, messagesReq])
      }, opts)
    }

    // SSE 重连(server.connected)后补拉已加载会话:断连窗口内的事件不会重放,
    // 消息与生成状态可能落后于服务端(路由转述缺失、「生成中」卡死)。此处对
    // 当前目录已跟踪的会话强制重同步——与手动刷新页面的恢复路径等价
    // (busy 会话有 merge 保护,streaming 内容不会被服务端快照覆盖)。
    // 首次连接时 seen 为空,天然空跑;与初始 sync 并发时由 runInflight 排队在其后串行执行。
    // 服务端标记 resumed=true 时断连窗口事件已由 Last-Event-ID 增量补发,跳过强制重同步。
    const unsubReconnect = globalSDK.event.listen((evt) => {
      if (evt.details.type !== "server.connected") return
      const properties = (evt.details as { properties?: { resumed?: unknown } }).properties
      if (properties?.resumed === true) return
      const directory = sdk.directory
      for (const sessionID of [...(seen.get(directory) ?? [])]) {
        void syncSession(sessionID, { force: true })
      }
    })
    onCleanup(unsubReconnect)

    const historySynced = (sessionID: string) => {
      const store = current()[0]
      const key = keyFor(sdk.directory, sessionID)
      return store.message[sessionID] !== undefined && meta.limit[key] !== undefined
    }
    const historyComplete = (sessionID: string) => {
      if (!historySynced(sessionID)) return false
      const key = keyFor(sdk.directory, sessionID)
      return meta.complete[key] === true || !meta.cursor[key]
    }
    const historyMore = (sessionID: string) => {
      if (!historySynced(sessionID)) return false
      const key = keyFor(sdk.directory, sessionID)
      if (meta.complete[key]) return false
      return !!meta.cursor[key]
    }
    const loadMoreHistory = async (
      sessionID: string,
      count?: number,
      opts?: { shouldContinue?: () => boolean; signal?: AbortSignal },
    ) => {
      const cancelled = () =>
        !!opts?.signal?.aborted || (opts?.shouldContinue ? !opts.shouldContinue() : false)
      if (cancelled()) return
      const directory = sdk.directory
      const client = sdk.client
      const [, setStore] = globalSync.child(directory)
      touch(directory, setStore, sessionID)
      const key = keyFor(directory, sessionID)
      const step = count ?? historyMessagePageSize
      if (meta.loading[key]) return
      if (meta.complete[key]) return
      const before = meta.cursor[key]
      if (!before) return
      if (cancelled()) return

      await loadMessages({
        directory,
        client,
        setStore,
        sessionID,
        limit: step,
        before,
        mode: "prepend",
        shouldContinue: opts?.shouldContinue,
        signal: opts?.signal,
      })
    }
    const ensureHistoryComplete = async (
      sessionID: string,
      opts?: {
        pageSize?: number
        maxPages?: number
        shouldContinue?: () => boolean
        signal?: AbortSignal
      },
    ) => {
      const cancelled = () =>
        !!opts?.signal?.aborted || (opts?.shouldContinue ? !opts.shouldContinue() : false)
      if (!historySynced(sessionID)) return false
      const pageSize = Math.max(1, opts?.pageSize ?? 200)
      const maxPages = Math.max(1, opts?.maxPages ?? 200)
      let pages = 0
      while (true) {
        if (cancelled()) return false
        if (!historyMore(sessionID)) break
        if (pages++ >= maxPages) return false
        const key = keyFor(sdk.directory, sessionID)
        const before = meta.cursor[key]
        if (!before) break
        await loadMoreHistory(sessionID, pageSize, {
          shouldContinue: opts?.shouldContinue,
          signal: opts?.signal,
        })
        if (cancelled()) return false
        if (meta.cursor[key] === before) return false
      }
      return historyComplete(sessionID)
    }

    return {
      get data() {
        return current()[0]
      },
      get set(): Setter {
        return current()[1]
      },
      get status() {
        return current()[0].status
      },
      get ready() {
        return current()[0].status !== "loading"
      },
      get project() {
        const store = current()[0]
        const match = Binary.search(globalSync.data.project, store.project, (p) => p.id)
        if (match.found) return globalSync.data.project[match.index]
        return undefined
      },
      session: {
        get: getSession,
        pin: pinSession,
        // 轻量元数据加载：不触发消息分页，缓存命中直接返回，未命中与 syncSession 共用 in-flight。
        ensure: async (sessionID: string, opts?: { force?: boolean }) => {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          const match = Binary.search(store.session, sessionID, (s) => s.id)
          if (match.found && !opts?.force) return store.session[match.index]
          touch(directory, setStore, sessionID)
          return loadSessionMeta(directory, sessionID, {
            force: opts?.force,
            canApply: () => tracked(directory, sessionID),
          })
        },
        optimistic: {
          add(input: { directory?: string; sessionID: string; message: Message; parts: Part[] }) {
            const directory = input.directory ?? sdk.directory
            const [, setStore] = target(input.directory)
            setOptimistic(directory, input.sessionID, { message: input.message, parts: input.parts })
            setOptimisticAdd(setStore as (...args: unknown[]) => void, input)
          },
          remove(input: { directory?: string; sessionID: string; messageID: string }) {
            const directory = input.directory ?? sdk.directory
            const [, setStore] = target(input.directory)
            clearOptimistic(directory, input.sessionID, input.messageID)
            setOptimisticRemove(setStore as (...args: unknown[]) => void, input)
          },
        },
        addOptimisticMessage(input: {
          sessionID: string
          messageID: string
          parts: Part[]
          agent: string
          model: { providerID: string; modelID: string }
          variant?: string
        }) {
          const message: Message = {
            id: input.messageID,
            sessionID: input.sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: input.agent,
            model: { ...input.model, variant: input.variant },
          }
          const [, setStore] = target()
          setOptimistic(sdk.directory, input.sessionID, { message, parts: input.parts })
          setOptimisticAdd(setStore as (...args: unknown[]) => void, {
            sessionID: input.sessionID,
            message,
            parts: input.parts,
          })
        },
        sync: syncSession,
        async diff(sessionID: string, opts?: { force?: boolean }) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          touch(directory, setStore, sessionID)
          if (store.session_diff[sessionID] !== undefined && !opts?.force) return

          const key = keyFor(directory, sessionID)
          return runInflight(inflightDiff, key, () =>
            retry(() => client.session.diff({ sessionID })).then((diff) => {
              if (!tracked(directory, sessionID)) return
              setStore("session_diff", sessionID, reconcile(list(diff.data), { key: "file" }))
            }),
          )
        },
        async todo(sessionID: string, opts?: { force?: boolean }) {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          touch(directory, setStore, sessionID)
          const existing = store.todo[sessionID]
          const cached = globalSync.data.session_todo[sessionID]
          if (existing !== undefined) {
            if (cached === undefined) {
              globalSync.todo.set(sessionID, existing)
            }
            if (!opts?.force) return
          }

          if (cached !== undefined) {
            setStore("todo", sessionID, reconcile(cached, { key: "id" }))
          }

          const key = keyFor(directory, sessionID)
          return runInflight(inflightTodo, key, () =>
            retry(() => client.session.todo({ sessionID })).then((todo) => {
              if (!tracked(directory, sessionID)) return
              const list = todo.data ?? []
              setStore("todo", sessionID, reconcile(list, { key: "id" }))
              globalSync.todo.set(sessionID, list)
            }),
          )
        },
        history: {
          more: historyMore,
          complete: historyComplete,
          loading(sessionID: string) {
            const key = keyFor(sdk.directory, sessionID)
            return meta.loading[key] ?? false
          },
          loadMore: loadMoreHistory,
          ensureComplete: ensureHistoryComplete,
        },
        synced: historySynced,
        evict(sessionID: string, directory = sdk.directory) {
          const [, setStore] = globalSync.child(directory)
          seenFor(directory).delete(sessionID)
          evict(directory, setStore, [sessionID])
        },
        fetch: async (count = 10) => {
          const directory = sdk.directory
          const client = sdk.client
          const [store, setStore] = globalSync.child(directory)
          const traceId = newPerfTraceId()
          const startedAt = performance.now()
          perf.debug(PERF_PREFIX.session, "request.start", {
            traceId,
            directory,
            trigger: "session-more",
            count,
          })
          setStore("limit", (x) => x + count)
          await client.session
            .list(undefined, { headers: { [PERF_TRACE_HEADER]: traceId } })
            .then((x) => {
              const sessions = (x.data ?? [])
                .filter((s) => !!s?.id)
                .sort((a, b) => cmp(a.id, b.id))
                .slice(0, store.limit)
              setStore("session", reconcile(sessions, { key: "id" }))
              const totalMs = Math.round((performance.now() - startedAt) * 10) / 10
              perf.info(PERF_PREFIX.session, "request.complete", {
                traceId,
                directory,
                status: x.response.status,
                totalDurationMs: totalMs,
                resultCount: sessions.length,
              })
              if (totalMs > 500) perf.warn(PERF_PREFIX.slow, "session.request", { traceId, totalMs })
            })
        },
        more: createMemo(() => current()[0].session.length >= current()[0].limit),
        archive: async (sessionID: string) => {
          const directory = sdk.directory
          const client = sdk.client
          const [, setStore] = globalSync.child(directory)
          await client.session.update({ sessionID, time: { archived: Date.now() } })
          setStore(
            produce((draft) => {
              const match = Binary.search(draft.session, sessionID, (s) => s.id)
              if (match.found) draft.session.splice(match.index, 1)
            }),
          )
        },
      },
      absolute,
      get directory() {
        return current()[0].path.directory
      },
    }
  },
})
