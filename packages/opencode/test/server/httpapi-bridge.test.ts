import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs"
import { GlobalBus } from "@/bus/global"
import { Global } from "@opencode-ai/core/global"
import { BoardDocument } from "@opencode-ai/core/studio-board"
import { boardTemplateContent } from "@opencode-ai/core/studio-board-template"
import { restoreStyleTemplateUsage, styleTemplatePromptPayload, type StudioTemplateDefinition } from "@opencode-ai/core/studio-style-template"
import { Database, eq } from "../../src/storage/db"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { StudioGenerationTable } from "../../src/studio/studio-generation.sql"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Instance } from "../../src/project/instance"
import { ControlPaths } from "../../src/server/routes/instance/httpapi/groups/control"
import { FilePaths } from "../../src/server/routes/instance/httpapi/groups/file"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import { persist } from "../../src/memory/persist"
import { MemoryStore } from "../../src/memory/store"
import { PublicApi } from "../../src/server/routes/instance/httpapi/public"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { OpenApi } from "effect/unstable/httpapi"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, provideTestInstance, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const original = {
  OPENCODE_EXPERIMENTAL_HTTPAPI: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
  OPENCODE_SERVER_PASSWORD: Flag.OPENCODE_SERVER_PASSWORD,
  OPENCODE_SERVER_USERNAME: Flag.OPENCODE_SERVER_USERNAME,
}

const methods = ["get", "post", "put", "delete", "patch"] as const
let effectSpec: ReturnType<typeof OpenApi.fromApi> | undefined

function effectOpenApi() {
  return (effectSpec ??= OpenApi.fromApi(PublicApi))
}

function app(input?: { password?: string; username?: string }) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  Flag.OPENCODE_SERVER_PASSWORD = input?.password
  Flag.OPENCODE_SERVER_USERNAME = input?.username

  const handler = HttpRouter.toWebHandler(
    ExperimentalHttpApiServer.routes.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            OPENCODE_SERVER_PASSWORD: input?.password,
            OPENCODE_SERVER_USERNAME: input?.username,
          }),
        ),
      ),
    ),
    { disableLogger: true },
  ).handler
  return {
    fetch: (request: Request) => handler(request, ExperimentalHttpApiServer.context),
    request(input: string | URL | Request, init?: RequestInit) {
      return this.fetch(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init))
    },
  }
}

function openApiRouteKeys(spec: { paths: Record<string, Partial<Record<(typeof methods)[number], unknown>>> }) {
  return Object.entries(spec.paths)
    .flatMap(([path, item]) =>
      methods.filter((method) => item[method]).map((method) => `${method.toUpperCase()} ${path}`),
    )
    .sort()
}

function openApiParameters(spec: { paths: Record<string, Partial<Record<(typeof methods)[number], Operation>>> }) {
  return Object.fromEntries(
    Object.entries(spec.paths).flatMap(([path, item]) =>
      methods
        .filter((method) => item[method])
        .map((method) => [
          `${method.toUpperCase()} ${path}`,
          (item[method]?.parameters ?? [])
            .map(parameterKey)
            .filter((param) => param !== undefined)
            .sort(),
        ]),
    ),
  )
}

function openApiRequestBodies(spec: OpenApiSpec) {
  return Object.fromEntries(
    Object.entries(spec.paths).flatMap(([path, item]) =>
      methods
        .filter((method) => item[method])
        .map((method) => [`${method.toUpperCase()} ${path}`, requestBodyKey(spec, item[method]?.requestBody)]),
    ),
  )
}

type OpenApiSpec = {
  components?: {
    schemas?: Record<string, unknown>
  }
  paths: Record<string, Partial<Record<(typeof methods)[number], Operation>>>
}

type OpenApiSchema = {
  $ref?: string
  allOf?: unknown[]
  anyOf?: unknown[]
  oneOf?: unknown[]
  properties?: Record<string, unknown>
  type?: string | string[]
}

type Operation = {
  parameters?: unknown[]
  responses?: unknown
  requestBody?: unknown
}

type RequestBody = {
  content?: Record<string, { schema?: OpenApiSchema }>
  required?: boolean
}

function parameterKey(param: unknown): string | undefined {
  if (!param || typeof param !== "object" || !("in" in param) || !("name" in param)) return undefined
  if (typeof param.in !== "string" || typeof param.name !== "string") return undefined
  return `${param.in}:${param.name}:${"required" in param && param.required === true}:${stableSchema(
    "schema" in param ? param.schema : undefined,
  )}`
}

function stableSchema(input: unknown): string {
  return JSON.stringify(sortSchema(input))
}

function sortSchema(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(sortSchema)
  if (!input || typeof input !== "object") return input
  return Object.fromEntries(
    Object.entries(input)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [key, sortSchema(value)]),
  )
}

function parameterSchema(input: {
  spec: { paths: Record<string, Partial<Record<(typeof methods)[number], Operation>>> }
  path: string
  method: (typeof methods)[number]
  name: string
}): unknown {
  const param = input.spec.paths[input.path]?.[input.method]?.parameters?.find(
    (param) => !!param && typeof param === "object" && "name" in param && param.name === input.name,
  )
  if (!param || typeof param !== "object" || !("schema" in param)) return undefined
  return param.schema
}

