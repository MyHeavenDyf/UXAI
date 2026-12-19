export type ConcurrencyToken = { cancelled: boolean }

/**
 * 有界并发执行；token 取消或 shouldContinue 返回 false 后，不再领取新任务。
 * 已开始的任务会自然结束，调用方负责结果落库/UI 只应用到当前 generation。
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  token: ConcurrencyToken,
  shouldContinue?: () => boolean,
): Promise<void> {
  if (items.length === 0 || token.cancelled) return
  const cancelled = () => token.cancelled || (shouldContinue ? !shouldContinue() : false)
  let cursor = 0
  const workers = Math.max(1, Math.min(Math.max(1, Math.floor(limit)), items.length))
  const run = async () => {
    while (!cancelled()) {
      const index = cursor++
      if (index >= items.length) return
      await worker(items[index])
      if (cancelled()) return
    }
  }
  await Promise.all(Array.from({ length: workers }, run))
}
