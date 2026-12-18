// 事件循环飞行记录仪:同步操作(不论快慢)的起止进环形缓冲,loop.lag 大停顿
// 触发时整段吐出停顿前后的轨迹——「十几秒真空期里发生了什么」直接可读:
// 停顿前最后一个「>开始」标记就是阻塞操作本身,它对应的「<结束」标记落在
// 真空期之后并带时长。零 CPU 停顿从 loop.lag 无法归因,本记录仪补上这层。
//
// 记录源:instrumented-fs 的全部 *Sync 调用(fs:op:文件名)、DB 顶层
// use/transaction(db:use/db:tx)。写入成本:两次 Date.now + 环形数组赋值,
// 亚微秒级;只在内存中保留,无日志噪音——dump 仅出现在大停顿的 lag 行里。
const MAX_ENTRIES = 256
const ring: { at: number; label: string }[] = new Array(MAX_ENTRIES)
let next = 0

export function recordLoopStart(label: string) {
  ring[next] = { at: Date.now(), label: `>${label}` }
  next = (next + 1) % MAX_ENTRIES
}

export function recordLoopEnd(label: string, durationMs: number) {
  ring[next] = { at: Date.now(), label: `<${label}(${durationMs}ms)` }
  next = (next + 1) % MAX_ENTRIES
}

/** 停顿转储:最近 tailMs 内的条目按时间序拼接(截取末尾 maxLines 条)。 */
export function dumpLoopTrace(tailMs = 30_000, maxLines = 60): string {
  const now = Date.now()
  const lines: string[] = []
  for (let i = 0; i < MAX_ENTRIES; i++) {
    const entry = ring[(next + i) % MAX_ENTRIES]
    if (!entry || now - entry.at > tailMs) continue
    lines.push(`${entry.at} ${entry.label}`)
  }
  return lines.slice(-maxLines).join(" | ")
}
