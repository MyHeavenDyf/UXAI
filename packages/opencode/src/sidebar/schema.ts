import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

export const Scope = Schema.Literals(["make", "insight", "studio", "pattern", "general", "legacy"])

export const SessionSection = Schema.Literals(["root", "pinned", "scheduled", "recent", "group", "archived"])
export type SessionSection = Schema.Schema.Type<typeof SessionSection>

export const SidebarProject = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["default", "linked"]),
  baseProjectId: Schema.String,
  displayName: Schema.optional(Schema.String),
  path: Schema.String,
  pathKey: Schema.String,
  pinned: Schema.Boolean,
  position: Schema.Number,
  hiddenAt: Schema.optional(Schema.Number),
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
}).annotate({ identifier: "SidebarProject" })

export const SidebarGroup = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  scope: Scope,
  name: Schema.String,
  position: Schema.Number,
  sessionCount: Schema.Number,
  draftCount: Schema.Number,
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
}).annotate({ identifier: "SidebarGroup" })

export const SidebarSession = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  groupId: Schema.optional(Schema.String),
  scope: Scope,
  section: SessionSection,
  title: Schema.String,
  agent: Schema.optional(Schema.String),
  directory: Schema.String,
  pinned: Schema.Boolean,
  sortOrder: Schema.Number,
  scheduled: Schema.Boolean,
  archived: Schema.Boolean,
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
  timeArchived: Schema.optional(Schema.Number),
}).annotate({ identifier: "SidebarSession" })

export const SidebarGroupPage = Schema.Struct({
  items: Schema.Array(SidebarGroup),
  nextCursor: Schema.optional(Schema.String),
  total: Schema.Number,
})

export const SidebarSessionPage = Schema.Struct({
  items: Schema.Array(SidebarSession),
  nextCursor: Schema.optional(Schema.String),
  total: Schema.Number,
})

export const SidebarActivityCounts = Schema.Struct({
  running: Schema.Number,
  pending: Schema.Number,
})

export const SidebarProjectSummary = Schema.Struct({
  project: SidebarProject,
  groups: SidebarGroupPage,
  groupCount: Schema.Number,
  draftCount: Schema.Number,
  pinned: SidebarSessionPage,
  scheduled: SidebarSessionPage,
  recent: SidebarSessionPage,
  activity: SidebarActivityCounts,
})

export const SidebarGroupSessions = Schema.Struct({
  group: SidebarGroup,
  items: Schema.Array(SidebarSession),
  nextCursor: Schema.optional(Schema.String),
  total: Schema.Number,
})

export const SidebarLocate = Schema.Struct({
  project: SidebarProject,
  session: SidebarSession,
  group: Schema.optional(SidebarGroup),
  section: SessionSection,
})

export const SidebarSearchItem = Schema.Struct({
  type: Schema.Literals(["project", "group", "session"]),
  id: Schema.String,
  title: Schema.String,
  projectId: Schema.optional(Schema.String),
  projectName: Schema.optional(Schema.String),
  groupId: Schema.optional(Schema.String),
  scope: Schema.optional(Scope),
  path: Schema.optional(Schema.String),
})

export const SidebarSearchPage = Schema.Struct({
  items: Schema.Array(SidebarSearchItem),
  nextCursor: Schema.optional(Schema.String),
})

export const SidebarActivityItem = Schema.Struct({
  sessionId: Schema.String,
  projectId: Schema.String,
  groupId: Schema.optional(Schema.String),
  scope: Scope,
  title: Schema.String,
  directory: Schema.String,
  state: Schema.Literals(["pending", "running"]),
  kind: Schema.optional(Schema.Literals(["permission", "question", "status"])),
  requestIDs: Schema.Array(Schema.String),
})

export const SidebarActivity = Schema.Struct({
  items: Schema.Array(SidebarActivityItem),
  projects: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      running: Schema.Number,
      pending: Schema.Number,
    }),
  ),
})

export const SidebarConflict = Schema.Struct({
  pathKey: Schema.String,
  projectIDs: Schema.Array(Schema.String),
})

export const SidebarProbe = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
})

export const SidebarConflictList = Schema.Array(SidebarConflict)
export const SidebarRemovedProjects = Schema.Array(SidebarProject)

