import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { GlobalBus } from "../../src/bus/global"
import { Server } from "../../src/server/server"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import * as EventBuffer from "../../src/server/event-buffer"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances } from "../fixture/fixture"

void Log.init({ print: false })

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI

function app(experimental = true) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

type Frame = { id?: string; data: { payload?: { type?: string; properties?: Record<string, unknown> } } }

function parseFrames(text: string) {
  return text
    .split("\n\n")
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .flatMap((chunk): Frame[] => {
      const id = chunk
        .split("\n")
        .find((line) => line.startsWith("id:"))
        ?.replace(/^id:\s*/, "")
      const data = chunk
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.replace(/^data:\s*/, ""))
        .join("\n")
      if (!data) return []
      return [{ id, data: JSON.parse(data) as Frame["data"] }]
    })
}

function stream(response: Response) {
  if (!response.body) throw new Error("missing response body")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  return {
    async until(needle: string, timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs
      while (!text.includes(needle) && Date.now() < deadline) {
        const remaining = Math.max(1, deadline - Date.now())
        const result = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) =>
            setTimeout(() => resolve({ done: true as const, value: undefined }), remaining),
          ),
        ])
        if (result.done) break
        if (result.value) text += decoder.decode(result.value, { stream: true })
      }
      return text
    },
    frames: () => parseFrames(text),
    async cancel() {
      await reader.cancel()
    },
  }
}

/**
 * The SSE payload is not validated by the server, so a synthetic marker type is
 * enough to observe ordering / replay without touching real session state.
 */
function marker(n: number) {
  GlobalBus.emit("event", {
    directory: "global",
    payload: { type: "test.resume.marker", properties: { n } },
  })
}

function markers(frames: Frame[]) {
  return frames
    .filter((frame) => frame.data.payload?.type === "test.resume.marker")
    .map((frame) => (frame.data.payload?.properties as { n: number }).n)
}

beforeEach(() => {
  EventBuffer.reset()
})

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await disposeAllInstances()
  await resetDatabase()
  EventBuffer.reset()
})

describe("global event stream Last-Event-ID resume", () => {
  for (const experimental of [true, false]) {
    const backend = experimental ? "effect-httpapi" : "hono"

    test(`${backend}: every bus event frame carries a monotonic id`, async () => {
      const response = await app(experimental).request(GlobalPaths.event)
      expect(response.status).toBe(200)
      const reader = stream(response)
      await reader.until("server.connected")
      marker(1)
      marker(2)
      await reader.until("test.resume.marker", 5_000)
      await reader.until('"n":2', 5_000)

      const frames = reader.frames()
      const ids = frames.filter((frame) => frame.data.payload?.type === "test.resume.marker").map((frame) => frame.id)
      expect(ids.length).toBe(2)
      expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true)
      // server.connected / heartbeat must not move the client cursor.
      const connected = frames.find((frame) => frame.data.payload?.type === "server.connected")
      expect(connected?.id).toBeUndefined()
      await reader.cancel()
    })

    test(`${backend}: reconnect with Last-Event-ID replays the missed events and reports resumed`, async () => {
      const first = await app(experimental).request(GlobalPaths.event)
      const firstReader = stream(first)
      await firstReader.until("server.connected")
      marker(1)
      await firstReader.until("test.resume.marker")
      const delivered = firstReader.frames().find((frame) => frame.data.payload?.type === "test.resume.marker")
      const cursor = delivered?.id
      expect(typeof cursor).toBe("string")
      await firstReader.cancel()

      // emitted while no client is connected: only the ring buffer can carry it
      marker(2)
      marker(3)

      const second = await app(experimental).request(GlobalPaths.event, {
        headers: { "Last-Event-ID": String(cursor) },
      })
      const secondReader = stream(second)
      await secondReader.until("server.connected")
      await secondReader.until('"n":3')

      const frames = secondReader.frames()
      const connected = frames.find((frame) => frame.data.payload?.type === "server.connected")
      expect(connected?.data.payload?.properties?.resumed).toBe(true)
      // replayed in order, exactly once, and never the already-delivered event
      expect(markers(frames)).toEqual([2, 3])
      await secondReader.cancel()
    })

    test(`${backend}: an unusable cursor degrades explicitly instead of silently dropping events`, async () => {
      const response = await app(experimental).request(GlobalPaths.event, {
        headers: { "Last-Event-ID": "00000000-0000-0000-0000-000000000000:1" },
      })
      const reader = stream(response)
      await reader.until("server.connected")
      const frames = reader.frames()
      const connected = frames.find((frame) => frame.data.payload?.type === "server.connected")
      expect(connected?.data.payload?.properties?.resumed).toBe(false)
      expect(markers(frames)).toEqual([])
      await reader.cancel()
    })
  }

  test("buffer overflow degrades explicitly (client falls back to a full resync)", async () => {
    const first = await app(true).request(GlobalPaths.event)
    const firstReader = stream(first)
    await firstReader.until("server.connected")
    marker(0)
    await firstReader.until("test.resume.marker")
    const cursor = firstReader.frames().find((frame) => frame.data.payload?.type === "test.resume.marker")?.id
    expect(typeof cursor).toBe("string")
    await firstReader.cancel()

    // Far more than the ring can hold: the cursor's successor is evicted.
    for (let n = 1; n <= EventBuffer.MAX_EVENTS + 10; n++) marker(n)
    expect(EventBuffer.stats().size).toBeLessThanOrEqual(EventBuffer.MAX_EVENTS)

    const second = await app(true).request(GlobalPaths.event, { headers: { "Last-Event-ID": String(cursor) } })
    const secondReader = stream(second)
    await secondReader.until("server.connected")
    const frames = secondReader.frames()
    const connected = frames.find((frame) => frame.data.payload?.type === "server.connected")
    expect(connected?.data.payload?.properties?.resumed).toBe(false)
    // nothing partial is replayed: a degraded resume must not look like a resume
    expect(markers(frames)).toEqual([])
    await secondReader.cancel()
  })
})
