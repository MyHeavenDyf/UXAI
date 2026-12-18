import { afterEach, describe, expect, test } from "bun:test"
import { apply, authorized } from "../../../octo-runtime/index.js"

/**
 * M10-A-7 / P2: the control-plane plugin's loopback channel.
 *
 * - the bearer token was compared with `===` (a length/prefix oracle);
 * - a POST body was read to the end with no limit, so anything that could
 *   reach the loopback port could make the DSH child buffer without bound.
 */

const TOKEN = "m10-a7-control-plane-token"

const saved = process.env.OCTO_RUNTIME_MAX_BODY_BYTES

afterEach(() => {
  if (saved === undefined) delete process.env.OCTO_RUNTIME_MAX_BODY_BYTES
  else process.env.OCTO_RUNTIME_MAX_BODY_BYTES = saved
})

type Disposer = () => void

const open: Array<{ close: () => Promise<void> | void }> = []

afterEach(async () => {
  for (const entry of open.splice(0)) await entry.close()
})

function stubContext() {
  const disposers: Disposer[] = []
  const ctx = {
    on() {},
    effect(fn: () => Disposer) {
      disposers.push(fn())
    },
    get() {
      return undefined
    },
    sessionController: {
      updateQueue: () => ({ accepted: true }),
    },
    sessions: {},
    sessionPersistence: {},
  }
  return { ctx, dispose: () => disposers.forEach((fn) => fn()) }
}

async function start() {
  const { ctx, dispose } = stubContext()
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    apply(ctx as never, { token: TOKEN, port: 0 })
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

describe("M10-A-7: the control-plane token is compared in constant time", () => {
  test("only the exact bearer token authorizes", () => {
    expect(authorized({ headers: { authorization: `Bearer ${TOKEN}` } } as never, TOKEN)).toBe(true)
    for (const header of [undefined, "", "Bearer ", `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`, `bearer ${TOKEN}`]) {
      expect(authorized({ headers: { authorization: header } } as never, TOKEN)).toBe(false)
    }
    expect(authorized({ headers: { authorization: "Bearer " } } as never, "")).toBe(false)
  })

  test("a wrong token is still refused with 401", async () => {
    const url = await start()
    const response = await fetch(url + "/session/list", { headers: { authorization: `Bearer ${TOKEN}x` } })
    expect(response.status).toBe(401)
  }, 30_000)
})

describe("M10-A-7: the control-plane body has an upper bound", () => {
  test("an oversized POST body is refused with 413", async () => {
    process.env.OCTO_RUNTIME_MAX_BODY_BYTES = "1024"
    const url = await start()
    const response = await fetch(url + "/session/update-queue", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "session-1", itemId: "msg-1", pad: "x".repeat(8192) }),
    })
    expect(response.status).toBe(413)
    // The channel is still alive.
    expect((await fetch(url + "/health", { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200)
  }, 30_000)

  test("a body under the limit is still served", async () => {
    process.env.OCTO_RUNTIME_MAX_BODY_BYTES = "65536"
    const url = await start()
    const response = await fetch(url + "/session/update-queue", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "session-1", itemId: "msg-1" }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: true })
  }, 30_000)
})
