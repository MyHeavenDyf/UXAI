import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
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
const { showStudioGroupDialog } = await import("./studio-group-dialog")
const { tracker } = await import("@/utils/tracker")
const { DialogRemoveGroup } = await import("@/components/dialog-remove-group")
const toast = await import("@opencode-ai/ui/toast")

function groupHarness(
  options: { create?: () => Promise<void>; rename?: () => Promise<void>; remove?: () => Promise<void> } = {},
) {
  const calls: string[] = []
  const [state, setState] = createStore({
    groups: [] as MakeGroup[],
    activeID: undefined as string | undefined,
    conversation: false,
    board: false,
    selectedGroup: "",
    rejectRemoval: false,
    rejectCreate: false,
    rejectRename: false,
    rejectMapping: false,
  })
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
      calls.push(`create:${studio_mode}:${name}`)
      await options.create?.()
      if (state.rejectCreate) throw new Error("创建失败，请重试")
      const id = `group-${state.groups.length}`
      setState("groups", (previous) => [...previous, { id, name, studio_mode, created_at: 1 }])
      return id
    },
    renameGroup: async (id, name) => {
      calls.push(`rename:${name}`)
      await options.rename?.()
      if (state.rejectRename) throw new Error("改名失败，请重试")
      setState("groups", (group) => group.id === id, "name", name)
    },
    removeGroup: async (id) => {
      calls.push(`remove:${id}`)
      await options.remove?.()
      if (state.rejectRemoval) throw new Error("移除失败，请重试")
      setState("groups", (previous) => previous.filter((group) => group.id !== id))
    },
    clearGroup: (id) => {
      calls.push(`clear:${id}`)
    },
    moveGroup: async (source, target, position) => {
      calls.push(`reorder:${source}:${target}:${position}`)
    },
    moveSessionToGroup: async (sessionID, groupID) => {
      calls.push(`move:${sessionID}:${groupID}`)
      if (state.rejectMapping) throw new Error("移入失败，请重试")
      groups.mapping[sessionID] = { groupId: groupID, position: 0 }
    },
    removeSessionFromGroup: async () => {},
    reorderGroupSessions: async () => {},
    sessionIdsOfGroup: () => [],
  }
  const modal: { dialog?: ReturnType<typeof dialogContext.useDialog> } = {}
  const tracking = spyOn(tracker, "interaction").mockImplementation(() => {})
  const toasts = spyOn(toast, "showToast").mockImplementation(() => 0)
  const container = document.createElement("div")
  document.body.append(container)
  const Host = () => {
    modal.dialog = dialogContext.useDialog()
    return (["conversation", "board"] as const).map((mode) =>
      createComponent(StudioSidebarPane, {
        mode,
        get collapsed() {
          return state[mode]
        },
        onToggle: () => setState(mode, (previous) => !previous),
        sessions: [],
        groups,
        renderList: () => "",
        activeID: () => state.activeID,
        selectedGroupID: () => state.selectedGroup,
        onSelectGroup: (id) => setState("selectedGroup", id),
        onNewInGroup: (mode, id) => calls.push(`new:${mode}:${id}`),
        onDropGroup: (id) => {
          calls.push(`drop-session:${id}`)
        },
        style: {},
      }),
    )
  }
  const dispose = render(
    () =>
      createComponent(dialogContext.DialogProvider, {
        get children() {
          return createComponent(Host, {})
        },
      }),
    container,
  )
  const dialog = () => document.querySelector<HTMLElement>(".create-group-dialog")!
  const input = (name: string) => {
    const element = dialog().querySelector<HTMLInputElement>("input")!
    element.value = name
    element.dispatchEvent(new Event("input", { bubbles: true }))
  }
  const confirm = async () => {
    dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.click()
    await Bun.sleep(130)
  }
  const cancel = async () => {
    dialog().querySelector<HTMLButtonElement>(".create-group-cancel-btn")!.click()
    await Bun.sleep(130)
  }
  const create = async (label: "对话" | "画布", name?: string) => {
    container.querySelector<HTMLButtonElement>(`[aria-label="新建${label}分组"]`)!.click()
    await Bun.sleep(0)
    if (!name) return
    input(name)
    await confirm()
  }
  const menu = async (name: string, action: string) => {
    container.querySelector<HTMLButtonElement>(`[aria-label="${name}更多选项"]`)!.click()
    await Bun.sleep(0)
    Array.from(document.querySelectorAll<HTMLElement>('.studio-sidebar-group-menu [data-slot="dropdown-menu-item"]'))
      .find((item) => item.textContent?.includes(action))!
      .click()
    await Bun.sleep(30)
  }
  return {
    container,
    calls,
    groups,
    modal,
    state,
    setState,
    dialog,
    input,
    confirm,
    cancel,
    create,
    menu,
    toasts,
    dispose: () => {
      dispose()
      container.remove()
      tracking.mockRestore()
      toasts.mockRestore()
    },
  }
}

