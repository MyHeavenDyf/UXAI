// 设置-记忆管理「已保存的记忆」列表的状态机:
// 服务端拉取 + 乐观删除 + 失败回滚,IO 由调用方注入(与 settings-memory-toggle 同构)。
//
// 作用域绑定:所有状态挂在 (directory, scope) 上。请求以发起时的 directory + scope +
// 请求序号为凭证,完成时凭证失效(序号变化或 scope 已切换)即丢弃,过期响应不得写入
// 当前 store;删除请求显式携带发起时的 directory 与 scope,保证展示数据与实际请求
// 作用域一致。personal scope 的数据全局共享,但请求仍经当前实例发出(directory
// 只决定路由到哪个实例,不决定数据归属)。
//
// 互斥:删除是低频操作,一次只允许一个在途删除,且与同 scope 刷新互斥,
// 避免乐观状态被并发刷新/其它删除覆盖;锁在 finally 无条件释放,
// 操作完成后向服务端重新对齐一次(resync),失败回滚为细粒度(只恢复被删条目)。
import { createStore } from "solid-js/store"

export type MemoryEntry = {
  topic: string
  type: string
  content: string
  summary: string
  time_updated: number
}

export type MemoryScope = "project" | "personal"

export type MemoryListInput = {
  /** 当前项目作用域(路由到哪个实例);请求以调用时刻的取值为准 */
  directory: () => string
  /** 记忆作用域:project(当前目录派生)| personal(跨项目共享) */
  scope: () => MemoryScope
  load: (directory: string, scope: MemoryScope) => Promise<MemoryEntry[]>
  remove: (directory: string, scope: MemoryScope, topic: string) => Promise<void>
  onError: (message: string) => void
  /** Seed used by callers that already have entries (tests/optimistic restore). */
  initialEntries?: MemoryEntry[]
}

// SDK 语义:HTTP 200 但业务返回 false(布尔失败)必须转为异常,
// 否则乐观更新会在业务失败时误报成功
export function ensureSuccess(success: boolean | undefined, message: string) {
  if (success !== true) throw new Error(message)
}

export function createMemoryList(input: MemoryListInput) {
  const [store, setStore] = createStore({
    directory: input.directory(),
    scope: input.scope(),
    entries: input.initialEntries ?? ([] as MemoryEntry[]),
    loading: false,
    removing: [] as string[],
  })

  // 请求序号:每次实际发起的刷新递增;完成时序号不一致即过期请求
  let requestSeq = 0

  const refresh = async () => {
    const directory = input.directory()
    const scope = input.scope()
    if (!directory) return
    const scopeChanged = store.directory !== directory || store.scope !== scope
    // 同 scope:加载中防重入;删除互斥期间跳过(删除完成后会自动 resync)
    // 跨 scope:立即接管,序号递增使旧 scope 的在途请求全部过期
    if (!scopeChanged && (store.loading || store.removing.length > 0)) return
    const request = ++requestSeq
    setStore({
      directory,
      scope,
      loading: true,
      ...(scopeChanged ? { entries: [] as MemoryEntry[], removing: [] as string[] } : {}),
    })
    try {
      const entries = await input.load(directory, scope)
      if (request !== requestSeq || directory !== input.directory() || scope !== input.scope()) return
      setStore({ entries, loading: false })
    } catch (err) {
      if (request !== requestSeq || directory !== input.directory() || scope !== input.scope()) return
      input.onError(err instanceof Error ? err.message : String(err))
      setStore("loading", false)
    }
  }

  const remove = async (topic: string): Promise<boolean> => {
    const directory = input.directory()
    const scope = input.scope()
    if (!directory) return false
    // 操作作用域必须与展示数据一致(store 滞后说明 scope 正在切换)
    if (store.directory !== directory || store.scope !== scope) return false
    // 互斥:一次只允许一个在途删除,且不与同 scope 刷新并发
    if (store.removing.length > 0 || store.loading) return false
    const entry = store.entries.find((candidate) => candidate.topic === topic)
    if (!entry) return false
    const request = requestSeq
    setStore("removing", [topic])
    setStore(
      "entries",
      (list) => list.filter((candidate) => candidate.topic !== topic),
    )
    let succeeded = false
    try {
      await input.remove(directory, scope, topic)
      succeeded = true
    } catch (err) {
      // 过期操作(期间发生过 scope 切换/刷新)不得改动当前 store,也不报错打扰
      if (request === requestSeq && directory === input.directory() && scope === input.scope()) {
        // 细粒度回滚:只恢复被删条目(按服务端同款排序并入),不动其它条目
        setStore(
          "entries",
          (list) => [entry, ...list].sort((a, b) => b.time_updated - a.time_updated),
        )
        input.onError(err instanceof Error ? err.message : String(err))
      }
      return false
    } finally {
      // 锁无条件释放(过期操作也不能留下僵尸互斥)
      setStore("removing", (list) => list.filter((t) => t !== topic))
      // 成功后向服务端重新对齐(仅当前 scope);与展示状态不一致时以此收敛
      if (succeeded && request === requestSeq && directory === input.directory() && scope === input.scope()) {
        void refresh()
      }
    }
    return directory === input.directory() && scope === input.scope()
  }

  return { store, refresh, remove }
}
