import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"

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
      let message: JsonRpcMessage
      try {
        message = JSON.parse(line) as JsonRpcMessage
      } catch {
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
  }

  private async respond(message: JsonRpcMessage) {
    const handler = this.listeners("request")[0] as RequestHandler | undefined
    try {
      const result = handler ? await handler(message.method!, message.params ?? {}) : undefined
      this.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: result ?? null }))
    } catch (error) {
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
}

export function spawnDsh(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams
}
