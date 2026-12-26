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

export type Change = {
  reason: "set" | "remove"
  previous?: Info
  next?: Info
}

/** Same-account OAuth rotation keeps the authorization identity; token fields are not identity. */
export function sameAuthorization(previous?: Info, next?: Info) {
  if (!previous || !next || previous.type !== next.type) return false
  if (previous.type !== "oauth" || next.type !== "oauth") return false
  return !!previous.accountId && previous.accountId === next.accountId && previous.enterpriseUrl === next.enterpriseUrl
}

/** Only a same-account OAuth token rotation can keep the active attempt alive. */
export function invalidatesAuthorization(change: Change) {
  return !(change.reason === "set" && sameAuthorization(change.previous, change.next))
}

/** A provider credential change also reaches requests on other providers of the same account. */
export function affectsAuthorization(input: {
  providerID: string
  selectedProviderID: string
  accountId?: string
  change: Change
}) {
  if (!invalidatesAuthorization(input.change)) return false
  if (input.providerID === input.selectedProviderID) return true
  if (!input.accountId) return false
  return [input.change.previous, input.change.next].some(
    (item) => item?.type === "oauth" && item.accountId === input.accountId,
  )
}

// In-memory credential revisions for consumers that must invalidate authorization immediately.
const revisions = new Map<string, number>()
let revisionCounter = 0
// Same-account OAuth token rotation updates `revision` (for scope digests) but not
// `authorizationRevision`: routing must keep the provider in the candidate snapshot.
const authorizationRevisions = new Map<string, number>()
let authorizationCounter = 0
const listeners = new Set<(providerID: string, change: Change) => void>()
export const revision = (providerID: string) => revisions.get(providerID) ?? 0
export const generation = () => revisionCounter
export const authorizationRevision = (providerID: string) => authorizationRevisions.get(providerID) ?? 0
export const authorizationGeneration = () => authorizationCounter
export function onChange(listener: (providerID: string, change: Change) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function changed(providerID: string, change: Change) {
  revisions.set(providerID, ++revisionCounter)
  if (invalidatesAuthorization(change)) {
    const revision = ++authorizationCounter
    authorizationRevisions.set(providerID, revision)
  }
  listeners.forEach((listener) => listener(providerID, change))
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

      const sig = yield* statSig.pipe(Effect.orElseSucceed(() => undefined))
      if (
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
      authCache = { sig, data: parsed }
      return parsed
    })

    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      return (yield* all())[providerID]
    })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      const data = yield* all()
      const previous = data[norm] ?? data[key] ?? data[norm + "/"]
      if (norm !== key) delete data[key]
      delete data[norm + "/"]
      console.log("[auth.set] writing", { file, key: norm, type: info.type, t: Date.now() })
      yield* fsys
        .writeJson(file, { ...data, [norm]: info }, 0o600)
        .pipe(Effect.mapError(fail("Failed to write auth data")))
      authCache = undefined
      changed(norm, { reason: "set", previous, next: info })
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      const data = yield* all()
      const previous = data[norm] ?? data[key] ?? data[norm + "/"]
      delete data[key]
      delete data[norm]
      yield* fsys.writeJson(file, data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data")))
      authCache = undefined
      changed(norm, { reason: "remove", previous })
    })

    return Service.of({ get, all, set, remove })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(AppFileSystem.defaultLayer))

export * as Auth from "."
