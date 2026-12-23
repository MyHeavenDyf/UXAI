import { describe, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import {
  cloneLegacyProjectSelection,
  isProjectSelection,
  isProjectSelectionsByDirectory,
  needsProjectSelectionBackup,
  readProjectSelection,
  replaceProjectSelection,
  resolveProjectSelectionMigration,
  resolveServerList,
  ServerConnection,
  type ProjectSelection,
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
})

describe("project selection store writes", () => {
  const seed = (value: unknown) => {
    const [store, setStore] = createStore({
      lastProjectSelection: {} as Record<string, ProjectSelection>,
      lastProjectSelectionBackup: {} as Record<string, unknown>,
    })
    setStore("lastProjectSelection", "local", value as ProjectSelection)
    return { store, setStore }
  }

  test("replaces a legacy directory map with one selection and keeps a backup", () => {
    const record = { "/work/a": selection, "/work/b": otherSelection }
    const recordSnapshot = JSON.parse(JSON.stringify(record)) as unknown
    const { store, setStore } = seed(record)
    const resolved = resolveProjectSelectionMigration(store.lastProjectSelection.local, "/work/a")!
    setStore(
      "lastProjectSelectionBackup",
      "local",
      cloneLegacyProjectSelection(store.lastProjectSelection.local),
    )
    setStore("lastProjectSelection", "local", replaceProjectSelection(resolved))

    const serialized = JSON.parse(JSON.stringify(store)) as {
      lastProjectSelection: { local: unknown }
      lastProjectSelectionBackup: { local: unknown }
    }
    expect(serialized.lastProjectSelection.local).toEqual(selection)
    expect(Object.keys(serialized.lastProjectSelection.local as object)).toEqual(["product"])
    expect(serialized.lastProjectSelectionBackup.local).toEqual(recordSnapshot)
  })

  test("writes a clean selection into an empty server slot", () => {
    const { store, setStore } = seed(undefined)
    setStore("lastProjectSelection", "local", replaceProjectSelection(selection))
    const serialized = JSON.parse(JSON.stringify(store)) as {
      lastProjectSelection: { local: unknown }
    }
    expect(serialized.lastProjectSelection.local).toEqual(selection)
  })

  test("replaces the whole record so stale selection fields do not remain", () => {
    const { store, setStore } = seed({ product, version: { id: 9 } })
    setStore("lastProjectSelection", "local", replaceProjectSelection({ product: other }))
    const serialized = JSON.parse(JSON.stringify(store)) as {
      lastProjectSelection: { local: unknown }
    }
    expect(serialized.lastProjectSelection.local).toEqual({ product: other })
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
