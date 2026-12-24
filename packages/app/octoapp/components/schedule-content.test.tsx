import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"

// 运行方式(与 schedule-sidebar-section 同模式,按需单文件跑,勿混进整目录批跑):
//   bun test --conditions=browser --preload ./happydom.ts ./octoapp/components/schedule-content.test.tsx
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "schedule-content-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { ScheduleContent } = await import("@/components/schedule-content")
const sdkContext = await import("@/context/global-sdk")
const layoutContext = await import("@/context/layout")
const platformContext = await import("@/context/platform")
const projectDir = await import("@/hooks/use-project-dir")
const dialogContext = await import("@opencode-ai/ui/context/dialog")
const sidebarContext = await import("@/context/global-sidebar")
const serverContext = await import("@/context/server")
const router = await import("@solidjs/router")
const { tracker } = await import("@/utils/tracker")
const toast = await import("@opencode-ai/ui/toast")

// 「在对话中创建」与侧栏[新建对话]同行为:跳当前 surface 路由主页(/make 或
// /insight,无会话 ID)并标记 tab 新建对话态;不预建会话(原实现 session.create
// 后跳 /route/{id} 落在空白会话页,还留下空会话)。
async function contentHarness(sidebarSource: "make" | "insight") {
  const url = `http://schedule-content-${crypto.randomUUID()}.test`
  const requests: Array<{ method: string; path: string }> = []
  const navigations: string[] = []
  const setNewConversationCalls: Array<[string, boolean]> = []
  const transport = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      requests.push({ method: request.method, path })
      if (path === "/schedule/history") return Response.json([])
      if (path === "/schedule") return Response.json({ tasks: [] })
      return Response.json({})
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const sdk = {
    url,
    logIdentity: `${url}#anon`,
    connected: true,
    client: createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true }),
    // 8c0b4a472 给 global-sdk 返回值加了 connected,测试假对象需同步补齐
    // (f1f7b2e40 曾补过,dev 合并把新版测试文件带进来后丢失,重新补上)
    event: { on: () => () => {}, listen: () => () => {}, start: async () => {} },
    createClient: (options: Parameters<ReturnType<typeof sdkContext.useGlobalSDK>["createClient"]>[0]) =>
      createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true, ...options }),
  }
  const sidebarProject = {
    id: "p-test",
    kind: "linked",
    baseProjectId: "p-test",
    displayName: "Test",
    path: "/test",
    pathKey: "/test",
    pinned: false,
    position: 0,
    hiddenAt: undefined,
    timeCreated: 1,
    timeUpdated: 1,
  }
  const spies = [
    spyOn(sdkContext, "useGlobalSDK").mockReturnValue(sdk as ReturnType<typeof sdkContext.useGlobalSDK>),
    spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue({
      bootstrap: () => ({
        enabledScopes: ["make", "insight"],
        defaultProject: { ...sidebarProject, id: "default", kind: "default", path: "/home" },
        projects: [sidebarProject],
        conflicts: { count: 0 },
        migration: { state: "done" },
        version: "1",
      }),
      projectByPath: (path: string) => (path === "/test" ? sidebarProject : undefined),
      markProjectRecent: () => {},
    } as unknown as ReturnType<typeof sidebarContext.useGlobalSidebar>),
    spyOn(serverContext, "useServer").mockReturnValue({
      projects: { last: () => "/test", touch: () => {} },
    } as unknown as ReturnType<typeof serverContext.useServer>),
    spyOn(layoutContext, "useLayout").mockReturnValue({
      sidebarSource: { get: () => sidebarSource },
      lastSessionPerTab: {
        setNewConversation: (tab: string, value: boolean) => setNewConversationCalls.push([tab, value]),
        newConversation: () => false,
      },
    } as unknown as ReturnType<typeof layoutContext.useLayout>),
    spyOn(platformContext, "usePlatform").mockReturnValue({ platform: "web" } as ReturnType<
      typeof platformContext.usePlatform
    >),
    spyOn(projectDir, "useProjectDir").mockReturnValue((() => "/test") as ReturnType<typeof projectDir.useProjectDir>),
    spyOn(dialogContext, "useDialog").mockReturnValue({ active: undefined, show: () => {}, close: () => {} } as ReturnType<
      typeof dialogContext.useDialog
    >),
    spyOn(router, "useNavigate").mockReturnValue(((to: string) => {
      navigations.push(to)
    }) as ReturnType<typeof router.useNavigate>),
    spyOn(router, "useLocation").mockReturnValue({ pathname: "/test" } as ReturnType<typeof router.useLocation>),
    spyOn(tracker, "interaction").mockImplementation(() => {}),
    spyOn(toast, "showToast").mockImplementation(() => 0),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(ScheduleContent, {}), container)
  const restore = () => {
    dispose()
    container.remove()
    for (const spy of spies) spy.mockRestore()
  }
  return { requests, navigations, setNewConversationCalls, restore, container }
}

const clickCreateInChat = async (container: HTMLElement) => {
  const button = [...container.querySelectorAll("button")].find((el) => el.textContent === "在对话中创建")
  if (!button) throw new Error("在对话中创建 button not found")
  button.click()
  await Bun.sleep(20)
}

test("在对话中创建:insight surface 跳路由主页并标记新建对话态,不预建会话", async () => {
  const value = await contentHarness("insight")
  try {
    await Bun.sleep(30)
    await clickCreateInChat(value.container)

    expect(value.navigations.at(-1)).toMatch(/^\/insight\?draft=/)
    expect(value.setNewConversationCalls).toEqual([["cowork", true]])
    expect(value.requests.some((request) => request.path === "/session")).toBe(false)
  } finally {
    value.restore()
  }
})

test("在对话中创建:make surface 跳 /make 并标记 make tab", async () => {
  const value = await contentHarness("make")
  try {
    await Bun.sleep(30)
    await clickCreateInChat(value.container)

    expect(value.navigations.at(-1)).toMatch(/^\/make\?draft=/)
    expect(value.setNewConversationCalls).toEqual([["make", true]])
    expect(value.requests.some((request) => request.path === "/session")).toBe(false)
  } finally {
    value.restore()
  }
})
