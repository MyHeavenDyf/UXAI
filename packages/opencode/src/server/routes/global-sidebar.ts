import type { Schema } from "effect"
import { Hono, type Context } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { SidebarError } from "@/sidebar/error"
import { SidebarGroup as SidebarGroupService } from "@/sidebar/group"
import { SidebarProjectIndex } from "@/sidebar/project"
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
