// WorkerSpawner:进程创建挪进常驻 worker 线程。Windows+企业杀毒上 CreateProcess
// 同步阻塞调用线程实测 4-17s(2026-12-22 用户机 stall.stacks DOMINANT 频次栈
// 90-98% 命中 child_process:355),期间主线程零 CPU 冻结、所有请求/SSE 停摆。
// cross-spawn 的 spawn 结构 = _parse(命令解析,轻量同步 fs)+ cp.spawn(重的
// CreateProcess)+ enoent 钩子——本桥把 _parse 留在主线程,cp.spawn 挪进
// worker 线程,stdio/exit/kill 经消息桥回传,对外保持 ChildProcess 形状,
// spawner 其余机制(Effect 流/超时/组杀)不变。OPENCODE_WORKER_SPAWN=0
// 回退直连 cross-spawn。
// 已知取舍:桥接流无背压(消费端截断兜底,bash/rg 输出有界);worker 崩溃
// 时在途子进程按 spawn 错误处理。worker 侧 CreateProcess 耗时回传主线程,
// >2s 打 worker.spawn.slow 保住命令归因。
import { EventEmitter } from "node:events"
import { PassThrough, Writable } from "node:stream"
import { Worker } from "node:worker_threads"
import type * as NodeChildProcess from "node:child_process"
import launch from "cross-spawn"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "worker-spawn" })

// 默认仅 Windows 开启:CreateProcess 被杀毒拦截 4-17s 是 win32 特有类
// (DOMINANT 频次栈实证);macOS/Linux 走直连保持全绿。OPENCODE_WORKER_SPAWN
// 三态:1=全平台强制开(压测用),0=全关,未设=win32 开。残余竞态已根除
// (resume() 丢缓冲为根因,见 finishClose 注释),后续可评估翻全平台默认。
export const workerSpawnEnabled = () =>
  process.env.OPENCODE_WORKER_SPAWN === "1" ||
  (process.env.OPENCODE_WORKER_SPAWN !== "0" && process.platform === "win32")

// worker 线程代码必须是自包含字符串:eval 模式下 require 解析不到打包产物,
// 只能用 node 内建。行为镜像 cross-spawn 的 spawn:cp.spawn(已解析的命令) +
// 事件转发;stdio 管道分块回传,exit 与 close(进程退出且管道排空)分开——
// 与 ChildProcess 语义一致。
const WORKER_SOURCE = `
const { parentPort } = require("node:worker_threads")
const cp = require("node:child_process")
const children = new Map()
parentPort.on("message", (msg) => {
  if (msg.t === "spawn") {
    let child
    const startedAt = Date.now()
    try {
      child = cp.spawn(msg.command, msg.args, msg.options)
    } catch (err) {
      parentPort.postMessage({ t: "error", id: msg.id, message: String((err && err.message) || err) })
      return
    }
    children.set(msg.id, child)
    parentPort.postMessage({ t: "spawned", id: msg.id, pid: child.pid, createMs: Date.now() - startedAt })
    const relay = (fd) => (chunk) => parentPort.postMessage({ t: "data", id: msg.id, fd, chunk })
    if (child.stdout) child.stdout.on("data", relay(1))
    if (child.stderr) child.stderr.on("data", relay(2))
    for (const fd of msg.extraFds) {
      const stream = child.stdio[fd]
      if (stream && stream.readable) stream.on("data", relay(fd))
    }
    child.on("error", (err) =>
      parentPort.postMessage({ t: "error", id: msg.id, message: String((err && err.message) || err), code: err && err.code }),
    )
    child.on("exit", (code, signal) => parentPort.postMessage({ t: "exit", id: msg.id, code, signal }))
    child.on("close", (code, signal) => {
      parentPort.postMessage({ t: "close", id: msg.id, code, signal })
      children.delete(msg.id)
    })
  } else if (msg.t === "write") {
    const child = children.get(msg.id)
    const target = child ? (msg.fd === 0 ? child.stdin : child.stdio[msg.fd]) : undefined
    if (target && target.writable) target.write(msg.chunk)
  } else if (msg.t === "end") {
    const child = children.get(msg.id)
    const target = child ? (msg.fd === 0 ? child.stdin : child.stdio[msg.fd]) : undefined
    if (target) target.end()
  } else if (msg.t === "kill") {
    const child = children.get(msg.id)
    if (child) {
      try { child.kill(msg.signal) } catch {}
    }
  } else if (msg.t === "taskkill") {
    cp.exec("taskkill /pid " + msg.pid + " /T /F", { windowsHide: true }, (err) => {
      parentPort.postMessage({ t: "taskkill-result", reqId: msg.reqId, message: err ? String(err.message) : null })
    })
  }
})
`

type ExtraFd = { fd: number; type: "input" | "output" }

let worker: Worker | undefined
let nextId = 1
let nextReqId = 1
const children = new Map<number, FakeChildProcess>()
const taskkillPending = new Map<number, { resolve: () => void; reject: (err: Error) => void }>()

