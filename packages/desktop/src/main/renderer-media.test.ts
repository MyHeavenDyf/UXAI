import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { rendererMediaResponse } from "./renderer-media"

const file = fileURLToPath(new URL("../../../app/public/studio/studio_board_card_loading.mp4", import.meta.url))
const bytes = await readFile(file)
const url = "oc://renderer/studio/studio_board_card_loading.mp4"

describe("renderer media responses", () => {
  test("serves the complete MP4 with its media type and length", async () => {
    const response = await rendererMediaResponse(new Request(url), file)
    expect(response?.status).toBe(200)
    expect(response?.headers.get("Content-Type")).toBe("video/mp4")
    expect(response?.headers.get("Content-Length")).toBe(String(bytes.length))
    expect(response?.headers.get("Accept-Ranges")).toBe("bytes")
    expect(Buffer.from(await response!.arrayBuffer())).toEqual(bytes)
  })

  test.each([
    ["bytes=0-1023", 0, 1023],
    ["bytes=622195-", 622195, bytes.length - 1],
    ["bytes=-2160", bytes.length - 2160, bytes.length - 1],
    [`bytes=${bytes.length - 10}-${bytes.length + 100}`, bytes.length - 10, bytes.length - 1],
  ])("serves the exact requested bytes for %s", async (range, start, end) => {
    const response = await rendererMediaResponse(new Request(url, { headers: { Range: range } }), file)
    expect(response?.status).toBe(206)
    expect(response?.headers.get("Content-Range")).toBe(`bytes ${start}-${end}/${bytes.length}`)
    expect(response?.headers.get("Content-Length")).toBe(String(end - start + 1))
    expect(Buffer.from(await response!.arrayBuffer())).toEqual(bytes.subarray(start, end + 1))
  })

  test.each([`bytes=${bytes.length}-`, "bytes=100-20", "bytes=-0"])("rejects unsatisfiable range %s", async (range) => {
    const response = await rendererMediaResponse(new Request(url, { headers: { Range: range } }), file)
    expect(response?.status).toBe(416)
    expect(response?.headers.get("Content-Range")).toBe(`bytes */${bytes.length}`)
    expect(await response?.text()).toBe("")
  })

  test.each(["bytes=bad", "bytes=0-1,4-5"])("ignores unsupported range %s", async (range) => {
    const response = await rendererMediaResponse(new Request(url, { headers: { Range: range } }), file)
    expect(response?.status).toBe(200)
    expect(Buffer.from(await response!.arrayBuffer())).toEqual(bytes)
  })

  test("HEAD returns metadata without a body", async () => {
    const response = await rendererMediaResponse(
      new Request(url, { method: "HEAD", headers: { Range: "bytes=0-1" } }),
      file,
    )
    expect(response?.status).toBe(200)
    expect(response?.headers.get("Content-Length")).toBe(String(bytes.length))
    expect(await response?.text()).toBe("")
  })

  test("leaves non-media resources on the existing file handler", async () => {
    expect(await rendererMediaResponse(new Request(url), "icon.gif")).toBeUndefined()
  })

  test("returns 404 for missing media", async () => {
    expect((await rendererMediaResponse(new Request(url), `${file}.missing.mp4`))?.status).toBe(404)
  })
})
