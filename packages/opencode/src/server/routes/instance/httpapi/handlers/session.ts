import * as InstanceState from "@/effect/instance-state"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { Agent } from "@/agent/agent"
import { Bus } from "@/bus"
import { Command } from "@/command"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import {
  authGenerationFromHeaders,
  abortGenerationFromHeaders,
  configureModelsApiHeaders,
  requestAccount,
} from "@/plugin/model-headers"
import { SessionShare } from "@/share/session"
import { Session } from "@/session/session"
import {
  exportPortableSession,
  importPortableSession,
  sharePortableSession,
  getPortableProgress,
  PortableValidationError,
} from "@/session/portable"
import { previewSession } from "@/session/share-preview"
import { SessionCompaction } from "@/session/compaction"
import { MessageV2 } from "@/session/message-v2"
import { SessionPrompt } from "@/session/prompt"
import { SessionContinue } from "@/session/continue"
import { ModelRouting } from "@/session/model-routing"
import { SessionRevert } from "@/session/revert"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import { SessionSummary } from "@/session/summary"
import { Todo } from "@/session/todo"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { NotFoundError } from "@/storage/storage"
import { NamedError } from "@opencode-ai/core/util/error"
import * as Log from "@opencode-ai/core/util/log"
import { Cause, Effect, Option, Schema, Scope } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError, HttpApiSchema } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import {
  CommandPayload,
  DiffQuery,
  ForkPayload,
  InitPayload,
  ListQuery,
  MessagesQuery,
  PreviewQuery,
  PermissionResponsePayload,
  PortableImportPayload,
  PortableExportPayload,
  PortableScopeQuery,
  PromptPayload,
  ReorderPayload,
  RevertPayload,
  ShellPayload,
  SummarizePayload,
  UpdatePayload,
} from "../groups/session"
import { inspectMessages, invalidMessagesHeaders } from "../../message-inspect"
import { runtimeEnabled } from "@/runtime/service"
import { engineForSession } from "@/runtime/engine"
import {
  commandRuntimeSession,
  commandRuntimeNative,
  continueRuntimeSession,
  runWithRuntimeCommandContext,
  nativeCommandMessage,
  forkRuntimeSession,
  getRuntimeMessage,
  renameRuntimeSession,
  abortRuntimeSession,
  createRuntimeSession,
  getRuntimeSessionInfo,
  getRuntimeSessionMessages,
  isRuntimeSession,
  mergeRuntimeSessions,
  promptRuntimeSession,
  readRuntimeMessages,
  deleteRuntimeMessage,
  deleteRuntimePart,
  editRuntimePart,
  revertRuntimeSession,
  unrevertRuntimeSession,
  selectRuntimeModel,
  getRuntimeReceiptStatus,
  submitKeyFrom,
  unsupportedPromptFields,
  RUNTIME_HEADER,
  submitRuntimePromptAsync,
  archiveRuntimeSession,
  deleteRuntimeSession,
  getRuntimeSessionTodos,
  getRuntimeSessionDiff,
  listRuntimeChildren,
  pinRuntimeSession,
  setRuntimeSessionSortOrder,
} from "@/runtime/session-view"
import * as SessionError from "./session-errors"
import { ApiBadRequestError, notFound } from "../errors"
import { runtimeUnsupportedResponse } from "../../runtime-session-policy"
import { exportRuntimeSession, shareRuntimeSession } from "@/runtime/portable"
import { elapsedMs, PerfPrefix, PerfTrace, perfDebug, perfInfo, perfWarn, traceIDFrom } from "@/util/perf"

const log = Log.create({ service: "session-httpapi" })