function ensureWorker(): Worker {
  if (worker) return worker
  const w = new Worker(WORKER_SOURCE, { eval: true })
  w.unref()
  w.on("message", (msg: Record<string, unknown>) => onWorkerMessage(msg))
  w.on("exit", () => {
    worker = undefined
    // worker 崩溃:在途子进程全部按 spawn 错误失败,流收尾
    for (const fake of children.values()) {
      fake.emit("error", new Error("spawn worker exited unexpectedly"))
      fake.finishClose()
    }
    children.clear()
  })
  worker = w
  return w
}

function onWorkerMessage(msg: Record<string, unknown>) {
  const type = msg["t"] as string
  const id = msg["id"] as number | undefined
  if (type === "taskkill-result") {
    const pending = taskkillPending.get(msg["reqId"] as number)
    if (!pending) return
    taskkillPending.delete(msg["reqId"] as number)
    const message = msg["message"] as string | null
    if (message) pending.reject(new Error(message))
    else pending.resolve()
    return
  }
  const fake = id !== undefined ? children.get(id) : undefined
  if (!fake) return

  switch (type) {
    case "spawned": {
      fake.pid = msg["pid"] as number | undefined
      const createMs = msg["createMs"] as number
      if (createMs >= 2000) {
        log.warn("[OCTO-PERF][SPAWN] event=worker.spawn.slow", {
          command: `${fake.spawnargs?.[0] ?? ""} ${(fake.spawnargs?.slice(1) ?? []).slice(0, 3).join(" ")}`.slice(0, 120),
          createMs,
          note: "worker 线程内 CreateProcess 耗时,不冻结主线程,仅记录归因",
        })
      }
      if (fake.killRequested) {
        // acquireRelease 在子进程就绪前被中断:补发 kill
        fake.post({ t: "kill", id, signal: "SIGTERM" })
      }
      fake.emit("spawn")
      break
    }
    case "data": {
      const fd = msg["fd"] as number
      const chunk = msg["chunk"] as Uint8Array
      const stream = fd === 1 ? fake.stdout : fd === 2 ? fake.stderr : fake.extraStreams.get(fd)
      if (stream && stream.writable) stream.write(chunk)
      break
    }
    case "error": {
      const err = new Error(msg["message"] as string)
      ;(err as NodeJS.ErrnoException).code = msg["code"] as string | undefined
      fake.emit("error", err)
      break
    }
    case "exit": {
      fake.exitCode = (msg["code"] as number | null) ?? undefined
      fake.signalCode = (msg["signal"] as string | null) ?? undefined
      fake.emit("exit", msg["code"], msg["signal"])
      break
    }
    case "close": {
      fake.finishClose()
      break
    }
  }
}

/** 与 ChildProcess.spawn 的 stdio 数组对齐:标出要桥接的管道方向 */
function pipeFlags(stdio: unknown): Array<"pipe" | "overlapped" | "inherit" | "ignore" | undefined> {
  const arr = Array.isArray(stdio) ? (stdio as unknown[]) : [stdio, stdio, stdio]
  return arr.map((entry) => {
    if (entry === "pipe" || entry === "overlapped" || entry === "inherit" || entry === "ignore") return entry
    return undefined
  })
}

class RelayWritable extends Writable {
  constructor(
    private readonly post: (msg: Record<string, unknown>) => void,
    private readonly id: number,
    private readonly fd: number,
  ) {
    super()
  }

  override _write(chunk: unknown, _encoding: string, callback: (error?: Error | null) => void) {
    const data = chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk))
    this.post({ t: "write", id: this.id, fd: this.fd, chunk: data })
    // 无背压:写回执不等待 worker 侧 drain(写入量有界;有需要再加回执)
    callback()
  }

  override _final(callback: (error?: Error | null) => void) {
    this.post({ t: "end", id: this.id, fd: this.fd })
    callback()
  }
}

class FakeChildProcess extends EventEmitter {
  readonly id: number
  pid: number | undefined
  exitCode: number | undefined
  signalCode: string | undefined
  killed = false
  killRequested = false
  spawnargs: string[] | undefined
  stdin: RelayWritable | null = null
  stdout: PassThrough | null = null
  stderr: PassThrough | null = null
  readonly stdio: Array<PassThrough | RelayWritable | null> = []
  readonly extraStreams = new Map<number, PassThrough | RelayWritable>()
  private closeStarted = false

  constructor(
    readonly post: (msg: Record<string, unknown>) => void,
    spawnargs: string[],
  ) {
    super()
    this.id = nextId++
    this.spawnargs = spawnargs
  }