test("Studio heading buttons create groups only after confirmation and keep each mode in its own pane", async () => {
  const page = groupHarness()
  try {
    await page.create("画布")
    expect(page.calls).toEqual([])
    expect(page.dialog()).not.toBeNull()
    expect(page.dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.disabled).toBe(true)
    page.input("取消的分组")
    await page.cancel()
    expect(page.groups.groups).toHaveLength(0)
    expect(page.calls).toEqual([])
    await page.create("画布", "画布项目")
    expect(page.calls).toEqual(["create:board:画布项目"])
    expect(page.groups.expandedGroups().has("group-0")).toBe(true)
    expect(page.container.querySelector('[aria-label="画布区域"] [aria-label="画布项目分组"]')).not.toBeNull()
    expect(page.container.querySelector('[aria-label="对话区域"] [aria-label="画布项目分组"]')).toBeNull()
    expect(page.container.querySelector('[aria-label="画布区域"] .studio-sidebar-group-empty')!.textContent).toBe(
      "暂无画布",
    )
    expect(page.container.querySelector("input")).toBeNull()
    await page.create("对话", "对话项目")
    expect(page.calls).toEqual(["create:board:画布项目", "create:conversation:对话项目"])
    expect(page.container.querySelector('[aria-label="对话区域"] [aria-label="对话项目分组"]')).not.toBeNull()
    expect(page.container.querySelector('[aria-label="画布区域"] [aria-label="对话项目分组"]')).toBeNull()
    expect(page.container.querySelector('[aria-label="对话区域"] .studio-sidebar-group-empty')!.textContent).toBe(
      "暂无对话",
    )
    await page.create("画布")
    page.input("  对话项目  ")
    expect(page.dialog().textContent).toContain("该分组名称已存在")
    expect(page.dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.disabled).toBe(true)
    page.input("长".repeat(51))
    expect(page.dialog().textContent).toContain("分组名称不得超过50个字符")
    await page.cancel()
    expect(page.groups.groups).toHaveLength(2)
  } finally {
    page.dispose()
  }
})

