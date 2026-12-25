import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { configureModelsApiHeaders } from "@/plugin/model-headers"
import { ModelUsageReport } from "@/model-usage/report"

const USAGE_URL = "http://127.0.0.1:3000/pipeline/rest.root/octoAiStatis/token/reportModelUsage"
const originalUrl = process.env.OCTO_MODEL_USAGE_URL
const originalLogFile = process.env.OCTO_MODEL_USAGE_LOG_FILE

async function readEventually(file: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      return await readFile(file, "utf8")
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  throw new Error(`log file was not written: ${file}`)
}

function login() {
  configureModelsApiHeaders({
    "x-opencode-w3-account": "j60099994",
    "x-opencode-w3-user-id": "uuid~ajYwMDk5OTk0",
    "x-opencode-w3-user-name": encodeURIComponent("蒋轲"),
  })
}

afterEach(() => {
  configureModelsApiHeaders({})
  if (originalUrl === undefined) delete process.env.OCTO_MODEL_USAGE_URL
  else process.env.OCTO_MODEL_USAGE_URL = originalUrl
  if (originalLogFile === undefined) delete process.env.OCTO_MODEL_USAGE_LOG_FILE
  else process.env.OCTO_MODEL_USAGE_LOG_FILE = originalLogFile
})

describe("model usage reporting", () => {
  test("posts measured usage with the login identity", async () => {
    process.env.OCTO_MODEL_USAGE_URL = USAGE_URL
    const dir = await mkdtemp(path.join(tmpdir(), "model-usage-log-"))
    const logFile = path.join(dir, "model-usage.txt")
    process.env.OCTO_MODEL_USAGE_LOG_FILE = logFile
    login()
    let request: { url: string; method?: string; body: string } | undefined
    const networkFetch = globalThis.fetch
    const upload = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input instanceof Request
                  ? input.url
                  : ""
          request = { url, method: init?.method, body: typeof init?.body === "string" ? init.body : "" }
          return Response.json({ errorCode: 200 })
        },
        { preconnect: networkFetch.preconnect },
      ),
    )
    try {
      ModelUsageReport.reportModelUsage({
        requestId: "chatcmpl-e83f0b9e-d148-4a23-b850-022c3f74bc5a",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27.4,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(request?.url).toBe(USAGE_URL)
      expect(request?.method).toBe("POST")
      expect(JSON.parse(request?.body ?? "")).toEqual({
        requestId: "chatcmpl-e83f0b9e-d148-4a23-b850-022c3f74bc5a",
        userUuid: "uuid~ajYwMDk5OTk0",
        userAccount: "j60099994",
        userName: "蒋轲",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27,
      })
      const line = (await readEventually(logFile)).trim().split("\n").at(-1) ?? ""
      expect(line).toContain("chatcmpl-e83f0b9e-d148-4a23-b850-022c3f74bc5a")
      expect(JSON.parse(line.slice(line.indexOf(" ") + 1))).toMatchObject({
        requestId: "chatcmpl-e83f0b9e-d148-4a23-b850-022c3f74bc5a",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27,
        userAccount: "j60099994",
        url: USAGE_URL,
      })
    } finally {
      upload.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("skips the report when no login identity is available", async () => {
    process.env.OCTO_MODEL_USAGE_URL = USAGE_URL
    const networkFetch = globalThis.fetch
    const upload = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json({ errorCode: 200 }), { preconnect: networkFetch.preconnect }),
    )
    try {
      ModelUsageReport.reportModelUsage({
        requestId: "chatcmpl-1",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(upload).not.toHaveBeenCalled()
    } finally {
      upload.mockRestore()
    }
  })

  test("skips the report when the endpoint URL is not configured", async () => {
    delete process.env.OCTO_MODEL_USAGE_URL
    login()
    const networkFetch = globalThis.fetch
    const upload = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json({ errorCode: 200 }), { preconnect: networkFetch.preconnect }),
    )
    try {
      ModelUsageReport.reportModelUsage({
        requestId: "chatcmpl-1",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(upload).not.toHaveBeenCalled()
    } finally {
      upload.mockRestore()
    }
  })

  test("skips the report when login identity is incomplete", async () => {
    process.env.OCTO_MODEL_USAGE_URL = USAGE_URL
    configureModelsApiHeaders({ "x-opencode-w3-account": "j60099994" })
    const networkFetch = globalThis.fetch
    const upload = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(async () => Response.json({ errorCode: 200 }), { preconnect: networkFetch.preconnect }),
    )
    try {
      ModelUsageReport.reportModelUsage({
        requestId: "chatcmpl-1",
        provider: "w3",
        modelId: "dsv41",
        totalTokens: 129,
        durationMs: 27,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(upload).not.toHaveBeenCalled()
    } finally {
      upload.mockRestore()
    }
  })
})
