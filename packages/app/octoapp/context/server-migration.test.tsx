import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { PersistTesting } from "@/utils/persist"
import type { Product, Version } from "@/network/types"

// 运行方式(依赖 solid-js 客户端构建,与仓库里其他 Solid 测试一致):
//   bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/context/server-migration.test.tsx
// bun 默认按 React 转换 .tsx,这里改用 Solid 的转换(与 studio 系列测试同一套做法)
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "server-migration-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

// 端到端:真实持久化(localStorage 的内存实现)+ 真实 ServerProvider,不替身被测逻辑。
// 从"存量用户磁盘上的旧数据"出发,走完 启动 → 水合 → 迁移 → 读取 → 切目录 → 保存,
// 断言的是用户看到的内容(lastSelection())和落盘的内容,而不是内部函数。

class MemoryStorage implements Storage {
  values = new Map<string, string>()
  get length() {
    return this.values.size
  }
  clear() {
    this.values.clear()
  }
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.values.delete(key)
  }
  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

type ServerContext = ReturnType<typeof import("./server").useServer>
type Stored = {
  list?: Array<{ url: string }>
  lastProject?: Record<string, string>
  lastProjectSelection: Record<string, unknown>
  lastProjectSelectionBackup?: Record<string, unknown>
}

const storage = new MemoryStorage()
// 与应用相同的持久化视图:同一个前缀、同一个键
let view: ReturnType<typeof PersistTesting.localStorageWithPrefix>
let ServerProvider: typeof import("./server").ServerProvider
let ServerConnection: typeof import("./server").ServerConnection
let useServer: typeof import("./server").useServer

beforeAll(async () => {
  mock.module("@/context/platform", () => ({ usePlatform: () => ({ platform: "web" }) }))
  const persist = await import("@/utils/persist")
  const server = await import("./server")
  view = persist.PersistTesting.localStorageWithPrefix("opencode.global.dat")
  ServerProvider = server.ServerProvider
  ServerConnection = server.ServerConnection
  useServer = server.useServer
})

beforeEach(() => {
  view.removeItem("server")
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
})

const productA = { id: 1, name: "Product A" } as unknown as Product
const productB = { id: 2, name: "Product B" } as unknown as Product
const productC = { id: 3, name: "Product C" } as unknown as Product
const versionA = { id: 10, name: "v1" } as unknown as Version
const versionB = { id: 20, name: "v2" } as unknown as Version
const selA = { product: productA, version: versionA }
const selB = { product: productB, version: versionB }
const selC = { product: productC }
// 16~22 号 dev 构建用户的磁盘数据:按目录,且没有备份字段
const devBuildData: Stored = {
  lastProject: { local: "/work/b" },
  lastProjectSelection: { local: { "/work/a": selA, "/work/b": selB, "/work/c": selC } },
}

const seed = (data: Stored) => view.setItem("server", JSON.stringify(data))
const stored = () => JSON.parse(view.getItem("server") ?? "{}") as Stored
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

// 挂载真实 Provider(与其他 Solid 测试同一写法)。Provider 带 ready 门控:持久化就绪前不渲染子节点,
// 与真实应用一致,所以调用方要先 await settle() 再读 server
const mount = () => {
  let server: ServerContext | undefined
  // 子组件在 Provider 之下渲染,由此取得真实上下文。
  // 入口文件不经 Solid 转换(与 studio 系列测试一样),所以用 createComponent;children 用 getter 惰性创建
  const Capture = (): JSX.Element => {
    server = useServer()
    return undefined
  }
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(ServerProvider, {
        defaultServer: ServerConnection.Key.make("sidecar"),
        disableHealthCheck: true,
        get children() {
          return createComponent(Capture, {})
        },
      }),
    container,
  )
  return {
    server: () => {
      if (!server) throw new Error("ServerProvider did not provide its context")
      return server
    },
    dispose: () => (unmount(), container.remove()),
  }
}