test("Studio group headers drag before or after the target header, reject cross-mode moves, and retain session drops", async () => {
  const page = groupHarness()
  try {
    await page.create("画布", "画布一")
    await page.create("画布", "画布二")
    await page.create("对话", "对话一")
    const source = page.container.querySelector<HTMLElement>('[data-group-id="group-0"] .studio-sidebar-group-heading')!
    const target = page.container.querySelector<HTMLElement>('[data-group-id="group-1"] .studio-sidebar-group-heading')!
    const other = page.container.querySelector<HTMLElement>('[data-group-id="group-2"] .studio-sidebar-group-heading')!
    const rect = spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 100))
    const transfer = new DataTransfer()
    const drag = (element: Element, type: string, clientY = 110, dataTransfer = transfer) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY })
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
      element.dispatchEvent(event)
      return event
    }
    expect(source.getAttribute("draggable")).toBe("true")
    drag(source, "dragstart")
    expect(transfer.getData("application/x-studio-group")).toBe("group-0")
    expect(transfer.getData("text/plain")).toBe("group-0")
    expect(transfer.effectAllowed).toBe("move")
    expect(drag(target, "dragover").defaultPrevented).toBe(true)
    expect(target.getAttribute("data-drop-position")).toBe("before")
    drag(target, "drop")
    expect(page.calls).toContain("reorder:group-0:group-1:before")
    expect(target.hasAttribute("data-drop-position")).toBe(false)

    drag(source, "dragstart")
    drag(target, "dragover", 180)
    expect(target.getAttribute("data-drop-position")).toBe("after")
    drag(target, "drop", 180)
    expect(page.calls).toContain("reorder:group-0:group-1:after")
    expect(page.calls.filter((call) => call.startsWith("drop-session:"))).toHaveLength(0)

    drag(source, "dragstart")
    const contents = target.parentElement!.querySelector(".studio-sidebar-group-empty")!
    expect(drag(contents, "dragover", 180).defaultPrevented).toBe(false)
    drag(contents, "drop", 180)
    expect(page.calls.filter((call) => call.startsWith("reorder:"))).toHaveLength(2)
    expect(drag(other, "dragover").defaultPrevented).toBe(false)
    drag(other, "drop")
    drag(source, "drop")
    expect(page.calls.filter((call) => call.startsWith("reorder:"))).toHaveLength(2)

    drag(source, "dragstart")
    drag(target, "dragover")
    drag(source, "dragend")
    expect(target.hasAttribute("data-drop-position")).toBe(false)
    expect(source.getAttribute("data-dragging")).toBe("false")
    const session = new DataTransfer()
    session.setData("application/x-session-id", "session")
    const heading = target
    expect(drag(heading, "dragover", 110, session).defaultPrevented).toBe(true)
    drag(heading, "drop", 110, session)
    expect(page.calls).toContain("drop-session:group-1")
    rect.mockRestore()
  } finally {
    page.dispose()
  }
})

test.each(["对话", "画布"] as const)("right-click opens the %s group actions without toggling the group", async (label) => {
  const page = groupHarness()
  try {
    await page.create(label, "设计")
    const toggle = page.container.querySelector<HTMLElement>('[aria-label="设计分组"]')!
    toggle.click()
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 80, clientY: 90 })
    toggle.querySelector("span")!.dispatchEvent(event)
    await Bun.sleep(0)
    expect(event.defaultPrevented).toBe(true)
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(toggle.getAttribute("aria-pressed")).toBe("false")
    const trigger = page.container.querySelector('[aria-label="设计更多选项"]')!
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    const items = Array.from(
      document.querySelectorAll<HTMLElement>('.studio-sidebar-group-menu [data-slot="dropdown-menu-item"]'),
    )
    expect(items.map((item) => item.textContent?.trim())).toEqual([`新建${label}`, "重命名", `移除${label}分组`])
    items[0]!.click()
    await Bun.sleep(30)
    expect(page.calls).toContain(`new:${label === "画布" ? "board" : "conversation"}:group-0`)
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    toggle.click()
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
  } finally {
    page.dispose()
  }
})

test("Studio group menus follow the pointer across panes and keep actions on the last target", async () => {
  const page = groupHarness()
  const hit = Object.getOwnPropertyDescriptor(document, "elementsFromPoint")
  try {
    await page.create("对话", "讨论")
    await page.create("画布", "绘制")
    const more = page.container.querySelector<HTMLButtonElement>('[aria-label="讨论更多选项"]')!
    more.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 130, clientY: 75 }))
    await Bun.sleep(0)
    const menu = () => document.querySelector<HTMLElement>(".studio-sidebar-group-menu")!
    expect(menu().style.left).toBe("130px")
    expect(menu().style.top).toBe("75px")
    const heading = page.container.querySelector('[aria-label="绘制分组"]')!.closest(".studio-sidebar-group-heading")!
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [heading] })
    menu().parentElement!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 92, clientY: 190 }))
    await Bun.sleep(0)
    expect(document.querySelectorAll(".studio-sidebar-group-menu")).toHaveLength(1)
    expect(menu().style.left).toBe("92px")
    expect(menu().style.top).toBe("190px")
    expect(menu().textContent).toContain("新建画布")
    expect(more.getAttribute("aria-expanded")).toBe("false")
    menu().querySelector("button")!.click()
    expect(page.calls.at(-1)).toBe("new:board:group-1")
    more.click()
    await Bun.sleep(0)
    menu().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(document.querySelectorAll(".studio-sidebar-group-menu")).toHaveLength(0)
    expect(document.activeElement === more).toBe(true)
    more.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: window.innerWidth, clientY: window.innerHeight }))
    await Bun.sleep(0)
    expect(parseFloat(menu().style.left) + menu().offsetWidth).toBeLessThanOrEqual(window.innerWidth - 24)
    expect(parseFloat(menu().style.top) + menu().offsetHeight).toBeLessThanOrEqual(window.innerHeight - 24)
    menu().parentElement!.click()
    expect(more.getAttribute("aria-expanded")).toBe("false")
  } finally {
    if (hit) Object.defineProperty(document, "elementsFromPoint", hit)
    if (!hit) Reflect.deleteProperty(document, "elementsFromPoint")
    page.dispose()
  }
})

