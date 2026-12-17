import { describe, expect, test } from "bun:test"
import { once } from "node:events"
import { createServer, request as httpRequest, type ServerResponse } from "node:http"
import { connect, createServer as createSocketServer, type AddressInfo, type Socket } from "node:net"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Writable } from "node:stream"
import * as agentBridge from "../../src/runtime/agent-bridge"
import * as mcpBridge from "../../src/runtime/mcp-bridge"
import * as modelBridge from "../../src/runtime/model-bridge"
import * as taskBridge from "../../src/runtime/task-bridge"
import * as toolBridge from "../../src/runtime/tool-bridge"

/**
 * M8 B-05: a bridge process must not lose bytes, hang, or crash the host.
 *
 * Every case drives the real bridge code: a real socket for the stdio relay
 * handshake, a real HTTP response for the streaming write, a real loopback port
 * for the listen and close paths.
 */

const TOKEN = "m8-b05-bridge-token"

type ReadLine = (socket: Socket, limit?: number) => Promise<{ line: string; rest: Buffer } | undefined>
type WriteChunk = (res: ServerResponse, chunk: string | Uint8Array) => Promise<void>

/** Read through the module namespace so the suite still runs before the export exists. */
const readLine = (mcpBridge as unknown as { readLine?: ReadLine }).readLine
const mcpWriteChunk = (mcpBridge as unknown as { writeChunk?: WriteChunk }).writeChunk
const modelWriteChunk = (modelBridge as unknown as { writeChunk?: WriteChunk }).writeChunk

type Started = { url: string; close: () => Promise<void> }

const bridges: Array<{ name: string; start: (port: number, directory: string) => Promise<Started> }> = [
  { name: "mcp-bridge", start: (port, directory) => mcpBridge.startMcpBridge({ directory, token: TOKEN, port }) },
  { name: "model-bridge", start: (port, directory) => modelBridge.startModelBridge({ directory, token: TOKEN, port }) },
  { name: "agent-bridge", start: (port, directory) => agentBridge.startAgentBridge({ directory, token: TOKEN, port }) },
  { name: "tool-bridge", start: (port, directory) => toolBridge.startToolBridge({ directory, token: TOKEN, port }) },
  { name: "task-bridge", start: (port) => taskBridge.startTaskBridge({ token: TOKEN, port }) },
]

const workspace = await mkdtemp(path.join(os.tmpdir(), "octo-m8-b05-"))

