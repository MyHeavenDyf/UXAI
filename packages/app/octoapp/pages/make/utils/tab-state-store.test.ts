/**
 * 每 session tab 状态持久化测试。
 *
 * 覆盖:round-trip、design-plan 排除、内容内联规则(无 filePath 才内联 + 大小上限)、
 * tab 数量上限(activeId 兜底保留)、配额降级、脏数据防御、清理;
 * 以及写入时序与退出窗口(64KB 边界、空闲帧补写、pagehide 同步 flush、
 * 崩溃 / SIGKILL 下磁盘上真正剩下什么)。
 *
 * 运行(在 packages/app 下,用仓库钉住的 bun 1.3.13):
 *   bun test --preload ./happydom.ts ./octoapp/pages/make/utils/tab-state-store.test.ts
 * 本文件只 type-import tab-store,不加载 solid-js,不需要 --conditions=browser。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { ResultTab } from "../components/result-viewer/tab-store"
import { clearSessionTabs, flushPendingTabWrites, loadSessionTabs, saveSessionTabs } from "./tab-state-store"

function makeTab(overrides: Partial<ResultTab> & { id: string }): ResultTab {
  return {
    title: "tab",
    type: "html",
    content: "",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

/** 用可编程 stub 替换 globalThis.localStorage(happy-dom 下补丁 Storage.prototype 不生效) */
function withLocalStorageStub(
  setItem: (store: Map<string, string>, k: string, v: string) => void,
  run: () => void,
) {
  const original = globalThis.localStorage
  const store = new Map<string, string>()
  const stub = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => setItem(store, k, v),
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  }
  Object.defineProperty(globalThis, "localStorage", { value: stub, configurable: true, writable: true })
  try {
    run()
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, writable: true })
  }
}

type TabStateStore = typeof import("./tab-state-store")

/** localStorage 里实际存着的存档形状(只取断言需要的字段) */
type RawState = {
  version: number
  savedAt: number
  activeId: string | null
  tabs: { id: string; content: string; createdAt: string; filePath?: string }[]
}

/** 直接读磁盘上的原始 JSON,不经 loadSessionTabs(它会优先读内存挂起) */
function readRaw(sessionId: string): RawState | null {
  const raw = localStorage.getItem(`octo:make:tabs:${sessionId}`)
  return raw === null ? null : (JSON.parse(raw) as RawState)
}

function inlineCharsOf(raw: string): number {
  return (JSON.parse(raw) as RawState).tabs.reduce((total, tab) => total + tab.content.length, 0)
}

type WriteRecord = { key: string; inlineChars: number }

/**
 * Map 版 localStorage + 写入流水(顺序 / 每次写入的内联字符数)。
 * onSetItem 在真正写入前调用,抛错即模拟配额不足(该次写入不落盘、不记入流水)。
 */
async function withRecordingStorage<T>(
  run: (writes: WriteRecord[]) => Promise<T> | T,
  onSetItem?: (callIndex: number) => void,
): Promise<T> {
  const original = globalThis.localStorage
  const store = new Map<string, string>()
  const writes: WriteRecord[] = []
  const stub = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      onSetItem?.(writes.length)
      writes.push({ key: k, inlineChars: inlineCharsOf(v) })
      store.set(k, v)
    },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  }
  Object.defineProperty(globalThis, "localStorage", { value: stub, configurable: true, writable: true })
  try {
    return await run(writes)
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, writable: true })
  }
}

type IdleTask = { run: () => void; timeout: number | undefined }

/**
 * 可编程的 requestIdleCallback:只排队不执行,由用例决定何时触发空闲帧,
 * 从而检查「空闲帧之前 / 之后」磁盘上的真实内容。happy-dom 没有 requestIdleCallback,
 * 不打桩时实现走的是 setTimeout(run, 0) 兜底。
 */
