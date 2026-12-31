export type SessionStatusMap = Record<string, { type: string }>

export type AbortSdk = {
  session: {
    abort(
      input: { sessionID: string },
      options?: { headers?: Record<string, string> },
    ): Promise<unknown>
    status(): Promise<{ data?: SessionStatusMap }>
  }
}

type DirectoryStore = {
  path: { directory: string }
  session_status?: SessionStatusMap
}

export type AbortSessionResult = {
  attempted: number
  succeeded: number
  skipped: number
  failed: number
  unknown: number
  aborted: string[]
}

const inFlightStatus = new WeakMap<AbortSdk, Map<string, Promise<{ data?: SessionStatusMap }>>>()

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<{ state: "ok"; value: T } | { state: "timeout" }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ state: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ state: "timeout" }), Math.max(1, ms))
  })
  try {
    return await Promise.race([promise.then((value) => ({ state: "ok" as const, value })), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function resolvedError(result: unknown) {
  return !!result && typeof result === "object" && "error" in result && !!(result as { error?: unknown }).error
}

function abortOutcome(result: unknown): "succeeded" | "skipped" | "failed" | "unknown" {
  if (resolvedError(result)) return "failed"
  if (result === true) return "succeeded"
  if (result === false) return "skipped"
  if (result && typeof result === "object" && "data" in result) {
    const data = (result as { data?: unknown }).data
    if (data === true) return "succeeded"
    if (data === false) return "skipped"
    return "unknown"
  }
  // Missing response/data cannot be treated as confirmed cancellation.
  return "unknown"
}

/**
 * 单会话取消请求:只有服务端明确返回成功(true)才算取消完成。
 * 网络异常、错误响应、false 与缺失响应一律返回 false,由调用方保留原状态并提示重试。
 */
export async function abortSessionRequest(sdk: AbortSdk, sessionID: string): Promise<boolean> {
  try {
    const result = await sdk.session.abort({ sessionID })
    return abortOutcome(result) === "succeeded"
  } catch {
    return false
  }
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let index = 0
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++]
      await worker(item)
    }
  })
  await Promise.all(runners)
}

/**
 * Logout/account-switch cancellation. Local busy/retry work is dispatched immediately for every
 * directory, remote status is only a bounded, timed, deduplicated supplement, and every result is
 * fenced by the caller-provided login generation so stale cleanup cannot cancel a new task.
 */
export async function abortActiveSessionRequests(input: {
  directories: readonly string[]
  activeDirectory?: string
  storeFor: (directory: string) => DirectoryStore | undefined
  sdkFor: (directory: string) => AbortSdk
  authGeneration?: number | string
  isCurrent?: () => boolean
  timeoutMs?: number
  concurrency?: number
}): Promise<AbortSessionResult> {
  const directories = new Set(input.directories)
  // activeDirectory is always included: it may be absent from the child-store snapshot while busy.
  if (input.activeDirectory) directories.add(input.activeDirectory)
  const timeoutMs = input.timeoutMs ?? 1_500
  const concurrency = Math.max(1, input.concurrency ?? 4)
  const current = () => input.isCurrent?.() !== false
  const abortOptions =
    input.authGeneration === undefined
      ? undefined
      : { headers: { "x-opencode-abort-generation": String(input.authGeneration) } }
  const attempted = new Set<string>()
  const result: AbortSessionResult = { attempted: 0, succeeded: 0, skipped: 0, failed: 0, unknown: 0, aborted: [] }
  const tasks: Array<Promise<void>> = []

  const abortOne = (sdk: AbortSdk, sessionID: string) => {
    if (!current() || attempted.has(sessionID)) return
    attempted.add(sessionID)
    result.attempted += 1
    result.aborted.push(sessionID)
    let call: Promise<unknown>
    try {
      call = Promise.resolve(sdk.session.abort({ sessionID }, abortOptions))
    } catch (error) {
      call = Promise.reject(error)
    }
    tasks.push(
      withTimeout(call, timeoutMs)
        .then((outcome) => {
          if (!current()) return
          if (outcome.state === "timeout") {
            result.unknown += 1
            return
          }
          const classified = abortOutcome(outcome.value)
          if (classified === "succeeded") result.succeeded += 1
          else if (classified === "skipped") result.skipped += 1
          else if (classified === "failed") result.failed += 1
          else result.unknown += 1
        })
        .catch(() => {
          if (current()) result.failed += 1
        }),
    )
  }

  const abortStatus = (sdk: AbortSdk, status: SessionStatusMap) => {
    for (const [sessionID, info] of Object.entries(status)) {
      if (info.type !== "busy" && info.type !== "retry") continue
      abortOne(sdk, sessionID)
    }
  }

  const plans = [...directories].map((directory) => {
    const store = input.storeFor(directory)
    const sdk = input.sdkFor(store?.path.directory || directory)
    abortStatus(sdk, store?.session_status ?? {})
    return { directory, sdk }
  })

  const statusFor = (sdk: AbortSdk, directory: string) => {
    const pending = inFlightStatus.get(sdk)?.get(directory)
    if (pending) return pending
    const promise = sdk.session.status()
    const map = inFlightStatus.get(sdk) ?? new Map()
    map.set(directory, promise)
    inFlightStatus.set(sdk, map)
    return promise.finally(() => {
      if (map.get(directory) === promise) map.delete(directory)
    })
  }

  await runPool(plans, concurrency, async ({ directory, sdk }) => {
    if (!current()) return
    const outcome = await withTimeout(Promise.resolve().then(() => statusFor(sdk, directory)), timeoutMs).catch(
      () => ({ state: "timeout" as const }),
    )
    if (outcome.state === "timeout" || !current()) return
    abortStatus(sdk, outcome.value.data ?? {})
  })
  await Promise.all(tasks)
  return result
}
