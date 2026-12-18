import { afterEach, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { DshTransport } from "../../src/runtime/transport"

/**
 * M10-A-6 / P1: the stdio peer must not be able to grow the host without bound
 * and must not swallow framing errors in silence.
 *
 * - a frame that never ends (`no newline`) used to grow `buffer` forever;
 * - a malformed frame was dropped with no counter and no trace;
 * - a server→client request whose handler never settles was never answered, so
 *   DSH waited forever.
 */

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

const saved = {
  line: process.env.OCTO_DSH_MAX_LINE_BYTES,
  inbound: process.env.OCTO_DSH_INBOUND_TIMEOUT_MS,
}

afterEach(() => {
  if (saved.line === undefined) delete process.env.OCTO_DSH_MAX_LINE_BYTES
  else process.env.OCTO_DSH_MAX_LINE_BYTES = saved.line
  if (saved.inbound === undefined) delete process.env.OCTO_DSH_INBOUND_TIMEOUT_MS
  else process.env.OCTO_DSH_INBOUND_TIMEOUT_MS = saved.inbound
})

describe("M10-A-6: transport framing limits", () => {
  test("a frame that never ends is refused instead of buffered without bound", async () => {
    process.env.OCTO_DSH_MAX_LINE_BYTES = "1024"
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    const pending = transport.request("session/wait", { sessionId: "s" })

    stdout.emit("data", "x".repeat(4096))

    // Framing is lost: the peer must be closed (fail closed), not kept alive
    // with an ever-growing buffer.
    expect(transport.isClosed).toBe(true)
    await expect(pending).rejects.toThrow()
    expect(transport.stats.oversize).toBe(1)
  })

  test("a complete line larger than the limit is refused too", async () => {
    process.env.OCTO_DSH_MAX_LINE_BYTES = "1024"
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", method: "session/event", params: { blob: "y".repeat(4096) } }) + "\n")

    expect(transport.isClosed).toBe(true)
    expect(transport.stats.oversize).toBe(1)
  })

  test("a malformed frame is counted, not silently dropped", async () => {
    const { child, stdout } = fakeChild()
    const transport = new DshTransport(child)
    const notifications: string[] = []
    transport.onNotification((method) => notifications.push(method))

    stdout.emit("data", "{not json\n")
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: {} }) + "\n")

    expect(transport.stats.malformed).toBe(1)
    // The peer keeps working: a good frame after a bad one is still delivered.
    expect(notifications).toEqual(["session.status"])
  })
})

describe("M10-A-6: inbound request timeout", () => {
  test("a handler that never settles is answered with an error", async () => {
    process.env.OCTO_DSH_INBOUND_TIMEOUT_MS = "150"
    const { child, stdout, written } = fakeChild()
    const transport = new DshTransport(child)
    // Nobody ever answers this request (an approval nobody sees, for instance).
    transport.onRequest(() => new Promise<never>(() => {}))

    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: 9, method: "approval/request", params: { toolName: "bash" } }) + "\n")

    for (let attempt = 0; attempt < 100 && written.length === 0; attempt += 1) await Bun.sleep(20)
    expect(written.length).toBe(1)
    const answer = JSON.parse(written[0]!)
    expect(answer.id).toBe(9)
    expect(answer.error?.message).toContain("timed out")
    expect(transport.stats.timedOut).toBe(1)
  })

  test("a handler that answers in time is unaffected", async () => {
    process.env.OCTO_DSH_INBOUND_TIMEOUT_MS = "5000"
    const { child, stdout, written } = fakeChild()
    const transport = new DshTransport(child)
    transport.onRequest(async () => ({ outcome: "cancelled" }))

    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: 7, method: "approval/request", params: {} }) + "\n")
    for (let attempt = 0; attempt < 100 && written.length === 0; attempt += 1) await Bun.sleep(20)

    expect(JSON.parse(written[0]!)).toEqual({ jsonrpc: "2.0", id: 7, result: { outcome: "cancelled" } })
    expect(transport.stats.timedOut).toBe(0)
  })
})