function requestBodyKey(spec: OpenApiSpec, body: unknown) {
  if (!body || typeof body !== "object" || !("content" in body)) return ""
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Guarded above; test helper only needs this OpenAPI subset.
  const requestBody = body as RequestBody
  return JSON.stringify({
    required: requestBody.required === true,
    content: Object.entries(requestBody.content ?? {})
      .map(([type, value]) => [type, requestBodySchemaKind(spec, value.schema)] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  })
}

function requestBodySchemaKind(spec: OpenApiSpec, schema: OpenApiSchema | undefined) {
  if (!schema) return ""
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- `$ref` lookup is constrained to OpenAPI schema components in this test helper.
  const resolved = (
    schema.$ref ? spec.components?.schemas?.[schema.$ref.replace("#/components/schemas/", "")] : schema
  ) as OpenApiSchema | undefined
  if (resolved?.properties) return "object"
  if (resolved?.anyOf ?? resolved?.oneOf ?? resolved?.allOf) return "object"
  return resolved?.type ?? schema.type ?? "inline"
}

function responseContentTypes(input: {
  spec: { paths: Record<string, Partial<Record<(typeof methods)[number], Operation>>> }
  path: string
  method: (typeof methods)[number]
  status: string
}) {
  const responses = input.spec.paths[input.path]?.[input.method]?.responses
  if (!responses || typeof responses !== "object" || !(input.status in responses)) return []
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Guarded dynamic OpenAPI response lookup.
  const response = (responses as Record<string, unknown>)[input.status]
  if (!response || typeof response !== "object" || !("content" in response)) return []
  const content = (response as { content?: unknown }).content
  if (!content || typeof content !== "object") {
    return []
  }
  return Object.keys(content).sort()
}

function authorization(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

function fileUrl(input?: { directory?: string; token?: string }) {
  const url = new URL(`http://localhost${FilePaths.content}`)
  url.searchParams.set("path", "hello.txt")
  if (input?.directory) url.searchParams.set("directory", input.directory)
  if (input?.token) url.searchParams.set("auth_token", input.token)
  return url
}

async function seedImportGeneration(directory: string, sessionID: string) {
  const generationID = crypto.randomUUID()
  const asset = { id: "ref", name: "ref.png", url: path.join(directory, ".octo", sessionID, "uploads", "ref.png"), role: "reference" as const }
  await provideTestInstance({ directory, fn: async () => {
    await Bun.write(asset.url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    Database.use((db) => db.insert(StudioGenerationTable).values({
      id: generationID, session_id: SessionID.make(sessionID), directory,
      assistant_message_id: MessageID.ascending(), tool_part_id: PartID.ascending(),
      provider: "internel", capability: "image.generate", status: "succeeded",
      request: { input: { prompt: "导入草稿", styleModel: "seedream-5-pro", aspectRatio: "3:4" } },
      result: { images: [{ id: "image", url: "https://example.test/image.png" }] },
      next_poll_at: Number.MAX_SAFE_INTEGER, time_created: Date.now(), time_updated: Date.now(),
    }).run())
  } })
  return { generationID, asset }
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.OPENCODE_EXPERIMENTAL_HTTPAPI
  Flag.OPENCODE_SERVER_PASSWORD = original.OPENCODE_SERVER_PASSWORD
  Flag.OPENCODE_SERVER_USERNAME = original.OPENCODE_SERVER_USERNAME
  await disposeAllInstances()
  await resetDatabase()
})

describe("HttpApi server", () => {
  test("Studio mode and creation key survive session creation on both HTTP stacks", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    for (const client of [hono, effect]) {
      const creationID = crypto.randomUUID()
      const payload = JSON.stringify({
        agent: "octo_studio",
        studio_mode: "board",
        studio_creation_id: creationID,
      })
      const created = await client.request("http://localhost/session", { method: "POST", headers, body: payload })
      expect(created.status).toBe(200)
      const session = (await created.json()) as { id: string; studio_mode?: string }
      expect(session.studio_mode).toBe("board")
      expect(session.id).toBe(`ses_${creationID.replaceAll("-", "")}`)
      const repeated = await client.request("http://localhost/session", { method: "POST", headers, body: payload })
      expect(((await repeated.json()) as { id: string }).id).toBe(session.id)
    }
  })

  test("Studio board routes, creation retry keys and revisions work on both HTTP stacks", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    for (const client of [hono, effect]) {
      const payload = JSON.stringify({
        agent: "octo_studio",
        studio_mode: "board",
        studio_creation_id: crypto.randomUUID(),
      })
      const created = await client.request("http://localhost/session", { method: "POST", headers, body: payload })
      expect(created.status).toBe(200)
      const session = (await created.json()) as { id: string; studio_mode?: string }
      expect(session.studio_mode).toBe("board")
      const repeated = await client.request("http://localhost/session", { method: "POST", headers, body: payload })
      expect(((await repeated.json()) as { id: string }).id).toBe(session.id)
      const url = `http://localhost/studio/sessions/${session.id}/board`
      const read = await client.request(url, { headers })
      expect(read.status).toBe(200)
      const initial = (await read.json()) as { revision: number; document: unknown; pendingReboots: unknown[] }
      expect(initial.pendingReboots).toEqual([])
      const saved = await client.request(url, { method: "PUT", headers, body: JSON.stringify(initial) })
      expect(saved.status).toBe(200)
      expect(((await saved.json()) as { revision: number }).revision).toBe(1)
      const covers = await client.request("http://localhost/studio/boards/covers", {
        method: "POST", headers, body: JSON.stringify({ sessionIDs: [session.id] }),
      })
      expect(covers.status).toBe(200)
      // `boardCovers` returns the board revision and last-updated timestamp next to the
      // thumbnail so clients can detect stale covers (src/studio/studio-board-service.ts).
      // Same assertion as origin/dev; the exact key set is still pinned by toEqual.
      expect(await covers.json()).toEqual({ [session.id]: { manual: false, revision: 1, updatedAt: expect.any(Number) } })
      const oversized = await client.request("http://localhost/studio/boards/covers", {
        method: "POST", headers, body: JSON.stringify({ sessionIDs: Array.from({ length: 51 }, () => session.id) }),
      })
      expect(oversized.status).toBe(400)
      const conflict = await client.request(url, { method: "PUT", headers, body: JSON.stringify(initial) })
      expect(conflict.status).toBe(409)
      expect(((await conflict.json()) as { name: string }).name).toBe("StudioBoardError")
      const filtered = await client.request(
        `http://localhost/experimental/session?directory=${encodeURIComponent(tmp.path)}&studio_mode=board&limit=1`,
        { headers },
      )
      expect(filtered.status).toBe(200)
      expect(((await filtered.json()) as { studio_mode: string }[]).every((item) => item.studio_mode === "board")).toBe(
        true,
      )
      const source = await seedImportGeneration(tmp.path, session.id)
      const body = { revision: 1, submissionID: crypto.randomUUID(), cardID: "import-card",
        generationID: source.generationID, mediaID: "image", position: { x: 20, y: 40 }, assets: [source.asset] }
      const rejected = await client.request(`${url}/imports`, { method: "POST", headers,
        body: JSON.stringify({ ...body, assets: [{ ...source.asset, url: "outside.png" }] }) })
      expect(rejected.status).toBe(400)
      const unchanged = await client.request(url, { headers })
      expect(BoardDocument.parse((await unchanged.json() as { document: unknown }).document).cards).toEqual([])
      const imported = await client.request(`${url}/imports`, { method: "POST", headers, body: JSON.stringify(body) })
      expect(imported.status).toBe(200)
      const result = await imported.json() as { revision: number; generationID: string; document: unknown }
      expect(result.revision).toBe(2)
      const card = BoardDocument.parse(result.document).cards[0]
      expect(card.position).toEqual(body.position)
      expect(card.draft).toMatchObject({ prompt: "导入草稿", settings: { aspectRatio: "3:4" }, assets: [source.asset] })
      expect(card.cover).toEqual({ generationID: result.generationID, mediaID: "image" })
      expect(card.taskLinks[0].snapshot.references).toHaveLength(1)
      const replay = await client.request(`${url}/imports`, { method: "POST", headers, body: JSON.stringify(body) })
      expect(replay.status).toBe(200)
      expect(await replay.json()).toMatchObject({ revision: 2, generationID: result.generationID })
    }
  })
  test.each(["extract_style", "preset_recipe"] as const)("Studio conversation template restoration and first import work on both HTTP stacks: %s", async (type) => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    const definition: StudioTemplateDefinition = {
      idx: 501, title: "模板", usage_instructions: "", example_images: [], prompt_setting: "optional",
      reference_image_setting: "optional", reference_image_count: 2,
      ...(type === "extract_style"
        ? { template_type: type, style_description: { overview: "水彩" } }
        : { template_type: type, play_description: "前【主体】后", fixed_reference_images: [] }),
    }
    const usage = { definition, input: { custom: type === "extract_style" ? "猫" : "", mainPrompt: type === "preset_recipe" ? "猫" : "", extraPrompt: "" } }
    const template = { id: definition.idx, prompt: styleTemplatePromptPayload(definition, usage.input) }
    for (const client of [hono, effect]) {
      const created = await client.request("http://localhost/session", { method: "POST", headers,
        body: JSON.stringify({ agent: "octo_studio", studio_mode: "board" }) })
      expect(created.status).toBe(200)
      const session = await created.json() as { id: string }
      const source = await seedImportGeneration(tmp.path, session.id)
      await provideTestInstance({ directory: tmp.path, fn: async () => {
        Database.use((db) => db.update(StudioGenerationTable).set({
          request: { input: {
            prompt: boardTemplateContent(usage, []).prompt, styleModel: "qwen", referenceImages: [],
            extra: { template, userIdx: "internal-user", skipPromptRefine: true },
          } },
          result: { request: { args: { template } }, images: [{ id: "image", url: "https://example.test/image.png" }] },
        }).where(eq(StudioGenerationTable.id, source.generationID)).run())
      } })
      const detail = await client.request(`http://localhost/studio/generations/${source.generationID}`, { headers })
      expect(detail.status).toBe(200)
      const result = await detail.json() as { request: unknown; restorationInput: unknown }
      expect(result.request).toEqual({ args: { template } })
      expect(result.restorationInput).toEqual({ referenceImages: [], extra: { template } })
      const restored = restoreStyleTemplateUsage({ input: result.restorationInput }, definition)
      expect(restored).toBeDefined()
      const url = `http://localhost/studio/sessions/${session.id}/board/imports`
      const body = { revision: 0, cardID: crypto.randomUUID(), submissionID: crypto.randomUUID(),
        generationID: source.generationID, mediaID: "image", position: { x: 20, y: 40 }, assets: [] }
      const rejected = await client.request(url, { method: "POST", headers, body: JSON.stringify(body) })
      expect(rejected.status).toBe(400)
      expect(await rejected.json()).toEqual({ name: "StudioBoardError", data: { message: "原任务模板不可用，无法恢复模板输入" } })
      const imported = await client.request(url, { method: "POST", headers, body: JSON.stringify({ ...body, styleTemplate: restored }) })
      expect(imported.status).toBe(200)
      const saved = await imported.json() as { document: unknown; revision: number; generationID: string }
      expect(saved.revision).toBe(1)
      expect(BoardDocument.parse(saved.document).cards[0].draft.styleTemplate?.input).toEqual(usage.input)
      const replay = await client.request(url, { method: "POST", headers, body: JSON.stringify({ ...body, styleTemplate: restored }) })
      expect(replay.status).toBe(200)
      expect(await replay.json()).toMatchObject(saved)
      await provideTestInstance({ directory: tmp.path, fn: async () => {
        Database.use((db) => db.update(StudioGenerationTable).set({
          request: { input: { prompt: "猫", extra: { referenceImageNames: [null] } } },
        }).where(eq(StudioGenerationTable.id, source.generationID)).run())
      } })
      const unrestorable = await client.request(`http://localhost/studio/generations/${source.generationID}`, { headers })
      expect(unrestorable.status).toBe(200)
      expect(await unrestorable.json()).toMatchObject({
        id: source.generationID, status: "succeeded", images: [{ id: "image" }],
        restorationError: "原任务生成输入不完整，无法恢复，请选择其他素材",
      })
    }
  })

  test("reference-free detail and import stay JSON encodable on both stacks, including polluted history", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    for (const client of [hono, effect]) {
      const created = await client.request("http://localhost/session", { method: "POST", headers,
        body: JSON.stringify({ agent: "octo_studio", studio_mode: "board" }) })
      const session = await created.json() as { id: string }
      for (const polluted of [false, true]) {
        const source = await seedImportGeneration(tmp.path, session.id)
        if (polluted) await provideTestInstance({ directory: tmp.path, fn: async () => {
          Database.use((db) => db.update(StudioGenerationTable).set({ request: {
            input: { prompt: "猫", styleModel: "qwen", referenceImages: ["https://example.test/image.png"] },
            task: { input: { referenceImages: ["https://example.test/image.png"] }, request: { args: { ref_img_list: [] } } },
          } }).where(eq(StudioGenerationTable.id, source.generationID)).run())
        } })
        const detail = await client.request(`http://localhost/studio/generations/${source.generationID}`, { headers })
        expect(detail.status).toBe(200)
        const result = await detail.json() as { restorationInput: { referenceImages?: string[] }; referenceImageUrls?: string[] }
        expect(result.restorationInput.referenceImages ?? []).toEqual([])
        expect(result.referenceImageUrls).toBeUndefined()
        const body = { revision: polluted ? 1 : 0, cardID: crypto.randomUUID(), submissionID: crypto.randomUUID(),
          generationID: source.generationID, mediaID: "image", position: { x: 20, y: 40 }, assets: [] }
        const imported = await client.request(`http://localhost/studio/sessions/${session.id}/board/imports`, {
          method: "POST", headers, body: JSON.stringify(body),
        })
        expect(imported.status).toBe(200)
        const saved = await imported.json() as { document: unknown; generationID: string }
        const card = BoardDocument.parse(saved.document).cards.find((item) => item.id === body.cardID)!
        expect(card.draft.assets).toEqual([])
        expect(card.taskLinks[0].snapshot.references).toEqual([])
        const copied = await client.request(`http://localhost/studio/generations/${saved.generationID}`, { headers })
        expect(copied.status).toBe(200)
        expect((await copied.json() as { restorationInput: { referenceImages?: string[] } }).restorationInput.referenceImages ?? []).toEqual([])
      }
    }
  })

  test("Studio board OpenAPI paths and parameters match both stacks", async () => {
    const hono = await Server.openapiHono()
    const effect = effectOpenApi()
    const routes = ["GET /studio/sessions/{sessionID}/board", "PUT /studio/sessions/{sessionID}/board", "POST /studio/boards/covers", "POST /studio/sessions/{sessionID}/board/imports"]
    for (const route of routes) {
      expect(openApiRouteKeys(hono)).toContain(route)
      expect(openApiRouteKeys(effect)).toContain(route)
      expect(openApiParameters(hono)[route]).toEqual(openApiParameters(effect)[route])
      if (route.startsWith("POST")) expect(openApiRequestBodies(hono)[route]).toEqual(openApiRequestBodies(effect)[route])
    }
  })

  test("Scheduled task routes work on both HTTP stacks", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    for (const client of [hono, effect]) {
      const created = await client.request("http://localhost/schedule", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "parity",
          prompt: "say hi",
          schedule_kind: "weekly",
          days: [1, 3, 5],
          time: "09:30",
        }),
      })
      expect(created.status).toBe(200)
      const task = (await created.json()) as {
        id: string
        status: string
        next_run_at: number
        schedule: { kind: string; days: number[]; time: string }
      }
      expect(task.id.startsWith("sch_")).toBe(true)
      expect(task.status).toBe("enabled")
      expect(task.next_run_at).toBeGreaterThan(Date.now())
      expect(task.schedule).toEqual({ kind: "weekly", days: [1, 3, 5], time: "09:30" })

      const invalid = await client.request("http://localhost/schedule", {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "no time", schedule_kind: "daily" }),
      })
      expect(invalid.status).toBe(400)

      const list = await client.request("http://localhost/schedule", { headers })
      expect(list.status).toBe(200)
      const tasks = (await list.json()) as { tasks: { id: string }[] }
      expect(tasks.tasks.some((item) => item.id === task.id)).toBe(true)

      const triggered = await client.request(`http://localhost/schedule/${task.id}/run`, { method: "POST", headers })
      expect(triggered.status).toBe(200)
      expect(await triggered.json()).toEqual({ ok: true })

      const renamed = await client.request(`http://localhost/schedule/${task.id}/name`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "renamed parity" }),
      })
      expect(renamed.status).toBe(200)
      expect(await renamed.json()).toEqual({ ok: true })

      const blankRename = await client.request(`http://localhost/schedule/${task.id}/name`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "   " }),
      })
      expect(blankRename.status).toBe(400)

      // 部分更新:只改时间,星期保留;kind 不变 → 过期窗口不动
      const updated = await client.request(`http://localhost/schedule/${task.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ time: "10:30" }),
      })
      expect(updated.status).toBe(200)
      const updatedTask = (await updated.json()) as {
        schedule: { kind: string; days: number[]; time: string }
        status: string
        next_run_at: number
      }
      expect(updatedTask.schedule).toEqual({ kind: "weekly", days: [1, 3, 5], time: "10:30" })
      expect(updatedTask.status).toBe("enabled")
      expect(updatedTask.next_run_at).toBeGreaterThan(Date.now())

      const invalidUpdate = await client.request(`http://localhost/schedule/${task.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ schedule_kind: "interval" }),
      })
      expect(invalidUpdate.status).toBe(400)

      const missingRun = await client.request("http://localhost/schedule/sch_missing00/run", {
        method: "POST",
        headers,
      })
      expect(missingRun.status).toBe(400)

      const removed = await client.request(`http://localhost/schedule/${task.id}`, { method: "DELETE", headers })
      expect(removed.status).toBe(200)
      const after = await client.request("http://localhost/schedule", { headers })
      expect((((await after.json()) as { tasks: unknown[] }).tasks)).toHaveLength(0)

      const missing = await client.request("http://localhost/schedule/sch_missing00", { method: "DELETE", headers })
      expect(missing.status).toBe(404)
    }
  })

  test("Scheduled task OpenAPI paths and parameters match both stacks", async () => {
    const hono = await Server.openapiHono()
    const effect = effectOpenApi()
    const routes = [
      "GET /schedule",
      "POST /schedule",
      "GET /schedule/history",
      "POST /schedule/{id}/run",
      "PATCH /schedule/{id}/status",
      "PATCH /schedule/{id}/name",
      "PATCH /schedule/{id}",
      "DELETE /schedule/{id}",
    ]
    for (const route of routes) {
      expect(openApiRouteKeys(hono)).toContain(route)
      expect(openApiRouteKeys(effect)).toContain(route)
      expect(openApiParameters(hono)[route]).toEqual(openApiParameters(effect)[route])
      if (route.startsWith("POST")) expect(openApiRequestBodies(hono)[route]).toEqual(openApiRequestBodies(effect)[route])
    }
  })

  // history 条目必须带 task 的 agent(前端据此把执行会话跳到对应 surface,
  // octo_make → /make,octo_insight → /insight);task_id 是执行会话 → 任务的
  // 映射(会话头闹钟入口、侧栏分类)。两边 stack 的字段都要在,
  // 否则 SDK 拿不到、HttpApi 编码时也会剥掉。
  test("documents schedule history agent field in both SDK specs", async () => {
    const specs = [await Server.openapiHono(), effectOpenApi()]
    for (const spec of specs) {
      const operation = spec.paths["/schedule/history"]?.get as
        | { responses?: Record<string, { content?: Record<string, { schema?: OpenApiSchema }> }> }
        | undefined
      const schema = operation?.responses?.["200"]?.content?.["application/json"]?.schema
      const items = (schema as { items?: { properties?: Record<string, unknown> } } | undefined)?.items
      expect(items?.properties?.agent, "schedule history item field agent").toBeDefined()
      expect(items?.properties?.session_id, "schedule history item field session_id").toBeDefined()
      expect(items?.properties?.task_id, "schedule history item field task_id").toBeDefined()
    }
  })

  test("Studio prompt recommendation contracts match both HTTP stacks", async () => {
    const hono = await Server.openapiHono()
    const effect = effectOpenApi()
    const routes = openApiRouteKeys(hono).filter((route) => route.includes("/studio/") && (route.includes("prompt-recommend") || route.includes("prompt-expansion")))
    expect(routes).toHaveLength(5)
    expect(routes.every((route) => openApiRouteKeys(effect).includes(route))).toBe(true)
    const honoParams = openApiParameters(hono)
    const effectParams = openApiParameters(effect)
    const honoBodies = openApiRequestBodies(hono)
    const effectBodies = openApiRequestBodies(effect)
    routes.forEach((route) => {
      expect(honoParams[route]).toEqual(effectParams[route])
      expect(honoBodies[route]).toEqual(effectBodies[route])
    })
  })

  test("Studio recommendation initializes, replays and validates through either HTTP stack", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    for (const client of [hono, effect]) {
      const body = JSON.stringify({ requestID: crypto.randomUUID() })
      const initialized = await client.request("http://localhost/studio/prompt-recommendations", { method: "POST", headers, body })
      expect(initialized.status).toBe(200)
      const first = await initialized.json() as { sessionID: string; guidePartID: string }
      const repeated = await client.request("http://localhost/studio/prompt-recommendations", { method: "POST", headers, body })
      expect(await repeated.json()).toMatchObject(first)
      const state = await client.request(`http://localhost/studio/sessions/${first.sessionID}/prompt-recommendation?guidePartID=${first.guidePartID}`, { headers })
      expect(state.status).toBe(200)
      expect(await state.json()).toMatchObject({ recommendation: { status: "armed", guidePartID: first.guidePartID } })
      const entry = await client.request("http://localhost/studio/editor-entries", {
        method: "POST", headers,
        body: JSON.stringify({ sessionID: first.sessionID, entryID: crypto.randomUUID(), capability: "image.upscale" }),
      })
      expect(entry.status).toBe(200)
      expect(await entry.json()).toMatchObject({ entryID: expect.any(String), assistantMessageID: expect.any(String) })
      const retained = await client.request(`http://localhost/studio/sessions/${first.sessionID}/prompt-recommendation`, { headers })
      expect(await retained.json()).toMatchObject({ recommendation: { status: "armed", guidePartID: first.guidePartID } })
      const invalid = await client.request("http://localhost/studio/prompt-expansions", { method: "POST", headers, body: "{broken" })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ name: "StudioPromptRecommendationError", data: { code: "INVALID_INPUT" } })
      const path = `http://localhost/studio/sessions/${first.sessionID}/prompt-recommendations/${first.guidePartID}/dismiss`
      const dismissed = await client.request(path, { method: "POST", headers })
      expect(dismissed.status).toBe(200)
      expect(await dismissed.json()).toMatchObject({ status: "dismissed", guidePartID: first.guidePartID })
      expect((await client.request(path, { method: "POST", headers })).status).toBe(200)
      const nextState = await client.request(`http://localhost/studio/sessions/${first.sessionID}/prompt-recommendation`, { headers })
      const next = await nextState.json() as { stateToken: string }
      const silent = await client.request("http://localhost/studio/prompt-recommendations", {
        method: "POST", headers,
        body: JSON.stringify({ requestID: crypto.randomUUID(), sessionID: first.sessionID, expectedStateToken: next.stateToken, showGuide: false }),
      })
      expect(silent.status).toBe(200)
      expect(await silent.json()).toMatchObject({ status: "armed", sessionID: first.sessionID })
    }
  })

  test("Memory create, update, move and list behave the same on both HTTP stacks", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    const url = "http://localhost/memory"
    const read = async <T>(response: Response) => (await response.json()) as T
    for (const client of [hono, effect]) {
      expect(await read<boolean>(await client.request(`${url}?scope=project`, { method: "DELETE", headers }))).toBe(true)
      expect(await read<boolean>(await client.request(`${url}?scope=personal`, { method: "DELETE", headers }))).toBe(true)

      const created = await client.request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "批量操作用底部操作条", content: "至少选中一项才显示操作条", type: "project", source: "产品资产库" }),
      })
      expect(created.status).toBe(200)
      const item = await read<{ topic: string }>(created)
      expect(item).toMatchObject({ title: "批量操作用底部操作条", scope: "project", origin: "user", locked: true, source: "产品资产库" })

      const invalid = await client.request(url, { method: "POST", headers, body: JSON.stringify({ title: "t", content: "c", type: "condition" }) })
      expect(invalid.status).toBe(400)
      const missingSession = await client.request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "t", content: "c", type: "project", session_id: "ses_missing" }),
      })
      expect(missingSession.status).toBe(400)

      // 编辑并把作用范围改为全局:记忆从项目作用域搬到个人作用域
      const moved = await client.request(`${url}/topic/${item.topic}?scope=project`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: "全局规则", content: "改写后的内容", type: "feedback", scope: "personal" }),
      })
      expect(moved.status).toBe(200)
      expect(await read(moved)).toMatchObject({ topic: item.topic, title: "全局规则", scope: "personal", content: "改写后的内容" })
      type Listed = { topic: string; scope: string }[]
      const project = await read<Listed>(await client.request(`${url}?scope=project`, { headers }))
      expect(project.map((row) => row.topic)).not.toContain(item.topic)
      const personal = await read<Listed>(await client.request(`${url}?scope=personal`, { headers }))
      expect(personal).toEqual([expect.objectContaining({ topic: item.topic, scope: "personal" })])
      const all = await read<Listed>(await client.request(`${url}?scope=all`, { headers }))
      expect(all).toEqual([expect.objectContaining({ topic: item.topic, scope: "personal" })])

      // 分页接口:两套后端返回同一页内容与总数,搜索词过滤同样生效;非法的页大小都被拒绝
      type Page = { items: Listed; total: number }
      const page = await read<Page>(await client.request(`${url}/page?scope=all&limit=1&offset=0`, { headers }))
      expect(page).toEqual({ items: [expect.objectContaining({ topic: item.topic, scope: "personal" })], total: 1 })
      const searched = await read<Page>(
        await client.request(`${url}/page?scope=all&q=${encodeURIComponent("改写后的内容")}`, { headers }),
      )
      expect(searched).toEqual({ items: [expect.objectContaining({ topic: item.topic })], total: 1 })
      const missed = await read<Page>(await client.request(`${url}/page?scope=all&q=nothing_here`, { headers }))
      expect(missed).toEqual({ items: [], total: 0 })
      expect((await client.request(`${url}/page?scope=all&limit=0`, { headers })).status).toBe(400)

      const missing = await client.request(`${url}/topic/nope_${Date.now()}?scope=project`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: "t", content: "c", type: "project" }),
      })
      expect(missing.status).toBe(404)

      // 跨作用域迁移冲突:个人作用域已存在同 topic 时,把项目侧同 topic 记忆迁过去
      // → 两套后端均返回 400 + 稳定原因码 topic-conflict,且源与目标内容均不变
      const personalCreated = await client.request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "个人侧", content: "个人侧内容", type: "project", scope: "personal" }),
      })
      expect(personalCreated.status).toBe(200)
      const personalItem = await read<{ topic: string }>(personalCreated)
      await persist.applyActions(
        MemoryStore.scopeID(tmp.path),
        [{ action: "create", type: "project", topic: personalItem.topic, content: "项目侧内容", summary: "项目侧内容" }],
        Date.now(),
      )
      const conflict = await client.request(`${url}/topic/${personalItem.topic}?scope=project`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: "试图覆盖", content: "试图覆盖", type: "project", scope: "personal" }),
      })
      expect(conflict.status).toBe(400)
      expect(await read<{ message: string; reason: string }>(conflict)).toEqual({
        message: MemoryStore.REASON_MESSAGES["topic-conflict"],
        reason: "topic-conflict",
      })
      const personalRows = await read<Listed>(await client.request(`${url}?scope=personal`, { headers }))
      expect(personalRows.filter((row) => row.topic === personalItem.topic)).toEqual([
        expect.objectContaining({ topic: personalItem.topic, content: "个人侧内容" }),
      ])
      expect(await read<Listed>(await client.request(`${url}?scope=project`, { headers }))).toEqual([
        expect.objectContaining({ topic: personalItem.topic, content: "项目侧内容" }),
      ])
    }
  })

  test("全局配置只改 memory 时不销毁实例(进行中的会话不被中断);其他字段变更仍销毁", async () => {
    await using tmp = await tmpdir({ git: true })
    const effect = app()
    const hono = Server.Legacy().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    // 测试环境下全局配置目录指向临时 XDG 目录;仍备份/恢复文件,避免影响同进程的其他用例
    const globalFile = path.join(Global.Path.octoConfig, "octo.json")
    fs.mkdirSync(Global.Path.octoConfig, { recursive: true })
    const backup = fs.existsSync(globalFile) ? fs.readFileSync(globalFile) : undefined
    const disposed: string[] = []
    const listener = (event: { directory?: string; payload?: { type?: string } }) => {
      if (event.payload?.type === "server.instance.disposed") disposed.push(event.directory ?? "")
    }
    GlobalBus.on("event", listener)
    // 销毁在响应之后异步执行:轮询等待事件出现
    const waitForDispose = async () => {
      for (let i = 0; i < 100 && disposed.length === 0; i++) await Bun.sleep(20)
      return disposed.length > 0
    }
    try {
      // 两套后端轮流写入:每轮翻转取值,保证每次 PATCH 都是真实变更(同值重写不会触发销毁)
      for (const [round, client] of [hono, effect].entries()) {
        const flip = round % 2 === 0
        disposed.length = 0
        // 1) 只改 memory(记忆全景开关的写入形态):实例保持,不触发销毁
        expect((await client.request("http://localhost/session", { method: "POST", headers, body: "{}" })).status).toBe(200)
        const memoryOnly = await client.request("http://localhost/global/config", {
          method: "PATCH",
          headers,
          body: JSON.stringify({ memory: { enabled: flip } }),
        })
        expect(memoryOnly.status).toBe(200)
        await Bun.sleep(400)
        expect(disposed).toEqual([])
        // 2) 变更 memory 之外的字段:保持既有行为,销毁实例
        const other = await client.request("http://localhost/global/config", {
          method: "PATCH",
          headers,
          body: JSON.stringify({ snapshot: flip }),
        })
        expect(other.status).toBe(200)
        expect(await waitForDispose()).toBe(true)
      }
    } finally {
      GlobalBus.off("event", listener)
      if (backup) fs.writeFileSync(globalFile, backup)
      else fs.rmSync(globalFile, { force: true })
      await disposeAllInstances()
    }
  })

  test("keeps Effect HttpApi behind the feature flag", () => {
    Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = false
    expect(Server.backend()).toEqual({ backend: "hono", reason: "stable" })

    Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
    expect(Server.backend()).toEqual({ backend: "effect-httpapi", reason: "env" })
  })

  test("covers every generated OpenAPI route with Effect HttpApi contracts", async () => {
    const honoRoutes = openApiRouteKeys(await Server.openapiHono())
    const effectRoutes = openApiRouteKeys(effectOpenApi())

    expect(honoRoutes.filter((route) => !effectRoutes.includes(route))).toEqual([])
    // Fork (Octo) adds HttpApi-only routes that intentionally have no legacy Hono
    // counterpart: the /api/session surface plus studio generation/refresh,
    // insight, and artifact serve routes. Keep this list in sync when adding them.
    expect(effectRoutes.filter((route) => !honoRoutes.includes(route))).toEqual([
      "GET /api/session",
      "GET /api/session/{sessionID}/context",
      "GET /api/session/{sessionID}/message",
      "GET /artifact/serve",
      // DSH runtime plugin/command/tool surfaces are implemented only in the
      // Effect HttpApi tree; legacy Hono has no counterpart.
      "GET /experimental/runtime/plugins/events",
      "GET /experimental/runtime/session/{sessionID}/commands",
      "GET /experimental/runtime/session/{sessionID}/tools",
      "GET /insight/files",
      "GET /insight/sessions",
      "GET /studio/generations/{generationID}",
      "POST /api/session/{sessionID}/compact",
      "POST /api/session/{sessionID}/prompt",
      "POST /api/session/{sessionID}/wait",
      "POST /experimental/runtime/plugins",
      "POST /insight/chat-migration/preview",
      "POST /insight/chat-migration/run",
      "POST /insight/upload",
      "POST /insight/upload-folder",
      "POST /studio/generations/{generationID}/cancel",
      "POST /studio/generations/{generationID}/reboot",
      "POST /studio/generations/{generationID}/refresh",
      // workspace-upgrade is implemented only in the Effect HttpApi tree
      // (`httpapi/groups/workspace-upgrade.ts`); there is no legacy Hono route.
      "POST /workspace-upgrade/preview",
      "POST /workspace-upgrade/run",
    ])
  })

  test("matches generated OpenAPI route parameters", async () => {
    const hono = openApiParameters(await Server.openapiHono())
    const effect = openApiParameters(effectOpenApi())

    expect(
      Object.keys(hono)
        .filter((route) => JSON.stringify(hono[route]) !== JSON.stringify(effect[route]))
        .map((route) => ({ route, hono: hono[route], effect: effect[route] })),
    ).toEqual([])
  })

  test("matches generated OpenAPI request body shape", async () => {
    const hono = openApiRequestBodies(await Server.openapiHono())
    const effect = openApiRequestBodies(effectOpenApi())

    expect(
      Object.keys(hono)
        .filter((route) => hono[route] !== effect[route])
        .map((route) => ({ route, hono: hono[route], effect: effect[route] })),
    ).toEqual([])
  })

  test("matches SDK-affecting query parameter schemas", async () => {
    const effect = effectOpenApi()

    expect(parameterSchema({ spec: effect, path: "/session", method: "get", name: "roots" })).toEqual({
      anyOf: [{ type: "boolean" }, { type: "string", enum: ["true", "false"] }],
    })
    expect(parameterSchema({ spec: effect, path: "/session", method: "get", name: "start" })).toEqual({
      type: "number",
    })
    expect(parameterSchema({ spec: effect, path: "/find/file", method: "get", name: "limit" })).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 200,
    })
    expect(
      parameterSchema({ spec: effect, path: "/session/{sessionID}/message", method: "get", name: "limit" }),
    ).toEqual({
      type: "integer",
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    })
  })

  test("matches SDK-affecting request schema details", () => {
    const effect = effectOpenApi()
    const sessionUpdate = effect.paths["/session/{sessionID}"]?.patch?.requestBody
    const sessionUpdateSchema =
      typeof sessionUpdate === "object" && sessionUpdate && "content" in sessionUpdate
        ? sessionUpdate.content?.["application/json"]?.schema
        : undefined
    const sessionUpdateProperties = sessionUpdateSchema?.properties as Record<string, OpenApiSchema> | undefined
    const time = sessionUpdateProperties?.time
    expect(time?.properties?.archived).toEqual({ type: "number" })
  })

  // 历史条目的生成级文案快照列（会话删除后详情面板复原依赖）必须出现在公共 spec 里，
  // 否则 SDK 拿不到字段、HttpApi 编码时也会把它们剥掉。
  test("documents studio history text snapshot fields in the SDK spec", () => {
    const effect = effectOpenApi()
    const responseFields = (path: string, method: (typeof methods)[number]) => {
      const operation = effect.paths[path]?.[method] as
        | { responses?: Record<string, { content?: Record<string, { schema?: OpenApiSchema }> }> }
        | undefined
      return operation?.responses?.["200"]?.content?.["application/json"]?.schema?.properties ?? {}
    }
    const historyFields = ((responseFields("/studio/history", "get").items as { items?: OpenApiSchema })
      ?.items?.properties ?? {}) as Record<string, unknown>
    for (const name of [
      "prompt",
      "displayPrompt",
      "detailPrompt",
      "detailTitle",
      "model",
      "styleModel",
      "provider",
      "videoMode",
      "videoQualityMode",
      "toolAction",
      "isCustom",
    ]) {
      expect(historyFields[name], `studio history item field ${name}`).toBeDefined()
    }
    const generationFields = responseFields("/studio/generations/{generationID}", "get")
    expect(generationFields.styleModel, "generation result styleModel").toBeDefined()
    expect(generationFields.isCustom, "generation result isCustom").toBeDefined()
  })

  test("documents event routes as server-sent events", () => {
    const effect = effectOpenApi()

    expect(responseContentTypes({ spec: effect, path: "/event", method: "get", status: "200" })).toEqual([
      "text/event-stream",
    ])
    expect(responseContentTypes({ spec: effect, path: "/global/event", method: "get", status: "200" })).toEqual([
      "text/event-stream",
    ])
  })

  test("allows requests when auth is disabled", async () => {
    await using tmp = await tmpdir({ git: true })
    await Bun.write(`${tmp.path}/hello.txt`, "hello")

    const response = await app().request(fileUrl(), {
      headers: {
        "x-opencode-directory": tmp.path,
      },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ content: "hello" })
  })

  test("provides instance context to bridged handlers", async () => {
    await using tmp = await tmpdir({ git: true })

    const response = await app().request("/project/current", {
      headers: {
        "x-opencode-directory": tmp.path,
      },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ worktree: tmp.path })
  })

  test("requires credentials when auth is enabled", async () => {
    await using tmp = await tmpdir({ git: true })
    await Bun.write(`${tmp.path}/hello.txt`, "hello")

    const [missing, bad, good] = await Promise.all([
      app({ password: "secret" }).request(fileUrl(), {
        headers: { "x-opencode-directory": tmp.path },
      }),
      app({ password: "secret" }).request(fileUrl(), {
        headers: {
          authorization: authorization("opencode", "wrong"),
          "x-opencode-directory": tmp.path,
        },
      }),
      app({ password: "secret" }).request(fileUrl(), {
        headers: {
          authorization: authorization("opencode", "secret"),
          "x-opencode-directory": tmp.path,
        },
      }),
    ])

    expect(missing.status).toBe(401)
    expect(bad.status).toBe(401)
    expect(good.status).toBe(200)
  })

  test("accepts auth_token query credentials", async () => {
    await using tmp = await tmpdir({ git: true })
    await Bun.write(`${tmp.path}/hello.txt`, "hello")

    const response = await app({ password: "secret" }).request(
      fileUrl({ token: Buffer.from("opencode:secret").toString("base64") }),
      {
        headers: {
          "x-opencode-directory": tmp.path,
        },
      },
    )

    expect(response.status).toBe(200)
  })

  test("selects instance from query before directory header", async () => {
    await using header = await tmpdir({ git: true })
    await using query = await tmpdir({ git: true })
    await Bun.write(`${header.path}/hello.txt`, "header")
    await Bun.write(`${query.path}/hello.txt`, "query")

    const response = await app().request(fileUrl({ directory: query.path }), {
      headers: {
        "x-opencode-directory": header.path,
      },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ content: "query" })
  })

  test("serves global health from Effect HttpApi", async () => {
    const response = await app().request(`${GlobalPaths.health}?directory=/does/not/exist/opencode-test`)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ healthy: true })
  })

  test("serves global event stream from Effect HttpApi", async () => {
    const response = await app().request(GlobalPaths.event)
    if (!response.body) throw new Error("missing event stream body")
    const reader = response.body.getReader()
    const chunk = await reader.read()
    await reader.cancel()

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(new TextDecoder().decode(chunk.value)).toContain("server.connected")
  })

  test("serves control log from Effect HttpApi", async () => {
    const response = await app().request(ControlPaths.log, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "httpapi-test", level: "info", message: "hello" }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toBe(true)
  })

  test("validates control auth without falling through to 404", async () => {
    const response = await app().request(ControlPaths.auth.replace(":providerID", "test"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "api" }),
    })

    expect(response.status).toBe(400)
  })

  test("validates global upgrade without invoking installers", async () => {
    const response = await app().request(GlobalPaths.upgrade, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ success: false })
  })

  test("keeps legacy compat paths working while hiding them from OpenAPI", async () => {
    await using tmp = await tmpdir({ git: true })

    // Pre-rename file-write path still writes.
    const write = await app().request("/content", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
      body: JSON.stringify({ path: `${tmp.path}/legacy.txt`, content: "legacy" }),
    })
    expect(write.status).toBe(200)
    expect(await write.json()).toMatchObject({ ok: true })
    expect(await Bun.file(`${tmp.path}/legacy.txt`).text()).toBe("legacy")

    // `filePath` is accepted as an alias for `commentFilePath`.
    const alias = await app().request("/comment/file?sessionId=s&filePath=foo.html", {
      headers: { "x-opencode-directory": tmp.path },
    })
    expect(alias.status).toBe(200)
    expect(await alias.json()).toMatchObject({ comments: [] })

    // Both legacy paths stay out of the public OpenAPI/SDK surface.
    const effect = effectOpenApi()
    expect(effect.paths["/content"]).toBeUndefined()
    expect(effect.paths["/comment/file/{commentId}"]).toBeUndefined()
    // `filePath` is accepted at runtime but hidden from the SDK; `commentFilePath`
    // is the documented (and required) field.
    expect(parameterSchema({ spec: effect, path: "/comment/file", method: "get", name: "filePath" })).toBeUndefined()
    expect(parameterSchema({ spec: effect, path: "/comment/file", method: "get", name: "commentFilePath" })).toEqual({
      type: "string",
    })
  })
})
