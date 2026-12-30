import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { stream } from "hono/streaming"
import { describeRoute, validator, resolver } from "hono-openapi"
import { SessionID, MessageID, PartID } from "@/session/schema"
import z from "zod"
import { Session } from "@/session/session"
import { exportPortableSession, getPortableProgress, importPortableSession, sharePortableSession } from "@/session/portable"
import { previewSession, PreviewPage } from "@/session/share-preview"
import { MessageV2 } from "@/session/message-v2"
import { inspectMessages, invalidMessagesHeaders } from "./message-inspect"
import { SessionPrompt } from "@/session/prompt"
import { SessionContinue } from "@/session/continue"
import { ModelRouting } from "@/session/model-routing"
import {
  authGenerationFromHeaders,
  abortGenerationFromHeaders,
  configureModelsApiHeaders,
  requestAccount,
} from "@/plugin/model-headers"
import { SessionRunState } from "@/session/run-state"
import { SessionCompaction } from "@/session/compaction"
import { SessionRevert } from "@/session/revert"
import { SessionShare } from "@/share/session"
import { SessionStatus } from "@/session/status"
import { SessionSummary } from "@/session/summary"
import { Todo } from "@/session/todo"
import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { Snapshot } from "@/snapshot"
import { Command } from "@/command"
import * as Log from "@opencode-ai/core/util/log"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { zod, zodObject } from "@/util/effect-zod"
import { Bus } from "@/bus"
import { NamedError } from "@opencode-ai/core/util/error"
import { jsonRequest, runRequest } from "./trace"
import { runtimeEnabled } from "@/runtime/service"
import { Instance } from "@/project/instance"
import { exportRuntimeSession, shareRuntimeSession } from "@/runtime/portable"
import {
  abortRuntimeSession,
  createRuntimeSession,
  getRuntimeSessionInfo,
  getRuntimeMessage,
  getRuntimeSessionMessages,
  getRuntimeReceiptStatus,
  mergeRuntimeSessions,
  deleteRuntimeMessage,
  deleteRuntimePart,
  editRuntimePart,
  forkRuntimeSession,
  isRuntimeSession,
  submitKeyFrom,
  revertRuntimeSession,
  unrevertRuntimeSession,
  promptRuntimeSession,
  commandRuntimeSession,
  commandRuntimeNative,
  continueRuntimeSession,
  runWithRuntimeCommandContext,
  nativeCommandMessage,
  RUNTIME_SUPPORTED_OPERATIONS,
  readRuntimeMessages,
  selectRuntimeModel,
  unsupportedPromptFields,
  RUNTIME_HEADER,
  submitRuntimePromptAsync,
  archiveRuntimeSession,
  deleteRuntimeSession,
  renameRuntimeSession,
  getRuntimeSessionTodos,
  getRuntimeSessionDiff,
  listRuntimeChildren,
  pinRuntimeSession,
  setRuntimeSessionSortOrder,
} from "@/runtime/session-view"
import { engineForSession } from "@/runtime/engine"

const log = Log.create({ service: "server" })

type ReasoningEffortRefusal = {
  code: string
  message: string
  provider?: string
  model?: string
  reasoningEffort?: string
  supported?: string[]
}

/**
 * Apply a prompt's model / reasoning selection, or return the refusal of an
 * explicitly requested reasoning effort (M10-0-3b).
 *
 * DSH answers every rejected selection with `session/model-unavailable`; with
 * an effort requested that rejection is a diagnosable 400, never a silent drop.
 */
function applyRuntimeModelSelection(sessionID: string, body: unknown) {
  return selectRuntimeModel(sessionID, body as never).then(
    () => undefined,
    (error: unknown) => {
      if ((error as { code?: string } | undefined)?.code !== "session/reasoning-effort-unavailable") throw error
      return error as ReasoningEffortRefusal
    },
  )
}

function reasoningEffortRefusalResponse(refused: ReasoningEffortRefusal) {
  return {
    error: {
      name: "ReasoningEffortUnavailable" as const,
      code: refused.code,
      message: refused.message,
      provider: refused.provider,
      model: refused.model,
      reasoningEffort: refused.reasoningEffort,
      supported: refused.supported ?? [],
    },
  }
}

const taskIdentity = (headers: Record<string, string | undefined>) => {
  const generation = authGenerationFromHeaders(headers)
  if (!generation) return undefined
  return { generation, account: requestAccount(headers) }
}

const QueryBoolean = z.union([
  z.preprocess((value) => (value === "true" ? true : value === "false" ? false : value), z.boolean()),
  z.enum(["true", "false"]),
])

function queryBoolean(value: z.infer<typeof QueryBoolean> | undefined) {
  if (value === undefined) return
  return value === true || value === "true"
}

