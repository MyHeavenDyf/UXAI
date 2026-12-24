import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { GlobalSidebarBootstrapResponse, SidebarProject } from "@opencode-ai/sdk/v2/client"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "make-v2-new-page-dom",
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

const { MakeV2NewPage } = await import("./new-page")
const router = await import("@solidjs/router")
const sidebarContext = await import("@/context/global-sidebar")
const layoutContext = await import("@/context/layout")
const platformContext = await import("@/context/platform")
const sdkContext = await import("@/context/global-sdk")

const project = (id: string, path: string, kind: "default" | "linked" = "linked"): SidebarProject => ({
  id,
  kind,
  baseProjectId: id,
  displayName: id,
  path,
  pathKey: path,
  pinned: false,
  position: 0,
  hiddenAt: undefined,
  timeCreated: 1,
  timeUpdated: 1,
})

const bootstrap: GlobalSidebarBootstrapResponse = {
  enabledScopes: ["make"],
  defaultProject: { ...project("default", "/home", "default"), displayName: undefined },
  projects: [project("p1", "/tmp/a")],
  conflicts: { count: 0 },
  migration: { state: "done" },
  version: "1",
}

const insightBootstrap: GlobalSidebarBootstrapResponse = {
  ...bootstrap,
  enabledScopes: ["insight"],
}

test("new session page requires a target and sends one submission through create then prompt_async", async () => {
  const sessionCalls: unknown[] = []
  const promptCalls: unknown[] = []
  const draftCalls: unknown[] = []
  const navigateCalls: string[] = []
  const fakeClient = {
    session: {
      create: async (input: unknown) => {
        sessionCalls.push(input)
        return { data: { id: "ses_new" } }
      },
      promptAsync: async (input: unknown) => {
        promptCalls.push(input)
        return { data: undefined }
      },
    },
    global: {
      sidebar: {
        sessions: {
          group: async () => ({ data: { sessionId: "ses_new", groupId: null } }),
        },
      },
    },
  }
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    recentProjects: () => [],
    markProjectRecent: () => {},
    saveDraft: async (id: string, input: unknown) => {
      draftCalls.push({ id, input })
      return { id, revision: 1, scope: "make", content: { text: "hello" } }
    },
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async () => undefined,
    getSubmission: async () => undefined,
    associateProject: async () => undefined,
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(store as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => fakeClient,
  } as never)
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(((to: string) => {
    navigateCalls.push(to)
  }) as never)
  const searchSpy = spyOn(router, "useSearchParams").mockReturnValue([
    {},
    () => {},
  ] as never)

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeV2NewPage, {}), container)
  try {
    await Bun.sleep(0)
    const sendButton = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === "发送")!
    expect(sendButton().disabled).toBe(true)

    const defaultButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )!
    defaultButton.click()
    await Bun.sleep(0)

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "hello"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    expect(sendButton().disabled).toBe(false)

    sendButton().click()
    await Bun.sleep(20)
    expect(draftCalls).toHaveLength(1)
    expect(draftCalls[0]).toMatchObject({
      input: {
        scope: "make",
        projectId: "default",
        content: { text: "hello", files: [] },
        baseRevision: undefined,
      },
    })
    expect(sessionCalls).toHaveLength(1)
    const firstMessageId = (sessionCalls[0] as { firstMessageId: string }).firstMessageId
    expect(firstMessageId).toHaveLength(30)
    expect(firstMessageId).toMatch(/^msg_[0-9a-f]{12}/)
    expect(sessionCalls[0]).toMatchObject({
      directory: "/home",
      agent: "octo_make",
      scope: "make",
      draftId: expect.any(String),
      draftRevision: 1,
      submissionId: expect.any(String),
      firstMessageId: expect.any(String),
    })
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]).toMatchObject({
      sessionID: "ses_new",
      agent: "octo_make",
      messageID: firstMessageId,
      submissionId: (sessionCalls[0] as { submissionId: string }).submissionId,
      parts: [{ type: "text", text: "hello" }],
    })
    expect(navigateCalls).toEqual(["/make/ses_new"])
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    sdkSpy.mockRestore()
    layoutSpy.mockRestore()
    platformSpy.mockRestore()
    navigateSpy.mockRestore()
    searchSpy.mockRestore()
  }
})


