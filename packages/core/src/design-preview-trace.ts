import { z } from "zod"
import { checksum } from "./util/encode"

// Providers may reuse tool call IDs across turns. Scope each call to its assistant message.
export function traceKey(value: string, assistantID?: string) {
  return "k_" + (checksum(assistantID ? JSON.stringify([assistantID, value]) : value) ?? "0")
}

// The panel may show a different label than the command name. Never record other names or labels.
export function skillTraceFields(name: unknown, label?: unknown) {
  const identify = (value: unknown) => {
    if (typeof value !== "string") return
    const key = value.toLowerCase().replace(/[-_\s]/g, "")
    if (key === "octoagentdesignresourcelibrary") return "octoAgentDesignResourceLibrary" as const
    if (key === "resourcelibrary") return "resourceLibrary" as const
  }
  return {
    skill: identify(name) ?? identify(label) ?? "other" as const,
    skillKey: typeof name === "string" && name ? traceKey(name) : undefined,
  }
}

const key = z.string().regex(/^k_[a-z0-9]{1,7}$/)
const count = z.number().int().nonnegative()
const errno = z.enum(["ENOENT", "EACCES", "EPERM", "ENOSPC", "EEXIST", "ENOTDIR", "ENAMETOOLONG", "EBUSY", "OTHER"])

export function traceErrno(error: unknown) {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return errno.safeParse(error.code).data ?? "OTHER"
}

// The desktop writes only this projection. No arbitrary strings, paths, tool data or exceptions.
const event = z.object({
  stage: z.enum([
    "desktop.start", "backend.ready", "turn.start", "turn.end", "mcp.start", "mcp.execute", "mcp.poll",
    "mcp.result", "mcp.failed", "import.skip", "import.manifest", "import.source", "import.target",
    "import.copy", "import.ready", "import.failed", "tool.return", "tool.persist", "protocol.html",
    "ui.send", "ui.event", "ui.skip", "ui.open", "ui.tab", "ui.load", "ui.error",
    "skill.insert", "skill.send", "skill.stash", "skill.injected", "skill.call", "skill.done", "skill.failed",
    "skill.alias", "skill.resource_prompt", "skill.read_instructions",
  ]),
  skill: z.enum(["octoAgentDesignResourceLibrary", "resourceLibrary", "other"]).optional(),
  skillKey: key.optional(),
  source: z.enum(["auto", "manual", "selector", "slash", "plan", "unknown", "frontend", "model"]).optional(),
  agent: z.enum(["octo_make", "octo_design", "octo_code", "octo_make_plan", "other"]).optional(),
  session: key.optional(),
  turn: key.optional(),
  call: key.optional(),
  preview: z.string().regex(/^[a-f0-9]{12}$/).optional(),
  scope: z.enum(["project", "session", "missing"]).optional(),
  kind: z.enum(["html", "image"]).optional(),
  reason: z.enum([
    "prompt", "command", "tool_error", "mcp_error", "missing_metadata", "invalid_metadata",
    "missing_entry", "copy_failed", "duplicate", "missing_context", "session_mismatch", "created", "reused",
    "read_failed", "other_tool", "aborted", "invalid_request", "root_mismatch", "unsupported_input",
    "unknown_task", "pending", "title_mismatch", "source_missing", "source_mismatch", "invalid_manifest",
    "unsafe_path", "outside_source", "multiple_pages", "missing_part", "not_running",
  ]).optional(),
  input: z.enum(["wrapped", "bare", "file", "task", "other"]).optional(),
  child: z.boolean().optional(),
  hasRoot: z.boolean().optional(),
  hasTitle: z.boolean().optional(),
  hasList: z.boolean().optional(),
  hasIndex: z.boolean().optional(),
  hasImage: z.boolean().optional(),
  hasPreview: z.boolean().optional(),
  attempt: count.optional(),
  files: count.optional(),
  pages: count.optional(),
  status: count.optional(),
  errno: errno.optional(),
})

export type DesignTraceEvent = z.infer<typeof event>

export function sanitizeDesignTrace(value: unknown): DesignTraceEvent | undefined {
  return event.safeParse(value).data
}
