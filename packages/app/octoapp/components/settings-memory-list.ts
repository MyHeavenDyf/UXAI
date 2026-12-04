// 设置-记忆管理「已保存的记忆」列表的状态机:
// 服务端拉取 + 乐观删除/清空 + 失败回滚,IO 由调用方注入(与 settings-memory-toggle 同构)。
import { createStore } from "solid-js/store"

export type MemoryEntry = {
  topic: string
  type: string
  content: string
  summary: string
  time_updated: number
}

export type MemoryListInput = {
  load: () => Promise<MemoryEntry[]>
  remove: (topic: string) => Promise<void>
  clearAll: () => Promise<void>
  onError: (message: string) => void
}

export function createMemoryList(input: MemoryListInput) {
  const [store, setStore] = createStore({
    entries: [] as MemoryEntry[],
    loaded: false,
    loading: false,
    removing: [] as string[],
    clearing: false,
  })

  const refresh = async () => {
    if (store.loading) return
    setStore("loading", true)
    try {
      setStore({ entries: await input.load(), loaded: true })
    } catch (err) {
      input.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setStore("loading", false)
    }
  }

  const remove = async (topic: string): Promise<boolean> => {
    if (store.removing.includes(topic)) return false
    const snapshot = store.entries
    setStore((state) => ({
      removing: [...state.removing, topic],
      entries: state.entries.filter((entry) => entry.topic !== topic),
    }))
    try {
      await input.remove(topic)
      return true
    } catch (err) {
      setStore({ entries: snapshot })
      input.onError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setStore("removing", (list) => list.filter((t) => t !== topic))
    }
  }

  const clearAll = async (): Promise<boolean> => {
    if (store.clearing) return false
    const snapshot = store.entries
    setStore({ clearing: true, entries: [] })
    try {
      await input.clearAll()
      return true
    } catch (err) {
      setStore({ entries: snapshot })
      input.onError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setStore("clearing", false)
    }
  }

  return { store, refresh, remove, clearAll }
}
