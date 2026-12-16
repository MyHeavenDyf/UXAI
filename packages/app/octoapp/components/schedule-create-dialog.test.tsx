import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, onMount } from "solid-js"
import { render } from "solid-js/web"
import { createOpencodeClient, type ScheduleTask } from "@opencode-ai/sdk/v2/client"

// 运行方式(按需单文件,勿混进整目录批跑,原因见 schedule-sidebar-section.test.tsx):
//   bun test --conditions=browser --preload ./happydom.ts ./octoapp/components/schedule-create-dialog.test.tsx
// 注意:含 JSX 的依赖(含本文件)一律动态 import——静态 import 会在 plugin()
// 注册前执行,bun 用默认 React 转换加载 .tsx 导致 "React is not defined"。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "schedule-create-dialog-dom-test",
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
const { ScheduleCreateDialog } = await import("@/components/schedule-create-dialog")
const { DialogProvider, useDialog } = await import("@opencode-ai/ui/context/dialog")
const sdkContext = await import("@/context/global-sdk")
const platformContext = await import("@/context/platform")
const modelsContext = await import("@/context/models")
const router = await import("@solidjs/router")
const { tracker } = await import("@/utils/tracker")
const toast = await import("@opencode-ai/ui/toast")

function task(extra: Partial<ScheduleTask> = {}): ScheduleTask {
  return {
    id: "sch_task01",
    directory: "/test",
    name: "每周构建检查",
    prompt: "run bun typecheck",
    schedule_kind: "weekly",
    schedule: { kind: "weekly", days: [1, 3, 5], time: "09:30" },
    session_target: "isolated",
    source: "user",
    status: "enabled",
    next_run_at: Date.now() + 86_400_000,
    timeout_ms: 900_000,
    time_created: 1,
    time_updated: 1,
    ...extra,
  }
}

// 弹窗走真实 DialogProvider + useDialog().show 渲染(Dialog 组件依赖 Kobalte
// 根上下文,不能裸挂)。SDK transport mock 捕获请求体。
type ModelsMock = ReturnType<typeof modelsContext.useModels>

const fullModelsMock: ModelsMock = {
  list: () => [
    { id: "glm-5.3", name: "glm-5.3", provider: { id: "hs", name: "HS" } },
    { id: "glm-5.4", name: "glm-5.4", provider: { id: "hs", name: "HS" } },
  ],
  visible: () => true,
  // 预填兜底取最近使用的可见模型
  recent: { list: () => [{ providerID: "hs", modelID: "glm-5.3" }] },
} as unknown as ModelsMock

const emptyModelsMock: ModelsMock = {
  list: () => [],
  visible: () => false,
  recent: { list: () => [] },
} as unknown as ModelsMock

async function dialogHarness(props: { task?: ScheduleTask; agent?: string; models?: ModelsMock } = {}) {
  const url = `http://schedule-dialog-${crypto.randomUUID()}.test`
  const requests: Array<{ method: string; path: string; body: unknown }> = []
  let respond = (_path: string) => Response.json(task())
  const transport = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      const body = request.method === "GET" ? undefined : await request.json().catch(() => undefined)
      requests.push({ method: request.method, path, body })
      return respond(path)
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const sdk = {
    url,
    connected: true,
    client: createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true }),
    event: { on: () => () => {}, listen: () => () => {}, start: async () => {} },
    createClient: (options: Parameters<ReturnType<typeof sdkContext.useGlobalSDK>["createClient"]>[0]) =>
      createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: true, ...options }),
  }
  const spies = [
    spyOn(sdkContext, "useGlobalSDK").mockReturnValue(sdk as ReturnType<typeof sdkContext.useGlobalSDK>),
    spyOn(platformContext, "usePlatform").mockReturnValue({ platform: "web" } as ReturnType<
      typeof platformContext.usePlatform
    >),
    spyOn(modelsContext, "useModels").mockReturnValue(props.models ?? fullModelsMock),
    spyOn(router, "useNavigate").mockReturnValue(() => {}),
    spyOn(router, "useLocation").mockReturnValue({ pathname: "/test" } as ReturnType<typeof router.useLocation>),
    spyOn(tracker, "interaction").mockImplementation(() => {}),
    spyOn(toast, "showToast").mockImplementation(() => 0),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const DialogHost = (): null => {
    const dialog = useDialog()
    onMount(() =>
      dialog.show(() =>
        createComponent(ScheduleCreateDialog, {
          directory: "/test",
          agent: props.agent,
          task: props.task,
          onSaved: () => {},
        }),
      ),
    )
    return null
  }
  // children 断言绕开 ui 包对 JSX.Element 的窄解析(函数子节点在 solid 运行时合法)
  const unmount = render(
    () => createComponent(DialogProvider, { children: (() => createComponent(DialogHost, {})) as never }),
    container,
  )
  await Bun.sleep(30)
  return {
    container: document.body,
    requests,
    setRespond: (fn: (path: string) => Response) => (respond = fn),
    dispose: () => {
      unmount()
      container.remove()
      document.querySelector("[data-component=dialog-overlay]")?.remove()
      document.querySelector("[data-component=dialog]")?.parentElement?.remove()
      spies.forEach((spy) => spy.mockRestore())
    },
  }
}

