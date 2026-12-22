export type RefreshQueueOpts = {
  /** SSE 重连后的补拉:bootstrap 时 session_status 信任服务端快照 */
  trustStatusSnapshot?: boolean
}

/**
 * high:当前活跃目录(用户正在操作),必须先于后台补拉执行。
 * normal:SSE 重连补拉、事件触发的目录刷新、其它目录的被动 bootstrap。
 */
export type RefreshPriority = "high" | "normal"

/** 队列在执行期提供的取消探针:任务被 clear/dispose 后,执行体应尽早早退。 */
export type RefreshControl = {
  readonly cancelled: () => boolean
}

type QueueInput = {
  paused: () => boolean
  bootstrap: () => Promise<void>
  bootstrapInstance: (
    directory: string,
    opts?: RefreshQueueOpts,
    control?: RefreshControl,
  ) => Promise<void> | void
  key?: (directory: string) => string
  log?: (event: string, fields: Record<string, unknown>) => void
}

type Entry = {
  directory: string
  opts?: RefreshQueueOpts
  priority: RefreshPriority
  queuedAt: number
}

export function createRefreshQueue(input: QueueInput) {
  const queued = new Map<string, Entry>()
  // 每个 key 的取消纪元:clear/dispose 时递增,已取出的在途任务据此早退。
  const generation = new Map<string, number>()
  let root = false
  let running = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const key = input.key ?? ((directory: string) => directory)
  const log = input.log ?? (() => {})

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  const bump = (id: string) => generation.set(id, (generation.get(id) ?? 0) + 1)

  // high 优先;同级保持入队顺序(Map 迭代序即插入序)。
  const take = (count: number) => {
    const entries = [...queued.entries()]
    const ordered = [
      ...entries.filter(([, entry]) => entry.priority === "high"),
      ...entries.filter(([, entry]) => entry.priority !== "high"),
    ].slice(0, count)
    for (const [id] of ordered) queued.delete(id)
    return ordered.map(([id, entry]) => ({ id, entry }))
  }

  const schedule = () => {
    if (disposed || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void drain()
    }, 0)
  }

  const push = (directory: string, opts?: RefreshQueueOpts, priority: RefreshPriority = "normal") => {
    if (!directory || disposed) return
    const id = key(directory)
    if (!id) return
    const existing = queued.get(id)
    // 保留此前已设置的标记(例如 SSE 重连的 trustStatusSnapshot),避免被后续
    // 的普通 push 覆盖掉语义。
    const merged = { ...existing?.opts, ...opts }
    const nextPriority: RefreshPriority =
      priority === "high" || existing?.priority === "high" ? "high" : "normal"
    const entry: Entry = {
      directory,
      opts: Object.keys(merged).length > 0 ? merged : undefined,
      priority: nextPriority,
      queuedAt: existing?.queuedAt ?? Date.now(),
    }
    if (existing && existing.priority === nextPriority) {
      // 优先级未提升:原地更新,保持队列位置,避免频繁事件的目录被反复移到队尾而饿死。
      queued.set(id, entry)
    } else {
      // 优先级提升:必须先 delete 再 set,否则 Map 位置不变、无法进入 high 组。
      queued.delete(id)
      queued.set(id, entry)
    }
    log("queue.push", { directory, priority: nextPriority, queued: queued.size })
    if (input.paused()) return
    schedule()
  }

  const refresh = () => {
    root = true
    if (input.paused()) return
    schedule()
  }

  async function drain() {
    if (running || disposed) return
    running = true
    try {
      while (true) {
        if (disposed || input.paused()) return
        if (root) {
          root = false
          await input.bootstrap()
          await tick()
          continue
        }
        const items = take(2)
        if (items.length === 0) return
        const startedAt = Date.now()
        log("queue.batch.start", {
          directories: items.map((item) => item.entry.directory).join(","),
          queued: queued.size,
        })
        await Promise.all(
          items.map(({ id, entry }) => {
            const epoch = generation.get(id) ?? 0
            const control: RefreshControl = {
              cancelled: () => disposed || (generation.get(id) ?? 0) !== epoch,
            }
            return Promise.resolve(input.bootstrapInstance(entry.directory, entry.opts, control)).catch((err) => {
              log("queue.batch.error", { directory: entry.directory, error: String(err) })
            })
          }),
        )
        log("queue.batch.complete", {
          durationMs: Date.now() - startedAt,
          queued: queued.size,
        })
        await tick()
      }
    } finally {
      running = false
      // paused 时必须短路:否则 drain 在 paused 检查处 return、finally 又立刻
      // schedule(),形成 setTimeout(0) 忙循环。paused 期间滞留的任务由 resume() 唤醒。
      if (disposed || input.paused()) return
      if (root || queued.size) schedule()
    }
  }

  return {
    push,
    refresh,
    /** paused 期间入队的目录不会自动 drain:配置更新结束后必须显式唤醒。 */
    resume() {
      if (disposed) return
      if (root || queued.size) schedule()
    },
    clear(directory: string) {
      const id = key(directory)
      if (!id) return
      queued.delete(id)
      bump(id)
    },
    dispose() {
      if (disposed) return
      disposed = true
      queued.clear()
      if (timer) clearTimeout(timer)
      timer = undefined
    },
  }
}
