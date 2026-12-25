import { afterEach, describe, expect, test } from "bun:test"
import { createServer, request as httpRequest, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { apply } from "../../../octo-runtime/index.js"

/**
 * M9-16 / M9-39 / M9-02 against the real control-plane plugin
 * (`packages/octo-runtime/index.js`), driven over its own loopback server with
 * a stub DSH composition.
 */

const TOKEN = "m9-control-plane-token"

type Disposer = () => void

const open: Array<{ close: () => Promise<void> | void }> = []

afterEach(async () => {
  for (const entry of open.splice(0)) await entry.close()
})

/** One request with a header `fetch` refuses to send (a malformed `Host`). */
function rawRequest(url: string, headers: Record<string, string>) {
  const target = new URL(url)
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(
      { host: target.hostname, port: Number(target.port), path: target.pathname + target.search, method: "GET", agent: false, headers },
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

async function freePort() {
  const probe: Server = createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

type Stub = {
  events?: Array<Record<string, unknown>>
  updateQueue?: (request: unknown) => unknown
  reads?: Array<{ from: number; limit: number }>
}

/** A minimal DSH composition: just enough for the routes under test. */
function stubContext(stub: Stub = {}) {
  const disposers: Disposer[] = []
  const ctx = {
    on() {},
    effect(fn: () => Disposer) {
      disposers.push(fn())
    },
    get(name: string) {
      if (name === "attachments") {
        return { imageHostPath: (ref: { attachmentId: string }) => `/host/${ref.attachmentId}`, fileHostPath: () => undefined }
      }
      return undefined
    },
    sessionController: {
      updateQueue: (request: unknown) => {
        stub.updateQueue?.(request)
        return { accepted: true }
      },
    },
    sessions: {},
    sessionPersistence: {
      open: async () => ({
        read: async (from: number, limit: number) => {
          stub.reads?.push({ from, limit })
          return { events: (stub.events ?? []).slice(from, from + limit), eventState: {} }
        },
        close: async () => {},
      }),
    },
  }
  return { ctx, dispose: () => disposers.forEach((fn) => fn()) }
}

async function start(stub: Stub = {}, port = 0) {
  const { ctx, dispose } = stubContext(stub)
  // The plugin announces its loopback address on stderr (the handshake line);
  // stdout belongs to the SDK transport, so that is the only way to learn the
  // ephemeral port.
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    apply(ctx as never, { token: TOKEN, port })
    open.push({ close: dispose })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const line = written.find((entry) => entry.startsWith("[octo-runtime] control-plane "))
      if (line) return (JSON.parse(line.slice("[octo-runtime] control-plane ".length)) as { url: string }).url
      await Bun.sleep(20)
    }
  } finally {
    process.stderr.write = original
  }
  throw new Error("the control plane never started listening")
}

describe("M9-16: a malformed request cannot crash the DSH child", () => {
  test("a malformed Host header answers 400 and the server keeps serving", async () => {
    const url = await start()
    const malformed = await rawRequest(url + "/session/list", { Host: "[" })
    expect(malformed.status).toBe(400)

    // Authorization is unchanged and the process is alive.
    const unauthorized = await fetch(url + "/session/list")
    expect(unauthorized.status).toBe(401)
    const authorized = await fetch(url + "/health", { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(authorized.status).toBe(200)
  }, 30_000)

  test("a taken port does not crash the host", async () => {
    const blocker: Server = createServer()
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()))
    const taken = (blocker.address() as AddressInfo).port
    try {
      // No uncaught exception: the plugin logs and the composition stays alive.
      const { ctx, dispose } = stubContext()
      apply(ctx as never, { token: TOKEN, port: taken })
      open.push({ close: dispose })
      await Bun.sleep(300)

      const url = await start()
      const response = await fetch(url + "/session/list")
      expect(response.status).toBe(401)
    } finally {
      blocker.closeAllConnections()
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
  }, 30_000)
})

describe("M9-39: attachments of a long session are not truncated", () => {
  test("an attachment admitted after the first 100k events is still listed", async () => {
    const events: Array<Record<string, unknown>> = []
    for (let index = 0; index < 120_000; index += 1) events.push({ seq: index, type: "user/message", data: {} })
    events[110_000] = {
      seq: 110_000,
      type: "user/message",
      data: { message: { content: [{ type: "image", attachment: { attachmentId: "late-image", mediaType: "image/png", bytes: 12 } }] } },
    }
    const reads: Array<{ from: number; limit: number }> = []
    const url = await start({ events, reads })

    const response = await fetch(url + "/session/attachments?sessionId=session-1", {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { attachments: Array<{ attachmentId: string; hostPath: string }> }
    expect(body.attachments.map((item) => item.attachmentId)).toContain("late-image")
    expect(body.attachments.find((item) => item.attachmentId === "late-image")?.hostPath).toBe("/host/late-image")
    // Bounded pages, not one 100k read.
    expect(reads.length).toBeGreaterThan(1)
    expect(reads.every((read) => read.limit <= 10_000)).toBe(true)
  }, 30_000)
})

describe("M13: queue dock actions reach the DSH session controller", () => {
  test("forwards remove, steer, and text-only edit actions", async () => {
    const seen: unknown[] = []
    const url = await start({ updateQueue: (request) => seen.push(request) })
    const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }
    const actions = [
      { kind: "remove" },
      { kind: "steer" },
      { kind: "edit", content: [{ type: "text", text: "new draft" }] },
    ]
    for (const action of actions) {
      const response = await fetch(url + "/session/queue-action", {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "session-1", itemId: "msg-1", action }),
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ accepted: true })
    }
    expect(seen).toEqual(
      actions.map((action) => ({ sessionId: "session-1", itemId: "msg-1", action })),
    )
  }, 30_000)

  test("refuses an unsupported action", async () => {
    const url = await start()
    const response = await fetch(url + "/session/queue-action", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "session-1", itemId: "msg-1", action: { kind: "explode" } }),
    })
    expect(response.status).toBe(400)
  }, 30_000)
})

describe("M9-02: a queued inbox item can be removed", () => {
  test("POST /session/update-queue removes the named item", async () => {
    const seen: unknown[] = []
    const url = await start({ updateQueue: (request) => seen.push(request) })

    const response = await fetch(url + "/session/update-queue", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "session-1", itemId: "msg-1" }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: true })
    expect(seen).toEqual([{ sessionId: "session-1", itemId: "msg-1", action: { kind: "remove" } }])
  }, 30_000)

  test("a request without a session id is a client error", async () => {
    const url = await start()
    const response = await fetch(url + "/session/update-queue", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ itemId: "msg-1" }),
    })
    expect(response.status).toBe(400)
  }, 30_000)
})
