import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

export const Scope = Schema.Literals(["make", "insight", "studio", "pattern", "general", "legacy"])

export const SidebarProject = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["default", "linked"]),
  baseProjectId: Schema.String,
  displayName: Schema.optional(Schema.String),
  path: Schema.String,
  pinned: Schema.Boolean,
  position: Schema.Number,
}).annotate({ identifier: "SidebarProject" })

export const SidebarBootstrap = Schema.Struct({
  enabledScopes: Schema.Array(Scope),
  defaultProject: Schema.NullOr(SidebarProject),
  projects: Schema.Array(SidebarProject),
  migration: Schema.Struct({
    state: Schema.Literals(["pending", "running", "done", "failed"]),
  }),
  version: Schema.String,
})
  .annotate({ identifier: "SidebarBootstrap" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type SidebarBootstrap = Schema.Schema.Type<typeof SidebarBootstrap>

export * as SidebarSchema from "./schema"
