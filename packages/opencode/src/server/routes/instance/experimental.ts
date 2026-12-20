import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import * as EffectZod from "@/util/effect-zod"
import { ProviderID, ModelID } from "@/provider/schema"
import { ToolRegistry } from "@/tool/registry"
import { Worktree } from "@/worktree"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { MCP } from "@/mcp"
import { Session } from "@/session/session"
import { Config } from "@/config/config"
import { ConsoleState } from "@/config/console-state"
import { Account } from "@/account/account"
import { AccountID, OrgID } from "@/account/schema"
import { errors } from "../../error"
import { lazy } from "@/util/lazy"
import { Effect, Option } from "effect"
import { Agent } from "@/agent/agent"
import { jsonRequest, runRequest } from "./trace"
import { runtimeEnabled, runtimesForDirectory } from "@/runtime/service"
import { mergeRuntimeSessions } from "@/runtime/session-view"

const ConsoleOrgOption = z.object({
  accountID: z.string(),
  accountEmail: z.string(),
  accountUrl: z.string(),
  orgID: z.string(),
  orgName: z.string(),
  active: z.boolean(),
})

const ConsoleOrgList = z.object({
  orgs: z.array(ConsoleOrgOption),
})

const ConsoleSwitchBody = z.object({
  accountID: z.string(),
  orgID: z.string(),
})

const QueryBoolean = z.union([
  z.preprocess((value) => (value === "true" ? true : value === "false" ? false : value), z.boolean()),
  z.enum(["true", "false"]),
])

function queryBoolean(value: z.infer<typeof QueryBoolean> | undefined) {
  if (value === undefined) return
  return value === true || value === "true"
}

const AgentPresetDrift = z.object({
  allowlist: z.array(z.string()),
  catalog: z.array(z.string()),
  missing: z.array(z.string()),
  stale: z.array(z.string()),
})

const PresetDriftResponse = z.object({
  started: z.boolean(),
  drift: AgentPresetDrift.nullable(),
})

const RuntimeError = z.object({
  error: z.object({ name: z.string(), code: z.string(), message: z.string().optional() }),
})

// Same envelope and message as the M10-0-4 runtime surface (`./runtime.ts`,
// which is not imported here): a client cannot tell the two guards apart.
const presetDriftDisabled = () => ({
  error: {
    name: "RuntimeDisabled",
    code: "runtime/disabled",
    message: "the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)",
  },
})

// A fixed body on purpose: the control-plane failure (route, bridge, token) is
// not echoed, so a diagnostic cannot leak the handshake of the DSH child.
const presetDriftUnavailable = () => ({
  error: {
    name: "RuntimeControlPlaneUnavailable",
    code: "runtime/control-plane",
    message: "the DeepSeek Harness control plane did not answer the preset drift probe",
  },
})