export const SidebarMigrationConflict = Schema.Struct({
  kind: Schema.String,
  sessionID: Schema.optional(Schema.String),
  groupID: Schema.optional(Schema.String),
  pathKey: Schema.optional(Schema.String),
  projectIDs: Schema.optional(Schema.Array(Schema.String)),
  detail: Schema.optional(Schema.String),
})

export const SidebarMigrationScopeStats = Schema.Struct({
  roots: Schema.Number,
  children: Schema.Number,
  inherited: Schema.Number,
  legacy: Schema.Number,
  conflicts: Schema.Number,
  missingParents: Schema.Number,
})

export const SidebarMigrationProjectStats = Schema.Struct({
  candidates: Schema.Number,
  created: Schema.Number,
  reused: Schema.Number,
  conflicts: Schema.Number,
})

export const SidebarMigrationLinkStats = Schema.Struct({
  sessionsLinked: Schema.Number,
  childrenLinked: Schema.Number,
  groupsLinked: Schema.Number,
  conflicts: Schema.Number,
})

export const SidebarMigration = Schema.Struct({
  state: Schema.Literals(["pending", "running", "done", "failed"]),
  startedAt: Schema.optional(Schema.Number),
  completedAt: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  scope: Schema.optional(
    Schema.Struct({
      skipped: Schema.Boolean,
      stats: Schema.optional(SidebarMigrationScopeStats),
    }),
  ),
  projects: Schema.optional(
    Schema.Struct({
      skipped: Schema.Boolean,
      stats: Schema.optional(SidebarMigrationProjectStats),
    }),
  ),
  links: Schema.optional(
    Schema.Struct({
      skipped: Schema.Boolean,
      stats: Schema.optional(SidebarMigrationLinkStats),
    }),
  ),
  conflicts: Schema.optional(Schema.Array(SidebarMigrationConflict)),
})

export const SidebarBootstrap = Schema.Struct({
  enabledScopes: Schema.Array(Scope),
  defaultProject: Schema.NullOr(SidebarProject),
  projects: Schema.Array(SidebarProject),
  conflicts: Schema.Struct({ count: Schema.Number }),
  migration: SidebarMigration,
  version: Schema.String,
})
  .annotate({ identifier: "SidebarBootstrap" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const SidebarDraftAttachment = Schema.Struct({
  id: Schema.String,
  position: Schema.Number,
  filename: Schema.String,
  mime: Schema.optional(Schema.String),
  size: Schema.Number,
  kind: Schema.optional(Schema.String),
  source: Schema.String,
  originalPath: Schema.optional(Schema.String),
  createdAt: Schema.Number,
})

const DraftFields = {
  id: Schema.String,
  scope: Scope,
  projectId: Schema.optional(Schema.String),
  groupId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  previewText: Schema.String,
  contentVersion: Schema.Number,
  revision: Schema.Number,
  nonEmpty: Schema.Boolean,
  legacyKey: Schema.optional(Schema.String),
  pendingSubmissionId: Schema.optional(Schema.String),
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
}

export const SidebarDraft = Schema.Struct({
  ...DraftFields,
  content: Schema.Unknown,
  attachments: Schema.Array(SidebarDraftAttachment),
})

export const SidebarDraftSummary = Schema.Struct({
  ...DraftFields,
  attachmentCount: Schema.Number,
})

export const SidebarDraftList = Schema.Struct({
  items: Schema.Array(SidebarDraftSummary),
  nextCursor: Schema.optional(Schema.String),
  total: Schema.Number,
})

export const SidebarDraftInput = Schema.Struct({
  scope: Scope,
  projectId: Schema.optional(Schema.String),
  groupId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  content: Schema.Unknown,
  previewText: Schema.optional(Schema.String),
  baseRevision: Schema.optional(Schema.Number),
  nonEmpty: Schema.optional(Schema.Boolean),
  legacyKey: Schema.optional(Schema.String),
})

export const SidebarDraftImportInput = Schema.Struct({
  legacyKey: Schema.String,
  scope: Scope,
  projectId: Schema.optional(Schema.String),
  groupId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  content: Schema.Unknown,
  previewText: Schema.optional(Schema.String),
  nonEmpty: Schema.optional(Schema.Boolean),
})

export const SidebarDraftAttachmentInput = Schema.Struct({
  source: Schema.Literals(["local", "upload"]),
  path: Schema.optional(Schema.String),
  filename: Schema.optional(Schema.String),
  mime: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  dataBase64: Schema.optional(Schema.String),
})

export const SidebarSubmission = Schema.Struct({
  id: Schema.String,
  draftId: Schema.optional(Schema.String),
  draftRevision: Schema.optional(Schema.Number),
  scope: Scope,
  sidebarProjectId: Schema.String,
  targetGroupId: Schema.optional(Schema.String),
  directory: Schema.String,
  firstMessageId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  messageId: Schema.optional(Schema.String),
  state: Schema.Literals([
    "session_created",
    "message_accepted",
    "running",
    "completed",
    "failed",
    "interrupted",
    "aborted",
  ]),
  requestHash: Schema.String,
  errorCode: Schema.optional(Schema.String),
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
})

export const SidebarDraftConsumeInput = Schema.Struct({
  revision: Schema.Number,
  submissionId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
})

export const SidebarDraftConsumeResult = Schema.Struct({
  draft: Schema.optional(SidebarDraft),
})

export const SidebarProjectAssociateInput = Schema.Struct({
  path: Schema.String,
})

export const SidebarProjectRelocateInput = Schema.Struct({
  path: Schema.String,
})

export const SidebarProjectUpdateInput = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
})

