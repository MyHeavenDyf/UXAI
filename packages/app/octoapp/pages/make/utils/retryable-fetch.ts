const RETRY_DELAYS_MS = [300, 800, 1500, 3000]

// 资源耗尽类错误不是瞬时网络抖动:继续重试只会叠加请求,把浏览器推到更糟的状态。
const RESOURCE_ERROR =
  /insufficient[ _-]?resources?|err_insufficient_resources|out of memory|enomem|emfile|enfile/i

// 只把明确的网络失败当作可重试。不能直接用 `error instanceof TypeError`:
// 浏览器里 fetch 的网络失败(包括 ERR_INSUFFICIENT_RESOURCES)和脚本自身抛出的
// TypeError 都会被归为 TypeError,前者也不全是瞬时抖动。
const TRANSIENT_ERROR =
  /network|failed to fetch|fetch failed|load failed|unable to connect|econnreset|econnrefused|enotfound|timedout|connection (?:refused|reset|closed)/i

export type FetchWithRetryOptions = {
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  delaysMs?: number[]
}

export function isTransientFetchError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError" || error.name === "TimeoutError") return false
  if (RESOURCE_ERROR.test(error.message)) return false
  if (error.name === "NetworkError") return true
  return TRANSIENT_ERROR.test(error.message)
}

const wait = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    // abort 可能恰好发生在首次判断与注册监听之间;注册后补查一次,避免白等退避时间。
    if (signal?.aborted) onAbort()
  })

export async function fetchWithRetry(url: string, init?: RequestInit, opts?: FetchWithRetryOptions): Promise<Response> {
  const fetcher = opts?.fetch ?? globalThis.fetch
  const delays = opts?.delaysMs ?? RETRY_DELAYS_MS
  const signal = init?.signal
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetcher(url, init)
    } catch (error) {
      // 请求已被取消(组件卸载/刷新被更晚的请求取代)时不再重试,也不等待退避。
      if (signal?.aborted) throw error
      if (attempt >= delays.length || !isTransientFetchError(error)) throw error
      await wait(delays[attempt], signal)
    }
  }
}
