/** Await each item before starting the next, preserving order without buffering concurrent files. */
export async function mapSequential<T, R>(values: readonly T[], map: (value: T) => Promise<R> | R) {
  const result: R[] = []
  for (const value of values) result.push(await map(value))
  return result
}