describe("project selection on the real provider + real persistence: upgrade, project switch, server switch, save, restart", () => {
  test("a dev-build user with several projects sees the same selection as before, and nothing is lost", async () => {
    seed(devBuildData)
    const app = mount()
    await settle()
    const server = app.server()

    // 升级前该用户停在 /work/b,看到的是 B 的产品/版本;升级后第一次打开看到的仍是它
    expect(server.projects.lastSelection()).toEqual(selB)
    expect(server.projects.last()).toBe("/work/b")

    // 切到别的项目:选择不变、对象也不变(不触发引用方重算)——与按目录存储出现之前一致
    const before = server.projects.lastSelection()
    server.projects.touch("/work/a")
    expect(server.projects.last()).toBe("/work/a")
    expect(server.projects.lastSelection()).toBe(before)
    expect(server.projects.lastSelection()).toEqual(selB)

    // 落盘:当前选择已是干净的单份;其余项目的选择完整留在备份里
    expect(stored().lastProjectSelection.local).toEqual(selB)
    expect(stored().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)

    // 用户重新选择并保存:只更新当前选择,备份不动
    server.projects.saveSelection({ product: productC })
    await settle()
    expect(server.projects.lastSelection()).toEqual({ product: productC })
    expect(stored().lastProjectSelection.local).toEqual({ product: productC })
    expect(stored().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    app.dispose()
  })

  test("a user from before the 16th (already single) is not touched at all", async () => {
    const single: Stored = { lastProject: { local: "/work/a" }, lastProjectSelection: { local: selA } }
    seed(single)
    const app = mount()
    await settle()
    const server = app.server()

    expect(server.projects.lastSelection()).toEqual(selA)
    expect(stored().lastProjectSelection).toEqual(single.lastProjectSelection)
    expect(stored().lastProjectSelectionBackup).toEqual({})
    app.dispose()
  })

  test("legacy data whose current project is unknown waits, then collapses to the project the user opens", async () => {
    const unknownCurrent: Stored = {
      lastProjectSelection: { local: { "/work/a": selA, "/work/c": selC } },
    }
    seed(unknownCurrent)
    const app = mount()
    await settle()
    const server = app.server()

    // 当前目录未知时不猜:迁移不写任何东西
    expect(stored().lastProjectSelection).toEqual(unknownCurrent.lastProjectSelection)
    expect(stored().lastProjectSelectionBackup).toEqual({})

    // 一打开项目,就用用户正在看的这个项目的选择完成收拢:眼前显示的内容不变,其余留在备份里
    server.projects.touch("/work/c")
    await settle()
    expect(server.projects.lastSelection()).toEqual(selC)
    expect(stored().lastProjectSelection.local).toEqual(selC)
    expect(stored().lastProjectSelectionBackup?.local).toEqual(unknownCurrent.lastProjectSelection.local)

    // 此后按服务器单份:切到别的项目也不再变化
    server.projects.touch("/work/a")
    await settle()
    expect(server.projects.lastSelection()).toEqual(selC)
    app.dispose()
  })

  // 以下四个动作是 Insight / Make / Pattern / 归档 / 资产库 共同依赖的路径(它们都只经 useProjectSelection 读取)
  test("server switch: each server keeps its own selection and its own last project", async () => {
    seed({
      list: [{ url: "https://x.test" }],
      lastProject: { local: "/work/a", "https://x.test": "/work/c" },
      lastProjectSelection: { local: selA, "https://x.test": selC },
    })
    const app = mount()
    await settle()
    const server = app.server()
    expect(server.projects.lastSelection()).toEqual(selA)
    expect(server.projects.last()).toBe("/work/a")

    server.setActive(ServerConnection.Key.make("https://x.test"))
    expect(server.projects.lastSelection()).toEqual(selC)
    expect(server.projects.last()).toBe("/work/c")

    server.setActive(ServerConnection.Key.make("sidecar"))
    expect(server.projects.lastSelection()).toEqual(selA)
    expect(server.projects.last()).toBe("/work/a")
    app.dispose()
  })

  test("restart: what was saved and opened before is exactly what comes back", async () => {
    seed(devBuildData)
    const first = mount()
    await settle()
    const server = first.server()
    server.projects.touch("/work/c")
    server.projects.saveSelection({ product: productC })
    await settle()
    const beforeRestart = stored()
    first.dispose()

    const second = mount()
    await settle()
    const restarted = second.server()
    expect(restarted.projects.last()).toBe("/work/c")
    expect(restarted.projects.lastSelection()).toEqual({ product: productC })
    // 重启不产生新的写入:迁移与备份都已是终态
    expect(stored()).toEqual(beforeRestart)
    expect(stored().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    second.dispose()
  })

  test("a corrupt server record does not break the others and can still be saved over", async () => {
    seed({
      list: [{ url: "https://x.test" }],
      lastProjectSelection: { local: null, "https://x.test": selC },
    })
    const app = mount()
    await settle()
    const server = app.server()
    // 损坏的服务器:读到空,不崩溃
    expect(server.projects.lastSelection()).toBeUndefined()
    server.setActive(ServerConnection.Key.make("https://x.test"))
    expect(server.projects.lastSelection()).toEqual(selC)
    // 回到损坏的服务器并重新选择:正常写入
    server.setActive(ServerConnection.Key.make("sidecar"))
    server.projects.saveSelection(selB)
    await settle()
    expect(server.projects.lastSelection()).toEqual(selB)
    expect(stored().lastProjectSelection.local).toEqual(selB)
    expect(stored().lastProjectSelection["https://x.test"]).toEqual(selC)
    app.dispose()
  })
})
