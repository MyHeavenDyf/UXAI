import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerResponse } from "effect/unstable/http"
import { SidebarError } from "@/sidebar/error"
import { SidebarGroup as SidebarGroupService } from "@/sidebar/group"
import { SidebarProjectIndex } from "@/sidebar/project"
import { SidebarQuery } from "@/sidebar/query"
import { RootHttpApi } from "../api"

function failure(error: unknown) {
  if (!(error instanceof SidebarError)) return Effect.die(error)
  return Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      { name: "SidebarError", data: { code: error.code, message: error.message } },
      { status: error.status },
    ),
  )
}

function sync<A>(fn: () => A) {
  return Effect.try({ try: fn, catch: (error) => error }).pipe(
    Effect.catch((error) => failure(error)),
  )
}

function async<A>(fn: () => Promise<A>) {
  return Effect.tryPromise({ try: fn, catch: (error) => error }).pipe(
    Effect.catch((error) => failure(error)),
  )
}

export const sidebarGlobalHandlers = HttpApiBuilder.group(RootHttpApi, "global.sidebar", (handlers) =>
  handlers
    .handle("removed", () => sync(() => SidebarQuery.removedProjects()))
    .handle("summary", (ctx) =>
      async(() =>
        SidebarQuery.projectSummary({
          projectId: ctx.params.projectId,
          scope: ctx.query.scope,
          limit: ctx.query.limit,
        }),
      ),
    )
    .handle("groups", (ctx) =>
      sync(() =>
        SidebarQuery.projectGroups({
          projectId: ctx.params.projectId,
          scope: ctx.query.scope,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        }),
      ),
    )
    .handle("projectSessions", (ctx) =>
      sync(() =>
        SidebarQuery.projectSessions({
          projectId: ctx.params.projectId,
          scope: ctx.query.scope,
          section: ctx.query.section,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        }),
      ),
    )
    .handle("groupSessions", (ctx) =>
      sync(() =>
        SidebarQuery.groupSessions({
          groupId: ctx.params.groupId,
          scope: ctx.query.scope,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        }),
      ),
    )
    .handle("locate", (ctx) =>
      sync(() =>
        SidebarQuery.sessionLocation({
          sessionId: ctx.params.sessionId,
          scope: ctx.query.scope,
        }),
      ),
    )
    .handle("search", (ctx) =>
      sync(() => {
        const type = ctx.query.type
        if (type !== "project" && type !== "group" && type !== "session") {
          throw new SidebarError("SEARCH_TYPE_INVALID", "Invalid search type")
        }
        return SidebarQuery.search({
          scope: ctx.query.scope,
          q: ctx.query.q,
          type,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        })
      }),
    )
    .handle("activity", (ctx) => async(() => SidebarQuery.activity({ scope: ctx.query.scope })))
    .handle("conflicts", () => sync(() => SidebarQuery.conflicts()))
    .handle("probe", (ctx) => async(() => SidebarProjectIndex.probe(ctx.params.id)))
    .handle("createGroup", (ctx) => sync(() => SidebarGroupService.create(ctx.payload)))
    .handle("renameGroup", (ctx) =>
      sync(() => SidebarGroupService.rename({ id: ctx.params.id, ...ctx.payload })),
    )
    .handle("reorderGroups", (ctx) =>
      sync(() => ({ ids: SidebarGroupService.reorder(ctx.payload) })),
    )
    .handle("dissolveGroup", (ctx) =>
      sync(() => SidebarGroupService.dissolve({ id: ctx.params.id, ...ctx.payload })),
    )
    .handle("reorderGroupSessions", (ctx) =>
      sync(() => ({
        sessionIds: SidebarGroupService.reorderSessions({ groupId: ctx.params.id, ...ctx.payload }),
      })),
    )
    .handle("sessionGroup", (ctx) =>
      sync(() =>
        SidebarGroupService.mapSession({
          sessionId: ctx.params.sessionId,
          ...ctx.payload,
        }),
      ),
    ),
)
