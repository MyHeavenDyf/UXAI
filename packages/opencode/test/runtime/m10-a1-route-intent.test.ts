import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10-A-1 / AT-03: the model the user selects is the model the turn really runs
 * on, or the switch is queued and visible — never silently dropped.
 *
 * Two sessions share one model M. Only A switches to N:
 *  - while A is busy the switch must not be lost (it is queued and reported);
 *  - a prompt without an explicit route must run on the session's route and
 *    declare it, not fall back to the workspace default;
 *  - after a restart A must still run on N and B on M.
 *
 * What is asserted is the **actual provider request** the stub upstream
 * received, not the route table.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeA1 = DSH_BIN ? describe : describe.skip

describeA1("M10-A-1 model switch intent vs. the route that really runs", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }
  /** Every request the upstream provider really received. */
  const requests: Array<{ model: string; body: string }> = []
  /** The two sessions of the first case, reused by the restart case. */
  let sessionA: string | undefined
  let sessionB: string | undefined

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : ""
      let model = ""
      try {
        model = String((JSON.parse(body) as { model?: unknown }).model ?? "")
      } catch {
        model = ""
      }
      requests.push({ model, body })
      const slow = body.includes("A-SLOW")
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      if (slow) {
        for (let index = 0; index < 150; index++) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: `piece-${index} ` } }] })
        }
      } else {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-a1-"))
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
          "octo-a1": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo A1",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "a1-key" },
            models: { "m-shared": { name: "M Shared" }, "m-next": { name: "M Next" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-a1"
    process.env.OPENCODE_RUNTIME_MODEL = "m-shared"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  const waitFor = async (check: () => Promise<boolean>, timeoutMs = 60_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await check()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }

  const running = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const state = await runtime.control.state(dshSessionID).catch(() => undefined)
    return state?.running === true
  }

  /** The models the upstream really received for prompts containing `needle`. */
  const modelsFor = (needle: string) =>
    requests
      .filter(
        (request) =>
          request.body.includes(needle) &&
          !request.body.includes("Generate the session title") &&
          !request.body.includes("Update the session title"),
      )
      .map((request) => request.model)

  test("a switch requested while the session is busy is queued, never dropped", async () => {
    const { runtimeForPrompt, queuedPromptRoute } = await import("../../src/runtime/service")
    const { createRuntimeSession, submitRuntimePromptAsync, promptRuntimeSession, getRuntimeQueuedRoute } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const a = await createRuntimeSession({ directory: workspace, title: "a1 a" })
    const b = await createRuntimeSession({ directory: workspace, title: "a1 b" })
    sessionA = a.id
    sessionB = b.id
    const mappingA = RuntimeSessionMap.byOctoSession(a.id)!
    const mappingB = RuntimeSessionMap.byOctoSession(b.id)!

    // Both sessions start on the shared model M.
    await promptRuntimeSession(a.id, [{ type: "text", text: "A-FIRST" }], {
      route: { provider: "octo-a1", model: "m-shared" },
    })
    await promptRuntimeSession(b.id, [{ type: "text", text: "B-FIRST" }], {
      route: { provider: "octo-a1", model: "m-shared" },
    })
    expect(modelsFor("A-FIRST")).toEqual(["m-shared"])
    expect(modelsFor("B-FIRST")).toEqual(["m-shared"])

    // A is busy; the user switches it to N.
    expect(await submitRuntimePromptAsync(a.id, [{ type: "text", text: "A-SLOW busy turn" }])).toBe(true)
    expect(await waitFor(() => running(mappingA.dshSessionID))).toBe(true)

    const busy = await runtimeForPrompt(mappingA.dshSessionID, workspace, { provider: "octo-a1", model: "m-next" })
    // The running turn is not interrupted…
    expect(busy.model).toBe("m-shared")
    // …and the switch is neither dropped nor silent.
    expect(queuedPromptRoute(mappingA.dshSessionID)).toEqual({ provider: "octo-a1", model: "m-next" })
    // The product reads the same queue back through the mapped product id.
    expect(getRuntimeQueuedRoute(a.id)).toEqual({ queued: { provider: "octo-a1", model: "m-next" } })

    expect(await waitFor(async () => !(await running(mappingA.dshSessionID)))).toBe(true)
    // The turn that was already running really ran on M.
    expect(modelsFor("A-SLOW busy turn")).toEqual(["m-shared"])

    // The next prompt of A carries no route: the queued switch is applied.
    await promptRuntimeSession(a.id, [{ type: "text", text: "A-AFTER-SWITCH" }])
    expect(modelsFor("A-AFTER-SWITCH")).toEqual(["m-next"])
    expect(queuedPromptRoute(mappingA.dshSessionID)).toBeUndefined()
    expect(getRuntimeQueuedRoute(a.id)).toEqual({ queued: null })
    expect(RuntimeSessionMap.get(mappingA.dshSessionID)?.model).toBe("m-next")

    // B never asked for anything else and keeps running on M.
    await promptRuntimeSession(b.id, [{ type: "text", text: "B-AFTER-SWITCH" }])
    expect(modelsFor("B-AFTER-SWITCH")).toEqual(["m-shared"])
    expect(RuntimeSessionMap.get(mappingB.dshSessionID)?.model).toBe("m-shared")
  }, 600_000)

  test("a prompt without an explicit route declares the model it runs on", async () => {
    const { promptRuntimeSession, createRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const c = await createRuntimeSession({ directory: workspace, title: "a1 declare" })
    const mapping = RuntimeSessionMap.byOctoSession(c.id)!

    // No route at all: the workspace default is used, and what really ran is
    // recorded — the request the provider received is the proof.
    await promptRuntimeSession(c.id, [{ type: "text", text: "C-NO-ROUTE" }])
    expect(modelsFor("C-NO-ROUTE")).toEqual(["m-shared"])
    expect(RuntimeSessionMap.get(mapping.dshSessionID)?.model).toBe("m-shared")
  }, 300_000)

  test("after a restart each session still runs on the model it really used", async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    const { promptRuntimeSession } = await import("../../src/runtime/session-view")

    expect(sessionA).toBeString()
    expect(sessionB).toBeString()

    await stopRuntime()

    // No route is passed: the recorded route has to be rebuilt, not replaced by
    // the workspace default (which is M).
    await promptRuntimeSession(sessionA!, [{ type: "text", text: "A-RESTART" }])
    await promptRuntimeSession(sessionB!, [{ type: "text", text: "B-RESTART" }])
    expect(modelsFor("A-RESTART")).toEqual(["m-next"])
    expect(modelsFor("B-RESTART")).toEqual(["m-shared"])
  }, 600_000)
  test("the product path queues a busy switch instead of issuing select-model", async () => {
    const { createRuntimeSession, submitRuntimePromptAsync, promptRuntimeSession, selectRuntimeModel } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { runtimeForSession, queuedPromptRoute } = await import("../../src/runtime/service")

    const s = await createRuntimeSession({ directory: workspace, title: "a1 product path" })
    const mapping = RuntimeSessionMap.byOctoSession(s.id)!
    await promptRuntimeSession(s.id, [{ type: "text", text: "P-FIRST" }], {
      route: { provider: "octo-a1", model: "m-shared" },
    })
    expect(modelsFor("P-FIRST")).toEqual(["m-shared"])

    expect(await submitRuntimePromptAsync(s.id, [{ type: "text", text: "P-SLOW busy turn" }])).toBe(true)
    expect(await waitFor(() => running(mapping.dshSessionID))).toBe(true)

    // The product path (`selectRuntimeModel`) must not move the running session
    // to the new model behind the queue's back.
    const runtime = await runtimeForSession(mapping.dshSessionID, workspace)
    const issued: string[] = []
    const original = runtime.control.sessionSelectModel.bind(runtime.control)
    runtime.control.sessionSelectModel = (async (input: { provider: string; model: string }) => {
      issued.push(`${input.provider}/${input.model}`)
      return original(input as never)
    }) as never

    await selectRuntimeModel(s.id, { model: { providerID: "octo-a1", modelID: "m-next" } })

    expect(issued).toEqual([])
    expect(queuedPromptRoute(mapping.dshSessionID)).toEqual({ provider: "octo-a1", model: "m-next" })

    // The turn that was already running really ran on M (asserted once the
    // provider has answered it: the request is only observable after it is sent).
    expect(await waitFor(async () => !(await running(mapping.dshSessionID)))).toBe(true)
    expect(modelsFor("P-SLOW busy turn")).toEqual(["m-shared"])

    await promptRuntimeSession(s.id, [{ type: "text", text: "P-AFTER-SWITCH" }])
    expect(modelsFor("P-AFTER-SWITCH")).toEqual(["m-next"])
  }, 600_000)
})
