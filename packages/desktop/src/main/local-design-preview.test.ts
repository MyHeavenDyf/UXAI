import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localDesignPreview } from "./local-design-preview"

test("local D2C requests use the verified workspace, sidecar MIME and sandbox without changing ordinary HTML", async () => {
  const folder = "已改名的首页 (2)"
  const csp = "sandbox allow-scripts; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (request.headers.get("Authorization") !== "Basic " + btoa("opencode:test") || url.searchParams.get("desktop") !== key)
        return new Response(null, { status: 403 })
      const path = decodeURIComponent(url.pathname)
      if (path === `/artifact/d2c/output/${key}/${folder}/index.html`) {
        if (url.searchParams.get("check") === "1") return Response.json({ kind: "design" })
        return new Response("verified", { headers: { "Content-Type": "text/html", "Content-Security-Policy": csp } })
      }
      if (path === `/artifact/d2c/session/ses_one/${folder}/js/main.mjs`)
        return new Response("module", { headers: { "Content-Type": "application/javascript", "Content-Security-Policy": csp } })
      if (path === `/artifact/d2c/output/${key}/${folder}/img/photo.png`)
        return new Response("image", { headers: { "Content-Type": "image/png", "Content-Security-Policy": csp } })
      if (path.endsWith("/clip.mp4") && request.headers.get("Range") === "bytes=2-4")
        return new Response("234", { status: 206, headers: { "Content-Range": "bytes 2-4/10", "Content-Security-Policy": csp } })
      if (path.endsWith("/redirect.js")) return Response.redirect(new URL("main.mjs" + url.search, url))
      return new Response(null, { status: 404 })
    },
  })
  const cfg = { port: server.port, password: "test" }
  const root = await mkdtemp(join(tmpdir(), "octo-preview-"))
  const key = Buffer.from(root).toString("base64url")
  const project = join(root, "output", folder)
  const session = join(root, ".octo", "ses_one", "outputs", folder)
  const html = join(project, "index.html")
  try {
    await Bun.write(html, "ordinary")
    expect(await localDesignPreview(html, false, cfg)).toBeUndefined()
    expect(await (await localDesignPreview(html, true, cfg))?.json()).toEqual({ kind: "plain" })
    await Bun.write(join(project, ".octo-d2c.json"), "{}")
    await Bun.write(join(session, ".octo-d2c.json"), "{}")
    const probe = await (await localDesignPreview(html, true, cfg))!.json()
    expect(probe.kind).toBe("design")
    const host = `local://${probe.ticket}.d2c`
    const load = (name: string) => localDesignPreview("", false, cfg, new Request(new URL(name, host + "/index.html")))
    const page = await load("index.html")
    expect(await page?.text()).toBe("verified")
    expect(page?.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts; default-src " + host)
    expect(page?.headers.get("Content-Security-Policy")).toContain("script-src " + host)
    expect(await (await load("img/photo.png"))?.text()).toBe("image")
    expect((await load("../other.png"))?.status).toBe(404)
    expect((await load("local://unknown.d2c/index.html"))?.status).toBe(404)
    expect((await localDesignPreview(html, false, cfg))?.status).toBe(404)
    const script = await localDesignPreview(join(session, "js", "main.mjs"), false, cfg)
    expect(script?.headers.get("Content-Type")).toBe("application/javascript")
    const request = new Request("local:///clip.mp4", { headers: { Range: "bytes=2-4" } })
    const media = await localDesignPreview(join(session, "clip.mp4"), false, cfg, request)
    expect(media?.status).toBe(206)
    expect(media?.headers.get("Content-Range")).toBe("bytes 2-4/10")
    expect(await media?.text()).toBe("234")
    expect((await localDesignPreview(join(session, "js", "redirect.js"), false, cfg))?.ok).toBe(false)
    expect((await localDesignPreview(join(session, "index.html"), false, cfg))?.status).toBe(404)
    expect((await localDesignPreview(html, false, null))?.ok).toBe(false)
    const renamed = join(project, "home.html")
    await rename(html, renamed)
    expect((await localDesignPreview(renamed, true, cfg))?.status).toBe(404)
    await rename(renamed, html)
    const ordinary = join(root, "home.html")
    await Bun.write(ordinary, "ordinary")
    expect(await (await localDesignPreview(ordinary, true, cfg))?.json()).toEqual({ kind: "plain" })
    const moved = join(root, "output", "archive", folder)
    await mkdir(join(root, "output", "archive"))
    await rename(project, moved)
    const entry = join(moved, "index.html")
    expect((await localDesignPreview(entry, false, cfg))?.status).toBe(404)
    expect((await localDesignPreview(entry, true, cfg))?.status).toBe(404)
    await Bun.write(join(moved, "assets/menu.svg"), "<svg/>")
    expect((await localDesignPreview(join(moved, "assets/menu.svg"), false, cfg))?.status).toBe(404)
    if (process.platform !== "win32") {
      await symlink(entry, join(root, "shortcut.html"))
      expect((await localDesignPreview(join(root, "shortcut.html"), false, cfg))?.status).toBe(404)
      const broken = join(root, "output", "D2C_broken")
      await Bun.write(join(broken, "index.html"), "untrusted")
      await symlink("missing", join(broken, ".octo-d2c.json"))
      expect((await localDesignPreview(join(broken, "index.html"), true, cfg))?.status).toBe(404)
    }
  } finally {
    server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})