test("Studio group rename uses the shared dialog and folder icons follow selection and expansion", async () => {
  const page = groupHarness()
  try {
    await page.create("画布", "原始名称")
    const toggle = () => page.container.querySelector<HTMLButtonElement>('[aria-label="原始名称分组"]')!
    const icon = () => toggle().querySelector<HTMLImageElement>("img")!.getAttribute("src")!
    expect(icon()).toContain("Folder_line.png")
    toggle().click()
    expect(icon()).toContain("Folder_line_close.png")
    toggle().click()
    expect(icon()).toContain("ic_bpit_floder_opened.png")
    expect(toggle().getAttribute("aria-pressed")).toBe("true")
    expect(toggle().closest(".studio-sidebar-group-heading")!.getAttribute("data-selected")).toBe("true")
    await page.create("对话", "其他分组")
    const other = page.container.querySelector<HTMLButtonElement>('[aria-label="其他分组分组"]')!
    other.click()
    other.click()
    expect(other.getAttribute("aria-pressed")).toBe("true")
    expect(toggle().getAttribute("aria-pressed")).toBe("false")
    expect(page.container.querySelectorAll('[data-selected="true"]')).toHaveLength(1)
    page.setState("activeID", "another-session")
    expect(icon()).toContain("Folder_line.png")
    expect(page.container.querySelectorAll('[data-selected="true"]')).toHaveLength(0)
    await page.menu("原始名称", "重命名")
    expect(page.dialog().querySelector<HTMLInputElement>("input")!.value).toBe("原始名称")
    expect(page.container.querySelector("input")).toBeNull()
    page.input("取消改名")
    await page.cancel()
    expect(page.groups.groups[0].name).toBe("原始名称")
    showStudioGroupDialog({
      dialog: page.modal.dialog!,
      groups: page.groups,
      mode: "board",
      group: page.groups.groups[0],
    })
    page.input("改名完成")
    expect(page.groups.groups[0].name).toBe("原始名称")
    await page.confirm()
    expect(page.groups.groups[0].name).toBe("改名完成")
    expect(page.calls).toEqual(["create:board:原始名称", "create:conversation:其他分组", "rename:改名完成"])
  } finally {
    page.dispose()
  }
})

test.each(["create", "rename"] as const)(
  "Studio group %s failures keep the draft and allow retry",
  async (operation) => {
    const page = groupHarness()
    try {
      if (operation === "rename") await page.create("画布", "原名称")
      page.setState(operation === "create" ? "rejectCreate" : "rejectRename", true)
      if (operation === "create") await page.create("画布")
      if (operation === "rename") await page.menu("原名称", "重命名")
      page.input("保留的输入")
      await page.confirm()
      expect(page.dialog().querySelector<HTMLInputElement>("input")!.value).toBe("保留的输入")
      expect(page.dialog().querySelector<HTMLInputElement>("input")!.disabled).toBe(false)
      expect(page.dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.disabled).toBe(false)
      expect(page.dialog().querySelector('[role="alert"]')!.textContent).toContain("失败，请重试")
      expect(page.toasts).toHaveBeenCalled()
      expect(page.groups.groups.map((group) => group.name)).toEqual(operation === "create" ? [] : ["原名称"])
      page.setState(operation === "create" ? "rejectCreate" : "rejectRename", false)
      await page.confirm()
      expect(page.dialog() === null).toBe(true)
      expect(page.groups.groups.map((group) => group.name)).toEqual(["保留的输入"])
    } finally {
      page.dispose()
    }
  },
)

