import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mockLayerSeparationLayerImage, mockQueryTaskResponse } from "./data"
import { handle } from "./index"

describe("studio mock data", () => {
  test("pending query_task response is still processing and carries no results", () => {
    const pending = mockQueryTaskResponse({ taskId: "task_1", taskType: "layer_dec_jimeng", count: 1, elapsedMs: 100, layerSeparation: true })
    expect(pending.resp_code).toBe(200)
    expect(pending.result.status).toBe(1)
    expect(pending.result.results_v2).toEqual([])
  })

  test("completed layer separation response returns the base image and 12 layers sorted by z_index", () => {
    const done = mockQueryTaskResponse({ taskId: "task_1", taskType: "layer_dec_jimeng", count: 1, elapsedMs: 6000, layerSeparation: true })
    expect(done.result.status).toBe(2)
    const output = done.result.results_v2[0]!.output as {
      image: string
      clean_bg: string
      layers: { image: string; z_index: number; name?: string }[]
    }
    expect(output.image.startsWith("data:image/png;base64,")).toBe(true)
    expect(output.clean_bg).toBe("")
    expect(output.layers).toHaveLength(13)
    expect(output.layers.map((layer) => layer.z_index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(output.layers[0]!.image).toBe(output.image)
    expect(output.layers.slice(1).every((layer) => layer.image.startsWith("data:image/svg+xml;base64,"))).toBe(true)
    expect(output.layers[1]!.image).toBe(mockLayerSeparationLayerImage(1))
    expect(output.layers[12]!.image).toBe(mockLayerSeparationLayerImage(12))
  })

  test("completed ordinary generation response has no layers field", () => {
    const done = mockQueryTaskResponse({ taskId: "task_2", count: 1, elapsedMs: 6000 })
    const output = done.result.results_v2[0]!.output as Record<string, unknown>
    expect(Object.keys(output)).toEqual(["image"])
  })

  test("image-to-video requests with args.image are not treated as layer separation", async () => {
    const server = createServer((req, res) => {
      handle(req, res, () => {
        res.statusCode = 404
        res.end("not found")
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing mock server address")
      const baseUrl = `http://127.0.0.1:${address.port}`
      const created = await fetch(`${baseUrl}/create_task`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          user: { idx: "u" },
          task_type: "i2v_seedance",
          args: { tag_name: "图生视频", num_image: 1, image: "aGVsbG8=", prompt: "动起来" },
        }),
      }).then((response) => response.json() as Promise<{ result?: { task_id?: string } }>)
      const queried = await fetch(`${baseUrl}/query_task?task_id=${encodeURIComponent(created.result!.task_id!)}`).then(
        (response) => response.json() as Promise<{ result?: { status?: number; results_v2?: unknown[] } }>,
      )
      expect(queried.result?.status).toBe(1)
      expect(queried.result?.results_v2).toEqual([])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe("studio mock handler", () => {
  let server: Server
  let baseUrl = ""

  beforeAll(async () => {
    server = createServer((req, res) => {
      handle(req, res, () => {
        res.statusCode = 404
        res.end("not found")
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing mock server address")
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  test("permission and prompt tag endpoints support local Studio verification", async () => {
    const permission = await fetch(`${baseUrl}/check_permissions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checkPermList: ["view:keling_entry"], uid: "u" }),
    }).then((response) => response.json() as Promise<{ code?: number; resp_code?: number; data?: unknown[] }>)
    expect(permission.code).toBe(200)
    expect(permission.resp_code).toBe(200)
    expect(permission.data?.slice(0, 3)).toEqual([true, true, true])

    const tags = await fetch(`${baseUrl}/get_prompt_tags`).then((response) => response.json() as Promise<{ data?: unknown[] }>)
    expect(tags.data).toEqual([])
  })

  test("layer_dec_create_task and query_task identify the layer separation task", async () => {
    const created = await fetch(`${baseUrl}/layer_dec_create_task`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        user: { idx: "u" },
        task_type: "layer_dec_jimeng",
        args: { tag_name: "即梦", num_image: 1, mode: "1K", target_size: { width: 1024, height: 1024 }, image: "aGVsbG8=", prompt: "" },
      }),
    }).then((response) => response.json() as Promise<{ result?: { task_id?: string } }>)
    const taskId = created.result?.task_id
    expect(taskId?.startsWith("mock-studio-task-")).toBe(true)

    const queried = await fetch(`${baseUrl}/query_task?task_id=${encodeURIComponent(taskId!)}`).then(
      (response) => response.json() as Promise<{ result?: { status?: number; results_v2?: unknown[] } }>,
    )
    expect(queried.result?.status).toBe(1)
    expect(queried.result?.results_v2).toEqual([])
  })
})
