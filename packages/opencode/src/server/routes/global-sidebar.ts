import type { Schema } from "effect"
import { Hono, type Context } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { SidebarDraft as SidebarDraftService } from "@/sidebar/draft"
import { SidebarError } from "@/sidebar/error"
import { SidebarSubmission as SidebarSubmissionService } from "@/sidebar/submission"
import { SidebarGroup as SidebarGroupService } from "@/sidebar/group"
import { SidebarProjectIndex } from "@/sidebar/project"
import { SidebarMigrationService } from "@/sidebar/migration-service"
import { SidebarQuery } from "@/sidebar/query"
import { SidebarSchema } from "@/sidebar/schema"
import { zod as effectZod } from "@/util/effect-zod"

const ok = <S extends Schema.Top>(schema: S, description: string) => ({
  description,
  content: { "application/json": { schema: resolver(effectZod(schema)) } },
})

const failed = (description: string) => ok(SidebarSchema.SidebarErrorBody, description)
const failures = {
  400: failed("Invalid sidebar request"),
  404: failed("Sidebar target not found"),
  409: failed("Sidebar conflict"),
  503: failed("Sidebar metadata unavailable"),
}

function errorResponse(c: Context, error: unknown) {
  if (!(error instanceof SidebarError)) throw error
  return c.json(
    { name: "SidebarError", data: { code: error.code, message: error.message } },
    error.status as ContentfulStatusCode,
  )
}

function read(c: Context, fn: () => unknown) {
  try {
    return c.json(fn())
  } catch (error) {
    return errorResponse(c, error)
  }
}

async function readAsync(c: Context, fn: () => Promise<unknown>) {
  try {
    return c.json(await fn())
  } catch (error) {
    return errorResponse(c, error)
  }
}

async function body<S extends Schema.Top>(c: Context, schema: S) {
  const raw = await c.req.json().catch(() => {
    throw new SidebarError("INVALID_BODY", "Invalid JSON body")
  })
  const parsed = effectZod(schema).safeParse(raw)
  if (!parsed.success) throw new SidebarError("INVALID_BODY", "Invalid request body")
  return parsed.data
}

function limit(c: Context) {
  const raw = c.req.query("limit")
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value)) throw new SidebarError("INVALID_LIMIT", "limit must be an integer")
  return value
}

