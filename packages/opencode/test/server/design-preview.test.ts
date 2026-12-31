import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { expect } from "bun:test"
import { Config, Effect, Layer } from "effect"
import { HttpClient, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { link, symlink } from "node:fs/promises"
import path from "node:path"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Project } from "@/project/project"
import { DesignPreview } from "@/server/routes/instance/design-preview"
import { ExperimentalHttpApiServer } from "@/server/routes/instance/httpapi/server"
import { Server } from "@/server/server"
import { importOctoDesign } from "@/session/octo-design-import"
import { Session } from "@/session/session"
import { resetDatabase } from "../fixture/db"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    NodeHttpServer.layerTest,
    NodeServices.layer,
    Project.defaultLayer,
    Session.defaultLayer,
    Layer.effectDiscard(Effect.acquireRelease(Effect.promise(resetDatabase), () => Effect.promise(resetDatabase))),
  ),
)

// Mount the production handlers explicitly so neither test changes the global backend flag.
function routes(backend: "Hono" | "Effect") {
  if (backend === "Effect")
    return ExperimentalHttpApiServer.routes.pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
  const app = Server.Legacy().app
  return HttpRouter.add("GET", DesignPreview.route, (req) =>
    HttpServerRequest.toWeb(req).pipe(
      Effect.flatMap((request) => Effect.promise(async () => app.fetch(request))),
      Effect.map(HttpServerResponse.fromWeb),
    ),
  )
}

const write = (file: string, content: string) => Effect.promise(() => Bun.write(file, content))

