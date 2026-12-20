import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { HttpServerResponse } from "effect/unstable/http"
import { SidebarDraft as SidebarDraftService } from "@/sidebar/draft"
import { SidebarError } from "@/sidebar/error"
import { SidebarSubmission as SidebarSubmissionService } from "@/sidebar/submission"
import { SidebarGroup as SidebarGroupService } from "@/sidebar/group"
import { SidebarProjectIndex } from "@/sidebar/project"
import { SidebarMigrationService } from "@/sidebar/migration-service"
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
          q: ctx.query.q,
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
          includeArchived: ctx.query.includeArchived,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        })
      }),
    )
    .handle("activity", (ctx) => async(() => SidebarQuery.activity({ scope: ctx.query.scope })))
    .handle("conflicts", () => sync(() => SidebarQuery.conflicts()))
    .handle("probe", (ctx) => async(() => SidebarProjectIndex.probe(ctx.params.id)))
    .handle("migrationImportLegacy", (ctx) =>
      async(() => SidebarProjectIndex.importLegacyProjectOrder(ctx.payload)),
    )
    .handle("migrationRetry", () =>
      async(async () => {
        await SidebarMigrationService.start()
        return SidebarQuery.migrationStatus()
      }),
    )
    .handle("associateProject", (ctx) => async(() => SidebarProjectIndex.associate(ctx.payload)))
    .handle("updateProject", (ctx) => sync(() => SidebarProjectIndex.update(ctx.params.id, ctx.payload)))
    .handle("reorderProjects", (ctx) =>
      sync(() => ({
        zone: ctx.payload.zone,
        ids: SidebarProjectIndex.reorder(ctx.payload.zone, ctx.payload.ids),
      })),
    )
    .handle("removeProject", (ctx) =>
      async(async () => {
        if (await SidebarQuery.projectHasActiveTasks(ctx.params.id)) {
          throw new SidebarError("PROJECT_BUSY", "Project has running or pending tasks")
        }
        return SidebarProjectIndex.remove(ctx.params.id)
      }),
    )
    .handle("relocateProject", (ctx) => async(() => SidebarProjectIndex.relocate(ctx.params.id, ctx.payload)))
    .handle("restoreProject", (ctx) => sync(() => SidebarProjectIndex.restore(ctx.params.id)))
    .handle("drafts", (ctx) =>
      sync(() =>
        SidebarDraftService.list({
          scope: ctx.query.scope,
          projectId: ctx.query.projectId,
          groupId: ctx.query.groupId,
          sessionId: ctx.query.sessionId,
          includeEmpty: ctx.query.includeEmpty,
          cursor: ctx.query.cursor,
          limit: ctx.query.limit,
        }),
      ),
    )
    .handle("importDraft", (ctx) => sync(() => SidebarDraftService.importLegacy(ctx.payload)))
    .handle("draft", (ctx) =>
      sync(() => {
        const draft = SidebarDraftService.get(ctx.params.id)
        if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
        return draft
      }),
    )
    .handle("saveDraft", (ctx) => sync(() => SidebarDraftService.save({ id: ctx.params.id, ...ctx.payload })))
    .handle("consumeDraft", (ctx) => sync(() => ({ draft: SidebarDraftService.consume(ctx.params.id, ctx.payload) })))
    .handle("addDraftAttachment", (ctx) =>
      async(() => SidebarDraftService.addAttachment(ctx.params.id, ctx.payload)),
    )
    .handle("removeDraftAttachment", (ctx) =>
      async(() => SidebarDraftService.removeAttachment(ctx.params.id, ctx.params.attachmentId)),
    )
    .handle("submission", (ctx) =>
      sync(() => {
        const submission = SidebarSubmissionService.get(ctx.params.id)
        if (!submission) throw new SidebarError("SUBMISSION_NOT_FOUND", "Submission not found")
        return submission
      }),
    )
    .handle("abandonSubmission", (ctx) => sync(() => SidebarSubmissionService.abandon(ctx.params.id)))
    .handle("deleteDraft", (ctx) => sync(() => SidebarDraftService.remove(ctx.params.id)))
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
    )
    .handle("sessionUpdate", (ctx) =>
      async(() =>
        SidebarQuery.updateSession({
          sessionId: ctx.params.sessionId,
          ...ctx.payload,
        }),
      ),
    )
    .handle("sessionReorder", (ctx) =>
      async(async () => ({ sessionIds: await SidebarQuery.reorderSessions(ctx.payload) })),
    ),
)