export const SidebarProjectReorderInput = Schema.Struct({
  zone: Schema.Literals(["pinned", "normal"]),
  ids: Schema.Array(Schema.String),
})

export const SidebarProjectAssociateResult = Schema.Struct({
  status: Schema.Literals(["created", "existing", "hidden"]),
  project: SidebarProject,
})

export const SidebarProjectReorderResult = Schema.Struct({
  zone: Schema.Literals(["pinned", "normal"]),
  ids: Schema.Array(Schema.String),
})

export const SidebarGroupCreateInput = Schema.Struct({
  projectId: Schema.String,
  scope: Scope,
  name: Schema.String,
})

export const SidebarGroupRenameInput = Schema.Struct({
  projectId: Schema.String,
  scope: Scope,
  name: Schema.String,
})

export const SidebarGroupReorderInput = Schema.Struct({
  projectId: Schema.String,
  scope: Scope,
  ids: Schema.Array(Schema.String),
})

export const SidebarGroupDissolveInput = Schema.Struct({
  projectId: Schema.String,
  scope: Scope,
})

export const SidebarGroupReorderSessionsInput = Schema.Struct({
  projectId: Schema.String,
  scope: Scope,
  sessionIds: Schema.Array(Schema.String),
})

export const SidebarLegacyProjectOrderInput = Schema.Struct({
  source: Schema.String,
  paths: Schema.Array(Schema.String),
})

export const SidebarLegacyProjectOrderResult = Schema.Struct({
  source: Schema.String,
  skipped: Schema.Boolean,
  imported: Schema.Number,
  created: Schema.Number,
  missing: Schema.Array(Schema.String),
})

export const SidebarSessionGroupInput = Schema.Struct({
  scope: Scope,
  projectId: Schema.String,
  groupId: Schema.NullOr(Schema.String),
})

export const SidebarSessionUpdateInput = Schema.Struct({
  scope: Scope,
  projectId: Schema.String,
  pinned: Schema.optional(Schema.Boolean),
  sortOrder: Schema.optional(Schema.Number),
  archived: Schema.optional(Schema.Boolean),
})

export const SidebarSessionReorderInput = Schema.Struct({
  scope: Scope,
  projectId: Schema.String,
  section: Schema.Literals(["pinned", "scheduled", "recent"]),
  sessionIds: Schema.Array(Schema.String),
})

export const SidebarSessionReorderResult = Schema.Struct({
  sessionIds: Schema.Array(Schema.String),
})

export const SidebarGroupDissolveResult = Schema.Struct({
  groupId: Schema.String,
  sessionIds: Schema.Array(Schema.String),
  draftIds: Schema.Array(Schema.String),
})

export const SidebarSessionGroupResult = Schema.Struct({
  sessionId: Schema.String,
  groupId: Schema.NullOr(Schema.String),
})

export const SidebarGroupReorderResult = Schema.Struct({
  ids: Schema.Array(Schema.String),
})

export const SidebarGroupReorderSessionsResult = Schema.Struct({
  sessionIds: Schema.Array(Schema.String),
})

export const SidebarErrorBody = Schema.Struct({
  name: Schema.Literal("SidebarError"),
  data: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
  }),
})

export type SidebarBootstrap = Schema.Schema.Type<typeof SidebarBootstrap>

export * as SidebarSchema from "./schema"
