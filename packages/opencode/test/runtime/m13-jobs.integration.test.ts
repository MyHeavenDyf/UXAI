import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 A27/A28: two real background bash jobs, retained output, and killing one
 * job without touching the other. The UI panel is covered separately.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM13 = DSH_BIN ? describe : describe.skip

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; marker: string }

const requests: string[] = []

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function textOf(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" || value.type === undefined ? String(value.text ?? "") : ""
    })
    .join("\n")
}

function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
    }
  }
  const marker = messages
    .filter((message) => message.role === "user")
    .map((message) => /\[\[M13J:([a-z0-9-]+)\]\]/.exec(textOf(message))?.[1])
    .filter((value): value is string => value !== undefined)
    .at(-1)
  return { issued, marker: marker ?? "" }
}

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    res.write("data: [DONE]\n\n")
    res.end()
    return
  }
  sse(res, {
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
      },
    ],
  })
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  res.write("data: [DONE]\n\n")
  res.end()
}

describeM13("M13 native Jobs: two background bash jobs", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyText = chunks.length ? Buffer.concat(chunks).toString("utf8") : "{}"
      requests.push(bodyText)
      const body = asRecord(JSON.parse(bodyText))
      if (bodyText.includes("Generate the session title") || bodyText.includes("Update the session title")) {
        answer(res, null, "M13 jobs")
        return
      }
      const state = readState(body)
      if (state.marker === "seed") {
        answer(res, null, "seed done")
        return
      }
      if (state.marker === "job" && !state.issued.has("m13j_job1")) {
        answer(
          res,
          [
            {
              id: "m13j_job1",
              name: "bash",
              args: {
                description: "first background job",
                command: "for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do echo job-$i; sleep 1; done",
                run_in_background: true,
              },
            },
          ],
          "done",
        )
        return
      }
      if (state.marker === "job2" && !state.issued.has("m13j_job2")) {
        answer(
          res,
          [
            {
              id: "m13j_job2",
              name: "bash",
              args: {
                description: "second background job",
                command: "for i in 1 2 3 4 5 6 7 8 9 10; do echo second-$i; sleep 1; done",
                run_in_background: true,
              },
            },
          ],
          "done",
        )
        return
      }
      if (state.marker === "other" && !state.issued.has("m13j_other")) {
        answer(
          res,
          [
            {
              id: "m13j_other",
              name: "bash",
              args: {
                description: "other session background job",
                command: "for i in 1 2 3 4 5 6 7 8 9 10; do echo other-$i; sleep 1; done",
                run_in_background: true,
              },
            },
          ],
          "done",
        )
        return
      }
      answer(res, null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const port = (stub.address() as { port: number }).port

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m13-jobs-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-m13": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M13",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m13-key" },
            models: { "m13-model": { name: "M13 Model" } },
          },
        },
      }),
    )
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m13"
    process.env.OPENCODE_RUNTIME_MODEL = "m13-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 240_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("output is retained per job and killing one leaves the other running", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeJobs,
      readRuntimeJob,
      killRuntimeJob,
      waitRuntimeJob,
    } = await import("../../src/runtime/session-view")

    await getRuntime()
    const root = await createRuntimeSession({ directory: workspace, title: "m13 jobs" })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13J:seed]] warm up" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13J:job]] start one" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await promptRuntimeSession(root.id, [{ type: "text", text: "[[M13J:job2]] start two" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })

    let jobs: Array<Record<string, unknown>> = []
    for (let attempt = 0; attempt < 80; attempt++) {
      jobs = (await getRuntimeJobs(root.id))?.jobs ?? []
      if (jobs.length >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(jobs.length).toBeGreaterThanOrEqual(2)

    const outputFor = async (jobId: string) => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const read = await readRuntimeJob(root.id, jobId, 0)
        const raw = read?.read?.text
        const text = typeof raw === "string" ? raw : ""
        if (text.includes("job-") || text.includes("second-")) return text
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return ""
    }

    const outputs = await Promise.all(jobs.map((job) => outputFor(String(job.id))))
    const first = outputs.find((text) => text.includes("job-1"))
    const second = outputs.find((text) => text.includes("second-1"))
    expect(first).toBeDefined()
    expect(second).toBeDefined()

    const firstJob = jobs[outputs.findIndex((text) => text.includes("job-1"))]
    const secondJob = jobs[outputs.findIndex((text) => text.includes("second-1"))]
    expect(firstJob).toBeDefined()
    expect(secondJob).toBeDefined()

    await killRuntimeJob(root.id, String(firstJob!.id))
    await waitRuntimeJob(root.id, String(firstJob!.id), 10_000)
    // Repeating the stop on a finished job is a no-op, and an unknown id is
    // refused without touching any other job (A28).
    const repeat = await killRuntimeJob(root.id, String(firstJob!.id))
    expect(repeat?.outcome).toBe("already-finished")
    const missing = await killRuntimeJob(root.id, "job-missing-a28").catch((error) => error)
    expect((missing as { code?: string }).code).toBe("JOB_NOT_FOUND")

    // A job owned by another session is not killable through this session.
    const otherRoot = await createRuntimeSession({ directory: workspace, title: "m13 jobs other" })
    await promptRuntimeSession(otherRoot.id, [{ type: "text", text: "[[M13J:seed]] warm up other" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    await promptRuntimeSession(otherRoot.id, [{ type: "text", text: "[[M13J:other]] start other" }], {
      route: { provider: "octo-m13", model: "m13-model" },
    })
    let otherJob: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 80; attempt++) {
      const jobs = (await getRuntimeJobs(otherRoot.id))?.jobs ?? []
      otherJob = jobs.find((job) => String(job.status) === "running") ?? jobs[0]
      if (otherJob !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(otherJob).toBeDefined()
    const foreign = await killRuntimeJob(root.id, String(otherJob!.id)).catch((error) => error)
    expect((foreign as { code?: string }).code).toBe("JOB_FOREIGN_SESSION")

    const after = (await getRuntimeJobs(root.id))?.jobs ?? []
    expect(after.find((job) => String(job.id) === String(firstJob!.id))?.status).toBe("killed")
    expect(after.find((job) => String(job.id) === String(secondJob!.id))?.status).toBe("running")
    const otherAfter = (await getRuntimeJobs(otherRoot.id))?.jobs ?? []
    expect(otherAfter.find((job) => String(job.id) === String(otherJob!.id))?.status).toBe("running")

    await killRuntimeJob(root.id, String(secondJob!.id))
    await waitRuntimeJob(root.id, String(secondJob!.id), 10_000)
    await killRuntimeJob(otherRoot.id, String(otherJob!.id))
    await waitRuntimeJob(otherRoot.id, String(otherJob!.id), 10_000)
  }, 600_000)
})
