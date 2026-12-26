/**
 * replaceContent(采用 DMG 修改稿,SPEC-DES-014 §4.6):写回前后的历史版本是否完整、顺序是否正确,
 * 以及修改前的内容没存进历史时不覆盖原页面。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/subtype-handlers/history-controller.test.ts(在 packages/app 下)
 */
import { afterEach, describe, expect, test } from "bun:test"
import type { ResultTab } from "../components/result-viewer/tab-store"
import { createHistoryController } from "./history-controller"

const PAGE = "/w/p.html"
const TAB: ResultTab = { id: "t", title: "p.html", type: "html", content: "", filePath: PAGE, createdAt: new Date(0) }
const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer

const host = window as unknown as { api?: unknown }
const originalApi = host.api
afterEach(() => {
  host.api = originalApi
})

function setup(page?: string) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const s = { files, historyBroken: false, current: null as string | null }
  let clock = new Date(2026, 11, 24, 10).getTime()
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (clock += 2000) })
  if (page !== undefined) put(PAGE, page)
  host.api = {
    readFileBuffer: async (p: string) => (files.has(p) ? encode(files.get(p)!.text) : null),
    writeFileBuffer: async (p: string, b: ArrayBuffer) => void put(p, new TextDecoder().decode(b)),
    copyFileTo: async (from: string, to: string) => {
      if (s.historyBroken && to.includes("/.history/")) throw new Error("EBUSY")
      if (!files.has(from)) throw new Error("ENOENT")
      put(to, files.get(from)!.text)
    },
    deleteFile: async (p: string) => void files.delete(p),
    statFile: async (p: string) => (files.has(p) ? { size: 1, mtimeMs: files.get(p)!.mtimeMs } : null),
    listDirectory: async (dir: string) =>
      [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => ({ path: p.slice(dir.length + 1), type: "file" })),
  }
  const controller = createHistoryController({
    setVersionList: () => {},
    setCurrentVersionId: (update) => (s.current = update(s.current)),
    updateTabContent: () => {},
    setFilesRefreshKey: () => {},
    isActiveTab: () => true,
  })
  /** 历史版本,新的在前 */
  const versions = async () =>
    (await controller.listVersions(TAB)).map((v) => `${v.actor}:${files.get(`${v.folderPath}/self.html`)?.text}`)
  const adopt = () => controller.replaceContent(TAB, async () => void put(PAGE, "修改稿"))
  return { s, put, controller, versions, adopt }
}

describe("replaceContent", () => {
  test("修改前就是最新版本时不重复记,只多出修改后一条,并成为当前版本", async () => {
    const { s, controller, versions, adopt } = setup("v1")
    await controller.recordInitIfNeeded(TAB)
    await adopt()
    expect(await versions()).toEqual(["agent:修改稿", "init:v1"])
    expect(s.current).toBe((await controller.listVersions(TAB))[0]!.id)
  })

  test("修改前的内容还没进历史时先记下,顺序为 修改后、修改前、更早的", async () => {
    const { put, controller, versions, adopt } = setup("v1")
    await controller.recordInitIfNeeded(TAB)
    put(PAGE, "用户又改过")
    await adopt()
    expect(await versions()).toEqual(["agent:修改稿", "agent:用户又改过", "init:v1"])
  })

  test("修改前的内容没能存进历史 → 报错,原页面不动", async () => {
    const { s, put, controller, versions, adopt } = setup("v1")
    await controller.recordInitIfNeeded(TAB)
    put(PAGE, "用户又改过")
    s.historyBroken = true
    await expect(adopt()).rejects.toThrow("未能存入历史记录")
    expect(s.files.get(PAGE)!.text).toBe("用户又改过")
    expect(await versions()).toEqual(["init:v1"])
  })

  test("原页面已被删除 → 没有修改前可记,照常重新创建", async () => {
    const deleted = setup("v1")
    await deleted.controller.recordInitIfNeeded(TAB)
    deleted.s.files.delete(PAGE)
    await deleted.adopt()
    expect(deleted.s.files.get(PAGE)!.text).toBe("修改稿")
    expect(await deleted.versions()).toEqual(["agent:修改稿", "init:v1"])

    const noHistory = setup()
    await noHistory.adopt()
    expect(await noHistory.versions()).toEqual(["init:修改稿"])
  })
})