export const GlobalSidebarRoutes = () =>
  new Hono()
    .get(
      "/bootstrap",
      describeRoute({
        summary: "Get sidebar bootstrap",
        description: "Read the sidebar project index without initializing a workspace instance.",
        operationId: "global.sidebar.bootstrap",
        responses: { 200: ok(SidebarSchema.SidebarBootstrap, "Sidebar bootstrap data"), ...failures },
      }),
      (c) => read(c, () => SidebarQuery.bootstrap({ scope: c.req.query("scope") })),
    )
    .post(
      "/projects",
      describeRoute({
        summary: "Associate a sidebar project",
        description: "Validate one directory, normalize its path, and create, restore, or locate the sidebar project.",
        operationId: "global.sidebar.projects.associate",
        responses: { 200: ok(SidebarSchema.SidebarProjectAssociateResult, "Associated project"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarProjectIndex.associate(await body(c, SidebarSchema.SidebarProjectAssociateInput)),
        ),
    )
    .post(
      "/projects/reorder",
      describeRoute({
        summary: "Reorder sidebar projects",
        description: "Reorder the complete visible set of one project zone.",
        operationId: "global.sidebar.projects.reorder",
        responses: { 200: ok(SidebarSchema.SidebarProjectReorderResult, "Project order"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const input = await body(c, SidebarSchema.SidebarProjectReorderInput)
          return { zone: input.zone, ids: SidebarProjectIndex.reorder(input.zone, input.ids) }
        }),
    )
    .patch(
      "/projects/:id",
      describeRoute({
        summary: "Update a sidebar project",
        description: "Rename a project or move it between the pinned and normal zones.",
        operationId: "global.sidebar.projects.update",
        responses: { 200: ok(SidebarSchema.SidebarProject, "Updated project"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarProjectIndex.update(c.req.param("id"), await body(c, SidebarSchema.SidebarProjectUpdateInput)),
        ),
    )
    .post(
      "/projects/:id/remove",
      describeRoute({
        summary: "Remove a sidebar project",
        description: "Soft-hide a project while preserving sessions, files, and drafts.",
        operationId: "global.sidebar.projects.remove",
        responses: { 200: ok(SidebarSchema.SidebarProject, "Removed project"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const id = c.req.param("id")
          if (await SidebarQuery.projectHasActiveTasks(id)) {
            throw new SidebarError("PROJECT_BUSY", "Project has running or pending tasks")
          }
          return SidebarProjectIndex.remove(id)
        }),
    )
    .post(
      "/projects/:id/relocate",
      describeRoute({
        summary: "Relocate a sidebar project",
        description: "Move a linked sidebar project to another directory while keeping its history and old path.",
        operationId: "global.sidebar.projects.relocate",
        responses: { 200: ok(SidebarSchema.SidebarProject, "Relocated project"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarProjectIndex.relocate(c.req.param("id"), await body(c, SidebarSchema.SidebarProjectRelocateInput)),
        ),
    )
    .post(
      "/projects/:id/restore",
      describeRoute({
        summary: "Restore a sidebar project",
        description: "Restore a soft-hidden project and its existing history.",
        operationId: "global.sidebar.projects.restore",
        responses: { 200: ok(SidebarSchema.SidebarProject, "Restored project"), ...failures },
      }),
      (c) => read(c, () => SidebarProjectIndex.restore(c.req.param("id"))),
    )
    .get(
      "/projects/removed",
      describeRoute({
        summary: "List removed sidebar projects",
        description: "List soft-hidden sidebar projects that can be restored.",
        operationId: "global.sidebar.projects.removed",
        responses: { 200: ok(SidebarSchema.SidebarRemovedProjects, "Removed sidebar projects"), ...failures },
      }),
      (c) => read(c, () => SidebarQuery.removedProjects()),
    )
    .get(
      "/projects/:projectId/summary",
      describeRoute({
        summary: "Get project sidebar summary",
        description: "Get groups, root sections, activity counts and draft counts for one project.",
        operationId: "global.sidebar.projects.summary",
        responses: { 200: ok(SidebarSchema.SidebarProjectSummary, "Project summary"), ...failures },
      }),
      (c) =>
        readAsync(c, () =>
          SidebarQuery.projectSummary({
            projectId: c.req.param("projectId"),
            scope: c.req.query("scope"),
            limit: limit(c),
          }),
        ),
    )
    .get(
      "/projects/:projectId/groups",
      describeRoute({
        summary: "List project groups",
        description: "Page groups inside one sidebar project and scope.",
        operationId: "global.sidebar.projects.groups",
        responses: { 200: ok(SidebarSchema.SidebarGroupPage, "Project groups"), ...failures },
      }),
      (c) =>
        read(c, () =>
          SidebarQuery.projectGroups({
            projectId: c.req.param("projectId"),
            scope: c.req.query("scope"),
            cursor: c.req.query("cursor"),
            limit: limit(c),
          }),
        ),
    )
    .get(
      "/projects/:projectId/sessions",
      describeRoute({
        summary: "List project sessions",
        description: "Page root sections inside one sidebar project and scope.",
        operationId: "global.sidebar.projects.sessions",
        responses: { 200: ok(SidebarSchema.SidebarSessionPage, "Project sessions"), ...failures },
      }),
      (c) =>
        read(c, () =>
          SidebarQuery.projectSessions({
            projectId: c.req.param("projectId"),
            scope: c.req.query("scope"),
            section: c.req.query("section"),
            q: c.req.query("q"),
            cursor: c.req.query("cursor"),
            limit: limit(c),
          }),
        ),
    )
    .get(
      "/groups/:groupId/sessions",
      describeRoute({
        summary: "List group sessions",
        description: "Page sessions mapped to one group, with ownership and scope checks.",
        operationId: "global.sidebar.groups.sessions",
        responses: { 200: ok(SidebarSchema.SidebarGroupSessions, "Group sessions"), ...failures },
      }),
      (c) =>
        read(c, () =>
          SidebarQuery.groupSessions({
            groupId: c.req.param("groupId"),
            scope: c.req.query("scope"),
            cursor: c.req.query("cursor"),
            limit: limit(c),
          }),
        ),
    )
    .get(
      "/sessions/:sessionId",
      describeRoute({
        summary: "Locate a sidebar session",
        description: "Return a session summary with its project and group path.",
        operationId: "global.sidebar.sessions.locate",
        responses: { 200: ok(SidebarSchema.SidebarLocate, "Located session"), ...failures },
      }),
      (c) =>
        read(c, () =>
          SidebarQuery.sessionLocation({
            sessionId: c.req.param("sessionId"),
            scope: c.req.query("scope"),
          }),
        ),
    )
    .get(
      "/search",
      describeRoute({
        summary: "Search sidebar titles",
        description: "Search project names/paths, group names, or session titles for the current scope.",
        operationId: "global.sidebar.search",
        responses: { 200: ok(SidebarSchema.SidebarSearchPage, "Search results"), ...failures },
      }),
      (c) =>
        read(c, () => {
          const type = c.req.query("type")
          if (type !== "project" && type !== "group" && type !== "session") {
            throw new SidebarError("SEARCH_TYPE_INVALID", "Invalid search type")
          }
          return SidebarQuery.search({
            scope: c.req.query("scope"),
            q: c.req.query("q"),
            type,
            includeArchived: c.req.query("includeArchived") === "true",
            cursor: c.req.query("cursor"),
            limit: limit(c),
          })
        }),
    )
    .get(
      "/activity",
      describeRoute({
        summary: "Get sidebar activity",
        description: "Aggregate running and pending-confirmation tasks from process registries.",
        operationId: "global.sidebar.activity",
        responses: { 200: ok(SidebarSchema.SidebarActivity, "Sidebar activity"), ...failures },
      }),
      (c) => readAsync(c, () => SidebarQuery.activity({ scope: c.req.query("scope") })),
    )
    .get(
      "/conflicts",
      describeRoute({
        summary: "List sidebar path conflicts",
        description: "Read duplicate canonical path links without merging them.",
        operationId: "global.sidebar.conflicts",
        responses: { 200: ok(SidebarSchema.SidebarConflictList, "Path conflicts"), ...failures },
      }),
      (c) => read(c, () => SidebarQuery.conflicts()),
    )
    .get(
      "/drafts",
      describeRoute({
        summary: "List sidebar drafts",
        description: "List non-empty drafts for a scope and optional target container.",
        operationId: "global.sidebar.drafts.list",
        responses: { 200: ok(SidebarSchema.SidebarDraftList, "Sidebar drafts"), ...failures },
      }),
      (c) =>
        read(c, () =>
          SidebarDraftService.list({
            scope: c.req.query("scope") ?? "",
            projectId: c.req.query("projectId") || undefined,
            groupId: c.req.query("groupId") || undefined,
            sessionId: c.req.query("sessionId") || undefined,
            includeEmpty: c.req.query("includeEmpty") === "true",
            cursor: c.req.query("cursor"),
            limit: limit(c),
          }),
        ),
    )
    .post(
      "/drafts/import",
      describeRoute({
        summary: "Import a legacy sidebar draft",
        description: "Idempotently import one old client draft keyed by its legacy key.",
        operationId: "global.sidebar.drafts.import",
        responses: { 200: ok(SidebarSchema.SidebarDraft, "Imported draft"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const input = await body(c, SidebarSchema.SidebarDraftImportInput)
          return SidebarDraftService.importLegacy(input)
        }),
    )
    .get(
      "/drafts/:id",
      describeRoute({
        summary: "Read a sidebar draft",
        description: "Restore a single draft's content and attachment metadata.",
        operationId: "global.sidebar.drafts.get",
        responses: { 200: ok(SidebarSchema.SidebarDraft, "Sidebar draft"), ...failures },
      }),
      (c) =>
        read(c, () => {
          const draft = SidebarDraftService.get(c.req.param("id"))
          if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
          return draft
        }),
    )
    .put(
      "/drafts/:id",
      describeRoute({
        summary: "Save a sidebar draft",
        description: "Create or update a draft with revision checking and target validation.",
        operationId: "global.sidebar.drafts.save",
        responses: { 200: ok(SidebarSchema.SidebarDraft, "Saved draft"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const input = await body(c, SidebarSchema.SidebarDraftInput)
          return SidebarDraftService.save({ id: c.req.param("id"), ...input })
        }),
    )
    .delete(
      "/drafts/:id",
      describeRoute({
        summary: "Discard a sidebar draft",
        description: "Discard a draft unless it still has a pending submission.",
        operationId: "global.sidebar.drafts.delete",
        responses: { 200: ok(SidebarSchema.SidebarDraft, "Discarded draft"), ...failures },
      }),
      (c) => read(c, () => SidebarDraftService.remove(c.req.param("id"))),
    )
    .post(
      "/drafts/:id/attachments",
      describeRoute({
        summary: "Add a draft attachment",
        description: "Store attachment bytes and metadata before a draft is submitted.",
        operationId: "global.sidebar.drafts.attachments.add",
        responses: { 200: ok(SidebarSchema.SidebarDraftAttachment, "Draft attachment"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const input = await body(c, SidebarSchema.SidebarDraftAttachmentInput)
          return SidebarDraftService.addAttachment(c.req.param("id"), input)
        }),
    )
    .delete(
      "/drafts/:id/attachments/:attachmentId",
      describeRoute({
        summary: "Remove a draft attachment",
        operationId: "global.sidebar.drafts.attachments.remove",
        responses: { 200: ok(SidebarSchema.SidebarDraftAttachment, "Removed attachment"), ...failures },
      }),
      (c) =>
        readAsync(c, () => SidebarDraftService.removeAttachment(c.req.param("id"), c.req.param("attachmentId"))),
    )
    .post(
      "/drafts/:id/consume",
      describeRoute({
        summary: "Consume a submitted draft revision",
        description: "Clear the submitted revision, or keep and bind a newer revision to the created session.",
        operationId: "global.sidebar.drafts.consume",
        responses: { 200: ok(SidebarSchema.SidebarDraftConsumeResult, "Draft consumption result"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const input = await body(c, SidebarSchema.SidebarDraftConsumeInput)
          return { draft: SidebarDraftService.consume(c.req.param("id"), input) }
        }),
    )
    .get(
      "/submissions/:id",
      describeRoute({
        summary: "Read a submission",
        description: "Reconcile a session-creation submission without initializing a workspace instance.",
        operationId: "global.sidebar.submissions.get",
        responses: { 200: ok(SidebarSchema.SidebarSubmission, "Submission state"), ...failures },
      }),
      (c) =>
        read(c, () => {
          const submission = SidebarSubmissionService.get(c.req.param("id"))
          if (!submission) throw new SidebarError("SUBMISSION_NOT_FOUND", "Submission not found")
          return submission
        }),
    )
    .post(
      "/submissions/:id/abandon",
      describeRoute({
        summary: "Abandon an empty created session",
        description: "Delete an empty session created for a submission, mark the submission aborted, and clear draft pending.",
        operationId: "global.sidebar.submissions.abandon",
        responses: { 200: ok(SidebarSchema.SidebarSubmission, "Abandoned submission"), ...failures },
      }),
      (c) => read(c, () => SidebarSubmissionService.abandon(c.req.param("id"))),
    )
    .post(
      "/groups",
      describeRoute({
        summary: "Create a sidebar group",
        description: "Create a group inside an explicit project and scope.",
        operationId: "global.sidebar.groups.create",
        responses: { 200: ok(SidebarSchema.SidebarGroup, "Created group"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => SidebarGroupService.create(await body(c, SidebarSchema.SidebarGroupCreateInput))),
    )
    .patch(
      "/groups/:id",
      describeRoute({
        summary: "Rename a sidebar group",
        description: "Rename a group after checking project and scope ownership.",
        operationId: "global.sidebar.groups.rename",
        responses: { 200: ok(SidebarSchema.SidebarGroup, "Renamed group"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarGroupService.rename({
            id: c.req.param("id"),
            ...(await body(c, SidebarSchema.SidebarGroupRenameInput)),
          }),
        ),
    )
    .post(
      "/groups/reorder",
      describeRoute({
        summary: "Reorder sidebar groups",
        description: "Reorder the complete group set for one project and scope.",
        operationId: "global.sidebar.groups.reorder",
        responses: { 200: ok(SidebarSchema.SidebarGroupReorderResult, "Group order"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const ids = SidebarGroupService.reorder(await body(c, SidebarSchema.SidebarGroupReorderInput))
          return { ids }
        }),
    )
    .post(
      "/groups/:id/dissolve",
      describeRoute({
        summary: "Dissolve a sidebar group",
        description: "Delete group mappings, move drafts to the project root, and keep sessions.",
        operationId: "global.sidebar.groups.dissolve",
        responses: { 200: ok(SidebarSchema.SidebarGroupDissolveResult, "Dissolved group"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarGroupService.dissolve({
            id: c.req.param("id"),
            ...(await body(c, SidebarSchema.SidebarGroupDissolveInput)),
          }),
        ),
    )
    .post(
      "/groups/:id/reorder-sessions",
      describeRoute({
        summary: "Reorder sessions in a group",
        description: "Reorder sessions after checking every session belongs to the target group.",
        operationId: "global.sidebar.groups.reorderSessions",
        responses: { 200: ok(SidebarSchema.SidebarGroupReorderSessionsResult, "Group session order"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const sessionIds = SidebarGroupService.reorderSessions({
            groupId: c.req.param("id"),
            ...(await body(c, SidebarSchema.SidebarGroupReorderSessionsInput)),
          })
          return { sessionIds }
        }),
    )
    .put(
      "/sessions/:sessionId/group",
      describeRoute({
        summary: "Move a session into or out of a group",
        description: "Validate root, scope, project and group ownership before changing the mapping.",
        operationId: "global.sidebar.sessions.group",
        responses: { 200: ok(SidebarSchema.SidebarSessionGroupResult, "Session mapping"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarGroupService.mapSession({
            sessionId: c.req.param("sessionId"),
            ...(await body(c, SidebarSchema.SidebarSessionGroupInput)),
          }),
        ),
    )
    .patch(
      "/sessions/:sessionId",
      describeRoute({
        summary: "Update a sidebar session",
        description: "Pin, unpin, sort, or archive one root session after checking project and scope ownership.",
        operationId: "global.sidebar.sessions.update",
        responses: { 200: ok(SidebarSchema.SidebarSession, "Updated session"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarQuery.updateSession({
            sessionId: c.req.param("sessionId"),
            ...(await body(c, SidebarSchema.SidebarSessionUpdateInput)),
          }),
        ),
    )
    .post(
      "/sessions/reorder",
      describeRoute({
        summary: "Reorder root sessions",
        description: "Reorder sessions inside one root section after checking project, scope, and section ownership.",
        operationId: "global.sidebar.sessions.reorder",
        responses: { 200: ok(SidebarSchema.SidebarSessionReorderResult, "Session order"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          const sessionIds = await SidebarQuery.reorderSessions(
            await body(c, SidebarSchema.SidebarSessionReorderInput),
          )
          return { sessionIds }
        }),
    )
    .post(
      "/migration/import-legacy",
      describeRoute({
        summary: "Import legacy project order",
        description: "Import the old ordered project paths once per source without overwriting later user ordering.",
        operationId: "global.sidebar.migration.importLegacy",
        responses: { 200: ok(SidebarSchema.SidebarLegacyProjectOrderResult, "Legacy project order"), ...failures },
      }),
      (c) =>
        readAsync(c, async () =>
          SidebarProjectIndex.importLegacyProjectOrder(
            await body(c, SidebarSchema.SidebarLegacyProjectOrderInput),
          ),
        ),
    )
    .post(
      "/migration/retry",
      describeRoute({
        summary: "Retry the sidebar migration",
        description: "Re-run only unfinished sidebar migration steps without replacing existing user data.",
        operationId: "global.sidebar.migration.retry",
        responses: { 200: ok(SidebarSchema.SidebarMigration, "Migration status"), ...failures },
      }),
      (c) =>
        readAsync(c, async () => {
          await SidebarMigrationService.start()
          return SidebarQuery.migrationStatus()
        }),
    )
    .post(
      "/projects/:id/probe",
      describeRoute({
        summary: "Probe one sidebar project path",
        description: "Check availability for one project on demand; never scans all projects.",
        operationId: "global.sidebar.projects.probe",
        responses: { 200: ok(SidebarSchema.SidebarProbe, "Project path probe"), ...failures },
      }),
      (c) => readAsync(c, () => SidebarProjectIndex.probe(c.req.param("id"))),
    )
