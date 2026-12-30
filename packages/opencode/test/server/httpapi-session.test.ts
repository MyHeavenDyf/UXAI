import { afterEach, describe, expect } from "bun:test"
import { NodeHttpServer } from "@effect/platform-node"
import Http from "node:http"
import JSZip from "jszip"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { Flag } from "@opencode-ai/core/flag/flag"
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"
import { PermissionID } from "../../src/permission/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { WithInstance } from "../../src/project/with-instance"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { Project } from "../../src/project/project"
import { Server } from "../../src/server/server"
import { SessionPaths } from "../../src/server/routes/instance/httpapi/groups/session"
import { Session } from "@/session/session"
import { MessageID, PartID, SessionID, type SessionID as SessionIDType } from "../../src/session/schema"
import { MessageV2 } from "../../src/session/message-v2"
import { Database } from "@/storage/db"
import { SessionMessageTable, SessionTable } from "@/session/session.sql"
import { SessionMessage } from "../../src/v2/session-message"
import { Modelv2 } from "../../src/v2/model"
import { runtimeEnabled } from "@/runtime/service"
import { RuntimeSessionMap } from "@/runtime/session-map"
import * as DateTime from "effect/DateTime"
import * as Log from "@opencode-ai/core/util/log"
import { eq } from "drizzle-orm"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"

void Log.init({ print: false })

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI
const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES
/**
 * The DSH lifecycle route lists sessions, which resolves the configured model.
 * A test provider keeps that resolution deterministic without an LLM call.
 */
const testProviderConfig = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: { apiKey: "test-key", baseURL: "http://127.0.0.1:1/v1" },
    },
  },
}
const workspaceLayer = Workspace.defaultLayer.pipe(
  Layer.provide(InstanceStore.defaultLayer),
  Layer.provide(InstanceBootstrap.defaultLayer),
)

function app(experimental = true) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = experimental
  return experimental ? Server.Default().app : Server.Legacy().app
}

function runSession<A, E>(fx: Effect.Effect<A, E, Session.Service>) {
  return Effect.runPromise(fx.pipe(Effect.provide(Session.defaultLayer)))
}

function pathFor(path: string, params: Record<string, string>) {
  return Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)
}

function createSession(directory: string, input?: Session.CreateInput) {
  return Effect.promise(
    async () =>
      await WithInstance.provide({
        directory,
        fn: () => runSession(Session.Service.use((svc) => svc.create(input))),
      }),
  )
}

function createTextMessage(directory: string, sessionID: SessionIDType, text: string) {
  return Effect.promise(
    async () =>
      await WithInstance.provide({
        directory,
        fn: () =>
          runSession(
            Effect.gen(function* () {
              const svc = yield* Session.Service
              const info = yield* svc.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agent: "build",
                model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
                time: { created: Date.now() },
              })
              const part = yield* svc.updatePart({
                id: PartID.ascending(),
                sessionID,
                messageID: info.id,
                type: "text",
                text,
              })
              return { info, part }
            }),
          ),
      }),
  )
}

const localAdapter = (directory: string): WorkspaceAdapter => ({
  name: "Local Test",
  description: "Create a local test workspace",
  configure: (info) => ({ ...info, name: "local-test", directory }),
  create: async () => {
    await mkdir(directory, { recursive: true })
  },
  async remove() {},
  target: () => ({ type: "local" as const, directory }),
})

const createLocalWorkspace = (input: { projectID: Project.Info["id"]; type: string; directory: string }) =>
  Effect.gen(function* () {
    registerAdapter(input.projectID, input.type, localAdapter(input.directory))
    return yield* Workspace.Service.use((svc) =>
      svc.create({
        type: input.type,
        branch: null,
        extra: null,
        projectID: input.projectID,
      }),
    ).pipe(Effect.provide(workspaceLayer))
  })

function request(path: string, init?: RequestInit) {
  return Effect.promise(async () => app().request(path, init))
}

function requestWithBackend(experimental: boolean, path: string, init?: RequestInit) {
  return Effect.promise(async () => app(experimental).request(path, init))
}

