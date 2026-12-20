import { Account } from "@/account/account"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { MCP } from "@/mcp"
import { Project } from "@/project/project"
import { Session } from "@/session/session"
import { runtimeEnabled, runtimesForDirectory } from "@/runtime/service"
import { mergeRuntimeSessions } from "@/runtime/session-view"
import { ToolRegistry } from "@/tool/registry"
import * as EffectZod from "@/util/effect-zod"
import { Worktree } from "@/worktree"
import { Effect, Option } from "effect"
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import {
  ConsoleSwitchPayload,
  PresetDriftRuntimeDisabledError,
  PresetDriftUnavailableError,
  SessionListQuery,
  ToolListQuery,
} from "../groups/experimental"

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

export const experimentalHandlers = HttpApiBuilder.group(InstanceHttpApi, "experimental", (handlers) =>
  Effect.gen(function* () {
    const account = yield* Account.Service
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const project = yield* Project.Service
    const registry = yield* ToolRegistry.Service
    const worktreeSvc = yield* Worktree.Service

    const getConsole = Effect.fn("ExperimentalHttpApi.console")(function* () {
      const [state, groups] = yield* Effect.all(
        [config.getConsoleState(), account.orgsByAccount().pipe(Effect.orDie)],
        {
          concurrency: "unbounded",
        },
      )
      return {
        consoleManagedProviders: state.consoleManagedProviders,
        ...(state.activeOrgName ? { activeOrgName: state.activeOrgName } : {}),
        switchableOrgCount: groups.reduce((count, group) => count + group.orgs.length, 0),
      }
    })

    const listConsoleOrgs = Effect.fn("ExperimentalHttpApi.consoleOrgs")(function* () {
      const [groups, active] = yield* Effect.all(
        [account.orgsByAccount().pipe(Effect.orDie), account.active().pipe(Effect.orDie)],
        {
          concurrency: "unbounded",
        },
      )
      const info = Option.getOrUndefined(active)
      return {
        orgs: groups.flatMap((group) =>
          group.orgs.map((org) => ({
            accountID: group.account.id,
            accountEmail: group.account.email,
            accountUrl: group.account.url,
            orgID: org.id,
            orgName: org.name,
            active: !!info && info.id === group.account.id && info.active_org_id === org.id,
          })),
        ),
      }
    })

    const switchConsole = Effect.fn("ExperimentalHttpApi.consoleSwitch")(function* (ctx: {
      payload: typeof ConsoleSwitchPayload.Type
    }) {
      yield* account
        .use(ctx.payload.accountID, Option.some(ctx.payload.orgID))
        .pipe(Effect.catch(() => Effect.fail(new HttpApiError.BadRequest({}))))
      return true
    })

    const tool = Effect.fn("ExperimentalHttpApi.tool")(function* (ctx: { query: typeof ToolListQuery.Type }) {
      const list = yield* registry.tools({
        providerID: ctx.query.provider,
        modelID: ctx.query.model,
        agent: yield* agents.get(yield* agents.defaultAgent()),
      })
      return list.map((item) => ({
        id: item.id,
        description: item.description,
        parameters: EffectZod.toJsonSchema(item.parameters),
      }))
    })

    const toolIDs = Effect.fn("ExperimentalHttpApi.toolIDs")(function* () {
      return yield* registry.ids()
    })

    const worktree = Effect.fn("ExperimentalHttpApi.worktree")(function* () {
      const ctx = yield* InstanceState.context
      return yield* project.sandboxes(ctx.project.id)
    })

    const worktreeCreate = Effect.fn("ExperimentalHttpApi.worktreeCreate")(function* (ctx: {
      payload: Worktree.CreateInput | undefined
    }) {
      return yield* worktreeSvc.create(ctx.payload)
    })

    const worktreeRemove = Effect.fn("ExperimentalHttpApi.worktreeRemove")(function* (input: {
      payload: Worktree.RemoveInput
    }) {
      const ctx = yield* InstanceState.context
      yield* worktreeSvc.remove(input.payload)
      yield* project.removeSandbox(ctx.project.id, input.payload.directory)
      return true
    })

    const worktreeReset = Effect.fn("ExperimentalHttpApi.worktreeReset")(function* (ctx: {
      payload: Worktree.ResetInput
    }) {
      yield* worktreeSvc.reset(ctx.payload)
      return true
    })

    const session = Effect.fn("ExperimentalHttpApi.session")(function* (ctx: { query: typeof SessionListQuery.Type }) {
      const limit = ctx.query.limit ?? 100
      const sessions = Array.from(
        Session.listGlobal({
          directory: ctx.query.directory,
          roots: ctx.query.roots,
          start: ctx.query.start,
          cursor: ctx.query.cursor,
          order: ctx.query.order === "sort_order" ? "sort_order" : undefined,
          search: ctx.query.search,
          limit: limit + 1,
          archived: ctx.query.archived,
          agent: ctx.query.agent,
          studio_mode: ctx.query.studio_mode,
          pinned: ctx.query.pinned,
          grouped: ctx.query.grouped,
        }),
      )
      // DSH sessions join the same list (sidebar "recent" uses this endpoint).
      const merged =
        runtimeEnabled()
          ? yield* Effect.promise(() =>
              mergeRuntimeSessions(sessions, {
                directory: ctx.query.directory,
                search: ctx.query.search,
                roots: ctx.query.roots,
                // Keep the extra row the in-tree query fetched for next-page
                // detection; otherwise DSH mode never emits a cursor.
                limit: limit + 1,
                ...(ctx.query.archived === undefined ? {} : { archived: ctx.query.archived }),
                ...(ctx.query.pinned === undefined ? {} : { pinned: ctx.query.pinned }),
                ...(ctx.query.order === undefined ? {} : { order: ctx.query.order }),
                ...(ctx.query.studio_mode === undefined ? {} : { studioMode: ctx.query.studio_mode }),
              }),
            )
          : sessions
      const list = merged.length > limit ? merged.slice(0, limit) : merged
      return HttpServerResponse.jsonUnsafe(list, {
        headers:
          merged.length > limit && list.length > 0
            ? {
                "x-next-cursor":
                  ctx.query.order === "sort_order"
                    ? `${list[list.length - 1].sort_order}:${list[list.length - 1].time.updated}:${list[list.length - 1].id}`
                    : `${list[list.length - 1].time.updated}:${list[list.length - 1].id}`,
              }
            : undefined,
      })
    })

    const resource = Effect.fn("ExperimentalHttpApi.resource")(function* () {
      return yield* mcp.resources()
    })

    const runtimePresetDrift = Effect.fn("ExperimentalHttpApi.runtimePresetDrift")(function* () {
      if (!runtimeEnabled())
        return yield* Effect.fail(new PresetDriftRuntimeDisabledError({ error: presetDriftDisabled().error }))
      const context = yield* InstanceState.context
      // Never resolve a runtime here: `getRuntime()` starts a DSH process for a
      // workspace that has none, and a diagnostic must not change what it
      // observes. No live runtime is reported as "not started", not as drift.
      const runtime = runtimesForDirectory(context.directory).find((candidate) => candidate.alive)
      if (!runtime) return { started: false, drift: null }
      const probe = yield* Effect.promise(() =>
        runtime.control
          .agentPresetDrift()
          .then((drift) => ({ drift }))
          .catch(() => undefined),
      )
      if (!probe) return yield* Effect.fail(new PresetDriftUnavailableError({ error: presetDriftUnavailable().error }))
      return { started: true, drift: probe.drift }
    })

    return handlers
      .handle("console", getConsole)
      .handle("consoleOrgs", listConsoleOrgs)
      .handle("consoleSwitch", switchConsole)
      .handle("tool", tool)
      .handle("toolIDs", toolIDs)
      .handle("worktree", worktree)
      .handle("worktreeCreate", worktreeCreate)
      .handle("worktreeRemove", worktreeRemove)
      .handle("worktreeReset", worktreeReset)
      .handle("session", session)
      .handle("resource", resource)
      .handle("runtimePresetDrift", runtimePresetDrift)
  }),
)
