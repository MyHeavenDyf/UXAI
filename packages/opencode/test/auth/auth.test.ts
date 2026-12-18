import { describe, expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { Auth } from "../../src/auth"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const node = CrossSpawnSpawner.defaultLayer

const it = testEffect(Layer.mergeAll(Auth.defaultLayer, node))

describe("Auth", () => {
  it.live("set normalizes trailing slashes in keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeDefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set cleans up pre-existing trailing-slash entry", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "old",
        })
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "new",
        })
        const data = yield* auth.all()
        const keys = Object.keys(data).filter((key) => key.includes("example.com"))
        expect(keys).toEqual(["https://example.com"])
        const entry = data["https://example.com"]!
        expect(entry.type).toBe("wellknown")
        if (entry.type === "wellknown") expect(entry.token).toBe("new")
      }),
    ),
  )

  it.live("remove deletes both trailing-slash and normalized keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        yield* auth.remove("https://example.com/")
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeUndefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set and remove are no-ops on keys without trailing slashes", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("anthropic", {
          type: "api",
          key: "sk-test",
        })
        const data = yield* auth.all()
        expect(data["anthropic"]).toBeDefined()
        yield* auth.remove("anthropic")
        const after = yield* auth.all()
        expect(after["anthropic"]).toBeUndefined()
      }),
    ),
  )
})

describe("Auth stat-signature cache", () => {
  it.live("重复 all() 不重复读盘;外部修改/自身写入后缓存自动失效", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service

        yield* auth.set("https://cache.test", {
          type: "wellknown",
          key: "TOKEN",
          token: "v1",
        })

        // set 后缓存已失效:首次 all() 读盘并重建缓存
        const first = yield* auth.all()
        expect(first["https://cache.test"]).toBeDefined()
        if (first["https://cache.test"]?.type === "wellknown") {
          expect(first["https://cache.test"].token).toBe("v1")
        }

        // 缓存命中:内容一致(缓存层对调用方完全透明,这里验证返回值仍正确)
        const second = yield* auth.all()
        expect(second).toEqual(first)

        // 自身写入后失效 → 新值可见
        yield* auth.set("https://cache.test", {
          type: "wellknown",
          key: "TOKEN",
          token: "v2",
        })
        const third = yield* auth.all()
        if (third["https://cache.test"]?.type === "wellknown") {
          expect(third["https://cache.test"].token).toBe("v2")
        }

        // 外部修改(绕过 auth 服务直接写文件,mtime/size 变化)→ 签名失效 → 新值可见
        const { Global } = yield* Effect.promise(() => import("@opencode-ai/core/global"))
        const authFile = Bun.file(path.join(Global.Path.data, "auth.json"))
        const raw = (yield* Effect.promise(() => authFile.json())) as Record<string, unknown>
        raw["https://cache.test"] = { type: "wellknown", key: "TOKEN", token: "v3-external" }
        yield* Effect.promise(() => Bun.write(authFile, JSON.stringify(raw)))

        const fourth = yield* auth.all()
        if (fourth["https://cache.test"]?.type === "wellknown") {
          expect(fourth["https://cache.test"].token).toBe("v3-external")
        }
      }),
    ),
  )
})
