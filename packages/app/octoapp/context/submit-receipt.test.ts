import { beforeEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { SubmitReceipts, reconcileSubmitReceipt } from "./submit-receipt"

beforeEach(() => {
  SubmitReceipts.reset()
})

describe("SubmitReceipts store", () => {
  test("tracks submitting → queued and clears after the transcript catches up", () => {
    SubmitReceipts.start("ses_1", "msg_1")
    expect(SubmitReceipts.forSession("ses_1")()).toMatchObject([{ messageID: "msg_1", status: "submitting" }])

    SubmitReceipts.queued("ses_1", "msg_1")
    expect(SubmitReceipts.forSession("ses_1")()[0]?.status).toBe("queued")

    SubmitReceipts.clearQueued("ses_1")
    expect(SubmitReceipts.forSession("ses_1")()).toEqual([])
  })

  test("keeps failed/retry rows with their safe retry callback until dismissed", () => {
    let retries = 0
    SubmitReceipts.start("ses_1", "msg_2", () => (retries += 1))
    SubmitReceipts.failed("ses_1", "msg_2", "network down")
    const failed = SubmitReceipts.forSession("ses_1")()[0]
    expect(failed).toMatchObject({ status: "failed", error: "network down" })
    failed?.retry?.()
    expect(retries).toBe(1)

    SubmitReceipts.retry("ses_1", "msg_2", "not found yet")
    expect(SubmitReceipts.forSession("ses_1")()[0]?.status).toBe("retry")

    SubmitReceipts.clear("ses_1", "msg_2")
    expect(SubmitReceipts.forSession("ses_1")()).toEqual([])
  })

  test("rows are scoped per session", () => {
    SubmitReceipts.start("ses_1", "msg_1")
    SubmitReceipts.start("ses_2", "msg_2")
    createRoot((dispose) => {
      expect(SubmitReceipts.forSession("ses_1")().map((item) => item.messageID)).toEqual(["msg_1"])
      expect(SubmitReceipts.forSession(undefined)()).toEqual([])
      dispose()
    })
  })
})

describe("reconcileSubmitReceipt", () => {
  test("queries the session receipt endpoint with the message id", async () => {
    const calls: string[] = []
    const client = {
      get: async (options: { url: string; query?: Record<string, unknown> }) => {
        calls.push(`${options.url}?${new URLSearchParams(Object.entries(options.query ?? {}).map(([key, value]) => [key, String(value)])).toString()}`)
        return { data: { status: "retry", messageId: "msg_1" } }
      },
      post: async () => ({ data: undefined }),
      sse: { get: async () => ({ stream: (async function* () {})() }) },
    } as unknown as AgentTaskClient

    const status = await reconcileSubmitReceipt(client, "ses_1", "msg_1")
    expect(status).toEqual({ status: "retry", messageId: "msg_1" })
    expect(calls[0]).toBe("/session/ses_1/receipt?messageID=msg_1")
  })

  test("fetch client sends the receipt query to the server", async () => {
    const original = globalThis.fetch
    const calls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response(JSON.stringify({ status: "queued", messageId: "msg_1" }), { status: 200 })
    }) as typeof fetch
    try {
      const client = createAgentTaskClient({ url: "http://127.0.0.1:4096", directory: "/tmp/ws" })
      const status = await reconcileSubmitReceipt(client, "ses_1", "msg_1")
      expect(status.status).toBe("queued")
      expect(calls[0]).toBe("http://127.0.0.1:4096/session/ses_1/receipt?messageID=msg_1")
    } finally {
      globalThis.fetch = original
    }
  })
})
