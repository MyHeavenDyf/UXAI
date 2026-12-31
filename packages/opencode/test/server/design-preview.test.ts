import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { expect } from "bun:test"
import { Config, ConfigProvider, Effect, Layer } from "effect"
import { HttpClient, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { link, rename, symlink } from "node:fs/promises"
import path from "node:path"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Project } from "@/project/project"
import { DesignPreview } from "@/server/routes/instance/design-preview"
import { ExperimentalHttpApiServer } from "@/server/routes/instance/httpapi/server"
import { Server } from "@/server/server"
import { maskPreviewTicket, previewTicketPath } from "@/server/shared/design-preview-ticket"
import { importOctoDesign, workspaceKey } from "@/session/octo-design-import"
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
  it.live(`${backend} authenticates a sandboxed iframe and its assets with a scoped preview ticket`, () =>
    Effect.gen(function* () {
      const password = "preview-test"
      if (backend === "Hono") {
        const original = Flag.OPENCODE_SERVER_PASSWORD
        yield* Effect.addFinalizer(() => Effect.sync(() => { Flag.OPENCODE_SERVER_PASSWORD = original }))
        Flag.OPENCODE_SERVER_PASSWORD = password
      }
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ OPENCODE_SERVER_PASSWORD: password }))
      const server: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(routes(backend), {
        disableListenLog: true,
        disableLogger: true,
      })
      yield* Layer.build(server.pipe(Layer.provide(config)))
      const dir = yield* tmpdirScoped({ git: true })
      yield* Project.use.fromDirectory(dir)
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create().pipe(provideInstance(dir))
      const root = path.join(dir, ".octo", sessionID, "outputs", "D2C_page")
      yield* write(path.join(root, ".octo-d2c.json"), JSON.stringify({ sessionID, kind: "html", id: "abcdef012345" }))
      yield* write(path.join(root, "index.html"), "<html>page</html>")
      yield* write(path.join(root, "js/main.mjs"), "export default 1")
      const route = `/artifact/d2c/session/${sessionID}/D2C_page/index.html?check=1`
      expect((yield* HttpClient.get(route)).status).toBe(401)
      const headers = { Authorization: "Basic " + btoa("opencode:" + password) }
      const result = yield* HttpClient.get(route, { headers })
      expect(result.status).toBe(200)
      const { ticket } = (yield* result.json) as { ticket: string }
      expect(ticket).toMatch(/^[a-f0-9-]{36}$/)
      const entry = "/artifact/d2c/t/" + ticket + "/"
      expect((yield* HttpClient.get(entry + "index.html?v=1")).status).toBe(200)
      expect(yield* (yield* HttpClient.get(entry + "js/main.mjs")).text).toBe("export default 1")
      expect((yield* HttpClient.get(entry + "index.html?check=1")).status).toBe(401)
      expect((yield* HttpClient.get(entry + "index.html?directory=other")).status).toBe(401)
      expect((yield* HttpClient.get(entry.replace(ticket, crypto.randomUUID()) + "index.html")).status).toBe(401)
      expect((yield* HttpClient.get(entry + "../D2C_elsewhere/index.html")).status).toBe(401)
      expect((yield* HttpClient.get(entry + ".octo-d2c.json")).status).toBe(404)
      const page = new URL(entry + "index.html", "http://localhost")
      expect(maskPreviewTicket(page.pathname)).toBe("/artifact/d2c/t/***/index.html")
      expect(previewTicketPath(page, { password: "rotated" })).toBeUndefined()
      expect(previewTicketPath(page, { password }, Date.now() + 3_600_000)).toBeUndefined()
    }),
  )

  it.live(`${backend} serves only marked imports and keeps project copies after deleting the source session`, () =>
    Effect.gen(function* () {
      const server: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(routes(backend), {
        disableListenLog: true,
        disableLogger: true,
      })
      yield* Layer.build(server)
      // Non-Git workspaces share the global project and lose their last directory row on session deletion.
      const dir = yield* tmpdirScoped({ git: false })
      yield* Project.use.fromDirectory(dir)
      const build = `/artifact/d2c/output/${base64Encode(dir)}/build/index.html`
      yield* write(path.join(dir, "output/build/index.html"), "ordinary build")
      expect(yield* (yield* HttpClient.get(build + "?check=1")).json).toEqual({ kind: "plain" })
      expect((yield* HttpClient.get(build)).status).toBe(404)
      if (backend === "Effect") {
        const url = "/artifact/serve?" + new URLSearchParams({ directory: dir, path: "output/build/index.html", scope: "project" })
        const page = yield* HttpClient.get(url)
        expect(page.status).toBe(200)
        expect(yield* page.text).toContain("ordinary build")
        yield* write(path.join(dir, "output/build/.octo-d2c.json"), "invalid")
        expect((yield* HttpClient.get(url)).status).toBe(404)
      }
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create().pipe(provideInstance(dir))
      const source = path.join(dir, ".octo", "AbCd1234", "设计 示例")
      const files = {
        "index.html": '<html><head><link rel="stylesheet" href="css/app.css">' +
          '<script src="https://example.org/tailwindcss-3-4-17/index.js"></script></head><body>ok</body></html>',
        "css/app.css": 'body{background:url("../assets/图.png")}',
        "js/main.MJS": "export default 1",
        "assets/图.png": "png",
        "assets/icons/menu.svg": "<svg/>",
        "assets/font.woff2": "woff2",
        "assets/clip.mp4": "0123456789",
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
        if (backend === "Effect") {
          // Renaming the HTML entry must not opt a marked copy into ordinary same-origin rendering.
          const plain = (name: string) => {
            const query = new URLSearchParams({ directory: dir, path: path.relative(dir, path.join(root, name)), scope: "project" })
            return HttpClient.get("/artifact/serve?" + query)
          }
          expect((yield* plain("css/app.css")).status).toBe(200)
          expect((yield* plain("index.html")).status).toBe(404)
          const reopened = new URLSearchParams({ directory: root, path: "index.html", scope: "project" })
          expect((yield* HttpClient.get("/artifact/serve?" + reopened)).status).toBe(404)
          expect((yield* plain("assets/icons/menu.svg")).status).toBe(404)
          const svg = yield* request("assets/icons/menu.svg")
          expect(svg.status).toBe(200)
          expect(svg.headers["content-security-policy"]).toContain("sandbox")
          yield* write(path.join(root, "../unmarked/assets/menu.svg"), "<svg/>")
          expect((yield* plain("../unmarked/assets/menu.svg")).status).toBe(200)
          if (process.platform !== "win32") {
            yield* Effect.promise(() => symlink(path.join(root, "assets/icons/menu.svg"), path.join(root, "../unmarked/menu.svg")))
            expect((yield* plain("../unmarked/menu.svg")).status).toBe(404)
          }
          yield* write(path.join(root, "Renamed.html"), "<html>renamed</html>")
          expect((yield* plain("Renamed.html")).status).toBe(404)
        }
        const renamed = path.join(root, "../Renamed")
        yield* Effect.promise(() => rename(root, renamed))
        expect(yield* (yield* request("../Renamed/index.html?check=1")).json).toEqual({ kind: "design" })
        expect((yield* request("../Renamed/index.html")).headers["content-security-policy"]).toContain("sandbox allow-scripts;")
        expect((yield* request("../Renamed/assets/图.png")).status).toBe(200)
        yield* Effect.promise(() => rename(renamed, root))
        expect(yield* (yield* request("index.html?check=1")).json).toEqual({ kind: "design" })
        expect((yield* request("../D2C_missing/index.html?check=1")).status).toBe(404)
        yield* write(path.join(root, "../D2C_other/index.html"), "unmarked")
        expect((yield* request("../D2C_other/index.html")).status).toBe(404)
        expect(yield* (yield* request("../D2C_other/index.html?check=1")).json).toEqual({ kind: "plain" })
        if (process.platform !== "win32") {
          yield* write(path.join(root, "../Report: Draft/index.html"), "ordinary")
          expect(yield* (yield* request("../Report%3A%20Draft/index.html?check=1")).json).toEqual({ kind: "plain" })
          yield* Effect.promise(() => symlink("Report: Draft", path.join(root, "../build-link")))
          expect(yield* (yield* request("../build-link/index.html?check=1")).json).toEqual({ kind: "plain" })
          expect((yield* request("../build-link/index.html")).status).toBe(404)
        }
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
          expect((yield* request("index.html?desktop=" + base64Encode(dir))).status).toBe(200)
          // A self-declared workspace hash alone does not register an arbitrary directory.
          const unknown = yield* tmpdirScoped({ git: false })
          const fake = path.join(unknown, "output", folder)
          yield* write(path.join(fake, "index.html"), "unknown")
          yield* write(path.join(fake, ".octo-d2c.json"), JSON.stringify({ ...JSON.parse(tag), workspace: workspaceKey(unknown) }))
          expect((yield* request(`/artifact/d2c/output/${base64Encode(unknown)}/${folder}/index.html`)).status).toBe(404)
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
        expect(page.headers["content-security-policy"]).not.toContain("example.org")
        expect(page.headers["content-security-policy"]).toContain("default-src 'self' data: blob:; script-src 'self' 'unsafe-inline';")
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
        const clip = new URL("assets/clip.mp4", entry).pathname
        const seek = (range: string) => HttpClient.get(clip + desktop, { headers: { range } })
        const media = yield* seek("bytes=2-4")
        expect(media.status).toBe(206)
        expect(media.headers["content-range"]).toBe("bytes 2-4/10")
        expect(media.headers["content-length"]).toBe("3")
        expect(media.headers["content-type"]).toBe("video/mp4")
        expect(yield* media.text).toBe("234")
        expect(yield* (yield* seek("bytes=8-")).text).toBe("89")
        expect(yield* (yield* seek("bytes=-3")).text).toBe("789")
        expect((yield* seek("bytes=10-")).status).toBe(416)
        const full = yield* HttpClient.get(clip)
        expect(full.headers["accept-ranges"]).toBe("bytes")
        expect(yield* full.text).toBe("0123456789")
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
        expect((yield* seek("bytes=0-1")).status).toBe(404)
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