test("new session page targets octo_insight and creates with the insight scope", async () => {
  const sessionCalls: unknown[] = []
  const promptCalls: unknown[] = []
  const draftCalls: unknown[] = []
  const navigateCalls: string[] = []
  const layoutCalls: Array<{ scope: string; value: boolean }> = []
  const fakeClient = {
    session: {
      create: async (input: unknown) => {
        sessionCalls.push(input)
        return { data: { id: "ses_insight_new" } }
      },
      promptAsync: async (input: unknown) => {
        promptCalls.push(input)
        return { data: undefined }
      },
    },
    global: {
      sidebar: {
        sessions: {
          group: async () => ({ data: { sessionId: "ses_insight_new", groupId: null } }),
        },
      },
    },
  }
  const store = {
    bootstrap: () => insightBootstrap,
    error: () => undefined,
    recentProjects: () => [],
    markProjectRecent: () => {},
    saveDraft: async (id: string, input: unknown) => {
      draftCalls.push({ id, input })
      return { id, revision: 1, scope: "insight", content: { text: "hello insight" } }
    },
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async () => undefined,
    getSubmission: async () => undefined,
    associateProject: async () => undefined,
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(store as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => fakeClient,
  } as never)
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: {
      setNewConversation: (scope: string, value: boolean) => layoutCalls.push({ scope, value }),
    },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue(((to: string) => {
    navigateCalls.push(to)
  }) as never)
  const searchSpy = spyOn(router, "useSearchParams").mockReturnValue([{}, () => {}] as never)

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () => createComponent(MakeV2NewPage, { scope: "insight" as const, routeBase: "/insight", agent: "octo_insight" }),
    container,
  )
  try {
    await Bun.sleep(0)
    const defaultButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )!
    expect(defaultButton.textContent).not.toContain("应用管理")
    defaultButton.click()
    await Bun.sleep(0)
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "hello insight"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const sendButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发送",
    )!
    sendButton.click()
    await Bun.sleep(20)
    expect(draftCalls[0]).toMatchObject({
      input: { scope: "insight", projectId: "default", content: { text: "hello insight", files: [] } },
    })
    expect(sessionCalls[0]).toMatchObject({
      directory: "/home",
      agent: "octo_insight",
      scope: "insight",
      submissionId: expect.any(String),
      firstMessageId: expect.any(String),
    })
    expect(promptCalls[0]).toMatchObject({
      sessionID: "ses_insight_new",
      agent: "octo_insight",
      messageID: (sessionCalls[0] as { firstMessageId: string }).firstMessageId,
      submissionId: (sessionCalls[0] as { submissionId: string }).submissionId,
    })
    expect(layoutCalls).toEqual([{ scope: "insight", value: true }])
    expect(navigateCalls).toEqual(["/insight/ses_insight_new"])
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    sdkSpy.mockRestore()
    layoutSpy.mockRestore()
    platformSpy.mockRestore()
    navigateSpy.mockRestore()
    searchSpy.mockRestore()
  }
})

test("new session page can abandon an empty pending session", async () => {
  const abandonCalls: string[] = []
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    recentProjects: () => [],
    markProjectRecent: () => {},
    getDraft: async (id: string) => ({
      id,
      scope: "make",
      projectId: "default",
      revision: 1,
      content: { text: "pending", files: [] },
      attachments: [],
      pendingSubmissionId: "sub1",
      previewText: "pending",
      contentVersion: 1,
      nonEmpty: true,
      timeCreated: 1,
      timeUpdated: 1,
    }),
    getSubmission: async (id: string) => ({
      id,
      scope: "make",
      sidebarProjectId: "default",
      directory: "/home",
      state: "session_created",
      sessionId: "ses_old",
      firstMessageId: "msg_old",
      requestHash: "hash",
      timeCreated: 1,
      timeUpdated: 1,
    }),
    abandonSubmission: async (id: string) => {
      abandonCalls.push(id)
      return {
        id,
        scope: "make",
        sidebarProjectId: "default",
        directory: "/home",
        state: "aborted",
        sessionId: "ses_old",
        requestHash: "hash",
        timeCreated: 1,
        timeUpdated: 2,
      }
    },
    saveDraft: async () => {
      throw new Error("abandon should not save the draft")
    },
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    associateProject: async () => undefined,
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(store as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
    createClient: () => {
      throw new Error("abandon should not create a directory client")
    },
  } as never)
  const layoutSpy = spyOn(layoutContext, "useLayout").mockReturnValue({
    lastSessionPerTab: { setNewConversation: () => {} },
  } as never)
  const platformSpy = spyOn(platformContext, "usePlatform").mockReturnValue({} as never)
  const navigateSpy = spyOn(router, "useNavigate").mockReturnValue((() => {}) as never)
  const searchSpy = spyOn(router, "useSearchParams").mockReturnValue([{ draft: "d1" }, () => {}] as never)

  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeV2NewPage, {}), container)
  try {
    await Bun.sleep(0)
    expect(container.textContent).toContain("上次发送结果尚未确认")
    const abandon = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "放弃空会话",
    )
    abandon!.click()
    await Bun.sleep(0)
    expect(abandonCalls).toEqual(["sub1"])
    expect(container.textContent).not.toContain("上次发送结果尚未确认")
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    sdkSpy.mockRestore()
    layoutSpy.mockRestore()
    platformSpy.mockRestore()
    navigateSpy.mockRestore()
    searchSpy.mockRestore()
  }
})

