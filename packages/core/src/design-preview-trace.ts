import { z } from "zod"
import { checksum } from "./util/encode"

// Providers may reuse tool call IDs across turns. Scope each call to its assistant message.
export function traceKey(value: string, assistantID?: string) {
  return "k_" + (checksum(assistantID ? JSON.stringify([assistantID, value]) : value) ?? "0")
}

export function resourceLibraryName(value: unknown) {
  if (typeof value !== "string") return undefined
  const key = value.toLowerCase().replace(/[-_\s]/g, "")
  if (key === "octoagentdesignresourcelibrary") return "octoAgentDesignResourceLibrary" as const
  if (key === "resourcelibrary") return "resourceLibrary" as const
  return undefined
}

// The panel may show a different label than the command name. Never record other names or labels.
export function skillTraceFields(name: unknown, label?: unknown) {
  return {
    skill: resourceLibraryName(name) ?? resourceLibraryName(label) ?? "other" as const,
    skillKey: typeof name === "string" && name ? traceKey(name) : undefined,
  }
}

const key = z.string().regex(/^k_[a-z0-9]{1,7}$/)
const count = z.number().int().nonnegative()
const tool = z.enum([
  "read", "write", "edit", "glob", "grep", "bash", "skill", "task", "question", "search_tools",
  "webfetch", "websearch", "mcp", "plugin", "other",
])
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
    "import.copy", "import.ready", "import.failed", "tool.return", "tool.persist", "protocol.html", "preview.complete",
    "ui.send", "ui.event", "ui.skip", "ui.open", "ui.tab", "ui.load", "ui.error",
    "skill.insert", "skill.send", "skill.stash", "skill.injected", "skill.call", "skill.done", "skill.failed",
    "skill.alias", "skill.resource_prompt", "skill.read_instructions", "skill.skip",
    "agent.start", "agent.end", "step.start", "step.ready", "model.dispatch", "model.first", "model.retry",
    "model.end", "tool.start", "tool.end", "permission.start", "permission.end", "mcp.response",
    "context.compact", "context.compacted",
  ]),
  tool: tool.optional(),
  action: z.enum([
    "list", "pwd", "search", "copy", "move", "mkdir", "read", "script", "archive", "network", "build",
    "other", "get_design_data", "generate_arkui_dsl", "arkui_dsl_to_arkts", "get_octoagent_design",
  ]).optional(),
  target: z.enum(["skill", "index", "asset", "config", "design", "output", "html", "image", "script", "json", "style", "other"]).optional(),
  pathSource: z.enum(["design", "project_output", "session_output", "placeholder", "other"]).optional(),
  targetKey: key.optional(),
  toolKey: key.optional(),
  branch: key.optional(),
  request: key.optional(),
  parentCall: key.optional(),
  step: count.optional(),
  seq: count.optional(),
  elapsedMs: count.optional(),
  durationMs: count.optional(),
  waitMs: count.optional(),
  parallel: count.optional(),
  deferred: z.boolean().optional(),
  outcome: z.enum(["success", "failure", "denied", "cancelled", "timeout", "interrupted", "compact"]).optional(),
  response: z.enum(["text", "reasoning", "tool"]).optional(),
  exitCode: z.number().int().min(-65535).max(65535).optional(),
  outputBytes: count.optional(),
  truncated: z.boolean().optional(),
  summary: z.object({
    modelRequests: count, retries: count, maxFirstMs: count, tools: count, reads: count, commands: count,
    skills: count, injected: count, mcps: count, polls: count, tasks: count, failures: count, maxParallel: count,
    toolBusyMs: count, slowestMs: count, slowestCall: key.optional(), slowestTool: tool.optional(),
  }).optional(),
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
    "read_failed", "file_not_found", "permission_denied", "not_directory",
    "other_tool", "aborted", "invalid_request", "root_mismatch", "unsupported_input",
    "unknown_task", "pending", "title_mismatch", "source_missing", "source_mismatch", "invalid_manifest",
    "unsafe_path", "outside_source", "multiple_pages", "missing_part", "not_running", "repeat_guard",
  ]).optional(),
  input: z.enum(["wrapped", "bare", "file", "task", "empty", "other"]).optional(),
  inputCorrected: z.boolean().optional(),
  previewOnly: z.boolean().optional(),
  resultKind: z.enum(["share", "designgit", "converted", "download", "inventory", "other"]).optional(),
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
