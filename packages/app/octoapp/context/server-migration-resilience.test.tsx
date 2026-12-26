import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { AsyncStorage } from "@solid-primitives/storage"
import type { Product, Version } from "@/network/types"

// 运行: bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/context/server-migration-resilience.test.tsx
// 迁移的写入失败场景,全部用真实 ServerProvider + 真实持久化,只替换运行环境(存储介质、平台):
//   权限拒绝 / 配额不足(一次、可驱逐、无可驱逐) / 桌面端去抖窗口内进程中断。
// 断言的是磁盘上的原始内容,以及"重启"后迁移能否继续完成。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "server-migration-resilience-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

class MemoryStorage implements Storage {
  values = new Map<string, string>()
  // 成功落盘的每一次内容:用来检查所有中间状态
  writes: string[] = []
  // 存储总预算:所有键合计不得超过它,模拟"存储已满"
  budget?: number
  // 按需拒绝某次写入(抛出的错误决定 persist 走配额分支还是普通失败分支)
  reject?: (key: string, value: string) => Error | undefined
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
    const rejected = this.reject?.(key, value)
    if (rejected) throw rejected
    if (this.budget !== undefined) {
      const others = [...this.values].filter(([name]) => name !== key).reduce((sum, [, item]) => sum + item.length, 0)
      if (others + value.length > this.budget) throw new DOMException("quota", "QuotaExceededError")
    }
    this.values.set(key, value)
    this.writes.push(value)
  }
}

class MemoryAsyncStorage {
  values = new Map<string, string>()
  async getItem(key: string) {
    return this.values.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.values.set(key, value)
  }
  async removeItem(key: string) {
    this.values.delete(key)
  }
}

type ServerContext = ReturnType<typeof import("./server").useServer>
type Stored = {
  list?: Array<{ url: string }>
  lastProject?: Record<string, string>
  lastProjectSelection: Record<string, unknown>
  lastProjectSelectionBackup?: Record<string, unknown>
}
type Shape = typeof import("./server")

const storage = new MemoryStorage()
const desktopStorage = new MemoryAsyncStorage()
// 平台可切换:web 走同步 localStorage,desktop 走异步去抖写
const platform: { platform: "web" | "desktop"; storage?: () => AsyncStorage } = { platform: "web" }
const SERVER_KEY = "opencode.global.dat:server"

let view: ReturnType<typeof import("@/utils/persist").PersistTesting.localStorageWithPrefix>
let persistTesting: typeof import("@/utils/persist").PersistTesting
let ServerProvider: Shape["ServerProvider"]
let ServerConnection: Shape["ServerConnection"]
let useServer: Shape["useServer"]
let shape: Shape

beforeAll(async () => {
  mock.module("@/context/platform", () => ({ usePlatform: () => platform }))
  const persist = await import("@/utils/persist")
  const server = await import("./server")
  view = persist.PersistTesting.localStorageWithPrefix("opencode.global.dat")
  persistTesting = persist.PersistTesting
  ServerProvider = server.ServerProvider
  ServerConnection = server.ServerConnection
  useServer = server.useServer
  shape = server
})

beforeEach(() => {
  // 每个用例都从"全新进程"开始:写失败后持久化层会在进程内停用作用域,这里重置
  persistTesting.resetFallbackScopes()
  view.removeItem("server")
  storage.values.clear()
  storage.writes.length = 0
  storage.budget = undefined
  storage.reject = undefined
  desktopStorage.values.clear()
  platform.platform = "web"
  platform.storage = undefined
  for (const [id, pending] of persistTesting.pendingWrites) {
    clearTimeout(pending.timer)
    persistTesting.pendingWrites.delete(id)
  }
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
})