/** One request with a header `fetch` refuses to send (a malformed `Host`). */
function rawRequest(url: string, headers: Record<string, string>) {
  const target = new URL(url)
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(
      {
        host: target.hostname,
        port: Number(target.port),
        path: target.pathname + target.search,
        method: "GET",
        agent: false,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

/**
 * A request whose body never finishes: the bridge is left waiting inside its
 * own handler, which is what keeps `server.close()` pending.
 */
function pendingRequest(url: string) {
  const target = new URL(url)
  const req = httpRequest({
    host: target.hostname,
    port: Number(target.port),
    path: target.pathname + target.search,
    method: "POST",
    agent: false,
    headers: { authorization: `Bearer ${TOKEN}`, "transfer-encoding": "chunked" },
  })
  req.on("error", () => {})
  req.write("5\r\n12345\r\n")
  return req
}

function openConnection(url: string) {
  const target = new URL(url)
  const socket = connect(Number(target.port), target.hostname)
  socket.on("error", () => {})
  return once(socket, "connect").then(() => socket)
}

async function occupyPort() {
  const blocker = createServer()
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()))
  return {
    port: (blocker.address() as AddressInfo).port,
    release: async () => {
      blocker.closeAllConnections()
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    },
  }
}

describe("M8 B-05: the stdio relay handshake keeps every byte", () => {
  test("readLine keeps what the client writes after the handshake line", async () => {
    expect(typeof readLine).toBe("function")

    let handshake: { line: string; rest: Buffer } | undefined
    const received: Buffer[] = []
    let handshakeDone = () => {}
    const done = new Promise<void>((resolve) => (handshakeDone = resolve))

    const server = createSocketServer((socket) => {
      socket.on("error", () => {})
      void (async () => {
        handshake = await readLine!(socket)
        handshakeDone()
        // The host re-checks the grant and spawns the real command here; the
        // client keeps writing its MCP traffic meanwhile.
        await Bun.sleep(200)
        // Exactly what `attach()` does once the child exists.
        socket.pipe(
          new Writable({
            write(chunk: Buffer, _encoding, callback) {
              received.push(chunk)
              callback()
            },
          }),
        )
      })()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const client = connect(port, "127.0.0.1")
    client.on("error", () => {})
    await once(client, "connect")
    client.write(JSON.stringify({ name: "fixture", ticket: "issued-ticket" }) + "\n")
    await done
    client.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
    await Bun.sleep(500)

    expect(handshake?.line).toBe('{"name":"fixture","ticket":"issued-ticket"}')
    const forwarded = Buffer.concat([handshake?.rest ?? Buffer.alloc(0), ...received]).toString("utf8")
    expect(forwarded).toBe('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')

    client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
})

describe("M8 B-05: a streaming write settles when the client goes away", () => {
  const cases: Array<{ name: string; writeChunk: WriteChunk | undefined }> = [
    { name: "mcp-bridge", writeChunk: mcpWriteChunk },
    { name: "model-bridge", writeChunk: modelWriteChunk },
  ]

  /**
   * A response that applies backpressure and never drains on its own.
   *
   * Whether a real socket reports a full buffer depends on how much the kernel
   * accepts before the write returns false, which is not deterministic under
   * load; the writer only has to honour the documented contract: `write()`
   * returning false means "wait for `drain`, `close` or `error`".
   */
  const backpressuredResponse = () => {
    const listeners = new Map<string, Set<() => void>>()
    const res = {
      destroyed: false,
      writableEnded: false,
      writes: 0,
      write() {
        res.writes += 1
        return false
      },
      once(event: string, listener: () => void) {
        const set = listeners.get(event) ?? new Set<() => void>()
        set.add(listener)
        listeners.set(event, set)
        return res
      },
      off(event: string, listener: () => void) {
        listeners.get(event)?.delete(listener)
        return res
      },
      emit(event: string) {
        for (const listener of [...(listeners.get(event) ?? [])]) listener()
      },
      destroy() {
        res.destroyed = true
        res.emit("close")
      },
    }
    return res
  }

  for (const item of cases) {
    test(`${item.name}: a response waiting for drain settles once it is destroyed`, async () => {
      expect(typeof item.writeChunk).toBe("function")

      const res = backpressuredResponse()
      let settled = false
      const pending = item.writeChunk!(res as unknown as ServerResponse, "chunk").then(() => (settled = true))
      await Bun.sleep(10)
      expect(res.writes).toBe(1)
      // Still waiting for `drain`: nothing may settle on its own.
      expect(settled).toBe(false)

      res.destroy()
      await pending
      expect(settled).toBe(true)
    })

    test(`${item.name}: a drain and an error both settle the wait`, async () => {
      expect(typeof item.writeChunk).toBe("function")

      for (const event of ["drain", "error"] as const) {
        const res = backpressuredResponse()
        let settled = false
        const pending = item.writeChunk!(res as unknown as ServerResponse, "chunk").then(() => (settled = true))
        await Bun.sleep(10)
        expect(settled).toBe(false)

        res.emit(event)
        await pending
        expect(settled).toBe(true)
      }
    })

    test(`${item.name}: a real response settles once it is destroyed`, async () => {
      expect(typeof item.writeChunk).toBe("function")
      let settled = false
      const server = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/octet-stream" })
        void item.writeChunk!(res, "chunk").then(() => (settled = true))
        res.destroy()
      })
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
      const port = (server.address() as AddressInfo).port
      const client = httpRequest({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => res.socket?.pause())
      client.on("error", () => {})
      client.end()

      // The handler has to run and the socket has to close first; the bug is a
      // promise that never settles, so the bound only has to be far below the
      // test timeout.
      for (let attempt = 0; attempt < 250 && !settled; attempt++) await Bun.sleep(20)
      expect(settled).toBe(true)

      client.destroy()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })

    test(`${item.name}: writing to an already destroyed response resolves instead of throwing`, async () => {
      expect(typeof item.writeChunk).toBe("function")
      let settled = false
      const server = createServer((_req, res) => {
        res.destroy()
        void item.writeChunk!(res, "chunk").then(() => (settled = true))
      })
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
      const port = (server.address() as AddressInfo).port
      const client = httpRequest({ host: "127.0.0.1", port, path: "/", agent: false })
      client.on("error", () => {})
      client.end()

      for (let attempt = 0; attempt < 250 && !settled; attempt++) await Bun.sleep(20)
      expect(settled).toBe(true)
      client.destroy()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
  }
})

describe("M8 B-05: a malformed request is refused with 400 and the process survives", () => {
  for (const bridge of bridges) {
    test(`${bridge.name}: a malformed Host header answers 400 and keeps serving`, async () => {
      const started = await bridge.start(0, workspace)
      try {
        const malformed = await rawRequest(started.url + "/runtime/anything", { Host: "[" })
        expect(malformed.status).toBe(400)

        // The host is still alive and authorization is unchanged.
        const unauthorized = await fetch(started.url + "/runtime/anything")
        expect(unauthorized.status).toBe(401)
      } finally {
        await started.close()
      }
    })
  }

  test("mcp-bridge: a path that cannot be percent-decoded answers 400", async () => {
    const started = await bridges[0]!.start(0, workspace)
    try {
      const response = await fetch(started.url + "/runtime/mcp/http/%", {
        headers: { authorization: `Bearer ${TOKEN}` },
      })
      expect(response.status).toBe(400)
      // Authorization is untouched: a well-formed request is still refused.
      const unauthorized = await fetch(started.url + "/runtime/mcp/list")
      expect(unauthorized.status).toBe(401)
    } finally {
      await started.close()
    }
  })
})

describe("M8 B-05: a taken port rejects instead of crashing the host", () => {
  for (const bridge of bridges) {
    test(`${bridge.name}: starting on an occupied port rejects and the process survives`, async () => {
      const blocker = await occupyPort()
      try {
        await expect(bridge.start(blocker.port, workspace)).rejects.toThrow()
        // Still alive: another bridge starts and answers.
        const started = await bridge.start(0, workspace)
        const response = await fetch(started.url + "/runtime/anything")
        expect(response.status).toBe(401)
        await started.close()
      } finally {
        await blocker.release()
      }
    })
  }
})

describe("M8 B-05: close() finishes while a request is still in flight", () => {
  /** A route whose own handler reads a body that never arrives. */
  const pendingRoutes: Record<string, string> = {
    "mcp-bridge": "/runtime/mcp/auth/start",
    "model-bridge": "/runtime/model/stream",
    "tool-bridge": "/runtime/tool/execute",
    "task-bridge": "/runtime/task/plan/create",
  }

  for (const bridge of bridges) {
    test(`${bridge.name}: close() resolves within 2s while the bridge still serves a request`, async () => {
      const started = await bridge.start(0, workspace)
      const route = pendingRoutes[bridge.name]
      const client = route ? pendingRequest(started.url + route) : undefined
      const idle = route ? undefined : await openConnection(started.url)
      await Bun.sleep(200)

      const closed = await Promise.race([started.close().then(() => true), Bun.sleep(2000).then(() => false)])
      expect(closed).toBe(true)
      client?.destroy()
      idle?.destroy()
    })
  }
})
