import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "runtime-transport" })

/**
 * Upper bound for one inbound frame (M10-A-6). A peer that never sends a
 * newline used to grow `buffer` for the lifetime of the process.
 */
export const DEFAULT_MAX_LINE_BYTES = 64 * 1024 * 1024
/**
 * Upper bound for answering one server→client request (M10-A-6). An approval
 * or question nobody answers must not keep DSH waiting forever; the layers
 * that own those asks time out earlier, this is the backstop.
 */
export const DEFAULT_INBOUND_TIMEOUT_MS = 30 * 60_000

function envNumber(name: string, fallback: number) {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/** Frame limit in bytes; `OCTO_DSH_MAX_LINE_BYTES` overrides the default. */
export function maxLineBytes() {
  return envNumber("OCTO_DSH_MAX_LINE_BYTES", DEFAULT_MAX_LINE_BYTES)
}

/** Inbound handler limit in ms; `OCTO_DSH_INBOUND_TIMEOUT_MS` overrides the default. */
export function inboundTimeoutMs() {
  return envNumber("OCTO_DSH_INBOUND_TIMEOUT_MS", DEFAULT_INBOUND_TIMEOUT_MS)
}

/** One JSON-RPC message received from the runtime. */
export type JsonRpcMessage = {
  jsonrpc: "2.0"
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export type NotificationHandler = (method: string, params: Record<string, unknown>) => void
export type RequestHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>

/** Minimal newline-delimited JSON-RPC peer over a child process' stdio. */
export class DshTransport extends EventEmitter {
  private readonly child: ChildProcessWithoutNullStreams
  private buffer = ""
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private closed = false
  private malformed = 0
  private oversize = 0
  private timedOut = 0

  constructor(child: ChildProcessWithoutNullStreams) {
    super()
    this.child = child
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => this.consume(chunk))
    child.on("exit", (code, signal) => this.close(`dsh runtime exited (code=${code ?? "null"} signal=${signal ?? "null"})`, { code, signal }))
    // Without a listener these `error` events are uncaught exceptions that
    // take down the host process (ninth review P1-03).
    child.on("error", (error) => this.close(`dsh runtime process error: ${error.message}`))
    child.stdin.on("error", (error) => this.close(`dsh runtime stdin error: ${error.message}`))
  }

  /** Fail every in-flight request and mark the peer unusable. */
  private close(message: string, detail: { code: number | null; signal: NodeJS.Signals | null } = { code: null, signal: null }) {
    if (this.closed) return
    this.closed = true
    const error = new Error(message)
    for (const [, entry] of this.pending) entry.reject(error)
    this.pending.clear()
    this.emit("exit", detail)
  }

  private write(payload: string) {
    try {
      this.child.stdin.write(payload + "\n")
    } catch (error) {
      // The pipe can disappear between the `closed` check and the write.
      this.close(`dsh runtime stdin write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private consume(chunk: string) {
    this.buffer += chunk
    let index = this.buffer.indexOf("\n")
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      index = this.buffer.indexOf("\n")
      if (!line) continue
      // A frame over the limit means framing can no longer be trusted: fail
      // closed instead of parsing (and keeping) an unbounded line.
      if (Buffer.byteLength(line) > maxLineBytes()) {
        this.oversize += 1
        this.buffer = ""
        this.close(`dsh runtime sent a frame larger than ${maxLineBytes()} bytes`)
        return
      }
      let message: JsonRpcMessage
      try {
        message = JSON.parse(line) as JsonRpcMessage
      } catch {
        // M10-A-6: a dropped frame is no longer silent — it is counted and
        // logged (the first few only, a broken peer must not flood the log).
        this.malformed += 1
        if (this.malformed <= 5) log.warn("dropped a malformed runtime frame", { count: this.malformed, bytes: line.length })
        continue
      }
      if (message.id !== undefined && this.pending.has(message.id as number)) {
        const entry = this.pending.get(message.id as number)!
        this.pending.delete(message.id as number)
        if (message.error) {
          const error = new Error(message.error.message) as Error & { code?: number; data?: unknown }
          error.code = message.error.code
          error.data = message.error.data
          entry.reject(error)
          continue
        }
        entry.resolve(message.result)
        continue
      }
      if (message.method) {
        if (message.id === undefined) {
          this.emit("notification", message.method, message.params ?? {})
          continue
        }
        void this.respond(message)
      }
    }
    if (this.buffer.length > 0 && Buffer.byteLength(this.buffer) > maxLineBytes()) {
      this.oversize += 1
      this.buffer = ""
      this.close(`dsh runtime sent a frame larger than ${maxLineBytes()} bytes`)
    }
  }

  private async respond(message: JsonRpcMessage) {
    const handler = this.listeners("request")[0] as RequestHandler | undefined
    const method = message.method ?? ""
    const limit = inboundTimeoutMs()
    let timer: ReturnType<typeof setTimeout> | undefined
    // M10-A-6: a handler that never settles used to leave the request
    // unanswered forever, so DSH waited on it for the life of the runtime.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.timedOut += 1
        reject(new Error(`dsh inbound request timed out after ${limit}ms: ${method}`))
      }, limit)
    })
    try {
      const answer = handler ? handler(method, message.params ?? {}) : Promise.resolve(undefined)
      // The loser of the race must not surface later as an unhandled rejection.
      answer.catch(() => {})
      const result = await Promise.race([answer, timeout])
      if (timer) clearTimeout(timer)
      this.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: result ?? null }))
    } catch (error) {
      if (timer) clearTimeout(timer)
      this.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        }),
      )
    }
  }

  onRequest(handler: RequestHandler) {
    this.removeAllListeners("request")
    this.on("request", handler)
  }

  onNotification(handler: NotificationHandler) {
    this.on("notification", handler)
  }

  async request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (this.closed) throw new Error("dsh runtime is not running")
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} })
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.pending.delete(id)
              reject(new Error(`dsh request timed out: ${method}`))
            }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          if (timer) clearTimeout(timer)
          resolve(value as T)
        },
        reject: (error) => {
          if (timer) clearTimeout(timer)
          reject(error)
        },
      })
      this.write(payload)
    })
  }

  get isClosed() {
    return this.closed
  }

  /** Frame-level counters (M10-A-6): malformed / oversize / timed-out. */
  get stats() {
    return { malformed: this.malformed, oversize: this.oversize, timedOut: this.timedOut }
  }
}

export function spawnDsh(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams
}
