import { afterEach, describe, expect, test } from "bun:test"
import { link, symlink } from "node:fs/promises"
import path from "node:path"
import { Flag } from "@opencode-ai/core/flag/flag"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Server } from "@/server/server"
import { importOctoDesign } from "@/session/octo-design-import"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI
afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await disposeAllInstances()
  await resetDatabase()
})

for (const effect of [false, true]) {
  describe(effect ? "Effect design preview" : "Hono design preview", () => {
    test("resolves relative assets within the marked session or project import only", async () => {
      await using tmp = await tmpdir({ git: true })
      Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = effect
      const client = effect ? Server.Default().app : Server.Legacy().app
      const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
      const created = await client.request("http://localhost/session", { method: "POST", headers, body: "{}" })
      expect(created.status).toBe(200)
      const { id: sessionID }: { id: string } = await created.json()
      const source = path.join(tmp.path, ".octo", "AbCd1234", "设计 示例")
      const files = {
        "index.html": '<html><head><link rel="stylesheet" href="css/app.css"></head><body>ok</body></html>',
        "css/app.css": 'body{background:url("../assets/图.png")}',
        "js/main.MJS": "export default 1",
        "assets/图.png": "png",
        "assets/font.woff2": "woff2",
        "assets/metadata.json": "{}",
      }
      for (const [name, content] of Object.entries(files)) await Bun.write(path.join(source, name), content)
      for (const scope of ["session", "project"] as const) {
        const preview = await importOctoDesign({
          sessionID, scope, directory: tmp.path, messageID: "msg_1", pending: new Map(),
          input: { input: "##AbCd1234##", projectRoot: tmp.path },
          text: [
            "# 设计稿下载完成（分享口令模式）",
            "| 来源 | 分享口令 AbCd1234（原始压缩包: export.zip） |",
            `| 文件数 | ${Object.keys(files).length} |`,
            "保存的文件：",
            ...Object.keys(files).map((name) => "- `" + path.join(source, name) + "`"),
          ].join("\n"),
        })
        if (!preview) throw new Error("Missing design preview")
        const id = preview.id
        const folder = path.basename(path.dirname(preview.path))
        const key = scope === "session" ? sessionID : base64Encode(tmp.path)
        const root = scope === "session"
          ? path.join(tmp.path, ".octo", key, "outputs", folder)
          : path.join(tmp.path, "output", folder)
        const route = scope === "session" ? "session" : "output"
        const entry = new URL(`http://localhost/artifact/d2c/${route}/${key}/${folder}/index.html`)
        // Iframe subresources do not inherit the SDK directory header or query string.
        const request = (name: string) => client.request(new URL(name, entry))
        const marker = path.join(root, ".octo-d2c.json")
        if (scope === "project") {
          expect(preview.path).toBe("output/D2C_设计 示例/index.html")
          const oldKey = sessionID.slice(4, 16)
          const oldFolder = `设计 示例-${id}`
          const oldDir = path.join(tmp.path, "output", oldKey, oldFolder)
          await Bun.write(path.join(oldDir, ".octo-d2c.json"), JSON.stringify({ sessionID, id, kind: "html" }))
          await Bun.write(path.join(oldDir, "index.html"), "legacy")
          const legacy = new URL(`/artifact/d2c/project/${oldKey}/${oldFolder}/index.html`, entry)
          expect(await (await client.request(legacy)).text()).toContain("legacy")
          await Bun.write(path.join(tmp.path, "output/D2C_other/index.html"), "unmarked")
          expect((await request("../D2C_other/index.html")).status).toBe(404)
          // A valid marker copied from another workspace cannot grant access here.
          await using other = await tmpdir({ git: true })
          const created = await client.request("http://localhost/session", {
            method: "POST", headers: { ...headers, "x-opencode-directory": other.path }, body: "{}",
          })
          expect(created.status).toBe(200)
          const foreign = path.join(other.path, "output", folder)
          await Bun.write(path.join(foreign, ".octo-d2c.json"), await Bun.file(marker).text())
          await Bun.write(path.join(foreign, "index.html"), "other workspace")
          const otherEntry = new URL(`/artifact/d2c/output/${base64Encode(other.path)}/${folder}/index.html`, entry)
          expect((await client.request(otherEntry)).status).toBe(404)
        }
        expect((await request("../other-0123456789ab/index.html")).status).toBe(404)
        const page = await request("index.html")
        expect(page.status).toBe(200)
        expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts;")
        expect(await page.text()).toContain('href="css/app.css"')
        const css = new URL("css/app.css", entry)
        expect(await (await client.request(css)).text()).toContain("../assets/图.png")
        expect(await (await client.request(new URL("../assets/图.png?v=1", css))).text()).toBe("png")
        const font = await client.request(new URL("assets/font.woff2", entry), { headers: { Origin: "null" } })
        expect(font.headers.get("content-type")).toBe("font/woff2")
        expect(font.headers.get("access-control-allow-origin")).toBe("null")
        const script = await request("js/main.MJS")
        expect(script.headers.get("content-type")).toBe("application/javascript")
        expect(await script.text()).toBe(files["js/main.MJS"])
        expect((await request("assets/metadata.json")).status).toBe(404)
        expect((await request(".octo-d2c.json")).status).toBe(404)
        expect((await request("assets/..%2F..%2Fsecret.png")).status).toBe(404)
        await symlink(tmp.path, path.join(root, "outside"), "junction")
        await Bun.write(path.join(tmp.path, "secret.png"), "outside")
        expect((await request("outside/secret.png")).status).toBe(404)
        await link(path.join(tmp.path, "secret.png"), path.join(root, "private.png"))
        expect((await request("private.png")).status).toBe(404)
        await Bun.write(marker, JSON.stringify({ sessionID: "ses_other", id, kind: "html" }))
        expect((await request("assets/图.png")).status).toBe(404)
        await Bun.write(marker, JSON.stringify({ sessionID, id, kind: "image" }))
        await Bun.write(path.join(root, "screenshot.png"), "screenshot")
        expect((await request("screenshot.png")).status).toBe(404)
        expect((await request("index.html")).status).toBe(404)
        expect((await request("assets/图.png")).status).toBe(404)
      }
    })
  })
}
