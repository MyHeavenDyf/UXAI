import { describe, expect, test } from "bun:test"
import {
  isLegacyProjectSelection,
  normalizeProjectSelections,
  readProjectSelection,
  resolveServerList,
  ServerConnection,
} from "./server"
import type { Product } from "@/network/types"

const product: Product = {
  id: 1,
  name: "Product",
  parentId: 0,
  industryId: null,
  enableView: true,
  sort: 0,
  visibleDeptCodes: null,
  isEnd: false,
  isSecret: false,
  isTop: false,
  isProductMember: true,
  deliveryTypeId: 0,
  commonTeam: 0,
  commonType: null,
  count: null,
  enableDesignReserve: false,
  enableProductCommon: false,
}

describe("project selection per directory", () => {
  test("recognizes the legacy single-selection shape", () => {
    expect(isLegacyProjectSelection({ product })).toBe(true)
    expect(isLegacyProjectSelection({ "/work/a": { product } })).toBe(false)
    expect(isLegacyProjectSelection(undefined)).toBe(false)
  })

  test("reads the selection of the given directory", () => {
    const record = { "/work/a": { product }, "/work/b": {} }
    expect(readProjectSelection(record, "/work/a")).toEqual({ product })
    expect(readProjectSelection(record, "/work/b")).toEqual({})
    expect(readProjectSelection(record, "/work/c")).toBeUndefined()
    expect(readProjectSelection(record, undefined)).toBeUndefined()
  })

  test("keys selections by normalized path", () => {
    expect(readProjectSelection({ "C:/work/app": { product } }, "C:\\work\\app\\")).toEqual({ product })
  })

  test("stays readable in the legacy shape until normalization", () => {
    expect(readProjectSelection({ product }, "/work/a")).toEqual({ product })
  })

  test("normalizes the legacy shape onto the current directory", () => {
    expect(normalizeProjectSelections({ product }, "/work/a/")).toEqual({ "/work/a": { product } })
    expect(normalizeProjectSelections({ product }, undefined)).toEqual({})
  })

  test("keeps an already normalized record as is", () => {
    expect(normalizeProjectSelections({ "/work/a": { product } }, "/work/b")).toEqual({ "/work/a": { product } })
    expect(normalizeProjectSelections(undefined, "/work/a")).toEqual({})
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
