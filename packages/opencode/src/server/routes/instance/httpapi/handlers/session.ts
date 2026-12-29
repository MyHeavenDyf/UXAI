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
import { SessionInterrupted } from "@/session/interrupted"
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
import * as SessionError from "./session-errors"
import { ApiBadRequestError, notFound } from "../errors"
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
      return result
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
      if (ctx.query.before) {
        yield* Effect.try({ try: () => MessageV2.cursor.decode(ctx.query.before!), catch: () => new ApiBadRequestError({ message: "Invalid preview cursor" }) })
      }
      return yield* SessionError.mapStorageNotFound(previewSession({ ...ctx.params, ...ctx.query }))
    })

    const get = Effect.fn("SessionHttpApi.get")(function* (ctx: { params: { sessionID: SessionID } }) {
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const children = Effect.fn("SessionHttpApi.children")(function* (ctx: { params: { sessionID: SessionID } }) {
      return yield* session.children(ctx.params.sessionID)
    })

    const todo = Effect.fn("SessionHttpApi.todo")(function* (ctx: { params: { sessionID: SessionID } }) {
      return yield* todoSvc.get(ctx.params.sessionID)
    })

    const diff = Effect.fn("SessionHttpApi.diff")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof DiffQuery.Type
    }) {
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
      yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      // 硬杀/重启留下的 pending/running 工具 part 在读取前收尾，避免历史轮次一直显示运行中。
      yield* SessionInterrupted.recoverSession(ctx.params.sessionID)
      if (ctx.query.limit === undefined || ctx.query.limit === 0) {
        const result = yield* session.messages({ sessionID: ctx.params.sessionID }, { traceId })
        const totalMs = elapsedMs(startedAt)
        perfInfo(PerfPrefix.message, "request.complete", {
          traceId,
          status: 200,
          totalDurationMs: totalMs,
          resultCount: result.length,
        })
        return result
      }

      const page = MessageV2.page({
        sessionID: ctx.params.sessionID,
        limit: ctx.query.limit,
        before: ctx.query.before,
        traceId,
      })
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
      if (!page.cursor) return page.items

      // toURL() honors the Host + x-forwarded-proto headers, so the Link
      // header echoes the real origin instead of a hard-coded localhost.
      const url = Option.getOrElse(HttpServerRequest.toURL(request), () => new URL(request.url, "http://localhost"))
      url.searchParams.set("limit", ctx.query.limit.toString())
      url.searchParams.set("before", page.cursor)
      return HttpServerResponse.jsonUnsafe(page.items, {
        headers: {
          "Access-Control-Expose-Headers": "Link, X-Next-Cursor",
          Link: `<${url.toString()}>; rel="next"`,
          "X-Next-Cursor": page.cursor,
        },
      })
    })

    const message = Effect.fn("SessionHttpApi.message")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID }
    }) {
      return yield* SessionError.mapStorageNotFound(
        Effect.try({
          try: () => MessageV2.get({ sessionID: ctx.params.sessionID, messageID: ctx.params.messageID }),
          catch: (error) => error,
        }).pipe(Effect.catch((error) => (NotFoundError.isInstance(error) ? Effect.fail(error) : Effect.die(error)))),
      )
    })

    const create = Effect.fn("SessionHttpApi.create")(function* (ctx: { payload?: Session.CreateInput }) {
      return yield* shareSvc.create(ctx.payload)
    })

    const createRaw = Effect.fn("SessionHttpApi.createRaw")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      if (body.trim().length === 0) return yield* create({})

      const json = yield* Effect.try({
        try: () => JSON.parse(body) as unknown,
        catch: () => new HttpApiError.BadRequest({}),
      })
      const payload = yield* Schema.decodeUnknownEffect(Session.CreateInput)(json).pipe(
        Effect.mapError(() => new HttpApiError.BadRequest({})),
      )
      return yield* create({ payload })
    })

    const remove = Effect.fn("SessionHttpApi.remove")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* SessionError.mapStorageNotFound(session.remove(ctx.params.sessionID))
      return true
    })

    const update = Effect.fn("SessionHttpApi.update")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof UpdatePayload.Type
    }) {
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
        yield* session.setSortOrder({ sessionID: ctx.payload.ids[i], sortOrder: i })
      }
      return true
    })

    const fork = Effect.fn("SessionHttpApi.fork")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof ForkPayload.Type
    }) {
      return yield* SessionError.mapStorageNotFound(
        session.fork({
          sessionID: ctx.params.sessionID,
          messageID: ctx.payload.messageID,
          title: ctx.payload.title,
        }),
      )
    })

    const abort = Effect.fn("SessionHttpApi.abort")(function* (ctx: { params: { sessionID: SessionID } }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      const expected = abortGenerationFromHeaders(request.headers)
      return yield* promptSvc.cancel(ctx.params.sessionID, expected)
    })

    const init = Effect.fn("SessionHttpApi.init")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof InitPayload.Type
    }) {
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
      yield* shareSvc.share(ctx.params.sessionID).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const unshare = Effect.fn("SessionHttpApi.unshare")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* shareSvc.unshare(ctx.params.sessionID).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      return yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
    })

    const summarize = Effect.fn("SessionHttpApi.summarize")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof SummarizePayload.Type
    }) {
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
      yield* SessionError.mapStorageNotFound(session.get(ctx.params.sessionID))
      yield* continueOwnership(ctx.params.sessionID, request.headers)
      const messages = yield* session.messages({ sessionID: ctx.params.sessionID })
      const last = messages.at(-1)
      if (!last) return yield* Effect.fail(new HttpApiError.BadRequest({}))
      if (!SessionContinue.resumable(messages)) return last
      const interaction = request.headers["x-octo-interaction"] === "manual" ? "manual" : undefined
      // continue:错误中断时会先注入「分析错误并重做」的合成指令再续跑(prompt.continue)
      return yield* promptSvc.continue({ sessionID: ctx.params.sessionID }, taskIdentity(request.headers), interaction)
    })

    const command = Effect.fn("SessionHttpApi.command")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof CommandPayload.Type
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      return yield* promptSvc.command(
        { ...ctx.payload, sessionID: ctx.params.sessionID },
        taskIdentity(request.headers),
      )
    })

    const shell = Effect.fn("SessionHttpApi.shell")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof ShellPayload.Type
    }) {
      const request = yield* HttpServerRequest.HttpServerRequest
      configureModelsApiHeaders(request.headers)
      return yield* promptSvc.shell({ ...ctx.payload, sessionID: ctx.params.sessionID }, taskIdentity(request.headers))
    })

    const revert = Effect.fn("SessionHttpApi.revert")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof RevertPayload.Type
    }) {
      return yield* revertSvc.revert({ sessionID: ctx.params.sessionID, ...ctx.payload })
    })

    const unrevert = Effect.fn("SessionHttpApi.unrevert")(function* (ctx: { params: { sessionID: SessionID } }) {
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
      yield* runState.assertNotBusy(ctx.params.sessionID)
      yield* session.removeMessage(ctx.params)
      return true
    })

    const deletePart = Effect.fn("SessionHttpApi.deletePart")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID; partID: PartID }
    }) {
      yield* session.removePart(ctx.params)
      return true
    })

    const updatePart = Effect.fn("SessionHttpApi.updatePart")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID; partID: PartID }
      payload: typeof MessageV2.Part.Type
    }) {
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