function mountPage(options: {
  store: unknown
  client?: unknown
  search?: Record<string, string>
  platform?: unknown
  props?: { scope?: "make" | "insight"; routeBase?: string; agent?: string }
}) {
  const navigateCalls: string[] = []
  const store = {
    recentProjects: () => [],
    markProjectRecent: () => {},
    expandedProject: () => false,
    setProjectExpanded: () => {},
    collapseAllProjects: () => {},
    ...(options.store as Record<string, unknown>),
  }
  const spies = [
    spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(store as never),
    spyOn(sdkContext, "useGlobalSDK").mockReturnValue({
      createClient: () => options.client,
    } as never),
    spyOn(layoutContext, "useLayout").mockReturnValue({
      lastSessionPerTab: { setNewConversation: () => {} },
    } as never),
    spyOn(platformContext, "usePlatform").mockReturnValue((options.platform ?? {}) as never),
    spyOn(router, "useNavigate").mockReturnValue(((to: string) => {
      navigateCalls.push(to)
    }) as never),
    spyOn(router, "useSearchParams").mockReturnValue([options.search ?? {}, () => {}] as never),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MakeV2NewPage, options.props ?? {}), container)
  return {
    container,
    navigateCalls,
    dispose: () => {
      dispose()
      container.remove()
      for (const spy of spies) spy.mockRestore()
    },
  }
}

test("new session page reconciles a lost prompt response before navigating", async () => {
  const client = {
    session: {
      create: async () => ({ data: { id: "ses_new" } }),
      promptAsync: async () => {
        throw new Error("network lost")
      },
    },
  }
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "make", content: { text: "hello" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getSubmission: async () => ({ id: "sub", state: "message_accepted" }),
    associateProject: async () => undefined,
  }
  const page = mountPage({ store, client })
  try {
    await Bun.sleep(0)
    const defaultButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )
    defaultButton!.click()
    await Bun.sleep(0)
    const textarea = page.container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "hello"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const sendButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发送",
    )
    sendButton!.click()
    await Bun.sleep(20)
    expect(page.navigateCalls.at(-1)).toBe("/make/ses_new")
    expect(page.container.textContent).not.toContain("network lost")
  } finally {
    page.dispose()
  }
})

test("switching the target keeps text and clears the group selection", async () => {
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "make", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => ({ data: { group: { id: "g1", name: "Group One" } } }),
    associateProject: async () => undefined,
  }
  const page = mountPage({ store, search: { projectId: "p1", groupId: "g1" } })
  try {
    await Bun.sleep(0)
    expect(page.container.textContent).toContain("Group One")
    const textarea = page.container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "keep me"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const currentTarget = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Group One"),
    )
    currentTarget!.click()
    await Bun.sleep(0)
    const defaultTarget = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("默认工作区"),
    )
    defaultTarget!.click()
    await Bun.sleep(0)
    expect(textarea.value).toBe("keep me")
    expect(page.container.textContent).not.toContain("Group One")
    expect(page.container.textContent).toContain("默认工作区")
  } finally {
    page.dispose()
  }
})