const productB = { id: 2, name: "Product B" } as unknown as Product
const versionB = { id: 20, name: "v2" } as unknown as Version
const selB = { product: productB, version: versionB }
const selA = { product: { id: 1, name: "Product A" } as unknown as Product }
// 16~22 号 dev 构建用户的磁盘数据
const devBuildData: Stored = {
  lastProject: { local: "/work/b" },
  lastProjectSelection: { local: { "/work/a": selA, "/work/b": selB } },
}
// 播种旧数据不算迁移写入:记录清零,之后 writes 里只有应用自己的写入
const seed = (data: Stored) => {
  view.setItem("server", JSON.stringify(data))
  storage.writes.length = 0
}
const disk = () => storage.values.get(SERVER_KEY)
const diskData = () => JSON.parse(disk() ?? "{}") as Stored
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const mount = () => {
  let server: ServerContext | undefined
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

// 每一次落盘的中间状态都必须成立:某个服务器的选择一旦已是"干净的单份",它的备份必须已经在盘上。
// 这就是"先备份后新值"的写入顺序在磁盘上的体现——任何时刻中断都不会出现"新值在、备份没"的状态。
const everyIntermediateWriteIsResumable = () => {
  expect(storage.writes.length).toBeGreaterThan(0)
  for (const write of storage.writes) {
    const parsed = JSON.parse(write) as Stored
    for (const [key, value] of Object.entries(parsed.lastProjectSelection)) {
      if (shape.isProjectSelection(value) && !shape.isProjectSelectionsByDirectory(value)) {
        expect(parsed.lastProjectSelectionBackup?.[key]).toBeDefined()
      }
    }
  }
}

describe("migration when persistence fails keeps the old data recoverable", () => {
  test("quota exceeded once: the retry lands and every intermediate write is resumable", async () => {
    seed(devBuildData)
    let attempts = 0
    storage.reject = () => (attempts++ === 0 ? new DOMException("quota", "QuotaExceededError") : undefined)
    const app = mount()
    await settle()
    expect(app.server().projects.lastSelection()).toEqual(selB)
    expect(diskData().lastProjectSelection.local).toEqual(selB)
    expect(diskData().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    everyIntermediateWriteIsResumable()
    app.dispose()
  })

  test("storage full but another key can be evicted: the migration lands and the old data is in the backup", async () => {
    seed(devBuildData)
    storage.values.set("opencode.other", "x".repeat(200))
    storage.budget = [...storage.values.values()].reduce((sum, item) => sum + item.length, 0)
    const app = mount()
    await settle()
    expect(app.server().projects.lastSelection()).toEqual(selB)
    expect(diskData().lastProjectSelection.local).toEqual(selB)
    expect(diskData().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    everyIntermediateWriteIsResumable()
    app.dispose()
  })

  test("desktop: killed inside the debounce window leaves the old data on disk, and the next start completes it", async () => {
    desktopStorage.values.set("server", JSON.stringify(devBuildData))
    platform.platform = "desktop"
    platform.storage = () => desktopStorage
    const first = mount()
    await settle()
    // 内存里已迁移,但写入还在 300ms 去抖窗口里;此刻进程被杀(未冲刷)。
    // 首次读取时持久化层会把数据归一化后回写(补默认字段),旧数据本身原样保留
    expect(first.server().projects.lastSelection()).toEqual(selB)
    first.dispose()
    for (const [id, pending] of persistTesting.pendingWrites) {
      clearTimeout(pending.timer)
      persistTesting.pendingWrites.delete(id)
    }
    const afterKill = JSON.parse(desktopStorage.values.get("server")!) as Stored
    expect(afterKill.lastProjectSelection).toEqual(devBuildData.lastProjectSelection)
    expect(afterKill.lastProjectSelectionBackup ?? {}).toEqual({})

    // 下次启动:从旧数据重新迁移,这次让去抖写落地
    const second = mount()
    await new Promise<void>((resolve) => setTimeout(resolve, 400))
    expect(second.server().projects.lastSelection()).toEqual(selB)
    const landed = JSON.parse(desktopStorage.values.get("server")!) as Stored
    expect(landed.lastProjectSelection.local).toEqual(selB)
    expect(landed.lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    second.dispose()

    // 再次启动:零写入
    const before = desktopStorage.values.get("server")
    const third = mount()
    await new Promise<void>((resolve) => setTimeout(resolve, 400))
    expect(desktopStorage.values.get("server")).toBe(before)
    third.dispose()
  })

  // 下面两个场景里写入最终失败:内存里已完成迁移(本次会话看到的是新值),磁盘上必须是完整的旧数据
  test("write rejected (permissions): the old data stays on disk untouched", async () => {
    seed(devBuildData)
    storage.reject = () => new Error("The operation is insecure")
    const seeded = disk()
    const app = mount()
    await settle()
    expect(app.server().projects.lastSelection()).toEqual(selB)
    expect(disk()).toBe(seeded)
    expect(storage.writes).toEqual([])
    app.dispose()
  })

  test("storage full with nothing to evict: the write is abandoned, the old data stays, the next start completes it", async () => {
    seed(devBuildData)
    storage.budget = disk()!.length
    const seeded = disk()
    const app = mount()
    await settle()
    // 内存里已迁移,用户本次会话看到的是新值;磁盘上仍是完整的旧数据
    expect(app.server().projects.lastSelection()).toEqual(selB)
    expect(disk()).toBe(seeded)
    app.dispose()

    // 腾出空间后的下一次启动(新进程:上一会话因写失败而停用的作用域恢复可用):从旧数据重新迁移并落地
    persistTesting.resetFallbackScopes()
    storage.budget = undefined
    const next = mount()
    await settle()
    expect(next.server().projects.lastSelection()).toEqual(selB)
    expect(diskData().lastProjectSelection.local).toEqual(selB)
    expect(diskData().lastProjectSelectionBackup?.local).toEqual(devBuildData.lastProjectSelection.local)
    next.dispose()
  })
})
