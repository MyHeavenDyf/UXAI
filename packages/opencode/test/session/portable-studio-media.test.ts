import { expect, test } from "bun:test"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { symlink } from "node:fs/promises"
import {
  collectPortableStudioMedia,
  mapPortableStudioMedia,
  portableStudioMediaPath,
} from "@/session/portable-studio-media"
import { SessionID, MessageID, PartID } from "@/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { tmpdir } from "../fixture/fixture"

test("decodes Windows and macOS local serve references without treating remote URLs as files", () => {
  const query = new URLSearchParams({
    directory: "C:\\Users\\Alice\\sessions",
    sessionId: "artifacts",
    path: "make/ses_old/upload-files/studio-inputs/图 #1.png",
  })
  expect(portableStudioMediaPath(`http://127.0.0.1:53161/artifact/serve?${query}`)).toBe(
    "C:/Users/Alice/sessions/.octo/artifacts/make/ses_old/upload-files/studio-inputs/图 #1.png",
  )
  expect(portableStudioMediaPath("C:\\Users\\Alice\\sessions\\image.jpg")).toBe("C:/Users/Alice/sessions/image.jpg")
  expect(portableStudioMediaPath("file:///C:/Users/Alice/image%20one.jpg")).toBe("C:/Users/Alice/image one.jpg")
  expect(
    portableStudioMediaPath("https://example.com/artifact/serve?directory=/tmp&sessionId=artifacts&path=x.png"),
  ).toBeUndefined()
})

test("maps escaped tool-output JSON URLs and embedded links without changing remote resources", () => {
  const url = "http://127.0.0.1:1/artifact/serve?directory=%2Fold&sessionId=ses_old&path=uploads%2Fx.png"
  const value = {
    output: JSON.stringify({ referenceImages: [url], remoteUrl: "https://example.com/x.png" }),
    text: `![图](${url})`,
  }
  // Embedded Markdown punctuation is not part of the URL's query value here.
  const result = mapPortableStudioMedia(value, (item) =>
    item === url ? "/new/.octo/ses_new/uploads/x.png" : item,
  ) as typeof value
  expect(JSON.parse(result.output).referenceImages).toEqual(["/new/.octo/ses_new/uploads/x.png"])
  expect(JSON.parse(result.output).remoteUrl).toBe("https://example.com/x.png")
  expect(result.text).toBe("![图](/new/.octo/ses_new/uploads/x.png)")
})

test("collects only referenced Studio-owned media, skips missing files, other sessions, and symlinks", async () => {
  await using tmp = await tmpdir()
  const sessionID = SessionID.descending()
  const root = path.join(tmp.path, "global-sessions")
  const folder = path.join(root, ".octo/artifacts/make", sessionID, "upload-files/studio-inputs")
  const source = path.join(folder, "图 #1.png")
  await Bun.write(source, "image")
  await Bun.write(path.join(folder, "unused.jpg"), "unused")
  await Bun.write(path.join(tmp.path, "outside.jpg"), "secret")
  const otherSession = SessionID.descending()
  await Bun.write(
    path.join(root, ".octo/artifacts/make", otherSession, "upload-files/studio-inputs/other.jpg"),
    "other session",
  )
  await symlink(path.join(tmp.path, "outside.jpg"), path.join(folder, "linked.jpg"))
  const url = (file: string) =>
    `http://localhost:53161/artifact/serve?${new URLSearchParams({ directory: root, sessionId: "artifacts", path: `make/${sessionID}/upload-files/studio-inputs/${file}` })}`
  const sessions = [{ info: { id: sessionID, agent: "octo_studio" }, messages: [] }]
  // Use the same visitor as production for nested structured/serialized references.
  const references = [
    url("图 #1.png"),
    url("missing.jpg"),
    url("linked.jpg"),
    url("other.jpg").replace(sessionID, otherSession),
    pathToFileURL(path.join(tmp.path, "outside.jpg")).href,
  ]
  const messageID = MessageID.ascending()
  const messages = [
    {
      info: {
        id: messageID,
        sessionID,
        role: "user" as const,
        agent: "octo_studio",
        time: { created: 1 },
        model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
      },
      parts: [
        { id: PartID.ascending(), messageID, sessionID, type: "text" as const, text: JSON.stringify({ references }) },
      ],
    },
  ]
  const result = await collectPortableStudioMedia({
    sessions: [{ ...sessions[0], messages }],
    roots: [root],
    blacklist: [],
  })
  expect(result).toHaveLength(1)
  expect(result[0].source).toBe(source)
  expect(result[0].relative).toEndWith("/图 #1.png")
  expect(
    await collectPortableStudioMedia({
      sessions: [{ ...sessions[0], info: { id: sessionID, agent: "octo_make" }, messages }],
      roots: [root],
      blacklist: [],
    }),
  ).toEqual([])
})