for (const backend of ["Hono", "Effect"] as const) {
  it.live(`${backend} serves only marked imports and keeps project copies after deleting the source session`, () =>
    Effect.gen(function* () {
      const server: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(routes(backend), {
        disableListenLog: true,
        disableLogger: true,
      })
      yield* Layer.build(server)
      const dir = yield* tmpdirScoped({ git: true })
      yield* Project.use.fromDirectory(dir)
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create().pipe(provideInstance(dir))
      const source = path.join(dir, ".octo", "AbCd1234", "设计 示例")
      const files = {
        "index.html": '<html><head><link rel="stylesheet" href="css/app.css"></head><body>ok</body></html>',
        "css/app.css": 'body{background:url("../assets/图.png")}',
        "js/main.MJS": "export default 1",
        "assets/图.png": "png",
        "assets/font.woff2": "woff2",
        "assets/metadata.json": "{}",
      }
      for (const [name, content] of Object.entries(files)) yield* write(path.join(source, name), content)
      for (const scope of ["session", "project"] as const) {
        const preview = yield* Effect.promise(() =>
          importOctoDesign({
            sessionID,
            scope,
            directory: dir,
            messageID: "msg_1",
            pending: new Map(),
            input: { input: "##AbCd1234##", projectRoot: dir },
            text: [
              "# 设计稿下载完成（分享口令模式）",
              "| 来源 | 分享口令 AbCd1234（原始压缩包: export.zip） |",
              `| 文件数 | ${Object.keys(files).length} |`,
              "保存的文件：",
              ...Object.keys(files).map((name) => "- `" + path.join(source, name) + "`"),
            ].join("\n"),
          }),
        )
        if (!preview) throw new Error("Missing design preview")
        const id = preview.id
        const folder = path.basename(path.dirname(preview.path))
        expect(folder).toBe("D2C_设计 示例")
        expect(preview.path).toBe(scope === "project" ? "output/D2C_设计 示例/index.html" : "D2C_设计 示例/index.html")
        const key = scope === "session" ? sessionID : base64Encode(dir)
        const root =
          scope === "session" ? path.join(dir, ".octo", key, "outputs", folder) : path.join(dir, "output", folder)
        const route = scope === "session" ? "session" : "output"
        const entry = new URL(`http://localhost/artifact/d2c/${route}/${key}/${folder}/index.html`)
        // Iframe subresources do not inherit the SDK directory header or query string.
        const request = (name: string) => {
          const url = new URL(name, entry)
          return HttpClient.get(url.pathname + url.search)
        }
        const marker = path.join(root, ".octo-d2c.json")
        const tag = yield* Effect.promise(() => Bun.file(marker).text())
        expect(yield* (yield* request("index.html?check=1")).json).toEqual({ kind: "design" })
        expect((yield* request("../D2C_missing/index.html?check=1")).status).toBe(404)
        yield* write(path.join(root, "../D2C_other/index.html"), "unmarked")
        expect((yield* request("../D2C_other/index.html")).status).toBe(404)
        expect(yield* (yield* request("../D2C_other/index.html?check=1")).json).toEqual({ kind: "plain" })
        yield* write(path.join(root, "../D2C_other/.octo-d2c.json"), "invalid")
        expect((yield* request("../D2C_other/index.html?check=1")).status).toBe(404)
        if (scope === "project") {
          yield* write(marker, JSON.stringify({ ...JSON.parse(tag), workspace: "other" }))
          expect((yield* request("index.html?check=1")).status).toBe(404)
          yield* write(marker, JSON.stringify({ sessionID, id, kind: "html" }))
          expect((yield* request("index.html")).status).toBe(200)
          yield* write(marker, tag)
          const peer = yield* sessions.create().pipe(provideInstance(dir))
          const sessionEntry = `/artifact/d2c/session/${sessionID}/${folder}/index.html`
          expect((yield* request(sessionEntry)).status).toBe(200)
          yield* sessions.remove(sessionID).pipe(provideInstance(dir))
          expect((yield* request("index.html")).status).toBe(200)
          expect((yield* request("css/app.css")).status).toBe(200)
          expect((yield* request(sessionEntry)).status).toBe(404)
          yield* sessions.remove(peer.id).pipe(provideInstance(dir))
          expect((yield* request("index.html")).status).toBe(200)
          // A valid marker copied from another workspace cannot grant access here.
          const other = yield* tmpdirScoped({ git: true })
          yield* Project.use.fromDirectory(other)
          const foreign = path.join(other, "output", folder)
          const foreignEntry = `/artifact/d2c/output/${base64Encode(other)}/${folder}/index.html`
          yield* write(path.join(foreign, "index.html"), "other workspace")
          expect(yield* (yield* request(foreignEntry + "?check=1")).json).toEqual({ kind: "plain" })
          yield* write(path.join(foreign, ".octo-d2c.json"), tag)
          expect((yield* request(foreignEntry)).status).toBe(404)
          expect((yield* request(foreignEntry + "?check=1")).status).toBe(404)
          yield* Project.use.fromDirectory(dir)
        }
        const page = yield* request("index.html")
        expect(page.status).toBe(200)
        expect(page.headers["content-security-policy"]).toContain("sandbox allow-scripts;")
        expect(yield* page.text).toContain('href="css/app.css"')
        expect(yield* (yield* request("css/app.css")).text).toContain("../assets/图.png")
        expect(yield* (yield* request("css/../assets/图.png?v=1")).text).toBe("png")
        const font = yield* HttpClient.get(new URL("assets/font.woff2", entry).pathname, {
          headers: { Origin: "null" },
        })
        expect(font.headers["content-type"]).toBe("font/woff2")
        expect(font.headers["access-control-allow-origin"]).toBe("null")
        const script = yield* request("js/main.MJS")
        expect(script.headers["content-type"]).toBe("application/javascript")
        expect(yield* script.text).toBe(files["js/main.MJS"])
        expect((yield* request("assets/metadata.json")).status).toBe(404)
        expect((yield* request(".octo-d2c.json")).status).toBe(404)
        expect((yield* request("assets/..%2F..%2Fsecret.png")).status).toBe(404)
        yield* Effect.promise(() => symlink(dir, path.join(root, "outside"), "junction"))
        const desktop = "?desktop=" + base64Encode(path.join(root, "outside"))
        const local = yield* request("index.html" + desktop)
        expect(local.headers["content-security-policy"]).toContain("sandbox allow-scripts;")
        expect(yield* local.text).toBe(files["index.html"])
        expect(yield* (yield* request("index.html" + desktop + "&check=1")).json).toEqual({ kind: "design" })
        expect((yield* request("js/main.MJS" + desktop)).headers["content-type"]).toBe("application/javascript")
        const wrong = "?desktop=" + base64Encode(root)
        expect((yield* request("index.html" + wrong + "&check=1")).status).toBe(404)
        expect((yield* request("index.html" + wrong)).status).toBe(404)
        expect((yield* request("js/main.MJS" + wrong)).status).toBe(404)
        yield* write(path.join(dir, "secret.png"), "outside")
        expect((yield* request("outside/secret.png")).status).toBe(404)
        yield* Effect.promise(() => link(path.join(dir, "secret.png"), path.join(root, "private.png")))
        expect((yield* request("private.png")).status).toBe(404)
        yield* write(marker, JSON.stringify({ sessionID: "ses_other", id, kind: "html" }))
        expect((yield* request("assets/图.png")).status).toBe(404)
        expect((yield* request("index.html?check=1")).status).toBe(404)
        yield* write(marker, JSON.stringify({ sessionID, id, kind: "image" }))
        yield* write(path.join(root, "screenshot.png"), "screenshot")
        expect((yield* request("screenshot.png")).status).toBe(404)
        expect((yield* request("index.html")).status).toBe(404)
        expect((yield* request("assets/图.png")).status).toBe(404)
        yield* write(marker, tag)
      }
    }),
  )
}
