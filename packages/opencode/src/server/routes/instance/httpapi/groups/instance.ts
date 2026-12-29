import { Agent } from "@/agent/agent"
import { Command } from "@/command"
import { Format } from "@/format"
import { LSP } from "@/lsp/lsp"
import { MemoryItem } from "@/memory/item"
import { Vcs } from "@/project/vcs"
import { Skill } from "@/skill"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { ApiMemoryBadRequestError, ApiNotFoundError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { described } from "./metadata"

const PathInfo = Schema.Struct({
  home: Schema.String,
  state: Schema.String,
  config: Schema.String,
  worktree: Schema.String,
  directory: Schema.String,
}).annotate({ identifier: "Path" })

export const VcsDiffQuery = Schema.Struct({
  mode: Vcs.Mode,
})

// 记忆管理作用域:缺省 project(当前实例目录派生)| personal(跨项目个人记忆)
export const MemoryScopeQuery = Schema.Struct({
  scope: Schema.optional(Schema.Literals(["project", "personal"])),
})

// 列表额外支持 all(项目 + 个人合并)
export const MemoryListQuery = Schema.Struct({
  scope: Schema.optional(Schema.Literals(["project", "personal", "all"])),
})

// 分页列表:q 为搜索词(名称、正文、来源对话标题),limit/offset 为页大小与偏移(条数)
export const MemoryPageQuery = Schema.Struct({
  scope: Schema.optional(Schema.Literals(["project", "personal", "all"])),
  q: Schema.optional(Schema.String),
  limit: Schema.optional(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
  ),
  offset: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
})

export class ApiVcsApplyError extends Schema.ErrorClass<ApiVcsApplyError>("VcsApplyError")(
  {
    name: Schema.Literal("VcsApplyError"),
    data: Schema.Struct({
      message: Schema.String,
      reason: Schema.Literals(["non-git", "not-clean"]),
    }),
  },
  { httpApiStatus: 400 },
) {}

export const InstancePaths = {
  dispose: "/instance/dispose",
  path: "/path",
  vcs: "/vcs",
  vcsStatus: "/vcs/status",
  vcsDiff: "/vcs/diff",
  vcsDiffRaw: "/vcs/diff/raw",
  vcsApply: "/vcs/apply",
  command: "/command",
  agent: "/agent",
  skill: "/skill",
  skillAvailable: "/skill/available",
  lsp: "/lsp",
  formatter: "/formatter",
} as const

export const InstanceApi = HttpApi.make("instance")
  .add(
    HttpApiGroup.make("instance")
      .add(
        HttpApiEndpoint.post("dispose", InstancePaths.dispose, {
          success: described(Schema.Boolean, "Instance disposed"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.dispose",
            summary: "Dispose instance",
            description: "Clean up and dispose the current OpenCode instance, releasing all resources.",
          }),
        ),
        HttpApiEndpoint.get("path", InstancePaths.path, {
          success: PathInfo,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "path.get",
            summary: "Get paths",
            description:
              "Retrieve the current working directory and related path information for the OpenCode instance.",
          }),
        ),
        HttpApiEndpoint.get("vcs", InstancePaths.vcs, {
          success: described(Vcs.Info, "VCS info"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "vcs.get",
            summary: "Get VCS info",
            description:
              "Retrieve version control system (VCS) information for the current project, such as git branch.",
          }),
        ),
        HttpApiEndpoint.get("vcsStatus", InstancePaths.vcsStatus, {
          success: described(Schema.Array(Vcs.FileStatus), "VCS status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "vcs.status",
            summary: "Get VCS status",
            description: "Retrieve changed files in the current working tree without patches.",
          }),
        ),
        HttpApiEndpoint.get("vcsDiff", InstancePaths.vcsDiff, {
          query: VcsDiffQuery,
          success: described(Schema.Array(Vcs.FileDiff), "VCS diff"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "vcs.diff",
            summary: "Get VCS diff",
            description: "Retrieve the current git diff for the working tree or against the default branch.",
          }),
        ),
        HttpApiEndpoint.get("vcsDiffRaw", InstancePaths.vcsDiffRaw, {
          success: described(
            Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/x-diff; charset=utf-8" })),
            "Raw VCS diff",
          ),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "vcs.diff.raw",
            summary: "Get raw VCS diff",
            description: "Retrieve a raw patch for current uncommitted changes.",
          }),
        ),
        HttpApiEndpoint.post("vcsApply", InstancePaths.vcsApply, {
          payload: Vcs.ApplyInput,
          success: described(Vcs.ApplyResult, "VCS patch applied"),
          error: ApiVcsApplyError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "vcs.apply",
            summary: "Apply VCS patch",
            description: "Apply a raw patch to the current working tree.",
          }),
        ),
        HttpApiEndpoint.get("command", InstancePaths.command, {
          success: described(Schema.Array(Command.Info), "List of commands"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "command.list",
            summary: "List commands",
            description: "Get a list of all available commands in the OpenCode system.",
          }),
        ),
        HttpApiEndpoint.get("agent", InstancePaths.agent, {
          success: described(Schema.Array(Agent.Info), "List of agents"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.agents",
            summary: "List agents",
            description: "Get a list of all available AI agents in the OpenCode system.",
          }),
        ),
        HttpApiEndpoint.get("skill", InstancePaths.skill, {
          success: described(Schema.Array(Skill.Info), "List of skills"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.skills",
            summary: "List skills",
            description: "Get a list of all available skills in the OpenCode system.",
          }),
        ),
        HttpApiEndpoint.post("skillRefresh", "/skill/refresh", {
          success: described(Schema.Struct({ success: Schema.Boolean }), "Refresh result"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.skills.refresh",
            summary: "Refresh skills",
            description: "Invalidate skill cache and re-discover skills from disk.",
          }),
        ),
        HttpApiEndpoint.get("skillAvailable", InstancePaths.skillAvailable, {
          query: Schema.Struct({ agent: Schema.String }),
          success: described(Schema.Array(Skill.Info), "Skills available to the agent"),
          error: [ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.skills.available",
            summary: "List skills available to an agent",
            description: "Return the skills available to the given agent — the same filter used for <available_skills> in the prompt. Reflects the latest state after POST /skill/refresh.",
          }),
        ),
        HttpApiEndpoint.get("lsp", InstancePaths.lsp, {
          success: described(Schema.Array(LSP.Status), "LSP server status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "lsp.status",
            summary: "Get LSP status",
            description: "Get LSP server status",
          }),
        ),
        HttpApiEndpoint.get("formatter", InstancePaths.formatter, {
          success: described(Schema.Array(Format.Status), "Formatter status"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "formatter.status",
            summary: "Get formatter status",
            description: "Get formatter status",
          }),
        ),
        HttpApiEndpoint.get("memoryList", "/memory", {
          query: MemoryListQuery,
          success: described(Schema.Array(MemoryItem.Item), "List of memories"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.list",
            summary: "List memories",
            description:
              "List memories sorted by update time: the current project scope (default), the personal cross-project scope (scope=personal), or both merged (scope=all). Secrets are redacted.",
          }),
        ),
        HttpApiEndpoint.get("memoryPage", "/memory/page", {
          query: MemoryPageQuery,
          success: described(MemoryItem.Page, "One page of memories"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.page",
            summary: "List one page of memories",
            description:
              "Return one page of memories sorted by update time (newest first): the current project scope (default), the personal cross-project scope (scope=personal), or both merged (scope=all). Optional q filters by title, content or linked session title (case-insensitive substring). Returns the page items and the total number of matching memories, so the table never has to load every memory. Secrets are redacted.",
          }),
        ),
        HttpApiEndpoint.post("memoryCreate", "/memory", {
          payload: MemoryItem.Input,
          success: described(MemoryItem.Item, "Created memory"),
          error: ApiMemoryBadRequestError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.create",
            summary: "Create a memory",
            description:
              "Create a memory manually (origin=user, protected from later automatic updates and deletion). scope selects the target scope: the current project (default) or the personal cross-project scope.",
          }),
        ),
        HttpApiEndpoint.patch("memoryUpdate", "/memory/topic/:topic", {
          params: { topic: Schema.String },
          query: MemoryScopeQuery,
          payload: MemoryItem.Input,
          success: described(MemoryItem.Item, "Updated memory"),
          error: [ApiMemoryBadRequestError, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.update",
            summary: "Update a memory",
            description:
              "Update the title, content, type, source or linked session of a memory in the given scope (default: current project). The saved memory becomes user-protected. A different body scope moves the memory to that scope.",
          }),
        ),
        HttpApiEndpoint.delete("memoryRemove", "/memory/topic/:topic", {
          params: { topic: Schema.String },
          query: MemoryScopeQuery,
          success: described(Schema.Boolean, "Memory removed"),
          error: [ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.remove",
            summary: "Remove a memory",
            description:
              "Delete a single memory topic from the current project scope (default) or the personal cross-project scope (scope=personal). Tombstoned so it cannot revive.",
          }),
        ),
        HttpApiEndpoint.delete("memoryClear", "/memory", {
          query: MemoryScopeQuery,
          success: described(Schema.Boolean, "Memory cleared"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "memory.clear",
            summary: "Clear memories",
            description:
              "Delete all memory topics of the current project scope (default) or the personal cross-project scope (scope=personal). Returns true on success; returns false (HTTP 200) when clearing failed, e.g. on storage IO errors or when another process held the storage lock until the timeout — data may remain. Callers must treat false as failure.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "instance",
          description: "Experimental HttpApi instance read routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
