import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { DshTransport } from "../../src/runtime/transport"

class FakeStream extends EventEmitter {
  encoding = ""
  setEncoding(encoding: string) {
    this.encoding = encoding
  }
}

function fakeChild() {
  const stdout = new FakeStream()
  const stdin = Object.assign(new FakeStream(), {
    written: [] as string[],
    write: function (this: { written: string[] }, chunk: string) {
      this.written.push(chunk)
      return true
    },
  })
  const child = Object.assign(new EventEmitter(), { stdout, stdin })
  return { child: child as never, stdout, stdin, written: stdin.written }
}

describe("DshTransport", () => {
  test("a failing stdin write rejects the request and closes the peer", async () => {
    const { child, stdin } = fakeChild()
    const transport = new DshTransport(child)
    stdin.write = () => {
      throw new Error("write after end")
    }
    await expect(transport.request("initialize", {})).rejects.toThrow("stdin write failed")
    expect(transport.isClosed).toBe(true)
    await expect(transport.request("initialize", {})).rejects.toThrow("not running")
  })

  test("a stdin error event fails the pending requests instead of crashing the host", async () => {
    const { child, stdin } = fakeChild()
    const transport = new DshTransport(child)
    const pending = transport.request("session/wait", { sessionId: "s" })
    stdin.emit("error", new Error("EPIPE"))
    await expect(pending).rejects.toThrow("stdin error: EPIPE")
    expect(transport.isClosed).toBe(true)
  })

  test("resolves requests and emits notifications", async () => {
    const { child, stdout, written } = fakeChild()
    const transport = new DshTransport(child)
    const notifications: Array<[string, Record<string, unknown>]> = []
    transport.onNotification((method, params) => notifications.push([method, params]))

    const pending = transport.request<{ ok: boolean }>("initialize", { cwd: "/tmp" })
    expect(JSON.parse(written[0]!)).toMatchObject({ jsonrpc: "2.0", id: 1, method: "initialize", params: { cwd: "/tmp" } })

    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: { sessionId: "s", status: "running" } }) + "\n")
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }) + "\n")

    expect(await pending).toEqual({ ok: true })
    expect(notifications).toEqual([["session.status", { sessionId: "s", status: "running" }]])
  })

  test("rejects on JSON-RPC errors and keeps the code", async () => {
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    const pending = transport.request("session/cancel", { sessionId: "s" })
    stdout.emit(
      "data",
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "unknown DeepSeek Harness SDK runtime method: session/cancel" } }) + "\n",
    )
    await expect(pending).rejects.toThrow("unknown DeepSeek Harness SDK runtime method")
  })

  test("handles frames split across chunks", async () => {
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    const pending = transport.request<number>("session/wait", { sessionId: "s" })
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 })
    stdout.emit("data", payload.slice(0, 10))
    stdout.emit("data", payload.slice(10) + "\n")
    expect(await pending).toBe(42)
  })

  test("answers server→client requests through the registered handler", async () => {
    const { child, stdout, written } = fakeChild()
    const transport = new DshTransport(child)
    transport.onRequest(async (method) => {
      if (method === "approval/request") return { outcome: "cancelled" }
      throw new Error(`unsupported runtime request: ${method}`)
    })
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: 7, method: "approval/request", params: { toolName: "bash" } }) + "\n")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(JSON.parse(written.at(-1)!)).toEqual({ jsonrpc: "2.0", id: 7, result: { outcome: "cancelled" } })
  })

  test("A20 a command completion notification before the response neither resolves nor blocks the query", async () => {
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    const notifications: Array<[string, Record<string, unknown>]> = []
    transport.onNotification((method, params) => notifications.push([method, params]))
    const pending = transport.request<{ kind: string; execution: unknown }>("session/query", {
      sessionId: "s",
      contentBlocks: [{ type: "text", text: "/goal ship" }],
    })
    const completed = {
      jsonrpc: "2.0",
      method: "session.query.completed",
      params: { sessionId: "s", commandId: "cmd-1", finishReason: "completed", finalResponse: "" },
    }
    // The completion notice can race ahead of the JSON-RPC response and may be
    // delivered more than once. Neither occurrence owns the request id.
    stdout.emit("data", JSON.stringify(completed) + "\n")
    stdout.emit("data", JSON.stringify(completed) + "\n")
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    expect(notifications).toHaveLength(2)
    stdout.emit(
      "data",
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { kind: "command", execution: { result: { text: "" } } } }) + "\n",
    )
    await expect(pending).resolves.toMatchObject({ kind: "command" })
  })

  test("fails pending requests when the runtime exits", async () => {
    const { child } = fakeChild()
    const transport = new DshTransport(child)
    const pending = transport.request("session/wait", { sessionId: "s" })
    ;(child as unknown as EventEmitter).emit("exit", 1, null)
    await expect(pending).rejects.toThrow("dsh runtime exited")
    expect(transport.isClosed).toBe(true)
  })
})
