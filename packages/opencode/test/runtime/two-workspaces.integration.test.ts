import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeTwo = DSH_BIN ? describe : describe.skip

/**
 * Two real workspaces must own two DSH runtimes, and every session operation
 * must stay inside its workspace (sixth review P1-05).
 */
describeTwo("two workspaces stay isolated on the real DSH runtime", () => {
  let stub: Server
  let stubPort = 0
  let upload: Server
  const uploads: Array<{ description: string; zip: Buffer }> = []
  let root: string
  let workspaceA: string
  let workspaceB: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      for await (const _ of req) void _
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "workspace OK" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    stubPort = (stub.address() as { port: number }).port

    // Share upload stub: capture the multipart zip for each workspace.
    upload = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const raw = Buffer.concat(chunks)
      const text = raw.toString("latin1")
      const description = /name="description"\r\n\r\n([^\r\n]*)/.exec(text)?.[1] ?? ""
      const start = raw.indexOf(Buffer.from("PK\x03\x04", "latin1"))
      const end = raw.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"))
      uploads.push({
        description,
        zip: start >= 0 && end >= start ? raw.subarray(start, end + 22) : Buffer.alloc(0),
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ success: true, content: { uniqueId: `share-${uploads.length}` } }))
    })
    await new Promise<void>((resolve) => upload.listen(0, "127.0.0.1", () => resolve()))
    const uploadPort = (upload.address() as { port: number }).port

    root = await mkdtemp(path.join(os.tmpdir(), "octo-two-workspaces-"))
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

    workspaceA = path.join(root, "ws-a")
    workspaceB = path.join(root, "ws-b")
    for (const workspace of [workspaceA, workspaceB]) {
      await mkdir(workspace, { recursive: true })
      await writeFile(
        path.join(workspace, "opencode.json"),
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          provider: {
            "octo-two": {
              npm: "@ai-sdk/openai-compatible",
              name: "Octo Two",
              options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "two-key" },
              models: { "two-model": { name: "Two Model" } },
            },
          },
        }),
      )
    }
    process.chdir(workspaceA)

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-two"
    process.env.OPENCODE_RUNTIME_MODEL = "two-model"
    process.env.OCTO_SHARE_API_URL = `http://127.0.0.1:${uploadPort}/upload`
    process.env.OCTO_SHARE_PAGE_URL = "https://share.test/s"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
    await new Promise<void>((resolve) => upload.close(() => resolve()))
  })

  test("list, info, rename, export and share never cross workspaces", async () => {
    const { getRuntime, runningWorkspaces } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      listRuntimeSessionInfos,
      getRuntimeSessionInfo,
      renameRuntimeSession,
    } = await import("../../src/runtime/session-view")
    const { exportRuntimeSession, shareRuntimeSession } = await import("../../src/runtime/portable")
    const { importPortableSession } = await import("../../src/session/portable")
    const { Session } = await import("../../src/session/session")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect } = await import("effect")
    const JSZip = (await import("jszip")).default
    const fs = await import("node:fs/promises")

    const runtimeA = await getRuntime(workspaceA)
    const runtimeB = await getRuntime(workspaceB)
    expect(runtimeA.pid).toBeNumber()
    expect(runtimeB.pid).toBeNumber()
    expect(runtimeA.pid).not.toBe(runtimeB.pid)
    expect(runningWorkspaces().length).toBeGreaterThanOrEqual(2)

    const sessionA = await createRuntimeSession({
      directory: workspaceA,
      title: "workspace A",
      agent: "octo_make",
    })
    const sessionB = await createRuntimeSession({
      directory: workspaceB,
      title: "workspace B",
      agent: "octo_make",
    })
    await promptRuntimeSession(sessionA.id, [{ type: "text", text: "workspace A probe" }])
    await promptRuntimeSession(sessionB.id, [{ type: "text", text: "workspace B probe" }])

    // List: each directory only sees its own session.
    const listA = await listRuntimeSessionInfos({ directory: workspaceA })
    const listB = await listRuntimeSessionInfos({ directory: workspaceB })
    const idsA = listA.map((info) => String(info.id))
    const idsB = listB.map((info) => String(info.id))
    expect(idsA).toContain(sessionA.id)
    expect(idsA).not.toContain(sessionB.id)
    expect(idsB).toContain(sessionB.id)
    expect(idsB).not.toContain(sessionA.id)

    // Info uses the mapping's own directory.
    expect((await getRuntimeSessionInfo(sessionA.id))?.directory).toBe(workspaceA)
    expect((await getRuntimeSessionInfo(sessionB.id))?.directory).toBe(workspaceB)

    // Rename only touches A (B keeps whatever title it had).
    const beforeB = (await getRuntimeSessionInfo(sessionB.id))?.title
    await renameRuntimeSession(sessionA.id, "A renamed")
    expect((await getRuntimeSessionInfo(sessionA.id))?.title).toBe("A renamed")
    expect((await getRuntimeSessionInfo(sessionB.id))?.title).toBe(beforeB)

    // Export A and import elsewhere: the bundle carries A's text only.
    const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), "octo-two-export-"))
    const exportPath = path.join(exportDir, "a.zip")
    const exported = (await exportRuntimeSession(sessionA.id, exportPath)) as { sessions?: number } | undefined
    expect(exported?.sessions).toBe(1)

    const importTarget = await fs.mkdtemp(path.join(os.tmpdir(), "octo-two-import-"))
    const imported = await WithInstance.provide({
      directory: importTarget,
      fn: () => AppRuntime.runPromise(importPortableSession(exportPath)),
    })
    const rows = await WithInstance.provide({
      directory: importTarget,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            return yield* sessions.messages({ sessionID: imported.sessionID })
          }),
        ),
    })
    const importedText = JSON.stringify(rows)
    expect(importedText).toContain("workspace A probe")
    expect(importedText).not.toContain("workspace B probe")

    // Share A and B: each uploaded bundle carries its own workspace only.
    const uploadA = await shareRuntimeSession(sessionA.id, {})
    const uploadB = await shareRuntimeSession(sessionB.id, {})
    expect(uploadA?.uniqueId).toBe("share-1")
    expect(uploadB?.uniqueId).toBe("share-2")
    expect(uploads).toHaveLength(2)
    const readAll = async (zipBytes: Buffer) => {
      const zip = await JSZip.loadAsync(zipBytes)
      const entries = Object.values(zip.files).filter((entry) => entry.name.endsWith(".json"))
      const texts = await Promise.all(entries.map((entry) => entry.async("string")))
      return texts.join("\n")
    }
    const bundleA = await readAll(uploads[0]!.zip)
    const bundleB = await readAll(uploads[1]!.zip)
    expect(uploads[0]!.description).toContain("A renamed")
    // Share descriptions are the first 10 chars of the title.
    expect(uploads[1]!.description).toContain("workspace")
    expect(bundleA).toContain("workspace A probe")
    expect(bundleA).not.toContain("workspace B probe")
    expect(bundleB).toContain("workspace B probe")
    expect(bundleB).not.toContain("workspace A probe")
  }, 300_000)
})
