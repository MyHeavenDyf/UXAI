import { Slug } from "@opencode-ai/core/util/slug"
import path from "path"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { Decimal } from "decimal.js"
import { type ProviderMetadata, type LanguageModelUsage } from "ai"
import { Flag } from "@opencode-ai/core/flag/flag"
import { InstallationVersion } from "@opencode-ai/core/installation/version"

import { Database } from "@/storage/db"
import { NotFoundError } from "@/storage/storage"
import { eq, and, gte, isNull, desc, like, inArray, lt, or } from "drizzle-orm"
import { SyncEvent } from "../sync"
import { PartTable, SessionTable } from "./session.sql"
import { Storage } from "@/storage/storage"
import * as Log from "@opencode-ai/core/util/log"
import { MessageV2 } from "./message-v2"
import type { InstanceContext } from "../project/instance"
import { InstanceState } from "@/effect/instance-state"
import { Snapshot } from "@/snapshot"
import { ProjectID } from "../project/schema"
import { WorkspaceID } from "../control-plane/schema"
import { SessionID, MessageID, PartID } from "./schema"
import { ModelID, ProviderID } from "@/provider/schema"

import type { Provider } from "@/provider/provider"
import { Permission } from "@/permission"
import { Global } from "@opencode-ai/core/global"
import { Effect, Layer, Option, Context, Schema, Types } from "effect"
import { zod } from "@/util/effect-zod"
import { NonNegativeInt, optionalOmitUndefined, withStatics } from "@/util/schema"
import * as CategoryQuery from "./session-category-query"
import { CATEGORY_VALUES } from "./session-category"
import { SessionRunState } from "./run-state"
import { gcStudioHistoryThumbnails, snapshotSessionMedia } from "@/studio/studio-history-service"
import { SessionTarget } from "@/sidebar/resolver"
import { SidebarDraft } from "@/sidebar/draft"
import { SidebarSubmission } from "@/sidebar/submission"
import { SidebarError } from "@/sidebar/error"
import { SidebarSchema } from "@/sidebar/schema"
import type { SidebarScope } from "@/sidebar/scope"

const log = Log.create({ service: "session" })

const parentTitlePrefix = "New session - "
const childTitlePrefix = "Child session - "

// remove 先停后删的等待上限。见 remove 内注释;数值需覆盖 shell 工具的
// 3s forceKill 窗口,再留出 interrupt 传播余量。
const REMOVE_CANCEL_TIMEOUT = "3 seconds"

