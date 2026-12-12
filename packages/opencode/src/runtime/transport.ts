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
    child.on("exit", (code, signal) => {
      this.closed = true
      const error = new Error(`dsh runtime exited (code=${code ?? "null"} signal=${signal ?? "null"})`)
      for (const [, entry] of this.pending) entry.reject(error)
      this.pending.clear()
      this.emit("exit", { code, signal })
    })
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
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: result ?? null }) + "\n")
    } catch (error) {
      this.child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        }) + "\n",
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
      this.child.stdin.write(payload + "\n")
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