async function withIdleCallbackStub<T>(run: (tasks: IdleTask[]) => Promise<T> | T): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "requestIdleCallback")
  const tasks: IdleTask[] = []
  Object.defineProperty(globalThis, "requestIdleCallback", {
    value: (callback: () => void, options?: { timeout?: number }) => {
      tasks.push({ run: callback, timeout: options?.timeout })
      return tasks.length
    },
    configurable: true,
    writable: true,
  })
  try {
    return await run(tasks)
  } finally {
    if (original) Object.defineProperty(globalThis, "requestIdleCallback", original)
    else Reflect.deleteProperty(globalThis, "requestIdleCallback")
  }
}

const liveStores: TabStateStore[] = []
let freshSeq = 0

/**
 * 全新模块实例:模块级 pendingWrites / flushScheduled 归零,只共享 localStorage。
 * 等价于「页面刷新 / 渲染进程崩溃后重新加载模块」的内存状态,用来检查磁盘上真正留下了什么。
 */
async function freshStore(): Promise<TabStateStore> {
  const store: TabStateStore = await import(`./tab-state-store?fresh=${++freshSeq}`)
  liveStores.push(store)
  return store
}

describe("tab-state-store", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(async () => {
    // 挂起写入是模块级状态:每个实例都刷一次再清空,避免用例间串味
    for (const store of liveStores.splice(0)) store.flushPendingTabWrites()
    flushPendingTabWrites()
    localStorage.clear()
    // 让 setTimeout 兜底回调跑完,flushScheduled 复位
    await Bun.sleep(5)
    localStorage.clear()
  })

  test("round-trip:无 filePath 的 tab 内联内容,有 filePath 的只存元数据", () => {
    saveSessionTabs("s1", [
      makeTab({ id: "html-1", type: "html", filePath: "D:/p/.octo/s1/outputs/a.html", content: "<html>x</html>" }),
      makeTab({ id: "diagram-1", type: "diagram", content: "flowchart TD" }),
    ], "diagram-1")

    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs).toHaveLength(2)
    expect(loaded.activeId).toBe("diagram-1")
    // createdAt 还原为 Date
    expect(loaded.tabs[0].createdAt instanceof Date).toBe(true)
    // filePath tab 内容置空(恢复时由调用方从磁盘水合)
    expect(loaded.tabs[0].content).toBe("")
    expect(loaded.tabs[0].filePath).toBe("D:/p/.octo/s1/outputs/a.html")
    // 无 filePath 的 tab 内容内联保留
    expect(loaded.tabs[1].content).toBe("flowchart TD")
  })

  test("design-plan 不纳入持久化", () => {
    saveSessionTabs("s1", [
      makeTab({ id: "plan:s1:plan-x", type: "design-plan", content: "# 方案" }),
      makeTab({ id: "html-1", type: "html", filePath: "a.html" }),
    ], "html-1")

    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs.map((t) => t.type)).toEqual(["html"])
  })

  test("无 filePath 但内容超限 → 内容置空(降级为不可恢复内容)", () => {
    const big = "x".repeat(128 * 1024 + 1)
    saveSessionTabs("s1", [makeTab({ id: "d1", type: "diagram", content: big })], null)

    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs[0].content).toBe("")
  })

  test("tab 数量上限:按 lastActivatedAt 保留最近 20 个,activeId 兜底保留", () => {
    const tabs = Array.from({ length: 25 }, (_, i) =>
      makeTab({ id: `t${i}`, type: "html", filePath: `f${i}.html`, lastActivatedAt: i }),
    )
    saveSessionTabs("s1", tabs, "t24")

    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs).toHaveLength(20)
    expect(loaded.activeId).toBe("t24")

    // activeId 不在 top 20 时仍保留该 tab
    saveSessionTabs("s1", tabs, "t0")
    const loaded2 = loadSessionTabs("s1")!
    expect(loaded2.tabs).toHaveLength(21)
    expect(loaded2.tabs.some((t) => t.id === "t0")).toBe(true)
    expect(loaded2.activeId).toBe("t0")
  })

  test("保存顺序保留(不按 lastActivatedAt 重排)", () => {
    saveSessionTabs("s1", [
      makeTab({ id: "a", type: "html", filePath: "a.html", lastActivatedAt: 99 }),
      makeTab({ id: "b", type: "html", filePath: "b.html", lastActivatedAt: 1 }),
    ], "a")

    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs.map((t) => t.id)).toEqual(["a", "b"])
  })

  test("配额不足:只告警跳过本次,不再整份去内容重序列化重试", () => {
    let call = 0
    withLocalStorageStub(
      (store, k, v) => {
        call++
        if (call === 1) throw new Error("QuotaExceededError")
        store.set(k, v)
      },
      () => {
        saveSessionTabs("s1", [makeTab({ id: "d1", type: "diagram", content: "mermaid" })], "d1")
        // 失败路径不再重试(重试要在失败后再付一次全量 stringify),本次存档直接放弃。
        expect(call).toBe(1)
        expect(loadSessionTabs("s1")).toBeNull()
      },
    )
  })

  test("配额持续不足:不抛异常,静默放弃", () => {
    withLocalStorageStub(
      () => {
        throw new Error("QuotaExceededError")
      },
      () => {
        expect(() => saveSessionTabs("s1", [makeTab({ id: "d1", type: "diagram" })], null)).not.toThrow()
        expect(loadSessionTabs("s1")).toBeNull()
      },
    )
  })

  test("大存档:同步只写元数据保底,flush 后补写完整内容", () => {
    const big = "x".repeat(64 * 1024 + 1)
    saveSessionTabs("s2", [makeTab({ id: "d1", type: "diagram", content: big })], "d1")
    // 关键帧上只同步落地不含 content 的元数据(tab 列表 / activeId 不丢)
    const floor = JSON.parse(localStorage.getItem("octo:make:tabs:s2") as string)
    expect(floor.tabs[0].content).toBe("")
    // 同进程内读回拿到挂起的完整存档(最新真相)
    expect(loadSessionTabs("s2")!.tabs[0].content).toHaveLength(big.length)
    // 卸载 / 刷新路径同步 flush,完整内容落盘
    flushPendingTabWrites()
    const flushed = JSON.parse(localStorage.getItem("octo:make:tabs:s2") as string)
    expect(flushed.tabs[0].content).toHaveLength(big.length)
  })

  test("脏数据防御:非法 JSON / 版本不匹配 / 缺 id / 非法日期", () => {
    localStorage.setItem("octo:make:tabs:bad-json", "{not json")
    expect(loadSessionTabs("bad-json")).toBeNull()

    localStorage.setItem("octo:make:tabs:bad-version", JSON.stringify({ version: 2, activeId: null, tabs: [] }))
    expect(loadSessionTabs("bad-version")).toBeNull()

    localStorage.setItem(
      "octo:make:tabs:bad-tabs",
      JSON.stringify({
        version: 1,
        activeId: "a",
        tabs: [
          { id: "", type: "html", content: "", createdAt: "2026-01-01T00:00:00Z" },
          { id: "ok", type: "html", content: "", createdAt: "2026-01-01T00:00:00Z" },
          { id: "bad-date", type: "html", content: "", createdAt: "not-a-date" },
        ],
      }),
    )
    const loaded = loadSessionTabs("bad-tabs")!
    expect(loaded.tabs.map((t) => t.id)).toEqual(["ok"])
    // activeId 指向的 tab 不在列表中 → 置空
    expect(loaded.activeId).toBeNull()
  })

  test("保存空列表后 load 返回空态(不复活)", () => {
    saveSessionTabs("s1", [makeTab({ id: "a", type: "html", filePath: "a.html" })], "a")
    saveSessionTabs("s1", [], null)
    const loaded = loadSessionTabs("s1")!
    expect(loaded.tabs).toHaveLength(0)
    expect(loaded.activeId).toBeNull()
  })

  test("clearSessionTabs 清理 key", () => {
    saveSessionTabs("s1", [makeTab({ id: "a", type: "html", filePath: "a.html" })], "a")
    clearSessionTabs("s1")
    expect(loadSessionTabs("s1")).toBeNull()
    expect(localStorage.getItem("octo:make:tabs:s1")).toBeNull()
  })

  /**
   * 写入时序与退出窗口。断言对象是 localStorage 里的原始 JSON(读 readRaw)与写入流水,
   * 不是「某函数被调用」。freshStore() 用来模拟刷新 / 崩溃后内存挂起消失、只剩磁盘的状态。
   */
  describe("写入时序与退出窗口", () => {
    const KB = 1024

    test("64KB 边界:总内联恰为 64KB → 同步写完整内容,不排空闲帧", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(64 * KB)
          store.saveSessionTabs("edge-sync", [makeTab({ id: "d1", type: "diagram", content })], "d1")
          expect(writes).toHaveLength(1)
          expect(writes[0].inlineChars).toBe(64 * KB)
          expect(readRaw("edge-sync")!.tabs[0].content).toBe(content)
          expect(tasks).toHaveLength(0)
        })
      })
    })

    test("64KB+1:关键帧只落元数据保底,空闲帧回调才补写完整内容", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(64 * KB + 1)
          store.saveSessionTabs("big-one", [
            makeTab({ id: "d1", type: "diagram", content }),
            makeTab({ id: "f1", type: "html", filePath: "a.html", content: "不会内联" }),
          ], "d1")

          // 关键帧:只有一次写入,且不含内联内容
          expect(writes).toHaveLength(1)
          expect(writes[0].inlineChars).toBe(0)
          const floor = readRaw("big-one")!
          expect(floor.tabs.map((t) => t.id)).toEqual(["d1", "f1"])
          expect(floor.tabs.map((t) => t.content)).toEqual(["", ""])
          expect(floor.tabs[0].createdAt).toBe("2026-01-01T00:00:00.000Z")
          expect(floor.activeId).toBe("d1")
          // 空闲帧已排队,超时上限 1s(丢失窗口的名义上界)
          expect(tasks).toHaveLength(1)
          expect(tasks[0].timeout).toBe(1_000)
          // 空闲帧之前:磁盘上仍是保底;同进程读回走内存挂起
          expect(readRaw("big-one")!.tabs[0].content).toBe("")
          expect(store.loadSessionTabs("big-one")!.tabs[0].content).toBe(content)

          tasks[0].run()
          // 空闲帧之后:完整内容覆盖保底
          expect(writes).toHaveLength(2)
          expect(writes[1].inlineChars).toBe(content.length)
          expect(readRaw("big-one")!.tabs[0].content).toBe(content)
          // 挂起已清空 → 读回走磁盘(删掉 key 后不再有内存兜底)
          localStorage.removeItem("octo:make:tabs:big-one")
          expect(store.loadSessionTabs("big-one")).toBeNull()
        })
      })
    })

    test("多 tab 累计超 64KB(单个都不超限)→ 同样延后到空闲帧", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const a = "a".repeat(40 * KB)
          const b = "b".repeat(40 * KB)
          store.saveSessionTabs("sum", [
            makeTab({ id: "d1", type: "diagram", content: a }),
            makeTab({ id: "d2", type: "react-component", content: b }),
          ], "d2")
          expect(writes).toHaveLength(1)
          expect(writes[0].inlineChars).toBe(0)
          expect(readRaw("sum")!.tabs.map((t) => t.content)).toEqual(["", ""])
          tasks[0].run()
          expect(writes[1].inlineChars).toBe(a.length + b.length)
          expect(readRaw("sum")!.tabs.map((t) => t.content)).toEqual([a, b])
        })
      })
    })

    test("超 128KB 的 tab 不计入总量:剩余小内容仍同步写完整", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const small = "s".repeat(KB)
          store.saveSessionTabs("cap", [
            makeTab({ id: "d1", type: "diagram", content: "x".repeat(128 * KB + 1) }),
            makeTab({ id: "d2", type: "diagram", content: small }),
          ], "d2")
          expect(writes).toHaveLength(1)
          expect(writes[0].inlineChars).toBe(small.length)
          expect(readRaw("cap")!.tabs.map((t) => t.content)).toEqual(["", small])
          expect(tasks).toHaveLength(0)
        })
      })
    })

    test("空闲帧写入前刷新 / 正常关闭窗口:pagehide 同步 flush,完整内容落盘", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(100 * KB)
          store.saveSessionTabs("refresh", [makeTab({ id: "d1", type: "diagram", content })], "d1")
          expect(readRaw("refresh")!.tabs[0].content).toBe("")
          expect(tasks).toHaveLength(1)

          // pagehide 监听由模块在 import 时自己注册;这里只派发事件,不手动调用 flush。
          // 后注册的监听器排在模块监听器之后执行 → 它看到的磁盘内容就是 flush 的同步结果。
          const seenByLaterListener: (string | null)[] = []
          const probe = () => { seenByLaterListener.push(readRaw("refresh")?.tabs[0].content ?? null) }
          window.addEventListener("pagehide", probe)
          window.dispatchEvent(new Event("pagehide"))
          window.removeEventListener("pagehide", probe)

          expect(seenByLaterListener).toEqual([content])
          expect(writes).toHaveLength(2)
          expect(writes[1].inlineChars).toBe(content.length)

          // 之后空闲帧才到:不重复写、不回退
          tasks[0].run()
          expect(writes).toHaveLength(2)
          expect(readRaw("refresh")!.tabs[0].content).toBe(content)

          // 刷新后重新加载模块(内存挂起不在了)→ 从磁盘恢复完整内容
          const reloaded = await freshStore()
          expect(reloaded.loadSessionTabs("refresh")!.tabs[0].content).toBe(content)
        })
      })
    })

    test("卸载路径(save + flushPendingTabWrites,同一 tick)完整内容落盘,空闲帧无残留可写", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(100 * KB)
          // make/index.tsx onCleanup 的顺序:persistTabsFor(allowEmpty) → flushPendingTabWrites
          store.saveSessionTabs("cleanup", [makeTab({ id: "d1", type: "diagram", content })], "d1")
          store.flushPendingTabWrites()
          expect(readRaw("cleanup")!.tabs[0].content).toBe(content)
          expect(writes.map((w) => w.inlineChars)).toEqual([0, content.length])
          tasks[0].run()
          expect(writes).toHaveLength(2)
        })
      })
    })

    test("异常退出(无 pagehide):空闲帧之前崩溃 → 只剩元数据保底,内联内容丢失", async () => {
      const store = await freshStore()
      await withRecordingStorage(async () => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(100 * KB)
          store.saveSessionTabs("crash-before", [
            makeTab({ id: "d1", type: "diagram", content }),
            makeTab({ id: "f1", type: "html", filePath: "a.html" }),
          ], "d1")
          expect(tasks).toHaveLength(1)
          // 渲染进程被杀 / SIGKILL:pagehide 不派发、空闲帧回调不执行、内存挂起直接消失
        })
        const afterCrash = await freshStore()
        const loaded = afterCrash.loadSessionTabs("crash-before")!
        // 保底留下的是 tab 列表 / activeId / createdAt / filePath
        expect(loaded.tabs.map((t) => t.id)).toEqual(["d1", "f1"])
        expect(loaded.activeId).toBe("d1")
        expect(loaded.tabs[0].createdAt.toISOString()).toBe("2026-01-01T00:00:00.000Z")
        expect(loaded.tabs[1].filePath).toBe("a.html")
        // 丢的是 >64KB 存档的内联内容
        expect(loaded.tabs[0].content).toBe("")
      })
    })

    test("异常退出:空闲帧补写之后崩溃 → 完整内容可从磁盘恢复", async () => {
      const store = await freshStore()
      const content = "x".repeat(100 * KB)
      await withRecordingStorage(async () => {
        await withIdleCallbackStub(async (tasks) => {
          store.saveSessionTabs("crash-after", [makeTab({ id: "d1", type: "diagram", content })], "d1")
          tasks[0].run()
        })
        const afterCrash = await freshStore()
        expect(afterCrash.loadSessionTabs("crash-after")!.tabs[0].content).toBe(content)
      })
    })

    test("已知窗口:已落盘的完整内容会被下一次 mutation 降级回元数据保底,直到下一个空闲帧", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const content = "x".repeat(100 * KB)
          const tab = makeTab({ id: "d1", type: "diagram", content })
          store.saveSessionTabs("reopen", [tab], "d1")
          tasks[0].run()
          expect(readRaw("reopen")!.tabs[0].content).toBe(content)

          // 内容没变,只把 activeId 置空(任何 onPersist 都会走到这里)
          store.saveSessionTabs("reopen", [tab], null)
          expect(writes).toHaveLength(3)
          expect(writes[2].inlineChars).toBe(0)
          expect(readRaw("reopen")!.tabs[0].content).toBe("")
          expect(readRaw("reopen")!.activeId).toBeNull()
        })
        const afterCrash = await freshStore()
        expect(afterCrash.loadSessionTabs("reopen")!.tabs[0].content).toBe("")
      })
    })

    test("空闲帧只回写最新一份挂起:两次大存档之间不落盘旧内容", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const first = "a".repeat(100 * KB)
          const second = "b".repeat(100 * KB)
          store.saveSessionTabs("latest", [makeTab({ id: "d1", type: "diagram", content: first })], "d1")
          store.saveSessionTabs("latest", [makeTab({ id: "d1", type: "diagram", content: second })], "d1")
          expect(writes.map((w) => w.inlineChars)).toEqual([0, 0])
          expect(tasks).toHaveLength(1)
          tasks[0].run()
          expect(writes.map((w) => w.inlineChars)).toEqual([0, 0, second.length])
          expect(readRaw("latest")!.tabs[0].content).toBe(second)
        })
      })
    })

    test("小存档覆盖挂起的大存档:空闲帧不再回写旧内容", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          store.saveSessionTabs("small-over", [makeTab({ id: "d1", type: "diagram", content: "x".repeat(100 * KB) })], "d1")
          store.saveSessionTabs("small-over", [makeTab({ id: "d1", type: "diagram", content: "small" })], "d1")
          expect(writes.map((w) => w.inlineChars)).toEqual([0, 5])
          tasks[0].run()
          expect(writes).toHaveLength(2)
          expect(readRaw("small-over")!.tabs[0].content).toBe("small")
        })
      })
    })

    test("clearSessionTabs 丢弃挂起写入:空闲帧不会把已清理的 key 写回来", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          store.saveSessionTabs("cleared", [makeTab({ id: "d1", type: "diagram", content: "x".repeat(100 * KB) })], "d1")
          store.clearSessionTabs("cleared")
          expect(readRaw("cleared")).toBeNull()
          tasks[0].run()
          expect(writes).toHaveLength(1)
          expect(readRaw("cleared")).toBeNull()
          expect(store.loadSessionTabs("cleared")).toBeNull()
        })
      })
    })

    test("pagehide 之后再次保存:不重复排队,沿用已排队的空闲帧补写新挂起", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const first = "a".repeat(100 * KB)
          const second = "b".repeat(100 * KB)
          store.saveSessionTabs("bfcache", [makeTab({ id: "d1", type: "diagram", content: first })], "d1")
          window.dispatchEvent(new Event("pagehide"))
          expect(readRaw("bfcache")!.tabs[0].content).toBe(first)
          // 页面被冻结后恢复(bfcache)并继续写入
          store.saveSessionTabs("bfcache", [makeTab({ id: "d1", type: "diagram", content: second })], "d1")
          expect(tasks).toHaveLength(1)
          expect(readRaw("bfcache")!.tabs[0].content).toBe("")
          tasks[0].run()
          expect(readRaw("bfcache")!.tabs[0].content).toBe(second)
          expect(writes.map((w) => w.inlineChars)).toEqual([0, first.length, 0, second.length])
        })
      })
    })

    test("真实调度路径(happy-dom 无 requestIdleCallback → setTimeout 兜底):不手动 flush 也会自行补写", async () => {
      const store = await freshStore()
      const content = "x".repeat(100 * KB)
      expect(typeof requestIdleCallback).toBe("undefined")
      store.saveSessionTabs("timer", [makeTab({ id: "d1", type: "diagram", content })], "d1")
      expect(readRaw("timer")!.tabs[0].content).toBe("")
      await Bun.sleep(20)
      expect(readRaw("timer")!.tabs[0].content).toBe(content)
      expect(store.loadSessionTabs("timer")!.tabs[0].content).toBe(content)
    })

    test("配额不足且保底写失败:同进程读回完整内容,但磁盘上什么都没有(崩溃即全丢)", async () => {
      const store = await freshStore()
      const afterCrash = await freshStore()
      const content = "x".repeat(100 * KB)
      withLocalStorageStub(
        () => {
          throw new Error("QuotaExceededError")
        },
        () => {
          store.saveSessionTabs("quota-floor", [makeTab({ id: "d1", type: "diagram", content })], "d1")
          // 内存挂起优先于磁盘:同进程读回看起来一切正常
          expect(store.loadSessionTabs("quota-floor")!.tabs[0].content).toBe(content)
          // 磁盘上连元数据保底都没有
          expect(afterCrash.loadSessionTabs("quota-floor")).toBeNull()
        },
      )
    })

    test("配额不足且空闲帧补写失败:不重试,磁盘停在元数据保底,内存也不再保留完整内容", async () => {
      const store = await freshStore()
      await withRecordingStorage(
        async (writes) => {
          await withIdleCallbackStub(async (tasks) => {
            const content = "x".repeat(100 * KB)
            store.saveSessionTabs("quota-flush", [makeTab({ id: "d1", type: "diagram", content })], "d1")
            expect(writes).toHaveLength(1)
            tasks[0].run()
            // 补写失败:只有告警,没有重试(失败的写入不进流水)
            expect(writes).toHaveLength(1)
            expect(readRaw("quota-flush")!.tabs[0].content).toBe("")
            // 挂起在 persist 之前已删除 → 同进程读回也只剩保底
            expect(store.loadSessionTabs("quota-flush")!.tabs[0].content).toBe("")
            store.flushPendingTabWrites()
            expect(writes).toHaveLength(1)
          })
        },
        (callIndex) => {
          if (callIndex > 0) throw new Error("QuotaExceededError")
        },
      )
    })

    test("flushPendingTabWrites:多 session 挂起一次全部落盘,重复调用不再写", async () => {
      const store = await freshStore()
      await withRecordingStorage(async (writes) => {
        await withIdleCallbackStub(async (tasks) => {
          const a = "a".repeat(100 * KB)
          const b = "b".repeat(70 * KB)
          store.saveSessionTabs("multi-a", [makeTab({ id: "d1", type: "diagram", content: a })], "d1")
          store.saveSessionTabs("multi-b", [makeTab({ id: "d2", type: "diagram", content: b })], "d2")
          expect(writes.map((w) => w.key)).toEqual(["octo:make:tabs:multi-a", "octo:make:tabs:multi-b"])
          expect(tasks).toHaveLength(1)

          store.flushPendingTabWrites()
          expect(writes.map((w) => w.inlineChars)).toEqual([0, 0, a.length, b.length])
          expect(readRaw("multi-a")!.tabs[0].content).toBe(a)
          expect(readRaw("multi-b")!.tabs[0].content).toBe(b)

          store.flushPendingTabWrites()
          tasks[0].run()
          expect(writes).toHaveLength(4)
        })
      })
    })
  })
})

describe("空态保存对已落盘大存档的影响", () => {
  test("an empty save overwrites an already landed large archive", () => {
    // 一个超过同步写入阈值的大存档:先落盘(同步元数据 + 空闲帧补写完整内容)。
    const big = makeTab({ id: "big", content: "x".repeat(200_000) })
    saveSessionTabs("s-empty", [big], "big")
    flushPendingTabWrites()
    expect(loadSessionTabs("s-empty")?.tabs.length).toBe(1)

    // 切换/卸载兜底以空 tabs 调用 saveSessionTabs(allowEmpty=true)时,已落盘的大存档被清空。
    saveSessionTabs("s-empty", [], null)
    expect(loadSessionTabs("s-empty")?.tabs.length).toBe(0)
  })
})