function json<T>(response: Response) {
  return Effect.promise(async () => {
    if (response.status !== 200) throw new Error(await response.text())
    return (await response.json()) as T
  })
}

function responseJson(response: Response) {
  return Effect.promise(() => response.json())
}

function requestJson<T>(path: string, init?: RequestInit) {
  return request(path, init).pipe(Effect.flatMap(json<T>))
}

function withTmp<A, E, R>(
  options: Parameters<typeof tmpdir>[0],
  fn: (tmp: Awaited<ReturnType<typeof tmpdir>>) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap(fn))
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

describe("session HttpApi", () => {
  it.live(
    "returns path validation details as 400 but preserves I/O failures as 500 through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const session = yield* createSession(tmp.path, { title: "Invalid archive" })
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".octo", session.id, "outputs", "page.html"), "page"))
        const output = path.join(tmp.path, ".exports", "invalid.zip")
        const exported = yield* requestWithBackend(true, pathFor(SessionPaths.portableExport, { sessionID: session.id }), {
        method: "POST", headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
        body: JSON.stringify({ path: output }),
      })
        expect(exported.status).toBe(200)
        yield* Effect.promise(async () => {
          const zip = await JSZip.loadAsync(await Bun.file(output).arrayBuffer())
          const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
          manifest.files[0].path = "../escape.html"
          zip.file("manifest.json", JSON.stringify(manifest))
          await Bun.write(output, await zip.generateAsync({ type: "uint8array" }))
        })
        for (const experimental of [true, false]) {
          const invalid = yield* requestWithBackend(experimental, SessionPaths.portableImport, {
            method: "POST",
            headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
            body: JSON.stringify({ path: output }),
          })
          expect(invalid.status).toBe(400)
          expect(yield* Effect.promise(() => invalid.text())).toContain("files[0]")
          const missing = yield* requestWithBackend(experimental, SessionPaths.portableImport, {
            method: "POST",
            headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
            body: JSON.stringify({ path: path.join(tmp.path, "missing.zip") }),
          })
          expect(missing.status).toBe(500)
        }
      }),
    ),
  )
  it.live("restores shared archives into private file lists through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      const session = yield* createSession(tmp.path, { title: "Shared to private" })
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "index.html"), '<link href="assets/theme.css">'))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "assets", "theme.css"), "body {}"))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".octo", session.id, "uploads", "brief.txt"), "attachment"))
      const output = path.join(tmp.path, ".exports", "shared.zip")
      const exported = yield* requestWithBackend(true, pathFor(SessionPaths.portableExport, { sessionID: session.id }), {
        method: "POST", headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
        body: JSON.stringify({ path: output, scope: "project" }),
      })
      expect(exported.status).toBe(200)
      for (const experimental of [true, false]) {
        const directory = path.join(tmp.path, ".imports", `private-${experimental}`)
        yield* Effect.promise(() => mkdir(directory, { recursive: true }))
        const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
        const response = yield* requestWithBackend(experimental, SessionPaths.portableImport, {
          method: "POST", headers, body: JSON.stringify({ path: output, scope: "session" }),
        })
        expect(response.status).toBe(200)
        const imported = Schema.decodeUnknownSync(Schema.Struct({ sessionID: SessionID }))(yield* json(response))
        for (const category of ["generated", "uploaded"]) {
          const listed = yield* requestWithBackend(experimental, `/artifact/list?sessionId=${imported.sessionID}&category=${category}&recursive=true`, { headers })
          expect(listed.status).toBe(200)
          const body = Schema.decodeUnknownSync(Schema.Struct({ files: Schema.Array(Schema.Struct({ name: Schema.String })) }))(yield* json(listed))
          expect(body.files.map((file) => file.name)).toEqual(expect.arrayContaining(category === "generated" ? ["index.html", "theme.css"] : ["brief.txt"]))
        }
        expect(yield* Effect.promise(() => Bun.file(path.join(directory, "index.html")).exists())).toBe(false)
      }
    })),
  )

  it.live("exposes imported uploads in the shared file list only for project scope through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      const session = yield* createSession(tmp.path, { title: "Uploaded file" })
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".octo", session.id, "uploads", "brief.txt"), "uploaded attachment"))
      const output = path.join(tmp.path, ".exports", "session.zip")
      const exported = yield* requestWithBackend(true, pathFor(SessionPaths.portableExport, { sessionID: session.id }), {
        method: "POST", headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
        body: JSON.stringify({ path: output }),
      })
      expect(exported.status).toBe(200)
      for (const experimental of [true, false]) {
        for (const scope of [undefined, "project"]) {
          const directory = path.join(tmp.path, ".imports", `${experimental}-${scope ?? "session"}`)
          yield* Effect.promise(() => mkdir(directory, { recursive: true }))
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          const response = yield* requestWithBackend(experimental, SessionPaths.portableImport, {
            method: "POST", headers, body: JSON.stringify({ path: output, scope }),
          })
          expect(response.status).toBe(200)
          const imported = Schema.decodeUnknownSync(Schema.Struct({ sessionID: SessionID }))(yield* json(response))
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, ".octo", imported.sessionID, "uploads", "brief.txt")).text()))
            .toBe("uploaded attachment")
          const listed = yield* requestWithBackend(experimental, "/artifact/list?scope=project&category=generated&recursive=true", { headers })
          expect(listed.status).toBe(200)
          const body = Schema.decodeUnknownSync(Schema.Struct({ files: Schema.Array(Schema.Struct({ relativePath: Schema.String })) }))(yield* json(listed))
          expect(body.files.some((file) => file.relativePath === "brief.txt")).toBe(scope === "project")
        }
      }
    })),
  )

  it.live("returns truncated=true for project recursive lists past the depth limit through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "root.txt"), "root"))
      const deepDir = path.join(tmp.path, ...Array.from({ length: 30 }, (_, i) => `d${i}`))
      yield* Effect.promise(() => mkdir(deepDir, { recursive: true }))
      yield* Effect.promise(() => Bun.write(path.join(deepDir, "deep.txt"), "deep"))

      const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
      for (const experimental of [true, false]) {
        const listed = yield* requestWithBackend(experimental, "/artifact/list?scope=project&category=generated&recursive=true", { headers })
        expect(listed.status).toBe(200)
        const body = Schema.decodeUnknownSync(Schema.Struct({
          files: Schema.Array(Schema.Struct({ relativePath: Schema.String })),
          truncated: Schema.optional(Schema.Boolean),
        }))(yield* json(listed))
        expect(body.truncated).toBe(true)
        expect(body.files.some((file) => file.relativePath === "root.txt")).toBe(true)
        expect(body.files.some((file) => file.relativePath.endsWith("deep.txt"))).toBe(false)
      }
    })),
  )

  it.live("honors artifact.recursive_exclude config for project recursive lists through both backends",
    withTmp(
      { git: true, config: { formatter: false, lsp: false, artifact: { recursive_exclude: ["generated-tmp"] } } },
      (tmp) => Effect.gen(function* () {
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, "keep.html"), "<html></html>"))
        yield* Effect.promise(() => mkdir(path.join(tmp.path, "generated-tmp"), { recursive: true }))
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, "generated-tmp", "skip.html"), "<html></html>"))

        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        for (const experimental of [true, false]) {
          const listed = yield* requestWithBackend(experimental, "/artifact/list?scope=project&category=generated&recursive=true", { headers })
          expect(listed.status).toBe(200)
          const body = Schema.decodeUnknownSync(Schema.Struct({
            files: Schema.Array(Schema.Struct({ relativePath: Schema.String })),
          }))(yield* json(listed))
          expect(body.files.some((file) => file.relativePath === "keep.html")).toBe(true)
          expect(body.files.some((file) => file.relativePath.endsWith("skip.html"))).toBe(false)
        }
      }),
    ),
  )

  it.live("honors artifact.recursive_limit config for project recursive lists through both backends",
    withTmp(
      { git: true, config: { formatter: false, lsp: false, artifact: { recursive_limit: 2 } } },
      (tmp) => Effect.gen(function* () {
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, "a.html"), "<html></html>"))
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, "b.html"), "<html></html>"))
        yield* Effect.promise(() => Bun.write(path.join(tmp.path, "c.html"), "<html></html>"))

        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        for (const experimental of [true, false]) {
          const listed = yield* requestWithBackend(experimental, "/artifact/list?scope=project&category=generated&recursive=true", { headers })
          expect(listed.status).toBe(200)
          const body = Schema.decodeUnknownSync(Schema.Struct({
            files: Schema.Array(Schema.Struct({ relativePath: Schema.String })),
            truncated: Schema.optional(Schema.Boolean),
          }))(yield* json(listed))
          expect(body.files.length).toBe(2)
          expect(body.truncated).toBe(true)
        }
      }),
    ),
  )

  it.live("exports shared workspace files only when requested through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      const session = yield* createSession(tmp.path, { title: "Shared files" })
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "shared.html"), "<h1>shared</h1>"))
      const endpoint = pathFor(SessionPaths.portableExport, { sessionID: session.id })
      for (const experimental of [true, false]) {
        for (const scope of [undefined, "project"]) {
          const output = path.join(tmp.path, ".exports", `${experimental}-${scope ?? "session"}.zip`)
          const response = yield* requestWithBackend(experimental, endpoint, {
            method: "POST", headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
            body: JSON.stringify({ path: output, scope }),
          })
          expect(yield* json(response)).toEqual({ output, sessions: 1, files: scope ? 2 : 0 })
          const zip = yield* Effect.promise(async () => JSZip.loadAsync(await Bun.file(output).arrayBuffer()))
          const manifest = yield* Effect.promise(async () => JSON.parse(await zip.file("manifest.json")!.async("string")))
          expect(manifest.files.map((file: { scope: string; path: string }) => ({ scope: file.scope, path: file.path })))
            .toEqual(scope ? [{ scope: "project", path: "opencode.json" }, { scope: "project", path: "shared.html" }] : [])
        }
      }
    })),
  )

  it.live("does not export Design files when Insight clients request project scope through either backend",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      const session = yield* createSession(tmp.path, { title: "Insight only", agent: "octo_insight" })
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".octo", session.id, "outputs/report.md"), "![图](../../../used.png)"))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "used.png"), "referenced image"))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "design.html"), "unrelated Design page"))
      const endpoint = pathFor(SessionPaths.portableExport, { sessionID: session.id })
      for (const experimental of [true, false]) {
        for (const scope of [undefined, "project"]) {
          const output = path.join(tmp.path, ".exports", `insight-${experimental}-${scope ?? "session"}.zip`)
          const response = yield* requestWithBackend(experimental, endpoint, {
            method: "POST", headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
            body: JSON.stringify({ path: output, scope }),
          })
          expect(response.status).toBe(200)
          const zip = yield* Effect.promise(async () => JSZip.loadAsync(await Bun.file(output).arrayBuffer()))
          const manifest = yield* Effect.promise(async () => JSON.parse(await zip.file("manifest.json")!.async("string")))
          expect(manifest.files.map((file: { scope: string; path: string }) => `${file.scope}:${file.path}`).sort())
            .toEqual(["project:used.png", "session:outputs/report.md"])
        }
      }
    })),
  )

  it.live("serves bounded share previews with matching pagination and errors through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) => Effect.gen(function* () {
      const session = yield* createSession(tmp.path, { title: "Share preview" })
      const first = yield* createTextMessage(tmp.path, session.id, "第一条")
      const second = yield* createTextMessage(tmp.path, session.id, "第二条")
      const path = pathFor(SessionPaths.sharePreview, { sessionID: session.id })
      const before = MessageV2.cursor.encode({ id: second.info.id, time: second.info.time.created })
      for (const experimental of [true, false]) {
        const response = yield* requestWithBackend(experimental, `${path}?limit=1`, { headers: { "x-opencode-directory": tmp.path } })
        expect(yield* json(response)).toEqual({
          messages: [{ id: second.info.id, role: "user", text: "第二条", truncated: false, files: [] }], before, running: false,
        })
        const older = yield* requestWithBackend(experimental, `${path}?limit=1&before=${encodeURIComponent(before)}`, { headers: { "x-opencode-directory": tmp.path } })
        expect(yield* json(older)).toEqual({ messages: [{ id: first.info.id, role: "user", text: "第一条", truncated: false, files: [] }], running: false })
        for (const query of ["limit=0", "limit=21", "limit=1.5", "before=bad-cursor"]) {
          const invalid = yield* requestWithBackend(experimental, `${path}?${query}`, { headers: { "x-opencode-directory": tmp.path } })
          expect(invalid.status).toBe(400)
        }
        const missing = yield* requestWithBackend(experimental, pathFor(SessionPaths.sharePreview, { sessionID: "ses_missing" }), { headers: { "x-opencode-directory": tmp.path } })
        expect(missing.status).toBe(404)
      }
    })),
  )

  it.live(
    "forwards current share credentials through both backends",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const previousUpload = process.env.OCTO_SHARE_API_URL
        const previousPage = process.env.OCTO_SHARE_PAGE_URL
        yield* Effect.addFinalizer(() => Effect.sync(() => {
          if (previousUpload === undefined) delete process.env.OCTO_SHARE_API_URL
          else process.env.OCTO_SHARE_API_URL = previousUpload
          if (previousPage === undefined) delete process.env.OCTO_SHARE_PAGE_URL
          else process.env.OCTO_SHARE_PAGE_URL = previousPage
        }))
        const received: { token: string; cookie: string | undefined }[] = []
        const context = yield* Layer.build(NodeHttpServer.layer(Http.createServer, { host: "127.0.0.1", port: 0 }))
        const upstream = Context.get(context, HttpServer.HttpServer)
        yield* upstream.serve(HttpServerRequest.HttpServerRequest.use((request) => Effect.sync(() => {
          expect(request.headers["x-auth-token"]).toBeUndefined()
          expect(request.headers.authorization).toBeUndefined()
          expect(request.headers["x-opencode-share-cookie"]).toBeUndefined()
          if (!request.headers.uiplustoken) {
            expect(request.headers.cookie).toBeUndefined()
            return HttpServerResponse.jsonUnsafe({ success: false, errorMessage: "unLogin", content: {} })
          }
          received.push({ token: request.headers.uiplustoken, cookie: request.headers.cookie })
          return HttpServerResponse.jsonUnsafe({ success: true, content: { uniqueId: "AuthenticatedShare" } })
        })))
        process.env.OCTO_SHARE_API_URL = `${HttpServer.formatAddress(upstream.address)}/upload`
        process.env.OCTO_SHARE_PAGE_URL = "https://share.example/session"
        const session = yield* createSession(tmp.path, { title: "Authenticated share" })
        const path = pathFor(SessionPaths.portableShare, { sessionID: session.id })
        for (const experimental of [true, false]) {
          const response = yield* requestWithBackend(experimental, path, {
            method: "POST",
            headers: {
              "x-opencode-directory": tmp.path,
              uiplustoken: `token-${experimental}`,
              "X-OpenCode-Share-Cookie": `sessionID=session-${experimental}`,
              "X-Auth-Token": "not-forwarded",
              Cookie: "not-forwarded",
            },
          })
          expect(yield* json(response)).toEqual({ uniqueId: "AuthenticatedShare", url: "https://share.example/session?uniqueId=AuthenticatedShare" })
          const unLogin = yield* requestWithBackend(experimental, path, { method: "POST", headers: { "x-opencode-directory": tmp.path } })
          expect(unLogin.status).toBe(400)
          expect(yield* responseJson(unLogin)).toEqual({ message: "登录已失效或未登录，请重新登录后分享（unLogin）" })
        }
        expect(received).toEqual([
          { token: "token-true", cookie: "sessionID=session-true" },
          { token: "token-false", cookie: "sessionID=session-false" },
        ])
      }),
    ),
  )

  it.live(
    "returns declared not found errors for read routes",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path }
        const missingSession = SessionID.descending()
        const missingSessionBody = {
          name: "NotFoundError",
          data: { message: `Session not found: ${missingSession}` },
        }

        const get = yield* request(pathFor(SessionPaths.get, { sessionID: missingSession }), { headers })
        expect(get.status).toBe(404)
        expect(yield* responseJson(get)).toEqual(missingSessionBody)

        const messages = yield* request(pathFor(SessionPaths.messages, { sessionID: missingSession }), { headers })
        expect(messages.status).toBe(404)
        expect(yield* responseJson(messages)).toEqual(missingSessionBody)

        const remove = yield* request(pathFor(SessionPaths.remove, { sessionID: missingSession }), {
          headers,
          method: "DELETE",
        })
        expect(remove.status).toBe(404)
        expect(yield* responseJson(remove)).toEqual(missingSessionBody)

        const session = yield* createSession(tmp.path, { title: "missing message" })
        const missingMessage = MessageID.ascending()
        const message = yield* request(
          pathFor(SessionPaths.message, { sessionID: session.id, messageID: missingMessage }),
          { headers },
        )
        expect(message.status).toBe(404)
        expect(yield* responseJson(message)).toEqual({
          name: "NotFoundError",
          data: { message: `Message not found: ${missingMessage}` },
        })
      }),
    ),
  )

  it.live(
    "serves read routes through Hono bridge",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path }
        const parent = yield* createSession(tmp.path, { title: "parent" })
        const child = yield* createSession(tmp.path, { title: "child", parentID: parent.id })
        const message = yield* createTextMessage(tmp.path, parent.id, "hello")
        yield* createTextMessage(tmp.path, parent.id, "world")

        const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?roots=true`, { headers })
        expect(listed.map((item) => item.id)).toContain(parent.id)
        expect(Object.hasOwn(listed[0]!, "parentID")).toBe(false)

        expect(yield* requestJson<Record<string, unknown>>(SessionPaths.status, { headers })).toEqual({})

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: parent.id }), { headers }),
        ).toMatchObject({ id: parent.id, title: "parent" })

        expect(
          (yield* requestJson<Session.Info[]>(pathFor(SessionPaths.children, { sessionID: parent.id }), {
            headers,
          })).map((item) => item.id),
        ).toEqual([child.id])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.todo, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.diff, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        const messages = yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1`, {
          headers,
        })
        const messagePage = yield* json<MessageV2.WithParts[]>(messages)
        const nextCursor = messages.headers.get("x-next-cursor")
        expect(nextCursor).toBeTruthy()
        expect(messagePage[0]?.parts[0]).toMatchObject({ type: "text" })

        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?before=${nextCursor}`, {
            headers,
          })).status,
        ).toBe(400)
        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1&before=invalid`, {
            headers,
          })).status,
        ).toBe(400)

        expect(
          yield* requestJson<MessageV2.WithParts>(
            pathFor(SessionPaths.message, { sessionID: parent.id, messageID: message.info.id }),
            { headers },
          ),
        ).toMatchObject({ info: { id: message.info.id } })

        yield* Effect.promise(() =>
          WithInstance.provide({
            directory: tmp.path,
            fn: async () => {
              const message = new SessionMessage.Assistant({
                id: SessionMessage.ID.create(),
                type: "assistant",
                agent: "build",
                model: {
                  id: Modelv2.ID.make("model"),
                  providerID: Modelv2.ProviderID.make("provider"),
                  variant: Modelv2.VariantID.make("default"),
                },
                time: { created: DateTime.makeUnsafe(1) },
                content: [],
              })
              Database.use((db) =>
                db
                  .insert(SessionMessageTable)
                  .values([
                    {
                      id: message.id,
                      session_id: parent.id,
                      type: message.type,
                      time_created: 1,
                      data: {
                        time: { created: 1 },
                        agent: message.agent,
                        model: message.model,
                        content: message.content,
                      } as NonNullable<(typeof SessionMessageTable.$inferInsert)["data"]>,
                    },
                  ])
                  .run(),
              )
            },
          }),
        )

        expect(
          (yield* requestJson<{ items: SessionMessage.Message[] }>(`/api/session/${parent.id}/message`, { headers }))
            .items,
        ).toMatchObject([{ type: "assistant" }])
      }),
    ),
  )

  it.live(
    "serves lifecycle mutation routes through Hono bridge",
    withTmp({ git: true, config: { formatter: false, lsp: false, share: "disabled", ...testProviderConfig } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }

        const createdEmpty = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
        })
        expect(createdEmpty.id).toBeTruthy()

        const created = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "created" }),
        })
        expect(created.title).toBe("created")

        const updated = yield* requestJson<Session.Info>(pathFor(SessionPaths.update, { sessionID: created.id }), {
          method: "PATCH",
          headers,
          body: JSON.stringify({ title: "updated", time: { archived: 1 } }),
        })
        expect(updated).toMatchObject({ id: created.id, title: "updated", time: { archived: 1 } })

        const forked = yield* requestJson<Session.Info>(pathFor(SessionPaths.fork, { sessionID: created.id }), {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
        expect(forked.id).not.toBe(created.id)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.abort, { sessionID: created.id }), {
            method: "POST",
            headers,
          }),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.remove, { sessionID: created.id }), {
            method: "DELETE",
            headers,
          }),
        ).toBe(true)
      }),
    ),
  )

  it.live(
    "POST /session/reorder batch-updates sort_order from ordered ids",
    withTmp({ git: true, config: { formatter: false, lsp: false, share: "disabled" } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        const s1 = yield* createSession(tmp.path, { title: "reorder-1" })
        const s2 = yield* createSession(tmp.path, { title: "reorder-2" })
        const s3 = yield* createSession(tmp.path, { title: "reorder-3" })

        const ok = yield* requestJson<boolean>(SessionPaths.reorder, {
          method: "POST",
          headers,
          body: JSON.stringify({ ids: [s3.id, s1.id, s2.id] }),
        })
        expect(ok).toBe(true)

        const r1 = yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: s1.id }), { headers })
        const r2 = yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: s2.id }), { headers })
        const r3 = yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: s3.id }), { headers })
        expect(r1.sort_order).toBe(1)
        expect(r2.sort_order).toBe(2)
        expect(r3.sort_order).toBe(0)
      }),
    ),
  )

  it.live(
    "persists selected workspace id when creating a session",
    withTmp({ git: true, config: { formatter: false, lsp: false, share: "disabled" } }, (tmp) =>
      Effect.gen(function* () {
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        const project = yield* Project.use.fromDirectory(tmp.path).pipe(Effect.provide(Project.defaultLayer))
        const workspace = yield* createLocalWorkspace({
          projectID: project.project.id,
          type: "session-create-workspace",
          directory: path.join(tmp.path, ".workspace-local"),
        })

        const created = yield* requestJson<Session.Info>(`${SessionPaths.create}?workspace=${workspace.id}`, {
          method: "POST",
          headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
          body: JSON.stringify({ title: "workspace session" }),
        })

        expect(created).toMatchObject({ id: created.id, workspaceID: workspace.id })
        if (runtimeEnabled()) {
          expect(yield* Effect.sync(() => RuntimeSessionMap.get(created.id)?.workspaceID)).toBe(workspace.id)
        } else {
          expect(
            yield* Effect.sync(() =>
              Database.use((db) =>
                db
                  .select({ workspaceID: SessionTable.workspace_id })
                  .from(SessionTable)
                  .where(eq(SessionTable.id, created.id))
                  .get(),
              ),
            ),
          ).toEqual({ workspaceID: workspace.id })
        }
      }),
    ),
  )

  it.live(
    "matches legacy archived timestamp validation",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        const legacy = yield* createSession(tmp.path, { title: "legacy" })
        const effect = yield* createSession(tmp.path, { title: "effect" })
        const body = JSON.stringify({ time: { archived: -1 } })

        const legacyResponse = yield* requestWithBackend(
          false,
          pathFor(SessionPaths.update, { sessionID: legacy.id }),
          {
            method: "PATCH",
            headers,
            body,
          },
        )
        expect(legacyResponse.status).toBe(200)
        expect((yield* json<Session.Info>(legacyResponse)).time.archived).toBe(-1)

        const effectResponse = yield* requestWithBackend(true, pathFor(SessionPaths.update, { sessionID: effect.id }), {
          method: "PATCH",
          headers,
          body,
        })
        expect(effectResponse.status).toBe(legacyResponse.status)
        expect((yield* json<Session.Info>(effectResponse)).time.archived).toBe(-1)
      }),
    ),
  )

  it.live(
    "matches legacy project-scoped path and directory precedence",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const currentDir = path.join(tmp.path, "packages", "opencode", "src")
        yield* Effect.promise(() => mkdir(currentDir, { recursive: true }))

        const pathSession = yield* createSession(currentDir)
        const pathlessSession = yield* createSession(currentDir)
        yield* Effect.sync(() =>
          Database.use((db) =>
            db.update(SessionTable).set({ path: null }).where(eq(SessionTable.id, pathlessSession.id)).run(),
          ),
        )

        const query = new URLSearchParams({
          scope: "project",
          path: "packages/opencode/src",
          directory: currentDir,
        })
        const headers = { "x-opencode-directory": tmp.path }
        const legacy = (yield* json<Session.Info[]>(
          yield* requestWithBackend(false, `${SessionPaths.list}?${query}`, { headers }),
        )).map((item) => item.id)
        const effect = (yield* json<Session.Info[]>(
          yield* requestWithBackend(true, `${SessionPaths.list}?${query}`, { headers }),
        )).map((item) => item.id)

        expect(legacy).toContain(pathSession.id)
        expect(legacy).not.toContain(pathlessSession.id)
        expect(effect).toEqual(legacy)
      }),
    ),
  )

  it.live(
    "matches legacy paginated message link headers",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path }
        const session = yield* createSession(tmp.path, { title: "messages" })
        yield* createTextMessage(tmp.path, session.id, "first")
        yield* createTextMessage(tmp.path, session.id, "second")
        const route = `${pathFor(SessionPaths.messages, { sessionID: session.id })}?limit=1`

        const legacy = yield* requestWithBackend(false, route, { headers })
        const effect = yield* requestWithBackend(true, route, { headers })

        expect(effect.headers.get("x-next-cursor")).toBe(legacy.headers.get("x-next-cursor"))
        expect(effect.headers.get("link")).toBe(legacy.headers.get("link"))
        expect(effect.headers.get("access-control-expose-headers")).toBe(
          legacy.headers.get("access-control-expose-headers"),
        )
      }),
    ),
  )

  it.live(
    "serves message mutation routes through Hono bridge",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        const session = yield* createSession(tmp.path, { title: "messages" })
        const first = yield* createTextMessage(tmp.path, session.id, "first")
        const second = yield* createTextMessage(tmp.path, session.id, "second")

        const updated = yield* requestJson<MessageV2.Part>(
          pathFor(SessionPaths.updatePart, {
            sessionID: session.id,
            messageID: first.info.id,
            partID: first.part.id,
          }),
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...first.part, text: "updated" }),
          },
        )
        expect(updated).toMatchObject({ id: first.part.id, type: "text", text: "updated" })

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deletePart, {
              sessionID: session.id,
              messageID: first.info.id,
              partID: first.part.id,
            }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deleteMessage, { sessionID: session.id, messageID: second.info.id }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)
      }),
    ),
  )

  it.live(
    "serves remaining non-LLM session mutation routes through Hono bridge",
    withTmp({ git: true, config: { formatter: false, lsp: false } }, (tmp) =>
      Effect.gen(function* () {
        const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
        const session = yield* createSession(tmp.path, { title: "remaining" })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.revert, { sessionID: session.id }), {
            method: "POST",
            headers,
            body: JSON.stringify({ messageID: MessageID.ascending() }),
          }),
        ).toMatchObject({ id: session.id })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.unrevert, { sessionID: session.id }), {
            method: "POST",
            headers,
          }),
        ).toMatchObject({ id: session.id })

        // 未知 requestID → 404(与 legacy Hono 同语义):客户端据此撤掉本地弹框
        expect(
          (yield* request(
            pathFor(SessionPaths.permissions, {
              sessionID: session.id,
              permissionID: String(PermissionID.ascending()),
            }),
            {
              method: "POST",
              headers,
              body: JSON.stringify({ response: "once" }),
            },
          )).status,
        ).toBe(404)
      }),
    ),
  )
})
