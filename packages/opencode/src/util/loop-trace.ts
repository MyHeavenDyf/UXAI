// 事件循环飞行记录仪:同步操作(不论快慢)的起止事件进环形缓冲,loop.lag
// 大停顿时输出「停顿间隙摘要」——自动定位与停顿时长匹配的时间空隙,只输出
// 空隙前后各 3 条 + 空隙时长(一行 ~200 字符,用户侧日志可负担),不再整段
// 转储。零 CPU 停顿从 loop.lag 无法归因,本记录仪补上这层。
//
// 记录源:instrumented-fs 的全部 *Sync 调用(fs:op:文件名)、DB 顶层
// use/transaction(db:use/db:tx)、fetch(instrumented-fetch)。写入成本:两次
// Date.now + 环形数组赋值,亚微秒级;只在内存中保留,无日志噪音。
//
// 去噪:已排除路径(记忆持久化/theme 等)的快操作成对过滤——完成时长
// <10ms 的「起+止」对不进转储;写入侧不过滤以保住嵌套场景下的配对完整。
const MAX_ENTRIES = 1024
const ring: { at: number; label: string }[] = new Array(MAX_ENTRIES)
let next = 0

export function recordLoopStart(label: string, at: number = Date.now()) {
  ring[next] = { at, label: `>${label}` }
  next = (next + 1) % MAX_ENTRIES
}

export function recordLoopEnd(label: string, durationMs: number, at: number = Date.now()) {
  ring[next] = { at, label: `<${label}(${durationMs}ms)` }
  next = (next + 1) % MAX_ENTRIES
}

const NOISE_PAIR_MS = 10

function recentEntries(tailMs: number) {
  const now = Date.now()
  const entries: { at: number; label: string }[] = []
  for (let i = 0; i < MAX_ENTRIES; i++) {
    const entry = ring[(next + i) % MAX_ENTRIES]
    if (!entry || now - entry.at > tailMs) continue
    // 成对去噪:快操作(<10ms)的起+止对丢弃
    entries.push(entry)
  }
  const kept: { at: number; label: string }[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const match = /^<(.*)\((\d+)ms\)$/.exec(entry.label)
    if (match && Number(match[2]) < NOISE_PAIR_MS) {
      const prev = kept[kept.length - 1]
      if (prev && prev.label === `>${match[1]}`) kept.pop()
      continue
    }
    kept.push(entry)
  }
  return kept
}

/**
 * 停顿间隙摘要(紧凑输出):在最近 tailMs 内找与 stallMs 匹配的最大时间空隙,
 * 输出「空隙前 3 条 → GAP(Nms) ← 空隙后 3 条」。找不到匹配空隙(元凶未入环)
 * 时输出最近 6 条——本身也是有价值的排除法结论。
 */
export function dumpGapAround(stallMs: number, tailMs = 60_000): string {
  const entries = recentEntries(tailMs)
  if (entries.length === 0) return "(no recorded ops in window)"

  let gapIndex = -1
  let gapMs = 0
  for (let i = 1; i < entries.length; i++) {
    const delta = entries[i]!.at - entries[i - 1]!.at
    if (delta > gapMs) {
      gapMs = delta
      gapIndex = i
    }
  }

  if (gapMs >= Math.max(stallMs * 0.6, 500)) {
    const before = entries.slice(Math.max(0, gapIndex - 3), gapIndex)
    const after = entries.slice(gapIndex, gapIndex + 3)
    return [...before.map((e) => e.label), `GAP(${gapMs}ms)`, ...after.map((e) => e.label)].join(" | ")
  }
  // 没有匹配空隙:元凶不在被记录的操作里(未插桩或纯系统调用)——给出最近的
  // 条目作为边界证据
  return `NO-MATCHING-GAP(last6: ${entries.slice(-6).map((e) => e.label).join(" | ")})`
}

/** 测试钩子:清空环形缓冲。 */
export const resetLoopTraceForTest = () => {
  ring.fill(undefined as never)
  next = 0
}
