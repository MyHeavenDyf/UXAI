// 停顿自动抓栈(终极归因):Bun 的 inspector CPU profiler 从后台线程采样,
// 主线程阻塞在系统调用时采样停止——「停顿开始前的最后一帧」即发起阻塞调用
// 的 JS 代码。loop.lag ≥2s 时自动停止采样、提取停顿边界处的调用栈打进
// WARN 日志,并把完整 .cpuprofile 写到数据目录供 DevTools 深度分析。
//
// 这层超越「包装已知调用」的天花板:无论真空里的元凶是什么(DNS/代理/
// 未知的同步调用/纯 CPU 循环),只要它经由 JS 发起,栈就在 profile 里。
// 采样间隔 10ms,常开开销约个位数百分比;OPENCODE_STALL_PROFILER=0 关闭。
import { Session } from "inspector"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@opencode-ai/core/global"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

const log = Log.create({ service: "stall-profiler" })

const ENABLED = process.env.OPENCODE_STALL_PROFILER !== "0"
const SAMPLING_INTERVAL_US = 10_000
const STALL_CAPTURE_THRESHOLD_MS = 2_000
const CAPTURE_COOLDOWN_MS = 10_000
const STACK_FRAMES = 6

let session: Session | undefined
// 当前采样窗口的 wall-clock 起点(ms)。stop 回调拿到的是「刚结束窗口」的
// profile,其起点必须在 restart() 覆盖前先取走。
let windowOriginWallMs = 0
let lastCaptureAt = 0

type ProfileNode = {
  id: number
  callFrame: { functionName: string; url?: string; lineNumber?: number }
  children?: number[]
}
type Profile = {
  nodes: ProfileNode[]
  samples?: number[]
  timeDeltas?: number[]
}

export function startStallProfiler() {
  if (!ENABLED || session) return
  try {
    session = new Session()
    session.connect()
    session.post("Profiler.enable")
    session.post("Profiler.setSamplingInterval", { interval: SAMPLING_INTERVAL_US })
    restart()
    log.info("[OCTO-PERF][PROFILER] event=stall.profiler.start", { samplingIntervalMs: SAMPLING_INTERVAL_US / 1000 })
  } catch (err) {
    session = undefined
    log.warn("stall profiler unavailable", { err: String(err) })
  }
}

function restart() {
  session!.post("Profiler.start")
  windowOriginWallMs = Date.now()
}

/** loop.lag 大停顿触发:dump 边界调用栈 + 落盘完整 profile。带冷却防抖。 */
export function captureStall(maxMs: number) {
  if (!session || maxMs < STALL_CAPTURE_THRESHOLD_MS) return
  const now = Date.now()
  if (now - lastCaptureAt < CAPTURE_COOLDOWN_MS) return
  lastCaptureAt = now
  const originWallMs = windowOriginWallMs
  const stallBeginMs = now - maxMs

  session.post("Profiler.stop", (err: Error | null, result: { profile?: Profile }) => {
    restart()
    if (err || !result?.profile) {
      log.warn("stall profile capture failed", { err: String(err) })
      return
    }
    const stacks = summarizeBoundaryStacks(result.profile, originWallMs, stallBeginMs, now)
    const file = writeProfileFile(result.profile)
    log.warn("[OCTO-PERF][PROFILER] event=stall.stacks", { maxMs, file, stacks })
  })
}

// ── profile 解析 ─────────────────────────────────────────────
function summarizeBoundaryStacks(profile: Profile, originWallMs: number, stallBeginMs: number, nowMs: number): string {
  const nodes = new Map<number, ProfileNode>()
  for (const node of profile.nodes) nodes.set(node.id, node)
  const parent = new Map<number, number>()
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parent.set(child, node.id)
  }

  const samples = profile.samples ?? []
  if (samples.length === 0) return "(no samples)"
  const deltas = profile.timeDeltas ?? []
  let cumulativeUs = 0
  const absMs: number[] = []
  for (let i = 0; i < samples.length; i++) {
    cumulativeUs += deltas[i] ?? 0
    absMs.push(originWallMs + cumulativeUs / 1000)
  }

  const render = (index: number) => {
    const frames: string[] = []
    let id: number | undefined = samples[index]
    const seen = new Set<number>()
    while (id !== undefined && !seen.has(id) && frames.length < STACK_FRAMES) {
      seen.add(id)
      const node = nodes.get(id)
      if (!node) break
      const fn = node.callFrame.functionName || "(anonymous)"
      const where = node.callFrame.url
        ? ` ${node.callFrame.url.split(/[\\/]/).pop()}:${node.callFrame.lineNumber ?? 0}`
        : ""
      frames.push(`${fn}${where}`)
      id = parent.get(id)
    }
    return frames.join(" <- ")
  }

  // 停顿开始前的最后一个采样 = 发起阻塞调用的栈;停顿期间若有采样(CPU 型
  // 阻塞)取首个;恢复后的最后采样 = 接续者。
  let preIndex = -1
  for (let i = 0; i < samples.length; i++) {
    if (absMs[i]! <= stallBeginMs) preIndex = i
    else break
  }
  let duringIndex = -1
  for (let i = 0; i < samples.length; i++) {
    if (absMs[i]! > stallBeginMs && absMs[i]! < nowMs) {
      duringIndex = i
      break
    }
  }
  const postIndex = samples.length - 1

  const parts: string[] = []
  if (preIndex >= 0) parts.push(`PRE ${render(preIndex)}`)
  if (duringIndex >= 0) parts.push(`DURING ${render(duringIndex)}`)
  if (postIndex >= 0 && postIndex !== preIndex && postIndex !== duringIndex) parts.push(`POST ${render(postIndex)}`)
  return parts.join(" || ") || "(boundary samples not found)"
}

function writeProfileFile(profile: Profile): string {
  const dir = path.join(Global.Path.data, "perf-profiles")
  try {
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `stall-${Date.now()}.cpuprofile`)
    writeFileSync(file, JSON.stringify(profile))
    return file
  } catch {
    return "(write failed)"
  }
}
