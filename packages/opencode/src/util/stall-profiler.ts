// 停顿自动抓栈(终极归因):Bun 的 inspector CPU profiler 从后台线程采样,
// 主线程阻塞在系统调用时采样停止——「停顿开始前的最后一帧」即发起阻塞调用
// 的 JS 代码。loop.lag ≥2s 时自动停止采样、提取停顿边界处的调用栈打进
// WARN 日志,并把完整 .cpuprofile 写到数据目录供 DevTools 深度分析。
//
// 这层超越「包装已知调用」的天花板:无论真空里的元凶是什么(DNS/代理/
// 未知的同步调用/纯 CPU 循环),只要它经由 JS 发起,栈就在 profile 里。
// 采样间隔 10ms,常开开销约个位数百分比;OPENCODE_STALL_PROFILER=0 关闭。
//
// 默认开启(诊断期,2026-12-21):环真空停顿的终极判别器——DURING 栈点名
// 函数=代码阻塞;采样窗口空白=进程被安全软件挂起(代码层无解)。自伤已知
// (inspector post 在慢机上偶发 10s+ 停顿),诊断期可接受;查明后删除本模块。
import { Session } from "inspector"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@opencode-ai/core/global"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

const log = Log.create({ service: "stall-profiler" })

const ENABLED = process.env.OPENCODE_STALL_PROFILER !== "0"
const SAMPLING_INTERVAL_US = 10_000
const STALL_CAPTURE_THRESHOLD_MS = 2_000
const CAPTURE_COOLDOWN_MS = 10_000
const ROLLING_WINDOW_MS = 60_000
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
    // 滚动窗口:每 60s 重启采样,Profiler.stop 只序列化 ≤1 分钟的样本。无限
    // 增长的窗口在 captureStall 停止时要在主线程上序列化几十万样本+stringify
    // 几 MB(2026-12-21 实测:抓栈工具自身造成 16.9s/19.9s 停顿,DURING 栈
    // = inspector post/restart)——滚动后单次开销降到几十 ms。
    const windowTimer = setInterval(
      () => {
        if (!session) return
        session.post("Profiler.stop", () => {
          restart()
        })
      },
      ROLLING_WINDOW_MS,
    )
    windowTimer.unref?.()
    log.info("[OCTO-PERF][PROFILER] event=stall.profiler.start", {
      samplingIntervalMs: SAMPLING_INTERVAL_US / 1000,
      rollingWindowMs: ROLLING_WINDOW_MS,
    })
  } catch (err) {
    session = undefined
    log.warn("stall profiler unavailable", { err: String(err) })
  }
}

function restart() {
  session!.post("Profiler.start")
  windowOriginWallMs = Date.now()
}

/** loop.lag 大停顿触发:dump 边界调用栈 + 异步落盘完整 profile。带冷却防抖。 */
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
    // 落盘异步化:writeFileSync 在杀毒机器上写几 MB profile = 秒级主线程冻结
    // (2026-12-21 实测 16.9s/19.9s 停顿的 DURING 栈即本工具自身)。
    const file = writeProfileFile(result.profile)
    log.warn("[OCTO-PERF][PROFILER] event=stall.stacks", { maxMs, file, stacks })
  })
}

// ── profile 解析 ─────────────────────────────────────────────
export function summarizeBoundaryStacks(profile: Profile, originWallMs: number, stallBeginMs: number, nowMs: number): string {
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

  // 停顿开始前的最后一个采样 = 发起阻塞调用的栈。停顿期间输出「频次 top 栈」:
  // 首采样会被窗口内偶发的普通操作污染(2026-12-21 实测 DURING=spawn 的两次
  // 捕获全是 80-530ms 常规创建,与停顿无关——spawn.slow 零命中直接反证),
  // 频次最高的栈才代表整个停顿期间主线程真正卡住的位置。判读:频次栈稳定
  // (同一函数反复出现)=代码阻塞,直接点名;栈分布随机(每次捕获不同)=
  // 外部冻结(EDR 挂起/换页)签名,代码无解走排除项;窗口零采样=采样线程
  // 也被冻结=进程级挂起签名。
  let preIndex = -1
  for (let i = 0; i < samples.length; i++) {
    if (absMs[i]! <= stallBeginMs) preIndex = i
    else break
  }

  const windowStacks = new Map<string, number>()
  let windowSamples = 0
  for (let i = 0; i < samples.length; i++) {
    if (absMs[i]! > stallBeginMs && absMs[i]! < nowMs) {
      windowSamples++
      const rendered = render(i)
      windowStacks.set(rendered, (windowStacks.get(rendered) ?? 0) + 1)
    }
  }
  const dominant = [...windowStacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)

  const parts: string[] = []
  if (preIndex >= 0) parts.push(`PRE ${render(preIndex)}`)
  if (windowSamples === 0) {
    parts.push("(no samples in window — process suspended or profiler off)")
  } else {
    parts.push(
      `DOMINANT ${windowSamples}samples: ` +
        dominant.map(([stack, count]) => `${stack} ×${count}`).join(" | "),
    )
  }
  return parts.join(" || ") || "(boundary samples not found)"
}

function writeProfileFile(profile: Profile): string {
  const dir = path.join(Global.Path.data, "perf-profiles")
  const file = path.join(dir, `stall-${Date.now()}.cpuprofile`)
  // 全异步:mkdir/write 均 fs/promises,不冻结主线程;失败静默(文件仅用于
  // 深度分析,日志里的 stacks 字段才是主交付物)。
  void mkdir(dir, { recursive: true })
    .then(() => writeFile(file, JSON.stringify(profile)))
    .catch(() => undefined)
  return file
}
