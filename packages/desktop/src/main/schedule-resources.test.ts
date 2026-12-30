import { expect, test } from "bun:test"
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  checkScheduledFolder,
  handleScheduleResources,
  saveScheduledResource,
  shareScheduledDownloads,
} from "./schedule-resources"

test("scheduled downloads and open cards share a request only within the same session", async () => {
  const download = shareScheduledDownloads(async (url) => url)
  const uri = "https://example.test/report"
  const first = download(uri, uri, "a.md", tmpdir(), "ses_one", true)
  expect(download(uri, uri, "a.md", tmpdir(), "ses_one")).toBe(first)
  expect(download(uri, uri, "a.md", tmpdir(), "ses_two")).not.toBe(first)
  await first
  const foreground = download(uri, uri, "a.md", tmpdir(), "ses_one")
  expect(foreground).not.toBe(first)
  expect(download(uri, uri, "a.md", tmpdir(), "ses_one", true)).toBe(foreground)
  await foreground
})

test("sidecar requests retain same-name files and reject traversal without blocking other cards", async () => {
  const directory = await mkdtemp(join(tmpdir(), "schedule-cards-"))
  try {
    await writeFile(join(directory, "a.md"), "original")
    const request = {
      type: "schedule-resources",
      id: "run1",
      sessionID: "ses_one",
      directory,
      files: [
        ["https://example.test/1", "a.md"],
        ["https://example.test/2", "a.md"],
        ["https://example.test/3", "../out.md"],
        ["file:///tmp/b", "b.md"],
      ],
    }
    const saved: string[] = []
    const reply = await handleScheduleResources(request, async (folder, id, url, name) => {
      if (id !== request.sessionID || folder !== directory || name !== "a.md") throw new Error("unexpected download")
      const file = await saveScheduledResource(folder, name, Buffer.from(url))
      saved.push(file)
      return file
    })
    expect(reply).toEqual({ type: "schedule-resources-result", id: request.id, ok: false })
    expect(saved.sort()).toEqual([join(directory, "a (2).md"), join(directory, "a (3).md")])
    expect((await Promise.all(saved.map((file) => readFile(file, "utf8")))).sort()).toEqual([
      "https://example.test/1",
      "https://example.test/2",
    ])
    expect(await readFile(join(directory, "a.md"), "utf8")).toBe("original")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("scheduled downloads never write through a linked manifest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "schedule-manifest-"))
  try {
    const outputs = join(directory, ".octo", "ses_one", "outputs")
    await mkdir(outputs, { recursive: true })
    await checkScheduledFolder(outputs, ".materialized.json")
    const original = join(directory, "other.json")
    await writeFile(original, "{}")
    await link(original, join(outputs, ".materialized.json"))
    await expect(checkScheduledFolder(outputs, ".materialized.json")).rejects.toThrow(
      "Invalid scheduled resource manifest",
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