export const ExperimentalRoutes = lazy(() =>
  new Hono()
    .get(
      "/console",
      describeRoute({
        summary: "Get active Console provider metadata",
        description: "Get the active Console org name and the set of provider IDs managed by that Console org.",
        operationId: "experimental.console.get",
        responses: {
          200: {
            description: "Active Console provider metadata",
            content: {
              "application/json": {
                schema: resolver(ConsoleState.zod),
              },
            },
          },
        },
      }),
      async (c) =>
        jsonRequest("ExperimentalRoutes.console.get", c, function* () {
          const config = yield* Config.Service
          const account = yield* Account.Service
          const [state, groups] = yield* Effect.all([config.getConsoleState(), account.orgsByAccount()], {
            concurrency: "unbounded",
          })
          return {
            ...state,
            switchableOrgCount: groups.reduce((count, group) => count + group.orgs.length, 0),
          }
        }),
    )
    .get(
      "/console/orgs",
      describeRoute({
        summary: "List switchable Console orgs",
        description: "Get the available Console orgs across logged-in accounts, including the current active org.",
        operationId: "experimental.console.listOrgs",
        responses: {
          200: {
            description: "Switchable Console orgs",
            content: {
              "application/json": {
                schema: resolver(ConsoleOrgList),
              },
            },
          },
        },
      }),
      async (c) =>
        jsonRequest("ExperimentalRoutes.console.listOrgs", c, function* () {
          const account = yield* Account.Service
          const [groups, active] = yield* Effect.all([account.orgsByAccount(), account.active()], {
            concurrency: "unbounded",
          })
          const info = Option.getOrUndefined(active)
          const orgs = groups.flatMap((group) =>
            group.orgs.map((org) => ({
              accountID: group.account.id,
              accountEmail: group.account.email,
              accountUrl: group.account.url,
              orgID: org.id,
              orgName: org.name,
              active: !!info && info.id === group.account.id && info.active_org_id === org.id,
            })),
          )
          return { orgs }
        }),
    )
    .post(
      "/console/switch",
      describeRoute({
        summary: "Switch active Console org",
        description: "Persist a new active Console account/org selection for the current local OpenCode state.",
        operationId: "experimental.console.switchOrg",
        responses: {
          200: {
            description: "Switch success",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      validator("json", ConsoleSwitchBody),
      async (c) =>
        jsonRequest("ExperimentalRoutes.console.switchOrg", c, function* () {
          const body = c.req.valid("json")
          const account = yield* Account.Service
          yield* account.use(AccountID.make(body.accountID), Option.some(OrgID.make(body.orgID)))
          return true
        }),
    )
    .get(
      "/tool/ids",
      describeRoute({
        summary: "List tool IDs",
        description:
          "Get a list of all available tool IDs, including both built-in tools and dynamically registered tools.",
        operationId: "tool.ids",
        responses: {
          200: {
            description: "Tool IDs",
            content: {
              "application/json": {
                schema: resolver(z.array(z.string()).meta({ ref: "ToolIDs" })),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) =>
        jsonRequest("ExperimentalRoutes.tool.ids", c, function* () {
          const registry = yield* ToolRegistry.Service
          return yield* registry.ids()
        }),
    )
    .get(
      "/tool",
      describeRoute({
        summary: "List tools",
        description:
          "Get a list of available tools with their JSON schema parameters for a specific provider and model combination.",
        operationId: "tool.list",
        responses: {
          200: {
            description: "Tools",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .array(
                      z
                        .object({
                          id: z.string(),
                          description: z.string(),
                          parameters: z.any(),
                        })
                        .meta({ ref: "ToolListItem" }),
                    )
                    .meta({ ref: "ToolList" }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z.object({
          provider: z.string(),
          model: z.string(),
        }),
      ),
      async (c) => {
        const { provider, model } = c.req.valid("query")
        const tools = await runRequest(
          "ExperimentalRoutes.tool.list",
          c,
          Effect.gen(function* () {
            const agents = yield* Agent.Service
            const registry = yield* ToolRegistry.Service
            return yield* registry.tools({
              providerID: ProviderID.make(provider),
              modelID: ModelID.make(model),
              agent: yield* agents.get(yield* agents.defaultAgent()),
            })
          }),
        )
        return c.json(
          tools.map((t) => ({
            id: t.id,
            description: t.description,
            parameters: EffectZod.toJsonSchema(t.parameters),
          })),
        )
      },
    )
    .post(
      "/worktree",
      describeRoute({
        summary: "Create worktree",
        description: "Create a new git worktree for the current project and run any configured startup scripts.",
        operationId: "worktree.create",
        responses: {
          200: {
            description: "Worktree created",
            content: {
              "application/json": {
                schema: resolver(Worktree.Info.zod),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Worktree.CreateInput.zod.optional()),
      async (c) =>
        jsonRequest("ExperimentalRoutes.worktree.create", c, function* () {
          const body = c.req.valid("json")
          const svc = yield* Worktree.Service
          return yield* svc.create(body)
        }),
    )
    .get(
      "/worktree",
      describeRoute({
        summary: "List worktrees",
        description: "List all sandbox worktrees for the current project.",
        operationId: "worktree.list",
        responses: {
          200: {
            description: "List of worktree directories",
            content: {
              "application/json": {
                schema: resolver(z.array(z.string())),
              },
            },
          },
        },
      }),
      async (c) =>
        jsonRequest("ExperimentalRoutes.worktree.list", c, function* () {
          const svc = yield* Project.Service
          return yield* svc.sandboxes(Instance.project.id)
        }),
    )
    .delete(
      "/worktree",
      describeRoute({
        summary: "Remove worktree",
        description: "Remove a git worktree and delete its branch.",
        operationId: "worktree.remove",
        responses: {
          200: {
            description: "Worktree removed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Worktree.RemoveInput.zod),
      async (c) =>
        jsonRequest("ExperimentalRoutes.worktree.remove", c, function* () {
          const body = c.req.valid("json")
          const worktree = yield* Worktree.Service
          const project = yield* Project.Service
          yield* worktree.remove(body)
          yield* project.removeSandbox(Instance.project.id, body.directory)
          return true
        }),
    )
    .post(
      "/worktree/reset",
      describeRoute({
        summary: "Reset worktree",
        description: "Reset a worktree branch to the primary default branch.",
        operationId: "worktree.reset",
        responses: {
          200: {
            description: "Worktree reset",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Worktree.ResetInput.zod),
      async (c) =>
        jsonRequest("ExperimentalRoutes.worktree.reset", c, function* () {
          const body = c.req.valid("json")
          const svc = yield* Worktree.Service
          yield* svc.reset(body)
          return true
        }),
    )
    .get(
      "/session",
      describeRoute({
        summary: "List sessions",
        description:
          "Get a list of all OpenCode sessions across projects, sorted by most recently updated. Archived sessions are excluded by default.",
        operationId: "experimental.session.list",
        responses: {
          200: {
            description: "List of sessions",
            content: {
              "application/json": {
                schema: resolver(Session.GlobalInfo.zod.array()),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
          roots: QueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: z.coerce
            .number()
            .optional()
            .meta({ description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)" }),
          cursor: z
            .string()
            .optional()
            .meta({
              description: "Opaque cursor returned by the previous page (composite of timestamp and session id)",
            }),
          search: z.string().optional().meta({ description: "Filter sessions by title (case-insensitive)" }),
          limit: z.coerce.number().optional().meta({ description: "Maximum number of sessions to return" }),
          archived: QueryBoolean.optional().meta({ description: "Include archived sessions (default false)" }),
          agent: z.string().optional().meta({ description: "Filter sessions by agent name" }),
          studio_mode: z.enum(["conversation", "board"]).optional(),
          pinned: QueryBoolean.optional().meta({ description: "Only return pinned sessions" }),
          grouped: QueryBoolean.optional().meta({ description: "Only return sessions that belong to a group" }),
          order: z.enum(["updated", "sort_order"]).optional().meta({
            description:
              "Page ordering. Default (updated): most recently updated first. sort_order: the sidebar's recent-list display order (manual sort_order first, then most recently updated) — required for clients that display sort_order-first, so later pages never rank above already-shown sessions.",
          }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const limit = query.limit ?? 100
        const sessions: Session.GlobalInfo[] = []
        for await (const session of Session.listGlobal({
          directory: query.directory,
          roots: queryBoolean(query.roots),
          start: query.start,
          cursor: query.cursor,
          order: query.order === "sort_order" ? "sort_order" : undefined,
          search: query.search,
          limit: limit + 1,
          archived: queryBoolean(query.archived),
          agent: query.agent,
          studio_mode: query.studio_mode,
          pinned: queryBoolean(query.pinned) ?? undefined,
          grouped: queryBoolean(query.grouped) ?? undefined,
        })) {
          sessions.push(session)
        }
        // DSH sessions join the same list (the sidebar's recent list uses this
        // endpoint, so without the merge a runtime session never appears).
        const merged =
          runtimeEnabled()
            ? await mergeRuntimeSessions(sessions, {
                directory: query.directory,
                search: query.search,
                roots: queryBoolean(query.roots),
                // The in-tree query already fetched `limit + 1` rows to detect a
                // next page; the runtime merge must keep that extra row too, or
                // `hasMore` below can never be true in DSH mode.
                limit: limit + 1,
                ...(query.archived === undefined ? {} : { archived: queryBoolean(query.archived) }),
                ...(query.pinned === undefined ? {} : { pinned: queryBoolean(query.pinned) ?? undefined }),
                ...(query.order === undefined ? {} : { order: query.order }),
                ...(query.studio_mode === undefined ? {} : { studioMode: query.studio_mode }),
              })
            : sessions
        const hasMore = merged.length > limit
        const list = hasMore ? merged.slice(0, limit) : merged
        if (hasMore && list.length > 0) {
          const last = list[list.length - 1]
          c.header(
            "x-next-cursor",
            query.order === "sort_order"
              ? `${last.sort_order}:${last.time.updated}:${last.id}`
              : `${last.time.updated}:${last.id}`,
          )
        }
        return c.json(list)
      },
    )
    .get(
      "/resource",
      describeRoute({
        summary: "Get MCP resources",
        description: "Get all available MCP resources from connected servers. Optionally filter by name.",
        operationId: "experimental.resource.list",
        responses: {
          200: {
            description: "MCP resources",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), MCP.Resource.zod)),
              },
            },
          },
        },
      }),
      async (c) =>
        jsonRequest("ExperimentalRoutes.resource.list", c, function* () {
          const mcp = yield* MCP.Service
          return yield* mcp.resources()
        }),
    )
    .get(
      "/runtime/preset-drift",
      describeRoute({
        summary: "Agent preset drift (read-only diagnostic)",
        description:
          "Drift between the profile's delegation allowlist and the live OctoAgent agent catalog (R-44 / R-147): `missing` agents are not selectable for delegation until the runtime restarts. Read-only — it observes a live runtime and never starts one.",
        operationId: "experimental.runtime.presetDrift",
        responses: {
          200: {
            description: "Preset drift",
            content: { "application/json": { schema: resolver(PresetDriftResponse) } },
          },
          502: {
            description: "Control plane unavailable",
            content: { "application/json": { schema: resolver(RuntimeError) } },
          },
          503: {
            description: "Runtime disabled",
            content: { "application/json": { schema: resolver(RuntimeError) } },
          },
        },
      }),
      async (c) => {
        if (!runtimeEnabled()) return c.json(presetDriftDisabled(), 503)
        // Never resolve a runtime here: `getRuntime()` starts a DSH process for
        // a workspace that has none, and a diagnostic must not change what it
        // observes. No live runtime is reported as "not started", not as drift.
        const runtime = runtimesForDirectory(Instance.directory).find((candidate) => candidate.alive)
        if (!runtime) return c.json({ started: false, drift: null })
        const probe = await runtime.control
          .agentPresetDrift()
          .then((drift) => ({ drift }))
          .catch(() => undefined)
        if (!probe) return c.json(presetDriftUnavailable(), 502)
        return c.json({ started: true, drift: probe.drift })
      },
    ),
)
