import { afterEach, describe, expect, test } from "bun:test"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Instance } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { EventPaths } from "../../src/server/routes/instance/httpapi/event"
import * as Log from "@opencode-ai/core/util/log"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI

function app(experimental = true) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

async function readFirstChunk(response: Response) {
  if (!response.body) throw new Error("missing response body")
  const reader = response.body.getReader()
  const result = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for event")), 5_000)),
  ])
  await reader.cancel()
  return new TextDecoder().decode(result.value)
}

/** 解析首个 SSE 帧：服务端现在会下发 `id:`，用于客户端 Last-Event-ID 断线补偿。 */
function parseFrame(raw: string) {
  const lines = raw.split("\n")
  const id = lines.find((line) => line.startsWith("id:"))?.slice(3).trim()
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n")
  return {
    id,
    event: JSON.parse(data) as { id?: string; type: string; properties: Record<string, unknown> },
  }
}

async function readFirstEvent(response: Response) {
  return parseFrame(await readFirstChunk(response)).event
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await disposeAllInstances()
  await resetDatabase()
})

describe("event HttpApi bridge", () => {
  test("serves event stream through experimental Effect route", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app().request(EventPaths.event, { headers: { "x-opencode-directory": tmp.path } })

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform")
    expect(response.headers.get("x-accel-buffering")).toBe("no")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    const first = await readFirstEvent(response)
    expect(first.type).toBe("server.connected")
    expect(typeof first.properties.connectionId).toBe("string")
    expect(first.properties.connectionId).not.toBe("")

    await new Promise((resolve) => setTimeout(resolve, 100))
    const text = await Bun.file(Log.file()).text()
    expect(text).toContain("[OCTO-PERF][SSE][event]")
    expect(text).toContain(`connectionId=${first.properties.connectionId}`)
  })

  test("matches legacy first event frame", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const headers = { "x-opencode-directory": tmp.path }
    const legacy = await app(false).request(EventPaths.event, { headers })
    const effect = await app(true).request(EventPaths.event, { headers })

    const legacyFrame = parseFrame(await readFirstChunk(legacy))
    const effectFrame = parseFrame(await readFirstChunk(effect))
    expect(effectFrame.event.type).toBe(legacyFrame.event.type)
    expect(typeof legacyFrame.event.properties.connectionId).toBe("string")
    expect(typeof effectFrame.event.properties.connectionId).toBe("string")
    // 两个后端都必须下发 SSE `id:`，否则客户端 Last-Event-ID 断线补偿是死代码。
    expect(typeof legacyFrame.id).toBe("string")
    expect(typeof effectFrame.id).toBe("string")
  })
})