export const sessionHandlers = HttpApiBuilder.group(InstanceHttpApi, "session", (handlers) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    const shareSvc = yield* SessionShare.Service
    const promptSvc = yield* SessionPrompt.Service
    const revertSvc = yield* SessionRevert.Service
    const compactSvc = yield* SessionCompaction.Service
    const runState = yield* SessionRunState.Service
    const agentSvc = yield* Agent.Service
    const permissionSvc = yield* Permission.Service
    const statusSvc = yield* SessionStatus.Service
    const todoSvc = yield* Todo.Service
    const summary = yield* SessionSummary.Service
    const bus = yield* Bus.Service
    const scope = yield* Scope.Scope

    const taskIdentity = (headers: Record<string, string | undefined>) => {
      const generation = authGenerationFromHeaders(headers)
      if (!generation) return undefined
      return { generation, account: requestAccount(headers) }
    }

    const continueOwnership = Effect.fnUntraced(function* (
      sessionID: SessionID,
      headers: Record<string, string | undefined>,
    ) {
      const owner = yield* runState.taskOwner(sessionID)
      const account = requestAccount(headers)
      if (owner?.account && owner.account !== account)
        return yield* Effect.fail(new HttpApiError.Forbidden({}))
    })

    const list = Effect.fn("SessionHttpApi.list")(function* (ctx: { query: typeof ListQuery.Type }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      const traceId = traceIDFrom(request.headers)
      yield* Effect.sync(() => PerfTrace.enter(traceId))
      const startedAt = performance.now()
      perfDebug(PerfPrefix.session, "request.start", {
        traceId,
        scope: ctx.query.scope,
        directory: ctx.query.directory,
        path: ctx.query.path,
        start: ctx.query.start,
        limit: ctx.query.limit,
        roots: ctx.query.roots,
        hasSearch: !!ctx.query.search,
        hasCategory: !!ctx.query.category,
      })
      const result = yield* session.list(
        {
          directory: ctx.query.scope === "project" ? undefined : ctx.query.directory,
          scope: ctx.query.scope,
          path: ctx.query.path,
          roots: ctx.query.roots,
          start: ctx.query.start,
          search: ctx.query.search,
          limit: ctx.query.limit,
          category: ctx.query.category,
        },
        { traceId },
      )
      const totalMs = elapsedMs(startedAt)
      perfInfo(PerfPrefix.session, "request.complete", {
        traceId,
        status: 200,
        totalDurationMs: totalMs,
        resultCount: result.length,
      })
      if (totalMs > 500) perfWarn(PerfPrefix.slow, "session.request", { traceId, totalMs, resultCount: result.length })
      log.info("list:success", { count: Array.isArray(result) ? result.length : "n/a" })
      // Phase 8.4: DSH sessions join the same list (parity with the Hono backend).
      if (!runtimeEnabled()) return result
      return yield* Effect.promise(() =>
        mergeRuntimeSessions(result, {
          directory: ctx.query.scope === "project" ? undefined : ctx.query.directory,
          search: ctx.query.search,
          roots: ctx.query.roots,
          limit: ctx.query.limit,
          ...(ctx.query.archived === undefined ? {} : { archived: ctx.query.archived }),
        }),
      )
    })

    const status = Effect.fn("SessionHttpApi.status")(function* () {
      return Object.fromEntries(yield* statusSvc.list())
    })

    const portableImport = Effect.fn("SessionHttpApi.portableImport")(function* (ctx: {
      payload: typeof PortableImportPayload.Type
    }) {
      return yield* importPortableSession(ctx.payload.path, ctx.payload.scope, ctx.payload.operationID).pipe(
        Effect.catchTag("PortableValidationError", (error) =>
          Effect.fail(new ApiBadRequestError({ message: error.message })),
        ),
      )
    })

    const portableExport = Effect.fn("SessionHttpApi.portableExport")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof PortableExportPayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const exported = yield* Effect.promise(() =>
          exportRuntimeSession(ctx.params.sessionID, ctx.payload.path, ctx.payload.operationID),
        )
        if (exported) return HttpServerResponse.jsonUnsafe(exported, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* exportPortableSession({
        sessionID: ctx.params.sessionID,
        output: ctx.payload.path,
        scope: ctx.payload.scope,
        operationID: ctx.payload.operationID,
      }).pipe(
        Effect.mapError((error) =>
          error instanceof PortableValidationError
            ? new ApiBadRequestError({ message: error.message })
            : notFound(error.data.message),
        ),
      )
    })

    const portableShare = Effect.fn("SessionHttpApi.portableShare")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof PortableScopeQuery.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const requestHeaders = (yield* HttpServerRequest.HttpServerRequest).headers
        const shared = yield* Effect.promise(() =>
          shareRuntimeSession(ctx.params.sessionID, requestHeaders, ctx.query.operationID),
        )
        if (shared) return HttpServerResponse.jsonUnsafe(shared, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      return yield* sharePortableSession({
        sessionID: ctx.params.sessionID,
        headers: (yield* HttpServerRequest.HttpServerRequest).headers,
        scope: ctx.query.scope,
        operationID: ctx.query.operationID,
      }).pipe(
        Effect.mapError((error) => new ApiBadRequestError({ message: error.message })),
      )
    })

    const portableProgress = Effect.fn("SessionHttpApi.portableProgress")(function* (ctx: {
      params: { operationID: string }
    }) {
      return getPortableProgress(ctx.params.operationID) ?? null
    })

    const sharePreview = Effect.fn("SessionHttpApi.sharePreview")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof PreviewQuery.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.sharePreview")
      if (ctx.query.before) {
        yield* Effect.try({ try: () => MessageV2.cursor.decode(ctx.query.before!), catch: () => new ApiBadRequestError({ message: "Invalid preview cursor" }) })
      }
      return yield* SessionError.mapStorageNotFound(previewSession({ ...ctx.params, ...ctx.query }))
    })

    const get = Effect.fn("SessionHttpApi.get")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled()) {
        const info = yield* Effect.promise(() => getRuntimeSessionInfo(ctx.params.sessionID))
        if (info) return HttpServerResponse.jsonUnsafe(info, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const children = Effect.fn("SessionHttpApi.children")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const children = yield* Effect.promise(() => listRuntimeChildren(ctx.params.sessionID))
        if (children) return HttpServerResponse.jsonUnsafe(children, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* session.children(ctx.params.sessionID)
    })

    const todo = Effect.fn("SessionHttpApi.todo")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const todos = yield* Effect.promise(() => getRuntimeSessionTodos(ctx.params.sessionID))
        if (todos) return HttpServerResponse.jsonUnsafe(todos, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* todoSvc.get(ctx.params.sessionID)
    })

    const diff = Effect.fn("SessionHttpApi.diff")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof DiffQuery.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // M10-C-1: the files the session really changed, from DSH's
        // `workspace/changes` summaries and per-file comparisons.
        const diffs = yield* Effect.promise(() => getRuntimeSessionDiff(ctx.params.sessionID))
        return HttpServerResponse.jsonUnsafe(diffs ?? [], { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* summary.diff({ sessionID: ctx.params.sessionID, messageID: ctx.query.messageID })
    })

    const messages = Effect.fn("SessionHttpApi.messages")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof MessagesQuery.Type
    }) {
      if (ctx.query.before && ctx.query.limit === undefined) return yield* new HttpApiError.BadRequest({})
      if (ctx.query.before) {
        const before = ctx.query.before
        yield* Effect.try({
          try: () => MessageV2.cursor.decode(before),
          catch: () => new HttpApiError.BadRequest({}),
        })
      }
      const request = yield* HttpServerRequest.HttpServerRequest
      const traceId = traceIDFrom(request.headers)
      yield* Effect.sync(() => PerfTrace.enter(traceId))
      const startedAt = performance.now()
      perfDebug(PerfPrefix.message, "request.start", {
        traceId,
        sessionID: ctx.params.sessionID,
        limit: ctx.query.limit,
        hasBefore: !!ctx.query.before,
      })
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // Phase 8.4 / R-46: a DSH session's history is projected from its event
        // log. P1-02: a paginated request must take the paging branch — the
        // full read must not pre-empt it.
        const paged = yield* Effect.promise(() =>
          readRuntimeMessages(ctx.params.sessionID, { limit: ctx.query.limit, before: ctx.query.before }),
        )
        if (paged) {
          const rows = Array.isArray(paged) ? paged : paged.items
          const inspected = inspectMessages(rows)
          const headers = invalidMessagesHeaders(inspected.invalid)
          const cursor = Array.isArray(paged) ? undefined : paged.cursor
          const totalMs = elapsedMs(startedAt)
          perfInfo(PerfPrefix.message, "request.complete", {
            traceId,
            status: 200,
            totalDurationMs: totalMs,
            resultCount: inspected.valid.length,
            more: !!cursor,
          })
          if (totalMs > 500) {
            perfWarn(PerfPrefix.slow, "message.request", { traceId, totalMs, resultCount: inspected.valid.length })
          }
          if (!cursor) return HttpServerResponse.jsonUnsafe(inspected.valid, { headers })
          const url = Option.getOrElse(HttpServerRequest.toURL(request), () => new URL(request.url, "http://localhost"))
          url.searchParams.set("limit", String(ctx.query.limit))
          url.searchParams.set("before", cursor)
          return HttpServerResponse.jsonUnsafe(inspected.valid, {
            headers: { Link: `<${url.toString()}>; rel="next"`, "X-Next-Cursor": cursor, ...headers },
          })
        }
      }
      yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      if (ctx.query.limit === undefined || ctx.query.limit === 0) {
        const all = yield* session.messages({ sessionID: ctx.params.sessionID }, { traceId })
        const inspected = inspectMessages(all)
        const totalMs = elapsedMs(startedAt)
        perfInfo(PerfPrefix.message, "request.complete", {
          traceId,
          status: 200,
          totalDurationMs: totalMs,
          resultCount: inspected.valid.length,
        })
        if (totalMs > 500) {
          perfWarn(PerfPrefix.slow, "message.request", { traceId, totalMs, resultCount: inspected.valid.length })
        }
        return HttpServerResponse.jsonUnsafe(inspected.valid, { headers: invalidMessagesHeaders(inspected.invalid) })
      }

      const page = MessageV2.page({
        sessionID: ctx.params.sessionID,
        limit: ctx.query.limit,
        before: ctx.query.before,
        traceId,
      })
      const inspected = inspectMessages(page.items)
      const totalMs = elapsedMs(startedAt)
      perfInfo(PerfPrefix.message, "request.complete", {
        traceId,
        status: 200,
        totalDurationMs: totalMs,
        resultCount: page.items.length,
        more: !!page.cursor,
      })
      if (totalMs > 500) {
        perfWarn(PerfPrefix.slow, "message.request", { traceId, totalMs, resultCount: page.items.length })
      }
      if (!page.cursor) {
        return HttpServerResponse.jsonUnsafe(inspected.valid, { headers: invalidMessagesHeaders(inspected.invalid) })
      }

      // toURL() honors the Host + x-forwarded-proto headers, so the Link
      // header echoes the real origin instead of a hard-coded localhost.
      const url = Option.getOrElse(HttpServerRequest.toURL(request), () => new URL(request.url, "http://localhost"))
      url.searchParams.set("limit", ctx.query.limit.toString())
      url.searchParams.set("before", page.cursor)
      return HttpServerResponse.jsonUnsafe(inspected.valid, {
        headers: {
          Link: `<${url.toString()}>; rel="next"`,
          "X-Next-Cursor": page.cursor,
          ...invalidMessagesHeaders(inspected.invalid),
        },
      })
    })

    const message = Effect.fn("SessionHttpApi.message")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID }
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const row = yield* Effect.promise(() => getRuntimeMessage(ctx.params.sessionID, ctx.params.messageID))
        if (!row) return HttpServerResponse.jsonUnsafe({ error: { message: "message not found" } }, { status: 404 })
        return HttpServerResponse.jsonUnsafe(row, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      const item = yield* SessionError.mapStorageNotFound(
        Effect.try({
          try: () => MessageV2.get({ sessionID: ctx.params.sessionID, messageID: ctx.params.messageID }),
          catch: (error) => error,
        }).pipe(Effect.catch((error) => (NotFoundError.isInstance(error) ? Effect.fail(error) : Effect.die(error)))),
      )
      // A single read keeps the stored row verbatim (there is no page to
      // protect) and only reports that it failed validation.
      const inspected = inspectMessages([item])
      return HttpServerResponse.jsonUnsafe(item, { headers: invalidMessagesHeaders(inspected.invalid) })
    })

    const create = Effect.fn("SessionHttpApi.create")(function* (ctx: {
      payload?: Session.CreateInput
      query: { workspace?: string }
    }) {
      if (runtimeEnabled()) {
        // Default runtime (phase 9): create in DSH and map to a product id.
        const directory = (yield* InstanceState.context).directory
        const created = yield* Effect.promise(() =>
          createRuntimeSession({
            directory,
            title: ctx.payload?.title,
            agent: ctx.payload?.agent,
            workspace: ctx.query.workspace,
            ...(ctx.payload?.studio_mode === undefined ? {} : { studio_mode: ctx.payload.studio_mode }),
            ...(ctx.payload?.studio_creation_id === undefined
              ? {}
              : { studio_creation_id: ctx.payload.studio_creation_id }),
          }),
        )
        // 遗留 svc.create 经 SyncEvent 发布 session.created(SSE → 前端会话列表实时刷新);
        // runtime 分支此前不发,新会话要 reload 才出现在侧栏。对齐遗留语义补发(与 Hono
        // 孪生分支一致);失败只影响列表自刷,不让创建请求报错。
        yield* Effect.promise(() => Bus.publish(Session.Event.Created, { sessionID: created.id, info: created })).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => log.warn("session.created publish failed", { sessionID: created.id, cause: String(cause) })),
          ),
        )
        return HttpServerResponse.jsonUnsafe(created, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* shareSvc.create(ctx.payload)
    })

    const createRaw = Effect.fn("SessionHttpApi.createRaw")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      const url = Option.getOrElse(HttpServerRequest.toURL(ctx.request), () => new URL(ctx.request.url, "http://localhost"))
      const workspace = url.searchParams.get("workspace") ?? undefined
      if (body.trim().length === 0) return yield* create({ query: { workspace } })

      const json = yield* Effect.try({
        try: () => JSON.parse(body) as unknown,
        catch: () => new HttpApiError.BadRequest({}),
      })
      const payload = yield* Schema.decodeUnknownEffect(Session.CreateInput)(json).pipe(
        Effect.mapError(() => new HttpApiError.BadRequest({})),
      )
      return yield* create({ payload, query: { workspace } })
    })

    const remove = Effect.fn("SessionHttpApi.remove")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // 删除前先取 info:session.deleted 事件需要完整会话负载(前端按 info.id 从列表
        // 摘除);与遗留 svc.remove 的发布语义及 Hono 孪生分支对齐。
        const info = yield* Effect.promise(() => getRuntimeSessionInfo(ctx.params.sessionID))
        if (info === undefined) return yield* Effect.fail(notFound("session not found"))
        const deleted = yield* Effect.promise(() => deleteRuntimeSession(ctx.params.sessionID))
        if (deleted === undefined) return yield* Effect.fail(notFound("session not found"))
        // M9-13: the turn could not be stopped, so nothing was deleted.
        if (deleted === false) return yield* new HttpApiError.Conflict({})
        yield* Effect.promise(() => Bus.publish(Session.Event.Deleted, { sessionID: ctx.params.sessionID, info })).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => log.warn("session.deleted publish failed", { sessionID: ctx.params.sessionID, cause: String(cause) })),
          ),
        )
        return HttpServerResponse.jsonUnsafe(true, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      yield* SessionError.mapStorageNotFound(session.remove(ctx.params.sessionID))
      return true
    })

    const update = Effect.fn("SessionHttpApi.update")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof UpdatePayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const payload = ctx.payload as {
          title?: string
          pinned?: boolean
          sort_order?: number
          permission?: unknown
          time?: { archived?: number }
        }
        // A permission ruleset has no DSH equivalent; it is rejected explicitly.
        if (payload.permission !== undefined) return runtimeUnsupportedResponse("session.update.permission")
        let info = yield* Effect.promise(() => getRuntimeSessionInfo(ctx.params.sessionID))
        if (payload.title !== undefined) {
          info = yield* Effect.promise(() => renameRuntimeSession(ctx.params.sessionID, payload.title!))
        }
        if (payload.pinned !== undefined) {
          info = yield* Effect.promise(() => pinRuntimeSession(ctx.params.sessionID, payload.pinned!))
        }
        const archived = payload.time?.archived
        if (archived !== undefined) {
          info = yield* Effect.promise(() => archiveRuntimeSession(ctx.params.sessionID, archived))
        }
        if (payload.sort_order !== undefined) {
          info = yield* Effect.promise(() => setRuntimeSessionSortOrder(ctx.params.sessionID, payload.sort_order!))
        }
        if (!info) return yield* Effect.fail(notFound("session not found"))
        // 与遗留 svc 的 setTitle/setPinned/… 各自发布 session.updated 对齐(同 Hono 孪生
        // 分支):runtime 分支此前不发,重命名/置顶/归档后侧栏要 reload 才更新。合并为一次
        // 最终态发布。
        yield* Effect.promise(() => Bus.publish(Session.Event.Updated, { sessionID: ctx.params.sessionID, info })).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => log.warn("session.updated publish failed", { sessionID: ctx.params.sessionID, cause: String(cause) })),
          ),
        )
        return HttpServerResponse.jsonUnsafe(info, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      const current = yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      if (ctx.payload.title !== undefined) {
        yield* session.setTitle({ sessionID: ctx.params.sessionID, title: ctx.payload.title })
      }
      if (ctx.payload.permission !== undefined) {
        yield* session.setPermission({
          sessionID: ctx.params.sessionID,
          permission: Permission.merge(current.permission ?? [], ctx.payload.permission),
        })
      }
      if (ctx.payload.time?.archived !== undefined) {
        yield* session.setArchived({ sessionID: ctx.params.sessionID, time: ctx.payload.time.archived })
      }
      if (ctx.payload.sort_order !== undefined) {
        yield* session.setSortOrder({ sessionID: ctx.params.sessionID, sortOrder: ctx.payload.sort_order })
      }
      if (ctx.payload.pinned !== undefined) {
        yield* session.setPinned({ sessionID: ctx.params.sessionID, pinned: ctx.payload.pinned })
      }
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const reorder = Effect.fn("SessionHttpApi.reorder")(function* (ctx: {
      payload: typeof ReorderPayload.Type
    }) {
      for (let i = 0; i < ctx.payload.ids.length; i++) {
        if (runtimeEnabled() && isRuntimeSession(ctx.payload.ids[i])) {
          yield* Effect.promise(() => setRuntimeSessionSortOrder(ctx.payload.ids[i], i))
          continue
        }
        yield* session.setSortOrder({ sessionID: ctx.payload.ids[i], sortOrder: i })
      }
      return true
    })

    const fork = Effect.fn("SessionHttpApi.fork")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof ForkPayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // P0-03: native DSH fork; a message id is resolved to its event seq.
        const created = yield* Effect.promise(() =>
          forkRuntimeSession(ctx.params.sessionID, {
            ...(ctx.payload.messageID === undefined ? {} : { messageID: String(ctx.payload.messageID) }),
            ...(ctx.payload.before === undefined ? {} : { before: ctx.payload.before }),
          }),
        ).pipe(
          Effect.catchIf(
            (error) => (error as { code?: string }).code === "message/not-found",
            () => Effect.fail(notFound("message not found")),
          ),
        )
        if (!created) return runtimeUnsupportedResponse("session.fork")
        const title = ctx.payload.title
        if (title === undefined) {
          return HttpServerResponse.jsonUnsafe(created, { headers: { [RUNTIME_HEADER]: "dsh" } })
        }
        const titled = yield* Effect.promise(() => renameRuntimeSession(created.id, title))
        return HttpServerResponse.jsonUnsafe(titled ?? created, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* SessionError.mapStorageNotFound(
        session.fork({
          sessionID: ctx.params.sessionID,
          messageID: ctx.payload.messageID,
          title: ctx.payload.title,
        }),
      )
    })

    const abort = Effect.fn("SessionHttpApi.abort")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled()) {
        const handled = yield* Effect.promise(() => abortRuntimeSession(ctx.params.sessionID))
        if (handled) return HttpServerResponse.jsonUnsafe(true, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      const request = yield* HttpServerRequest.HttpServerRequest
      const expected = abortGenerationFromHeaders(request.headers)
      return yield* promptSvc.cancel(ctx.params.sessionID, expected)
    })

    const init = Effect.fn("SessionHttpApi.init")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof InitPayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.init")
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      yield* promptSvc.command(
        {
          sessionID: ctx.params.sessionID,
          messageID: ctx.payload.messageID,
          model: `${ctx.payload.providerID}/${ctx.payload.modelID}`,
          command: Command.Default.INIT,
          arguments: "",
        },
        taskIdentity(request.headers),
      )
      return true
    })

    const share = Effect.fn("SessionHttpApi.share")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.share")
      yield* shareSvc.share(ctx.params.sessionID).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const unshare = Effect.fn("SessionHttpApi.unshare")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.unshare")
      yield* shareSvc.unshare(ctx.params.sessionID).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const summarize = Effect.fn("SessionHttpApi.summarize")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof SummarizePayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.summarize")
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      yield* revertSvc.cleanup(yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID)))
      const messages = yield* session.messages({ sessionID: ctx.params.sessionID })
      const defaultAgent = yield* agentSvc.defaultAgent()
      const currentAgent = messages.findLast((message) => message.info.role === "user")?.info.agent ?? defaultAgent
      const requested = { providerID: ctx.payload.providerID, modelID: ctx.payload.modelID }
      const history = ModelRouting.isAuto(requested)
        ? messages.findLast((message) => {
            if (message.info.role !== "user") return false
            const model = message.info.model
            return model.autoCandidates !== undefined || (ModelRouting.isAuto(model) && model.candidates !== undefined)
          })
        : undefined
      const historyCandidates =
        history?.info.role === "user"
          ? (history.info.model.autoCandidates ?? history.info.model.candidates)
          : undefined
      const candidates = ModelRouting.isAuto(requested)
        ? (ctx.payload.autoCandidates ?? ctx.payload.candidates ?? historyCandidates)
        : undefined
      if (ModelRouting.isAuto(requested)) {
        yield* ModelRouting.requireCandidates(candidates).pipe(Effect.orDie)
      }

      yield* compactSvc.create({
        sessionID: ctx.params.sessionID,
        agent: currentAgent,
        model: {
          ...requested,
          ...(candidates !== undefined ? { candidates: [...candidates] } : {}),
          ...(ctx.payload.variant !== undefined ? { variant: ctx.payload.variant } : {}),
        },
        auto: ctx.payload.auto ?? false,
      })
      yield* promptSvc.loop({ sessionID: ctx.params.sessionID }, taskIdentity(request.headers))
      return true
    })

    const prompt = Effect.fn("SessionHttpApi.prompt")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof PromptPayload.Type
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // P0-04: unsupported prompt parameters are reported explicitly and the
        // model/reasoning selection is applied through the control plane.
        const ignored = unsupportedPromptFields(ctx.payload as Record<string, unknown>)
        if (ignored.length > 0) yield* Effect.logWarning("runtime.unsupported_prompt_field", { sessionID: ctx.params.sessionID, fields: ignored })
        yield* Effect.promise(() => selectRuntimeModel(ctx.params.sessionID, ctx.payload as never))
        const key = submitKeyFrom(
          request.headers["x-opencode-idempotency-key"],
          (ctx.payload as { messageID?: unknown }).messageID,
        )
        const picked = (ctx.payload as { model?: { providerID?: string; modelID?: string } }).model
        const route =
          picked?.providerID === undefined || picked.modelID === undefined
            ? undefined
            : { provider: picked.providerID, model: picked.modelID }
        const message = yield* Effect.promise(() =>
          promptRuntimeSession(ctx.params.sessionID, (ctx.payload.parts ?? []) as never, {
            ...(key === undefined ? {} : { idempotencyKey: key }),
            ...(route === undefined ? {} : { route }),
          }).catch((error: { code?: string }) => {
            if (error.code === "idempotency/conflict") return "conflict" as const
            if (error.code === "idempotency/pending") return "pending" as const
            throw error
          }),
        )
        if (message === "conflict") {
          return HttpServerResponse.jsonUnsafe(
            { error: { name: "IdempotencyConflict", code: "idempotency/conflict" } },
            { status: 409, headers: { [RUNTIME_HEADER]: "dsh" } },
          )
        }
        if (message === "pending") {
          // Not an error of the server: the earlier submission may already be queued.
          return HttpServerResponse.jsonUnsafe(
            {
              error: {
                name: "IdempotencyPending",
                code: "idempotency/pending",
                message: "the submission may already be queued; poll the session receipt before retrying",
              },
            },
            { status: 409, headers: { [RUNTIME_HEADER]: "dsh" } },
          )
        }
        if (message) return HttpServerResponse.jsonUnsafe(message, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      const identity = taskIdentity(request.headers)
      const instance = yield* InstanceState.context
      const workspace = yield* InstanceState.workspaceID
      return HttpServerResponse.stream(
        Stream.fromEffect(
          promptSvc
            .prompt(
              {
                ...ctx.payload,
                sessionID: ctx.params.sessionID,
              },
              identity,
            )
            .pipe(Effect.provideService(InstanceRef, instance), Effect.provideService(WorkspaceRef, workspace)),
        ).pipe(
          Stream.map((message) => JSON.stringify(message)),
          Stream.encodeText,
        ),
        { contentType: "application/json" },
      )
    })

    const promptAsync = Effect.fn("SessionHttpApi.promptAsync")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof PromptPayload.Type
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const ignored = unsupportedPromptFields(ctx.payload as Record<string, unknown>)
        if (ignored.length > 0) yield* Effect.logWarning("runtime.unsupported_prompt_field", { sessionID: ctx.params.sessionID, fields: ignored })
        yield* Effect.promise(() => selectRuntimeModel(ctx.params.sessionID, ctx.payload as never))
        // P0-05: no silent fallback for DSH sessions; a failed enqueue is an
        // error, and a retried request with the same key reuses its receipt.
        const key = submitKeyFrom(
          request.headers["x-opencode-idempotency-key"],
          (ctx.payload as { messageID?: unknown }).messageID,
        )
        const picked = (ctx.payload as { model?: { providerID?: string; modelID?: string } }).model
        const route =
          picked?.providerID === undefined || picked.modelID === undefined
            ? undefined
            : { provider: picked.providerID, model: picked.modelID }
        const submitted = yield* Effect.promise(() =>
          submitRuntimePromptAsync(
            ctx.params.sessionID,
            (ctx.payload.parts ?? []) as never,
            { ...(key === undefined ? {} : { idempotencyKey: key }), ...(route === undefined ? {} : { route }) },
          ).catch((error: { code?: string }) => {
            if (error.code === "idempotency/conflict") return "conflict" as const
            if (error.code === "idempotency/pending") return "pending" as const
            throw error
          }),
        )
        if (submitted === "conflict") {
          return HttpServerResponse.jsonUnsafe(
            { error: { name: "IdempotencyConflict", code: "idempotency/conflict" } },
            { status: 409, headers: { [RUNTIME_HEADER]: "dsh" } },
          )
        }
        if (submitted === "pending") {
          // Not an error of the server: the earlier submission may already be queued.
          return HttpServerResponse.jsonUnsafe(
            {
              error: {
                name: "IdempotencyPending",
                code: "idempotency/pending",
                message: "the submission may already be queued; poll the session receipt before retrying",
              },
            },
            { status: 409, headers: { [RUNTIME_HEADER]: "dsh" } },
          )
        }
        return HttpApiSchema.NoContent.make()
      }
      const identity = taskIdentity(request.headers)
      yield* promptSvc.prompt({ ...ctx.payload, sessionID: ctx.params.sessionID }, identity).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* Effect.logError("prompt_async failed", { sessionID: ctx.params.sessionID, cause })
            yield* bus.publish(Session.Event.Error, {
              sessionID: ctx.params.sessionID,
              error: new NamedError.Unknown({ message: Cause.pretty(cause) }).toObject(),
            })
          }),
        ),
        Effect.forkIn(scope, { startImmediately: true }),
      )
      return HttpApiSchema.NoContent.make()
    })

    const continueSession = Effect.fn("SessionHttpApi.continueSession")(function* (ctx: {
      params: { sessionID: SessionID }
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const message = yield* Effect.promise(() => continueRuntimeSession(ctx.params.sessionID))
        if (!message) return yield* Effect.fail(new HttpApiError.BadRequest({}))
        return HttpServerResponse.jsonUnsafe(message, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      yield* continueOwnership(ctx.params.sessionID, request.headers)
      const messages = yield* session.messages({ sessionID: ctx.params.sessionID })
      const last = messages.at(-1)
      if (!last) return yield* Effect.fail(new HttpApiError.BadRequest({}))
      if (!SessionContinue.resumable(messages)) return last
      const interaction = request.headers["x-octo-interaction"] === "manual" ? "manual" : undefined
      // prompt.continue 在错误中断时按 Agent 注入恢复指令。
      return yield* promptSvc.continue({ sessionID: ctx.params.sessionID }, taskIdentity(request.headers), interaction)
    })

    const command = Effect.fn("SessionHttpApi.command")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof CommandPayload.Type
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // M14 T2: a command must carry the composer's selected model/effort,
        // and its attachments must not be dropped at the command boundary.
        const selected = ctx.payload.model
          ? (() => {
              const [providerID, ...rest] = ctx.payload.model.split("/")
              return { providerID, modelID: rest.join("/") }
            })()
          : undefined
        if (selected !== undefined || ctx.payload.variant !== undefined) {
          yield* Effect.promise(() =>
            selectRuntimeModel(ctx.params.sessionID, {
              ...(selected === undefined ? {} : { model: selected }),
              ...(ctx.payload.variant === undefined ? {} : { variant: ctx.payload.variant }),
            }),
          )
        }
        const parts = ctx.payload.parts ?? []
        // M13: the native path runs `/goal` in DSH's command plane before any
        // legacy template expansion. Legacy-engine sessions keep the old path.
        const engine = engineForSession(ctx.params.sessionID)
        if (ctx.payload.command === Command.Default.GOAL && engine === "native") {
          const line = `/goal${ctx.payload.arguments ? ` ${ctx.payload.arguments}` : ""}`
          const execution = yield* Effect.promise(() =>
            commandRuntimeNative(ctx.params.sessionID, line, parts).catch((error: { code?: string }) => {
              if (error.code === "command/unavailable") return undefined
              throw error
            }),
          )
          if (!execution || execution.execution === null) {
            return yield* new HttpApiError.BadRequest({})
          }
          const nativeResult = (
            execution.execution as { result?: { kind?: string; text?: string } } | undefined
          )?.result
          if (nativeResult?.kind === "error") {
            return HttpServerResponse.jsonUnsafe(
              {
                error: {
                  name: "CommandRejected",
                  code: "runtime/command-rejected",
                  message: nativeResult.text ?? "the DSH command was rejected",
                },
              },
              { status: 400, headers: { [RUNTIME_HEADER]: "dsh" } },
            )
          }
          const message = nativeCommandMessage(ctx.params.sessionID, execution.execution)
          return HttpServerResponse.jsonUnsafe(message, { headers: { [RUNTIME_HEADER]: "dsh" } })
        }
        // `/goal` on a legacy-engine DSH session expands into the durable-plan
        // instruction; DSH has no such command, so send the expanded prompt.
        if (ctx.payload.command === Command.Default.GOAL && engine !== "native") {
          const commands = yield* Command.Service
          const cmd = yield* commands.get(Command.Default.GOAL)
          const template = cmd?.template
          const resolved = typeof template === "string" ? template : template ? yield* Effect.promise(() => template) : ""
          const text = resolved.replaceAll("$ARGUMENTS", ctx.payload.arguments ?? "")
          const promptParts = parts.filter(
            (part) => !("metadata" in part && part.metadata?.context === true),
          )
          const message = yield* Effect.promise(() =>
            runWithRuntimeCommandContext(ctx.params.sessionID, parts, () =>
              promptRuntimeSession(ctx.params.sessionID, [{ type: "text", text }, ...promptParts] as never),
            ),
          )
          if (message) return HttpServerResponse.jsonUnsafe(message, { headers: { [RUNTIME_HEADER]: "dsh" } })
        }
        const result = yield* Effect.promise(() =>
          commandRuntimeSession(ctx.params.sessionID, ctx.payload.command, ctx.payload.arguments, parts),
        )
        if (result === undefined) return runtimeUnsupportedResponse("session.command")
        if (
          ["plan", "compact", "summarize", "feedback"].includes(ctx.payload.command) &&
          (result as { kind?: string }).kind !== "command"
        ) {
          return HttpServerResponse.jsonUnsafe(
            {
              error: {
                name: "CommandUnavailable",
                code: "runtime/command-unavailable",
                message: `the DSH command registry did not accept /${ctx.payload.command}`,
              },
            },
            { status: 400, headers: { [RUNTIME_HEADER]: "dsh" } },
          )
        }
        return HttpServerResponse.jsonUnsafe(result, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* promptSvc.command(
        { ...ctx.payload, sessionID: ctx.params.sessionID },
        taskIdentity(request.headers),
      )
    })

    const shell = Effect.fn("SessionHttpApi.shell")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof ShellPayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) return runtimeUnsupportedResponse("session.shell")
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      return yield* promptSvc.shell({ ...ctx.payload, sessionID: ctx.params.sessionID }, taskIdentity(request.headers))
    })

    const revert = Effect.fn("SessionHttpApi.revert")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof RevertPayload.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const payload = ctx.payload as { messageID: string; partID?: string }
        const info = yield* Effect.promise(() =>
          revertRuntimeSession(ctx.params.sessionID, String(payload.messageID), payload.partID === undefined ? undefined : String(payload.partID)),
        )
        if (info) return HttpServerResponse.jsonUnsafe(info, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* revertSvc.revert({ sessionID: ctx.params.sessionID, ...ctx.payload })
    })

    const unrevert = Effect.fn("SessionHttpApi.unrevert")(function* (ctx: { params: { sessionID: SessionID } }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const info = yield* Effect.promise(() => unrevertRuntimeSession(ctx.params.sessionID))
        if (info) return HttpServerResponse.jsonUnsafe(info, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      return yield* revertSvc.unrevert({ sessionID: ctx.params.sessionID })
    })

    const permissionRespond = Effect.fn("SessionHttpApi.permissionRespond")(function* (ctx: {
      params: { permissionID: PermissionID }
      payload: typeof PermissionResponsePayload.Type
    }) {
      const found = yield* permissionSvc.reply({ requestID: ctx.params.permissionID, reply: ctx.payload.response })
      // 未知 requestID(已应答/已被中断清理)→ 404,与 legacy Hono 路由及 permission
      // 组 handler 同语义:客户端据此撤掉本地弹框,不再静默 200 留"点击无效"的幽灵弹框
      if (!found) return yield* Effect.fail(new HttpApiError.NotFound({}))
      return true
    })

    const deleteMessage = Effect.fn("SessionHttpApi.deleteMessage")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID }
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        // P0-03: append-only DSH history → display-only overlay.
        deleteRuntimeMessage(ctx.params.sessionID, String(ctx.params.messageID))
        return HttpServerResponse.jsonUnsafe(true, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      yield* runState.assertNotBusy(ctx.params.sessionID)
      yield* session.removeMessage(ctx.params)
      return true
    })

    const deletePart = Effect.fn("SessionHttpApi.deletePart")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID; partID: PartID }
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        deleteRuntimePart(ctx.params.sessionID, String(ctx.params.messageID), String(ctx.params.partID))
        return HttpServerResponse.jsonUnsafe(true, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      yield* session.removePart(ctx.params)
      return true
    })

    const updatePart = Effect.fn("SessionHttpApi.updatePart")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID; partID: PartID }
      payload: typeof MessageV2.Part.Type
    }) {
      if (runtimeEnabled() && isRuntimeSession(ctx.params.sessionID)) {
        const part = ctx.payload as { type?: string; text?: string }
        if ((part.type !== "text" && part.type !== "reasoning") || typeof part.text !== "string") {
          return runtimeUnsupportedResponse("session.updateMessagePart")
        }
        editRuntimePart(ctx.params.sessionID, String(ctx.params.messageID), String(ctx.params.partID), part.text)
        return HttpServerResponse.jsonUnsafe(ctx.payload, { headers: { [RUNTIME_HEADER]: "dsh" } })
      }
      const payload = ctx.payload as MessageV2.Part
      if (
        payload.id !== ctx.params.partID ||
        payload.messageID !== ctx.params.messageID ||
        payload.sessionID !== ctx.params.sessionID
      ) {
        throw new Error(
          `Part mismatch: body.id='${payload.id}' vs partID='${ctx.params.partID}', body.messageID='${payload.messageID}' vs messageID='${ctx.params.messageID}', body.sessionID='${payload.sessionID}' vs sessionID='${ctx.params.sessionID}'`,
        )
      }
      return yield* session.updatePart(payload)
    })

    return handlers
      .handle("list", list)
      .handle("status", status)
      .handle("portableImport", portableImport)
      .handle("portableExport", portableExport)
      .handle("portableShare", portableShare)
      .handle("portableProgress", portableProgress)
      .handle("sharePreview", sharePreview)
      .handle("get", get)
      .handle("children", children)
      .handle("todo", todo)
      .handle("diff", diff)
      .handle("messages", messages)
      .handle("receipt", (ctx) =>
        Effect.gen(function* () {
          const key = submitKeyFrom(undefined, ctx.query.messageID) ?? ctx.query.key
          if (!key || !runtimeEnabled() || !isRuntimeSession(ctx.params.sessionID)) return { status: "missing" as const }
          return yield* Effect.promise(() => getRuntimeReceiptStatus(ctx.params.sessionID, key))
        }),
      )
      .handle("message", message)
      .handleRaw("create", createRaw)
      .handle("remove", remove)
      .handle("update", update)
      .handle("reorder", reorder)
      .handle("fork", fork)
      .handle("abort", abort)
      .handle("init", init)
      .handle("share", share)
      .handle("unshare", unshare)
      .handle("summarize", summarize)
      .handle("prompt", prompt)
      .handle("promptAsync", promptAsync)
      .handle("continueSession", continueSession)
      .handle("command", command)
      .handle("shell", shell)
      .handle("revert", revert)
      .handle("unrevert", unrevert)
      .handle("permissionRespond", permissionRespond)
      .handle("deleteMessage", deleteMessage)
      .handle("deletePart", deletePart)
      .handle("updatePart", updatePart)
  }),
)