  registerStreams(flags: Array<string | undefined>, extra: ReadonlyArray<ExtraFd>) {
    this.stdin = flags[0] === "pipe" || flags[0] === "overlapped" ? new RelayWritable(this.post, this.id, 0) : null
    this.stdout = flags[1] === "pipe" || flags[1] === "overlapped" ? new PassThrough() : null
    this.stderr = flags[2] === "pipe" || flags[2] === "overlapped" ? new PassThrough() : null
    this.stdio.push(this.stdin, this.stdout, this.stderr)
    for (const fd of extra) {
      const stream = fd.type === "input" ? new RelayWritable(this.post, this.id, fd.fd) : new PassThrough()
      this.stdio[fd.fd] = stream
      this.extraStreams.set(fd.fd, stream)
    }
  }

  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.killed = true
    if (this.pid === undefined) {
      this.killRequested = true
      return true
    }
    this.post({ t: "kill", id: this.id, signal })
    return true
  }

  /** close 语义对齐 Node:进程退出 + 桥接流被消费到 end 后才发 close。
   * 关键点:① shell 类工具用 Effect.raceAll(exitCode, 流消费),close 早于
   * 消费完成会把消费 fiber 中断在缓冲区读尽之前(实测 tool.shell 输出丢失);
   * ② effect 的 fromReadable 是 paused 拉取('readable' 事件 + read())且
   * **惰性求值**(channel 启动才挂监听器)——真管道 EOF 会保留缓冲给迟到
   * 消费者(其 readableToPullUnsafe 在求值时查 readableEnded,false 则正常
   * 拉取),**绝不能 resume() 流动模式丢弃缓冲**(2026-12-22 根因:快子进程
   * 的 close 先于 channel 求值到达,resume() 丢缓冲→迟到消费者命中
   * readableEnded→空流→shell ~10% 输出为空);③ PassThrough 在 paused 模式
   * 下 end() 后无事件,须 read(0) 强制 EOF 检查唤醒已挂载的拉取;④ 永无人
   * 消费的流由 1s 兜底放行 close(此时无人在乎数据)。 */
  finishClose() {
    if (this.closeStarted) return
    this.closeStarted = true
    const outs = [this.stdout, this.stderr, ...this.extraStreams.values()].filter(
      (s): s is PassThrough => s instanceof PassThrough,
    )
    for (const stream of outs) {
      if (!stream.writableEnded) stream.end()
      // 唤醒已挂载的 paused 拉取(有缓冲触发 readable,空缓冲触发 end);
      // 未挂载则什么都不做——缓冲保留给迟到的消费者,由其读尽后触发 end
      stream.read(0)
    }
    void Promise.race([
      Promise.all(
        outs.map((s) =>
          s.readableEnded
            ? Promise.resolve()
            : new Promise<void>((r) => {
                s.once("end", r)
                s.once("close", r)
              }),
        ),
      ),
      // 兜底:无人消费的流永远等不到 end(拉取不发生),1s 后放行 close
      new Promise<void>((r) => setTimeout(r, 1_000)),
    ])
      // 毫秒级收尾距离:真管道的 close(进程退出+fd 关闭+流销毁)物理上比
      // end 晚数十毫秒,chunk 从 channel 经 merge/decodeText 到 runForEach 还有
      // 数跳 fiber 调度——raceAll(exitCode, 流消费) 类消费者(shell 工具)依赖
      // 这个距离在 close 前完成交付,桥接必须复刻(实测 setImmediate 不够)
      .then(() => new Promise<void>((r) => setTimeout(r, 8)))
      .then(() => {
        children.delete(this.id)
        this.emit("close", this.exitCode ?? null, this.signalCode ?? null)
      })
  }
}

/** 把已解析的命令交给 worker 线程执行 CreateProcess,返回 ChildProcess 形状的桥接对象;worker 不可用(如运行时差异)时抛错,由调用方回退直连 */
export function spawnViaWorker(
  command: string,
  args: readonly string[],
  options: NodeChildProcess.SpawnOptions,
  extra: ReadonlyArray<ExtraFd>,
): NodeChildProcess.ChildProcess {
  // cross-spawn 的命令解析(PATH/shebang/Windows 转义)留在主线程——轻量同步 fs
  const parsed = (launch as unknown as {
    _parse: (
      command: string,
      args: readonly string[],
      options: NodeChildProcess.SpawnOptions,
    ) => { command: string; args: string[]; options: NodeChildProcess.SpawnOptions }
  })._parse(command, args, options)

  const w = ensureWorker()
  const fake = new FakeChildProcess((msg) => w.postMessage(msg), [parsed.command, ...parsed.args])
  children.set(fake.id, fake)
  const flags = pipeFlags((parsed.options as { stdio?: unknown }).stdio)
  fake.registerStreams(flags, extra)
  fake.post({
    t: "spawn",
    id: fake.id,
    command: parsed.command,
    args: parsed.args,
    options: parsed.options,
    extraFds: extra.filter((x) => x.type === "output").map((x) => x.fd),
  })
  return fake as unknown as NodeChildProcess.ChildProcess
}

/** Windows 组杀(taskkill /T)同样走 worker,避免 exec 再吃一次 CreateProcess 阻塞 */
export function taskkillTree(pid: number | undefined): Promise<void> {
  if (pid === undefined) return Promise.resolve()
  const w = ensureWorker()
  const reqId = nextReqId++
  return new Promise<void>((resolve, reject) => {
    taskkillPending.set(reqId, { resolve, reject })
    w.postMessage({ t: "taskkill", reqId, pid })
  })
}

/** 判别桥接子进程(killGroup 选路径用) */
export function isWorkerChild(proc: NodeChildProcess.ChildProcess): boolean {
  return proc instanceof FakeChildProcess
}

export * as WorkerSpawn from "./worker-spawn"
