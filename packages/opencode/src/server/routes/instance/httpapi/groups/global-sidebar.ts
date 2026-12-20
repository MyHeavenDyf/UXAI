import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { SidebarSchema } from "@/sidebar/schema"

const ScopeQuery = Schema.Struct({ scope: Schema.optional(Schema.String) })
const PageQuery = Schema.Struct({
  scope: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const SummaryQuery = Schema.Struct({
  scope: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const ProjectSessionsQuery = Schema.Struct({
  scope: Schema.optional(Schema.String),
  section: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const SearchQuery = Schema.Struct({
  scope: Schema.optional(Schema.String),
  q: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const ProjectId = Schema.Struct({ projectId: Schema.String })
const GroupId = Schema.Struct({ groupId: Schema.String })
const SessionId = Schema.Struct({ sessionId: Schema.String })
const ProbeId = Schema.Struct({ id: Schema.String })
const IdParam = Schema.Struct({ id: Schema.String })

const paths = {
  removed: "/global/sidebar/projects/removed",
  summary: "/global/sidebar/projects/:projectId/summary",
  groups: "/global/sidebar/projects/:projectId/groups",
  projectSessions: "/global/sidebar/projects/:projectId/sessions",
  groupSessions: "/global/sidebar/groups/:groupId/sessions",
  locate: "/global/sidebar/sessions/:sessionId",
  search: "/global/sidebar/search",
  activity: "/global/sidebar/activity",
  conflicts: "/global/sidebar/conflicts",
  probe: "/global/sidebar/projects/:id/probe",
  createGroup: "/global/sidebar/groups",
  renameGroup: "/global/sidebar/groups/:id",
  reorderGroups: "/global/sidebar/groups/reorder",
  dissolveGroup: "/global/sidebar/groups/:id/dissolve",
  reorderGroupSessions: "/global/sidebar/groups/:id/reorder-sessions",
  sessionGroup: "/global/sidebar/sessions/:sessionId/group",
} as const

export const SidebarGlobalApi = HttpApi.make("global-sidebar").add(
  HttpApiGroup.make("global.sidebar")
    .add(
      HttpApiEndpoint.get("removed", paths.removed, {
        success: SidebarSchema.SidebarRemovedProjects,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.removed",
          summary: "List removed sidebar projects",
        }),
      ),
      HttpApiEndpoint.get("summary", paths.summary, {
        params: ProjectId,
        query: SummaryQuery,
        success: SidebarSchema.SidebarProjectSummary,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.summary",
          summary: "Get project sidebar summary",
        }),
      ),
      HttpApiEndpoint.get("groups", paths.groups, {
        params: ProjectId,
        query: PageQuery,
        success: SidebarSchema.SidebarGroupPage,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.groups",
          summary: "List project groups",
        }),
      ),
      HttpApiEndpoint.get("projectSessions", paths.projectSessions, {
        params: ProjectId,
        query: ProjectSessionsQuery,
        success: SidebarSchema.SidebarSessionPage,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.sessions",
          summary: "List project sessions",
        }),
      ),
      HttpApiEndpoint.get("groupSessions", paths.groupSessions, {
        params: GroupId,
        query: PageQuery,
        success: SidebarSchema.SidebarGroupSessions,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.sessions",
          summary: "List group sessions",
        }),
      ),
      HttpApiEndpoint.get("locate", paths.locate, {
        params: SessionId,
        query: ScopeQuery,
        success: SidebarSchema.SidebarLocate,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.sessions.locate",
          summary: "Locate a sidebar session",
        }),
      ),
      HttpApiEndpoint.get("search", paths.search, {
        query: SearchQuery,
        success: SidebarSchema.SidebarSearchPage,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.search",
          summary: "Search sidebar titles",
        }),
      ),
      HttpApiEndpoint.get("activity", paths.activity, {
        query: ScopeQuery,
        success: SidebarSchema.SidebarActivity,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.activity",
          summary: "Get sidebar activity",
        }),
      ),
      HttpApiEndpoint.get("conflicts", paths.conflicts, {
        success: SidebarSchema.SidebarConflictList,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.conflicts",
          summary: "List sidebar path conflicts",
        }),
      ),
      HttpApiEndpoint.post("probe", paths.probe, {
        params: ProbeId,
        success: SidebarSchema.SidebarProbe,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.probe",
          summary: "Probe one sidebar project path",
        }),
      ),
      HttpApiEndpoint.post("createGroup", paths.createGroup, {
        payload: SidebarSchema.SidebarGroupCreateInput,
        success: SidebarSchema.SidebarGroup,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.create",
          summary: "Create a sidebar group",
        }),
      ),
      HttpApiEndpoint.patch("renameGroup", paths.renameGroup, {
        params: IdParam,
        payload: SidebarSchema.SidebarGroupRenameInput,
        success: SidebarSchema.SidebarGroup,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.rename",
          summary: "Rename a sidebar group",
        }),
      ),
      HttpApiEndpoint.post("reorderGroups", paths.reorderGroups, {
        payload: SidebarSchema.SidebarGroupReorderInput,
        success: SidebarSchema.SidebarGroupReorderResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.reorder",
          summary: "Reorder sidebar groups",
        }),
      ),
      HttpApiEndpoint.post("dissolveGroup", paths.dissolveGroup, {
        params: IdParam,
        payload: SidebarSchema.SidebarGroupDissolveInput,
        success: SidebarSchema.SidebarGroupDissolveResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.dissolve",
          summary: "Dissolve a sidebar group",
        }),
      ),
      HttpApiEndpoint.post("reorderGroupSessions", paths.reorderGroupSessions, {
        params: IdParam,
        payload: SidebarSchema.SidebarGroupReorderSessionsInput,
        success: SidebarSchema.SidebarGroupReorderSessionsResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.groups.reorderSessions",
          summary: "Reorder sessions in a group",
        }),
      ),
      HttpApiEndpoint.put("sessionGroup", paths.sessionGroup, {
        params: SessionId,
        payload: SidebarSchema.SidebarSessionGroupInput,
        success: SidebarSchema.SidebarSessionGroupResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.sessions.group",
          summary: "Move a session into or out of a group",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "global.sidebar", description: "Sidebar global routes." })),
)
