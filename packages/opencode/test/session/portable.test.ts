import { describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { lstat, symlink } from "node:fs/promises"
import JSZip from "jszip"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { AppRuntime } from "@/effect/app-runtime"
import { eq } from "@/storage/db"
import * as Database from "@/storage/db"
import { MessageV2 } from "@/session/message-v2"
import { createAttachmentManager } from "@/attachment/attachment"
import { attachmentRoot } from "@/attachment/attachment-path"
import {
  exportPortableSession,
  importPortableSession,
  isPortableSessionFile,
  remapPart,
  sharePortableSession,
} from "@/session/portable"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { Todo } from "@/session/todo"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { listStudioHistoryMedia, generationHistorySnapshot } from "@/studio/studio-history-service"
import { createAttachmentGC } from "@/attachment/attachment-gc"
import { StudioHistoryExcludedTable, StudioHistoryTable } from "@/studio/studio-history.sql"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

const runSession = <A>(fn: (service: Session.Interface) => Effect.Effect<A, unknown>) =>
  AppRuntime.runPromise(Session.Service.use(fn))

const runTodo = <A>(fn: (service: Todo.Interface) => Effect.Effect<A>) => AppRuntime.runPromise(Todo.Service.use(fn))

describe("portable session", () => {
  test("V2 carries embedded Studio thumbnail assets and grants the imported session", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const bytes = Buffer.from([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80])
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Studio asset", agent: "octo_studio" }))
        const messageID = MessageID.ascending()
        await runSession((svc) =>
          svc.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            agent: "octo_studio",
            time: { created: 1 },
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          }),
        )
        const manager = createAttachmentManager({ root: attachmentRoot() })
        const asset = await manager.ingestBytes(bytes, "image/webp")
        manager.grant(asset.id, session.id)
        await runSession((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            sessionID: session.id,
            messageID,
            type: "tool",
            tool: "studio",
            callID: "thumbnail",
            state: {
              status: "completed",
              input: {},
              output: JSON.stringify({
                media: [{ kind: "image", url: "https://example.com/original.png", thumbnailAssetID: asset.id }],
              }),
              title: "Studio",
              metadata: {},
              time: { start: 1, end: 2 },
            },
          }),
        )
        return {
          assetID: asset.id,
          legacy: (
            await AppRuntime.runPromise(
              exportPortableSession({
                sessionID: session.id,
                output: path.join(source.path, "studio-assets-v1.zip"),
                compatibility: "v1",
              }),
            )
          ).output,
          output: (
            await AppRuntime.runPromise(
              exportPortableSession({ sessionID: session.id, output: path.join(source.path, "studio-assets.zip") }),
            )
          ).output,
        }
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    expect(manifest.assets).toHaveLength(1)
    expect(Buffer.from(await zip.file(manifest.assets[0].blob)!.async("uint8array"))).toEqual(bytes)
    const legacyZip = await JSZip.loadAsync(await Bun.file(exported.legacy).arrayBuffer())
    const legacyManifest = JSON.parse(await legacyZip.file("manifest.json")!.async("string"))
    expect(legacyManifest.version).toBe(1)
    expect(JSON.stringify(legacyManifest)).not.toContain("thumbnailAssetID")
    expect(JSON.stringify(legacyManifest)).toContain("https://example.com/original.png")
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const legacy = await AppRuntime.runPromise(importPortableSession(exported.legacy))
        const legacyMessages = await runSession((svc) => svc.messages({ sessionID: legacy.sessionID }))
        expect(JSON.stringify(legacyMessages)).not.toContain("thumbnailAssetID")
        const imported = await AppRuntime.runPromise(importPortableSession(exported.output))
        const content = await createAttachmentManager({ root: attachmentRoot() }).read({
          assetID: exported.assetID,
          sessionID: imported.sessionID,
        })
        expect(content.bytes).toEqual(bytes)
        const history = Database.use((db) =>
          db.select().from(StudioHistoryTable).where(eq(StudioHistoryTable.thumbnail_asset_id, exported.assetID)).get(),
        )
        if (!history) throw new Error("Imported thumbnail history owner missing")
        expect(generationHistorySnapshot(target.path, history.generation_id)?.images[0]?.thumbnailAssetID).toBe(
          exported.assetID,
        )
        const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
        const tool = messages.flatMap((message) => message.parts).find((part) => part.type === "tool")
        expect(tool?.type === "tool" && tool.state.status === "completed" ? tool.state.attachments : []).toBeUndefined()
        await runSession((svc) => svc.remove(imported.sessionID))
        expect(
          await createAttachmentGC({ root: attachmentRoot(), graceMs: 1 }).collect({ now: Date.now() + 100 }),
        ).not.toContain(exported.assetID)
        const before = await runSession((svc) => svc.list())
        manifest.assets = []
        zip.file("manifest.json", JSON.stringify(manifest))
        const missing = path.join(target.path, "missing-thumbnail.zip")
        await Bun.write(missing, await zip.generateAsync({ type: "uint8array" }))
        await expect(AppRuntime.runPromise(importPortableSession(missing))).rejects.toThrow(
          "thumbnail asset is missing",
        )
        expect((await runSession((svc) => svc.list())).map((session) => session.id).sort()).toEqual(
          before.map((session) => session.id).sort(),
        )
        Database.use((db) => db.delete(StudioHistoryTable).where(eq(StudioHistoryTable.id, history.id)).run())
      },
    })
  })
  test("V2 deduplicates asset blobs and V1 compatibility export restores attachments on import", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const outputs = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Asset export", agent: "octo_make" }))
        const messageID = MessageID.ascending()
        await runSession((svc) =>
          svc.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            agent: "octo_make",
            time: { created: 1 },
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          }),
        )
        for (const filename of ["one.bin", "two.bin"])
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              sessionID: session.id,
              messageID,
              type: "file",
              mime: "application/octet-stream",
              filename,
              url: "data:application/octet-stream;base64,aGVsbG8=",
            }),
          )
        return Promise.all([
          AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "v2.zip") }),
          ),
          AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "v1.zip"),
              compatibility: "v1",
            }),
          ),
        ])
      },
    })
    const v2 = await JSZip.loadAsync(await Bun.file(outputs[0]!.output).arrayBuffer())
    const manifest = JSON.parse(await v2.file("manifest.json")!.async("string"))
    expect(manifest.version).toBe(2)
    expect(manifest.assets).toHaveLength(1)
    expect(
      manifest.sessions[0].messages[0].parts.every((part: { url: string }) => part.url.startsWith("asset://")),
    ).toBe(true)
    const v1 = await JSZip.loadAsync(await Bun.file(outputs[1]!.output).arrayBuffer())
    const legacy = JSON.parse(await v1.file("manifest.json")!.async("string"))
    expect(legacy.version).toBe(1)
    expect(legacy.sessions[0].messages[0].parts.every((part: { url: string }) => part.url.startsWith("data:"))).toBe(
      true,
    )
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        for (const output of outputs) {
          const imported = await AppRuntime.runPromise(importPortableSession(output.output))
          const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
          expect(
            messages[0]!.parts.filter((part) => part.type === "file" && part.url.startsWith("asset://")),
          ).toHaveLength(2)
        }
        v2.file(manifest.assets[0].blob, "tampered")
        const invalid = path.join(target.path, "tampered.zip")
        await Bun.write(invalid, await v2.generateAsync({ type: "uint8array" }))
        await expect(AppRuntime.runPromise(importPortableSession(invalid))).rejects.toThrow("integrity")
        const duplicate = await JSZip.loadAsync(await Bun.file(outputs[0]!.output).arrayBuffer())
        manifest.assets.push({ ...manifest.assets[0] })
        duplicate.file("manifest.json", JSON.stringify(manifest))
        const duplicatePath = path.join(target.path, "duplicate.zip")
        await Bun.write(duplicatePath, await duplicate.generateAsync({ type: "uint8array" }))
        await expect(AppRuntime.runPromise(importPortableSession(duplicatePath))).rejects.toThrow("Duplicate")
      },
    })
  })

  test.each(["markdown", "module", "upload"])(
    "preserves Insight %s resource references after private import",
    async (kind) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Resource references", agent: "octo_insight" }))
          if (kind === "markdown") {
            await Bun.write(
              path.join(source.path, ".octo", session.id, "outputs/report.md"),
              "![图](../../../shared/chart%20space%23100%25.png?v=1#preview)",
            )
            await Bun.write(path.join(source.path, "shared/chart space#100%.png"), "image")
          }
          if (kind === "module") {
            await Bun.write(
              path.join(source.path, ".octo", session.id, "outputs/index.html"),
              '<script type="module">import "../../../shared/utils.js?v=1#ready";</script>',
            )
            await Bun.write(path.join(source.path, "shared/utils.js"), "export const ready = true")
          }
          if (kind === "upload") {
            await Bun.write(
              path.join(source.path, "incoming/page.html"),
              '<link rel="stylesheet" href="./style.css"><img src="./image.png">',
            )
            await Bun.write(path.join(source.path, "incoming/image.png"), "image")
            await Bun.write(path.join(source.path, "incoming/style.css"), 'body { background: url("./image.png") }')
            const messageID = MessageID.ascending()
            await runSession((svc) =>
              svc.updateMessage({
                id: messageID,
                sessionID: session.id,
                role: "user",
                agent: "octo_insight",
                time: { created: 1 },
                model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
              }),
            )
            await runSession((svc) =>
              svc.updatePart({
                id: PartID.ascending(),
                sessionID: session.id,
                messageID,
                type: "file",
                filename: "page.html",
                mime: "text/html",
                url: pathToFileURL(path.join(source.path, "incoming/page.html")).href,
              }),
            )
          }
          return AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "bundle.zip"),
              scope: "project",
            }),
          )
        },
      })
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
          const outputs = path.join(target.path, ".octo", imported.sessionID, "outputs")
          if (kind === "markdown") {
            const text = await Bun.file(path.join(outputs, "report.md")).text()
            expect(text).toBe("![图](./shared/chart%20space%23100%25.png?v=1#preview)")
            expect(
              await Bun.file(
                new URL("./shared/chart%20space%23100%25.png", pathToFileURL(path.join(outputs, "report.md"))),
              ).text(),
            ).toBe("image")
          }
          if (kind === "module") {
            const text = await Bun.file(path.join(outputs, "index.html")).text()
            expect(text).toBe('<script type="module">import "./shared/utils.js?v=1#ready";</script>')
            expect(await Bun.file(path.join(outputs, "shared/utils.js")).text()).toBe("export const ready = true")
          }
          if (kind === "upload") {
            const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
            const attachment = messages[0].parts.find((part) => part.type === "file")
            expect(attachment?.url).toBe(
              pathToFileURL(path.join(target.path, ".octo", imported.sessionID, "uploads/incoming/page.html")).href,
            )
            const text = await Bun.file(new URL(attachment!.url)).text()
            expect(text).toBe(
              '<link rel="stylesheet" href="../../outputs/incoming/style.css"><img src="../../outputs/incoming/image.png">',
            )
            expect(await Bun.file(new URL("../../outputs/incoming/image.png", attachment!.url)).text()).toBe("image")
            expect(await Bun.file(new URL("../../outputs/incoming/style.css", attachment!.url)).text()).toContain(
              'url("./image.png")',
            )
          }
        },
      })
    },
  )

  test("uploads only Insight-owned files and used shared dependencies when generating a share link", async () => {
    const uploads: string[][] = []
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const form = await request.formData()
        const file = form.get("file")
        if (!(file instanceof Blob)) return new Response("missing file", { status: 400 })
        const zip = await JSZip.loadAsync(await file.arrayBuffer())
        const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as { files: { path: string }[] }
        uploads.push(manifest.files.map((item) => item.path).sort())
        return Response.json({ success: true, content: { uniqueId: "insight-only" } })
      },
    })
    const previous = {
      OCTO_SHARE_API_URL: process.env.OCTO_SHARE_API_URL,
      OCTO_SHARE_PAGE_URL: process.env.OCTO_SHARE_PAGE_URL,
    }
    process.env.OCTO_SHARE_API_URL = `http://127.0.0.1:${server.port}/upload`
    process.env.OCTO_SHARE_PAGE_URL = "https://share.example/session"
    try {
      await using source = await tmpdir({ git: true })
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Insight share", agent: "octo_insight" }))
          await Bun.write(
            path.join(source.path, ".octo", session.id, "outputs/report.md"),
            "![图表](../../../chart.png)",
          )
          await Bun.write(path.join(source.path, "chart.png"), "image")
          await Bun.write(path.join(source.path, "design.html"), "unrelated")
          for (const scope of [undefined, "project"] as const) {
            const result = await AppRuntime.runPromise(sharePortableSession({ sessionID: session.id, scope }))
            expect(result.url).toContain("uniqueId=insight-only")
          }
        },
      })
      expect(uploads).toEqual([
        ["chart.png", "outputs/report.md"],
        ["chart.png", "outputs/report.md"],
      ])
    } finally {
      server.stop(true)
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name]
          continue
        }
        process.env[name] = value
      }
    }
  })

  test.each([undefined, "project"] as const)(
    "limits Insight exports to owned files and explicit shared references (scope: %s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Insight report", agent: "octo_insight" }))
          const child = await runSession((svc) =>
            svc.create({ title: "Child report", parentID: session.id, agent: "octo_insight" }),
          )
          await Bun.write(
            path.join(source.path, ".octo", session.id, "outputs/report.md"),
            "![图表](../../../shared/chart.svg)\n[附录](../../../references/appendix.md)",
          )
          await Bun.write(path.join(source.path, ".octo", session.id, "uploads/own.txt"), "private upload")
          await Bun.write(
            path.join(source.path, ".octo", child.id, "outputs/child.html"),
            '<img src="../../../shared/child.png">',
          )
          await Bun.write(path.join(source.path, "references/appendix.md"), "![附图](../shared/appendix.png)")
          for (const file of [
            "shared/chart.svg",
            "shared/child.png",
            "shared/appendix.png",
            "shared/unused.png",
            "references/request.pdf",
            "references/not-mentioned.pdf",
            "attachments/nested/data.csv",
            "child-upload.txt",
            "design.html",
            "design-project/package.json",
            "design-project/index.html",
            ".octo/another-session/outputs/unrelated.txt",
          ])
            await Bun.write(path.join(source.path, file), "contents")
          // The referenced PDF sits next to a project marker; it must not expand the folder.
          await Bun.write(path.join(source.path, "references/package.json"), "{}")
          for (const info of [session, child]) {
            const messageID = MessageID.ascending()
            await runSession((svc) =>
              svc.updateMessage({
                id: messageID,
                sessionID: info.id,
                role: "user",
                agent: "octo_insight",
                time: { created: Date.now() },
                model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
              }),
            )
            await runSession((svc) =>
              svc.updatePart({
                id: PartID.ascending(),
                sessionID: info.id,
                messageID,
                type: "text",
                synthetic: true,
                text:
                  info.id === session.id
                    ? "[引用文件] 用户明确引用\n- 资料: references/request.pdf\n- 数据目录: attachments\n- 缺失: missing.pdf"
                    : "[附件]\n- 子会话附件: child-upload.txt",
              }),
            )
            await runSession((svc) =>
              svc.updatePart({
                id: PartID.ascending(),
                sessionID: info.id,
                messageID,
                type: "text",
                text: `工作目录是 ${source.path}。\n[工作区](<${source.path}>)\n这里提到 design.html 但没有引用它。`,
              }),
            )
            await runSession((svc) =>
              svc.updatePart({
                id: PartID.ascending(),
                sessionID: info.id,
                messageID,
                type: "tool",
                callID: "list-workspace",
                tool: "bash",
                state: {
                  status: "completed",
                  input: { command: "ls", workdir: source.path },
                  output: "design.html\ndesign-project/index.html",
                  title: "List workspace",
                  metadata: {},
                  time: { start: 1, end: 2 },
                },
              }),
            )
          }
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "insight.zip"), scope }),
          )
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
        sessions: unknown[]
        files: { scope: string; path: string }[]
      }
      expect(manifest.sessions).toHaveLength(2)
      expect(
        manifest.files
          .filter((file) => file.scope === "project")
          .map((file) => file.path)
          .sort(),
      ).toEqual([
        "attachments/nested/data.csv",
        "child-upload.txt",
        "references/appendix.md",
        "references/request.pdf",
        "shared/appendix.png",
        "shared/chart.svg",
        "shared/child.png",
      ])
      expect(
        manifest.files
          .filter((file) => file.scope === "session")
          .map((file) => file.path)
          .sort(),
      ).toEqual(["outputs/child.html", "outputs/report.md", "uploads/own.txt"])
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
          const privateRoot = path.join(target.path, ".octo", imported.sessionID, "outputs")
          expect(await Bun.file(path.join(privateRoot, "shared/chart.svg")).text()).toBe("contents")
          expect(await Bun.file(path.join(privateRoot, "report.md")).text()).toContain("![图表](./shared/chart.svg)")
          expect(await Bun.file(path.join(target.path, "shared/chart.svg")).exists()).toBe(false)
          expect(await Bun.file(path.join(target.path, "design.html")).exists()).toBe(false)
        },
      })
    },
  )

  test.each([undefined, "session", "project"] as const)(
    "imports Insight files privately from old shared archives even when scope is %s",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Private Insight", agent: "octo_insight" }))
          const messageID = MessageID.ascending()
          await runSession((svc) =>
            svc.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              agent: "octo_insight",
              time: { created: 1 },
              model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
            }),
          )
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              sessionID: session.id,
              messageID,
              type: "text",
              synthetic: true,
              text: `[附件]\n- 资料: ${path.join(source.path, "brief.pdf")}`,
            }),
          )
          await Bun.write(path.join(source.path, "brief.pdf"), "attachment")
          await Bun.write(path.join(source.path, "chart.png"), "image")
          await Bun.write(path.join(source.path, ".octo", session.id, "uploads/private.txt"), "private upload")
          await Bun.write(
            path.join(source.path, ".octo", session.id, "outputs/report.md"),
            `![图](../../../chart.png)\n[附件](${path.join(source.path, "brief.pdf")})`,
          )
          return AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "bundle.zip"),
              scope: "project",
            }),
          )
        },
      })
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(exported.output, scope))
          const root = path.join(target.path, ".octo", imported.sessionID)
          expect(await Bun.file(path.join(root, "uploads/private.txt")).text()).toBe("private upload")
          expect(await Bun.file(path.join(root, "uploads/brief.pdf")).text()).toBe("attachment")
          expect(await Bun.file(path.join(root, "outputs/chart.png")).text()).toBe("image")
          const report = await Bun.file(path.join(root, "outputs/report.md")).text()
          expect(report).toContain("![图](./chart.png)")
          expect(report).toContain(path.join(root, "outputs/brief.pdf").replaceAll("\\", "/"))
          const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
          expect(messages[0].parts[0]).toMatchObject({
            text: `[附件]\n- 资料: ${path.join(root, "uploads/brief.pdf").replaceAll("\\", "/")}`,
          })
          expect(await Bun.file(path.join(target.path, "chart.png")).exists()).toBe(false)
          expect(await Bun.file(path.join(target.path, "brief.pdf")).exists()).toBe(false)
          expect(await Bun.file(path.join(target.path, "private.txt")).exists()).toBe(false)
        },
      })
    },
  )

  test.each(["octo_make", "octo_studio"])("preserves shared-directory export behavior for %s", async (agent) => {
    await using source = await tmpdir({ git: true })
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Shared project", agent }))
        await Bun.write(path.join(source.path, "index.html"), "page")
        await Bun.write(path.join(source.path, "shared/data.json"), "{}")
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "shared.zip"),
            scope: "project",
          }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as { files: { path: string }[] }
    expect(manifest.files.map((file) => file.path)).toContain("index.html")
    expect(manifest.files.map((file) => file.path)).toContain("shared/data.json")
  })

  test("clamps negative token counts from legacy archives", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((service) => service.create({ title: "Legacy token counts" }))
        const user = await runSession((service) =>
          service.updateMessage({
            id: MessageID.ascending(),
            sessionID: session.id,
            role: "user",
            agent: "octo_make",
            time: { created: 1 },
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          }),
        )
        const assistant = await runSession((service) =>
          service.updateMessage({
            id: MessageID.ascending(),
            sessionID: session.id,
            role: "assistant",
            parentID: user.id,
            agent: "octo_make",
            mode: "octo_make",
            modelID: ModelID.make("test"),
            providerID: ProviderID.make("test"),
            time: { created: 2, completed: 3 },
            path: { cwd: source.path, root: source.path },
            cost: 0,
            tokens: { input: 10, output: 20, reasoning: 30, cache: { read: 40, write: 50 } },
          }),
        )
        await runSession((service) =>
          service.updatePart({
            id: PartID.ascending(),
            messageID: assistant.id,
            sessionID: session.id,
            type: "step-finish",
            reason: "stop",
            cost: 0,
            tokens: { input: 10, output: 20, reasoning: 30, cache: { read: 40, write: 50 } },
          }),
        )
        return AppRuntime.runPromise(
          exportPortableSession({ sessionID: session.id, output: path.join(source.path, "legacy-tokens.zip") }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    manifest.sessions[0].messages[1].info.tokens.input = -504
    manifest.sessions[0].messages[1].info.tokens.cache.write = -12
    manifest.sessions[0].messages[1].parts[0].tokens.output = -3
    zip.file("manifest.json", JSON.stringify(manifest))
    await Bun.write(exported.output, await zip.generateAsync({ type: "uint8array" }))

    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const result = await AppRuntime.runPromise(importPortableSession(exported.output))
        const messages = await runSession((service) => service.messages({ sessionID: result.sessionID }))
        expect(messages[1].info.role).toBe("assistant")
        if (messages[1].info.role !== "assistant") return
        expect(messages[1].info.tokens).toEqual({ input: 0, output: 20, reasoning: 30, cache: { read: 40, write: 0 } })
        expect(messages[1].parts[0]).toMatchObject({
          type: "step-finish",
          tokens: { input: 10, output: 0, reasoning: 30, cache: { read: 40, write: 50 } },
        })
      },
    })
  })

  test.each([
    ["octo_studio", 0],
    ["octo_make", 9],
  ] as const)("imports %s root session with sort_order %d", async (agent, expected) => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const archive = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((service) => service.create({ title: "Portable order", agent }))
        await runSession((service) => service.setSortOrder({ sessionID: session.id, sortOrder: 9 }))
        return AppRuntime.runPromise(
          exportPortableSession({ sessionID: session.id, output: path.join(source.path, `${agent}.zip`) }),
        )
      },
    })
    const imported = await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const result = await AppRuntime.runPromise(importPortableSession(archive.output))
        return runSession((service) => service.get(result.sessionID))
      },
    })
    expect(imported.sort_order).toBe(expected)
  })

  test("exports and imports shared website-root references unchanged alongside project source files", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const html = '<script type="module" src="/src/entry.ts"></script>'
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Website-root dependency" }))
        await Bun.write(path.join(source.path, "unrelated/index.html"), html)
        await Bun.write(path.join(source.path, "src/entry.ts"), "export const ready = true")
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "bundle.zip"),
            scope: "project",
          }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
      files: { path: string; blob: string }[]
    }
    expect(manifest.files.map((file) => file.path).sort()).toEqual(["src/entry.ts", "unrelated/index.html"])
    expect(
      await zip.file(manifest.files.find((file) => file.path === "unrelated/index.html")!.blob)!.async("string"),
    ).toBe(html)
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
        expect(await Bun.file(path.join(target.path, "unrelated/index.html")).text()).toBe(html)
        expect(await Bun.file(path.join(target.path, "src/entry.ts")).text()).toBe("export const ready = true")
      },
    })
  })

  test.each(["busy", "retry"] as const)(
    "rejects sharing a %s session without blocking ordinary export",
    async (type) => {
      await using source = await tmpdir({ git: true })
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Busy session" }))
          await AppRuntime.runPromise(
            SessionStatus.Service.use((status) =>
              status.set(
                session.id,
                type === "busy" ? { type } : { type, attempt: 1, message: "Retrying", next: Date.now() + 1000 },
              ),
            ),
          )
          await expect(AppRuntime.runPromise(sharePortableSession({ sessionID: session.id }))).rejects.toThrow(
            "对话正在进行中，请等待结束后再分享",
          )
          const exported = await AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "bundle.zip"),
            }),
          )
          expect(await Bun.file(exported.output).exists()).toBe(true)
        },
      })
    },
  )

  test.each(["creating", "queued", "running"] as const)(
    "rejects sharing a Studio session while generation is %s",
    async (status) => {
      await using source = await tmpdir({ git: true })
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((service) =>
            service.create({ title: "Studio generation", agent: "octo_studio" }),
          )
          const now = Date.now()
          Database.use((db) =>
            db
              .insert(StudioGenerationTable)
              .values({
                id: `studio_gen_${status}`,
                session_id: session.id,
                directory: source.path,
                assistant_message_id: MessageID.ascending(),
                tool_part_id: PartID.ascending(),
                provider: "internel",
                capability: "image.generate",
                status,
                request: { input: { prompt: "test", capability: "image.generate" } },
                next_poll_at: Number.MAX_SAFE_INTEGER,
                time_created: now,
                time_updated: now,
              })
              .run(),
          )
          await expect(AppRuntime.runPromise(sharePortableSession({ sessionID: session.id }))).rejects.toThrow(
            "对话正在进行中，请等待结束后再分享",
          )
        },
      })
    },
  )

  test.each(["missing", "unavailable"] as const)(
    "does not exclude files when remote blacklist is %s and uncached",
    async (mode) => {
      await using source = await tmpdir({ git: true })
      const previous = process.env.OCTO_PORTABLE_BLACKLIST_URL
      const server =
        mode === "unavailable" ? Bun.serve({ port: 0, fetch: () => new Response(null, { status: 503 }) }) : undefined
      process.env.OCTO_PORTABLE_BLACKLIST_URL = server ? `http://127.0.0.1:${server.port}/blacklist.json` : ""
      try {
        const exported = await provideTestInstance({
          directory: source.path,
          fn: async () => {
            const session = await runSession((svc) => svc.create({ title: "Empty blacklist fallback" }))
            await Bun.write(path.join(source.path, ".octo", session.id, "outputs", "app.asar"), "archive bytes")
            return AppRuntime.runPromise(
              exportPortableSession({ sessionID: session.id, output: path.join(source.path, "bundle.zip") }),
            )
          },
        })
        const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
        const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
          files: { path: string }[]
          exclusions: string[]
        }
        expect(manifest.files.map((file) => file.path)).toEqual(["outputs/app.asar"])
        expect(manifest.exclusions).not.toContain("*.asar files and archive contents")
      } finally {
        if (previous === undefined) delete process.env.OCTO_PORTABLE_BLACKLIST_URL
        else process.env.OCTO_PORTABLE_BLACKLIST_URL = previous
        server?.stop(true)
      }
    },
  )

  test.each([undefined, "project"] as const)(
    "excludes ASAR archives without excluding unpacked files (scope: %s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      const previous = process.env.OCTO_PORTABLE_BLACKLIST_URL
      const server = Bun.serve({ port: 0, fetch: () => Response.json({ version: 1, excludedExtensions: [".asar"] }) })
      process.env.OCTO_PORTABLE_BLACKLIST_URL = `http://127.0.0.1:${server.port}/portable-blacklist.json`
      try {
        const exported = await provideTestInstance({
          directory: source.path,
          fn: async () => {
            const session = await runSession((svc) => svc.create({ title: "ASAR blacklist" }))
            const root = path.join(source.path, ".octo", session.id, "outputs")
            await Bun.write(path.join(root, "app.asar"), "archive bytes")
            await Bun.write(path.join(root, "UPPER.ASAR"), "archive bytes")
            await Bun.write(path.join(root, "virtual.asar", "entry.js"), "must not traverse archive contents")
            await Bun.write(path.join(root, "app.asar.unpacked", "native.node"), "native bytes")
            await Bun.write(
              path.join(root, "index.html"),
              '<script src="./virtual.asar/entry.js"></script><script src="./app.asar"></script>',
            )
            await Bun.write(
              path.join(source.path, ".octo", "design", "history", session.id, "old.asar"),
              "archive bytes",
            )
            await Bun.write(path.join(source.path, "project.asar"), "archive bytes")
            await Bun.write(path.join(source.path, "project.asar.unpacked", "library.dll"), "library bytes")
            return AppRuntime.runPromise(
              exportPortableSession({ sessionID: session.id, output: path.join(source.path, "bundle.zip"), scope }),
            )
          },
        })
        const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
        const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
          files: { path: string; blob: string }[]
          exclusions: string[]
        }
        expect(manifest.files.map((file) => file.path).sort()).toEqual(
          scope === "project"
            ? ["outputs/app.asar.unpacked/native.node", "outputs/index.html", "project.asar.unpacked/library.dll"]
            : ["outputs/app.asar.unpacked/native.node", "outputs/index.html"],
        )
        expect(manifest.exclusions).toContain("*.asar files and archive contents")
        expect(
          await zip.file(manifest.files.find((file) => file.path.endsWith("native.node"))!.blob)!.async("string"),
        ).toBe("native bytes")
      } finally {
        if (previous === undefined) delete process.env.OCTO_PORTABLE_BLACKLIST_URL
        else process.env.OCTO_PORTABLE_BLACKLIST_URL = previous
        server.stop(true)
      }
    },
  )

  // octo-agent SPEC-DES-009:fastui / chart 工程标记要随包走(接收方靠它在本机接手),运行时目录不走
  test.each([undefined, "project"] as const)(
    "carries the fastui project marker but not its runtime directory (scope: %s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "fastui marker" }))
          const project =
            scope === "project"
              ? path.join(source.path, "alpha")
              : path.join(source.path, ".octo", session.id, "outputs", "alpha")
          await Bun.write(path.join(project, ".octo-fastui.json"), JSON.stringify({ schema: 1, name: "alpha" }))
          await Bun.write(
            path.join(project, ".octo-fastui", "devserver.json"),
            JSON.stringify({ pid: 4242, port: 8090 }),
          )
          await Bun.write(path.join(project, ".octo-fastui", "octo-fastui.log"), "log")
          await Bun.write(path.join(project, "package.json"), "{}")
          if (scope === "project") await Bun.write(path.join(project, ".env"), "SECRET=1")
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "bundle.zip"), scope }),
          )
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as { files: { path: string }[] }
      const prefix = scope === "project" ? "alpha" : "outputs/alpha"
      expect(
        manifest.files
          .map((file) => file.path)
          .filter((file) => file.includes("alpha"))
          .sort(),
      ).toEqual([`${prefix}/.octo-fastui.json`, `${prefix}/package.json`])
      const imported = await provideTestInstance({
        directory: target.path,
        fn: () => AppRuntime.runPromise(importPortableSession(exported.output, scope)),
      })
      const marker =
        scope === "project"
          ? path.join(target.path, "alpha", ".octo-fastui.json")
          : path.join(target.path, ".octo", imported.sessionID, "outputs", "alpha", ".octo-fastui.json")
      expect(await Bun.file(marker).exists()).toBe(true)
    },
  )

  test.each(["session", "project"] as const)(
    "imports legacy colon filenames and rewrites page/chat references (%s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Legacy filenames" }))
          const root = path.join(source.path, ".octo", session.id, "outputs")
          await Bun.write(path.join(root, "assets_README.md"), "readme")
          await Bun.write(path.join(root, "index.html"), '<a href="./assets_README.md">Readme</a>')
          const messageID = MessageID.ascending()
          await runSession((svc) =>
            svc.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              time: { created: Date.now() },
              agent: "octo_make",
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "text",
              text: path.join(root, "assets_README.md").replaceAll("\\", "/"),
            }),
          )
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "legacy.zip") }),
          )
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
      manifest.sessions[0].messages[0].parts[0].text = manifest.sessions[0].messages[0].parts[0].text.replace(
        "assets_README.md",
        "assets:README.md",
      )
      manifest.sessions[0].messages[0].parts.push({
        id: PartID.ascending(),
        messageID: manifest.sessions[0].messages[0].info.id,
        sessionID: manifest.rootSessionID,
        type: "file",
        mime: "text/markdown",
        filename: "assets:README.md",
        url: pathToFileURL(path.join(source.path, ".octo", manifest.rootSessionID, "outputs", "assets:README.md")).href,
      })
      for (const file of manifest.files) {
        file.path = file.path.replace("assets_README.md", "assets:README.md")
        if (!file.path.endsWith("index.html")) continue
        const text =
          '<a href="./assets:README.md">Readme</a><a href="./assets%3AREADME.md">Encoded</a><script>const example = `unrelated?\nfirst line\nsecond line`;</script>'
        file.size = Buffer.byteLength(text)
        file.sha256 = createHash("sha256").update(text).digest("hex")
        file.blob = `blobs/${file.sha256}`
        zip.file(file.blob, text)
      }
      zip.file("manifest.json", JSON.stringify(manifest))
      await Bun.write(exported.output, await zip.generateAsync({ type: "uint8array" }))
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const result = await AppRuntime.runPromise(importPortableSession(exported.output, scope))
          const root = path.join(target.path, ".octo", result.sessionID, "outputs")
          expect(await Bun.file(path.join(root, "assets~003a~README.md")).text()).toBe("readme")
          expect(await Bun.file(path.join(root, "index.html")).text()).toBe(
            '<a href="./assets~003a~README.md">Readme</a><a href="./assets~003a~README.md">Encoded</a><script>const example = `unrelated?\nfirst line\nsecond line`;</script>',
          )
          const messages = await runSession((svc) => svc.messages({ sessionID: result.sessionID }))
          expect(messages[0].parts[0]).toMatchObject({
            text: path.join(root, "assets~003a~README.md").replaceAll("\\", "/"),
          })
          expect(messages[0].parts[1]).toMatchObject({
            filename: "assets~003a~README.md",
            url: pathToFileURL(path.join(root, "assets~003a~README.md")).href,
          })
          if (scope === "project")
            expect(await Bun.file(path.join(target.path, "assets~003a~README.md")).text()).toBe("readme")
        },
      })
      // Never mutate the original archive while importing it.
      expect(await zip.file("manifest.json")!.async("string")).toContain("assets:README.md")
    },
  )

  test.skipIf(process.platform === "win32")(
    "exports macOS colon filenames without modifying source files",
    async () => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      await Bun.write(path.join(source.path, "assets:README.md"), "readme")
      await Bun.write(path.join(source.path, "index.html"), '<a href="./assets:README.md">Readme</a>')
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Mac filenames" }))
          return AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "session.zip"),
              scope: "project",
            }),
          )
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
      expect(manifest.files.map((file: { path: string }) => file.path)).not.toContain("assets:README.md")
      expect(manifest.pathMappings).toEqual(
        expect.arrayContaining([expect.objectContaining({ from: "assets:README.md", to: "assets~003a~README.md" })]),
      )
      await provideTestInstance({
        directory: target.path,
        fn: () => AppRuntime.runPromise(importPortableSession(exported.output, "project")),
      })
      expect(await Bun.file(path.join(target.path, "assets~003a~README.md")).text()).toBe("readme")
      expect(await Bun.file(path.join(source.path, "assets:README.md")).text()).toBe("readme")
    },
  )

  test.each([
    ["path", "../escape.md"],
    ["path", "C:\\escape.md"],
    ["path", "C:escape.md"],
    ["path", "/escape.md"],
    ["directory", ".."],
    ["blob", "blobs/a:b"],
  ] as const)("rejects unsafe or conflicting legacy names before creating sessions (%s: %s)", async (field, value) => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Unsafe paths" }))
        await Bun.write(path.join(source.path, ".octo", session.id, "outputs/assets_README.md"), "readme")
        return AppRuntime.runPromise(
          exportPortableSession({ sessionID: session.id, output: path.join(source.path, "unsafe.zip") }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    manifest.files.push({ ...manifest.files[0], [field]: value })
    zip.file("manifest.json", JSON.stringify(manifest))
    await Bun.write(exported.output, await zip.generateAsync({ type: "uint8array" }))
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const before = await runSession((svc) => svc.list({ directory: target.path }))
        await expect(AppRuntime.runPromise(importPortableSession(exported.output))).rejects.toThrow(
          field === "blob" ? "unsafe path" : "分享包路径不兼容",
        )
        expect(await runSession((svc) => svc.list({ directory: target.path }))).toEqual(before)
      },
    })
  })

  test.each([undefined, "session", "project"] as const)(
    "does not inherit pinned state from an archive for root or child sessions (scope: %s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const root = await runSession((svc) => svc.create({ title: "Pinned root" }))
          const child = await runSession((svc) => svc.create({ parentID: root.id, title: "Pinned child" }))
          for (const sessionID of [root.id, child.id]) {
            await runSession((svc) => svc.setPinned({ sessionID, pinned: true }))
          }
          const archive = await AppRuntime.runPromise(
            exportPortableSession({ sessionID: root.id, output: path.join(source.path, "pinned.zip") }),
          )
          expect((await runSession((svc) => svc.get(root.id))).pinned).toBe(true)
          expect((await runSession((svc) => svc.get(child.id))).pinned).toBe(true)
          return archive
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
        sessions: { info: { pinned: boolean } }[]
      }
      // Existing archives may still contain pinned=true; import must ignore that local UI preference.
      expect(manifest.sessions.map((entry) => entry.info.pinned)).toEqual([true, true])
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const result = await AppRuntime.runPromise(importPortableSession(exported.output, scope))
          const root = await runSession((svc) => svc.get(result.sessionID))
          const children = await runSession((svc) => svc.children(root.id))
          expect(root.pinned).toBe(false)
          expect(children).toHaveLength(1)
          expect(children[0].pinned).toBe(false)
        },
      })
    },
  )

  test("does not inherit the source model for root or child sessions", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const root = await runSession((svc) => svc.create({ title: "Model root" }))
        await runSession((svc) =>
          svc.create({
            parentID: root.id,
            title: "Model child",
          }),
        )
        return AppRuntime.runPromise(
          exportPortableSession({ sessionID: root.id, output: path.join(source.path, "models.zip") }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as {
      sessions: { info: { model?: { providerID: string; id: string } } }[]
    }
    manifest.sessions.forEach((entry, index) => {
      entry.info.model = { providerID: "source", id: index ? "child" : "root" }
    })
    zip.file("manifest.json", JSON.stringify(manifest))
    await Bun.write(exported.output, await zip.generateAsync({ type: "uint8array" }))
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const result = await AppRuntime.runPromise(importPortableSession(exported.output))
        const root = await runSession((svc) => svc.get(result.sessionID))
        const children = await runSession((svc) => svc.children(root.id))
        expect(root.model).toBeUndefined()
        expect(children).toHaveLength(1)
        expect(children[0].model).toBeUndefined()
      },
    })
  })

  test("keeps the complete shared directory and HTML references unchanged despite missing resources in another page", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const html = '<img src="./outputs/resource/icon/icon.svg">'
    await Bun.write(path.join(source.path, "register.html"), html)
    await Bun.write(path.join(source.path, "output/login.html"), html)
    await Bun.write(path.join(source.path, "outputs/resource/icon/icon.svg"), "<svg/>")
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Register" }))
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "session.zip"),
            scope: "project",
          }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    expect(manifest.files.map((file: { path: string }) => file.path).sort()).toEqual([
      "output/login.html",
      "outputs/resource/icon/icon.svg",
      "register.html",
    ])
    for (const file of manifest.files as { path: string; blob: string }[]) {
      expect(await zip.file(file.blob)!.async("string")).toBe(file.path.endsWith(".html") ? html : "<svg/>")
    }
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
      },
    })
    expect(await Bun.file(path.join(target.path, "register.html")).text()).toBe(html)
    expect(await Bun.file(path.join(target.path, "output/login.html")).text()).toBe(html)
    expect(await Bun.file(path.join(target.path, "outputs/resource/icon/icon.svg")).text()).toBe("<svg/>")
    expect(await Bun.file(path.join(target.path, "output/outputs/resource/icon/icon.svg")).exists()).toBe(false)
  })

  test("exports installed preview assets as real files and imports them into private and shared layouts", async () => {
    await using source = await tmpdir({ git: true })
    await using resources = await tmpdir()
    await using target = await tmpdir({ git: true })
    const assets = path.join(resources.path, "skill", "ict-react-coder", "scripts", "preview", "assets")
    await Bun.write(path.join(assets, "library/babel.min.js"), "window.Babel = {}")
    await Bun.write(path.join(assets, "font/Regular.woff2"), "font bytes")
    await Bun.write(path.join(assets, "library/unused.js"), "not referenced")
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Linked preview assets" }))
        const preview = path.join(source.path, ".octo", session.id, "outputs", "preview")
        await Bun.write(
          path.join(preview, "index.page.html"),
          '<script src="assets/library/babel.min.js"></script><style>@font-face { src: url("assets/font/Regular.woff2") }</style>',
        )
        await symlink(assets, path.join(preview, "assets"), process.platform === "win32" ? "junction" : "dir")
        return AppRuntime.runPromise(
          exportPortableSession({ sessionID: session.id, output: path.join(source.path, "session.zip") }).pipe(
            Effect.provideService(Global.Service, Global.make({ octoConfig: resources.path })),
          ),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    expect(manifest.files.map((file: { path: string }) => file.path).sort()).toEqual([
      "outputs/preview/assets/font/Regular.woff2",
      "outputs/preview/assets/library/babel.min.js",
      "outputs/preview/index.page.html",
    ])
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const privateSession = await AppRuntime.runPromise(importPortableSession(exported.output, "session"))
        expect(
          await Bun.file(
            path.join(target.path, ".octo", privateSession.sessionID, "outputs/preview/assets/library/babel.min.js"),
          ).text(),
        ).toBe("window.Babel = {}")
        await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
        expect(await Bun.file(path.join(target.path, "preview/assets/font/Regular.woff2")).text()).toBe("font bytes")
      },
    })
  })

  test("exports external dashboard dependencies without trusted roots and imports them as regular files", async () => {
    await using source = await tmpdir({ git: true })
    await using resources = await tmpdir()
    await using target = await tmpdir({ git: true })
    const html = '<script type="module" src="./assets/index.js"></script>'
    await Bun.write(path.join(resources.path, "index.js"), 'import "./chunk.js";')
    await Bun.write(path.join(resources.path, "chunk.js"), "window.ready = true")
    await Bun.write(path.join(resources.path, "unused.txt"), "not referenced")
    const exported = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "External dashboard assets" }))
        await Bun.write(path.join(source.path, "ecommerce-dashboard/index.html"), html)
        await symlink(
          resources.path,
          path.join(source.path, "ecommerce-dashboard/assets"),
          process.platform === "win32" ? "junction" : "dir",
        )
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            scope: "project",
            output: path.join(source.path, "bundle.zip"),
          }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as { files: { path: string }[] }
    expect(manifest.files.map((file) => file.path).sort()).toEqual([
      "ecommerce-dashboard/assets/chunk.js",
      "ecommerce-dashboard/assets/index.js",
      "ecommerce-dashboard/index.html",
    ])
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        await AppRuntime.runPromise(importPortableSession(exported.output, "project"))
        expect(await Bun.file(path.join(target.path, "ecommerce-dashboard/index.html")).text()).toBe(html)
        expect(await Bun.file(path.join(target.path, "ecommerce-dashboard/assets/index.js")).text()).toBe(
          'import "./chunk.js";',
        )
        expect(await Bun.file(path.join(target.path, "ecommerce-dashboard/assets/chunk.js")).text()).toBe(
          "window.ready = true",
        )
        expect((await lstat(path.join(target.path, "ecommerce-dashboard/assets/index.js"))).isSymbolicLink()).toBe(
          false,
        )
      },
    })
  })

  test("imports a shared archive privately into its source directory without rewriting paths twice", async () => {
    await using source = await tmpdir({ git: true })
    await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Same directory" }))
        await Bun.write(path.join(source.path, "index.html"), "<h1>page</h1>")
        const messageID = MessageID.ascending()
        await runSession((svc) =>
          svc.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
          }),
        )
        await runSession((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: session.id,
            type: "text",
            text: `${path.join(source.path, "index.html")}:12\n${path.join(source.path, "index.html")}，完成\n${path.join(source.path, "index.html")}.bak`,
          }),
        )
        const archive = await AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "session.zip"),
            scope: "project",
          }),
        )
        const imported = await AppRuntime.runPromise(importPortableSession(archive.output, "session"))
        const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
        const restored = path
          .join(source.path, ".octo", imported.sessionID, "outputs", "index.html")
          .replaceAll("\\", "/")
        expect(messages[0].parts[0]).toMatchObject({
          text: `${restored}:12\n${restored}，完成\n${path.join(source.path, "index.html").replaceAll("\\", "/")}.bak`,
        })
        expect(await Bun.file(path.join(source.path, "index.html")).text()).toBe("<h1>page</h1>")
      },
    })
  })

  test("relocates Windows shared file paths and encoded URLs into private directories", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const windows = "C:\\Users\\Alice\\项目 空间"
    const archive = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Windows shared files" }))
        await Bun.write(path.join(source.path, "index.html"), "<h1>page</h1>")
        await Bun.write(path.join(source.path, "需求.txt"), "attachment")
        const messageID = MessageID.ascending()
        await runSession((svc) =>
          svc.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
          }),
        )
        const url = new URL("file:///C:/")
        url.pathname = "/C:/Users/Alice/项目 空间/需求.txt"
        await runSession((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: session.id,
            type: "file",
            filename: "需求.txt",
            mime: "text/plain",
            url: url.href,
          }),
        )
        url.pathname = "/C:/Users/Alice/项目 空间/index.html"
        await runSession((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: session.id,
            type: "text",
            text: `${windows}\\index.html\n[页面](${url.href})`,
          }),
        )
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "session.zip"),
            scope: "project",
          }),
        )
      },
    })
    const zip = await JSZip.loadAsync(await Bun.file(archive.output).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    manifest.sourceDirectory = windows
    zip.file("manifest.json", JSON.stringify(manifest))
    await Bun.write(archive.output, await zip.generateAsync({ type: "uint8array" }))
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const imported = await AppRuntime.runPromise(importPortableSession(archive.output, "session"))
        const root = path.join(target.path, ".octo", imported.sessionID)
        const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
        expect(messages[0].parts.find((part) => part.type === "file")).toMatchObject({
          url: pathToFileURL(path.join(root, "uploads", "需求.txt")).href,
        })
        expect(messages[0].parts.find((part) => part.type === "text")).toMatchObject({
          text: `${path.join(root, "outputs", "index.html").replaceAll("\\", "/")}\n[页面](${pathToFileURL(path.join(root, "outputs", "index.html")).href})`,
        })
        expect(await Bun.file(path.join(root, "uploads", "需求.txt")).text()).toBe("attachment")
        expect(await Bun.file(path.join(root, "outputs", "需求.txt")).text()).toBe("attachment")
      },
    })
  })

  test.each([false, true])("preflights shared/private destination collisions (conflict: %s)", async (conflict) => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const archive = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Mixed files" }))
        await Bun.write(path.join(source.path, "index.html"), "shared page")
        await Bun.write(
          path.join(source.path, ".octo", session.id, "outputs", "index.html"),
          conflict ? "private page" : "shared page",
        )
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "session.zip"),
            scope: "project",
          }),
        )
      },
    })
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const imported = await AppRuntime.runPromise(importPortableSession(archive.output, "session"))
        expect(imported.files).toBe(1)
        expect(
          await Bun.file(path.join(target.path, ".octo", imported.sessionID, "outputs", "index.html")).text(),
        ).toBe(conflict ? "private page" : "shared page")
      },
    })
  })

  test.each([
    { sourceScope: undefined, targetScope: "session" },
    { sourceScope: undefined, targetScope: "project" },
    { sourceScope: "project", targetScope: "session" },
    { sourceScope: "project", targetScope: "project" },
  ] as const)(
    "restores artifacts, attachments and references across layouts: %j",
    async ({ sourceScope, targetScope }) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const archive = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Layout compatibility" }))
          const outputs = sourceScope ? source.path : path.join(source.path, ".octo", session.id, "outputs")
          const uploads = sourceScope ? source.path : path.join(source.path, ".octo", session.id, "uploads")
          await Bun.write(path.join(outputs, "index.html"), '<link href="assets/theme.css">')
          await Bun.write(path.join(outputs, "assets", "theme.css"), "body { color: blue }")
          await Bun.write(path.join(uploads, "资料 空间", "需求.txt"), "uploaded attachment")
          await Bun.write(path.join(uploads, "guide.pdf"), "uploaded document")
          const messageID = MessageID.ascending()
          await runSession((svc) =>
            svc.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              time: { created: Date.now() },
              agent: "build",
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "file",
              filename: "需求.txt",
              mime: "text/plain",
              url: pathToFileURL(path.join(uploads, "资料 空间", "需求.txt")).href,
            }),
          )
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "text",
              text: `查看 [页面](${pathToFileURL(path.join(outputs, "index.html")).href})；附件：${path.join(uploads, "资料 空间", "需求.txt")}`,
            }),
          )
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "text",
              synthetic: true,
              text: `[附件]\n- guide.pdf: ${path.join(uploads, "guide.pdf")}`,
            }),
          )
          return AppRuntime.runPromise(
            exportPortableSession({
              sessionID: session.id,
              output: path.join(source.path, "session.zip"),
              scope: sourceScope,
            }),
          )
        },
      })
      // Importing privately must not overwrite or expose unrelated files in the target project root.
      if (targetScope === "session") await Bun.write(path.join(target.path, "index.html"), "unrelated file")
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(archive.output, targetScope))
          const privateRoot = path.join(target.path, ".octo", imported.sessionID)
          const outputs = targetScope === "session" ? path.join(privateRoot, "outputs") : target.path
          const uploads = targetScope === "session" || !sourceScope ? path.join(privateRoot, "uploads") : target.path
          expect(await Bun.file(path.join(outputs, "index.html")).text()).toBe('<link href="assets/theme.css">')
          expect(await Bun.file(path.join(outputs, "assets", "theme.css")).text()).toBe("body { color: blue }")
          expect(await Bun.file(path.join(uploads, "资料 空间", "需求.txt")).text()).toBe("uploaded attachment")
          expect(await Bun.file(path.join(uploads, "guide.pdf")).text()).toBe("uploaded document")
          const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
          expect(messages[0].parts.find((part) => part.type === "file")).toMatchObject({
            url: pathToFileURL(path.join(uploads, "资料 空间", "需求.txt")).href,
          })
          // A private source retains its private references even when also exposed in the shared tree.
          const page = !sourceScope ? path.join(privateRoot, "outputs", "index.html") : path.join(outputs, "index.html")
          expect(messages[0].parts.find((part) => part.type === "text")).toMatchObject({
            text: `查看 [页面](${pathToFileURL(page).href})；附件：${path.join(uploads, "资料 空间", "需求.txt").replaceAll("\\", "/")}`,
          })
          if (targetScope === "project")
            expect(await Bun.file(path.join(target.path, "资料 空间", "需求.txt")).text()).toBe("uploaded attachment")
          if (targetScope !== "session") return
          expect(await Bun.file(path.join(target.path, "index.html")).text()).toBe("unrelated file")
          const again = await AppRuntime.runPromise(importPortableSession(archive.output, targetScope))
          expect(again.sessionID).not.toBe(imported.sessionID)
          expect(await Bun.file(path.join(target.path, ".octo", again.sessionID, "outputs", "index.html")).text()).toBe(
            '<link href="assets/theme.css">',
          )
        },
      })
    },
  )

  test.each([false, true])(
    "preflights duplicate shared attachment names across imported sessions (conflict: %s)",
    async (conflict) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const archive = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const root = await runSession((svc) => svc.create({ title: "Root" }))
          const child = await runSession((svc) => svc.create({ parentID: root.id, title: "Child" }))
          await Bun.write(path.join(source.path, ".octo", root.id, "uploads", "brief.txt"), "root attachment")
          await Bun.write(
            path.join(source.path, ".octo", child.id, "uploads", "brief.txt"),
            conflict ? "child attachment" : "root attachment",
          )
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: root.id, output: path.join(source.path, "session.zip") }),
          )
        },
      })
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(archive.output, "project"))
          expect(imported.files).toBe(3)
          expect(await Bun.file(path.join(target.path, "brief.txt")).text()).toBe("root attachment")
          expect(await runSession((svc) => svc.list({ directory: target.path }))).toHaveLength(2)
        },
      })
    },
  )

  test.each([undefined, "project"] as const)(
    "restores private uploads without changing chat references (target scope: %s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const archive = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Uploaded attachment" }))
          const messageID = MessageID.ascending()
          await runSession((svc) =>
            svc.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              time: { created: Date.now() },
              agent: "build",
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await Bun.write(path.join(source.path, ".octo", session.id, "uploads", "资料", "说明.txt"), "attachment")
          await runSession((svc) =>
            svc.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "file",
              filename: "说明.txt",
              mime: "text/plain",
              url: pathToFileURL(path.join(source.path, ".octo", session.id, "uploads", "资料", "说明.txt")).href,
            }),
          )
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "session.zip") }),
          )
        },
      })
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(archive.output, scope))
          const attachment = path.join(target.path, ".octo", imported.sessionID, "uploads", "资料", "说明.txt")
          expect(await Bun.file(attachment).text()).toBe("attachment")
          expect(await Bun.file(path.join(target.path, "资料", "说明.txt")).exists()).toBe(scope === "project")
          const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
          expect(messages[0].parts[0]).toMatchObject({ type: "file", url: pathToFileURL(attachment).href })
          if (scope !== "project") return
          expect(await Bun.file(path.join(target.path, "资料", "说明.txt")).text()).toBe("attachment")
          // Reimporting identical attachments reuses the shared file instead of overwriting it.
          await AppRuntime.runPromise(importPortableSession(archive.output, scope))
          await Bun.write(path.join(target.path, "资料", "说明.txt"), "existing file")
          const count = (await runSession((svc) => svc.list({ directory: target.path }))).length
          await expect(AppRuntime.runPromise(importPortableSession(archive.output, scope))).resolves.toMatchObject({
            sessions: 1,
          })
          expect(await Bun.file(path.join(target.path, "资料", "说明.txt")).text()).toBe("existing file")
          expect((await runSession((svc) => svc.list({ directory: target.path }))).length).toBe(count + 1)
        },
      })
    },
  )

  test("includes shared workspace files once, preserves references, and keeps ordinary exports isolated", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    const archive = path.join(source.path, "shared.zip")
    const original = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const root = await runSession((svc) => svc.create({ title: "Shared workspace" }))
        await runSession((svc) => svc.create({ parentID: root.id, title: "Child" }))
        const other = await runSession((svc) => svc.create({ title: "Unrelated session" }))
        await Bun.write(path.join(source.path, "index.html"), '<link href="assets/theme.css">')
        await Bun.write(path.join(source.path, "assets/theme.css"), "body { color: blue }")
        await Bun.write(path.join(source.path, "brief.txt"), "shared attachment")
        await Bun.write(path.join(source.path, "other-session.html"), "unrelated shared artifact")
        await Bun.write(path.join(source.path, ".env"), "secret")
        await Bun.write(path.join(source.path, "assets/.secret"), "secret")
        await Bun.write(path.join(source.path, "node_modules/library/index.js"), "dependency")
        await Bun.write(path.join(source.path, ".octo", other.id, "outputs/private.txt"), "other session")
        await Bun.write(path.join(source.path, ".octo", root.id, "uploads/brief.txt"), "shared attachment")
        await Bun.write(archive, "previous export must not be embedded")
        const messageID = MessageID.ascending()
        await runSession((svc) =>
          svc.updateMessage({
            id: messageID,
            sessionID: root.id,
            role: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
          }),
        )
        await runSession((svc) =>
          svc.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: root.id,
            type: "file",
            filename: "brief.txt",
            mime: "text/plain",
            url: pathToFileURL(path.join(source.path, "brief.txt")).href,
          }),
        )
        const isolated = await AppRuntime.runPromise(exportPortableSession({ sessionID: root.id, output: archive }))
        expect(isolated.files).toBe(1)
        return AppRuntime.runPromise(exportPortableSession({ sessionID: root.id, output: archive, scope: "project" }))
      },
    })
    expect(original.sessions).toBe(2)
    expect(original.files).toBe(5)
    const zip = await JSZip.loadAsync(await Bun.file(archive).arrayBuffer())
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
    expect(
      manifest.files
        .filter((file: { scope: string }) => file.scope === "project")
        .map((file: { path: string }) => file.path)
        .sort(),
    ).toEqual(["assets/theme.css", "brief.txt", "index.html", "other-session.html"])
    expect(Object.keys(zip.files).filter((name) => name.startsWith("blobs/") && !zip.files[name].dir)).toHaveLength(4)
    await Bun.write(path.join(target.path, "brief.txt"), "shared attachment")
    const result = await provideTestInstance({
      directory: target.path,
      fn: async () => {
        const imported = await AppRuntime.runPromise(importPortableSession(archive))
        const messages = await runSession((svc) => svc.messages({ sessionID: imported.sessionID }))
        expect(messages[0].parts[0]).toMatchObject({ url: pathToFileURL(path.join(target.path, "brief.txt")).href })
        return imported
      },
    })
    expect(result.files).toBe(5)
    expect(await Bun.file(path.join(target.path, "index.html")).text()).toBe('<link href="assets/theme.css">')
    expect(await Bun.file(path.join(target.path, "assets/theme.css")).text()).toBe("body { color: blue }")
    expect(await Bun.file(path.join(target.path, ".octo", result.sessionID, "uploads/brief.txt")).text()).toBe(
      "shared attachment",
    )
    expect(await Bun.file(path.join(target.path, ".env")).exists()).toBe(false)
    expect(await Bun.file(path.join(target.path, "other-session.html")).text()).toBe("unrelated shared artifact")
  })

  test("skips conflicting or symlinked shared paths without interrupting import", async () => {
    await using source = await tmpdir({ git: true })
    await using target = await tmpdir({ git: true })
    await using outside = await tmpdir()
    const archive = await provideTestInstance({
      directory: source.path,
      fn: async () => {
        const session = await runSession((svc) => svc.create({ title: "Shared conflict" }))
        await Bun.write(path.join(source.path, "assets/index.html"), "new artifact")
        return AppRuntime.runPromise(
          exportPortableSession({
            sessionID: session.id,
            output: path.join(source.path, "session.zip"),
            scope: "project",
          }),
        )
      },
    })
    await Bun.write(path.join(target.path, "assets/index.html"), "existing artifact")
    await provideTestInstance({
      directory: target.path,
      fn: async () => {
        await expect(AppRuntime.runPromise(importPortableSession(archive.output))).resolves.toMatchObject({
          sessions: 1,
        })
        expect(await Bun.file(path.join(target.path, "assets/index.html")).text()).toBe("existing artifact")
      },
    })
    await symlink(outside.path, path.join(outside.path, "assets"), process.platform === "win32" ? "junction" : "dir")
    await provideTestInstance({
      directory: outside.path,
      fn: async () => {
        await expect(AppRuntime.runPromise(importPortableSession(archive.output))).resolves.toMatchObject({
          sessions: 1,
        })
        expect(await Bun.file(path.join(outside.path, "index.html")).exists()).toBe(false)
      },
    })
  })

  test("logs the upload response before validation and redacts credentials", async () => {
    const logging = spyOn(console, "info")
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({
          success: false,
          content: { agentDeliverableId: 313 },
          errorMessage: "请先登录",
          token: "secret-token-value",
          nested: { Cookie: "secret-cookie-value" },
        }),
    })
    const previousUpload = process.env.OCTO_SHARE_API_URL
    const previousPage = process.env.OCTO_SHARE_PAGE_URL
    process.env.OCTO_SHARE_API_URL = `http://127.0.0.1:${server.port}/upload`
    process.env.OCTO_SHARE_PAGE_URL = "https://share.example/session"
    try {
      await using source = await tmpdir({ git: true })
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((svc) => svc.create({ title: "Upload diagnostics" }))
          await expect(AppRuntime.runPromise(sharePortableSession({ sessionID: session.id }))).rejects.toThrow(
            "请先登录",
          )
        },
      })
      const output = logging.mock.calls.map((call) => call.join(" ")).join("\n")
      expect(output).toContain("[octo:share] upload response")
      expect(output).toContain("agentDeliverableId")
      expect(output).toContain("请先登录")
      expect(output).toContain("[REDACTED]")
      expect(output).not.toContain("secret-token-value")
      expect(output).not.toContain("secret-cookie-value")
    } finally {
      logging.mockRestore()
      server.stop(true)
      if (previousUpload === undefined) delete process.env.OCTO_SHARE_API_URL
      else process.env.OCTO_SHARE_API_URL = previousUpload
      if (previousPage === undefined) delete process.env.OCTO_SHARE_PAGE_URL
      else process.env.OCTO_SHARE_PAGE_URL = previousPage
    }
  })

  test("limits uploaded ZIP names without truncating session titles or splitting Unicode characters", async () => {
    const uploads: { name: string; description: string; title: string }[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const form = await request.formData()
        const file = form.get("file")
        if (!(file instanceof File)) return new Response("file is required", { status: 400 })
        const zip = await JSZip.loadAsync(await file.arrayBuffer())
        const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
        uploads.push({
          name: file.name,
          description: String(form.get("description") ?? ""),
          title: manifest.sessions[0].info.title,
        })
        return Response.json({ content: { uniqueId: "short-name" }, success: true })
      },
    })
    const previousUpload = process.env.OCTO_SHARE_API_URL
    const previousPage = process.env.OCTO_SHARE_PAGE_URL
    process.env.OCTO_SHARE_API_URL = `http://127.0.0.1:${server.port}/upload`
    process.env.OCTO_SHARE_PAGE_URL = "https://share.example/session"
    try {
      await using source = await tmpdir({ git: true })
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          for (const agent of ["octo_insight", "octo_make", "octo_studio"]) {
            for (const title of ["分享标题".repeat(30), "a".repeat(9) + "😀后续内容", "短标题", "  "]) {
              const session = await runSession((service) => service.create({ title, agent }))
              await AppRuntime.runPromise(sharePortableSession({ sessionID: session.id }))
            }
            expect(uploads.splice(0)).toEqual([
              {
                name: "分享标题".repeat(2) + "分享.zip",
                description: "分享标题".repeat(2) + "分享",
                title: "分享标题".repeat(30),
              },
              {
                name: "a".repeat(9) + "😀.zip",
                description: "a".repeat(9) + "😀",
                title: "a".repeat(9) + "😀后续内容",
              },
              { name: "短标题.zip", description: "短标题", title: "短标题" },
              { name: "session.zip", description: "  ", title: "  " },
            ])
          }
        },
      })
    } finally {
      server.stop(true)
      if (previousUpload === undefined) delete process.env.OCTO_SHARE_API_URL
      else process.env.OCTO_SHARE_API_URL = previousUpload
      if (previousPage === undefined) delete process.env.OCTO_SHARE_PAGE_URL
      else process.env.OCTO_SHARE_PAGE_URL = previousPage
    }
  })

  test("uploads a generated ZIP despite a missing dependency in another shared page and returns a share page URL", async () => {
    const uploads: { fileName: string; description: string; size: number }[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        expect(request.headers.get("uiplustoken")).toBe("current-ui-token")
        expect(request.headers.get("x-auth-token")).toBeNull()
        expect(request.headers.get("authorization")).toBeNull()
        expect(request.headers.get("x-opencode-models-api-url")).toBeNull()
        expect(request.headers.get("cookie")).toBe("sessionID=current-session; oc-uuid=current-user")
        expect(request.headers.get("x-opencode-share-cookie")).toBeNull()
        const form = await request.formData()
        const file = form.get("file")
        if (!(file instanceof File)) return new Response("file is required", { status: 400 })
        const zip = await JSZip.loadAsync(await file.arrayBuffer())
        const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
        expect(manifest.sessions).toHaveLength(2)
        expect(manifest.sessions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ info: expect.objectContaining({ id: manifest.rootSessionID }) }),
            expect.objectContaining({ info: expect.objectContaining({ parentID: manifest.rootSessionID }) }),
          ]),
        )
        expect(manifest.files).toHaveLength(2)
        expect(manifest.files).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ scope: "project", path: "shared.html" }),
            expect.objectContaining({ scope: "project", path: "output/login.html" }),
          ]),
        )
        uploads.push({
          fileName: file.name,
          description: String(form.get("description") ?? ""),
          size: file.size,
        })
        return Response.json({ content: { uniqueId: "Ab12Cd34Ef" }, success: true })
      },
    })

    const previousUpload = process.env.OCTO_SHARE_API_URL
    const previousPage = process.env.OCTO_SHARE_PAGE_URL
    process.env.OCTO_SHARE_API_URL = `http://127.0.0.1:${server.port}/upload`
    process.env.OCTO_SHARE_PAGE_URL = "https://share.example/session"
    const result = await (async () => {
      await using source = await tmpdir({ git: true })
      return provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((service) => service.create({ title: "Shared session" }))
          await AppRuntime.runPromise(SessionStatus.Service.use((status) => status.set(session.id, { type: "busy" })))
          await expect(AppRuntime.runPromise(sharePortableSession({ sessionID: session.id }))).rejects.toThrow(
            "对话正在进行中，请等待结束后再分享",
          )
          expect(uploads).toHaveLength(0)
          await AppRuntime.runPromise(SessionStatus.Service.use((status) => status.set(session.id, { type: "idle" })))
          await runSession((service) => service.create({ parentID: session.id, title: "Child session" }))
          await Bun.write(path.join(source.path, "shared.html"), "<h1>Shared</h1>")
          await Bun.write(
            path.join(source.path, "output/login.html"),
            '<img src="./outputs/resource/icon/missing.svg">',
          )
          return AppRuntime.runPromise(
            sharePortableSession({
              sessionID: session.id,
              scope: "project",
              headers: {
                UiPlusToken: "current-ui-token",
                "x-auth-token": "current-third-token",
                Authorization: "Basic local-backend-only",
                "x-opencode-models-api-url": "https://models.example/catalog",
                Cookie: "unrelated-cookie",
                "X-OpenCode-Share-Cookie": "sessionID=current-session; oc-uuid=current-user",
              },
            }),
          )
        },
      })
    })().finally(() => {
      server.stop(true)
      if (previousUpload === undefined) delete process.env.OCTO_SHARE_API_URL
      else process.env.OCTO_SHARE_API_URL = previousUpload
      if (previousPage === undefined) delete process.env.OCTO_SHARE_PAGE_URL
      else process.env.OCTO_SHARE_PAGE_URL = previousPage
    })

    expect(result).toEqual({ uniqueId: "Ab12Cd34Ef", url: "https://share.example/session?uniqueId=Ab12Cd34Ef" })
    expect(uploads).toHaveLength(1)
    expect(uploads[0].fileName).toBe("Shared ses.zip")
    expect(uploads[0].description).toBe("Shared ses")
    expect(uploads[0].size).toBeGreaterThan(0)
  })

  test("rewrites Windows attachment paths when imported on macOS", () => {
    const originalSessionID = SessionID.descending()
    const importedSessionID = SessionID.descending()
    const messageID = MessageID.ascending()
    const part = remapPart(
      {
        id: PartID.ascending(),
        messageID,
        sessionID: originalSessionID,
        type: "file",
        mime: "text/plain",
        filename: "brief.txt",
        url: `file:///C:/Users/Alice/project/.octo/${originalSessionID}/uploads/brief.txt`,
        source: {
          type: "file",
          path: `C:\\Users\\Alice\\project\\.octo\\${originalSessionID}\\uploads\\brief.txt`,
          text: { value: "source attachment", start: 0, end: 17 },
        },
      },
      {
        sessionID: importedSessionID,
        messageID,
        partID: PartID.ascending(),
        messageIDs: new Map(),
        sessionIDs: new Map([[originalSessionID, importedSessionID]]),
        sourceDirectory: "C:\\Users\\Alice\\project",
        targetDirectory: "/Users/bob/project",
      },
    ) as MessageV2.FilePart

    const expected = `/Users/bob/project/.octo/${importedSessionID}/uploads/brief.txt`
    expect(part.url).toBe(pathToFileURL(expected).href)
    expect(part.source?.type === "file" && part.source.path).toBe(expected)

    const text = remapPart(
      {
        id: PartID.ascending(),
        messageID,
        sessionID: originalSessionID,
        type: "text",
        text: `[Artifact Folder]: C:\\Users\\Alice\\project\\.octo\\${originalSessionID}\\outputs`,
      },
      {
        sessionID: importedSessionID,
        messageID,
        partID: PartID.ascending(),
        messageIDs: new Map(),
        sessionIDs: new Map([[originalSessionID, importedSessionID]]),
        sourceDirectory: "C:\\Users\\Alice\\project",
        targetDirectory: "/Users/bob/project",
      },
    ) as MessageV2.TextPart
    expect(text.text).toBe(`[Artifact Folder]: /Users/bob/project/.octo/${importedSessionID}/outputs`)
  })

  test(
    "exports and imports a complete session tree with files and fresh IDs",
    async () => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exportTarget = path.join(source.path, "complete-session")
      const archive = `${exportTarget}.zip`

      const original = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const root = await runSession((service) => service.create({ title: "Portable root", agent: "build" }))
          const child = await runSession((service) => service.create({ parentID: root.id, title: "Portable child" }))
          const messageID = MessageID.ascending()
          const upload = path.join(source.path, ".octo", root.id, "uploads", "brief.txt")
          const output = path.join(source.path, ".octo", child.id, "outputs", "result.txt")
          await Bun.write(upload, "source attachment")
          await Bun.write(output, "generated artifact")
          await Bun.write(
            path.join(source.path, ".octo", root.id, "resource", "assets_config.json"),
            JSON.stringify({ asset: "keep" }),
          )
          await Bun.write(path.join(source.path, ".octo", root.id, ".octo-fastui.json"), "{}")
          await Bun.write(
            path.join(source.path, ".octo", "design", "history", root.id, "theme.json"),
            JSON.stringify({ theme: "portable" }),
          )
          await runSession((service) =>
            service.updateMessage({
              id: messageID,
              sessionID: root.id,
              role: "user",
              time: { created: Date.now() },
              agent: "build",
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await runSession((service) =>
            service.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: root.id,
              type: "file",
              mime: "text/plain",
              filename: "brief.txt",
              url: pathToFileURL(upload).href,
              source: {
                type: "file",
                path: upload,
                text: { value: "source attachment", start: 0, end: 17 },
              },
            }),
          )
          await runTodo((service) =>
            service.update({
              sessionID: root.id,
              todos: [{ content: "keep the todo", status: "completed", priority: "high" }],
            }),
          )
          await runSession((service) =>
            service.setSummary({
              sessionID: root.id,
              summary: { additions: 0, deletions: 0, files: 0 },
            }),
          )
          const exported = await AppRuntime.runPromise(
            exportPortableSession({ sessionID: root.id, output: exportTarget }),
          )
          return { root, child, messageID, exported }
        },
      })

      expect(original.exported.sessions).toBe(2)
      expect(original.exported.files).toBe(5)
      expect(original.exported.output).toBe(archive)
      expect(await isPortableSessionFile(archive)).toBe(true)

      const imported = await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const result = await AppRuntime.runPromise(importPortableSession(archive))
          const root = await runSession((service) => service.get(result.sessionID))
          const child = (await runSession((service) => service.children(root.id)))[0]
          const messages = await runSession((service) => service.messages({ sessionID: root.id }))
          const todos = await runTodo((service) => service.get(root.id))
          return { result, root, child, messages, todos }
        },
      })

      expect(imported.result).toEqual({ sessionID: imported.root.id, sessions: 2, files: 5 })
      expect(imported.root.id).not.toBe(original.root.id)
      expect(imported.child.id).not.toBe(original.child.id)
      expect(imported.child.parentID).toBe(imported.root.id)
      expect(imported.root.title).toBe("Portable root")
      expect(imported.root.summary).toEqual({ additions: 0, deletions: 0, files: 0 })
      expect(imported.child.title).toBe("Portable child")
      expect(imported.todos).toEqual([{ content: "keep the todo", status: "completed", priority: "high" }])
      expect(imported.messages[0].info.id).not.toBe(original.messageID)
      const file = imported.messages[0].parts[0] as MessageV2.FilePart
      expect(file.url).toBe(
        pathToFileURL(path.join(target.path, ".octo", imported.root.id, "uploads", "brief.txt")).href,
      )
      expect(await Bun.file(path.join(target.path, ".octo", imported.root.id, "uploads", "brief.txt")).text()).toBe(
        "source attachment",
      )
      expect(await Bun.file(path.join(target.path, ".octo", imported.child.id, "outputs", "result.txt")).text()).toBe(
        "generated artifact",
      )
      expect(
        await Bun.file(path.join(target.path, ".octo", imported.root.id, "resource", "assets_config.json")).json(),
      ).toEqual({ asset: "keep" })
      expect(await Bun.file(path.join(target.path, ".octo", imported.root.id, ".octo-fastui.json")).text()).toBe("{}")
      expect(
        await Bun.file(path.join(target.path, ".octo", "design", "history", imported.root.id, "theme.json")).json(),
      ).toEqual({ theme: "portable" })

      await provideTestInstance({
        directory: target.path,
        fn: () => runSession((service) => service.remove(imported.root.id)),
      })
      await provideTestInstance({
        directory: source.path,
        fn: () => runSession((service) => service.remove(original.root.id)),
      })
    },
    { timeout: 30000 },
  )

  test.each([undefined, "project"] as const)(
    "packs Studio global input images and relocates references on import (%s)",
    async (scope) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      await using global = await tmpdir()
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((service) =>
            service.create({ title: "Studio inputs", agent: "octo_studio" }),
          )
          const messageID = MessageID.ascending()
          const relative = `make/${session.id}/upload-files/studio-inputs/参考 #1.png`
          const directory = path.join(global.path, "sessions")
          await Bun.write(path.join(directory, ".octo/artifacts", relative), "reference image")
          await Bun.write(path.join(directory, ".octo/artifacts/make", session.id, "unused.jpg"), "not referenced")
          const thumbnail = path.join(source.path, ".octo", session.id, "thumbnails/result.webp")
          await Bun.write(thumbnail, "thumbnail")
          const url = `http://127.0.0.1:53161/artifact/serve?${new URLSearchParams({ directory, sessionId: "artifacts", path: relative })}`
          await runSession((service) =>
            service.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              agent: "octo_studio",
              time: { created: 1 },
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await runSession((service) =>
            service.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "file",
              mime: "image/png",
              filename: "参考 #1.png",
              url,
            }),
          )
          await runSession((service) =>
            service.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "tool",
              callID: "studio-reference",
              tool: "image-generation-tool",
              state: {
                status: "completed",
                input: { referenceImages: [url] },
                output: JSON.stringify({
                  referenceImages: [url],
                  media: [{ id: `result-${session.id}`, kind: "image", url, remoteUrl: url }],
                  thumbnailUrl: pathToFileURL(thumbnail).href,
                  remoteUrl: "https://example.com/result.png",
                }),
                title: "图片生成",
                metadata: {},
                time: { start: 1, end: 2 },
              },
            }),
          )
          const archive = await AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "studio.zip"), scope }).pipe(
              Effect.provideService(Global.Service, Global.make({ octoConfig: global.path })),
            ),
          )
          const original = await runSession((service) => service.messages({ sessionID: session.id }))
          expect(original[0].parts.find((part) => part.type === "file")?.url).toBe(url)
          return archive
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
      expect(manifest.files.some((file: { path: string }) => file.path.includes("unused.jpg"))).toBe(false)
      expect(manifest.files.some((file: { path: string }) => file.path.startsWith("uploads/studio-media/"))).toBe(true)
      expect(manifest.files.filter((file: { path: string }) => file.path === "thumbnails/result.webp")).toHaveLength(1)
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(exported.output, scope))
          const messages = await runSession((service) => service.messages({ sessionID: imported.sessionID }))
          const attachment = messages[0].parts.find((part) => part.type === "file")!
          expect(attachment.url).toStartWith(
            path.join(target.path, ".octo", imported.sessionID, "uploads/studio-media"),
          )
          expect(await Bun.file(attachment.url).text()).toBe("reference image")
          const tool = messages[0].parts.find((part) => part.type === "tool")!
          if (tool.state.status !== "completed") throw new Error("missing completed tool")
          expect(tool.state.input.referenceImages).toEqual([attachment.url])
          expect(JSON.parse(tool.state.output).referenceImages).toEqual([attachment.url])
          expect(JSON.parse(tool.state.output).media[0].url).toBe(attachment.url)
          expect(JSON.parse(tool.state.output).media[0].remoteUrl).toBe(attachment.url)
          expect(JSON.parse(tool.state.output).remoteUrl).toBe("https://example.com/result.png")
          expect(JSON.parse(tool.state.output).thumbnailUrl).toBe(
            pathToFileURL(path.join(target.path, ".octo", imported.sessionID, "thumbnails/result.webp")).href,
          )
        },
      })
    },
  )

  test.each(
    (["session", "project"] as const).flatMap((scope) => [
      [scope, "source.png", false] as const,
      [scope, `${"a".repeat(120)}.png`, false] as const,
      [scope, "图 #1.png", false] as const,
      [scope, "asset:name.png", false] as const,
      [scope, `${"b".repeat(120)}.png`, true] as const,
    ]),
  )(
    "imports legacy Windows Studio serve URLs using archived paths (%s, %s, prior=%s)",
    async (scope, filename, prior) => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const exported = await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((service) =>
            service.create({ title: "Legacy Studio", agent: "octo_studio" }),
          )
          const messageID = MessageID.ascending()
          await Bun.write(path.join(source.path, ".octo", session.id, "uploads/source.png"), "legacy image")
          await runSession((service) =>
            service.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              agent: "octo_studio",
              time: { created: 1 },
              model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            }),
          )
          await runSession((service) =>
            service.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "file",
              mime: "image/png",
              url: "https://example.com/source.png",
            }),
          )
          return AppRuntime.runPromise(
            exportPortableSession({ sessionID: session.id, output: path.join(source.path, "legacy.zip") }),
          )
        },
      })
      const zip = await JSZip.loadAsync(await Bun.file(exported.output).arrayBuffer())
      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"))
      const sessionID = manifest.rootSessionID
      manifest.sourceDirectory = "C:\\Users\\Alice\\sessions"
      manifest.sourcePlatform = "win32"
      const relative =
        scope === "project" ? `make/${sessionID}/upload-files/studio-inputs/${filename}` : `uploads/${filename}`
      manifest.files[0].path = relative
      if (scope === "project") {
        manifest.files[0].scope = "project"
      }
      const original = prior ? relative.replace(filename, "original.png") : relative
      if (prior) manifest.pathMappings = [{ sessionID, scope, from: original, to: relative }]
      manifest.sessions[0].messages[0].parts[0].url = `http://127.0.0.1:53161/artifact/serve?${new URLSearchParams({
        directory: manifest.sourceDirectory,
        path: original,
        ...(scope === "project" ? { scope } : { sessionId: sessionID }),
      })}`
      zip.file("manifest.json", JSON.stringify(manifest))
      await Bun.write(exported.output, await zip.generateAsync({ type: "uint8array" }))
      await provideTestInstance({
        directory: target.path,
        fn: async () => {
          const imported = await AppRuntime.runPromise(importPortableSession(exported.output, scope))
          const messages = await runSession((service) => service.messages({ sessionID: imported.sessionID }))
          const file = messages[0].parts.find((part) => part.type === "file")!
          const expected =
            scope === "project"
              ? path.join(target.path, relative)
              : path.join(target.path, ".octo", imported.sessionID, relative)
          if (filename === "source.png" || filename === "图 #1.png") expect(file.url).toBe(expected)
          expect(file.url).toStartWith(target.path)
          expect(await Bun.file(file.url).text()).toBe("legacy image")
        },
      })
    },
  )

  // 分享/文件导入的 octo_studio 会话没有 studio_generation 行，
  // 导入收尾必须把 tool parts 里的媒体物化进「我的资产」历史表。
  test(
    "materializes imported studio session media into history",
    async () => {
      await using source = await tmpdir({ git: true })
      await using target = await tmpdir({ git: true })
      const archive = path.join(source.path, "studio-session.zip")
      await provideTestInstance({
        directory: source.path,
        fn: async () => {
          const session = await runSession((service) =>
            service.create({ title: "分享的 Studio 对话", agent: "octo_studio" }),
          )
          const messageID = MessageID.ascending()
          await runSession((service) =>
            service.updateMessage({
              id: messageID,
              sessionID: session.id,
              role: "user",
              time: { created: Date.now() },
              agent: "octo_studio",
              model: { providerID: ProviderID.make("octo_studio"), modelID: ModelID.make("octo_studio") },
            }),
          )
          await runSession((service) =>
            service.updatePart({
              id: PartID.ascending(),
              messageID,
              sessionID: session.id,
              type: "tool",
              callID: `studio_${messageID}`,
              tool: "image-generation-tool",
              state: {
                status: "completed",
                input: { effectivePrompt: "分享图片", displayPrompt: "分享图片" },
                output: JSON.stringify({
                  ok: true,
                  provider: "internel",
                  capability: "image.generate",
                  model: "test-model",
                  media: [
                    {
                      id: "img-shared-0",
                      kind: "image",
                      url: "https://example.com/shared.png",
                      remoteUrl: "https://example.com/shared.png",
                      width: 1024,
                      height: 1024,
                    },
                  ],
                }),
                title: "图片生成",
                metadata: { studio: { generationID: "gen-shared", status: "succeeded", progress: 100 } },
                time: { start: 1_000, end: 2_000 },
              },
            }),
          )
          return AppRuntime.runPromise(exportPortableSession({ sessionID: session.id, output: archive }))
        },
      })
      try {
        await provideTestInstance({
          directory: target.path,
          fn: async () => {
            const before = Date.now()
            const imported = await AppRuntime.runPromise(importPortableSession(archive))
            const items = listStudioHistoryMedia(target.path).items
            expect(items).toHaveLength(1)
            expect(items[0]).toMatchObject({
              id: "img-shared-0",
              sessionID: imported.sessionID,
              generationID: "gen-shared",
              kind: "image",
              url: "https://example.com/shared.png",
              prompt: "分享图片",
            })
            // 分享导入的素材时间取导入成功时刻，不沿用包里 part 的原始生成时间。
            expect(items[0]!.createdAt).toBeGreaterThanOrEqual(before)
            expect(items[0]!.createdAt).toBeLessThanOrEqual(Date.now())

            // 重复导入同一分享：媒体 id 幂等去重，时间刷新为本次导入时间。
            Database.use((db) =>
              db
                .update(StudioHistoryTable)
                .set({ created_at: 1_000 })
                .where(eq(StudioHistoryTable.directory, target.path))
                .run(),
            )
            const reimportedAt = Date.now()
            await AppRuntime.runPromise(importPortableSession(archive))
            const refreshed = listStudioHistoryMedia(target.path).items
            expect(refreshed).toHaveLength(1)
            expect(refreshed[0]!.createdAt).toBeGreaterThanOrEqual(reimportedAt)
          },
        })
      } finally {
        Database.use((db) => {
          db.delete(StudioHistoryTable).where(eq(StudioHistoryTable.directory, target.path)).run()
          db.delete(StudioHistoryExcludedTable).where(eq(StudioHistoryExcludedTable.directory, target.path)).run()
        })
      }
    },
    { timeout: 30000 },
  )
})
