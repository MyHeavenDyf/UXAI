/**
 * 固定（不可关闭）标签：pinned 写在标签数据上，随标签持久化 / 恢复，和标签 id 无关。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/components/result-viewer/tab-store.pinned.test.ts(在 packages/app 下)
 */
import { beforeEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { OutputCard } from "../insight-turn"
import { createTabStore } from "./tab-store"
import { loadSessionTabs, saveSessionTabs } from "../../utils/tab-state-store"

const card = (id: string, extra: Partial<OutputCard> = {}): OutputCard => ({
  id,
  title: id,
  type: "html",
  content: "",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  ...extra,
})

const store = () => createRoot(() => createTabStore())

describe("固定标签", () => {
  beforeEach(() => localStorage.clear())

  test("打开时带 pinned 的标签关不掉，普通标签照常关闭", () => {
    const s = store()
    s.openTab(card("preview", { pinned: true }))
    s.openTab(card("page"))
    s.closeTab("preview")
    s.closeTab("page")
    expect(s.tabs().map((t) => t.id)).toEqual(["preview"])
    expect(s.tabs()[0].pinned).toBe(true)
  })

  test("已存在的普通标签再次以 pinned 打开会变成固定；反过来不会取消固定", () => {
    const s = store()
    s.openTab(card("preview"))
    expect(s.tabs()[0].pinned).toBeUndefined()
    s.openTab(card("preview", { pinned: true }))
    expect(s.tabs()[0].pinned).toBe(true)
    s.openTab(card("preview"))
    expect(s.tabs()[0].pinned).toBe(true)
  })

  test("pin() 把任意 id 的已有标签设为固定", () => {
    const s = store()
    s.openTab(card("link-url-http---x"))
    s.pin("link-url-http---x")
    s.closeTab("link-url-http---x")
    expect(s.tabs()).toHaveLength(1)
  })

  test("pinned 随标签持久化，恢复后仍然关不掉", () => {
    const a = store()
    a.openTab(card("link-url-http---x", { pinned: true }))
    saveSessionTabs("ses_1", a.tabs(), a.activeId())

    const restored = loadSessionTabs("ses_1")!
    expect(restored.tabs[0].pinned).toBe(true)
    const b = store()
    b.restoreTabs(restored.tabs, restored.activeId)
    b.closeTab("link-url-http---x")
    expect(b.tabs()).toHaveLength(1)
  })

  test("removePinned 只给宿主用：能移走固定标签，普通标签不受影响", () => {
    const s = store()
    s.openTab(card("link-url-old-preview", { pinned: true, title: "设计系统（草稿预览）" }))
    s.openTab(card("bridge-preview-s1", { pinned: true, title: "设计系统（编辑）" }))
    s.openTab(card("page"))
    s.removePinned("page")
    s.removePinned("link-url-old-preview")
    expect(s.tabs().map((t) => t.id)).toEqual(["bridge-preview-s1", "page"])
    s.closeTab("bridge-preview-s1")
    expect(s.tabs().map((t) => t.id)).toEqual(["bridge-preview-s1", "page"])
  })
})