test("a stale project association cannot replace a newer target selection", async () => {
  let resolveAssociation: ((value: unknown) => void) | undefined
  const association = new Promise((resolve) => {
    resolveAssociation = resolve
  })
  const withSecondProject: GlobalSidebarBootstrapResponse = {
    ...bootstrap,
    projects: [project("p1", "/tmp/a"), project("p2", "/tmp/p2")],
  }
  const store = {
    bootstrap: () => withSecondProject,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "make", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    associateProject: async () => association,
  }
  const page = mountPage({
    store,
    platform: { openDirectoryPickerDialog: async () => "/tmp/p2" },
  })
  try {
    await Bun.sleep(0)
    const newProject = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("新建项目"),
    )
    newProject!.click()
    await Bun.sleep(0)
    const p1 = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("p1"),
    )
    p1!.click()
    await Bun.sleep(0)
    resolveAssociation!({ status: "created", project: project("p2", "/tmp/p2") })
    await Bun.sleep(0)
    expect(page.container.textContent).toContain("p1")
    expect(page.container.textContent).not.toContain("p2")
  } finally {
    page.dispose()
  }
})

test("text typed while sending is preserved as a later session draft revision", async () => {
  let resolvePrompt: (() => void) | undefined
  const promptPromise = new Promise<void>((resolve) => {
    resolvePrompt = resolve
  })
  const saveCalls: Array<{ id: string; input: unknown }> = []
  const client = {
    session: {
      create: async () => ({ data: { id: "ses_new" } }),
      promptAsync: async () => promptPromise,
    },
  }
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    saveDraft: async (id: string, input: unknown) => {
      saveCalls.push({ id, input })
      return { id, revision: 1, scope: "make", content: (input as { content: unknown }).content }
    },
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async () => {
      throw new Error("draft was consumed")
    },
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    associateProject: async () => undefined,
  }
  const page = mountPage({ store, client })
  try {
    await Bun.sleep(0)
    const defaultButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )
    defaultButton!.click()
    await Bun.sleep(0)
    const textarea = page.container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "sent text"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const sendButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发送",
    )
    sendButton!.click()
    await Bun.sleep(0)
    textarea.value = "typed while sending"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    resolvePrompt!()
    await Bun.sleep(20)
    expect(
      saveCalls.some(
        (call) =>
          (call.input as { sessionId?: string; content?: { text?: string } }).sessionId === "ses_new" &&
          (call.input as { sessionId?: string; content?: { text?: string } }).content?.text === "typed while sending",
      ),
    ).toBe(true)
    expect(page.navigateCalls.at(-1)).toBe("/make/ses_new")
  } finally {
    page.dispose()
  }
})

test("switching the target keeps draft attachments available", async () => {
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "make", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async (id: string) => ({
      id,
      scope: "make",
      projectId: "default",
      revision: 1,
      content: { text: "", files: [] },
      attachments: [
        {
          id: "att1",
          position: 0,
          filename: "file.txt",
          mime: "text/plain",
          size: 1,
          kind: "file",
          source: "local",
          originalPath: "/tmp/file.txt",
          createdAt: 1,
        },
      ],
      previewText: "",
      contentVersion: 1,
      nonEmpty: true,
      timeCreated: 1,
      timeUpdated: 1,
    }),
    associateProject: async () => undefined,
  }
  const page = mountPage({ store, search: { draft: "d1" } })
  try {
    await Bun.sleep(0)
    expect(page.container.textContent).toContain("file.txt")
    const p1 = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("p1"),
    )
    p1!.click()
    await Bun.sleep(0)
    expect(page.container.textContent).toContain("file.txt")
    expect(page.container.textContent).toContain("p1")
  } finally {
    page.dispose()
  }
})

test("double-clicking send starts one session and one prompt", async () => {
  let resolvePrompt: (() => void) | undefined
  const promptPromise = new Promise<void>((resolve) => {
    resolvePrompt = resolve
  })
  const createCalls: unknown[] = []
  const promptCalls: unknown[] = []
  const client = {
    session: {
      create: async (input: unknown) => {
        createCalls.push(input)
        return { data: { id: "ses_new" } }
      },
      promptAsync: async (input: unknown) => {
        promptCalls.push(input)
        return promptPromise
      },
    },
  }
  const store = {
    bootstrap: () => bootstrap,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "make", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async () => {
      throw new Error("draft was consumed")
    },
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    associateProject: async () => undefined,
  }
  const page = mountPage({ store, client })
  try {
    await Bun.sleep(0)
    const defaultButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )
    defaultButton!.click()
    await Bun.sleep(0)
    const textarea = page.container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "hello"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const sendButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发送",
    )
    sendButton!.click()
    sendButton!.click()
    await Bun.sleep(20)
    expect(createCalls).toHaveLength(1)
    expect(promptCalls).toHaveLength(1)
    resolvePrompt!()
    await Bun.sleep(0)
  } finally {
    page.dispose()
  }
})