test.each(["create", "rename"] as const)(
  "Studio group %s ignores repeated Enter and clicks while pending",
  async (operation) => {
    const pending = Promise.withResolvers<void>()
    const page = groupHarness(
      operation === "create" ? { create: () => pending.promise } : { rename: () => pending.promise },
    )
    try {
      if (operation === "rename") await page.create("画布", "原名称")
      if (operation === "create") await page.create("画布")
      if (operation === "rename") await page.menu("原名称", "重命名")
      page.input("只提交一次")
      const input = page.dialog().querySelector<HTMLInputElement>("input")!
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }))
      page.dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.click()
      expect(page.calls.filter((call) => call.endsWith("只提交一次"))).toHaveLength(1)
      expect(input.disabled).toBe(true)
      pending.resolve()
      await Bun.sleep(130)
      expect(page.groups.groups.map((group) => group.name)).toEqual(["只提交一次"])
      expect(page.dialog() === null).toBe(true)
    } finally {
      pending.resolve()
      page.dispose()
    }
  },
)

test("Studio session grouping retries the move without creating another group", async () => {
  const page = groupHarness()
  try {
    page.setState("rejectMapping", true)
    showStudioGroupDialog({ dialog: page.modal.dialog!, groups: page.groups, mode: "board", sessionID: "session" })
    page.input("已有新组")
    await page.confirm()
    expect(page.groups.groups).toHaveLength(1)
    expect(page.dialog().querySelector('[role="alert"]')!.textContent).toContain("移入失败")
    expect(page.dialog().querySelector<HTMLButtonElement>(".create-group-create-btn")!.disabled).toBe(false)
    page.setState("rejectMapping", false)
    await page.confirm()
    expect(page.groups.groups).toHaveLength(1)
    expect(page.calls.filter((call) => call.startsWith("create:"))).toHaveLength(1)
    expect(page.calls.filter((call) => call.startsWith("move:"))).toHaveLength(2)
    expect(page.groups.mapping.session.groupId).toBe("group-0")
    expect(page.dialog() === null).toBe(true)
  } finally {
    page.dispose()
  }
})

test.each(["对话", "画布"] as const)(
  "Studio %s group removal uses its own confirmation and preserves the group on cancel or failure",
  async (label) => {
    const page = groupHarness()
    const removal = () => document.querySelector<HTMLElement>('[aria-labelledby="studio-remove-group-risk-title"]')!
    try {
      await page.create(label, "待移除")
      const toggle = page.container.querySelector<HTMLButtonElement>('[aria-label="待移除分组"]')!
      toggle.click()
      toggle.click()
      await page.menu("待移除", "移除")
      expect(removal().classList.contains("make-model-risk-dialog")).toBe(true)
      expect(removal().textContent).not.toContain("本地文件夹")
      expect(removal().textContent).toContain(`分组内的${label}不会删除，已生成的产物仍将保留在我的资产中`)
      expect(document.activeElement === removal().querySelector(".make-model-risk-button-confirm")).toBe(true)
      removal().querySelector<HTMLButtonElement>(".make-model-risk-button-cancel")!.click()
      expect(removal()).toBeNull()
      expect(page.groups.groups).toHaveLength(1)
      expect(page.calls).not.toContain("remove:group-0")
      await page.menu("待移除", "移除")
      page.setState("rejectRemoval", true)
      removal().querySelector<HTMLButtonElement>(".make-model-risk-button-confirm")!.click()
      expect(removal().querySelector<HTMLButtonElement>(".make-model-risk-button-confirm")!.disabled).toBe(true)
      await Bun.sleep(0)
      expect(page.groups.groups).toHaveLength(1)
      expect(removal()).not.toBeNull()
      expect(page.calls).not.toContain("clear:group-0")
      expect(page.toasts).toHaveBeenCalledWith({ title: "移除失败，请重试" })
      page.setState("rejectRemoval", false)
      removal().querySelector<HTMLButtonElement>(".make-model-risk-button-confirm")!.click()
      await Bun.sleep(0)
      expect(removal()).toBeNull()
      expect(page.groups.groups).toHaveLength(0)
      expect(page.calls).toContain("clear:group-0")
      expect(page.groups.expandedGroups().has("group-0")).toBe(false)
      expect(page.state.selectedGroup).toBe("")
    } finally {
      page.dispose()
    }
  },
)

