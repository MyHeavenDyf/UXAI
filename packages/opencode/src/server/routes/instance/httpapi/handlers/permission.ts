import { Permission } from "@/permission"
import { pendingAsks as pendingPermissionAsks } from "@/permission/pending-registry"
import { PermissionID } from "@/permission/schema"
import { InstanceState } from "@/effect/instance-state"
import { Approvals } from "@/runtime/approval"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const permissionHandlers = HttpApiBuilder.group(InstanceHttpApi, "permission", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* Permission.Service

    const list = Effect.fn("PermissionHttpApi.list")(function* () {
      const directory = (yield* InstanceState.context).directory
      const local = yield* svc.list()
      const seen = new Set(local.map((item) => item.id))
      // DSH runtime approvals live in AppRuntime's Permission service; merge
      // them so a reconnect still sees the ask under the split server layer.
      return [...local, ...pendingPermissionAsks(directory).filter((item) => !seen.has(item.id))]
    })

    const reply = Effect.fn("PermissionHttpApi.reply")(function* (ctx: {
      params: { requestID: PermissionID }
      payload: Permission.ReplyBody
    }) {
      // Runtime approvals resolve through AppRuntime; local asks fall through
      // to this layer's pending table.
      const handled = yield* Effect.promise(() =>
        Approvals.reply(ctx.params.requestID, ctx.payload.reply, ctx.payload.message),
      )
      if (handled) return true
      const found = yield* svc.reply({
        requestID: ctx.params.requestID,
        reply: ctx.payload.reply,
        message: ctx.payload.message,
      })
      // 未知 requestID(已应答/已被中断清理)→ 404,与 legacy Hono 路由同语义:
      // 客户端据此撤掉本地弹框,不再静默 200 留"点击无效"的幽灵弹框
      if (!found) return yield* Effect.fail(new HttpApiError.NotFound({}))
      return true
    })

    return handlers.handle("list", list).handle("reply", reply)
  }),
)
