import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { MakeGroupsContextValue } from "@/context/make-groups"
import type { MakeGroup } from "@/hooks/use-make-groups"
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-sidebar-v2-dom",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid compilation failed")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioSidebarPane } = await import("./studio-sidebar-pane")
const { StudioSessionSections } = await import("./sidebar")
const dialogContext = await import("@opencode-ai/ui/context/dialog")
const languageContext = await import("@/context/language")
const { dict: zh } = await import("@/i18n/zh")
spyOn(languageContext, "useLanguage").mockReturnValue({
  t: (key: string, params?: Record<string, string | number>) => {
    const template = (zh as Record<string, string>)[key] ?? key
    return params === undefined
      ? template
      : template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""))
  },
  intl: () => "zh-Hans",
} as never)

function groupHarness() {
  const calls: string[] = []
  const [state, setState] = createStore({ groups: [] as MakeGroup[] })
  const [expandedGroups, setExpandedGroups] = createSignal(new Set<string>())
  const groups: MakeGroupsContextValue = {
    namespace: "studio",
    get groups() {
      return state.groups
    },
    mapping: {},
    expandedGroups,
    setExpandedGroups,
    expandGroup: (id) => setExpandedGroups((previous) => new Set([...previous, id])),
    addGroup: async (name, studio_mode) => {
      calls.push(`create:${studio_mode}`)
      setState("groups", [{ id: "created", name, studio_mode, created_at: 1 }])
      return "created"
    },
    renameGroup: async (id, name) => {
      calls.push(`rename:${name}`)
      setState("groups", (group) => group.id === id, "name", name)
    },
    removeGroup: async (id) => {
      calls.push(`remove:${id}`)
      setState("groups", (previous) => previous.filter((group) => group.id !== id))
    },
    clearGroup: (id) => {
      calls.push(`clear:${id}`)
    },
    moveGroup: async () => {},
    moveSessionToGroup: async () => {},
    removeSessionFromGroup: async () => {},
    reorderGroupSessions: async () => {},
    sessionIdsOfGroup: () => [],
  }
  const modal: { content?: () => JSX.Element } = {}
  const dialog = spyOn(dialogContext, "useDialog").mockReturnValue({
    active: undefined,
    show: (content) => {
      modal.content = content
    },
    close: () => {},
  })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioSidebarPane, {
        mode: "board",
        collapsed: false,
        onToggle: () => {},
        sessions: [],
        groups,
        renderList: () => "",
        activeID: () => undefined,
        style: {},
      }),
    container,
  )
  return {
    container,
    calls,
    groups,
    modal,
    dispose: () => {
      dispose()
      container.remove()
      dialog.mockRestore()
    },
  }
}

test("new board groups survive empty membership, rename inline, and Escape keeps the saved name", async () => {
  const page = groupHarness()
  try {
    page.container.querySelector<HTMLButtonElement>('[aria-label="新建画布分组"]')!.click()
    await Bun.sleep(0)
    expect(page.calls).toEqual(["create:board"])
    const input = page.container.querySelector<HTMLInputElement>('input[aria-label="分组名称"]')!
    expect(input).not.toBeNull()
    input.value = "画布项目"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    await Bun.sleep(0)
    expect(page.groups.groups[0].name).toBe("画布项目")
    expect(page.container.querySelector("input")).toBeNull()
    // A second creation still enters an editor even if the preceding name was identical.
    page.container.querySelector<HTMLButtonElement>('[aria-label="新建画布分组"]')!.click()
    await Bun.sleep(0)
    const cancelled = page.container.querySelector<HTMLInputElement>("input")!
    cancelled.value = "不应保存"
    cancelled.dispatchEvent(new Event("input", { bubbles: true }))
    cancelled.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Bun.sleep(0)
    expect(page.groups.groups[0].name).toBe("新分组")
    expect(page.calls).not.toContain("rename:不应保存")
  } finally {
    page.dispose()
  }
})

test("splitter supports keyboard bounds, fixed all-page links, collapse and scope persistence", async () => {
  localStorage.clear()
  const scope = `http://split-${crypto.randomUUID()}.test`
  const [state, setState] = createStore({ directory: "/first" })
  const opened: string[] = []
  const fetch = Object.assign(async () => Response.json([]), { preconnect: globalThis.fetch.preconnect })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioSessionSections, {
        get directory() {
          return state.directory
        },
        sdk: { url: scope, createClient: () => createOpencodeClient({ baseUrl: scope, fetch }) },
        api: {
          activeID: () => undefined,
          sessions: () => [],
          append: () => {},
          renderList: () => "",
          hasMore: () => false,
          loading: () => false,
          loadMore: () => {},
        },
        onOpenAll: (mode) => opened.push(mode),
      }),
    container,
  )
  const split = () => container.querySelector<HTMLElement>('[role="separator"]')!
  const click = (label: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === label)!
      .click()
  try {
    expect(split()).not.toBeNull()
    split().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
    expect(split().getAttribute("aria-valuenow")).toBe("128")
    split().dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
    expect(split().getAttribute("aria-valuenow")).toBe("332")
    click("查看全部对话")
    click("查看全部画布")
    expect(opened).toEqual(["conversation", "board"])
    expect(container.querySelector(".studio-sidebar-view-all")?.parentElement?.className).toBe("studio-sidebar-pane")
    click("对话")
    expect(split()).toBeNull()
    expect(container.querySelector<HTMLElement>('[aria-label="画布区域"]')?.style.flexGrow).toBe("1")
    click("对话")
    expect(split().getAttribute("aria-valuenow")).toBe("332")
    setState("directory", "/other")
    expect(split().getAttribute("aria-valuenow")).toBe("230")
    setState("directory", "/first")
    expect(split().getAttribute("aria-valuenow")).toBe("332")
    await Bun.sleep(0)
  } finally {
    dispose()
    container.remove()
    localStorage.clear()
  }
})