test("Studio removal keeps focus inside while busy and restores button focus after failure", async () => {
  const pending = { current: Promise.withResolvers<void>() }
  const page = groupHarness({ remove: () => pending.current.promise })
  const outside = document.createElement("button")
  document.body.append(outside)
  const dialog = () => document.querySelector<HTMLElement>('[aria-labelledby="studio-remove-group-risk-title"]')!
  try {
    await page.create("画布", "焦点测试")
    await page.menu("焦点测试", "移除")
    const confirm = dialog().querySelector<HTMLButtonElement>(".make-model-risk-button-confirm")!
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    confirm.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(dialog() !== null).toBe(true)
    confirm.click()
    expect(dialog().getAttribute("aria-busy")).toBe("true")
    expect(document.activeElement === dialog()).toBe(true)
    ;[false, true].forEach((shiftKey) => {
      const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true })
      dialog().dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(true)
      expect(document.activeElement === dialog()).toBe(true)
    })
    outside.focus()
    expect(document.activeElement === dialog()).toBe(true)
    pending.current.reject(new Error("移除失败"))
    await Bun.sleep(0)
    expect(confirm.disabled).toBe(false)
    expect(document.activeElement === confirm).toBe(true)
    pending.current = Promise.withResolvers<void>()
    confirm.click()
    expect(document.activeElement === dialog()).toBe(true)
    pending.current.resolve()
    await Bun.sleep(0)
    expect(dialog() === null).toBe(true)
    outside.focus()
    expect(document.activeElement === outside).toBe(true)
  } finally {
    pending.current.resolve()
    await Bun.sleep(0)
    page.dispose()
    outside.remove()
  }
})

test("shared group removal keeps the original description and actions when no options are provided", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const calls: string[] = []
  const dispose = render(
    () =>
      createComponent(DialogRemoveGroup, {
        onCancel: () => {
          calls.push("cancel")
        },
        onConfirm: () => {
          calls.push("confirm")
        },
      }),
    container,
  )
  try {
    expect(container.querySelector(".make-model-risk-content")!.textContent).toContain(
      "分组内的对话不会删除，已生成的产物仍将保留在本地文件夹中",
    )
    const confirm = container.querySelector<HTMLButtonElement>(".make-model-risk-button-confirm")!
    expect(confirm.disabled).toBe(false)
    expect(confirm.textContent).toBe("移除")
    confirm.click()
    container.querySelector<HTMLButtonElement>(".make-model-risk-button-cancel")!.click()
    expect(calls).toEqual(["confirm", "cancel"])
  } finally {
    dispose()
    container.remove()
  }
})

test.each(["conversation", "board"] as const)(
  "Studio session group creation confirms before creating and moving a %s session",
  async (mode) => {
    const page = groupHarness()
    try {
      const open = () =>
        showStudioGroupDialog({ dialog: page.modal.dialog!, groups: page.groups, mode, sessionID: "session" })
      open()
      page.input("取消")
      await page.cancel()
      expect(page.calls).toEqual([])
      open()
      page.input("会话分组")
      await page.confirm()
      expect(page.calls).toEqual([`create:${mode}:会话分组`, "move:session:group-0"])
      expect(page.groups.groups[0].studio_mode).toBe(mode)
      expect(page.groups.mapping.session.groupId).toBe("group-0")
      expect(page.groups.expandedGroups().has("group-0")).toBe(true)
    } finally {
      page.dispose()
    }
  },
)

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
