import { describe, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import {
  isProjectSelection,
  isProjectSelectionsByDirectory,
  migrateProjectSelections,
  needsProjectSelectionBackup,
  readProjectSelection,
  replaceProjectSelection,
  resolveLastProjectSelection,
  resolveProjectSelectionMigration,
  resolveServerList,
  ServerConnection,
  type ProjectSelection,
  type ProjectSelectionStore,
} from "./server"
import type { Product } from "@/network/types"

const product = { id: 1, name: "Product X" } as unknown as Product
const other = { id: 2, name: "Product Y" } as unknown as Product
const selection: ProjectSelection = { product }
const otherSelection: ProjectSelection = { product: other }

describe("project selection compatibility", () => {
  test("keeps the original single-selection shape readable and untouched", () => {
    expect(isProjectSelection(selection)).toBe(true)
    expect(isProjectSelectionsByDirectory(selection)).toBe(false)
    expect(readProjectSelection(selection, "/work/a")).toEqual(selection)
    expect(resolveProjectSelectionMigration(selection, "/work/a")).toBeUndefined()
  })

  test("reads the current directory from the legacy per-directory shape", () => {
    const record = { "/work/a": selection, "/work/b": otherSelection }
    expect(isProjectSelectionsByDirectory(record)).toBe(true)
    expect(readProjectSelection(record, "/work/a/")).toEqual(selection)
    expect(resolveProjectSelectionMigration(record, "/work/a/")).toEqual(selection)
  })

  test("uses the only non-empty record when the current directory has none", () => {
    const record = { "/work/a": {} as ProjectSelection, "/work/b": otherSelection }
    expect(readProjectSelection(record, "/work/c")).toEqual(otherSelection)
    expect(resolveProjectSelectionMigration(record, undefined)).toEqual(otherSelection)
  })

  test("does not guess between several directories when the current one is unknown", () => {
    const record = { "/work/a": selection, "/work/b": otherSelection }
    expect(readProjectSelection(record, "/work/c")).toBeUndefined()
    expect(resolveProjectSelectionMigration(record, undefined)).toBeUndefined()
  })

  test("cleans a mixed record by keeping the latest top-level selection", () => {
    const record = { product: other, "/work/a": selection }
    expect(isProjectSelection(record)).toBe(true)
    expect(readProjectSelection(record, "/work/a")).toEqual(otherSelection)
    expect(resolveProjectSelectionMigration(record, "/work/a")).toEqual(otherSelection)
  })

  test("migrates an all-empty directory record without inventing a selection", () => {
    const record = { "/work/a": {} as ProjectSelection }
    expect(readProjectSelection(record, "/work/a")).toEqual({})
    expect(resolveProjectSelectionMigration(record, "/work/a")).toEqual({})
  })

  test("backs up any unrecognized non-empty value before it is overwritten, never a clean selection", () => {
    // 部分损坏的按目录记录(混入 null)不满足任何已知形状,覆盖前同样要留底
    const corrupt = { "/work/a": selection, "/work/b": null }
    expect(isProjectSelectionsByDirectory(corrupt)).toBe(false)
    expect(resolveProjectSelectionMigration(corrupt, "/work/a")).toBeUndefined()
    expect(needsProjectSelectionBackup(corrupt, undefined)).toBe(true)
    expect(needsProjectSelectionBackup({ "/work/a": selection, "/work/b": otherSelection }, undefined)).toBe(true)
    expect(needsProjectSelectionBackup({ product: other, "/work/a": selection }, undefined)).toBe(true)
    expect(needsProjectSelectionBackup(selection, undefined)).toBe(false)
    expect(needsProjectSelectionBackup({}, undefined)).toBe(false)
    expect(needsProjectSelectionBackup(undefined, undefined)).toBe(false)
    // 已有备份不覆盖:首次备份保留的就是迁移前的原始数据
    expect(needsProjectSelectionBackup(corrupt, { "/work/old": otherSelection })).toBe(false)
  })

  test("reads a clean selection as the stored object itself, without consulting the current directory", () => {
    // 与按目录存储出现之前一致:切目录不改变选择,也不触发引用方重算
    const mustNotRead = () => {
      throw new Error("a clean selection must not depend on the current directory")
    }
    const clean = { product }
    expect(resolveLastProjectSelection(clean, mustNotRead)).toBe(clean)
    expect(resolveLastProjectSelection(undefined, mustNotRead)).toBeUndefined()
    expect(resolveLastProjectSelection({ product: other, "/work/a": selection }, mustNotRead)).toEqual({ product: other })
    // 只有旧的按目录结构才按当前目录读:一条非空记录不需要目录,多条才需要
    expect(resolveLastProjectSelection({ "/work/a": selection }, () => "/work/a")).toEqual(selection)
    expect(resolveLastProjectSelection({ "/work/a": selection }, mustNotRead)).toEqual(selection)
    let reads = 0
    const record = { "/work/a": selection, "/work/b": otherSelection }
    expect(resolveLastProjectSelection(record, () => { reads++; return "/work/b" })).toEqual(otherSelection)
    expect(reads).toBe(1)
  })
})

describe("project selection store writes", () => {
  const seed = (value: unknown) => {
    const [store, setStore] = createStore<ProjectSelectionStore>({
      lastProject: {},
      lastProjectSelection: {},
      lastProjectSelectionBackup: {},
    })
    setStore("lastProjectSelection", "local", value)
    return { store, setStore, disk: () => JSON.parse(JSON.stringify(store)) as ProjectSelectionStore }
  }

  test("writes a clean selection into an empty server slot", () => {
    const { store, setStore, disk } = seed(undefined)
    setStore("lastProjectSelection", "local", replaceProjectSelection(selection))
    expect(disk().lastProjectSelection.local).toEqual(selection)
  })

  test("replaces the whole record so stale selection fields do not remain", () => {
    const { store, setStore, disk } = seed({ product, version: { id: 9 } })
    setStore("lastProjectSelection", "local", replaceProjectSelection({ product: other }))
    expect(disk().lastProjectSelection.local).toEqual({ product: other })
  })
})

// 存量迁移:旧结构 = 服务器 → 目录 → 选择;新结构 = 服务器 → 单份选择(+ 被覆盖旧值的完整备份)。
// 用真实 store 驱动真实的 migrateProjectSelections,disk() 即落盘的 JSON。
describe("project selection migration of existing data", () => {
  const third = { id: 3, name: "Product Z" } as unknown as Product
  const thirdSelection: ProjectSelection = { product: third }
  const localRecord = { "/work/a": selection, "/work/b": otherSelection, "/work/c": thirdSelection }
  const remoteRecord = { "/work/c": thirdSelection }

  const seed = (data: Partial<ProjectSelectionStore> = {}) => {
    // 与真实水合一致:落盘 JSON 重新解析后再进 store,不与用例共享对象引用(reconcile 会原地改写 store 里的旧值)
    const [store, setStore] = createStore<ProjectSelectionStore>({
      lastProject: {},
      lastProjectSelection: {},
      lastProjectSelectionBackup: {},
      ...JSON.parse(JSON.stringify(data)),
    })
    const disk = () => JSON.parse(JSON.stringify(store)) as ProjectSelectionStore
    const run = () =>
      migrateProjectSelections(store, {
        backup: (key, raw) => setStore("lastProjectSelectionBackup", key, raw),
        replace: (key, value) => setStore("lastProjectSelection", key, replaceProjectSelection(value)),
      })
    return { store, setStore, disk, run }
  }

  test("1. fresh install without any history leaves the store untouched", () => {
    const { run, disk } = seed()
    expect(run()).toBe(0)
    expect(disk()).toEqual({ lastProject: {}, lastProjectSelection: {}, lastProjectSelectionBackup: {} })
  })

  test("2. one project's legacy selection becomes the server selection and is backed up verbatim", () => {
    const record = { "/work/a": selection }
    const { run, disk } = seed({ lastProject: { local: "/work/a" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(1)
    expect(disk()).toEqual({
      lastProject: { local: "/work/a" },
      lastProjectSelection: { local: selection },
      lastProjectSelectionBackup: { local: record },
    })
  })

  test("3. several projects on one server: the current project wins and every project survives in the backup", () => {
    const { run, disk } = seed({ lastProject: { local: "/work/b" }, lastProjectSelection: { local: localRecord } })
    expect(run()).toBe(1)
    const migrated = disk()
    expect(migrated.lastProjectSelection.local).toEqual(otherSelection)
    // 数量校验:原来有几条"目录 → 选择",备份里就还有几条,键与内容都不少
    expect(Object.keys(migrated.lastProjectSelectionBackup.local as object)).toEqual(Object.keys(localRecord))
    expect(migrated.lastProjectSelectionBackup.local).toEqual(localRecord)
  })

  test("3b. several projects but the current one is unknown: nothing is guessed and nothing is overwritten", () => {
    const { run, disk } = seed({ lastProjectSelection: { local: localRecord } })
    expect(run()).toBe(0)
    expect(disk().lastProjectSelection).toEqual({ local: localRecord })
    expect(disk().lastProjectSelectionBackup).toEqual({})
  })

  test("3c. only one project ever recorded a selection: it is used even for a directory with an empty record", () => {
    const record = { "/work/a": selection, "/work/b": {} }
    const { run, disk } = seed({ lastProject: { local: "/work/b" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toEqual(selection)
    expect(disk().lastProjectSelectionBackup.local).toEqual(record)
  })

  test("4. the same selection under several projects collapses to one and keeps every project key in the backup", () => {
    const record = { "/work/a": selection, "/work/b": selection }
    const { run, disk } = seed({ lastProject: { local: "/work/a" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toEqual(selection)
    expect(Object.keys(disk().lastProjectSelectionBackup.local as object)).toEqual(["/work/a", "/work/b"])
  })

  test("6. two servers migrate independently and never share data", () => {
    const { run, disk } = seed({
      lastProject: { local: "/work/b", "https://x.test": "/work/c" },
      lastProjectSelection: { local: localRecord, "https://x.test": remoteRecord },
    })
    expect(run()).toBe(2)
    expect(disk()).toEqual({
      lastProject: { local: "/work/b", "https://x.test": "/work/c" },
      lastProjectSelection: { local: otherSelection, "https://x.test": thirdSelection },
      lastProjectSelectionBackup: { local: localRecord, "https://x.test": remoteRecord },
    })
  })

  test("7. interrupted after the backup but before the selection: rerun finishes it and keeps the first backup", () => {
    const finished = seed({
      lastProject: { local: "/work/b" },
      lastProjectSelection: { local: localRecord },
    })
    finished.run()
    // 中断现场:备份已写、选择仍是旧结构
    const interrupted = seed({
      lastProject: { local: "/work/b" },
      lastProjectSelection: { local: localRecord },
      lastProjectSelectionBackup: { local: localRecord },
    })
    expect(interrupted.run()).toBe(1)
    expect(interrupted.disk()).toEqual(finished.disk())
  })

  test("7b. interrupted between servers: the finished server is left alone and the rest is completed", () => {
    const finished = seed({
      lastProject: { local: "/work/b", "https://x.test": "/work/c" },
      lastProjectSelection: { local: localRecord, "https://x.test": remoteRecord },
    })
    finished.run()
    // 中断现场:local 已迁移完成,远端服务器还没开始
    const interrupted = seed({
      lastProject: { local: "/work/b", "https://x.test": "/work/c" },
      lastProjectSelection: { local: otherSelection, "https://x.test": remoteRecord },
      lastProjectSelectionBackup: { local: localRecord },
    })
    expect(interrupted.run()).toBe(1)
    expect(interrupted.disk()).toEqual(finished.disk())
  })

  test("8. starting again after a successful migration changes nothing", () => {
    const first = seed({ lastProject: { local: "/work/b" }, lastProjectSelection: { local: localRecord } })
    first.run()
    const once = first.disk()
    expect(first.run()).toBe(0)
    expect(first.run()).toBe(0)
    expect(first.disk()).toEqual(once)
    // 再次启动:从落盘结果重新水合,同样零写入
    const second = seed(once)
    expect(second.run()).toBe(0)
    expect(second.disk()).toEqual(once)
  })

  test("9. old and new shapes side by side: a mixed record is cleaned and its full old value is kept", () => {
    const mixed = { product: other, "/work/a": selection }
    const { run, disk } = seed({ lastProject: { local: "/work/a" }, lastProjectSelection: { local: mixed } })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toEqual({ product: other })
    expect(disk().lastProjectSelectionBackup.local).toEqual(mixed)
  })

  test("10. a server whose backup cannot be produced is skipped untouched while other servers still migrate", () => {
    // 自引用的旧值无法序列化(历史上出现过 store 自引用),备份不了就不覆盖
    const circular: Record<string, unknown> = { product: other, "/work/a": selection }
    circular.self = circular
    const { store, setStore, run } = seed({
      lastProject: { local: "/work/a", "https://x.test": "/work/c" },
      lastProjectSelection: { "https://x.test": remoteRecord },
    })
    setStore("lastProjectSelection", "local", circular)
    expect(run()).toBe(1)
    expect(store.lastProjectSelectionBackup.local).toBeUndefined()
    expect(resolveProjectSelectionMigration(store.lastProjectSelection.local, "/work/a")).toEqual({ product: other })
    expect(store.lastProjectSelection["https://x.test"]).toEqual(thirdSelection)
  })

  test("11. empty selections stay empty and nothing is invented", () => {
    const record = { "/work/a": {} }
    const { run, disk } = seed({ lastProject: { local: "/work/a" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toEqual({})
    expect(disk().lastProjectSelectionBackup?.local).toEqual(record)
    expect(readProjectSelection({}, "/work/a")).toBeUndefined()
    expect(resolveLastProjectSelection({}, () => "/work/a")).toBeUndefined()
    expect(resolveProjectSelectionMigration({}, "/work/a")).toBeUndefined()
  })

  test("12. corrupt records are never guessed or dropped: skipped untouched while other servers migrate", () => {
    const corrupt = [null, "/work/a", 42, ["/work/a"], { "/work/a": null }, { "/work/a": [] }, { "/work/a": "/work/a" }]
    for (const value of corrupt) {
      expect(readProjectSelection(value, "/work/a")).toBeUndefined()
      expect(resolveProjectSelectionMigration(value, "/work/a")).toBeUndefined()
    }
    const { run, disk } = seed({
      lastProject: { local: "/work/a", "https://x.test": "/work/c" },
      lastProjectSelection: { local: null, "https://x.test": remoteRecord },
    })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toBeNull()
    expect(disk().lastProjectSelection["https://x.test"]).toEqual(thirdSelection)
  })

  test("13. several projects without a clear current one: an empty entry for the current project is not a choice", () => {
    const record = { "/work/a": selection, "/work/b": {}, "/work/c": otherSelection }
    // 当前目录 /work/b 只有空记录:不把"空"当作用户的选择,也不在 A/C 之间猜
    expect(readProjectSelection(record, "/work/b")).toBeUndefined()
    expect(resolveProjectSelectionMigration(record, "/work/b")).toBeUndefined()
    const { run, disk } = seed({ lastProject: { local: "/work/b" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(0)
    expect(disk().lastProjectSelection.local).toEqual(record)
    expect(disk().lastProjectSelectionBackup).toEqual({})
  })

  test("14. the only other project's selection is used when the current project has none", () => {
    // 这是"唯一非空选择"回退唯一会改变所见内容的情形:升级前(按目录)用户在 /work/b 看到的是空,
    // 升级后看到服务器上唯一的那份选择。它与 16 号之前"每个服务器一份"的原设计一致;
    // 当前项目有自己的选择时仍优先用它,多个其他项目各有选择时不猜(见 3 / 3b)
    const record = { "/work/a": selection }
    expect(readProjectSelection(record, "/work/b")).toEqual(selection)
    const { run, disk } = seed({ lastProject: { local: "/work/b" }, lastProjectSelection: { local: record } })
    expect(run()).toBe(1)
    expect(disk().lastProjectSelection.local).toEqual(selection)
    expect(disk().lastProjectSelectionBackup?.local).toEqual(record)
  })
})

describe("resolveServerList", () => {
  test("lets startup auth_token credentials override a persisted same-url server", () => {
    const list = resolveServerList({
      stored: [{ url: "https://server.example.test" }],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "opencode",
            password: "secret",
          },
        },
      ],
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
      password: "secret",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : false).toBe(true)
    expect(ServerConnection.key(list[0]!) as string).toBe("https://server.example.test")
  })

  test("keeps persisted credentials when startup has no auth_token", () => {
    const list = resolveServerList({
      stored: [
        {
          url: "https://server.example.test",
          username: "opencode",
          password: "saved",
        },
      ],
      props: [{ type: "http", http: { url: "https://server.example.test" } }],
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
      password: "saved",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : true).toBeUndefined()
  })
})
