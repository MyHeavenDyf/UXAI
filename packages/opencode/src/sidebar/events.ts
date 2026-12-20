import { BusEvent } from "@/bus/bus-event"
import { Schema } from "effect"

export const Event = {
  ProjectChanged: BusEvent.define(
    "sidebar.project.changed",
    Schema.Struct({
      projectId: Schema.String,
      action: Schema.String,
    }),
  ),
  GroupChanged: BusEvent.define(
    "sidebar.group.changed",
    Schema.Struct({
      projectId: Schema.String,
      scope: Schema.String,
      groupId: Schema.String,
      action: Schema.String,
    }),
  ),
  MappingChanged: BusEvent.define(
    "sidebar.mapping.changed",
    Schema.Struct({
      projectId: Schema.String,
      scope: Schema.String,
      sessionId: Schema.String,
      groupId: Schema.optional(Schema.String),
      action: Schema.String,
    }),
  ),
  SessionChanged: BusEvent.define(
    "sidebar.session.changed",
    Schema.Struct({
      projectId: Schema.String,
      scope: Schema.String,
      sessionId: Schema.String,
      action: Schema.String,
    }),
  ),
  DraftChanged: BusEvent.define(
    "sidebar.draft.changed",
    Schema.Struct({
      draftId: Schema.String,
      scope: Schema.String,
      projectId: Schema.optional(Schema.String),
      action: Schema.String,
    }),
  ),
  SubmissionChanged: BusEvent.define(
    "sidebar.submission.changed",
    Schema.Struct({
      submissionId: Schema.String,
      state: Schema.String,
    }),
  ),
}

export * as SidebarEvent from "./events"
