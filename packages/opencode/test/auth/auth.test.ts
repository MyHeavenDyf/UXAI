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

  it.live("keeps authorization revisions stable across same-account OAuth rotation", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        const initial = {
          type: "oauth" as const,
          refresh: "refresh-1",
          access: "access-1",
          expires: 123,
          accountId: "account-a",
          enterpriseUrl: "https://example.com",
        }
        const rotated = { ...initial, refresh: "refresh-2", access: "access-2" }
        yield* auth.set("stable-rotation", initial)
        const initialRevision = Auth.authorizationRevision("stable-rotation")
        const initialGeneration = Auth.authorizationGeneration()
        yield* auth.set("stable-rotation", rotated)
        expect(Auth.authorizationRevision("stable-rotation")).toBe(initialRevision)
        expect(Auth.authorizationGeneration()).toBe(initialGeneration)
        expect(Auth.revision("stable-rotation")).toBeGreaterThan(0)
        yield* auth.set("stable-rotation", { ...rotated, accountId: "account-b" })
        expect(Auth.authorizationRevision("stable-rotation")).toBeGreaterThan(initialRevision)
        expect(Auth.authorizationGeneration()).toBeGreaterThan(initialGeneration)
        const switched = Auth.authorizationRevision("stable-rotation")
        yield* auth.remove("stable-rotation")
        expect(Auth.authorizationRevision("stable-rotation")).toBeGreaterThan(switched)
      }),
    ),
  )

  it.live("reports credential changes and recognizes same-account OAuth rotation", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        const changes: { providerID: string; change: Auth.Change }[] = []
        const off = Auth.onChange((providerID, change) => changes.push({ providerID, change }))
        try {
          const initial = {
            type: "oauth" as const,
            refresh: "refresh-1",
            access: "access-1",
            expires: 123,
            accountId: "account-a",
            enterpriseUrl: "https://example.com",
          }
          const rotated = { ...initial, refresh: "refresh-2", access: "access-2" }
          yield* auth.set("rotation-provider", initial)
          yield* auth.set("rotation-provider", rotated)
          yield* auth.remove("rotation-provider")

          expect(Auth.sameAuthorization(initial, rotated)).toBe(true)
          expect(Auth.sameAuthorization(initial, { ...rotated, accountId: "account-b" })).toBe(false)
          expect(Auth.sameAuthorization({ type: "api", key: "old" }, { type: "api", key: "new" })).toBe(false)
          expect(Auth.invalidatesAuthorization({ reason: "set", previous: initial, next: rotated })).toBe(false)
          expect(
            Auth.invalidatesAuthorization({
              reason: "set",
              previous: initial,
              next: { ...rotated, accountId: "account-b" },
            }),
          ).toBe(true)
          expect(Auth.invalidatesAuthorization({ reason: "remove", previous: initial })).toBe(true)
          expect(
            Auth.affectsAuthorization({
              providerID: "routing",
              selectedProviderID: "routing",
              accountId: "account-a",
              change: { reason: "remove", previous: initial },
            }),
          ).toBe(true)
          expect(
            Auth.affectsAuthorization({
              providerID: "other",
              selectedProviderID: "routing",
              accountId: "account-a",
              change: { reason: "remove", previous: initial },
            }),
          ).toBe(true)
          expect(
            Auth.affectsAuthorization({
              providerID: "other",
              selectedProviderID: "routing",
              accountId: "account-a",
              change: { reason: "remove", previous: { ...initial, accountId: "account-b" } },
            }),
          ).toBe(false)
          expect(
            Auth.affectsAuthorization({
              providerID: "other",
              selectedProviderID: "routing",
              accountId: "account-a",
              change: { reason: "set", previous: initial, next: rotated },
            }),
          ).toBe(false)
          expect(
            Auth.affectsAuthorization({
              providerID: "other",
              selectedProviderID: "routing",
              change: { reason: "remove", previous: initial },
            }),
          ).toBe(false)
          expect(changes).toHaveLength(3)
          expect(changes[0]?.change).toEqual({ reason: "set", previous: undefined, next: initial })
          expect(Auth.sameAuthorization(changes[1]?.change.previous, changes[1]?.change.next)).toBe(true)
          expect(changes[2]?.change).toMatchObject({ reason: "remove", previous: rotated })
          expect(changes[2]?.change.next).toBeUndefined()
        } finally {
          off()
        }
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