test("编辑模式:预填任务字段并提交部分更新", async () => {
  const value = await dialogHarness({ task: task() })
  try {
    expect(value.container.textContent).toContain("编辑定时任务")
    const nameInput = value.container.querySelector('input[aria-label="任务名称"]') as HTMLInputElement
    expect(nameInput.value).toBe("每周构建检查")
    const textarea = value.container.querySelector("textarea") as HTMLTextAreaElement
    expect(textarea.value).toBe("run bun typecheck")
    // 下次执行提示(编辑模式独有)
    expect(value.container.textContent).toContain("下次执行")
    // ScheduleSelect(Kobalte 自定义下拉)在 happy-dom 里不可交互,预填值经由
    // 提交请求体断言(KIND/时间/星期均来自任务预填)
    const save = [...value.container.querySelectorAll("button")].find((el) => el.textContent === "保存")!
    save.click()
    await Bun.sleep(50)

    const update = value.requests.find((r) => r.method === "PATCH" && r.path === "/schedule/sch_task01")
    expect(update).toBeDefined()
    const body = update!.body as Record<string, unknown>
    expect(body.name).toBe("每周构建检查")
    expect(body.prompt).toBe("run bun typecheck")
    expect(body.schedule_kind).toBe("weekly")
    expect(body.time).toBe("09:30")
    expect(body.days).toEqual([1, 3, 5])
    // 任务未配置模型 → 预填最近使用的可见模型,必选提交(不再有 null = 清除覆盖)
    expect(body.model).toEqual({ providerID: "hs", modelID: "glm-5.3" })
    // agent 不随编辑提交(保持原 surface)
    expect(body.agent).toBeUndefined()
  } finally {
    value.dispose()
  }
})

test("新建模式:提交走 create 且带 agent", async () => {
  const value = await dialogHarness({ agent: "octo_make" })
  try {
    expect(value.container.textContent).toContain("新建定时任务")
    const textarea = value.container.querySelector("textarea") as HTMLTextAreaElement
    textarea.value = "写周报"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    const save = [...value.container.querySelectorAll("button")].find((el) => el.textContent === "保存")!
    const time = value.container.querySelector<HTMLInputElement>('input[aria-label="执行时间"]')!
    time.value = "24:00"
    time.dispatchEvent(new Event("input", { bubbles: true }))
    save.click()
    expect(time.getAttribute("aria-invalid")).toBe("true")
    expect(value.requests.some((request) => request.method === "POST" && request.path === "/schedule")).toBe(false)
    time.value = "9:23"
    time.dispatchEvent(new Event("input", { bubbles: true }))
    save.click()
    await Bun.sleep(50)

    const create = value.requests.find((r) => r.method === "POST" && r.path === "/schedule")
    expect(create).toBeDefined()
    const body = create!.body as Record<string, unknown>
    expect(body.prompt).toBe("写周报")
    expect(body.time).toBe("09:23")
    expect(body.agent).toBe("octo_make")
    // 模型必选:预填最近使用的可见模型
    expect(body.model).toEqual({ providerID: "hs", modelID: "glm-5.3" })
  } finally {
    value.dispose()
  }
})

test("无可用模型时拦截提交并提示选择模型", async () => {
  const value = await dialogHarness({ models: emptyModelsMock })
  try {
    const textarea = value.container.querySelector("textarea") as HTMLTextAreaElement
    textarea.value = "写周报"
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
    const save = [...value.container.querySelectorAll("button")].find((el) => el.textContent === "保存")!
    save.click()
    await Bun.sleep(50)

    expect(value.container.textContent).toContain("请选择模型")
    expect(value.requests.some((request) => request.method === "POST" && request.path === "/schedule")).toBe(false)
  } finally {
    value.dispose()
  }
})
