import path from "path"
import { stat } from "node:fs/promises"
import { Effect, Layer, Record, Result, Schema, Context } from "effect"
import { zod } from "@/util/effect-zod"
import { NonNegativeInt } from "@/util/schema"
import { Global } from "@opencode-ai/core/global"
import { AppFileSystem } from "@opencode-ai/core/filesystem"

export const OAUTH_DUMMY_KEY = "opencode-oauth-dummy-key"

const file = path.join(Global.Path.data, "auth.json")

const fail = (message: string) => (cause: unknown) => new AuthError({ message, cause })

export class Oauth extends Schema.Class<Oauth>("OAuth")({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
}) {}

export class Api extends Schema.Class<Api>("ApiAuth")({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export class WellKnown extends Schema.Class<WellKnown>("WellKnownAuth")({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
}) {}

const _Info = Schema.Union([Oauth, Api, WellKnown]).annotate({ discriminator: "type", identifier: "Auth" })
export const Info = Object.assign(_Info, { zod: zod(_Info) })
export type Info = Schema.Schema.Type<typeof _Info>

export class AuthError extends Schema.TaggedErrorClass<AuthError>()("AuthError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {}

export interface Interface {
  readonly get: (providerID: string) => Effect.Effect<Info | undefined, AuthError>
  readonly all: () => Effect.Effect<Record<string, Info>, AuthError>
  readonly set: (key: string, info: Info) => Effect.Effect<void, AuthError>
  readonly remove: (key: string) => Effect.Effect<void, AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Auth") {}

// In-memory credential revisions for consumers that must invalidate authorization immediately.
const revisions = new Map<string, number>()
let revisionCounter = 0
const listeners = new Set<(providerID: string) => void>()
export const revision = (providerID: string) => revisions.get(providerID) ?? 0
export const generation = () => revisionCounter
export function onChange(listener: (providerID: string) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function changed(providerID: string) {
  revisions.set(providerID, ++revisionCounter)
  listeners.forEach((listener) => listener(providerID))
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fsys = yield* AppFileSystem.Service
    const decode = Schema.decodeUnknownOption(Info)

    // stat 签名缓存:auth.json 在杀毒/慢盘机器上每次读 50-200ms(12-15 案例
    // 实测 6KB 读 182ms),而 all() 被高频调用(启动期 300ms 内 15 次,
    // model-status 探测链持续调用)——文件未变时直接返回缓存,把重复读压成
    // 一次轻量 stat。写路径(set/remove)落盘后失效,下次读自动重建;
    // 文件被外部修改时签名变化同样自动失效。
    let authCache: { sig: { mtimeMs: number; size: number } | undefined; data: Record<string, Info> } | undefined

    const statSig = Effect.tryPromise({
      try: async () => {
        const info = await stat(file)
        return { mtimeMs: info.mtimeMs, size: info.size } as const
      },
      catch: () => undefined,
    })

    const all = Effect.fn("Auth.all")(function* () {
      if (process.env.OPENCODE_AUTH_CONTENT) {
        try {
          const parsed = JSON.parse(process.env.OPENCODE_AUTH_CONTENT)
          console.log("[auth.all] from OPENCODE_AUTH_CONTENT", { keys: Object.keys(parsed), t: Date.now() })
          return parsed
        } catch (err) {}
      }

      // 缓存逃生开关:现场 A/B 排查用(OPENCODE_AUTH_CACHE=0 时每次全量重读,
      // 行为等同 dev 分支);默认开启
      const cacheEnabled = process.env.OPENCODE_AUTH_CACHE !== "0"
      const sig = yield* statSig.pipe(Effect.orElseSucceed(() => undefined))
      if (
        cacheEnabled &&
        authCache &&
        sig &&
        authCache.sig &&
        sig.mtimeMs === authCache.sig.mtimeMs &&
        sig.size === authCache.sig.size
      ) {
        return authCache.data
      }

      const data = (yield* fsys.readJson(file).pipe(Effect.orElseSucceed(() => ({})))) as Record<string, unknown>
      console.log("[auth.all] from file", { file, raw_keys: Object.keys(data), t: Date.now() })
      const parsed = Record.filterMap(data, (value) => Result.fromOption(decode(value), () => undefined))
      if (cacheEnabled) authCache = { sig, data: parsed }
      return parsed
    })

    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      return (yield* all())[providerID]
    })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      const data = yield* all()
      if (norm !== key) delete data[key]
      delete data[norm + "/"]
      console.log("[auth.set] writing", { file, key: norm, type: info.type, t: Date.now() })
      yield* fsys
        .writeJson(file, { ...data, [norm]: info }, 0o600)
        .pipe(Effect.mapError(fail("Failed to write auth data")))
      authCache = undefined
      changed(norm)
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      const data = yield* all()
      delete data[key]
      delete data[norm]
      yield* fsys.writeJson(file, data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data")))
      authCache = undefined
      changed(norm)
    })

    return Service.of({ get, all, set, remove })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(AppFileSystem.defaultLayer))

export * as Auth from "."
