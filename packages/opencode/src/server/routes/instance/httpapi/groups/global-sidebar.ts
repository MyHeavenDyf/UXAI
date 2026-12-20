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
  q: Schema.optional(Schema.String),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const DraftListQuery = Schema.Struct({
  scope: Schema.String,
  projectId: Schema.optional(Schema.String),
  groupId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  includeEmpty: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const SearchQuery = Schema.Struct({
  scope: Schema.optional(Schema.String),
  q: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  includeArchived: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
const ProjectId = Schema.Struct({ projectId: Schema.String })
const GroupId = Schema.Struct({ groupId: Schema.String })
const SessionId = Schema.Struct({ sessionId: Schema.String })
const ProbeId = Schema.Struct({ id: Schema.String })
const IdParam = Schema.Struct({ id: Schema.String })
const DraftId = Schema.Struct({ id: Schema.String })
const SubmissionId = Schema.Struct({ id: Schema.String })
const DraftAttachmentId = Schema.Struct({ id: Schema.String, attachmentId: Schema.String })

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
  migrationRetry: "/global/sidebar/migration/retry",
  migrationImportLegacy: "/global/sidebar/migration/import-legacy",
  associateProject: "/global/sidebar/projects",
  updateProject: "/global/sidebar/projects/:id",
  reorderProjects: "/global/sidebar/projects/reorder",
  removeProject: "/global/sidebar/projects/:id/remove",
  relocateProject: "/global/sidebar/projects/:id/relocate",
  restoreProject: "/global/sidebar/projects/:id/restore",
  createGroup: "/global/sidebar/groups",
  renameGroup: "/global/sidebar/groups/:id",
  reorderGroups: "/global/sidebar/groups/reorder",
  dissolveGroup: "/global/sidebar/groups/:id/dissolve",
  reorderGroupSessions: "/global/sidebar/groups/:id/reorder-sessions",
  sessionGroup: "/global/sidebar/sessions/:sessionId/group",
  sessionUpdate: "/global/sidebar/sessions/:sessionId",
  sessionReorder: "/global/sidebar/sessions/reorder",
  drafts: "/global/sidebar/drafts",
  draftImport: "/global/sidebar/drafts/import",
  draft: "/global/sidebar/drafts/:id",
  consumeDraft: "/global/sidebar/drafts/:id/consume",
  draftAttachments: "/global/sidebar/drafts/:id/attachments",
  draftAttachment: "/global/sidebar/drafts/:id/attachments/:attachmentId",
  submission: "/global/sidebar/submissions/:id",
  abandonSubmission: "/global/sidebar/submissions/:id/abandon",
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
      HttpApiEndpoint.post("migrationImportLegacy", paths.migrationImportLegacy, {
        payload: SidebarSchema.SidebarLegacyProjectOrderInput,
        success: SidebarSchema.SidebarLegacyProjectOrderResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.migration.importLegacy",
          summary: "Import legacy project order once per source",
        }),
      ),
      HttpApiEndpoint.post("migrationRetry", paths.migrationRetry, {
        success: SidebarSchema.SidebarMigration,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.migration.retry",
          summary: "Retry unfinished sidebar migration steps",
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
      HttpApiEndpoint.post("associateProject", paths.associateProject, {
        payload: SidebarSchema.SidebarProjectAssociateInput,
        success: SidebarSchema.SidebarProjectAssociateResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.associate",
          summary: "Associate a sidebar project",
        }),
      ),
      HttpApiEndpoint.patch("updateProject", paths.updateProject, {
        params: ProbeId,
        payload: SidebarSchema.SidebarProjectUpdateInput,
        success: SidebarSchema.SidebarProject,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.update",
          summary: "Update a sidebar project",
        }),
      ),
      HttpApiEndpoint.post("reorderProjects", paths.reorderProjects, {
        payload: SidebarSchema.SidebarProjectReorderInput,
        success: SidebarSchema.SidebarProjectReorderResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.reorder",
          summary: "Reorder sidebar projects",
        }),
      ),
      HttpApiEndpoint.post("removeProject", paths.removeProject, {
        params: ProbeId,
        success: SidebarSchema.SidebarProject,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.remove",
          summary: "Remove a sidebar project",
        }),
      ),
      HttpApiEndpoint.post("relocateProject", paths.relocateProject, {
        params: ProbeId,
        payload: SidebarSchema.SidebarProjectRelocateInput,
        success: SidebarSchema.SidebarProject,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.relocate",
          summary: "Relocate a sidebar project",
        }),
      ),
      HttpApiEndpoint.post("restoreProject", paths.restoreProject, {
        params: ProbeId,
        success: SidebarSchema.SidebarProject,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.projects.restore",
          summary: "Restore a sidebar project",
        }),
      ),
      HttpApiEndpoint.get("drafts", paths.drafts, {
        query: DraftListQuery,
        success: SidebarSchema.SidebarDraftList,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.list",
          summary: "List sidebar drafts",
        }),
      ),
      HttpApiEndpoint.post("importDraft", paths.draftImport, {
        payload: SidebarSchema.SidebarDraftImportInput,
        success: SidebarSchema.SidebarDraft,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.import",
          summary: "Import a legacy sidebar draft",
        }),
      ),
      HttpApiEndpoint.get("draft", paths.draft, {
        params: DraftId,
        success: SidebarSchema.SidebarDraft,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.get",
          summary: "Read a sidebar draft",
        }),
      ),
      HttpApiEndpoint.post("addDraftAttachment", paths.draftAttachments, {
        params: DraftId,
        payload: SidebarSchema.SidebarDraftAttachmentInput,
        success: SidebarSchema.SidebarDraftAttachment,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.attachments.add",
          summary: "Add a draft attachment",
        }),
      ),
      HttpApiEndpoint.delete("removeDraftAttachment", paths.draftAttachment, {
        params: DraftAttachmentId,
        success: SidebarSchema.SidebarDraftAttachment,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.attachments.remove",
          summary: "Remove a draft attachment",
        }),
      ),
      HttpApiEndpoint.post("consumeDraft", paths.consumeDraft, {
        params: DraftId,
        payload: SidebarSchema.SidebarDraftConsumeInput,
        success: SidebarSchema.SidebarDraftConsumeResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.consume",
          summary: "Consume a submitted draft revision",
        }),
      ),
      HttpApiEndpoint.post("abandonSubmission", paths.abandonSubmission, {
        params: SubmissionId,
        success: SidebarSchema.SidebarSubmission,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.submissions.abandon",
          summary: "Abandon an empty created session",
        }),
      ),
      HttpApiEndpoint.get("submission", paths.submission, {
        params: SubmissionId,
        success: SidebarSchema.SidebarSubmission,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.submissions.get",
          summary: "Read a submission",
        }),
      ),
      HttpApiEndpoint.put("saveDraft", paths.draft, {
        params: DraftId,
        payload: SidebarSchema.SidebarDraftInput,
        success: SidebarSchema.SidebarDraft,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.save",
          summary: "Save a sidebar draft",
        }),
      ),
      HttpApiEndpoint.delete("deleteDraft", paths.draft, {
        params: DraftId,
        success: SidebarSchema.SidebarDraft,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.drafts.delete",
          summary: "Discard a sidebar draft",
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
      HttpApiEndpoint.patch("sessionUpdate", paths.sessionUpdate, {
        params: SessionId,
        payload: SidebarSchema.SidebarSessionUpdateInput,
        success: SidebarSchema.SidebarSession,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.sessions.update",
          summary: "Pin, sort, or archive a sidebar session",
        }),
      ),
      HttpApiEndpoint.post("sessionReorder", paths.sessionReorder, {
        payload: SidebarSchema.SidebarSessionReorderInput,
        success: SidebarSchema.SidebarSessionReorderResult,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.sidebar.sessions.reorder",
          summary: "Reorder sessions in a root section",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "global.sidebar", description: "Sidebar global routes." })),
)