export const SessionRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List sessions",
        description: "Get a list of all OpenCode sessions, sorted by most recently updated.",
        operationId: "session.list",
        responses: {
          200: {
            description: "List of sessions",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod.array()),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          directory: z.string().optional().meta({ description: "Filter sessions by directory" }),
          // TODO: in 2.0 remove `scope` and `directory` and default
          // to list all sessions for a project
          scope: z.enum(["project"]).optional().meta({ description: "List all sessions for the current project" }),
          path: z.string().optional().meta({ description: "Filter sessions by project-relative path" }),
          roots: QueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: z.coerce
            .number()
            .optional()
            .meta({ description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)" }),
          search: z.string().optional().meta({ description: "Filter sessions by title (case-insensitive)" }),
          limit: z.coerce.number().optional().meta({ description: "Maximum number of sessions to return" }),
          category: z.string().optional().meta({ description: "Filter sessions by category (dev/design/prototype/analysis/creative/planning)" }),
          archived: QueryBoolean.optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessions = await runRequest(
          "SessionRoutes.list",
          c,
          Session.Service.use((svc) =>
            svc.list({
              directory: query.scope === "project" ? undefined : query.directory,
              path: query.path,
              roots: queryBoolean(query.roots),
              start: query.start,
              search: query.search,
              limit: query.limit,
              category: query.category,
            }),
          ),
        )
        // Phase 8.4: DSH sessions join the same list, in the same shape, so the
        // product does not have to know which backend owns a session.
        if (!runtimeEnabled()) return c.json(sessions)
        return c.json(
          await mergeRuntimeSessions(sessions, {
            directory: query.scope === "project" ? undefined : query.directory,
            search: query.search,
            roots: queryBoolean(query.roots),
            limit: query.limit,
            ...(query.archived === undefined ? {} : { archived: queryBoolean(query.archived) }),
          }),
        )
      },
    )
    .get(
      "/status",
      describeRoute({
        summary: "Get session status",
        description: "Retrieve the current status of all sessions, including active, idle, and completed states.",
        operationId: "session.status",
        responses: {
          200: {
            description: "Get session status",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), SessionStatus.Info.zod)),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) =>
        jsonRequest("SessionRoutes.status", c, function* () {
          const svc = yield* SessionStatus.Service
          return Object.fromEntries(yield* svc.list())
        }),
    )
    .post(
      "/import",
      describeRoute({
        summary: "Import portable session",
        description: "Import a complete session tree, including messages, todos, uploads, and outputs.",
        operationId: "session.portableImport",
        responses: {
          200: {
            description: "Imported portable session",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    sessionID: SessionID.zod,
                    sessions: z.number(),
                    files: z.number(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", z.object({
        path: z.string().min(1),
        scope: z.enum(["project", "session"]).optional(),
        operationID: z.string().optional(),
      })),
      async (c) =>
        jsonRequest("SessionRoutes.portableImport", c, function* () {
          return yield* importPortableSession(
            c.req.valid("json").path,
            c.req.valid("json").scope,
            c.req.valid("json").operationID,
          )
        }),
    )
    .post(
      "/:sessionID/export",
      describeRoute({
        summary: "Export portable session",
        description: "Export a complete session tree, including messages, todos, uploads, and outputs.",
        operationId: "session.portableExport",
        responses: {
          200: {
            description: "Exported portable session",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    output: z.string(),
                    sessions: z.number(),
                    files: z.number(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("json", z.object({
        path: z.string().min(1),
        scope: z.literal("project").optional(),
        operationID: z.string().optional(),
      })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // P0-03: export a DSH session by projecting it into the portable bundle.
          const exported = await exportRuntimeSession(sessionID, body.path, body.operationID)
          if (exported) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(exported)
          }
        }
        return jsonRequest("SessionRoutes.portableExport", c, function* () {
          return yield* exportPortableSession({
            sessionID,
            output: body.path,
            scope: body.scope,
            operationID: body.operationID,
          })
        })
      },
    )
    .post(
      "/:sessionID/portable-share",
      describeRoute({
        summary: "Share portable session",
        description: "Export a complete session, upload its ZIP archive, and return a shareable web URL.",
        operationId: "session.portableShare",
        responses: {
          200: {
            description: "Shared portable session",
            content: {
              "application/json": {
                schema: resolver(z.object({ uniqueId: z.string(), url: z.string().url() })),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ scope: z.enum(["project"]).optional(), operationID: z.string().optional() })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          const shared = await shareRuntimeSession(
            sessionID,
            Object.fromEntries(c.req.raw.headers.entries()),
            query.operationID,
          ).catch((error: Error) => {
            throw new HTTPException(400, { res: Response.json({ message: error.message }, { status: 400 }) })
          })
          if (shared) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(shared)
          }
        }
        return jsonRequest("SessionRoutes.portableShare", c, function* () {
          return yield* sharePortableSession({
            sessionID,
            headers: Object.fromEntries(c.req.raw.headers.entries()),
            scope: query.scope,
            operationID: query.operationID,
          }).pipe(
            Effect.mapError((error) => new HTTPException(400, { res: Response.json({ message: error.message }, { status: 400 }) })),
          )
        })
      },
    )
    .get("/portable-progress/:operationID", validator("param", z.object({ operationID: z.string().min(1) })), (c) =>
      c.json(getPortableProgress(c.req.valid("param").operationID) ?? null),
    )
    .get(
      "/:sessionID/share-preview",
      describeRoute({
        summary: "Preview shared conversation",
        description: "Read bounded, paginated conversation text and file names without exporting files or loading tool output.",
        operationId: "session.sharePreview",
        responses: {
          200: { description: "Read-only share preview", content: { "application/json": { schema: resolver(zod(PreviewPage)) } } },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ limit: z.coerce.number().int().min(1).max(20).optional(), before: z.string().optional() })),
      async (c) => c.json(await runRequest("SessionRoutes.sharePreview", c, Effect.gen(function* () {
        const query = c.req.valid("query")
        if (query.before) {
          yield* Effect.try({ try: () => MessageV2.cursor.decode(query.before!), catch: () => new HTTPException(400, { res: Response.json({ message: "Invalid preview cursor" }, { status: 400 }) }) })
        }
        return yield* previewSession({ ...c.req.valid("param"), ...query })
      }))),
    )
    .get(
      "/:sessionID",
      describeRoute({
        summary: "Get session",
        description: "Retrieve detailed information about a specific OpenCode session.",
        tags: ["Session"],
        operationId: "session.get",
        responses: {
          200: {
            description: "Get session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.GetInput.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled()) {
          const info = await getRuntimeSessionInfo(sessionID)
          if (info) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(info)
          }
        }
        return jsonRequest("SessionRoutes.get", c, function* () {
          const session = yield* Session.Service
          return yield* session.get(sessionID)
        })
      },
    )
    .get(
      "/:sessionID/children",
      describeRoute({
        summary: "Get session children",
        tags: ["Session"],
        description: "Retrieve all child sessions that were forked from the specified parent session.",
        operationId: "session.children",
        responses: {
          200: {
            description: "List of children",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.ChildrenInput.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          const children = await listRuntimeChildren(sessionID)
          if (children) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(children)
          }
        }
        return jsonRequest("SessionRoutes.children", c, function* () {
          const session = yield* Session.Service
          return yield* session.children(sessionID)
        })
      },
    )
    .get(
      "/:sessionID/todo",
      describeRoute({
        summary: "Get session todos",
        description: "Retrieve the todo list associated with a specific session, showing tasks and action items.",
        operationId: "session.todo",
        responses: {
          200: {
            description: "Todo list",
            content: {
              "application/json": {
                schema: resolver(Todo.Info.zod.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          const todos = await getRuntimeSessionTodos(sessionID)
          if (todos) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(todos)
          }
        }
        return jsonRequest("SessionRoutes.todo", c, function* () {
          const todo = yield* Todo.Service
          return yield* todo.get(sessionID)
        })
      },
    )
    .post(
      "/",
      describeRoute({
        summary: "Create session",
        description: "Create a new OpenCode session for interacting with AI assistants and managing conversations.",
        operationId: "session.create",
        responses: {
          ...errors(400),
          200: {
            description: "Successfully created session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
        },
      }),
      validator("json", Session.CreateInput.zod),
      async (c) => {
        const body = c.req.valid("json") ?? {}
        if (runtimeEnabled()) {
          // Default runtime (phase 9): the session is created in DSH and mapped
          // to a product session id; no silent fallback to the in-tree loop.
          const created = await createRuntimeSession({
            directory: Instance.directory,
            title: body.title,
            agent: body.agent,
            workspace: c.req.query("workspace"),
            ...(body.studio_mode === undefined ? {} : { studio_mode: body.studio_mode }),
            ...(body.studio_creation_id === undefined ? {} : { studio_creation_id: body.studio_creation_id }),
          })
          c.header(RUNTIME_HEADER, "dsh")
          // 遗留 svc.create 经 SyncEvent 发布 session.created(SSE → 前端会话列表实时
          // 刷新);runtime 分支此前不发,新会话要 reload 才出现在侧栏。对齐遗留语义补发
          // bus 事件(通道与 event-bridge 一致);失败只影响列表自刷,不让创建请求报错。
          void Bus.publish(Session.Event.Created, { sessionID: created.id, info: created } as never).catch((error) =>
            log.warn("session.created publish failed", { sessionID: created.id, error: String(error) }),
          )
          return c.json(created)
        }
        return jsonRequest("SessionRoutes.create", c, function* () {
          const svc = yield* SessionShare.Service
          return yield* svc.create(body)
        })
      },
    )
    .delete(
      "/:sessionID",
      describeRoute({
        summary: "Delete session",
        description: "Delete a session and permanently remove all associated data, including messages and history.",
        operationId: "session.delete",
        responses: {
          200: {
            description: "Successfully deleted session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.RemoveInput.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // The log is deleted after stopping the workspace runtime, so no live
          // agent holds the files (sixth review P1-06).
          // 删除前先取 info:session.deleted 事件需要完整会话负载(前端按 info.id 从列表
          // 摘除),删除后再读就没了;与遗留 svc.remove 的发布语义对齐。
          const info = await getRuntimeSessionInfo(sessionID)
          if (info === undefined) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "NotFound", message: "session not found" } }, 404)
          }
          const deleted = await deleteRuntimeSession(sessionID)
          if (deleted === undefined) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "NotFound", message: "session not found" } }, 404)
          }
          c.header(RUNTIME_HEADER, "dsh")
          // M9-13: the turn could not be stopped, so nothing was deleted.
          if (deleted === false) {
            return c.json(
              { error: { name: "StopUnconfirmed", message: "the session's turn could not be stopped; it was not deleted" } },
              409,
            )
          }
          void Bus.publish(Session.Event.Deleted, { sessionID, info } as never).catch((error) =>
            log.warn("session.deleted publish failed", { sessionID, error: String(error) }),
          )
          return c.json(true)
        }
        return jsonRequest("SessionRoutes.delete", c, function* () {
          const svc = yield* Session.Service
          yield* svc.remove(sessionID)
          return true
        })
      },
    )
    .patch(
      "/:sessionID",
      describeRoute({
        summary: "Update session",
        description: "Update properties of an existing session, such as title or other metadata.",
        operationId: "session.update",
        responses: {
          200: {
            description: "Successfully updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator(
        "json",
        z.object({
          title: z.string().optional(),
          permission: Permission.Ruleset.zod.optional(),
          time: z
            .object({
              archived: z.number().optional(),
            })
            .optional(),
          sort_order: z.number().optional(),
          pinned: z.boolean().optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const updates = c.req.valid("json")
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // Title is native; pin/archive/sort are product-side metadata; a
          // permission ruleset has no equivalent and is rejected explicitly.
          if (updates.permission !== undefined) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(
              {
                error: {
                  name: "UnsupportedRuntimeOperation",
                  code: "runtime/unsupported",
                  operation: "session.update.permission",
                },
              },
              501,
            )
          }
          let info = await getRuntimeSessionInfo(sessionID)
          if (updates.title !== undefined) info = await renameRuntimeSession(sessionID, updates.title)
          if (updates.pinned !== undefined) info = await pinRuntimeSession(sessionID, updates.pinned)
          if (updates.time?.archived !== undefined) {
            info = await archiveRuntimeSession(sessionID, updates.time.archived)
          }
          if (updates.sort_order !== undefined) {
            info = await setRuntimeSessionSortOrder(sessionID, updates.sort_order)
          }
          if (!info) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "NotFound", message: "session not found" } }, 404)
          }
          c.header(RUNTIME_HEADER, "dsh")
          // 与遗留 svc 的 setTitle/setPinned/… 各自发布 session.updated 对齐:runtime 分支
          // 此前不发,重命名/置顶/归档后侧栏列表要 reload 才更新。合并为一次最终态发布。
          void Bus.publish(Session.Event.Updated, { sessionID, info } as never).catch((error) =>
            log.warn("session.updated publish failed", { sessionID, error: String(error) }),
          )
          return c.json(info)
        }
        return jsonRequest("SessionRoutes.update", c, function* () {
          const session = yield* Session.Service
          const current = yield* session.get(sessionID)

          if (updates.title !== undefined) {
            yield* session.setTitle({ sessionID, title: updates.title })
          }
          if (updates.permission !== undefined) {
            yield* session.setPermission({
              sessionID,
              permission: Permission.merge(current.permission ?? [], updates.permission),
            })
          }
          if (updates.time?.archived !== undefined) {
            yield* session.setArchived({ sessionID, time: updates.time.archived })
          }
          if (updates.sort_order !== undefined) {
            yield* session.setSortOrder({ sessionID, sortOrder: updates.sort_order })
          }
          if (updates.pinned !== undefined) {
            yield* session.setPinned({ sessionID, pinned: updates.pinned })
          }

          return yield* session.get(sessionID)
        })
      },
    )
    .post(
      "/reorder",
      describeRoute({
        summary: "Reorder sessions",
        description:
          "Batch-update session sort_order from an ordered list of session IDs (index becomes the new sort_order). Replaces N concurrent session.update calls on drag-reorder.",
        operationId: "session.reorder",
        responses: {
          200: {
            description: "Successfully reordered sessions",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z.object({
          ids: z.array(SessionID.zod),
        }),
      ),
      async (c) =>
        jsonRequest("SessionRoutes.reorder", c, function* () {
          const ids = c.req.valid("json").ids
          const svc = yield* Session.Service
          for (let i = 0; i < ids.length; i++) {
            if (runtimeEnabled() && isRuntimeSession(ids[i])) {
              yield* Effect.promise(() => setRuntimeSessionSortOrder(ids[i], i))
              continue
            }
            yield* svc.setSortOrder({ sessionID: ids[i], sortOrder: i })
          }
          return true
        }),
    )
    // TODO(v2): remove this dedicated route and rely on the normal `/init` command flow.
    .post(
      "/:sessionID/init",
      describeRoute({
        summary: "Initialize session",
        description:
          "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
        operationId: "session.init",
        responses: {
          200: {
            description: "200",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator(
        "json",
        z.object({
          modelID: ModelID.zod,
          providerID: ProviderID.zod,
          messageID: MessageID.zod,
        }),
      ),
      async (c) =>
        jsonRequest("SessionRoutes.init", c, function* () {
          const headers = Object.fromEntries(c.req.raw.headers.entries())
          configureModelsApiHeaders(headers)
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json")
          const svc = yield* SessionPrompt.Service
          yield* svc.command(
            {
              sessionID,
              messageID: body.messageID,
              model: body.providerID + "/" + body.modelID,
              command: Command.Default.INIT,
              arguments: "",
            },
            taskIdentity(headers),
          )
          return true
        }),
    )
    .post(
      "/:sessionID/fork",
      describeRoute({
        summary: "Fork session",
        description: "Create a new session by forking an existing session at a specific message point.",
        operationId: "session.fork",
        responses: {
          200: {
            description: "200",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(Session.ForkInput).omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json") as { messageID?: MessageID; before?: boolean; title?: string }
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // P0-03: native DSH fork; a message id is resolved to its event seq.
          const created = await forkRuntimeSession(sessionID, {
            ...(body.messageID === undefined ? {} : { messageID: String(body.messageID) }),
            ...(body.before === undefined ? {} : { before: body.before }),
          })
          if (created) {
            const info =
              body.title === undefined ? created : ((await renameRuntimeSession(created.id, body.title)) ?? created)
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(info)
          }
        }
        return jsonRequest("SessionRoutes.fork", c, function* () {
          const svc = yield* Session.Service
          return yield* svc.fork({ ...body, sessionID })
        })
      },
    )
    .post(
      "/:sessionID/abort",
      describeRoute({
        summary: "Abort session",
        description: "Abort an active session and stop any ongoing AI processing or command execution.",
        operationId: "session.abort",
        responses: {
          200: {
            description: "Aborted session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled()) {
          const handled = await abortRuntimeSession(sessionID)
          if (handled) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(true)
          }
        }
        return jsonRequest("SessionRoutes.abort", c, function* () {
          const svc = yield* SessionPrompt.Service
          const expected = abortGenerationFromHeaders(Object.fromEntries(c.req.raw.headers.entries()))
          return yield* svc.cancel(sessionID, expected)
        })
      },
    )
    .post(
      "/:sessionID/share",
      describeRoute({
        summary: "Share session",
        description: "Create a shareable link for a session, allowing others to view the conversation.",
        operationId: "session.share",
        responses: {
          200: {
            description: "Successfully shared session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) =>
        jsonRequest("SessionRoutes.share", c, function* () {
          const sessionID = c.req.valid("param").sessionID
          const share = yield* SessionShare.Service
          const session = yield* Session.Service
          yield* share.share(sessionID)
          return yield* session.get(sessionID)
        }),
    )
    .get(
      "/:sessionID/diff",
      describeRoute({
        summary: "Get message diff",
        description: "Get the file changes (diff) that resulted from a specific user message in the session.",
        operationId: "session.diff",
        responses: {
          200: {
            description: "Successfully retrieved diff",
            content: {
              "application/json": {
                schema: resolver(Snapshot.FileDiff.zod.array()),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("query", zodObject(SessionSummary.DiffInput).omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query") as Omit<SessionSummary.DiffInput, "sessionID">
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // M10-C-1: the files the session really changed, from DSH's
          // `workspace/changes` summaries and per-file comparisons. A session
          // whose composition mounts no `workspace-changes` still answers an
          // empty list rather than a 501.
          c.header(RUNTIME_HEADER, "dsh")
          return c.json((await getRuntimeSessionDiff(sessionID)) ?? [])
        }
        return jsonRequest("SessionRoutes.diff", c, function* () {
          const summary = yield* SessionSummary.Service
          return yield* summary.diff({
            sessionID,
            messageID: query.messageID,
          })
        })
      },
    )
    .delete(
      "/:sessionID/share",
      describeRoute({
        summary: "Unshare session",
        description: "Remove the shareable link for a session, making it private again.",
        operationId: "session.unshare",
        responses: {
          200: {
            description: "Successfully unshared session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) =>
        jsonRequest("SessionRoutes.unshare", c, function* () {
          const sessionID = c.req.valid("param").sessionID
          const share = yield* SessionShare.Service
          const session = yield* Session.Service
          yield* share.unshare(sessionID)
          return yield* session.get(sessionID)
        }),
    )
    .post(
      "/:sessionID/summarize",
      describeRoute({
        summary: "Summarize session",
        description: "Generate a concise summary of the session using AI compaction to preserve key information.",
        operationId: "session.summarize",
        responses: {
          200: {
            description: "Summarized session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator(
        "json",
        z.object({
          providerID: ProviderID.zod,
          modelID: ModelID.zod,
          auto: z.boolean().optional().default(false),
          candidates: z.array(z.string()).optional(),
          autoCandidates: z.array(z.string()).optional(),
          variant: z.string().optional(),
        }),
      ),
      async (c) =>
        jsonRequest("SessionRoutes.summarize", c, function* () {
          const headers = Object.fromEntries(c.req.raw.headers.entries())
          configureModelsApiHeaders(headers)
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json")
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const compact = yield* SessionCompaction.Service
          const prompt = yield* SessionPrompt.Service
          const agent = yield* Agent.Service

          yield* revert.cleanup(yield* session.get(sessionID))
          const msgs = yield* session.messages({ sessionID })
          const defaultAgent = yield* agent.defaultAgent()
          let currentAgent = defaultAgent
          for (let i = msgs.length - 1; i >= 0; i--) {
            const info = msgs[i].info
            if (info.role === "user") {
              currentAgent = info.agent || defaultAgent
              break
            }
          }

          const requested = { providerID: body.providerID, modelID: body.modelID }
          const history = ModelRouting.isAuto(requested)
            ? msgs.findLast((message) => {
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
            ? (body.autoCandidates ?? body.candidates ?? historyCandidates)
            : undefined
          if (ModelRouting.isAuto(requested)) {
            yield* ModelRouting.requireCandidates(candidates).pipe(Effect.orDie)
          }

          yield* compact.create({
            sessionID,
            agent: currentAgent,
            model: {
              ...requested,
              ...(candidates !== undefined ? { candidates: [...candidates] } : {}),
              ...(body.variant !== undefined ? { variant: body.variant } : {}),
            },
            auto: body.auto,
          })
          yield* prompt.loop({ sessionID }, taskIdentity(headers))
          return true
        }),
    )
    .get(
      "/:sessionID/message",
      describeRoute({
        summary: "Get session messages",
        description: "Retrieve all messages in a session, including user prompts and AI responses.",
        operationId: "session.messages",
        responses: {
          200: {
            description: "List of messages",
            content: {
              "application/json": {
                schema: resolver(MessageV2.WithParts.zod.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator(
        "query",
        z
          .object({
            limit: z.coerce
              .number()
              .int()
              .min(0)
              .optional()
              .meta({ description: "Maximum number of messages to return" }),
            before: z
              .string()
              .optional()
              .meta({ description: "Opaque cursor for loading older messages" })
              .refine(
                (value) => {
                  if (!value) return true
                  try {
                    MessageV2.cursor.decode(value)
                    return true
                  } catch {
                    return false
                  }
                },
                { message: "Invalid cursor" },
              ),
          })
          .refine((value) => !value.before || value.limit !== undefined, {
            message: "before requires limit",
            path: ["before"],
          }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled()) {
          // Phase 8.4 / R-46: a DSH session's history is projected from its
          // event log, paged with the same cursor semantics, and isolated the
          // same way stored rows are.
          const paged = await readRuntimeMessages(sessionID, { limit: query.limit, before: query.before })
          if (paged) {
            if ("cursor" in paged && paged.cursor) {
              const url = new URL(c.req.url)
              url.searchParams.set("limit", String(query.limit))
              url.searchParams.set("before", paged.cursor)
              c.header("Link", `<${url.toString()}>; rel="next"`)
              c.header("X-Next-Cursor", paged.cursor)
            }
            const inspected = inspectMessages(paged.items)
            for (const [name, value] of Object.entries(invalidMessagesHeaders(inspected.invalid))) {
              c.header(name, value)
            }
            return c.json(inspected.valid)
          }
        }
        if (query.limit === undefined || query.limit === 0) {
          const messages = await runRequest(
            "SessionRoutes.messages",
            c,
            Effect.gen(function* () {
              const session = yield* Session.Service
              yield* session.get(sessionID)
              return yield* session.messages({ sessionID })
            }),
          )
          // Isolate rows that no longer match the schema so one bad historical
          // message cannot break the page (parity with the Effect backend).
          const inspected = inspectMessages(messages)
          for (const [name, value] of Object.entries(invalidMessagesHeaders(inspected.invalid))) {
            c.header(name, value)
          }
          return c.json(inspected.valid)
        }

        const page = await MessageV2.page({
          sessionID,
          limit: query.limit,
          before: query.before,
        })
        const inspected = inspectMessages(page.items)
        if (page.cursor) {
          const url = new URL(c.req.url)
          url.searchParams.set("limit", query.limit.toString())
          url.searchParams.set("before", page.cursor)
          // `Access-Control-Expose-Headers` comes from the router CORS config
          // so both HTTP stacks expose the same header set.
          c.header("Link", `<${url.toString()}>; rel="next"`)
          c.header("X-Next-Cursor", page.cursor)
        }
        for (const [name, value] of Object.entries(invalidMessagesHeaders(inspected.invalid))) {
          c.header(name, value)
        }
        return c.json(inspected.valid)
      },
    )
    .get(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Get message",
        description: "Retrieve a specific message from a session by its message ID.",
        operationId: "session.message",
        responses: {
          200: {
            description: "Message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Info.zod,
                    parts: MessageV2.Part.zod.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
          messageID: MessageID.zod,
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        // DSH sessions are projected from the runtime event log, not the
        // product message table; a single read must see the same rows the list
        // returns (ninth review P1-24).
        if (runtimeEnabled() && isRuntimeSession(params.sessionID)) {
          const row = await getRuntimeMessage(params.sessionID, params.messageID)
          if (!row) return c.json({ error: { message: "message not found" } }, 404)
          c.header(RUNTIME_HEADER, "dsh")
          return c.json(row)
        }
        const message = await MessageV2.get({
          sessionID: params.sessionID,
          messageID: params.messageID,
        })
        // A single read keeps the stored row verbatim and only reports that it
        // failed validation (parity with the Effect backend).
        const inspected = inspectMessages([message])
        for (const [name, value] of Object.entries(invalidMessagesHeaders(inspected.invalid))) {
          c.header(name, value)
        }
        return c.json(message)
      },
    )
    .delete(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Delete message",
        description:
          "Permanently delete a specific message (and all of its parts) from a session. This does not revert any file changes that may have been made while processing the message.",
        operationId: "session.deleteMessage",
        responses: {
          200: {
            description: "Successfully deleted message",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
          messageID: MessageID.zod,
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        if (runtimeEnabled() && isRuntimeSession(params.sessionID)) {
          // P0-03: append-only DSH history → display-only overlay.
          deleteRuntimeMessage(params.sessionID, String(params.messageID))
          c.header(RUNTIME_HEADER, "dsh")
          return c.json(true)
        }
        return jsonRequest("SessionRoutes.deleteMessage", c, function* () {
          const state = yield* SessionRunState.Service
          const session = yield* Session.Service
          yield* state.assertNotBusy(params.sessionID)
          yield* session.removeMessage({
            sessionID: params.sessionID,
            messageID: params.messageID,
          })
          return true
        })
      },
    )
    .delete(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Delete a part from a message",
        operationId: "part.delete",
        responses: {
          200: {
            description: "Successfully deleted part",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
          messageID: MessageID.zod,
          partID: PartID.zod,
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        if (runtimeEnabled() && isRuntimeSession(params.sessionID)) {
          deleteRuntimePart(params.sessionID, String(params.messageID), String(params.partID))
          c.header(RUNTIME_HEADER, "dsh")
          return c.json(true)
        }
        return jsonRequest("SessionRoutes.deletePart", c, function* () {
          const svc = yield* Session.Service
          yield* svc.removePart({
            sessionID: params.sessionID,
            messageID: params.messageID,
            partID: params.partID,
          })
          return true
        })
      },
    )
    .patch(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Update a part in a message",
        operationId: "part.update",
        responses: {
          200: {
            description: "Successfully updated part",
            content: {
              "application/json": {
                schema: resolver(MessageV2.Part.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
          messageID: MessageID.zod,
          partID: PartID.zod,
        }),
      ),
      validator("json", MessageV2.Part.zod),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        if (body.id !== params.partID || body.messageID !== params.messageID || body.sessionID !== params.sessionID) {
          throw new Error(
            `Part mismatch: body.id='${body.id}' vs partID='${params.partID}', body.messageID='${body.messageID}' vs messageID='${params.messageID}', body.sessionID='${body.sessionID}' vs sessionID='${params.sessionID}'`,
          )
        }
        if (runtimeEnabled() && isRuntimeSession(params.sessionID)) {
          if ((body.type !== "text" && body.type !== "reasoning") || typeof (body as { text?: string }).text !== "string") {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "UnsupportedRuntimeOperation", code: "runtime/unsupported", operation: "session.updateMessagePart" } }, 501)
          }
          editRuntimePart(params.sessionID, String(params.messageID), String(params.partID), (body as { text: string }).text)
          c.header(RUNTIME_HEADER, "dsh")
          return c.json(body)
        }
        return jsonRequest("SessionRoutes.updatePart", c, function* () {
          const svc = yield* Session.Service
          return yield* svc.updatePart(body)
        })
      },
    )
    .get(
      "/:sessionID/receipt",
      describeRoute({
        summary: "Submission receipt status",
        description: "State of one idempotent prompt submission: queued, unknown, retry or missing.",
        operationId: "session.receipt",
        responses: { 200: { description: "Receipt status" }, ...errors(400, 404) },
      }),
      validator("param", z.object({ sessionID: SessionID.zod })),
      validator("query", z.object({ key: z.string().optional(), messageID: z.string().optional() })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const query = c.req.valid("query")
        const key = submitKeyFrom(undefined, query.messageID) ?? query.key
        if (!key || !runtimeEnabled() || !isRuntimeSession(sessionID)) return c.json({ status: "missing" as const })
        return c.json(await getRuntimeReceiptStatus(sessionID, key))
      },
    )
    .post(
      "/:sessionID/message",
      describeRoute({
        summary: "Send message",
        description: "Create and send a new message to a session, streaming the AI response.",
        operationId: "session.prompt",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Assistant.zod,
                    parts: MessageV2.Part.zod.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(SessionPrompt.PromptInput).omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // P0-04: unsupported prompt parameters are reported explicitly; the
          // model/reasoning selection is applied through the control plane.
          // User decision (D-066 #5): unsupported prompt parameters are ignored
          // (not rejected) so existing callers keep working; the drop is logged.
          const ignored = unsupportedPromptFields(body as Record<string, unknown>)
          if (ignored.length > 0) log.warn("runtime.unsupported_prompt_field", { sessionID, fields: ignored })
          const refused = await applyRuntimeModelSelection(sessionID, body)
          if (refused) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(reasoningEffortRefusalResponse(refused), 400)
          }
          const key = submitKeyFrom(c.req.header("x-opencode-idempotency-key"), (body as { messageID?: unknown }).messageID)
          const picked = (body as { model?: { providerID?: string; modelID?: string } }).model
          const route =
            picked?.providerID === undefined || picked.modelID === undefined
              ? undefined
              : { provider: picked.providerID, model: picked.modelID }
          const message = await promptRuntimeSession(sessionID, body.parts as never, {
            ...(key === undefined ? {} : { idempotencyKey: key }),
            ...(route === undefined ? {} : { route }),
          }).catch((error: { code?: string }) => {
            if (error.code === "idempotency/conflict") return "conflict" as const
            if (error.code === "idempotency/pending") return "pending" as const
            throw error
          })
          if (message === "conflict") {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "IdempotencyConflict", code: "idempotency/conflict" } }, 409)
          }
          if (message === "pending") {
            // Not an error of the server: the earlier submission may already be queued.
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(
              {
                error: {
                  name: "IdempotencyPending",
                  code: "idempotency/pending",
                  message: "the submission may already be queued; poll the session receipt before retrying",
                },
              },
              409,
            )
          }
          if (message) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(message)
          }
        }
        c.status(200)
        c.header("Content-Type", "application/json")
        return stream(c, async (stream) => {
          const headers = Object.fromEntries(c.req.raw.headers.entries())
          configureModelsApiHeaders(headers)
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json")
          const msg = await runRequest(
            "SessionRoutes.prompt",
            c,
            Effect.gen(function* () {
              const svc = yield* SessionPrompt.Service
              return yield* svc.prompt(
                { ...body, sessionID } as unknown as SessionPrompt.PromptInput,
                taskIdentity(headers),
              )
            }),
          )
          void stream.write(JSON.stringify(msg))
        })
      },
    )
    .post(
      "/:sessionID/prompt_async",
      describeRoute({
        summary: "Send async message",
        description:
          "Create and send a new message to a session asynchronously, starting the session if needed and returning immediately.",
        operationId: "session.prompt_async",
        responses: {
          204: {
            description: "Prompt accepted",
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(SessionPrompt.PromptInput).omit({ sessionID: true })),
      async (c) => {
        const headers = Object.fromEntries(c.req.raw.headers.entries())
        configureModelsApiHeaders(headers)
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          // P0-04: same parameter rules as the synchronous prompt.
          const ignored = unsupportedPromptFields(body as Record<string, unknown>)
          if (ignored.length > 0) log.warn("runtime.unsupported_prompt_field", { sessionID, fields: ignored })
          const refused = await applyRuntimeModelSelection(sessionID, body)
          if (refused) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(reasoningEffortRefusalResponse(refused), 400)
          }
          // P0-05: a DSH session never falls back to the in-tree loop. A failed
          // enqueue surfaces as an error instead of a fake 204; a retried request
          // with the same idempotency key reuses the first receipt.
          const key = submitKeyFrom(c.req.header("x-opencode-idempotency-key"), (body as { messageID?: unknown }).messageID)
          const accepted = await submitRuntimePromptAsync(
            sessionID,
            body.parts as never,
            key === undefined ? {} : { idempotencyKey: key },
          ).catch((error: { code?: string }) => {
            if (error.code === "idempotency/conflict") return "conflict" as const
            if (error.code === "idempotency/pending") return "pending" as const
            throw error
          })
          if (accepted === "conflict") {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json({ error: { name: "IdempotencyConflict", code: "idempotency/conflict" } }, 409)
          }
          if (accepted === "pending") {
            // Not an error of the server: the earlier submission may already be queued.
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(
              {
                error: {
                  name: "IdempotencyPending",
                  code: "idempotency/pending",
                  message: "the submission may already be queued; poll the session receipt before retrying",
                },
              },
              409,
            )
          }
          c.header(RUNTIME_HEADER, "dsh")
          return c.body(null, 204)
        }
        void runRequest(
          "SessionRoutes.prompt_async",
          c,
          Effect.gen(function* () {
            const svc = yield* SessionPrompt.Service
            return yield* svc.prompt(
              { ...body, sessionID } as unknown as SessionPrompt.PromptInput,
              taskIdentity(headers),
            )
          }),
        ).catch((err) => {
          log.error("prompt_async failed", { sessionID, error: err })
          void Bus.publish(Session.Event.Error, {
            sessionID,
            error: new NamedError.Unknown({ message: err instanceof Error ? err.message : String(err) }).toObject(),
          })
        })

        return c.body(null, 204)
      },
    )
    .post(
      "/:sessionID/continue",
      describeRoute({
        summary: "Continue interrupted generation",
        description: "Resume the last unfinished assistant turn without creating a new user message.",
        operationId: "session.continue",
        responses: {
          200: {
            description: "Continued message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Info.zod,
                    parts: MessageV2.Part.zod.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) => {
        const headers = Object.fromEntries(c.req.raw.headers.entries())
        configureModelsApiHeaders(headers)
        const sessionID = c.req.valid("param").sessionID
        const result = await runRequest(
          "SessionRoutes.continue",
          c,
          Effect.gen(function* () {
            if (runtimeEnabled() && isRuntimeSession(sessionID)) {
              const message = yield* Effect.promise(() => continueRuntimeSession(sessionID))
              if (!message) {
                return yield* Effect.fail(
                  new HTTPException(400, {
                    res: Response.json({ message: "Session has no messages" }, { status: 400 }),
                  }),
                )
              }
              c.header(RUNTIME_HEADER, "dsh")
              return message
            }
            const session = yield* Session.Service
            yield* session.get(sessionID)
            const runState = yield* SessionRunState.Service
            const owner = yield* runState.taskOwner(sessionID)
            const account = requestAccount(headers)
            if (owner?.account && owner.account !== account)
              return yield* Effect.fail(
                new HTTPException(403, { res: Response.json({ message: "Session belongs to another account" }, { status: 403 }) }),
              )
            const messages = yield* session.messages({ sessionID })
            const last = messages.at(-1)
            if (!last) {
              return yield* Effect.fail(
                new HTTPException(400, {
                  res: Response.json({ message: "Session has no messages" }, { status: 400 }),
                }),
              )
            }
            if (!SessionContinue.resumable(messages)) return last
            const prompt = yield* SessionPrompt.Service
            const interaction = headers["x-octo-interaction"] === "manual" ? "manual" : undefined
            // prompt.continue 在错误中断时按 Agent 注入恢复指令。
            return yield* prompt.continue({ sessionID }, taskIdentity(headers), interaction)
          }),
        )
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/command",
      describeRoute({
        summary: "Send command",
        description: "Send a new command to a session for execution by the AI assistant.",
        operationId: "session.command",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Assistant.zod,
                    parts: MessageV2.Part.zod.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(SessionPrompt.CommandInput).omit({ sessionID: true })),
      async (c) =>
        jsonRequest("SessionRoutes.command", c, function* () {
          const headers = Object.fromEntries(c.req.raw.headers.entries())
          configureModelsApiHeaders(headers)
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json") as Omit<SessionPrompt.CommandInput, "sessionID">
          // DSH sessions have no slash-command table: `/goal` expands to its
          // prompt and anything else goes through the runtime query. Falling
          // through to the in-tree service would look up the product database
          // and 404 (ninth review P1-23).
          if (runtimeEnabled() && isRuntimeSession(sessionID)) {
            // M14 T2: carry the selected model/effort and composer attachments
            // through the DSH command boundary instead of dropping them.
            const selected = body.model
              ? (() => {
                  const [providerID, ...rest] = body.model.split("/")
                  return { providerID, modelID: rest.join("/") }
                })()
              : undefined
            if (selected !== undefined || body.variant !== undefined) {
              yield* Effect.promise(() =>
                selectRuntimeModel(sessionID, {
                  ...(selected === undefined ? {} : { model: selected }),
                  ...(body.variant === undefined ? {} : { variant: body.variant }),
                }),
              )
            }
            const parts = body.parts ?? []
            // M13: the native path runs `/goal` in DSH's command plane before
            // any legacy template expansion. Legacy-engine sessions keep the
            // durable-plan prompt.
            const engine = engineForSession(sessionID)
            if (body.command === Command.Default.GOAL && engine === "native") {
              const line = `/goal${body.arguments ? ` ${body.arguments}` : ""}`
              const execution = yield* Effect.promise(() =>
                commandRuntimeNative(sessionID, line, parts).catch((error: { code?: string }) => {
                  if (error.code === "command/unavailable") return undefined
                  throw error
                }),
              )
              if (!execution || execution.execution === null) {
                c.header(RUNTIME_HEADER, "dsh")
                return c.json(
                  {
                    error: {
                      name: "CommandUnavailable",
                      code: "runtime/command-unavailable",
                      message: "the DSH command registry did not accept /goal",
                    },
                  },
                  400,
                )
              }
              const message = nativeCommandMessage(sessionID, execution.execution)
              c.header(RUNTIME_HEADER, "dsh")
              return c.json(message)
            }
            if (body.command === Command.Default.GOAL && engine !== "native") {
              const commands = yield* Command.Service
              const cmd = yield* commands.get(Command.Default.GOAL)
              const template = cmd?.template
              const resolved = typeof template === "string" ? template : template ? yield* Effect.promise(() => template) : ""
              const text = resolved.replaceAll("$ARGUMENTS", body.arguments ?? "")
              const promptParts = parts.filter(
                (part) => !("metadata" in part && part.metadata?.context === true),
              )
              const message = yield* Effect.promise(() =>
                runWithRuntimeCommandContext(sessionID, parts, () =>
                  promptRuntimeSession(sessionID, [{ type: "text", text }, ...promptParts] as never),
                ),
              )
              if (message) {
                c.header(RUNTIME_HEADER, "dsh")
                return c.json(message)
              }
            }
            const result = yield* Effect.promise(() =>
              commandRuntimeSession(sessionID, body.command, body.arguments, parts),
            )
            if (result === undefined) {
              c.header(RUNTIME_HEADER, "dsh")
              return c.json(
                {
                  error: {
                    name: "UnsupportedRuntimeOperation",
                    code: "runtime/unsupported",
                    operation: "session.command",
                    supported: RUNTIME_SUPPORTED_OPERATIONS,
                  },
                },
                501,
              )
            }
            if (
              ["plan", "compact", "summarize", "feedback"].includes(body.command) &&
              (result as { kind?: string }).kind !== "command"
            ) {
              c.header(RUNTIME_HEADER, "dsh")
              return c.json(
                {
                  error: {
                    name: "CommandUnavailable",
                    code: "runtime/command-unavailable",
                    message: `the DSH command registry did not accept /${body.command}`,
                  },
                },
                400,
              )
            }
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(result)
          }
          const svc = yield* SessionPrompt.Service
          return yield* svc.command({ ...body, sessionID }, taskIdentity(headers))
        }),
    )
    .post(
      "/:sessionID/shell",
      describeRoute({
        summary: "Run shell command",
        description: "Execute a shell command within the session context and return the AI's response.",
        operationId: "session.shell",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(MessageV2.WithParts.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(SessionPrompt.ShellInput).omit({ sessionID: true })),
      async (c) =>
        jsonRequest("SessionRoutes.shell", c, function* () {
          const headers = Object.fromEntries(c.req.raw.headers.entries())
          configureModelsApiHeaders(headers)
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json") as Omit<SessionPrompt.ShellInput, "sessionID">
          const svc = yield* SessionPrompt.Service
          return yield* svc.shell({ ...body, sessionID }, taskIdentity(headers))
        }),
    )
    .post(
      "/:sessionID/revert",
      describeRoute({
        summary: "Revert message",
        description: "Revert a specific message in a session, undoing its effects and restoring the previous state.",
        operationId: "session.revert",
        responses: {
          200: {
            description: "Updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      validator("json", zodObject(SessionRevert.RevertInput).omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json") as Omit<SessionRevert.RevertInput, "sessionID">
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          const info = await revertRuntimeSession(sessionID, String(body.messageID), body.partID)
          if (info) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(info)
          }
        }
        log.info("revert", body)
        return jsonRequest("SessionRoutes.revert", c, function* () {
          const svc = yield* SessionRevert.Service
          return yield* svc.revert({ sessionID, ...body })
        })
      },
    )
    .post(
      "/:sessionID/unrevert",
      describeRoute({
        summary: "Restore reverted messages",
        description: "Restore all previously reverted messages in a session.",
        operationId: "session.unrevert",
        responses: {
          200: {
            description: "Updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info.zod),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        if (runtimeEnabled() && isRuntimeSession(sessionID)) {
          const info = await unrevertRuntimeSession(sessionID)
          if (info) {
            c.header(RUNTIME_HEADER, "dsh")
            return c.json(info)
          }
        }
        return jsonRequest("SessionRoutes.unrevert", c, function* () {
          const svc = yield* SessionRevert.Service
          return yield* svc.unrevert({ sessionID })
        })
      },
    )
    .post(
      "/:sessionID/permissions/:permissionID",
      describeRoute({
        summary: "Respond to permission",
        deprecated: true,
        description: "Approve or deny a permission request from the AI assistant.",
        operationId: "permission.respond",
        responses: {
          200: {
            description: "Permission processed successfully",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionID.zod,
          permissionID: PermissionID.zod,
        }),
      ),
      validator("json", z.object({ response: Permission.Reply.zod })),
      async (c) =>
        jsonRequest("SessionRoutes.permissionRespond", c, function* () {
          const params = c.req.valid("param")
          const svc = yield* Permission.Service
          const found = yield* svc.reply({
            requestID: params.permissionID,
            reply: c.req.valid("json").response,
          })
          if (!found)
            return yield* Effect.fail(
              new HTTPException(404, { message: `Permission request not found: ${params.permissionID}` }),
            )
          return true
        }),
    ),
)