test("a stale insight project association cannot replace a newer target selection", async () => {
  let resolveAssociation: ((value: unknown) => void) | undefined
  const association = new Promise((resolve) => {
    resolveAssociation = resolve
  })
  const withSecondProject: GlobalSidebarBootstrapResponse = {
    ...insightBootstrap,
    projects: [project("p1", "/tmp/a"), project("p2", "/tmp/p2")],
  }
  const store = {
    bootstrap: () => withSecondProject,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "insight", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    associateProject: async () => association,
  }
  const page = mountPage({
    store,
    platform: { openDirectoryPickerDialog: async () => "/tmp/p2" },
    props: { scope: "insight", routeBase: "/insight", agent: "octo_insight" },
  })
  try {
    await Bun.sleep(0)
    const newProject = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("新建项目"),
    )
    newProject!.click()
    await Bun.sleep(0)
    const p1 = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("p1"),
    )
    p1!.click()
    await Bun.sleep(0)
    resolveAssociation!({ status: "created", project: project("p2", "/tmp/p2") })
    await Bun.sleep(0)
    expect(page.container.textContent).toContain("p1")
    expect(page.container.textContent).not.toContain("p2")
  } finally {
    page.dispose()
  }
})

test("double-clicking insight send starts one session and one prompt", async () => {
  let resolvePrompt: (() => void) | undefined
  const promptPromise = new Promise<void>((resolve) => {
    resolvePrompt = resolve
  })
  const createCalls: unknown[] = []
  const promptCalls: unknown[] = []
  const client = {
    session: {
      create: async (input: unknown) => {
        createCalls.push(input)
        return { data: { id: "ses_insight_new" } }
      },
      promptAsync: async (input: unknown) => {
        promptCalls.push(input)
        return promptPromise
      },
    },
  }
  const store = {
    bootstrap: () => insightBootstrap,
    error: () => undefined,
    saveDraft: async (id: string) => ({ id, revision: 1, scope: "insight", content: { text: "" } }),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    groupSessions: () => undefined,
    getDraft: async () => {
      throw new Error("draft was consumed")
    },
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
    associateProject: async () => undefined,
  }
  const page = mountPage({
    store,
    client,
    props: { scope: "insight", routeBase: "/insight", agent: "octo_insight" },
  })
  try {
    await Bun.sleep(0)
    const defaultButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("默认工作区"),
    )
    defaultButton!.click()
    await Bun.sleep(0)
    const textarea = page.container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.value = "hello insight"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(0)
    const sendButton = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发送",
    )
    sendButton!.click()
    sendButton!.click()
    await Bun.sleep(20)
    expect(createCalls).toHaveLength(1)
    expect(createCalls[0]).toMatchObject({ scope: "insight", agent: "octo_insight" })
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]).toMatchObject({ agent: "octo_insight" })
    resolvePrompt!()
    await Bun.sleep(0)
  } finally {
    page.dispose()
  }
})

test("the target selector orders explicitly recent projects before the rest", async () => {
  const recentCalls: string[] = []
  const recentBootstrap: GlobalSidebarBootstrapResponse = {
    ...bootstrap,
    projects: [project("p1", "/tmp/a"), project("p2", "/tmp/b")],
  }
  const store = {
    bootstrap: () => recentBootstrap,
    error: () => undefined,
    recentProjects: () => ["p2"],
    markProjectRecent: (id: string) => recentCalls.push(id),
    loadSummary: async () => {},
    loadGroupSessions: async () => {},
    listDrafts: async () => ({ items: [], nextCursor: undefined, total: 0 }),
  }
  const page = mountPage({ store })
  try {
    await Bun.sleep(0)
    const labels = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button"))
      .map((button) => button.textContent ?? "")
      .filter((text) => text.includes("p1") || text.includes("p2"))
    expect(labels[0]).toContain("p2")
    expect(labels[1]).toContain("p1")

    const p1 = Array.from(page.container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("p1"),
    )
    p1!.click()
    expect(recentCalls).toContain("p1")
  } finally {
    page.dispose()
  }
})