function createDefaultTitle(isChild = false) {
  return (isChild ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString()
}

/**
 * 独立子会话的 agent:有 parentID(挂在主对话下,随主对话删除、权限询问走父子树),但**不是**
 * 主对话某一轮回复派出的 task,与主对话并行、自成一条时间线。回退 / 清理 / 分支按「子会话属于
 * 某一轮回复」的口径处理 task 子会话,对它们不适用:
 *  - octo_critic(SPEC-DES-013):make 页「评估 → DMG预审」直接建的评审会话
 *  - octo_critic_fix(SPEC-DES-014):评审报告里勾选问题后,在修改稿上修改的会话
 */
export const DETACHED_CHILD_AGENTS: ReadonlySet<string> = new Set(["octo_critic", "octo_critic_fix"])

export function isDetachedChild(info: { agent?: string | null }) {
  return !!info.agent && DETACHED_CHILD_AGENTS.has(info.agent)
}

export function isDefaultTitle(title: string) {
  return new RegExp(
    `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
  ).test(title)
}

type SessionRow = typeof SessionTable.$inferSelect

export function fromRow(row: SessionRow, category?: string): Info {
  const summary =
    row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
      ? {
          additions: row.summary_additions ?? 0,
          deletions: row.summary_deletions ?? 0,
          files: row.summary_files ?? 0,
          diffs: row.summary_diffs ?? undefined,
        }
      : undefined
  const share = row.share_url ? { url: row.share_url } : undefined
  const revert = row.revert ?? undefined
  return {
    id: row.id,
    slug: row.slug,
    projectID: row.project_id,
    workspaceID: row.workspace_id ?? undefined,
    directory: row.directory,
    path: row.path ?? undefined,
    parentID: row.parent_id ?? undefined,
    forkedFrom: row.forked_from ?? undefined,
    title: row.title,
    agent: row.agent ?? undefined,
    studio_mode: row.studio_mode ?? (row.agent === "octo_studio" ? "conversation" : undefined),
    scope: row.scope ?? "general",
    sidebar_project_id: row.sidebar_project_id ?? undefined,
    category: CATEGORY_VALUES.has(category ?? "") ? (category as Info["category"]) : undefined,
    model: row.model
      ? {
          id: ModelID.make(row.model.id),
          providerID: ProviderID.make(row.model.providerID),
          variant: row.model.variant,
        }
      : undefined,
    version: row.version,
    summary,
    share,
    revert,
    permission: row.permission ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      compacting: row.time_compacting ?? undefined,
      archived: row.time_archived ?? undefined,
    },
    sort_order: row.sort_order,
    pinned: row.pinned === 1,
  }
}

export function toRow(info: Info) {
  return {
    id: info.id,
    project_id: info.projectID,
    workspace_id: info.workspaceID,
    parent_id: info.parentID,
    forked_from: info.forkedFrom,
    slug: info.slug,
    directory: info.directory,
    path: info.path,
    title: info.title,
    agent: info.agent,
    studio_mode: info.studio_mode,
    scope: info.scope,
    sidebar_project_id: info.sidebar_project_id ?? null,
    model: info.model,
    version: info.version,
    share_url: info.share?.url,
    summary_additions: info.summary?.additions,
    summary_deletions: info.summary?.deletions,
    summary_files: info.summary?.files,
    summary_diffs: info.summary?.diffs,
    revert: info.revert ?? null,
    permission: info.permission,
    time_created: info.time.created,
    time_updated: info.time.updated,
    time_compacting: info.time.compacting,
    time_archived: info.time.archived,
  }
}

function getForkedTitle(title: string): string {
  const match = title.match(/^(.+) \(fork #(\d+)\)$/)
  if (match) {
    const base = match[1]
    const num = parseInt(match[2], 10)
    return `${base} (fork #${num + 1})`
  }
  return `${title} (fork #1)`
}

function sessionPath(worktree: string, cwd: string) {
  return path.relative(path.resolve(worktree), cwd).replaceAll("\\", "/")
}

const Summary = Schema.Struct({
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  files: NonNegativeInt,
  diffs: optionalOmitUndefined(Schema.Array(Snapshot.FileDiff)),
})

const Share = Schema.Struct({
  url: Schema.String,
})

// Legacy HTTP accepted negative values here. Keep archive timestamps permissive
// while excluding non-finite values that cannot round-trip through JSON.
export const ArchivedTimestamp = Schema.Finite

const Time = Schema.Struct({
  created: NonNegativeInt,
  updated: NonNegativeInt,
  compacting: optionalOmitUndefined(NonNegativeInt),
  archived: optionalOmitUndefined(ArchivedTimestamp),
})

const Revert = Schema.Struct({
  messageID: MessageID,
  partID: optionalOmitUndefined(PartID),
  snapshot: optionalOmitUndefined(Schema.String),
  diff: optionalOmitUndefined(Schema.String),
})

const Model = Schema.Struct({
  id: ModelID,
  providerID: ProviderID,
  variant: optionalOmitUndefined(Schema.String),
})

export const Info = Schema.Struct({
  id: SessionID,
  slug: Schema.String,
  projectID: ProjectID,
  workspaceID: optionalOmitUndefined(WorkspaceID),
  directory: Schema.String,
  path: optionalOmitUndefined(Schema.String),
  parentID: optionalOmitUndefined(SessionID),
  /** 会话分支(fork)来源:点击「在新对话中继续」创建的会话记录其来源会话。
   *  独立于 parentID(子任务语义,受级联删除影响),源会话删除后分支仍存活。 */
  forkedFrom: optionalOmitUndefined(SessionID),
  summary: optionalOmitUndefined(Summary),
  share: optionalOmitUndefined(Share),
  title: Schema.String,
  agent: optionalOmitUndefined(Schema.String),
  studio_mode: optionalOmitUndefined(Schema.Literals(["conversation", "board"])),
  scope: SidebarSchema.Scope,
  sidebar_project_id: optionalOmitUndefined(Schema.String),
  category: optionalOmitUndefined(Schema.Union([
    Schema.Literal("dev"),
    Schema.Literal("design"),
    Schema.Literal("prototype"),
    Schema.Literal("analysis"),
    Schema.Literal("creative"),
    Schema.Literal("planning"),
    Schema.Literal("subagent"),
  ])),
  model: optionalOmitUndefined(Model),
  version: Schema.String,
  time: Time,
  permission: optionalOmitUndefined(Permission.Ruleset),
  revert: optionalOmitUndefined(Revert),
  sort_order: Schema.Number,
  pinned: Schema.Boolean,
})
  .annotate({ identifier: "Session" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

export const ProjectInfo = Schema.Struct({
  id: ProjectID,
  name: optionalOmitUndefined(Schema.String),
  worktree: Schema.String,
})
  .annotate({ identifier: "ProjectSummary" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ProjectInfo = Types.DeepMutable<Schema.Schema.Type<typeof ProjectInfo>>

export const GlobalInfo = Schema.Struct({
  ...Info.fields,
  project: Schema.NullOr(ProjectInfo),
})
  .annotate({ identifier: "GlobalSession" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type GlobalInfo = Types.DeepMutable<Schema.Schema.Type<typeof GlobalInfo>>

export const CreateInput = Schema.optional(
  Schema.Struct({
    parentID: Schema.optional(SessionID),
    title: Schema.optional(Schema.String),
    agent: Schema.optional(Schema.String),
    studio_mode: Schema.optional(Schema.Literals(["conversation", "board"])),
    studio_creation_id: Schema.optional(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)),
    ),
    model: Schema.optional(Model),
    permission: Schema.optional(Permission.Ruleset),
    workspaceID: Schema.optional(WorkspaceID),
    scope: Schema.optional(SidebarSchema.Scope),
    submissionId: Schema.optional(Schema.String),
    draftId: Schema.optional(Schema.String),
    draftRevision: Schema.optional(Schema.Number),
    firstMessageId: Schema.optional(MessageID),
  }),
).pipe(withStatics((s) => ({ zod: zod(s) })))
export type CreateInput = Types.DeepMutable<Schema.Schema.Type<typeof CreateInput>>

export const ForkInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  /** 新会话标题;缺省沿用 "(fork #N)" 规则 */
  title: Schema.optional(Schema.String),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export const GetInput = SessionID
export const ChildrenInput = SessionID
export const RemoveInput = SessionID
export const SetTitleInput = Schema.Struct({ sessionID: SessionID, title: Schema.String }).pipe(
  withStatics((s) => ({ zod: zod(s) })),
)
export const SetArchivedInput = Schema.Struct({
  sessionID: SessionID,
  time: Schema.optional(ArchivedTimestamp),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export const SetPermissionInput = Schema.Struct({
  sessionID: SessionID,
  permission: Permission.Ruleset,
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export const SetRevertInput = Schema.Struct({
  sessionID: SessionID,
  revert: Schema.optional(Revert),
  summary: Schema.optional(Summary),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export const MessagesInput = Schema.Struct({
  sessionID: SessionID,
  limit: Schema.optional(NonNegativeInt),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type ListInput = {
  directory?: string
  scope?: "project"
  path?: string
  workspaceID?: WorkspaceID
  roots?: boolean
  start?: number
  search?: string
  limit?: number
  category?: string
}

const CreatedEventSchema = Schema.Struct({
  sessionID: SessionID,
  info: Info,
})

const UpdatedShare = Schema.Struct({
  url: Schema.optional(Schema.NullOr(Schema.String)),
})

const UpdatedTime = Schema.Struct({
  created: Schema.optional(Schema.NullOr(NonNegativeInt)),
  updated: Schema.optional(Schema.NullOr(NonNegativeInt)),
  compacting: Schema.optional(Schema.NullOr(NonNegativeInt)),
  archived: Schema.optional(Schema.NullOr(ArchivedTimestamp)),
})

const UpdatedInfo = Schema.Struct({
  id: Schema.optional(Schema.NullOr(SessionID)),
  slug: Schema.optional(Schema.NullOr(Schema.String)),
  projectID: Schema.optional(Schema.NullOr(ProjectID)),
  workspaceID: Schema.optional(Schema.NullOr(WorkspaceID)),
  directory: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.String)),
  parentID: Schema.optional(Schema.NullOr(SessionID)),
  summary: Schema.optional(Schema.NullOr(Summary)),
  share: Schema.optional(UpdatedShare),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  agent: Schema.optional(Schema.NullOr(Schema.String)),
  studio_mode: Schema.optional(Schema.Literals(["conversation", "board"])),
  scope: Schema.optional(Schema.NullOr(SidebarSchema.Scope)),
  sidebar_project_id: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Model)),
  version: Schema.optional(Schema.NullOr(Schema.String)),
  time: Schema.optional(UpdatedTime),
  permission: Schema.optional(Schema.NullOr(Permission.Ruleset)),
  revert: Schema.optional(Schema.NullOr(Revert)),
  sort_order: Schema.optional(Schema.NullOr(Schema.Number)),
  pinned: Schema.optional(Schema.NullOr(Schema.Boolean)),
})

const UpdatedEventSchema = Schema.Struct({
  sessionID: SessionID,
  info: UpdatedInfo,
})

export const Event = {
  Created: SyncEvent.define({
    type: "session.created",
    version: 1,
    aggregate: "sessionID",
    schema: CreatedEventSchema,
  }),
  Updated: SyncEvent.define({
    type: "session.updated",
    version: 1,
    aggregate: "sessionID",
    schema: UpdatedEventSchema,
    busSchema: CreatedEventSchema,
  }),
  Deleted: SyncEvent.define({
    type: "session.deleted",
    version: 1,
    aggregate: "sessionID",
    schema: CreatedEventSchema,
  }),
  Diff: BusEvent.define(
    "session.diff",
    Schema.Struct({
      sessionID: SessionID,
      diff: Schema.Array(Snapshot.FileDiff),
    }),
  ),
  Error: BusEvent.define(
    "session.error",
    Schema.Struct({
      sessionID: Schema.optional(SessionID),
      // Reuses MessageV2.Assistant.fields.error (already Schema.optional) so
      // the derived zod keeps the same discriminated-union shape on the bus.
      error: MessageV2.Assistant.fields.error,
    }),
  ),
}

export function plan(input: { slug: string; time: { created: number } }, instance: InstanceContext) {
  const base = instance.project.vcs
    ? path.join(instance.worktree, ".opencode", "plans")
    : path.join(Global.Path.data, "plans")
  return path.join(base, [input.time.created, input.slug].join("-") + ".md")
}

export const getUsage = (input: {
  model: Provider.Model
  usage: LanguageModelUsage
  metadata?: ProviderMetadata
  estimated?: { input: number; output: number }
}) => {
  const safe = (value: number) => {
    if (!Number.isFinite(value)) return 0
    return value
  }
  const reportedInputTokens = safe(input.usage.inputTokens ?? 0)
  const reportedOutputTokens = safe(input.usage.outputTokens ?? 0)
  const estimatedInputTokens = safe(input.estimated?.input ?? 0)
  const estimatedOutputTokens = safe(input.estimated?.output ?? 0)
  const usedEstimate =
    (reportedInputTokens === 0 && estimatedInputTokens > 0) ||
    (reportedOutputTokens === 0 && estimatedOutputTokens > 0)
  const inputTokens = reportedInputTokens || estimatedInputTokens
  const outputTokens = reportedOutputTokens || estimatedOutputTokens
  if (input.estimated && usedEstimate) {
    log.warn("provider usage missing; using local token estimate", {
      providerID: input.model.providerID,
      modelID: input.model.id,
      input: input.estimated.input,
      output: input.estimated.output,
    })
  }
  const reasoningTokens = safe(input.usage.outputTokenDetails?.reasoningTokens ?? input.usage.reasoningTokens ?? 0)

  const cacheReadInputTokens = safe(
    input.usage.inputTokenDetails?.cacheReadTokens ?? input.usage.cachedInputTokens ?? 0,
  )
  const cacheWriteInputTokens = safe(
    Number(
      input.usage.inputTokenDetails?.cacheWriteTokens ??
        input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
        // google-vertex-anthropic returns metadata under "vertex" key
        // (AnthropicMessagesLanguageModel custom provider key from 'vertex.anthropic.messages')
        input.metadata?.["vertex"]?.["cacheCreationInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["bedrock"]?.["usage"]?.["cacheWriteInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["venice"]?.["usage"]?.["cacheCreationInputTokens"] ??
        0,
    ),
  )

  // AI SDK v6 normalized inputTokens to include cached tokens across all providers
  // (including Anthropic/Bedrock which previously excluded them). Always subtract cache
  // tokens to get the non-cached input count for separate cost calculation.
  const adjustedInputTokens = safe(inputTokens - cacheReadInputTokens - cacheWriteInputTokens)

  const tokens = {
    total: 0,
    input: adjustedInputTokens,
    output: safe(outputTokens - reasoningTokens),
    reasoning: reasoningTokens,
    cache: {
      write: cacheWriteInputTokens,
      read: cacheReadInputTokens,
    },
  }
  tokens.total =
    (!usedEstimate && safe(input.usage.totalTokens ?? 0)) ||
    tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write

  const costInfo =
    input.model.cost?.experimentalOver200K && tokens.input + tokens.cache.read > 200_000
      ? input.model.cost.experimentalOver200K
      : input.model.cost
  return {
    cost: safe(
      new Decimal(0)
        .add(new Decimal(tokens.input).mul(costInfo?.input ?? 0).div(1_000_000))
        .add(new Decimal(tokens.output).mul(costInfo?.output ?? 0).div(1_000_000))
        .add(new Decimal(tokens.cache.read).mul(costInfo?.cache?.read ?? 0).div(1_000_000))
        .add(new Decimal(tokens.cache.write).mul(costInfo?.cache?.write ?? 0).div(1_000_000))
        // TODO: update models.dev to have better pricing model, for now:
        // charge reasoning tokens at the same rate as output tokens
        .add(new Decimal(tokens.reasoning).mul(costInfo?.output ?? 0).div(1_000_000))
        .toNumber(),
    ),
    tokens,
  }
}

export class BusyError extends Error {
  constructor(public readonly sessionID: string) {
    super(`Session ${sessionID} is busy`)
  }
}

export type NotFound = InstanceType<typeof NotFoundError>

export interface Interface {
  readonly list: (input?: ListInput, trace?: { traceId?: string }) => Effect.Effect<Info[]>
  readonly create: (input?: {
    parentID?: SessionID
    title?: string
    agent?: string
    model?: Schema.Schema.Type<typeof Model>
    permission?: Permission.Ruleset
    workspaceID?: WorkspaceID
    scope?: SidebarScope
    submissionId?: string
    draftId?: string
    draftRevision?: number
    firstMessageId?: MessageID
  }) => Effect.Effect<Info>
  readonly fork: (input: { sessionID: SessionID; messageID?: MessageID; title?: string }) => Effect.Effect<Info, NotFound>
  readonly touch: (sessionID: SessionID) => Effect.Effect<void>
  readonly get: (id: SessionID) => Effect.Effect<Info, NotFound>
  readonly setTitle: (input: { sessionID: SessionID; title: string }) => Effect.Effect<void>
  readonly setArchived: (input: { sessionID: SessionID; time?: number }) => Effect.Effect<void>
  readonly setPermission: (input: { sessionID: SessionID; permission: Permission.Ruleset }) => Effect.Effect<void>
  readonly setSortOrder: (input: { sessionID: SessionID; sortOrder: number }) => Effect.Effect<void>
  readonly setPinned: (input: { sessionID: SessionID; pinned: boolean }) => Effect.Effect<void>
  readonly setRevert: (input: {
    sessionID: SessionID
    revert: Info["revert"]
    summary: Info["summary"] | null
  }) => Effect.Effect<void>
  readonly clearRevert: (sessionID: SessionID) => Effect.Effect<void>
  readonly setSummary: (input: { sessionID: SessionID; summary: Info["summary"] }) => Effect.Effect<void>
  readonly diff: (sessionID: SessionID) => Effect.Effect<Snapshot.FileDiff[]>
  readonly messages: (
    input: { sessionID: SessionID; limit?: number },
    trace?: { traceId?: string },
  ) => Effect.Effect<MessageV2.WithParts[]>
  readonly children: (parentID: SessionID) => Effect.Effect<Info[]>
  readonly remove: (sessionID: SessionID) => Effect.Effect<void, NotFound>
  readonly updateMessage: <T extends MessageV2.Info>(msg: T) => Effect.Effect<T>
  readonly removeMessage: (input: { sessionID: SessionID; messageID: MessageID }) => Effect.Effect<MessageID>
  readonly removePart: (input: { sessionID: SessionID; messageID: MessageID; partID: PartID }) => Effect.Effect<PartID>
  readonly getPart: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
  }) => Effect.Effect<MessageV2.Part | undefined>
  readonly updatePart: <T extends MessageV2.Part>(part: T) => Effect.Effect<T>
  readonly updatePartDelta: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
    field: string
    delta: string
  }) => Effect.Effect<void>
  /** Finds the first message matching the predicate, searching newest-first. */
  readonly findMessage: (
    sessionID: SessionID,
    predicate: (msg: MessageV2.WithParts) => boolean,
  ) => Effect.Effect<Option.Option<MessageV2.WithParts>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session") {}

export type Patch = Types.DeepMutable<SyncEvent.Event<typeof Event.Updated>["data"]["info"]>

/**
 * 活跃 touch 的 patch 载荷:bump time.updated 之外,把非置顶会话的 sort_order
 * 归零。侧栏「最近」按 (sort_order asc, time_updated desc) 排序,手动拖拽会给
 * 会话写入 0..N 的具体 sort_order,此后仅 bump time 永远追不上去(比较器先比
 * sort_order,时间只在 sort_order 并列时才参与)。归零让被 touch 的会话回到
 * "活跃层"(与 sort_order=0 的会话并列、靠更新的时间取胜),未被 touch 的手动
 * 排序保持不动;置顶会话的槽位归 pinned 域自管(sort_order -1/0..N + pinned),
 * 不归零,避免发消息打乱置顶区的手动顺序。服务内 Session.touch 与服务外的
 * 调用方(run-state 的 onIdle 轮次结束 touch)共用同一语义。
 */
export function touchPatch(sessionID: SessionID): Patch {
  const at = Date.now()
  return CategoryQuery.getWithCategory(sessionID)?.pinned
    ? { time: { updated: at } }
    : { time: { updated: at }, sort_order: 0 }
}

const db = <T>(fn: (d: Parameters<typeof Database.use>[0] extends (trx: infer D) => any ? D : never) => T) =>
  Effect.sync(() => Database.use(fn))

export const layer: Layer.Layer<
  Service,
  never,
  Bus.Service | Storage.Service | SyncEvent.Service | SessionRunState.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const storage = yield* Storage.Service
    const sync = yield* SyncEvent.Service
    const runstate = yield* SessionRunState.Service

    const createNext = Effect.fn("Session.createNext")(function* (input: {
      id?: SessionID
      title?: string
      agent?: string
      studio_mode?: "conversation" | "board"
      model?: Schema.Schema.Type<typeof Model>
      parentID?: SessionID
      forkedFrom?: SessionID
      workspaceID?: WorkspaceID
      scope?: SidebarScope
      directory: string
      path?: string
      permission?: Permission.Ruleset
    }) {
      const ctx = yield* InstanceState.context
      const target = SessionTarget.resolveSessionTarget({
        agent: input.agent,
        parentID: input.parentID,
        forkedFrom: input.forkedFrom,
        scope: input.scope,
        directory: input.directory,
      })
      const result: Info = {
        id: SessionID.descending(input.id),
        slug: Slug.create(),
        version: InstallationVersion,
        projectID: ctx.project.id,
        directory: input.directory,
        path: input.path,
        workspaceID: input.workspaceID,
        parentID: input.parentID,
        forkedFrom: input.forkedFrom,
        title: input.title ?? createDefaultTitle(!!input.parentID),
        agent: input.agent,
        studio_mode: input.agent === "octo_studio" ? (input.studio_mode ?? "conversation") : undefined,
        scope: target.scope,
        sidebar_project_id: target.sidebarProjectId,
        model: input.model,
        permission: input.permission,
        time: {
          created: Date.now(),
          updated: Date.now(),
        },
        sort_order: 0,
        pinned: false,
      }
      log.info("created", result)

      yield* sync.run(Event.Created, { sessionID: result.id, info: result })

      // 分类写入已并入 session.created projector(同一事务):每次 create 少一次
      // 磁盘级提交。studio/task 等其他入口仍用 CategoryQuery.insertCategory。

      // 不再 legacy 补发 bus.publish(Event.Updated):同步事件总线已发布
      // session.created(ProjectBus→GlobalBus,客户端 reducer 与 TUI 均处理),
      // 双发布 = 每 create 多一整份 stringify+全局帧+回放记录(热点 #3 的
      // create 切面)。标题/状态等更新路径的 session.updated 发布保持不变。

      return result
    })

    const get = Effect.fn("Session.get")(function* (id: SessionID) {
      const info = CategoryQuery.getWithCategory(id)
      if (!info) return yield* Effect.fail(new NotFoundError({ message: `Session not found: ${id}` }))
      return info
    })

    const list = Effect.fn("Session.list")(function* (input?: ListInput, trace?: { traceId?: string }) {
      const ctx = yield* InstanceState.context
      return Array.from(CategoryQuery.listByProjectWithCategory({ projectID: ctx.project.id, ...input }, trace))
    })

    const children = Effect.fn("Session.children")(function* (parentID: SessionID) {
      return CategoryQuery.childrenWithCategory(parentID)
    })

    const remove: Interface["remove"] = Effect.fnUntraced(function* (sessionID: SessionID) {
      const session = yield* get(sessionID)
      try {
        // 先停后删:正在跑的会话(含子会话)若不停,数据删除后模型轮次仍会继续执行
        // (继续烧 token),写入则因 FK 级联缺失而报错丢失。取消收敛依赖各工具
        // 响应 abort(shell kill 最长 3s forceKill),故设超时兜底,超时后照常删除
        // ——残余写入自灭,不差于旧行为。子会话由下方递归 remove 自行停止。
        yield* runstate.cancelIfRunning(sessionID).pipe(Effect.timeout(REMOVE_CANCEL_TIMEOUT), Effect.ignore)
        const kids = yield* children(sessionID)
        for (const child of kids) {
          yield* remove(child.id)
        }

        // 会话删除会级联清理 studio_generation，删除前先把媒体快照到历史表，
        // 这样无论从哪个入口删除会话，历史记录都能保留其媒体。
        // 快照失败会导致级联删除后媒体无法找回（backfill 只读 studio_generation），
        // 因此立即重试三次以扛过瞬时错误（SQLITE_BUSY 由 busy_timeout 处理，
        // 不做固定间隔睡眠，避免在最坏情况下拖慢删除请求）；仍失败则记录带标记
        // 的错误日志便于观测，但不阻断删除。
        if (session.agent === "octo_studio") {
          yield* Effect.try({
            try: () => snapshotSessionMedia(session.directory, sessionID),
            catch: (e) => e,
          }).pipe(
            Effect.retry({ times: 3 }),
            Effect.catch((e) =>
              Effect.sync(() =>
                log.error("studio history snapshot failed before session delete", {
                  event: "studio.history.snapshot_failed",
                  sessionID,
                  directory: session.directory,
                  error: e instanceof Error ? e.message : String(e),
                }),
              ),
            ),
          )
        }

        // `remove` needs to work in all cases, such as a broken
        // sessions that run cleanup. In certain cases these will
        // run without any instance state, so we need to turn off
        // publishing of events in that case
        const hasInstance = yield* InstanceState.directory.pipe(
          Effect.as(true),
          Effect.catchCause(() => Effect.succeed(false)),
        )

        yield* sync.run(Event.Deleted, { sessionID, info: session }, { publish: hasInstance })
        yield* sync.remove(sessionID)
        // 不要无条件删除 `.octo/<sessionID>/thumbnails`：Studio 历史记录会继续引用
        // 这些缩略图。这里只回收「会话已删且历史中已无该会话任何媒体」的孤儿目录，
        // 避免留到下次进程启动的 backfill 全量扫描才清理（快照失败的兜底仍保留）。
        if (session.agent === "octo_studio") {
          yield* Effect.tryPromise({
            try: () => gcStudioHistoryThumbnails(session.directory, [sessionID]),
            catch: (e) => e,
          }).pipe(Effect.catch((e) => Effect.sync(() => log.error("studio thumbnail gc failed after session delete", { sessionID, error: e }))))
        }
      } catch (e) {
        log.error(e)
      }
    })

    const updateMessage = <T extends MessageV2.Info>(msg: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        yield* sync.run(MessageV2.Event.Updated, { sessionID: msg.sessionID, info: msg })
        return msg
      }).pipe(Effect.withSpan("Session.updateMessage"))

    const updatePart = <T extends MessageV2.Part>(part: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        yield* sync.run(MessageV2.Event.PartUpdated, {
          sessionID: part.sessionID,
          part: structuredClone(part),
          time: Date.now(),
        })
        return part
      }).pipe(Effect.withSpan("Session.updatePart"))

    const getPart: Interface["getPart"] = Effect.fn("Session.getPart")(function* (input) {
      const row = Database.use((db) =>
        db
          .select()
          .from(PartTable)
          .where(
            and(
              eq(PartTable.session_id, input.sessionID),
              eq(PartTable.message_id, input.messageID),
              eq(PartTable.id, input.partID),
            ),
          )
          .get(),
      )
      if (!row) return
      return {
        ...row.data,
        id: row.id,
        sessionID: row.session_id,
        messageID: row.message_id,
      } as MessageV2.Part
    })

    const create = Effect.fn("Session.create")(function* (input?: {
      parentID?: SessionID
      title?: string
      agent?: string
      studio_mode?: "conversation" | "board"
      studio_creation_id?: string
      model?: Schema.Schema.Type<typeof Model>
      permission?: Permission.Ruleset
      workspaceID?: WorkspaceID
      scope?: SidebarScope
      submissionId?: string
      draftId?: string
      draftRevision?: number
      firstMessageId?: MessageID
    }) {
      const ctx = yield* InstanceState.context
      const workspace = yield* InstanceState.workspaceID
      const creationID =
        input?.agent === "octo_studio" && input.studio_mode === "board" && input.studio_creation_id
          ? SessionID.make(`ses_${input.studio_creation_id.replaceAll("-", "")}`)
          : undefined

      let submissionSessionID: SessionID | undefined
      if (input?.submissionId) {
        const target = SessionTarget.resolveSessionTarget({
          agent: input.agent,
          parentID: input.parentID,
          forkedFrom: undefined,
          scope: input.scope,
          directory: ctx.directory,
        })
        if (!target.sidebarProjectId) {
          throw new SidebarError("DRAFT_TARGET_INVALID", "A submission requires a sidebar project target")
        }
        const draft = input.draftId ? SidebarDraft.get(input.draftId) : undefined
        if (input.draftId) {
          if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft does not exist")
          if (input.draftRevision !== undefined && draft.revision !== input.draftRevision) {
            throw new SidebarError("DRAFT_REVISION_CONFLICT", "Draft revision changed before submission")
          }
          if (draft.scope !== target.scope) {
            throw new SidebarError("DRAFT_TARGET_INVALID", "Draft scope does not match the session target")
          }
          if (draft.projectId && draft.projectId !== target.sidebarProjectId) {
            throw new SidebarError("DRAFT_TARGET_INVALID", "Draft project does not match the session target")
          }
        }
        const message = draft
          ? SidebarSubmission.contentFingerprint(draft.content)
          : `first-message:${input.firstMessageId ?? ""}`
        const hash = SidebarSubmission.requestHash({
          directory: ctx.directory,
          scope: target.scope,
          parentID: input.parentID ? String(input.parentID) : undefined,
          agent: input.agent,
          message,
        })
        const submission = SidebarSubmission.open({
          id: input.submissionId,
          draftId: input.draftId,
          draftRevision: input.draftRevision,
          scope: target.scope,
          sidebarProjectId: target.sidebarProjectId,
          targetGroupId: draft?.groupId,
          directory: ctx.directory,
          firstMessageId: input.firstMessageId ? String(input.firstMessageId) : undefined,
          requestHash: hash,
        })
        if (input.draftId) SidebarDraft.bindSubmission(input.draftId, input.submissionId)
        if (submission.sessionId) {
          const attached = CategoryQuery.getWithCategory(SessionID.make(submission.sessionId))
          if (attached) {
            if (attached.directory !== ctx.directory) {
              throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission session belongs to another directory")
            }
            return attached
          }
        }
        submissionSessionID = SessionID.make(`ses_${input.submissionId.replaceAll("-", "")}`)
      }

      const requestedID = creationID ?? submissionSessionID
      const existing = requestedID ? CategoryQuery.getWithCategory(requestedID) : null
      if (existing) {
        if (creationID) {
          if (
            existing.directory !== ctx.directory ||
            existing.agent !== "octo_studio" ||
            existing.studio_mode !== "board"
          )
            throw new Error("画布创建标识不属于当前目录")
          return existing
        }
        if (input?.submissionId) {
          if (existing.directory !== ctx.directory) {
            throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission session belongs to another directory")
          }
          SidebarSubmission.attachSession(input.submissionId, existing.id)
          return existing
        }
      }
      const result = yield* createNext({
        id: requestedID,
        parentID: input?.parentID,
        directory: ctx.directory,
        path: sessionPath(ctx.worktree, ctx.directory),
        title: input?.title,
        agent: input?.agent,
        studio_mode: input?.studio_mode,
        model: input?.model,
        permission: input?.permission,
        workspaceID: input?.workspaceID ?? workspace,
        scope: input?.scope,
      })
      if (input?.submissionId) SidebarSubmission.attachSession(input.submissionId, result.id)
      return result
    })

    /** 截止线元组:消息时间在 fork 复制时原样保留(时间序 = 原始时间序),所有截止比较统一用 (time, id) 元组。 */
    type Boundary = { time: number; id: string }
    const isBefore = (msg: { time: { created: number }; id: string }, boundary: Boundary) =>
      msg.time.created < boundary.time || (msg.time.created === boundary.time && msg.id < boundary.id)

    const fork = Effect.fn("Session.fork")(function* (input: {
      sessionID: SessionID
      messageID?: MessageID
      title?: string
    }) {
      const ctx = yield* InstanceState.context

      const resolveBoundary: (
        sessionID: SessionID,
        messageID: MessageID,
      ) => Effect.Effect<Boundary | undefined, NotFound> = Effect.fn("Session.fork.resolveBoundary")(function* (
        sessionID,
        messageID,
      ) {
        const msgs = yield* messages({ sessionID })
        const found = msgs.find((m) => m.info.id === messageID)
        if (found) return { time: found.info.time.created, id: found.info.id }
        for (const kid of yield* children(sessionID)) {
          const nested = yield* resolveBoundary(kid.id, messageID)
          if (nested) return nested
        }
        return undefined
      })

      /** 深拷贝会话树:Make 对话的可见时间线混排主会话与子会话(task 工具派生)turn,
       *  只 fork 主会话会丢子会话内容、且被复制的 task part 仍引用原子会话(截止线后的
       *  内容照常内联)。因此:先递归 fork 子会话树(拿到 原始→新 映射),再复制本会话
       *  截止线之前的消息,并把 task part 内嵌的子会话引用重写到新子会话。
       *  截止线用 (time, id) 元组统一切所有层级;全部消息落在截止线之后的
       *  子会话连同其子树整个跳过。
       *  独立子会话(octo_critic 等,见 DETACHED_CHILD_AGENTS)与主对话并行,不属于某一轮回复:
       *  发起早于截止线的连同子树整个复制(不截断,否则进行到一半的评审被切成「中断」);
       *  发起晚于截止线的跳过。 */
      const forkTree: (
        srcID: SessionID,
        opts: { parentID?: SessionID; forkedFrom?: SessionID; title?: string; cutoff?: Boundary },
      ) => Effect.Effect<readonly [Info, Map<SessionID, SessionID>], NotFound> = Effect.fn("Session.fork.tree")(function* (
        srcID,
        opts,
      ) {
        const original = yield* get(srcID)
        const cutoff = opts.cutoff
        // 回退指针之后的消息在源会话已逻辑隐藏(物理删除发生在下一条 prompt),分支不应复活它们
        // (回退消息在本会话内,就地解析为元组)
        let revertBoundary: Boundary | undefined
        if (original.revert?.messageID) {
          const msgs0 = yield* messages({ sessionID: srcID })
          const found = msgs0.find((m) => m.info.id === original.revert!.messageID)
          if (found) revertBoundary = { time: found.info.time.created, id: found.info.id }
        }
        const session = yield* createNext({
          directory: ctx.directory,
          path: sessionPath(ctx.worktree, ctx.directory),
          workspaceID: original.workspaceID,
          agent: original.agent,
          parentID: opts.parentID,
          forkedFrom: opts.forkedFrom,
          title: opts.title ?? original.title,
        })

        // 递归 fork 子会话:仅当其有截止线之前的消息(全在其后的连同子树跳过)
        const childMap = new Map<SessionID, SessionID>()
        const kids = yield* children(srcID)
        const skippedKids = new Set<SessionID>()
        for (const kid of kids) {
          if (cutoff) {
            const kidMsgs = yield* messages({ sessionID: kid.id })
            if (!kidMsgs.some((m) => isBefore(m.info, cutoff))) {
              skippedKids.add(kid.id)
              continue
            }
          }
          const [forkedKid] = yield* forkTree(kid.id, {
            parentID: session.id,
            cutoff: isDetachedChild(kid) ? undefined : cutoff,
          })
          childMap.set(kid.id, forkedKid.id)
        }

        const msgs = yield* messages({ sessionID: srcID })
        const idMap = new Map<string, MessageID>()
        for (const msg of msgs) {
          if (cutoff && !isBefore(msg.info, cutoff)) break
          if (revertBoundary && !isBefore(msg.info, revertBoundary)) break
          const newID = MessageID.ascending()
          idMap.set(msg.info.id, newID)

          const parentID = msg.info.role === "assistant" && msg.info.parentID ? idMap.get(msg.info.parentID) : undefined
          const cloned = yield* updateMessage({
            ...msg.info,
            sessionID: session.id,
            id: newID,
            ...(parentID && { parentID }),
          })

          const partIDs = new Map<string, PartID>(msg.parts.map((part) => [part.id, PartID.ascending()]))
          for (const part of msg.parts) {
            const p: MessageV2.Part = {
              ...part,
              id: partIDs.get(part.id)!,
              messageID: cloned.id,
              sessionID: session.id,
            }
            if (p.type === "reasoning" && typeof p.metadata?.leadingTextPartID === "string") {
              const source = partIDs.get(p.metadata.leadingTextPartID)
              if (source) p.metadata = { ...p.metadata, leadingTextPartID: source }
            }
            if (p.type === "compaction" && p.tail_start_id) {
              p.tail_start_id = idMap.get(p.tail_start_id)
            }
            if (p.type === "tool" && (childMap.size > 0 || skippedKids.size > 0)) {
              // task 工具 part 内嵌子会话引用(state.metadata.sessionId 为主源,output 的
              // task_id: 为兜底):已 fork 的重写到新子会话;截止线后被跳过的子会话,
              // 其 task part 整段丢弃——保留会让卡片引用原子会话,把截止线后的内容漏进分支
              const state = { ...(p.state as Record<string, unknown>) }
              const meta = state.metadata as Record<string, unknown> | undefined
              const ref =
                meta && typeof meta.sessionId === "string"
                  ? meta.sessionId
                  : typeof state.output === "string"
                    ? state.output.match(/task_id:\s*(\S+)/)?.[1]
                    : undefined
              if (ref && skippedKids.has(ref as SessionID)) continue
              if (ref && childMap.has(ref as SessionID)) {
                if (meta) state.metadata = { ...meta, sessionId: childMap.get(ref as SessionID)! }
                if (typeof state.output === "string") {
                  state.output = state.output.split(ref).join(childMap.get(ref as SessionID)!)
                }
                ;(p as Record<string, unknown>).state = state
              }
            }
            yield* updatePart(p)
          }
        }
        return [session, childMap] as const
      })

      const original = yield* get(input.sessionID)
      const title = input.title ?? getForkedTitle(original.title)
      const cutoff = input.messageID ? yield* resolveBoundary(input.sessionID, input.messageID) : undefined
      const [session, childMap] = yield* forkTree(input.sessionID, { forkedFrom: original.id, title, cutoff })
      return session
    })

    const patch = (sessionID: SessionID, info: Patch) => sync.run(Event.Updated, { sessionID, info })

    const touch = Effect.fn("Session.touch")(function* (sessionID: SessionID) {
      yield* patch(sessionID, touchPatch(sessionID))
    })

    const setTitle = Effect.fn("Session.setTitle")(function* (input: { sessionID: SessionID; title: string }) {
      yield* patch(input.sessionID, { title: input.title })
    })

    const setArchived = Effect.fn("Session.setArchived")(function* (input: { sessionID: SessionID; time?: number }) {
      yield* patch(input.sessionID, { time: { archived: input.time } })
    })

    const setPermission = Effect.fn("Session.setPermission")(function* (input: {
      sessionID: SessionID
      permission: Permission.Ruleset
    }) {
      yield* patch(input.sessionID, { permission: input.permission, time: { updated: Date.now() } })
    })

    const setSortOrder = Effect.fn("Session.setSortOrder")(function* (input: { sessionID: SessionID; sortOrder: number }) {
      yield* patch(input.sessionID, { sort_order: input.sortOrder })
    })

    const setPinned = Effect.fn("Session.setPinned")(function* (input: { sessionID: SessionID; pinned: boolean }) {
      yield* patch(input.sessionID, { pinned: input.pinned })
    })

    const setRevert = Effect.fn("Session.setRevert")(function* (input: {
      sessionID: SessionID
      revert: Info["revert"]
      summary: Info["summary"] | null
    }) {
      yield* patch(input.sessionID, { summary: input.summary, time: { updated: Date.now() }, revert: input.revert })
    })

    const clearRevert = Effect.fn("Session.clearRevert")(function* (sessionID: SessionID) {
      yield* patch(sessionID, { time: { updated: Date.now() }, revert: null })
    })

    const setSummary = Effect.fn("Session.setSummary")(function* (input: {
      sessionID: SessionID
      summary: Info["summary"]
    }) {
      yield* patch(input.sessionID, { time: { updated: Date.now() }, summary: input.summary })
    })

    const diff = Effect.fn("Session.diff")(function* (sessionID: SessionID) {
      return yield* storage
        .read<Snapshot.FileDiff[]>(["session_diff", sessionID])
        .pipe(Effect.orElseSucceed((): Snapshot.FileDiff[] => []))
    })

    const messages = Effect.fn("Session.messages")(function* (
      input: { sessionID: SessionID; limit?: number },
      trace?: { traceId?: string },
    ) {
      if (input.limit) {
        return MessageV2.page({ sessionID: input.sessionID, limit: input.limit, traceId: trace?.traceId }).items
      }
      return Array.from(MessageV2.stream(input.sessionID)).reverse()
    })

    const removeMessage = Effect.fn("Session.removeMessage")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
    }) {
      yield* sync.run(MessageV2.Event.Removed, {
        sessionID: input.sessionID,
        messageID: input.messageID,
      })
      return input.messageID
    })

    const removePart = Effect.fn("Session.removePart")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
    }) {
      yield* sync.run(MessageV2.Event.PartRemoved, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        partID: input.partID,
      })
      return input.partID
    })

    const updatePartDelta = Effect.fnUntraced(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
      field: string
      delta: string
    }) {
      yield* bus.publish(MessageV2.Event.PartDelta, input)
    })

    /** Finds the first message matching the predicate, searching newest-first. */
    const findMessage = Effect.fn("Session.findMessage")(function* (
      sessionID: SessionID,
      predicate: (msg: MessageV2.WithParts) => boolean,
    ) {
      for (const item of MessageV2.stream(sessionID)) {
        if (predicate(item)) return Option.some(item)
      }
      return Option.none<MessageV2.WithParts>()
    })

    return Service.of({
      list,
      create,
      fork,
      touch,
      get,
      setTitle,
      setArchived,
      setPermission,
      setSortOrder,
      setPinned,
      setRevert,
      clearRevert,
      setSummary,
      diff,
      messages,
      children,
      remove,
      updateMessage,
      removeMessage,
      removePart,
      updatePart,
      getPart,
      updatePartDelta,
      findMessage,
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(Bus.layer),
  Layer.provide(Storage.defaultLayer),
  Layer.provide(SyncEvent.defaultLayer),
  // 与 app-runtime/httpapi 等组合里并列的 SessionRunState.defaultLayer 是同一
  // 模块级 layer 引用,shared memoMap 按 layer 去重后所有消费方共享同一实例
  // (prompt.defaultLayer 对 RunState 的 provide 是同样先例),不会产生双 runner 表。
  Layer.provide(SessionRunState.defaultLayer),
)

function* listByProject(
  input: ListInput & {
    projectID: ProjectID
  },
) {
  const conditions = [eq(SessionTable.project_id, input.projectID)]

  if (input.workspaceID) {
    conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
  }
  if (input.path !== undefined) {
    if (input.path) {
      const conds = [eq(SessionTable.path, input.path), like(SessionTable.path, `${input.path}/%`)]

      conditions.push(
        input.directory
          ? or(...conds, and(isNull(SessionTable.path), eq(SessionTable.directory, input.directory))!)!
          : or(...conds)!,
      )
    }
  } else if (input.scope !== "project" && !Flag.OPENCODE_EXPERIMENTAL_WORKSPACES) {
    if (input.directory) {
      conditions.push(eq(SessionTable.directory, input.directory))
    }
  }
  if (input.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if (input.search) {
    conditions.push(like(SessionTable.title, `%${input.search}%`))
  }

  const limit = input.limit ?? 100

  const rows = Database.use((db) =>
    db
      .select()
      .from(SessionTable)
      .where(and(...conditions))
      .orderBy(desc(SessionTable.time_updated))
      .limit(limit)
      .all(),
  )
  for (const row of rows) {
    yield fromRow(row)
  }
}

export function* listGlobal(input?: {
  directory?: string
  roots?: boolean
  start?: number
  cursor?: string | number
  search?: string
  limit?: number
  archived?: boolean
  agent?: string
  pinned?: boolean
  grouped?: boolean
  studio_mode?: "conversation" | "board"
  order?: "sort_order"
}) {
  yield* CategoryQuery.listGlobalWithCategory(input)
}

export * as Session from "./session"
