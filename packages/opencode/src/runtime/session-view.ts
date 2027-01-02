import { copyFile, mkdir, readdir, readFile, stat } from "node:fs/promises"
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Project } from "@/project/project"
import { ProjectID } from "@/project/schema"
import { SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import { MessageV2 } from "@/session/message-v2"
import { SessionContinue } from "@/session/continue"
import { Snapshot } from "@/snapshot"
import { readSessionDiff } from "./workspace-diff"
import { createSessionRunQueue } from "./session-run-queue"
import { materializeStudioSessionParts } from "@/studio/studio-history-service"
import { messageIDOf, toWithParts } from "./memory"
import { HISTORY_PAGE, collectRuntimeEvents, readSessionEvents } from "./event-log"
import {
  buildMessageViews,
  getProjection,
  refreshSessionProjection,
  setProjectionTitle,
  visibleSessionTitle,
} from "./read-model"
import { buildTraceView } from "./trace-view"
import { MessageOverlay } from "./overlay"
import { SessionMeta } from "./session-meta"
import { removeProjection } from "./read-model"
import { Database } from "@/storage/db"
import { RuntimeTaskTable } from "./task-registry.sql"
import { TaskRegistry } from "./task-registry"
import { and, eq, or } from "drizzle-orm"
import { Dispatch } from "./dispatch"
import { TaskPlan, forgetSessionClaims } from "./task-plan"
import { RuntimeInstances, RuntimeTurns } from "./runtime-registry"
import { runtimeSessionActivity } from "./event-bridge"
import {
  agentInstanceEnrichment,
  agentInstanceFacts,
  agentInstanceFamily,
  agentInstanceID,
  agentInstancePlanFlags,
  buildAgentInstance,
  type AgentInstanceCatalogEntry,
  type AgentInstanceFacts,
} from "./agent-instance"
import { Evidence } from "./evidence"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Todo } from "@/session/todo"
import { Approvals } from "./approval"
import { Questions } from "./question"
import { SubmitReceiptStore, reconcilePendingReceipt, type LogEvent, type PendingPlaceholder } from "./submit-receipt"
import { RuntimeSessionMap, type RuntimeSessionMapping } from "./session-map"
import { engineForNewChild, engineForNewRoot, engineForSession, nativeAgentEnabled } from "./engine"
import { SUBMIT_STOPPING, SubmitGate } from "./submit-gate"
import { continueRecoveryPrompt } from "./continue-recovery"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "runtime-session-view" })

/**
 * How long a session projection is considered fresh for the list path (M6).
 * Without a window every sidebar refresh re-read the event tail of every
 * session; with it, a burst of lists costs one pass.
 */
const LIST_REFRESH_WINDOW_MS = 5_000
import { ControlPlaneError } from "./control"
import type { RuntimeQueueAction, RuntimeTeamTask, RuntimeTeamTasks } from "./control"
import { RUNTIME_SUPPORTED_OPERATIONS } from "./capability"
import type { AgentRuntime } from "./adapter"
import {
  cancelModelRequests,
  forgetSessionOwner,
  getRuntime,
  markRuntimeBusy,
  markRuntimeIdle,
  queuedPromptRoute,
  runningWorkspaces,
  runtimeForPrompt,
  runtimeForSession,
  runtimesForDirectory,
  stopRuntimeEntry,
} from "./service"

type DshListItem = {
  sessionId?: string
  updatedAt?: number
  running?: boolean
  blank?: boolean
  parentSessionId?: string
  origin?: string
  cwd?: string
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/** Options shared by every history/live projection of one DSH session. */
function projectionOptions(directory: string, agent: string | undefined) {
  return {
    directory,
    ...(agent === undefined ? {} : { agent }),
    resolveSessionID: (dshSessionID: string) => RuntimeSessionMap.get(dshSessionID)?.octoSessionID,
  }
}

/** Log the first runtime-start failure once; repeated list calls stay quiet. */
let listWarned = false
function listWarnOnce(message: string) {
  if (listWarned) return
  listWarned = true
  console.warn(`[runtime] session list skipped the DSH runtime: ${message}`)
}

/**
 * Warn once per key: a background projection refresh failing is a different
 * signal from "the runtime did not start", and it must not be swallowed by an
 * earlier runtime-start warning.
 */
const refreshWarned = new Set<string>()
/** Do not re-attempt a failed background start on every single list call. */
const BACKGROUND_START_RETRY_MS = 30_000
const backgroundStartAt = new Map<string, number>()
function refreshWarnOnce(key: string, message: string) {
  // Keyed by the reason as well: a later, different failure must still be
  // reported.
  const full = `${key}:${message}`
  if (refreshWarned.has(full)) return
  refreshWarned.add(full)
  console.warn(`[runtime] background session projection refresh failed (${key}): ${message}`)
}

/** Resolve the OctoAgent project id for one directory, falling back to the global project. */
async function resolveProjectID(directory: string) {
  try {
    return await WithInstance.provide({
      directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const project = yield* Project.Service
            return (yield* project.fromDirectory(directory)).project.id
          }),
        ),
    })
  } catch {
    return ProjectID.global
  }
}

async function ensureMapping(item: DshListItem, directory: string) {
  const dshSessionID = String(item.sessionId)
  const existing = RuntimeSessionMap.get(dshSessionID)
  // The parent link can appear after the child was first seen (a delegated
  // session shows up before the list reports its parent), so it is refreshed
  // on every pass instead of only on creation: plan authorization walks it.
  if (existing) {
    const parent = typeof item.parentSessionId === "string" && item.parentSessionId.length > 0 ? item.parentSessionId : undefined
    const origin = typeof item.origin === "string" && item.origin.length > 0 ? item.origin : undefined
    const parentChanged = parent !== undefined && existing.parentDSHSessionID !== parent
    const originChanged = origin !== undefined && existing.origin !== origin
    if (parentChanged || originChanged) {
      RuntimeSessionMap.upsert({
        ...existing,
        ...(parentChanged ? { parentDSHSessionID: parent } : {}),
        ...(originChanged ? { origin } : {}),
      })
      return RuntimeSessionMap.get(dshSessionID)!
    }
    return existing
  }
  const parentDSHSessionID =
    typeof item.parentSessionId === "string" && item.parentSessionId.length > 0 ? item.parentSessionId : undefined
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory: item.cwd ?? directory,
    engine: engineForNewChild(parentDSHSessionID),
    migrated: false,
    ...(parentDSHSessionID === undefined ? {} : { parentDSHSessionID }),
    ...(typeof item.origin === "string" && item.origin.length > 0 ? { origin: item.origin } : {}),
  })
  // `upsert` writes and returns nothing; read the row back so the caller always
  // works on the persisted mapping.
  return RuntimeSessionMap.get(dshSessionID)!
}

/**
 * Read DSH sessions through the existing product contract (phase 8.4).
 *
 * DSH session ids (`session-1`, …) do not satisfy OctoAgent's `SessionID`
 * format, so the product-facing id is the shadow id from the runtime session
 * map. Everything the session list and the message renderer need is projected
 * into the same shapes the in-tree backend returns, which is what lets the UI
 * stay unaware of the backend.
 */
type SessionInfoInput = {
  projectID: ProjectID
  title: string
  updatedAt: number
  parentDSH?: string
}

/** macOS resolves `/var` to `/private/var`; compare and filter by the real path. */
function realPath(value: string) {
  try {
    return realpathSync(value)
  } catch {
    return value
  }
}

/** One DSH session mapping in the product's `Session.Info` shape. */
function buildSessionInfo(mapping: RuntimeSessionMapping, input: SessionInfoInput): Session.Info {
  const parent = input.parentDSH === undefined ? undefined : RuntimeSessionMap.get(input.parentDSH)
  return {
    id: SessionID.make(mapping.octoSessionID),
    slug: `dsh-${mapping.dshSessionID}`,
    projectID: input.projectID,
    directory: mapping.directory,
    title: input.title,
    version: InstallationVersion,
    time: { created: mapping.createdAt, updated: input.updatedAt },
    sort_order: 0,
    pinned: false,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    ...(mapping.studioMode === undefined ? {} : { studio_mode: mapping.studioMode }),
    ...(mapping.workspaceID === undefined ? {} : { workspaceID: mapping.workspaceID }),
    ...(parent === undefined ? {} : { parentID: SessionID.make(parent.octoSessionID) }),
  } as unknown as Session.Info
}

function visibleRuntimeSessionTitle(
  projection: ReturnType<typeof getProjection>,
  mapping: RuntimeSessionMapping,
  fallback: string,
): string {
  return (
    visibleSessionTitle(projection?.title, projection?.titleLocked === true) ??
    visibleSessionTitle(mapping.title) ??
    fallback
  )
}

/**
 * Create a session on the default runtime (phase 9).
 *
 * The product session id is minted first and used **as the DSH session id**, so
 * the identity mapping is stable from the first prompt: the SDK lazily creates
 * the DSH session on that id. (Creating through `sessionController.create`
 * instead leaves a live agent that the SDK prompt path cannot attach to — it
 * answers `already exists`, and `session/resume` then fails with
 * "already owned by an active write handle".)
 */
export async function createRuntimeSession(input: {
  directory?: string
  title?: string
  agent?: string
  studio_mode?: "conversation" | "board"
  studio_creation_id?: string
  /** Product workspace selected on creation (R-165). */
  workspace?: string
}) {
  const directory = input.directory ?? process.cwd()
  const studioMode = input.agent === "octo_studio" ? (input.studio_mode ?? "conversation") : undefined
  // R-165 (M11-0-5): the Studio board's creation key is idempotent — the same
  // `studio_creation_id` maps to the same product session id on every retry.
  const creationID =
    input.agent === "octo_studio" && input.studio_mode === "board" && input.studio_creation_id
      ? SessionID.make(`ses_${input.studio_creation_id.replaceAll("-", "")}`)
      : undefined
  if (creationID) {
    const existing = RuntimeSessionMap.get(creationID)
    if (existing) {
      if (existing.directory !== directory || existing.agent !== "octo_studio" || existing.studioMode !== "board") {
        throw new Error("画布创建标识不属于当前目录")
      }
      return buildSessionInfo(existing, {
        projectID: await resolveProjectID(directory),
        title: existing.title ?? input.title ?? "New session",
        updatedAt: existing.updatedAt,
      })
    }
  }
  const sessionID = creationID ?? SessionID.descending()
  RuntimeSessionMap.upsert({
    dshSessionID: sessionID,
    octoSessionID: sessionID,
    directory,
    ...(input.agent === undefined ? {} : { agent: input.agent }),
    ...(studioMode === undefined ? {} : { studioMode }),
    ...(input.workspace === undefined ? {} : { workspaceID: input.workspace }),
    ...(input.title === undefined ? {} : { title: input.title }),
    engine: engineForNewRoot(sessionID),
    migrated: false,
  })
  const mapping = RuntimeSessionMap.get(sessionID)!
  // A title the caller supplied is explicit: lock it, or DSH's own title
  // generation overwrites it after the first turn (same rule as a rename).
  if (input.title !== undefined) {
    setProjectionTitle(sessionID, input.title, {
      octoSessionID: sessionID,
      directory,
      ...(input.agent === undefined ? {} : { agent: input.agent }),
      migrated: false,
      createdAt: mapping.createdAt,
    })
  }
  return buildSessionInfo(mapping, {
    projectID: await resolveProjectID(directory),
    title: input.title ?? mapping.title ?? "New session",
    updatedAt: Date.now(),
  })
}

/** Bounded-concurrency helper: at most `limit` tasks in flight. */
async function pooled<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index]!)
    }
  })
  await Promise.all(runners)
  return results
}

export async function listRuntimeSessionInfos(
  options: {
    directory?: string
    search?: string
    limit?: number
    refresh?: "sync" | "background"
    /** Include archived sessions (default false). */
    archived?: boolean
    /** Only pinned sessions. */
    pinned?: boolean
    /** Sidebar order: manual sort_order first, then updated. */
    order?: "updated" | "sort_order"
    /** Studio board / conversation filter (R-165). */
    studioMode?: "conversation" | "board"
  } = {},
) {
  // P1-01: a project-scoped list reads the runtime of that directory (resolved
  // through its symlinks); a global list aggregates the start directory and
  // every workspace that already owns a live runtime, plus persisted mappings
  // for workspaces that are not running (no runtime is started just to list).
  const targets =
    options.directory === undefined
      ? [...new Set([realPath(process.cwd()), ...runningWorkspaces().map(realPath)])]
      : [options.directory]
  const infos: Session.Info[] = []
  const seen = new Set<string>()
  const projectIDs = new Map<string, ProjectID>()

  for (const target of targets) {
    // A fresh install has no top-level `model`, so the DSH runtime cannot start
    // until the composer sends one. Listing must still answer with the product's
    // own sessions instead of failing the whole sidebar (HTTP 500).
    // R-64: one workspace may own several runtimes (one per provider/model).
    // List sessions from each so titles/projections stay fresh for both routes;
    // the product mapping loop below still covers sessions without a process.
    const live = runtimesForDirectory(target)
    if (live.length === 0) {
      // M6: listing must not start a runtime for a directory that has no
      // session to list. The global list covers the process cwd plus every
      // running workspace, so it used to boot a second DSH process (measured
      // ~2s per list) for a directory with nothing in it. Sessions that exist
      // without a process are still listed from their persisted mappings below.
      // A project-scoped list keeps starting the runtime: a directory may hold
      // DSH sessions that have no mapping yet (created by another host, or a
      // mapping table that was rolled back), and only a live runtime can
      // discover them. The global list is the one that used to boot a process
      // per directory, so the guard is limited to it.
      const known = RuntimeSessionMap.list().some((mapping) => realPath(mapping.directory) === realPath(target))
      if (known) {
        const started = await getRuntime(target).catch((error: unknown) => {
          listWarnOnce(String((error as { message?: string } | undefined)?.message ?? error))
          return undefined
        })
        if (started) live.push(started)
      } else if (options.directory !== undefined) {
        // An explicitly requested directory may hold DSH sessions that have no
        // mapping yet (created by another host, or a mapping table that was
        // rolled back) and only a live runtime can discover them. Starting it
        // in the background keeps the answer fast (measured 2.6 s when it was
        // awaited) and the next list picks the discovered sessions up.
        const now = Date.now()
        if ((backgroundStartAt.get(target) ?? 0) + BACKGROUND_START_RETRY_MS > now) continue
        backgroundStartAt.set(target, now)
        void getRuntime(target).catch((error: unknown) => {
          // Its own signal: this path did not skip the list, the background
          // start failed, and it must not be swallowed by an earlier warning.
          refreshWarnOnce(
            `start:${target}`,
            `background runtime start failed: ${String((error as { message?: string } | undefined)?.message ?? error)}`,
          )
        })
      }
    }
    for (const runtime of live) {
      const items = (await runtime.control.listAllSessions()).map((entry) => asRecord(entry) as DshListItem)
      const pending: Array<{ mapping: RuntimeSessionMapping; item: DshListItem; stale: boolean; deferred?: boolean }> = []

      for (const item of items) {
        if (!item.sessionId) continue
        // A blank session holds no turn; DSH keeps one around to reuse for the
        // next conversation, and the product list never showed such rows.
        if (item.blank === true) continue
        const mapping = await ensureMapping(item, target)
        if (realPath(mapping.directory) !== realPath(target)) continue
        const projection = getProjection(mapping.dshSessionID)
        const updatedAt = typeof item.updatedAt === "number" ? item.updatedAt : 0
        // M6: a projection refreshed moments ago is not re-read on the request
        // path — every list used to re-read the event tail of every session,
        // which measured ~2s for a handful of sessions. A session DSH reports
        // as newer than a recently refreshed projection still refreshes, in the
        // background.
        const recentlyRefreshed =
          projection !== undefined && Date.now() - projection.refreshedAt < LIST_REFRESH_WINDOW_MS
        // `refreshedAt === 0` is a title lock written before the first refresh:
        // it has never read the log, so its counters are empty by construction.
        const unread = projection !== undefined && projection.refreshedAt === 0
        pending.push({
          mapping,
          item,
          stale: !projection || unread || (!recentlyRefreshed && projection.updatedAt < updatedAt),
          deferred: !unread && recentlyRefreshed && projection.updatedAt < updatedAt,
        })
      }

      // Refresh policy (review §2.4): projections that do not exist yet are built
      // before answering; stale ones are refreshed in the background when the
      // caller asked for a fast list. Both paths are incremental (tail-only reads),
      // single-flight per session, and bounded in concurrency.
      const refresh = (entry: { mapping: RuntimeSessionMapping; item: DshListItem }) =>
        refreshSessionProjection(runtime.control, {
          dshSessionID: entry.mapping.dshSessionID,
          octoSessionID: entry.mapping.octoSessionID,
          directory: entry.mapping.directory,
          ...(entry.mapping.agent === undefined ? {} : { agent: entry.mapping.agent }),
          migrated: entry.mapping.migrated,
          createdAt: entry.mapping.createdAt,
        })

      const background = options.refresh === "background"
      const now = pending.filter(
        (entry) => entry.stale && (!background || getProjection(entry.mapping.dshSessionID) === undefined),
      )
      const later = pending.filter((entry) => (entry.stale && !now.includes(entry)) || entry.deferred === true)
      await pooled(now, 4, refresh)
      for (const entry of later) {
        void refresh(entry).catch((error: unknown) => {
          refreshWarnOnce(
            entry.mapping.octoSessionID,
            String((error as { message?: string } | undefined)?.message ?? error),
          )
        })
      }

      for (const { mapping, item } of pending) {
        const projection = getProjection(mapping.dshSessionID)
        const updatedAt = typeof item.updatedAt === "number" ? item.updatedAt : 0

        const title = visibleRuntimeSessionTitle(projection, mapping, "DeepSeek Harness session")
        if (options.search !== undefined && !title.toLowerCase().includes(options.search.toLowerCase())) continue

        if (!projectIDs.has(mapping.directory)) projectIDs.set(mapping.directory, await resolveProjectID(mapping.directory))

        const info = buildSessionInfo(mapping, {
          projectID: projectIDs.get(mapping.directory)!,
          title,
          updatedAt: Math.max(updatedAt, projection?.updatedAt ?? 0),
          ...(item.parentSessionId === undefined ? {} : { parentDSH: item.parentSessionId }),
        })
        if (seen.has(info.id)) continue
        seen.add(info.id)
        infos.push(info)
      }

    }
    // A session created through the product exists in the mapping before its
    // first prompt materializes a DSH session; the list must still show it
    // (an empty "new conversation" used to disappear on reload).
    for (const mapping of RuntimeSessionMap.list()) {
      if (realPath(mapping.directory) !== realPath(target)) continue
      if (seen.has(mapping.octoSessionID)) continue
      const projection = getProjection(mapping.dshSessionID)
      const title = visibleRuntimeSessionTitle(projection, mapping, "New session")
      if (options.search !== undefined && !title.toLowerCase().includes(options.search.toLowerCase())) continue
      if (!projectIDs.has(mapping.directory)) projectIDs.set(mapping.directory, await resolveProjectID(mapping.directory))
      const info = buildSessionInfo(mapping, {
        projectID: projectIDs.get(mapping.directory)!,
        title,
        updatedAt: projection?.updatedAt ?? mapping.updatedAt,
      })
      seen.add(info.id)
      infos.push(info)
    }
  }

  if (options.directory === undefined) {
    for (const mapping of RuntimeSessionMap.list()) {
      if (seen.has(mapping.octoSessionID)) continue
      const projection = getProjection(mapping.dshSessionID)
      const title = visibleRuntimeSessionTitle(projection, mapping, "New session")
      if (options.search !== undefined && !title.toLowerCase().includes(options.search.toLowerCase())) continue
      if (!projectIDs.has(mapping.directory)) projectIDs.set(mapping.directory, await resolveProjectID(mapping.directory))
      infos.push(
        buildSessionInfo(mapping, {
          projectID: projectIDs.get(mapping.directory)!,
          title,
          updatedAt: projection?.updatedAt ?? mapping.updatedAt,
        }),
      )
    }
  }

  // Product-side metadata (archive/pin/sort) is applied uniformly to DSH-listed
  // and mapping-only rows.
  const meta = new Map(SessionMeta.list().map((entry) => [entry.dshSessionID, entry]))
  const decorated = infos
    .map((info) => {
      const mapping = RuntimeSessionMap.byOctoSession(info.id)
      const entry = mapping ? meta.get(mapping.dshSessionID) : undefined
      if (!entry) return info
      return {
        ...info,
        pinned: entry.pinned,
        sort_order: entry.sortOrder,
        time: { ...info.time, ...(entry.archivedAt === undefined ? {} : { archived: entry.archivedAt }) },
      } as Session.Info
    })
    .filter((info) => (options.archived === true ? true : info.time.archived === undefined || info.time.archived === null))
    .filter((info) => (options.pinned === true ? info.pinned === true : true))
    .filter((info) => (options.studioMode === undefined ? true : info.studio_mode === options.studioMode))

  decorated.sort((a, b) => {
    if (options.order === "sort_order") {
      const order = (a.sort_order ?? 0) - (b.sort_order ?? 0)
      if (order !== 0) return order
    }
    return b.time.updated - a.time.updated
  })
  return options.limit === undefined ? decorated : decorated.slice(0, options.limit)
}

/**
 * Merge DSH sessions into an in-tree session list (phase 8.4).
 *
 * Both HTTP backends call this, which is what keeps their behaviour aligned:
 * the product sees one list sorted by `time.updated`, with runtime sessions
 * taking part in the same filters as in-tree rows.
 */
export async function mergeRuntimeSessions<T extends { id: string; time: { updated: number }; parentID?: string }>(
  inTree: T[],
  options: {
    directory?: string
    search?: string
    roots?: boolean
    limit?: number
    refresh?: "sync" | "background"
    archived?: boolean
    pinned?: boolean
    order?: "updated" | "sort_order"
    studioMode?: "conversation" | "board"
  } = {},
): Promise<T[]> {
  const runtimeSessions = (await listRuntimeSessionInfos({
    ...(options.directory === undefined ? {} : { directory: options.directory }),
    ...(options.search === undefined ? {} : { search: options.search }),
    // The product list answers from stored projections and refreshes stale ones
    // in the background (review §2.4).
    refresh: options.refresh ?? "background",
    ...(options.archived === undefined ? {} : { archived: options.archived }),
    ...(options.pinned === undefined ? {} : { pinned: options.pinned }),
    ...(options.order === undefined ? {} : { order: options.order }),
    ...(options.studioMode === undefined ? {} : { studioMode: options.studioMode }),
  })) as unknown as T[]
  const roots = options.roots === true ? runtimeSessions.filter((info) => info.parentID === undefined) : runtimeSessions
  const seen = new Set(inTree.map((info) => info.id))
  const merged = [...inTree, ...roots.filter((info) => !seen.has(info.id))].sort(
    (a, b) => b.time.updated - a.time.updated,
  )
  return options.limit === undefined ? merged : merged.slice(0, options.limit)
}

/**
 * One DSH session in the product's `Session.Info` shape, or undefined when it is not a runtime session.
 *
 * Single-row read: this used to answer one row by rebuilding the whole
 * directory list — two `RuntimeSessionMap.list()` scans, a `SessionMeta.list()`
 * scan and a synchronous projection refresh for every stale session of the
 * workspace. It now reads only the rows one session needs and refreshes at
 * most that one projection.
 *
 * Field parity with `listRuntimeSessionInfos({ directory, archived: true })`
 * is the contract, branch by branch:
 * - a runtime that is already live for the workspace is asked for this
 *   session's `listAllSessions` item, and the row is built exactly like the
 *   list's live branch: DSH `updatedAt` (`Math.max` with the projection's),
 *   the item's `parentSessionId`, `ensureMapping` persisting a parent link,
 *   and the "DeepSeek Harness session" title fallback;
 * - anything else (no live runtime, session not listed, `blank`) builds the
 *   list's mapping-only row: stored projection/mapping, the "New session"
 *   fallback and no `parentDSH`;
 * - product metadata (pin / sort / archive) comes from `SessionMeta.get`, the
 *   single-row form of the list's `SessionMeta.list()` decoration, and the
 *   archived filter stays off (a single-session lookup must find an archived
 *   session).
 *
 * Freshness: the same staleness test as the list (`!projection`, an unread
 * projection, or a projection older than DSH's `updatedAt` outside
 * `LIST_REFRESH_WINDOW_MS`) refreshes **this one** projection, so a burst of
 * clicks costs one incremental tail read instead of one per session. The
 * list's `deferred` case — fresh inside the window but behind DSH — is caught
 * up in the background here too.
 *
 * Runtime trade-off: the list path may `await getRuntime(directory)` to
 * discover sessions that have no mapping yet. A single-session read never
 * needs that — `buildSessionInfo` only uses the mapping, the projection and
 * the DSH item — so **no runtime is started here**, not even through
 * `warmRuntime`: a click must not spawn a child process. A stale projection of
 * a workspace with no live runtime is therefore answered from the stored row,
 * and the next list (or the message read, which does resolve a runtime)
 * catches it up.
 */
export async function getRuntimeSessionInfo(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  // The first live runtime of the workspace that lists this session wins, the
  // way the list's `seen` set keeps the first row it built for one id.
  let item: DshListItem | undefined
  let serving: AgentRuntime | undefined
  for (const runtime of runtimesForDirectory(mapping.directory)) {
    // A control-plane failure must not fail a single-row read: the stored
    // mapping/projection still answer it, exactly like the list's mapping-only
    // branch does for a workspace with no live runtime.
    const items = (await runtime.control.listAllSessions().catch(() => [] as unknown[])).map(
      (entry) => asRecord(entry) as DshListItem,
    )
    const found = items.find((entry) => entry.sessionId === mapping.dshSessionID)
    // A blank session holds no turn; the list skips it in its live branch and
    // still shows it from its mapping, which is the branch taken below.
    if (found === undefined || found.blank === true) continue
    item = found
    serving = runtime
    break
  }
  // Same as the list: a parent link a live item reports is persisted before
  // the row is built (`ensureMapping` returns the stored mapping otherwise).
  const current = item === undefined ? mapping : await ensureMapping(item, mapping.directory)
  const stored = getProjection(current.dshSessionID)
  const listed = typeof item?.updatedAt === "number" ? item.updatedAt : 0
  const recentlyRefreshed = stored !== undefined && Date.now() - stored.refreshedAt < LIST_REFRESH_WINDOW_MS
  // `refreshedAt === 0` is a title lock written before the first refresh: it
  // has never read the log, so its counters are empty by construction.
  const unread = stored !== undefined && stored.refreshedAt === 0
  const stale = stored === undefined || unread || (!recentlyRefreshed && stored.updatedAt < listed)
  // The mapping-only branch of the list refreshes nothing, so neither does
  // this read when no live runtime serves the session.
  const refreshThis = (control: AgentRuntime["control"]) =>
    refreshSessionProjection(control, {
      dshSessionID: current.dshSessionID,
      octoSessionID: current.octoSessionID,
      directory: current.directory,
      ...(current.agent === undefined ? {} : { agent: current.agent }),
      migrated: current.migrated,
      createdAt: current.createdAt,
    })
  if (item !== undefined && serving !== undefined && stale) {
    // A failed refresh must not fail the read: `refreshSessionProjection`
    // stamps the row as read, so the stored projection answers and the next
    // list retries.
    await refreshThis(serving.control).catch(() => undefined)
  }
  // A projection refreshed inside the freshness window that DSH still reports
  // as older is the list's `deferred` case: it is caught up in the background
  // and this answer keeps the stored counters, exactly like the list does.
  if (
    item !== undefined &&
    serving !== undefined &&
    stored !== undefined &&
    !unread &&
    recentlyRefreshed &&
    stored.updatedAt < listed
  ) {
    void refreshThis(serving.control).catch((error: unknown) => {
      refreshWarnOnce(
        current.octoSessionID,
        String((error as { message?: string } | undefined)?.message ?? error),
      )
    })
  }
  // Read after the refresh, like the list does when it builds its rows.
  const projection = getProjection(current.dshSessionID)
  const projectID = await resolveProjectID(current.directory)
  const info =
    item === undefined
      ? buildSessionInfo(current, {
          projectID,
          title: visibleRuntimeSessionTitle(projection, current, "New session"),
          updatedAt: projection?.updatedAt ?? current.updatedAt,
        })
      : buildSessionInfo(current, {
          projectID,
          title: visibleRuntimeSessionTitle(projection, current, "DeepSeek Harness session"),
          updatedAt: Math.max(listed, projection?.updatedAt ?? 0),
          ...(item.parentSessionId === undefined ? {} : { parentDSH: item.parentSessionId }),
        })
  const entry = SessionMeta.get(current.dshSessionID)
  if (!entry) return info
  return {
    ...info,
    pinned: entry.pinned,
    sort_order: entry.sortOrder,
    time: { ...info.time, ...(entry.archivedAt === undefined ? {} : { archived: entry.archivedAt }) },
  } as Session.Info
}

/**
 * Full event history, read in bounded pages.
 *
 * The old implementation asked for 100,000 events in one call, which silently
 * truncated longer sessions (sixth review P1-02). Reading in pages removes the
 * ceiling; paged *message* requests use the tail window below.
 */
export async function getRuntimeSessionMessages(octoSessionID: string): Promise<MessageV2.WithParts[] | undefined> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const events = await collectRuntimeEvents(runtime.control, mapping.dshSessionID)
  // P0-03: product-side edits/deletes/reverts are display-only overlay rows.
  return MessageOverlay.apply(
    octoSessionID,
    toWithParts(events, octoSessionID, projectionOptions(mapping.directory, mapping.agent)),
  )
}

const timeOf = (row: MessageV2.WithParts) => row.info.time.created

/**
 * Smallest tail window a page read starts from when it has no cursor.
 *
 * A turn is a handful of events (user message, request header, assistant
 * message, tool call/result), so 200 events already cover a `limit: 20` page
 * of an ordinary session in one read, where the old fixed 5,000-event window
 * paid a cross-process HTTP round trip plus a full JSON parse of 5,001 events
 * to keep 20 rows.
 */
const MIN_PAGE_WINDOW = 200

/**
 * Hard ceiling of the tail window, in events.
 *
 * Sparse histories used to double until the window reached seq 0, i.e. the whole
 * log — one page of a 100k-event session could read all of it. The ceiling keeps
 * that pathological case bounded.
 *
 * It must stay well above what one page can legitimately need, because reaching
 * it answers with `more=false` and silently hides older history. The persisted
 * log carries no token deltas (those are live `agent/assistant-stream` frames,
 * `events.ts` `fromAssistantStreamFrame`), so a turn is `turn/start` +
 * `user/message` + `request/header` + one `tool/call` + `tool/result` pair per
 * tool + `assistant/message` + `turn/end`. A page of `limit` rows is at most
 * `limit` turns, so even 200 tool calls per turn stay under 100k events.
 */
const MAX_PAGE_WINDOW_EVENTS = 100_000

/**
 * L-03: whether the tail window must grow before this page can be answered.
 *
 * The decision has to use the rows that survive the `before` filter. A window
 * anchored at the tail can hold plenty of rows newer than the cursor and still
 * contain no older row, which answered "no more history" while older events
 * existed — the reason a long session could not reach its earliest messages.
 */
export function pageWindowNeedsGrowth(input: {
  olderRows: number
  limit: number
  from: number
  windowSize: number
}) {
  if (input.olderRows > input.limit) return false
  if (input.from === 0) return false
  return input.windowSize < MAX_PAGE_WINDOW_EVENTS
}

/**
 * One page of a DSH session's history, with the same cursor semantics as the
 * in-tree reader: `before` is an opaque cursor over `(time, id)`, the page holds
 * the newest `limit` rows older than it, and `cursor` points at the oldest row
 * of the page when older rows remain.
 */
export async function pageRuntimeSessionMessages(
  octoSessionID: string,
  input: { limit: number; before?: string },
): Promise<{ items: MessageV2.WithParts[]; cursor?: string } | undefined> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  // The projection's watermark can lag behind the log; refreshing first (it is
  // incremental) keeps a window anchored at the real tail instead of silently
  // ending before the newest events (ninth review P1-17).
  await refreshSessionProjection(runtime.control, {
    dshSessionID: mapping.dshSessionID,
    octoSessionID: mapping.octoSessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    migrated: mapping.migrated,
    createdAt: mapping.createdAt,
  }).catch(() => undefined)
  const projection = getProjection(mapping.dshSessionID)
  // Tail-window pagination: read the last events first, growing the window only
  // when the page is not full yet. This is what keeps a 100k+ session cheap for
  // the "load older messages" path instead of re-reading everything.
  // The first page (opening a session — the hot path) starts proportionally to
  // `limit`; a cursor page keeps the original base window on purpose.
  //
  // Why a `before` page must not shrink: `before` points at the oldest row of
  // the previous page, and every row older than it has to come from the same
  // tail window. The first page now reads a much smaller window, so its cursor
  // can sit below what a shrunken window would still cover — the filter would
  // then find no older row and answer "no more history" for a session that has
  // plenty. Keeping `max(HISTORY_PAGE, limit * 8)` for cursor pages means a
  // cursor page's window is never smaller than before this change (and never
  // smaller than the window that produced its cursor), so the boundary a
  // cursor walk sees is unchanged.
  const boundaryInput = input.before ? MessageV2.cursor.decode(input.before) : undefined
  // Same comparator as the sort below: id ties are broken by `localeCompare`.
  const olderThanBoundary = (rows: MessageV2.WithParts[]) =>
    boundaryInput
      ? rows.filter(
          (row) =>
            timeOf(row) < boundaryInput.time ||
            (timeOf(row) === boundaryInput.time && row.info.id.localeCompare(boundaryInput.id) < 0),
        )
      : rows
  let windowSize =
    input.before === undefined ? Math.max(MIN_PAGE_WINDOW, input.limit * 4) : Math.max(HISTORY_PAGE, input.limit * 8)
  let older: MessageV2.WithParts[] = []
  for (;;) {
    const lastSeq = projection?.lastSeq ?? 0
    const from = Math.max(0, lastSeq - windowSize)
    const page = await readSessionEvents(runtime.control, mapping.dshSessionID, from, windowSize + 1)
    const rows = MessageOverlay.apply(
      octoSessionID,
      toWithParts(page.events, octoSessionID, projectionOptions(mapping.directory, mapping.agent)),
    )
    // L-03: grow until the window reaches below the cursor, not merely until it
    // holds `limit` rows. At the ceiling the rows already read are returned
    // with the same `more`/cursor computation below, instead of doubling until
    // the whole log is read.
    older = olderThanBoundary(rows)
    if (!pageWindowNeedsGrowth({ olderRows: older.length, limit: input.limit, from, windowSize })) break
    windowSize *= 2
  }
  const ordered = [...older].sort((a, b) => timeOf(a) - timeOf(b) || a.info.id.localeCompare(b.info.id))
  const more = ordered.length > input.limit
  const items = more ? ordered.slice(ordered.length - input.limit) : ordered
  const tail = items[0]
  return {
    items,
    ...(more && tail ? { cursor: MessageV2.cursor.encode({ id: tail.info.id, time: timeOf(tail) }) } : {}),
  }
}

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

type CommandContentPart = {
  type?: string
  text?: string
  filename?: string
  url?: string
  mime?: string
  synthetic?: boolean
  metadata?: Record<string, unknown>
}

const commandImageFromData = (url: string | undefined) => {
  if (typeof url !== "string") return undefined
  const match = /^data:([^;]*);base64,(.*)$/s.exec(url)
  if (match === null) return undefined
  return { mime: match[1] ?? "", data: match[2] ?? "" }
}

/**
 * M14 T1: the composer's workspace / artifact-folder declaration travels as a
 * text part marked `metadata.context`. It is model context, not command input:
 * DSH receives it through the runtime prompt context and the command line stays
 * exactly the user's instruction.
 */
function isContextPart(part: CommandContentPart) {
  return (
    part.type === "text" &&
    typeof part.text === "string" &&
    part.metadata !== undefined &&
    part.metadata.context === true
  )
}

/**
 * A plugin/workflow selection is a single-turn intent. It must not join the
 * session-stable workspace context, or it would leak into the next message.
 */
function isTurnContextPart(part: CommandContentPart) {
  return (
    isContextPart(part) &&
    (part.metadata?.turnContext === true ||
      part.metadata?.pluginTool !== undefined ||
      part.metadata?.workflow !== undefined)
  )
}

export function commandContext(parts: readonly CommandContentPart[] = []) {
  return parts
    .filter((part) => isContextPart(part) && !isTurnContextPart(part))
    .map((part) => part.text!.trim())
    .filter((text) => text.length > 0)
    .join("\n\n")
}

export function commandTurnContext(parts: readonly CommandContentPart[] = []) {
  return parts
    .filter(isTurnContextPart)
    .map((part) => part.text!.trim())
    .filter((text) => text.length > 0)
    .join("\n\n")
}

/**
 * M14 T2: DSH's session/query command entry accepts exactly one text block and
 * optional encoded images. Workspace context is set on the runtime session
 * separately (T1); images are passed as attachments. A file the command plane
 * cannot carry is refused before dispatch instead of silently becoming a
 * placeholder or a plain prompt.
 */
async function toCommandContentBlocks(line: string, parts: readonly CommandContentPart[] = []) {
  const extraText: string[] = []
  const images: Array<Record<string, unknown>> = []
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string") {
      // Skill chip metadata duplicates the command arguments; it is display
      // information, not a second model input.
      if (part.metadata !== undefined && "command" in part.metadata) continue
      // M14 T1: workspace context goes through the session prompt context.
      if (part.metadata !== undefined && part.metadata.context === true) continue
      if (part.text.trim().length > 0) extraText.push(part.text)
      continue
    }
    if (part.type !== "file") continue
    const inline = commandImageFromData(part.url)
    const mime = part.mime ?? inline?.mime ?? ""
    if (!IMAGE_MIME_TYPES.has(mime)) {
      throw Object.assign(new Error(`DSH commands cannot carry non-image attachment "${part.filename ?? mime ?? "file"}"`), {
        code: "command/attachment-unsupported",
      })
    }
    let data = inline?.data
    if (data === undefined && typeof part.url === "string" && part.url.startsWith("file://")) {
      data = (await readFile(fileURLToPath(part.url))).toString("base64")
    }
    if (data === undefined) {
      throw Object.assign(new Error(`DSH commands cannot carry image attachment "${part.filename ?? mime}"`), {
        code: "command/attachment-unsupported",
      })
    }
    images.push({
      type: "image",
      mimeType: mime,
      data,
      ...(part.filename === undefined ? {} : { name: part.filename }),
    })
  }
  return [{ type: "text", text: [line, ...extraText].join("\n\n") }, ...images]
}

const runtimeCommandQueue = createSessionRunQueue()

/**
 * M14 T1 / M15 T2: apply the composer's workspace and single-turn context
 * around one command or prompt. DSH's bridge is session-keyed, so the whole
 * set/query/clear sequence is serialized per session; a finishing command can
 * never clear the next command's material.
 */
export async function runWithRuntimeCommandContext<T>(
  octoSessionID: string,
  parts: readonly CommandContentPart[] = [],
  run: () => Promise<T>,
): Promise<T> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return run()
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const context = commandContext(parts)
  const turn = commandTurnContext(parts)
  return runtimeCommandQueue(mapping.dshSessionID, async () => {
    if (context.length > 0) await runtime.control.setContext(mapping.dshSessionID, context)
    await runtime.control.setTurnContext(mapping.dshSessionID, turn)
    try {
      return await run()
    } finally {
      await runtime.control.setTurnContext(mapping.dshSessionID, "").catch(() => {})
    }
  })
}

/**
 * OctoAgent prompt parts → DSH content blocks, admitting non-image files into
 * DSH's durable attachment store first (review §3.2). Falls back to a text
 * placeholder when a part cannot be admitted.
 */
export async function toContentBlocksWithAttachments(
  parts: readonly { type?: string; text?: string; filename?: string; url?: string; mime?: string }[],
  control: { admitAttachment: (input: { data: string; name?: string }) => Promise<{ attachment: unknown }> },
): Promise<Array<Record<string, unknown>>> {
  const blocks: Array<Record<string, unknown>> = []
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string") {
      blocks.push({ type: "text", text: part.text })
      continue
    }
    if (part.type !== "file") continue
    const match = typeof part.url === "string" ? /^data:([^;]*);base64,(.*)$/s.exec(part.url) : null
    const fileUrl = typeof part.url === "string" && part.url.startsWith("file://") ? part.url : undefined
    const mime = part.mime ?? match?.[1] ?? ""
    if (IMAGE_MIME_TYPES.has(mime) && (match || fileUrl)) {
      const data = match?.[2] ?? (await readFile(fileURLToPath(fileUrl!))).toString("base64")
      blocks.push({ type: "image", mimeType: mime, data, ...(part.filename === undefined ? {} : { name: part.filename }) })
      continue
    }
    if (match) {
      try {
        const admitted = await control.admitAttachment({
          data: match[2]!,
          ...(part.filename === undefined ? {} : { name: part.filename }),
        })
        blocks.push({ type: "file", attachment: admitted.attachment })
        continue
      } catch {
        // fall through to the placeholder below
      }
    }
    if (fileUrl) {
      try {
        const data = (await readFile(fileURLToPath(fileUrl))).toString("base64")
        const admitted = await control.admitAttachment({
          data,
          ...(part.filename === undefined ? {} : { name: part.filename }),
        })
        blocks.push({ type: "file", attachment: admitted.attachment })
        continue
      } catch {
        // fall through to the placeholder below
      }
    }
    blocks.push({ type: "text", text: `[attachment: ${part.filename ?? mime ?? "file"}]` })
  }
  return blocks
}

/**
 * OctoAgent prompt parts → DSH content blocks.
 *
 * Text passes through; an image file part whose `url` is a data URL becomes an
 * SDK encoded-image block, which the runtime admits into its durable attachment
 * store (R-46⑤). Any other file part degrades to a text placeholder.
 */
export function toContentBlocks(
  parts: readonly { type?: string; text?: string; filename?: string; url?: string; mime?: string }[],
): Array<Record<string, unknown>> {
  return parts.flatMap((part): Array<Record<string, unknown>> => {
    if (part.type === "text" && typeof part.text === "string") return [{ type: "text", text: part.text }]
    if (part.type === "file") {
      const mime = part.mime ?? ""
      const match = typeof part.url === "string" ? /^data:([^;]+);base64,(.*)$/s.exec(part.url) : null
      if (match && IMAGE_MIME_TYPES.has(match[1]!)) {
        return [
          {
            type: "image",
            mimeType: match[1]!,
            data: match[2]!,
            ...(part.filename === undefined ? {} : { name: part.filename }),
          },
        ]
      }
      return [{ type: "text", text: `[attachment: ${part.filename ?? mime ?? "file"}]` }]
    }
    return []
  })
}

const ASSET_DIR = ".octo"
const OUTPUTS_DIR = "outputs"

function assetName(attachment: { kind: string; attachmentId: string; name?: string; mediaType?: string }) {
  const extension = attachment.mediaType?.split("/")[1]
  const base = (attachment.name ?? `${attachment.kind}-${attachment.attachmentId}`).replace(/[^a-zA-Z0-9._-]/g, "_")
  return extension && !base.endsWith(`.${extension}`) ? `${base}.${extension}` : base
}

/**
 * Materialize a DSH session's durable attachments into OctoAgent's asset
 * layout (`<directory>/.octo/<sessionId>/outputs`), which is what the existing
 * asset library lists (R-47). Idempotent: an already materialized file is kept.
 */
export async function materializeRuntimeSessionAssets(octoSessionID: string, directory: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const { attachments } = await runtime.control.sessionAttachments(mapping.dshSessionID)
  const target = path.join(directory, ASSET_DIR, octoSessionID, OUTPUTS_DIR)
  await mkdir(target, { recursive: true })

  const files: Array<{ name: string; path: string; bytes: number }> = []
  for (const attachment of attachments) {
    const name = assetName(attachment)
    const destination = path.join(target, name)
    const existing = await stat(destination).catch(() => undefined)
    if (!existing) await copyFile(attachment.hostPath, destination)
    const size = existing?.size ?? (await stat(destination)).size
    files.push({ name, path: destination, bytes: size })
  }
  return { directory: target, files }
}

/**
 * Run one prompt through the standard `POST /session/:id/message` contract for
 * a DSH session: submit to the runtime, wait for the turn, and return the
 * assistant message the product expects (`{ info, parts }`).
 */
export async function promptRuntimeSession(
  octoSessionID: string,
  parts: readonly { type?: string; text?: string; filename?: string; url?: string; mime?: string }[],
  options: { idempotencyKey?: string; route?: { provider: string; model: string }; context?: string } = {},
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  // M9-01: a session that is being stopped must not get a new turn.
  if (SubmitGate.stopping(mapping.dshSessionID)) throw submitStopping()
  // R-64: route the turn to the runtime started with the composer's provider and
  // model. Two sessions on different providers in one workspace therefore use
  // two runtimes, so a first turn can never inherit the other provider's route.
  // M10-0-3b: that routing re-selects the model, so it carries the session's
  // requested reasoning effort instead of resetting it.
  const runtime = await runtimeForPrompt(mapping.dshSessionID, mapping.directory, routeWithEffort(mapping.dshSessionID, options.route))
  await applyRuntimeInsightWorkdir(runtime, mapping)
  const blocks = await toContentBlocksWithAttachments(parts, runtime.control)
  if (blocks.length === 0) throw new Error("a DSH prompt needs at least one text part")
  if (options.context !== undefined) await runtime.control.setContext(mapping.dshSessionID, options.context)
  // Read only this turn's events after the wait instead of re-reading and
  // re-projecting the whole log on the synchronous request path (ninth review
  // P1-26). Without a projection watermark, fall back to the full read.
  const since = getProjection(mapping.dshSessionID)?.lastSeq
  try {
    const ticket = SubmitGate.enter(mapping.dshSessionID)
    if (!ticket) throw submitStopping()
    markRuntimeBusy(runtime, mapping.dshSessionID)
    try {
      await runtime.submit(mapping.dshSessionID, blocks, options.idempotencyKey)
      RuntimeSessionMap.markMaterialized(mapping.dshSessionID)
    } catch (error) {
      markRuntimeIdle(runtime, mapping.dshSessionID)
      throw error
    } finally {
      // The gate covers the enqueue only: a stop that begins during the wait below
      // must be able to abort the turn instead of waiting for it to finish.
      SubmitGate.leave(ticket)
    }
    try {
      await runtime.wait(mapping.dshSessionID)
    } finally {
      markRuntimeIdle(runtime, mapping.dshSessionID)
    }
  } finally {
    if (options.context !== undefined) {
      await runtime.control.setContext(mapping.dshSessionID, "").catch(() => {})
    }
  }

  const readRows = async () =>
    since === undefined
      ? ((await getRuntimeSessionMessages(octoSessionID)) ?? [])
      : MessageOverlay.apply(
          octoSessionID,
          toWithParts(
            await collectRuntimeEvents(runtime.control, mapping.dshSessionID, undefined, since),
            octoSessionID,
            projectionOptions(mapping.directory, mapping.agent),
          ),
        )
  let rows = await readRows()
  // DSH's turn-end notification can arrive a moment before the assistant event
  // is visible through the projection. Wait briefly rather than failing the
  // whole prompt on that race (M10-A-1 first-prompt flake).
  for (let attempt = 0; attempt < 20 && !rows.some((row) => row.info.role === "assistant"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    rows = await readRows()
  }
  const assistant = rows.filter((row) => row.info.role === "assistant").at(-1)
  if (!assistant) throw new Error("the DSH turn produced no assistant message")
  return { info: assistant.info, parts: assistant.parts }
}

/**
 * Legacy `OctoSessionWorkdirPlugin` redirects an octo_insight session tree to
 * `.octo/<rootSession>/outputs`. DSH's native write/edit/bash tools never pass
 * through the host plugin hooks, so the isolation layer applies the same
 * directory contract through DSH's own working-directory service.
 */
async function applyRuntimeInsightWorkdir(
  runtime: { setWorkingDirectory: (sessionId: string, path: string) => Promise<unknown> },
  mapping: RuntimeSessionMapping,
) {
  const rootDSH = RuntimeSessionMap.ancestry(mapping.dshSessionID).at(-1) ?? mapping.dshSessionID
  const root = RuntimeSessionMap.get(rootDSH) ?? mapping
  if (root.agent !== "octo_insight") return
  const target = path.join(mapping.directory, ".octo", root.octoSessionID, "outputs")
  await mkdir(target, { recursive: true })
  await runtime.setWorkingDirectory(mapping.dshSessionID, target)
}

const continuingRuntime = new Map<string, Promise<MessageV2.WithParts | undefined>>()

/**
 * Continue an interrupted DSH turn.
 *
 * DSH has no native continue operation, so this submits a normal prompt whose
 * text carries the private recovery marker. The projection turns that user
 * message into the synthetic recovery turn the shared UI already merges into
 * the previous logical turn. Concurrent clicks for one session share the first
 * submission (the same contract as the legacy prompt loop).
 */
export async function continueRuntimeSession(octoSessionID: string) {
  const pending = continuingRuntime.get(octoSessionID)
  if (pending) return pending
  const run = (async () => {
    const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
    if (!mapping) return undefined
    const messages = (await getRuntimeSessionMessages(octoSessionID)) ?? []
    const last = messages.at(-1)
    if (!last) return undefined
    if (!SessionContinue.resumable(messages)) return last
    const lastUser = messages.findLast((row) => row.info.role === "user")
    const picked = lastUser?.info.role === "user" ? lastUser.info.model : undefined
    const route =
      picked !== undefined && picked.providerID !== "unknown" && picked.modelID !== "unknown"
        ? { provider: picked.providerID, model: picked.modelID }
        : undefined
    const text = continueRecoveryPrompt(last.info.role === "assistant" ? last.info.error : undefined)
    return promptRuntimeSession(octoSessionID, [{ type: "text", text }], route === undefined ? {} : { route })
  })()
  continuingRuntime.set(octoSessionID, run)
  try {
    return await run
  } finally {
    continuingRuntime.delete(octoSessionID)
  }
}

/**
 * Write a DSH session's image attachments into the Studio history index
 * (R-47). The existing import path (`materializeStudioSessionParts`) is reused:
 * each attachment becomes one completed tool part carrying a data-URL file
 * attachment, exactly like an imported session's media.
 */
export async function materializeRuntimeStudioMedia(directory: string, octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return 0
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const { attachments } = await runtime.control.sessionAttachments(mapping.dshSessionID)
  const images = attachments.filter((attachment) => attachment.kind === "image" && (attachment.mediaType ?? "").startsWith("image/"))
  if (images.length === 0) return 0

  const messageID = `msg_dsh_media_${mapping.dshSessionID}`
  const now = Date.now()
  const parts = await Promise.all(
    images.map(async (attachment) => {
      const bytes = await readFile(attachment.hostPath)
      return {
        id: `prt_dsh_media_${attachment.attachmentId}`,
        sessionID: octoSessionID,
        messageID,
        type: "tool",
        callID: `dsh_media_${attachment.attachmentId}`,
        tool: "dsh-attachment",
        state: {
          status: "completed",
          input: {},
          output: "{}",
          title: attachment.name ?? "DSH attachment",
          metadata: {},
          time: { start: now, end: now },
          attachments: [
            {
              id: `prt_dsh_file_${attachment.attachmentId}`,
              sessionID: octoSessionID,
              messageID,
              type: "file",
              mime: attachment.mediaType,
              url: `data:${attachment.mediaType};base64,${bytes.toString("base64")}`,
              ...(attachment.name === undefined ? {} : { filename: attachment.name }),
            },
          ],
        },
      } as unknown as MessageV2.Part
    }),
  )

  return materializeStudioSessionParts(directory, SessionID.make(octoSessionID), parts)
}

/** Minimum interval between two Studio history syncs of the same directory. */
const STUDIO_SYNC_INTERVAL_MS = 30_000
const studioSyncAt = new Map<string, number>()

/**
 * Materialize Studio media for the DSH sessions of one directory (best effort,
 * bounded, and throttled): the Studio history route calls this on every read,
 * so it must not slow Studio down (user decision: keep Studio impact minimal).
 */
export async function syncRuntimeStudioMedia(directory: string, limit = 20, force = false) {
  const last = studioSyncAt.get(directory)
  if (!force && last !== undefined && Date.now() - last < STUDIO_SYNC_INTERVAL_MS) return 0
  studioSyncAt.set(directory, Date.now())
  // DSH reports the resolved session cwd, which on macOS differs from the
  // caller's path by the `/var` → `/private/var` symlink.
  const real = realPath
  const target = real(directory)
  const mappings = RuntimeSessionMap.list()
    .filter((mapping) => mapping.directory === directory || real(mapping.directory) === target)
    .slice(-limit)
  let written = 0
  for (const mapping of mappings) {
    written += await materializeRuntimeStudioMedia(directory, mapping.octoSessionID).catch(() => 0)
  }
  return written
}

/**
 * Directory owned by a DSH session (P0-02): bridges must resolve the session's
 * own workspace instead of the runtime's startup directory, so two workspaces
 * cannot share tool/skill/model context.
 */
export function runtimeDirectoryForDSH(dshSessionID: string) {
  return RuntimeSessionMap.get(dshSessionID)?.directory
}

/** OctoAgent agent recorded for a DSH session (persona/context injection). */
export function runtimeAgentForDSH(dshSessionID: string) {
  return RuntimeSessionMap.get(dshSessionID)?.agent
}

/** The DSH session that delegated to this one, when it is a child (M6 model-status). */
export function runtimeParentSessionForDSH(dshSessionID: string) {
  return RuntimeSessionMap.get(dshSessionID)?.parentDSHSessionID
}

/** Whether this product session id belongs to the DSH runtime (phase 9). */
export function isRuntimeSession(octoSessionID: string) {
  return RuntimeSessionMap.byOctoSession(octoSessionID) !== undefined
}

/** Response header proving which backend executed a request (review §3.1.7). */
export const RUNTIME_HEADER = "x-opencode-runtime"

/** A prompt refused because the session is being stopped (M9-01). */
function submitStopping() {
  return Object.assign(new Error("the session is being stopped: no new turn may be enqueued"), {
    code: SUBMIT_STOPPING,
  })
}

/**
 * Abort one DSH session through the control plane. A cold session has nothing
 * to abort, so a not-found answer is an idempotent success.
 */
async function abortDshSession(runtime: AgentRuntime, dshSessionID: string) {
  // P0-06: an aborted turn must not leave an approval or a question pending.
  Approvals.cancelSession(dshSessionID)
  Questions.cancelSession(dshSessionID)
  try {
    await runtime.cancel(dshSessionID)
  } catch (error) {
    if (!(error instanceof Error) || !/not-found|not found/i.test(error.message)) throw error
  }
}

/**
 * Abort a DSH session through the control plane. Returns `undefined` when the
 * id is not a runtime session.
 */
export async function abortRuntimeSession(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await abortDshSession(runtime, mapping.dshSessionID)
  return true
}

/** What a runtime reports about one session's turn (M8-04). */
export type SessionActivity = { running: boolean; queued: number }

/** How many abort rounds a stop may spend before it is reported as unconfirmed. */
const ABORT_ROUNDS = 3

/** One session's passive state; a session that was never materialized runs nothing. */
async function readSessionState(runtime: AgentRuntime, dshSessionID: string) {
  return runtime.control.state(dshSessionID).catch((error) => {
    if (error instanceof ControlPlaneError && error.code === "session/not-found") {
      return { cursor: 0, active: false, running: false, queue: [], pendingInput: [] }
    }
    return undefined
  })
}

/**
 * Remove every still-pending queued item of one session (M9-02).
 *
 * DSH's `session/cancel` keeps the inbox, so a prompt that was queued when the
 * operator stopped the session would still run afterwards. Only the plan stop
 * path drains: a plain session abort keeps DSH's own "queued input survives a
 * stop" behaviour.
 */
async function drainQueued(runtime: AgentRuntime, dshSessionID: string) {
  const state = await readSessionState(runtime, dshSessionID)
  for (const item of state?.queue ?? []) {
    await runtime.control.updateQueue(dshSessionID, item.id).catch(() => undefined)
  }
}

/**
 * Whether a turn started after `cursor` (M9-02).
 *
 * `cursor` is the seq of the last event before the stop was requested. A turn
 * that starts after it ran despite the stop, so the stop can never be reported
 * as confirmed — not even when that turn already finished inside the probe
 * window. An unreadable or unfinished read counts as "yes": a stop nobody can
 * verify is not a stop.
 */
export async function turnStartedSince(
  control: { events: (sessionId: string, fromSeq?: number, limit?: number) => Promise<{ events: unknown[] }> },
  dshSessionID: string,
  cursor: number,
) {
  return (await turnStartedSinceDetailed(control, dshSessionID, cursor)) !== "quiet"
}

/**
 * What the log says about a turn after `cursor` (M10-0-1).
 *
 * `unavailable` keeps the two refusals apart: a turn that really started after
 * the stop (`unconfirmed`) and a log nobody could read (`unavailable`) both
 * refuse a delete, but only the second one is a failed query.
 */
export type TurnSince = "started" | "quiet" | "unavailable"

export async function turnStartedSinceDetailed(
  control: { events: (sessionId: string, fromSeq?: number, limit?: number) => Promise<{ events: unknown[] }> },
  dshSessionID: string,
  cursor: number,
): Promise<TurnSince> {
  let from = cursor + 1
  for (let page = 0; page < 20; page++) {
    const result = await control.events(dshSessionID, from, 500).catch((error: unknown) => {
      // A session that was never materialized has no log and therefore no turn.
      if ((error as { code?: string } | undefined)?.code === "session/not-found") return { events: [] as unknown[], missing: true }
      return undefined
    })
    if (!result || !Array.isArray(result.events)) return "unavailable"
    if ((result as { missing?: boolean }).missing === true) return "quiet"
    const events = result.events as Array<{ type?: string; seq?: number }>
    if (events.some((event) => event.type === "turn/start")) return "started"
    if (events.length < 500) return "quiet"
    const last = events.at(-1)
    const next = typeof last?.seq === "number" ? last.seq + 1 : from + 500
    if (next <= from) return "unavailable"
    from = next
  }
  return "unavailable"
}

/**
 * Wait until every session reports no running turn and nothing queued.
 *
 * M8-04: "the wait call returned" is not a stop — it also returns when the
 * turn could not be observed. Only the runtime's own state is evidence, and a
 * probe that fails means "not confirmed", never "stopped".
 */
export async function confirmSessionsIdle(
  probe: (dshSessionID: string) => Promise<SessionActivity>,
  sessions: readonly string[],
  timeoutMs: number,
  intervalMs = 100,
) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const states = await Promise.all(sessions.map((sessionID) => probe(sessionID).catch(() => undefined)))
    if (states.every((state) => state !== undefined && !state.running && state.queued === 0)) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

/**
 * Abort a session and wait until its turn really ended (B02).
 *
 * A cancel request is an acknowledgement, not an exit: the turn may still be
 * running, and settling the plan on the ACK alone requeues a step that is
 * still executing. Returns `false` when the stop could not be confirmed within
 * the timeout — callers must then leave the attempt alone instead of requeueing
 * it, because nobody knows whether its side effects already happened.
 *
 * M8-04: the stop covers the whole session family (a delegated child may run
 * its own turn) and is confirmed from the runtime's own state. An enqueue that
 * was already in flight can land after the first abort, so the abort is
 * repeated until the family stays idle or the deadline passes.
 *
 * M9-01: the submit gate is closed for the whole window, so no prompt can be
 * admitted while the stop is being confirmed, and the submits that were already
 * admitted settle before the first abort — otherwise the abort would miss the
 * turn they enqueue.
 *
 * M9-02: DSH's cancel keeps the inbox, so the queued items are removed and a
 * watermark taken before the first abort decides whether a turn ran despite the
 * stop. A turn that started after the watermark means the stop was not clean,
 * even when the session is idle again by the time it is probed.
 */
export async function abortAndConfirmSession(octoSessionID: string, confirmTimeoutMs = 5_000) {
  return (await abortAndConfirmSessionDetailed(octoSessionID, confirmTimeoutMs)) === "stopped"
}

/**
 * Why a stop ended the way it did (M9-13).
 *
 * - `stopped`: the session family runs nothing and no turn started after the stop;
 * - `unconfirmed`: a turn may still run — a submit never settled, the family did
 *   not go idle, or a turn started after the stop was requested;
 * - `no-runtime`: no runtime of this host serves the session and nothing on
 *   disk shows another host of the shared `DSH_HOME` writing it, so nothing of
 *   it runs anywhere;
 * - `unavailable`: the runtime could not be asked at all — a connection, config
 *   or start failure, or a query that timed out (M10-0-1).
 *
 * M10-0-1: `unavailable` and `unconfirmed` both refuse a delete. Only a proven
 * absence (`no-runtime`) or a confirmed stop (`stopped`) authorizes one; a
 * failed query is not proof that nothing runs.
 */
export type StopOutcome = "stopped" | "unconfirmed" | "no-runtime" | "unavailable"

/** How long a session log may stay unwritten before it counts as quiet (M10-0-1). */
const logQuietMs = () => Math.max(0, Number(process.env.OCTO_RUNTIME_LOG_QUIET_MS ?? 15_000))

/** Every on-disk log directory of one DSH session under a (possibly shared) DSH home. */
async function sessionLogDirs(home: string | undefined, dshSessionID: string) {
  if (!home) return []
  const root = path.join(home, "sessions")
  const scopes = await readdir(root).catch(() => [] as string[])
  const dirs = await Promise.all(
    scopes.map(async (scope) => {
      const dir = path.join(root, scope, dshSessionID)
      const info = await stat(dir).catch(() => undefined)
      return info?.isDirectory() === true ? dir : undefined
    }),
  )
  return dirs.filter((dir): dir is string => dir !== undefined)
}

/** Newest write below one session log directory; 0 when it holds nothing. */
async function newestWrite(dir: string) {
  const entries = await readdir(dir).catch(() => [] as string[])
  const stats = await Promise.all(
    [dir, ...entries.map((entry) => path.join(dir, entry))].map((target) => stat(target).catch(() => undefined)),
  )
  return stats.reduce((newest, info) => Math.max(newest, info?.mtimeMs ?? 0), 0)
}

/**
 * Whether a host sharing this `DSH_HOME` may be writing one of these sessions
 * right now (M10-0-1).
 *
 * This host can only see its own runtimes. A recent write to a session log is
 * the evidence that another host — or an orphaned child of an earlier process
 * — still holds the session, and a log under an in-flight writer must never be
 * removed under it.
 */
export async function logWrittenRecently(home: string | undefined, sessionIDs: readonly string[]) {
  const dirs = (await Promise.all(sessionIDs.map((sessionID) => sessionLogDirs(home, sessionID)))).flat()
  const writes = await Promise.all(dirs.map(newestWrite))
  const cutoff = Date.now() - logQuietMs()
  return writes.some((written) => written >= cutoff)
}

/**
 * Obtain a runtime for a stop, bounded by the stop's own deadline (M10-0-1).
 *
 * A start that never answers used to hold the whole stop — and a delete with
 * it — for as long as the child lived. The abandoned start is left to settle
 * on its own; what it learns afterwards cannot change this stop's answer.
 */
async function acquireRuntimeForStop(dshSessionID: string, directory: string, timeoutMs: number) {
  let resolveTimeout!: (value: { timedOut: true }) => void
  const timeout = new Promise<{ timedOut: true }>((resolve) => (resolveTimeout = resolve))
  const timer = setTimeout(() => resolveTimeout({ timedOut: true }), Math.max(0, timeoutMs))
  const pending = runtimeForSession(dshSessionID, directory).then(
    (runtime) => ({ runtime }),
    (error: unknown) => ({ error }),
  )
  const result = await Promise.race([pending, timeout])
  clearTimeout(timer)
  return result
}

/**
 * Wait until the family reports no running turn and nothing queued.
 *
 * `unavailable` means the runtime could not be asked; a probe that fails is
 * retried until the deadline and only then reported, so a transient read error
 * does not end a stop that would still have been confirmed.
 */
async function awaitFamilyIdle(
  runtime: AgentRuntime,
  sessionIDs: readonly string[],
  timeoutMs: number,
  intervalMs = 100,
): Promise<"idle" | "busy" | "unavailable"> {
  const deadline = Date.now() + timeoutMs
  let failed = false
  for (;;) {
    const states = await Promise.all(sessionIDs.map((sessionID) => readSessionState(runtime, sessionID)))
    if (states.every((state) => state !== undefined && state.running !== true && (state.queue?.length ?? 0) === 0)) {
      return "idle"
    }
    if (states.some((state) => state === undefined)) failed = true
    if (Date.now() >= deadline) return failed ? "unavailable" : "busy"
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

export async function abortAndConfirmSessionDetailed(
  octoSessionID: string,
  confirmTimeoutMs = 5_000,
): Promise<StopOutcome> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return "stopped"
  const family = [
    mapping.dshSessionID,
    ...RuntimeSessionMap.list()
      .filter((entry) => RuntimeSessionMap.ancestry(entry.dshSessionID).includes(mapping.dshSessionID))
      .map((entry) => entry.dshSessionID),
  ]
  const deadline = Date.now() + confirmTimeoutMs
  const token = SubmitGate.beginStop(family)
  try {
    if (!(await SubmitGate.drain(family, Math.max(0, deadline - Date.now())))) return "unconfirmed"
    // M10-0-1: absence has to be proven, never inferred from a failed start.
    // Only a runtime of this host can say what runs here; when there is none,
    // the disk decides whether anything can be in flight at all.
    const home = Flag.OPENCODE_RUNTIME_DSH_HOME
    const served =
      runtimesForDirectory(mapping.directory).length > 0 ||
      family.some((sessionID) => RuntimeInstances.forSession(sessionID) !== undefined)
    if (!served) {
      const dirs = (await Promise.all(family.map((sessionID) => sessionLogDirs(home, sessionID)))).flat()
      // Nothing on disk: there is no log to destroy and nothing that could be
      // writing one.
      if (dirs.length === 0) return "no-runtime"
      // A log another host may be writing right now must not be touched, and a
      // runtime started here could not abort that host's turn anyway.
      if (await logWrittenRecently(home, family)) return "unconfirmed"
    }
    const acquired = await acquireRuntimeForStop(
      mapping.dshSessionID,
      mapping.directory,
      Math.max(0, deadline - Date.now()),
    )
    // A connection, config or start failure — and a start that never answered
    // — say nothing about the session, so they refuse the stop.
    if (!("runtime" in acquired)) return "unavailable"
    const runtime = acquired.runtime
    const watermarks = new Map<string, number>()
    for (const dshSessionID of family) {
      const state = await readSessionState(runtime, dshSessionID)
      if (!state) return "unavailable"
      watermarks.set(dshSessionID, state.cursor ?? 0)
    }
    for (let round = 0; round < ABORT_ROUNDS; round++) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return "unconfirmed"
      for (const dshSessionID of family) {
        await drainQueued(runtime, dshSessionID)
        await abortDshSession(runtime, dshSessionID).catch(() => undefined)
      }
      // A round gets a share of the deadline, so a later round can abort again:
      // one probe used to consume the whole budget and made the loop unreachable.
      const budget = Math.min(remaining, Math.max(250, Math.floor(remaining / (ABORT_ROUNDS - round))))
      const idle = await awaitFamilyIdle(runtime, family, budget)
      if (idle === "unavailable") return "unavailable"
      if (idle === "busy") continue
      for (const dshSessionID of family) {
        const since = await turnStartedSinceDetailed(runtime.control, dshSessionID, watermarks.get(dshSessionID) ?? 0)
        if (since === "unavailable") return "unavailable"
        if (since === "started") return "unconfirmed"
      }
      return "stopped"
    }
    return "unconfirmed"
  } finally {
    SubmitGate.endStop(token)
  }
}

/**
 * Idempotency key for a prompt submit (P0-05): the client header wins, else the
 * prompt's own `messageID` (a retried request carries the same id).
 */
export function submitKeyFrom(header: string | null | undefined, messageID?: unknown) {
  const value = header?.trim()
  if (value) return value
  return typeof messageID === "string" && messageID.length > 0 ? `message:${messageID}` : undefined
}

/**
 * Queue a prompt without waiting for the turn (the async prompt contract).
 * Returns `undefined` when the id is not a runtime session.
 */
export async function submitRuntimePromptAsync(
  octoSessionID: string,
  parts: readonly { type?: string; text?: string; filename?: string; url?: string; mime?: string }[],
  options: { idempotencyKey?: string; route?: { provider: string; model: string } } = {},
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  // M9-01: refuse before a runtime is started for a session that is being stopped.
  if (SubmitGate.stopping(mapping.dshSessionID)) throw submitStopping()
  // M10-0-3b: the routing select must carry the requested effort (see above).
  const runtime = await runtimeForPrompt(mapping.dshSessionID, mapping.directory, routeWithEffort(mapping.dshSessionID, options.route))
  await applyRuntimeInsightWorkdir(runtime, mapping)
  const blocks = await toContentBlocksWithAttachments(parts, runtime.control)
  if (blocks.length === 0) throw new Error("a DSH prompt needs at least one text part")
  const ticket = SubmitGate.enter(mapping.dshSessionID)
  if (!ticket) throw submitStopping()
  // The enqueue is immediate; the busy marker is released by the idle handler.
  markRuntimeBusy(runtime, mapping.dshSessionID)
  let receipt: { reused?: boolean } | undefined
  try {
    receipt = await runtime.submit(mapping.dshSessionID, blocks, options.idempotencyKey)
  } catch (error) {
    markRuntimeIdle(runtime, mapping.dshSessionID)
    throw error
  } finally {
    SubmitGate.leave(ticket)
  }
  // M9-10: a reused receipt belongs to a turn this call did not enqueue, so no
  // idle notice will ever release the busy marker it just added.
  if (receipt?.reused === true) markRuntimeIdle(runtime, mapping.dshSessionID)
  // The SDK materializes the session on the first accepted prompt: from here on
  // a missing log is data loss, not an empty conversation (B12).
  RuntimeSessionMap.markMaterialized(mapping.dshSessionID)
  return true
}


export type RuntimeReceiptStatus = {
  status: "queued" | "unknown" | "retry" | "missing"
  messageId?: string
}

/**
 * Product-visible state of one idempotent prompt submission (D-098/P1-A):
 * committed/queued receipts are accepted; a placeholder is reconciled against
 * the event log — found means queued, missing+idle means retry, and anything
 * incomplete/active stays unknown instead of guessing.
 */
export async function getRuntimeReceiptStatus(octoSessionID: string, key: string): Promise<RuntimeReceiptStatus> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return { status: "missing" }
  const stored = SubmitReceiptStore.get(mapping.dshSessionID, key)
  if (!stored) return { status: "missing" }
  const receipt = (stored.receipt ?? {}) as Partial<PendingPlaceholder>
  if (receipt.pending !== true) {
    return { status: "queued", ...(typeof receipt.messageId === "string" ? { messageId: receipt.messageId } : {}) }
  }
  const outcome = await (async () => {
    try {
      const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
      // Same reconciler as the submit path; a control-plane failure stays unknown.
      return await reconcilePendingReceipt({
        read: async (from, limit) =>
          runtime.control.events(mapping.dshSessionID, from, limit).then((page) => page.events as LogEvent[]),
        sessionActive: async () => {
          // M9-09: a live Agent is not a running turn; an attached idle agent
          // must not keep a provably absent submission from being retried.
          const state = await runtime.control.state(mapping.dshSessionID).catch(() => undefined)
          if (state) return state.running === true || (state.queue?.length ?? 0) > 0
          return (await runtime.control.listAllSessions()).some(
            (item) =>
              (item as { sessionId?: string; running?: boolean }).sessionId === mapping.dshSessionID &&
              (item as { running?: boolean }).running === true,
          )
        },
        pending: { ...receipt, createdAt: receipt.createdAt ?? stored.createdAt },
      })
    } catch {
      // The runtime cannot be reached: never guess that a retry is safe.
      return { decision: "unknown" as const }
    }
  })()
  if (outcome.decision === "queued") return { status: "queued", messageId: outcome.messageId }
  return { status: outcome.decision === "retry" ? "retry" : "unknown", ...(typeof receipt.messageId === "string" ? { messageId: receipt.messageId } : {}) }
}

/**
 * One history read for a DSH session: the full projected list, or one page when
 * the caller asked for a `limit`. Both HTTP backends share this so the paging
 * branch cannot diverge (P1-02).
 */
export async function readRuntimeMessages(
  octoSessionID: string,
  query: { limit?: number; before?: string },
): Promise<{ items: MessageV2.WithParts[]; cursor?: string } | undefined> {
  if (query.limit === undefined || query.limit === 0) {
    const items = await getRuntimeSessionMessages(octoSessionID)
    return items === undefined ? undefined : { items }
  }
  return pageRuntimeSessionMessages(octoSessionID, { limit: query.limit, before: query.before })
}


/** Operations the DSH backend does not implement (P0-03). */
/**
 * Operations the DSH backend implements for a runtime session (P0-03).
 *
 * Derived from the capability matrix (M8-F): the old hand-written list claimed
 * `session.share` while the route answers 501, and a second, contradictory
 * "unsupported" list was exported but never used.
 */
export { RUNTIME_SUPPORTED_OPERATIONS }

/** Explicit "this backend cannot do that" error (never falls through to old code). */
export function unsupportedRuntimeOperation(operation: string) {
  return Object.assign(new Error(`${operation} is not supported by the DeepSeek Harness backend`), {
    code: "runtime/unsupported",
    operation,
    supported: RUNTIME_SUPPORTED_OPERATIONS,
  })
}

/**
 * Mapping of one session id, whichever side of the mapping the caller holds
 * (M10-C-1). The product UI works with shadow ids; the experimental runtime
 * surface works with DSH ids, and both must reach the same session.
 *
 * Exported for the session-scoped runtime routes: they gate on this mapping
 * and then hand `mapping.dshSessionID` — never the requested id — to the
 * runtime, so a product id reaches the same session a DSH id does.
 */
export function mappingFor(sessionID: string) {
  return RuntimeSessionMap.byOctoSession(sessionID) ?? RuntimeSessionMap.get(sessionID)
}

/** Whether this session's product mapping belongs to the routed workspace. */
export function runtimeSessionOwnedBy(sessionID: string, directory: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return false
  try {
    return realpathSync(mapping.directory) === realpathSync(directory)
  } catch {
    return path.resolve(mapping.directory) === path.resolve(directory)
  }
}

/**
 * A12: native writes are workspace-scoped. A caller in one project cannot
 * target another project's session id just because this process has its
 * mapping; no runtime is started and no native method is called.
 */
function assertRuntimeSessionOwned(sessionID: string, directory: string | undefined) {
  if (directory === undefined) return
  if (runtimeSessionOwnedBy(sessionID, directory)) return
  throw Object.assign(new Error(`session ${sessionID} does not belong to this workspace`), {
    code: "SESSION_NOT_MAPPED",
  })
}

/**
 * Whole current values of the session-projection units a composition registered
 * (M10-C-1): `sessionStats`, `turnOutline` and whatever else is mounted.
 *
 * `live: false` means the child holds no in-memory log for the session, so
 * nothing was folded — an empty `values` must never be read as "zero turns".
 */
export async function getRuntimeSessionProjection(sessionID: string, unit?: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.projection(mapping.dshSessionID, unit)
}

/**
 * M11-C-2 Inspector read: one cursor-paged slice of the real DSH event log.
 *
 * `messages` is the same backend-built conversation view the product uses, so
 * the Inspector does not reconstruct user/assistant/tool-call rows from raw
 * events. `eventState` and `nextFromSeq` keep the cursor opaque to the client.
 */
export async function getRuntimeSessionTrace(sessionID: string, fromSeq = 0, limit = 500) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const page = await readSessionEvents(runtime.control, mapping.dshSessionID, fromSeq, limit)
  const last = page.events.at(-1) as { seq?: number } | undefined
  return {
    sessionID,
    dshSessionID: mapping.dshSessionID,
    fromSeq,
    limit,
    events: page.events,
    eventState: page.eventState,
    messages: buildMessageViews(page.events),
    trace: buildTraceView(page.events),
    nextFromSeq: typeof last?.seq === "number" ? last.seq + 1 : fromSeq,
    hasMore: page.events.length >= limit,
  }
}

/**
 * Tail-window read of the durable workflow records. The panel must not scan the
 * whole trace from seq 0: one bounded read of the latest events is enough for
 * the visible turns. `beforeSeq` reads the next older bounded page on an
 * explicit user action; the native event sequence is inclusive at `fromSeq`
 * and `lastSeq` is the last event's seq (zero-based), so the tail window must
 * end at `lastSeq + 1` or it would drop the newest terminal event.
 */
export function workflowTraceWindow(lastSeq: number, limit: number, beforeSeq?: number) {
  const pageSize = Math.max(0, Math.floor(limit))
  const endSeq = beforeSeq === undefined ? lastSeq + 1 : Math.max(0, Math.min(beforeSeq, lastSeq + 1))
  const fromSeq = Math.max(0, endSeq - pageSize)
  return { fromSeq, count: Math.max(0, endSeq - fromSeq), hasMore: fromSeq > 0 }
}

export async function getRuntimeWorkflowTrace(sessionID: string, limit = 5_000, beforeSeq?: number) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await refreshSessionProjection(runtime.control, {
    dshSessionID: mapping.dshSessionID,
    octoSessionID: mapping.octoSessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    migrated: mapping.migrated,
    createdAt: mapping.createdAt,
  }).catch(() => undefined)
  const lastSeq = getProjection(mapping.dshSessionID)?.lastSeq ?? 0
  const range = workflowTraceWindow(lastSeq, limit, beforeSeq)
  const page =
    range.count > 0
      ? await readSessionEvents(runtime.control, mapping.dshSessionID, range.fromSeq, range.count)
      : { events: [] as unknown[], eventState: undefined }
  const last = page.events.at(-1) as { seq?: number } | undefined
  const trace = buildTraceView(page.events)
  return {
    sessionID,
    dshSessionID: mapping.dshSessionID,
    fromSeq: range.fromSeq,
    limit,
    events: page.events.filter((event): event is { type: string } => {
      const type = (event as { type?: string }).type
      return typeof type === "string" && type.startsWith("tool-workflow/")
    }),
    eventState: page.eventState,
    messages: [],
    trace: {
      turns: [],
      toolCalls: trace.toolCalls.filter((call) => call.name === "workflow"),
    },
    nextFromSeq: typeof last?.seq === "number" ? last.seq + 1 : range.fromSeq,
    hasMore: range.hasMore,
  }
}

/** Which composition-gap plugins a runtime really activated (M10-C-1 probe). */
export async function getRuntimeComposition(directory?: string) {
  const runtime = await getRuntime(directory)
  return runtime.control.composition()
}

/** Mounted capabilities plus the product-open dimension (M10-C-6 / M11-0-11). */
export async function getRuntimeCapabilities(directory?: string) {
  const runtime = await getRuntime(directory)
  return runtime.control.capabilities()
}

/**
 * DSH's native task board for one session (M10-C-4 S1).
 *
 * `undefined` means "not a runtime session" (the routes answer 404); a mapped
 * session answers the control plane's payload verbatim, including `live: false`
 * for a session the child holds no Agent for.
 */
export async function getRuntimeTeamTasks(sessionID: string, options: { ensureLive?: boolean } = {}) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  // Board recovery after a host restart must read the live board before it can
  // release a lost board step; the ordinary read API stays lazy so opening a
  // cold session never resumes an Agent by accident.
  if (options.ensureLive === true) await runtime.ensureLiveSession(mapping.dshSessionID)
  const live = await runtime.control.teamTasks(mapping.dshSessionID)
  if (live?.live === true) return live
  // A cold session has no live Agent for the Team route; read the durable
  // agentTeam projection from the DSH summary so the historical board remains
  // readable (the UI treats live=false as read-only).
  const summaries = await runtime.control.listAllSessions().catch(() => [])
  const summary = (summaries as Array<Record<string, unknown>>).find(
    (item) => item.sessionId === mapping.dshSessionID || item.id === mapping.dshSessionID,
  )
  if (summary === undefined) return live
  const raw = asRecord(asRecord(asRecord(summary.projections).values).agentTeam)
  const projection = asRecord(raw.agentTeam ?? raw)
  if (!Array.isArray(projection.tasks) && typeof projection.enabled !== "boolean") return live
  return {
    live: false,
    source: "projection",
    enabled: projection.enabled === true,
    tasks: Array.isArray(projection.tasks) ? (projection.tasks as RuntimeTeamTask[]) : [],
    ...(typeof projection.failure === "string" ? { failure: projection.failure } : {}),
  } satisfies RuntimeTeamTasks
}

/**
 * M11-B-5 / M10-E (E-1 / E-2): the Agent Instances of one session's family.
 *
 * The identity facts come from DSH's session headers/list summaries and the
 * product mapping; the live projections enrich timing, catalog, goal and task
 * ownership. A cold instance stays visible with its durable identity, but its
 * status is `unknown` — never `idle`. `undefined` means the id is not a mapped
 * runtime session and the routes answer 404.
 */
/**
 * Persist the durable identity facts the live DSH headers just proved. A later
 * cold read (the runtime stopped by the operator) can then still show the
 * preset and parent edge without starting a process or inventing a value.
 */
function syncAgentInstanceMappingFacts(facts: readonly AgentInstanceFacts[], requested: RuntimeSessionMapping) {
  const family = agentInstanceFamily(facts, requested.dshSessionID)
  const familyIDs = new Set(family.ids)
  for (const fact of facts) {
    if (!familyIDs.has(fact.dshSessionID)) continue
    const mapping = RuntimeSessionMap.get(fact.dshSessionID)
    if (mapping === undefined) {
      const parent = fact.parentDSHSessionID
      const parentMapping = parent === undefined ? undefined : RuntimeSessionMap.get(parent)
      RuntimeSessionMap.upsert({
        dshSessionID: fact.dshSessionID,
        octoSessionID: SessionID.descending(),
        directory: parentMapping?.directory ?? fact.cwd ?? requested.directory,
        engine: engineForNewChild(parent),
        migrated: false,
        ...(parent === undefined ? {} : { parentDSHSessionID: parent }),
        ...(fact.origin === undefined ? {} : { origin: fact.origin }),
        ...(fact.preset === undefined ? {} : { agentPreset: fact.preset }),
        ...(fact.agent === undefined ? {} : { agent: fact.agent }),
        ...(fact.title === undefined ? {} : { title: fact.title }),
      })
      continue
    }
    const agentPreset = fact.preset ?? mapping.agentPreset
    const parentDSHSessionID = fact.parentDSHSessionID ?? mapping.parentDSHSessionID
    const origin = fact.origin ?? mapping.origin
    if (
      agentPreset === mapping.agentPreset &&
      parentDSHSessionID === mapping.parentDSHSessionID &&
      origin === mapping.origin
    ) {
      continue
    }
    RuntimeSessionMap.upsert({
      ...mapping,
      ...(agentPreset === undefined ? {} : { agentPreset }),
      ...(parentDSHSessionID === undefined ? {} : { parentDSHSessionID }),
      ...(origin === undefined ? {} : { origin }),
    })
  }
}

/**
 * The cold family view: mappings alone, never a runtime start and never a
 * fabricated live status. M12.1-3-2 keeps a stopped workspace stopped; the
 * collaboration panel still needs to show who exists while it waits to
 * reconnect.
 */
function coldAgentInstances(mapping: RuntimeSessionMapping) {
  const facts = agentInstanceFacts({ headers: [], summaries: [], mappings: RuntimeSessionMap.list() })
  const family = agentInstanceFamily(facts, mapping.dshSessionID)
  const byID = new Map(facts.map((fact) => [fact.dshSessionID, fact]))
  const productSessionIDs = new Set(
    facts.flatMap((fact) => (fact.productSessionID === undefined ? [] : [fact.productSessionID])),
  )
  const planFlags = agentInstancePlanFlags(
    TaskRegistry.list()
      .filter((task) => task.kind === "plan" && task.sessionID !== undefined && productSessionIDs.has(task.sessionID))
      .map((task) => TaskPlan.status(task.id)),
    productSessionIDs,
  )
  return {
    rootID: family.rootID === undefined ? undefined : agentInstanceID(family.rootID),
    requestedID: agentInstanceID(mapping.dshSessionID),
    instances: family.ids.map((id) => {
      const fact = byID.get(id)
      if (fact === undefined) throw new Error(`agent instance fact ${id} disappeared`)
      const plan = fact.productSessionID === undefined ? undefined : planFlags.get(fact.productSessionID)
      return buildAgentInstance({ ...fact, ...(plan ?? {}) })
    }),
  }
}

export async function getRuntimeAgentInstances(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  let runtime: Awaited<ReturnType<typeof runtimeForSession>>
  try {
    runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  } catch (error) {
    if (error instanceof Error && error.message.includes("was stopped by the operator")) {
      return coldAgentInstances(mapping)
    }
    throw error
  }
  const [persistence, summaries] = await Promise.all([
    runtime.control.persistence(),
    runtime.control.listAllSessions(),
  ])
  const facts = agentInstanceFacts({
    headers: persistence.sessions ?? [],
    summaries,
    mappings: RuntimeSessionMap.list(),
  })
  syncAgentInstanceMappingFacts(facts, mapping)
  const family = agentInstanceFamily(facts, mapping.dshSessionID)
  if (family.ids.length === 0) {
    return {
      rootID: undefined,
      requestedID: agentInstanceID(mapping.dshSessionID),
      instances: [],
    }
  }
  const byID = new Map(facts.map((fact) => [fact.dshSessionID, fact]))
  const productSessionIDs = new Set(
    facts.flatMap((fact) => (fact.productSessionID === undefined ? [] : [fact.productSessionID])),
  )
  const planFlags = agentInstancePlanFlags(
    TaskRegistry.list()
      .filter((task) => task.kind === "plan" && task.sessionID !== undefined && productSessionIDs.has(task.sessionID))
      .map((task) => TaskPlan.status(task.id)),
    productSessionIDs,
  )
  const enrich = new Map<string, Partial<AgentInstanceFacts>>()
  const catalogs = new Map<string, AgentInstanceCatalogEntry[]>()
  const tasks: Array<{
    id: string
    subject: string
    status: string
    revision?: number
    ownerId?: string
  }> = []

  await Promise.all(
    family.ids.map(async (id) => {
      const fact = byID.get(id)
      if (fact?.live !== true) return
      const [projection, state] = await Promise.all([
        runtime.control
          .projection(id, "subagentTiming,subagentCatalog,goal,agentTeam")
          .catch(() => undefined),
        runtime.control.state(id).catch(() => undefined),
      ])
      const enriched = agentInstanceEnrichment(projection?.values as Record<string, unknown> | undefined)
      if (enriched.catalog.length > 0) catalogs.set(id, enriched.catalog)
      tasks.push(...enriched.tasks)
      enrich.set(id, {
        ...(enriched.timing === undefined ? {} : { timing: enriched.timing }),
        ...(enriched.goal === undefined ? {} : { goal: enriched.goal }),
        ...(enriched.teamFailure === undefined ? {} : { teamFailure: enriched.teamFailure }),
        queued: (state?.queue?.length ?? 0) > 0 || (state?.pendingInput?.length ?? 0) > 0,
      })
    }),
  )

  for (const id of family.ids) {
    const parent = byID.get(id)?.parentDSHSessionID
    if (parent === undefined) continue
    const entry = catalogs.get(parent)?.find((candidate) => candidate.id === id)
    if (entry !== undefined) enrich.set(id, { ...(enrich.get(id) ?? {}), catalog: entry })
  }

  for (const id of family.ids) {
    const owned = tasks.filter((task) => task.ownerId === id)
    const current = owned.find((task) => task.status === "in_progress") ?? owned[owned.length - 1]
    if (current === undefined) continue
    const { ownerId: _ownerId, ...task } = current
    enrich.set(id, { ...(enrich.get(id) ?? {}), currentTask: task })
  }

  return {
    rootID: family.rootID === undefined ? undefined : agentInstanceID(family.rootID),
    requestedID: agentInstanceID(mapping.dshSessionID),
    instances: family.ids.map((id) => {
      const fact = byID.get(id)
      if (fact === undefined) throw new Error(`agent instance fact ${id} disappeared`)
      const runtimeInstance = RuntimeInstances.forSession(id)
      const turn = RuntimeTurns.get(id)
      const activity = runtimeSessionActivity(id)
      const plan = fact.productSessionID === undefined ? undefined : planFlags.get(fact.productSessionID)
      return buildAgentInstance({
        ...fact,
        ...(plan ?? {}),
        ...(enrich.get(id) ?? {}),
        ...(activity === undefined
          ? {}
          : {
              openToolCalls: activity.openToolCalls,
              pendingApprovals: activity.pendingApprovals,
              ...(activity.lastTurnEnd === undefined ? {} : { lastTurnEnd: activity.lastTurnEnd }),
            }),
        ...(runtimeInstance === undefined ? {} : { runtimeInstanceID: runtimeInstance.instanceID }),
        ...(turn === undefined ? {} : { currentTurn: turn.turn, currentStep: turn.step }),
      })
    }),
  }
}

/**
 * H-2 global Goal overview source: read the durable goal of every mapped DSH
 * session from one DSH home, without starting a projection read per session.
 * A summary's goal is enough; a session without a goal is omitted.
 */
export async function listRuntimeGoals() {
  const mappings = RuntimeSessionMap.list()
  const first = mappings[0]
  if (first === undefined) return []
  const runtime = await runtimeForSession(first.dshSessionID, first.directory)
  const [persistence, summaries] = await Promise.all([
    runtime.control.persistence(),
    runtime.control.listAllSessions(),
  ])
  const facts = agentInstanceFacts({
    headers: persistence.sessions ?? [],
    summaries,
    mappings,
  })
  return facts.flatMap((fact) =>
    fact.goal === undefined
      ? []
      : [
          {
            dshSessionID: fact.dshSessionID,
            ...(fact.productSessionID === undefined ? {} : { productSessionID: fact.productSessionID }),
            ...(fact.title === undefined ? {} : { title: fact.title }),
            ...(fact.agent === undefined ? {} : { agent: fact.agent }),
            goal: fact.goal,
          },
        ],
  )
}

/** Create one task on DSH's native task board (M11-B-3, C-4 S2). */
export async function createRuntimeTeamTask(
  sessionID: string,
  input: { subject: string; description: string; blockedBy?: string[]; writeScopes?: string[] },
  expectedDirectory?: string,
) {
  assertRuntimeSessionOwned(sessionID, expectedDirectory)
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await runtime.ensureLiveSession(mapping.dshSessionID)
  return runtime.control.createTeamTask(mapping.dshSessionID, input)
}

/** CAS-mutate one task on DSH's native task board (M11-B-3, C-4 S2). */
export async function updateRuntimeTeamTask(
  sessionID: string,
  input: Parameters<AgentRuntime["control"]["updateTeamTask"]>[1],
  expectedDirectory?: string,
) {
  assertRuntimeSessionOwned(sessionID, expectedDirectory)
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await runtime.ensureLiveSession(mapping.dshSessionID)
  return runtime.control.updateTeamTask(mapping.dshSessionID, input)
}

/** Enable/disable Agent Teams for a root session (M11-B-3, C-4 S2). */
export async function setRuntimeTeamTasksEnabled(sessionID: string, enabled: boolean, expectedDirectory?: string) {
  assertRuntimeSessionOwned(sessionID, expectedDirectory)
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await runtime.ensureLiveSession(mapping.dshSessionID)
  const firstTurn = mapping.engine === "native" && !mapping.materialized && !mapping.migrated && !mapping.parentDSHSessionID
  return runtime.control.setTeamTasksEnabled(mapping.dshSessionID, enabled, firstTurn)
}

/** Native goal mutation (M11-B-3, C-4 S2). */
export async function runtimeGoalAction(
  sessionID: string,
  input: Parameters<AgentRuntime["control"]["goalAction"]>[1],
  expectedDirectory?: string,
) {
  assertRuntimeSessionOwned(sessionID, expectedDirectory)
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  // A paused goal may be edited/resumed after a restart: resume a persisted
  // session's Agent first, while a blank session keeps the lazy path.
  await runtime.ensureLiveSession(mapping.dshSessionID)
  const turnBefore = input.action === "pause" ? RuntimeTurns.get(mapping.dshSessionID) : undefined
  const result = await runtime.control.goalAction(mapping.dshSessionID, input)
  // A03: pause must also stop the in-flight provider request. DSH's goal
  // pause disarms future rounds; cancelling the session's current turn aborts
  // the model fetch and leaves running child tasks alone.
  if (input.action === "pause") {
    const turnAfter = RuntimeTurns.get(mapping.dshSessionID)
    // M14 T3: a turn that only became visible while the pause RPC was in
    // flight is not necessarily the execution the user paused. Leave it alone
    // instead of aborting a newly accepted unrelated request.
    const advanced = turnAfter !== undefined && (turnBefore === undefined || turnAfter.turn !== turnBefore.turn)
    if (!advanced) {
      cancelModelRequests(runtime, mapping.dshSessionID)
      await abortDshSession(runtime, mapping.dshSessionID).catch(() => {})
    }
  }
  return result
}

/**
 * The model switch a busy session queued for its next turn (M11-0-13 / R-120).
 * `null` means nothing is pending; an unmapped id answers `undefined`.
 */
export function getRuntimeQueuedRoute(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  return { queued: queuedPromptRoute(mapping.dshSessionID) ?? null }
}

/** The blocks one pending inbox item currently holds, or undefined when it cannot be read. */
async function queuedItemContent(runtime: AgentRuntime, dshSessionID: string, itemId: string) {
  try {
    const projection = await runtime.control.projection(dshSessionID, "inbox")
    const inbox = (projection.values as { inbox?: Record<string, unknown> }).inbox
    for (const list of Object.values(inbox ?? {})) {
      if (!Array.isArray(list)) continue
      const item = (list as Array<{ id?: string; content?: unknown[] }>).find((entry) => entry.id === itemId)
      if (Array.isArray(item?.content)) return item.content
    }
  } catch {
    // A projection that cannot be read falls back to the text-only edit.
  }
  return undefined
}

/** Mutate one pending DSH next-turn item (edit, remove, or steer). */
export async function updateRuntimeQueue(
  sessionID: string,
  itemId: string,
  action: RuntimeQueueAction,
) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  if (action.kind !== "edit") return runtime.control.queueAction(mapping.dshSessionID, itemId, action)
  // C03: an edit replaces the text only. Every other block of the queued item —
  // an attachment above all — stays bound to it.
  const content = await queuedItemContent(runtime, mapping.dshSessionID, itemId)
  const merged = content === undefined ? undefined : mergedQueueEditContent(content, action.text)
  return runtime.control.queueAction(
    mapping.dshSessionID,
    itemId,
    merged === undefined ? action : { ...action, content: merged },
  )
}

/**
 * C03: the content an edit of a queued item sends. The new text leads, and every
 * other block the item already carried — an attachment above all — stays bound
 * to it; an unreadable item falls back to the text-only edit at the call site.
 */
export function mergedQueueEditContent(content: unknown[], text: string) {
  return [{ type: "text", text }, ...content.filter((block) => (block as { type?: string }).type !== "text")]
}

/** The session's own DSH goal (M10-C-4 S1). */
/**
 * M13: the durable goal in a DSH session summary, without starting an Agent.
 * The projection carries the goal snapshot (id/revision/phase) but deliberately
 * no process-local activation; a cold session's continuation is disarmed.
 */
function goalFromSummary(summary: Record<string, unknown> | undefined) {
  if (summary === undefined) return undefined
  const raw = asRecord(asRecord(asRecord(summary.projections).values).goal ?? summary.goal)
  const goal = asRecord(raw.goal ?? raw)
  if (
    typeof goal.id !== "string" ||
    typeof goal.revision !== "number" ||
    typeof goal.objective !== "string" ||
    typeof goal.phase !== "string"
  ) {
    return undefined
  }
  return {
    id: goal.id,
    revision: goal.revision,
    objective: goal.objective,
    phase: goal.phase,
    ...(typeof goal.maxGoalRounds === "number" ? { maxGoalRounds: goal.maxGoalRounds } : {}),
    ...(typeof raw.roundsStarted === "number" ? { roundsStarted: raw.roundsStarted } : {}),
    ...(typeof goal.blockedReason === "object" && goal.blockedReason !== null
      ? { blockedReason: goal.blockedReason }
      : {}),
  }
}

export async function getRuntimeGoal(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const live = await runtime.control.goal(mapping.dshSessionID)
  if (live?.live === true) return live
  // A cold session has no live Agent for `/session/goal`. The durable goal
  // projection carries the latest CAS revision and admitted round count, even
  // when the session summary is stale.
  const projection = await runtime.control.projection(mapping.dshSessionID, "goal").catch(() => undefined)
  const value = projection?.values?.goal as
    | {
        goal?: Record<string, unknown>
        roundsStarted?: number
        createdAt?: number
        updatedAt?: number
      }
    | null
    | undefined
  if (value === null) return { live: false, goal: null }
  if (value?.goal) {
    return {
      live: false,
      goal: {
        ...value.goal,
        roundsStarted: value.roundsStarted ?? 0,
        createdAt: value.createdAt ?? 0,
        updatedAt: value.updatedAt ?? 0,
        activation: "disarmed" as const,
      },
    }
  }
  // Older logs may have no goal projection yet; fall back to the summary.
  const summaries = await runtime.control.listAllSessions().catch(() => [])
  const summary = (summaries as Array<Record<string, unknown>>).find(
    (item) => item.sessionId === mapping.dshSessionID || item.id === mapping.dshSessionID,
  )
  const goal = goalFromSummary(summary)
  return goal === undefined ? live : { live: false, goal: { ...goal, activation: "disarmed" } }
}

/** The process-local background jobs of one DSH session (M10-C-4 S1). */
export async function getRuntimeJobs(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.jobs(mapping.dshSessionID)
}

/** Retained output of one background job (M11-B-3). */
export async function readRuntimeJob(sessionID: string, jobId: string, from = 0) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.jobRead(mapping.dshSessionID, jobId, from)
}

/** One background job projection (M10-C-4 S1). */
export async function getRuntimeJob(sessionID: string, jobId: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.job(mapping.dshSessionID, jobId)
}

/** Wait for one background job to settle or time out (M11-B-3). */
export async function waitRuntimeJob(sessionID: string, jobId: string, timeoutMs = 10_000) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.waitJob(mapping.dshSessionID, jobId, timeoutMs)
}

/** Stop one background job on a human's behalf (M11-B-3). */
export async function killRuntimeJob(sessionID: string, jobId: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.killJob(mapping.dshSessionID, jobId)
}

/** Start the native job that represents a dispatch action (M11-B-3, C-4 S2). */
export async function startRuntimeJob(
  sessionID: string,
  input: { kind?: string; label?: string; prompt?: string; requestId?: string } = {},
) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.startJob(mapping.dshSessionID, input)
}

/** Settle a host-owned dispatch job (M11-B-3, C-4 S2). */
export async function completeRuntimeJob(
  sessionID: string,
  jobId: string,
  input: { status?: "completed" | "failed"; detail?: string; result?: string } = {},
) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.completeJob(mapping.dshSessionID, jobId, input)
}

/** The root of one DSH session's subagent tree and its capacity (M10-C-4 S1). */
export async function getRuntimeSubagentTree(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.subagentTree(mapping.dshSessionID)
}

/** The session log export `dsh-session-log-export` serves (M10-C-1). */
export async function exportRuntimeSessionLog(sessionID: string, format: "zip" | "markdown") {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.logExport(mapping.dshSessionID, format)
}

/**
 * The files a DSH session changed, in the product's `Snapshot.FileDiff` shape
 * (M10-C-1).
 *
 * `undefined` means "not a runtime session" (the caller falls through to the
 * in-tree reader); a runtime session whose composition mounts no
 * `workspace-changes` answers with an empty list.
 */
export async function getRuntimeSessionDiff(
  sessionID: string,
  options: { ensureLive?: boolean } = {},
): Promise<Snapshot.FileDiff[] | undefined> {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  // Sharing re-checks access against a cold session too. The DSH workspace
  // projection is only answered by a live Agent after a host restart.
  if (options.ensureLive === true) await runtime.ensureLiveSession(mapping.dshSessionID)
  return readSessionDiff(runtime.control, mapping.dshSessionID)
}

/** A30: one deliverable a user explicitly authorized for the simulated receiver. */
export type RuntimeDeliverableRef = {
  /** The root or descendant that produced the file; omitted means the root. */
  sessionID?: string
  path: string
}

type SimulatedShare = { rootSessionID: string; sessionID: string; path: string; at: number }
const simulatedShares: SimulatedShare[] = []

/**
 * A30 test receiver: records exactly what the user-confirmed share contained.
 * The acceptance host has no share service, so verification reads this
 * in-process record; the ordinary UI path still requires an explicit confirm.
 */
export function receivedSimulatedDeliverables() {
  return [...simulatedShares]
}

function invalidDeliverable(message: string) {
  log.warn("deliverable share rejected", { message })
  return Object.assign(new Error(message), { code: "INVALID_REQUEST" })
}

function authorizedDeliverablePath(directory: string, file: string) {
  if (!file || path.isAbsolute(file) || file.split(/[\\/]/).some((part) => part === "..")) return undefined
  const root = path.resolve(directory)
  const target = path.resolve(root, file)
  if (target !== root && !target.startsWith(root + path.sep)) return undefined
  try {
    if (!existsSync(target)) return undefined
    const realRoot = realpathSync(root)
    const realTarget = realpathSync(target)
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) return undefined
  } catch {
    return undefined
  }
  return target
}

/**
 * M13 A30: user-confirmed simulated sharing of deliverables. Every file is
 * re-authorized against the current session diff, the owning workspace, and
 * the real filesystem before anything is recorded. An unknown, deleted or
 * escaped path rejects the whole batch, so an injected file is never sent.
 */
export async function shareRuntimeDeliverables(
  sessionID: string,
  input: { files: readonly RuntimeDeliverableRef[] },
  expectedDirectory?: string,
) {
  assertRuntimeSessionOwned(sessionID, expectedDirectory)
  const root = mappingFor(sessionID)
  if (!root) return undefined
  const family = [
    root,
    ...RuntimeSessionMap.list().filter((entry) =>
      RuntimeSessionMap.ancestry(entry.dshSessionID).includes(root.dshSessionID),
    ),
  ]
  if (family.some((entry) => !runtimeSessionOwnedBy(entry.octoSessionID, root.directory))) {
    throw invalidDeliverable("the deliverable family crosses a workspace boundary")
  }
  const diffs = new Map<string, Snapshot.FileDiff[]>()
  for (const entry of family) {
    // Only the root can be resumed directly; DSH refuses to resume a subagent
    // session on its own. Ensure the root is live once, then read the family's
    // current diffs without trying to resurrect children.
    const diff = await getRuntimeSessionDiff(
      entry.octoSessionID,
      entry.octoSessionID === root.octoSessionID ? { ensureLive: true } : {},
    )
    diffs.set(entry.octoSessionID, diff ?? [])
  }
  const authorized: SimulatedShare[] = []
  const seen = new Set<string>()
  for (const requested of input.files) {
    if (typeof requested?.path !== "string" || requested.path.length === 0) {
      throw invalidDeliverable("a deliverable path is required")
    }
    const sourceID = requested.sessionID ?? root.octoSessionID
    const source = family.find(
      (entry) => entry.octoSessionID === sourceID || entry.dshSessionID === sourceID || entry.dshSessionID === `dsh:${sourceID}`,
    )
    if (source === undefined) throw invalidDeliverable(`deliverable "${requested.path}" is outside this session family`)
    const current = (diffs.get(source.octoSessionID) ?? []).find((file) => file.file === requested.path)
    if (current === undefined || current.status === "deleted") {
      throw invalidDeliverable(`deliverable "${requested.path}" is not available in this session`)
    }
    if (authorizedDeliverablePath(source.directory, requested.path) === undefined) {
      throw invalidDeliverable(`deliverable "${requested.path}" is missing or outside the workspace`)
    }
    const key = `${source.octoSessionID}\0${requested.path}`
    if (seen.has(key)) continue
    seen.add(key)
    authorized.push({
      rootSessionID: root.octoSessionID,
      sessionID: source.octoSessionID,
      path: requested.path,
      at: Date.now(),
    })
  }
  if (authorized.length === 0) throw invalidDeliverable("select at least one deliverable")
  simulatedShares.push(...authorized)
  return {
    live: true,
    receiver: "simulated",
    count: authorized.length,
    files: authorized.map(({ sessionID: source, path: file }) => ({ sessionID: source, path: file })),
  }
}

/** Rename a DSH session (the only update field with a native equivalent). */
export async function renameRuntimeSession(octoSessionID: string, title: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  // `session/rename` resolves its Agent through the DSH session controller,
  // which resumes a cold persisted session outside the SDK server and would
  // make the next prompt fail with "already owned by an active write handle".
  // A cold session keeps the product projection/mapping title; the DSH log
  // title follows the next prompt that actually creates its Agent.
  if (await runtime.hasLiveAgent(mapping.dshSessionID)) {
    try {
      await runtime.control.sessionRename(mapping.dshSessionID, title)
    } catch (error) {
      const missing =
        error instanceof ControlPlaneError && (error.status === 404 || error.code === "session/not-found")
      // A session created through the product has no DSH log until its first
      // prompt. Its title still has to survive, so an absent DSH row is expected
      // only while the mapping says nothing was materialized.
      if (!missing || mapping.materialized) throw error
    }
  }
  // The list prefers the projection title, so a rename must update it too —
  // and lock it, or DSH's own title generation overwrites the explicit rename.
  setProjectionTitle(mapping.dshSessionID, title, {
    octoSessionID: mapping.octoSessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    migrated: mapping.migrated,
    createdAt: mapping.createdAt,
  })
  RuntimeSessionMap.upsert({
    dshSessionID: mapping.dshSessionID,
    octoSessionID: mapping.octoSessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    title,
    migrated: mapping.migrated,
  })
  return getRuntimeSessionInfo(octoSessionID)
}

/** Event seq of one projected message (the DSH fork boundary). */
async function messageSeq(octoSessionID: string, dshSessionID: string, messageID: string) {
  const runtime = await runtimeForSession(dshSessionID, RuntimeSessionMap.byOctoSession(octoSessionID)?.directory ?? process.cwd())
  // Read the whole log in bounded pages: one 100k call silently truncated a
  // longer session, and the fork boundary then looked like `message/not-found`.
  const events = await collectRuntimeEvents(runtime.control, dshSessionID)
  for (const raw of events as Array<{ type?: string; seq?: number; data?: Record<string, unknown> }>) {
    if (raw.type !== "user/message" && raw.type !== "assistant/message") continue
    const data = asRecord(raw.data)
    const message = asRecord(data.message ?? data)
    const id = typeof message.id === "string" ? message.id : undefined
    if (id !== undefined && `msg_${id}` === messageID) return raw.seq
    if (id !== undefined && id === messageID) return raw.seq
  }
  return undefined
}

/** An empty product session for a fork with no DSH prefix to copy. */
async function createEmptyFork(mapping: RuntimeSessionMapping) {
  const sessionID = SessionID.descending()
  RuntimeSessionMap.upsert({
    dshSessionID: sessionID,
    octoSessionID: sessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    ...(mapping.workspaceID === undefined ? {} : { workspaceID: mapping.workspaceID }),
    ...(mapping.title === undefined ? {} : { title: mapping.title }),
    engine: nativeAgentEnabled() ? "native" : "legacy",
    origin: "fork",
    migrated: false,
  })
  const created = RuntimeSessionMap.get(sessionID)!
  const inherited = created.title
  if (inherited !== undefined) {
    setProjectionTitle(sessionID, inherited, {
      octoSessionID: created.octoSessionID,
      directory: created.directory,
      ...(created.agent === undefined ? {} : { agent: created.agent }),
      migrated: created.migrated,
      createdAt: created.createdAt,
    })
  }
  return buildSessionInfo(created, {
    projectID: await resolveProjectID(created.directory),
    title: inherited ?? "Forked session",
    updatedAt: Date.now(),
  })
}

/**
 * Fork a DSH session and map the fork to a product session id (P0-03).
 *
 * When `messageID` is given, the fork happens at that message: the projection
 * already carries each row's event `seq`, which is exactly what the DSH fork
 * accepts. `before` moves the inclusive cut to the previous event so the target
 * message itself is not copied into the new context.
 */
export async function forkRuntimeSession(
  octoSessionID: string,
  input: { atSeq?: number; messageID?: string; before?: boolean } = {},
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined

  // An empty product session has no DSH log to fork. A fork of it is another
  // empty session, not a DSH error.
  if (mapping.materialized !== true && input.atSeq === undefined && input.messageID === undefined) {
    return createEmptyFork(mapping)
  }

  let atSeq = input.atSeq
  if (input.messageID !== undefined) {
    atSeq = await messageSeq(octoSessionID, mapping.dshSessionID, input.messageID)
    if (atSeq === undefined) {
      throw Object.assign(new Error(`message not found in session: ${input.messageID}`), { code: "message/not-found" })
    }
  }
  if (input.before === true && atSeq !== undefined) atSeq -= 1
  if (atSeq !== undefined && atSeq < 0) return createEmptyFork(mapping)

  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const forked = await runtime.control.sessionFork({
    sessionId: mapping.dshSessionID,
    ...(atSeq === undefined ? {} : { atSeq }),
  })
  const dshSessionID = String(forked.sessionId ?? "")
  if (dshSessionID.length === 0) throw new Error("the DSH fork returned no session id")
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    ...(mapping.workspaceID === undefined ? {} : { workspaceID: mapping.workspaceID }),
    engine: nativeAgentEnabled() ? "native" : "legacy",
    origin: "fork",
    migrated: false,
  })
  const created = RuntimeSessionMap.get(dshSessionID)!
  const inherited = created.title ?? mapping.title
  // The fork inherits the parent's title, which is a product decision: lock it
  // so DSH's own title generation for the copied history cannot overwrite it.
  if (inherited !== undefined) {
    setProjectionTitle(dshSessionID, inherited, {
      octoSessionID: created.octoSessionID,
      directory: created.directory,
      ...(created.agent === undefined ? {} : { agent: created.agent }),
      migrated: created.migrated,
      createdAt: created.createdAt,
    })
  }
  return buildSessionInfo(created, {
    projectID: await resolveProjectID(created.directory),
    title: inherited ?? "Forked session",
    updatedAt: Date.now(),
  })
}

/** Run a slash command on a DSH session through the SDK query entry. */
export async function commandRuntimeSession(
  octoSessionID: string,
  command: string,
  args?: string,
  parts: readonly CommandContentPart[] = [],
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await applyRuntimeInsightWorkdir(runtime, mapping)
  const text = `/${command}${args ? ` ${args}` : ""}`
  const blocks = await toCommandContentBlocks(text, parts)
  const context = commandContext(parts)
  const turn = commandTurnContext(parts)
  return runtimeCommandQueue(mapping.dshSessionID, async () => {
    if (context.length > 0) await runtime.control.setContext(mapping.dshSessionID, context)
    await runtime.control.setTurnContext(mapping.dshSessionID, turn)
    try {
      return await runtime.query(mapping.dshSessionID, blocks)
    } finally {
      await runtime.control.setTurnContext(mapping.dshSessionID, "").catch(() => {})
    }
  })
}

/**
 * M13: interrupt one descendant's current turn. The host verifies the target
 * is a mapped descendant in the same directory before asking DSH; a stale or
 * foreign id is refused, never forwarded.
 */
export async function interruptRuntimeSubagent(octoSessionID: string, childSessionID: string) {
  const root = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!root) return undefined
  const childID = childSessionID.startsWith("dsh:") ? childSessionID.slice(4) : childSessionID
  const child = RuntimeSessionMap.resolve(childID)
  if (!child) throw Object.assign(new Error("unknown child session"), { code: "INVALID_REQUEST" })
  const descendant =
    child.dshSessionID === root.dshSessionID ||
    RuntimeSessionMap.ancestry(child.dshSessionID).includes(root.dshSessionID)
  if (!descendant || child.directory !== root.directory) {
    throw Object.assign(new Error("the target is not a descendant of this session"), { code: "INVALID_REQUEST" })
  }
  const runtime = await runtimeForSession(root.dshSessionID, root.directory)
  return runtime.control.subagentInterrupt(child.dshSessionID)
}

/** M13: the engine bound to one mapped session (native or legacy). */
export function getRuntimeSessionEngine(sessionID: string) {
  return engineForSession(sessionID)
}

/** M13: tools visible to one live session's Agent after its engine mask. */
/**
 * Per-turn workspace change summaries of one session (M10-C-1).
 *
 * The product's produced-file list only knows about `write` / `edit` tool calls;
 * a file a turn created through another tool (bash, for one) shows up here.
 */
export async function getRuntimeSessionWorkspaceChanges(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.workspaceChanges(mapping.dshSessionID)
}

/**
 * Which DSH turn each message of one session belongs to.
 *
 * `workspace/changes` summaries are per DSH turn while the product addresses
 * rows by message id, so a client cannot tell which summary belongs to the turn
 * it renders. DSH stamps `turn` on `turn/start` and `assistant/message`; a user
 * message belongs to the turn that started before it.
 */
/**
 * When each changed file of one session was last written.
 *
 * `workspace/changes` summarizes a whole DSH turn, and DSH splices every queued
 * prompt into that turn, so the summary cannot say which product turn wrote a
 * file. The file's own modification time can: a caller compares it with the
 * `created` of the user messages around it.
 */
export async function getRuntimeSessionFileOrigins(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const payload = await runtime.control.workspaceChanges(mapping.dshSessionID)
  const origins: Record<string, number> = {}
  for (const change of payload.changes ?? []) {
    const cwd = change.summary?.cwd
    if (!cwd) continue
    for (const file of change.summary?.files ?? []) {
      try {
        origins[file.path] = statSync(path.join(cwd, file.path)).mtimeMs
      } catch {
        // A file the summary names but that is gone now has no origin to report.
      }
    }
  }
  return { origins }
}

export async function getRuntimeSessionMessageTurns(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const events = await collectRuntimeEvents(runtime.control, mapping.dshSessionID)
  const turns: Record<string, number> = {}
  /** Event-log position of each message, so a caller can window summaries by it. */
  const seqs: Record<string, number> = {}
  let current: number | undefined
  for (const raw of events) {
    const event = raw as { type?: string; data?: unknown; seq?: number }
    const data = asRecord(event.data)
    const seq = typeof event.seq === "number" ? event.seq : undefined
    if (event.type === "turn/start" && typeof data.turn === "number") current = data.turn
    if (event.type === "user/message" && typeof data.id === "string" && data.id.length > 0) {
      const id = messageIDOf(data.id, "")
      if (current !== undefined) turns[id] = current
      if (seq !== undefined) seqs[id] = seq
    }
    if (event.type === "assistant/message") {
      const id = asRecord(data.message).id
      if (typeof id === "string" && id.length > 0) {
        const messageID = messageIDOf(id, "")
        if (typeof data.turn === "number") turns[messageID] = data.turn
        if (seq !== undefined) seqs[messageID] = seq
      }
    }
  }
  return { turns, seqs }
}

export async function getRuntimeSessionTools(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  const payload = await runtime.control.sessionTools(mapping.dshSessionID)
  // The control plane answers names only; the source travels beside them so a
  // caller can tell two same-named tools apart without asking DSH for a field
  // it does not expose.
  const sources = Object.fromEntries((payload.tools ?? []).map((name) => [name, toolSourceOf(name)]))
  return { ...payload, sources }
}

/**
 * Where one visible tool comes from.
 *
 * DSH names an MCP server's tools `mcp__<server>__<tool>`; every other name is
 * a DSH built-in or a tool a mounted plugin contributes. The server name is
 * read up to the first `__` after the prefix, which is exact for server names
 * without a double underscore.
 */
export function toolSourceOf(name: string): { kind: "mcp"; server: string } | { kind: "builtin" } {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? { kind: "mcp", server: match[1]! } : { kind: "builtin" }
}

/** M15 T2.2: the slash commands one live session's Agent can invoke. */
export async function getRuntimeSessionCommands(sessionID: string) {
  const mapping = mappingFor(sessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  return runtime.control.sessionCommands(mapping.dshSessionID)
}

/**
 * M13: run a DSH slash command through the SDK's `session/query` entry, which
 * executes `ctx.commands.execute`. The command and its direct output are
 * logged as DSH `command/run` / `command/done` events, not as model messages;
 * this is the native `/goal` entry.
 *
 * The SDK entry (not the host command route) is used because a brand-new
 * session has no live Agent yet: `session/query` creates it lazily, and the
 * adapter resumes a persisted session that lost its Agent on restart. A bare
 * command never falls through to a prompt: the SDK only returns
 * `kind: "command"` when the registry admitted the line.
 */
export async function commandRuntimeNative(
  octoSessionID: string,
  line: string,
  parts: readonly CommandContentPart[] = [],
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await applyRuntimeInsightWorkdir(runtime, mapping)
  const blocks = await toCommandContentBlocks(line, parts)
  const context = commandContext(parts)
  const turn = commandTurnContext(parts)
  return runtimeCommandQueue(mapping.dshSessionID, async () => {
    if (context.length > 0) await runtime.control.setContext(mapping.dshSessionID, context)
    await runtime.control.setTurnContext(mapping.dshSessionID, turn)
    try {
      const result = await runtime.query(mapping.dshSessionID, blocks)
      if (result.kind !== "command") {
        throw Object.assign(new Error("the DSH command registry did not accept /goal"), { code: "command/unavailable" })
      }
      // The command events are log-only; flush so an immediate history read sees them.
      await runtime.control.flush(mapping.dshSessionID).catch(() => {})
      RuntimeSessionMap.markMaterialized(mapping.dshSessionID)
      return result
    } finally {
      await runtime.control.setTurnContext(mapping.dshSessionID, "").catch(() => {})
    }
  })
}

/**
 * A valid `MessageV2.WithParts` carrier for the command endpoint response.
 * The durable command record lives in the DSH log; this row only satisfies the
 * existing SDK response shape and is never persisted by the product.
 */
export function nativeCommandMessage(octoSessionID: string, execution: unknown) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const result = (execution as { result?: { text?: string; kind?: string } } | null)?.result
  const text = typeof result?.text === "string" ? result.text : ""
  const [row] = toWithParts(
    [
      {
        type: "assistant/message",
        seq: 0,
        time: Date.now(),
        data: {
          message: {
            id: `cmd_result_${Date.now()}`,
            source: { kind: "model", provider: "dsh", model: "command" },
            content: text.length === 0 ? [] : [{ type: "text", text }],
          },
        },
      },
    ],
    octoSessionID,
    { directory: mapping.directory },
  )
  return row
}

/** One projected message by id, or undefined when the session/message is not a runtime one. */
export async function getRuntimeMessage(octoSessionID: string, messageID: string) {
  const rows = await getRuntimeSessionMessages(octoSessionID)
  return rows?.find((row) => row.info.id === messageID)
}


/** Prompt fields with no DSH equivalent (P0-04). */
export const RUNTIME_UNSUPPORTED_PROMPT_FIELDS = ["noReply", "tools", "format", "system", "extra"] as const

/** Unsupported prompt fields the caller actually sent (empty = fully supported). */
export function unsupportedPromptFields(payload: Record<string, unknown>): string[] {
  return RUNTIME_UNSUPPORTED_PROMPT_FIELDS.filter((field) => payload[field] !== undefined)
}

/**
 * Whether a prompt's model differs from the model the workspace runtime already
 * runs. The common path (the composer resends the same model on every message)
 * must not issue `session/select-model`: DSH validates it against the LLM catalog
 * and answers `session/model-unavailable` on a stale catalog, which used to fail
 * the whole second message with HTTP 500.
 *
 * M10-0-3b: an explicitly requested reasoning effort is part of the selection.
 * DSH replaces the whole selection on `session/select-model`, so an effort that
 * changes while the model stays the same still has to be sent — and an effort
 * that did not change must not re-issue the RPC.
 */
export function needsSessionModelSelect(
  runtime: { provider: string; model: string },
  requested: { providerID?: string; modelID?: string },
  effort?: { requested?: string; applied?: string },
): boolean {
  if (requested.providerID === undefined || requested.modelID === undefined) return false
  if (runtime.provider !== requested.providerID || runtime.model !== requested.modelID) return true
  return effort?.requested !== undefined && effort.requested !== effort.applied
}

/** Reasoning effort the composer asked for, per DSH session (M10-0-3b). */
const requestedVariant = new Map<string, string>()
/** Reasoning effort DSH confirmed for that session through `session/select-model`. */
const appliedVariant = new Map<string, string>()

/**
 * The route a prompt path hands to `runtimeForPrompt` (M10-0-3b).
 *
 * That call issues its own `session/select-model` whenever a route is given, and
 * DSH's selection has no effort field unless one is sent: an effort applied by
 * `selectRuntimeModel` was silently reset to the model default on the very next
 * prompt. The requested effort therefore travels with the route.
 */
function routeWithEffort(dshSessionID: string, route?: { provider: string; model: string }) {
  const effort = requestedVariant.get(dshSessionID)
  if (route === undefined || effort === undefined) return route
  return { ...route, reasoningEffort: effort }
}

/** Efforts DSH advertises for one model of its catalog; empty when unknown. */
function catalogEfforts(catalog: unknown, provider: string, model: string) {
  const groups = (asRecord(catalog).groups ?? []) as Array<Record<string, unknown>>
  const group = groups.find((entry) => entry.id === provider)
  const models = (asRecord(group).models ?? []) as Array<Record<string, unknown>>
  const efforts = asRecord(asRecord(models.find((entry) => entry.id === model)).reasoning).efforts
  return (Array.isArray(efforts) ? efforts : []).map((effort) => String(asRecord(effort).id ?? ""))
}

/**
 * Explicit "the runtime cannot run this reasoning effort" error (M10-0-3b).
 *
 * DSH answers every rejected selection with `session/model-unavailable`, which
 * the host used to swallow. With an effort explicitly requested that swallow
 * means the effort is dropped without a trace, so the caller gets the DSH code,
 * the requested effort, the model and the efforts DSH does advertise.
 */
export async function reasoningEffortUnavailable(
  directory: string,
  runtime: AgentRuntime | undefined,
  model: { providerID: string; modelID: string },
  variant: string,
  cause: unknown,
) {
  // The routing select can refuse before this session-view holds a runtime, so
  // any runtime of the workspace can answer "which efforts does DSH advertise".
  const source = runtime ?? (await getRuntime(directory).catch(() => undefined))
  const catalog = await source?.control.modelCatalog().catch(() => undefined)
  const supported = catalogEfforts(catalog, model.providerID, model.modelID)
  const detail = supported.length > 0 ? `; supported efforts: ${supported.join(", ")}` : ""
  // DSH answers every rejected selection with the same code, so its own words
  // are what tells an unsupported effort from an unavailable model.
  const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : undefined
  const reported = reason === undefined ? "" : ` (runtime: ${reason})`
  return Object.assign(
    new Error(
      `provider "${model.providerID}" model "${model.modelID}" does not support reasoning effort "${variant}"${detail}${reported}`,
    ),
    {
      code: "session/reasoning-effort-unavailable",
      dshCode: "session/model-unavailable",
      provider: model.providerID,
      model: model.modelID,
      reasoningEffort: variant,
      supported,
      cause,
    },
  )
}

/**
 * Apply the prompt's model / reasoning selection to a DSH session through the
 * control plane (P0-04). Returns `undefined` when the id is not a runtime
 * session or no model was requested.
 */
export async function selectRuntimeModel(
  octoSessionID: string,
  payload: { model?: { providerID?: string; modelID?: string }; variant?: string },
) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  if (payload.model?.providerID === undefined || payload.model.modelID === undefined) {
    if (payload.variant !== undefined) throw unsupportedRuntimeOperation("session.prompt(variant without model)")
    return undefined
  }
  const model = { providerID: payload.model.providerID, modelID: payload.model.modelID }
  // The prompt path re-selects the model through `runtimeForPrompt`; it must
  // carry the same effort or it resets the selection made here.
  if (payload.variant === undefined) requestedVariant.delete(mapping.dshSessionID)
  else requestedVariant.set(mapping.dshSessionID, payload.variant)
  const routed = await runtimeForPrompt(mapping.dshSessionID, mapping.directory, {
    provider: model.providerID,
    model: model.modelID,
    ...(payload.variant === undefined ? {} : { reasoningEffort: payload.variant }),
  }).catch((error: unknown) => {
    const code = (error as { code?: string } | undefined)?.code
    // M10-0-3b: routing refuses an unsupported effort by falling back to a
    // dedicated runtime, which would run the turn without the effort at all.
    if (code !== "session/model-unavailable" || payload.variant === undefined) throw error
    return { refused: error } as const
  })
  if ("refused" in routed) {
    log.warn("runtime.reasoning_effort_refused", { sessionID: mapping.dshSessionID, variant: payload.variant, error: String(routed.refused) })
    throw await reasoningEffortUnavailable(mapping.directory, undefined, model, payload.variant!, routed.refused)
  }
  // M10-A-1: `runtimeForPrompt` queues a switch a busy session asked for and
  // applies it before that session's next turn. Issuing the RPC here would move
  // the running session to the new model behind the queue's back, so the
  // product path leaves a queued switch alone.
  if (queuedPromptRoute(mapping.dshSessionID) !== undefined) {
    log.info("runtime.model_switch_queued", {
      sessionID: mapping.dshSessionID,
      requested: `${model.providerID}/${model.modelID}`,
      variant: payload.variant,
    })
    return true
  }
  // The runtime already runs the requested model and effort: selecting again can
  // fail on a stale LLM catalog (DSH answers session/model-unavailable) even
  // though the turn would be correct. Only issue the RPC when something changes.
  if (
    !needsSessionModelSelect(routed, model, {
      requested: payload.variant,
      applied: appliedVariant.get(mapping.dshSessionID),
    })
  )
    return true
  // session/select-model resolves its Agent through the DSH session controller,
  // which resumes a cold persisted session outside the SDK server. The SDK
  // prompt can then no longer attach to that Agent (`already exists`, then
  // `already owned by an active write handle`). Only a session that is already
  // live in this runtime may be re-selected; a cold one takes the start-time
  // route of the dedicated runtime, and an effort is applied from the next turn.
  if (!(await routed.hasLiveAgent(mapping.dshSessionID))) {
    if (payload.variant !== undefined) {
      log.warn("runtime.reasoning_effort_deferred", { sessionID: mapping.dshSessionID, variant: payload.variant })
    }
    return true
  }
  try {
    await routed.control.sessionSelectModel({
      sessionId: mapping.dshSessionID,
      provider: model.providerID,
      model: model.modelID,
      ...(payload.variant === undefined ? {} : { reasoningEffort: payload.variant }),
    })
    if (payload.variant === undefined) appliedVariant.delete(mapping.dshSessionID)
    else appliedVariant.set(mapping.dshSessionID, payload.variant)
  } catch (error) {
    const code = (error as { code?: string } | undefined)?.code
    // not-found: the session is created lazily by the first prompt with the
    // start-time route above, so the effort can only apply from the next turn.
    if (code === "session/not-found") {
      if (payload.variant !== undefined) {
        log.warn("runtime.reasoning_effort_deferred", { sessionID: mapping.dshSessionID, variant: payload.variant })
      }
      return true
    }
    // model-unavailable without an explicit effort: keep the prompt working on
    // the runtime's model instead of failing the whole send (second-message 500).
    if (code !== "session/model-unavailable") throw error
    if (payload.variant === undefined) return true
    // An effort the caller explicitly asked for must never be dropped silently.
    throw await reasoningEffortUnavailable(mapping.directory, routed, model, payload.variant, error)
  }
  return true
}


/** Product-side delete of one DSH message (display-only overlay). */
export function deleteRuntimeMessage(octoSessionID: string, messageID: string) {
  if (!isRuntimeSession(octoSessionID)) return undefined
  MessageOverlay.deleteMessage(octoSessionID, messageID)
  return true
}

/** Product-side part delete (display-only overlay). */
export function deleteRuntimePart(octoSessionID: string, messageID: string, partID: string) {
  if (!isRuntimeSession(octoSessionID)) return undefined
  MessageOverlay.deletePart(octoSessionID, messageID, partID)
  return true
}

/** Product-side text edit of one part (display-only overlay). */
export function editRuntimePart(octoSessionID: string, messageID: string, partID: string, text: string) {
  if (!isRuntimeSession(octoSessionID)) return undefined
  MessageOverlay.editPart(octoSessionID, messageID, partID, text)
  return true
}

/**
 * Revert a DSH session to `messageID`: every later message (and, when a part is
 * given, the later parts of that message) is hidden by the overlay. The DSH
 * context is untouched.
 */
export async function revertRuntimeSession(octoSessionID: string, messageID: string, partID?: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const rows = (await getRuntimeSessionMessages(octoSessionID)) ?? []
  const index = rows.findIndex((row) => row.info.id === messageID)
  if (index === -1) throw Object.assign(new Error(`message not found: ${messageID}`), { code: "message/not-found" })
  const hidden = rows.slice(index + 1).map((row) => row.info.id)
  MessageOverlay.revert(octoSessionID, hidden)
  if (partID !== undefined) {
    const partIndex = rows[index]!.parts.findIndex((part) => part.id === partID)
    if (partIndex !== -1) {
      for (const part of rows[index]!.parts.slice(partIndex + 1)) MessageOverlay.deletePart(octoSessionID, messageID, part.id)
    }
  }
  return getRuntimeSessionInfo(octoSessionID)
}

/** Undo a revert (explicit deletes/edits stay). */
export async function unrevertRuntimeSession(octoSessionID: string) {
  if (!isRuntimeSession(octoSessionID)) return undefined
  MessageOverlay.unrevert(octoSessionID)
  return getRuntimeSessionInfo(octoSessionID)
}


/** Archive/unarchive a DSH session (product-side metadata). */
export async function archiveRuntimeSession(octoSessionID: string, archived: boolean | number | null) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  // The product's `time.archived` is the caller's timestamp (or 0/null to
  // unarchive); only the boolean API form needs a fresh timestamp.
  const archivedAt =
    typeof archived === "number" ? (archived === 0 ? null : archived) : archived ? Date.now() : null
  SessionMeta.upsert(mapping.dshSessionID, { archivedAt })
  return getRuntimeSessionInfo(octoSessionID)
}

/** Pin/unpin a DSH session. */
export async function pinRuntimeSession(octoSessionID: string, pinned: boolean) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  SessionMeta.upsert(mapping.dshSessionID, { pinned })
  return getRuntimeSessionInfo(octoSessionID)
}

/** Manual sidebar order for a DSH session. */
export async function setRuntimeSessionSortOrder(octoSessionID: string, sortOrder: number) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  SessionMeta.upsert(mapping.dshSessionID, { sortOrder })
  return getRuntimeSessionInfo(octoSessionID)
}

/** Runtime sessions whose parent is `octoSessionID`. */
export async function listRuntimeChildren(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const infos = await listRuntimeSessionInfos({ directory: mapping.directory })
  return infos.filter((info) => info.parentID === octoSessionID)
}

function runtimeTodosOf(raw: unknown): Todo.Info[] {
  const items = Array.isArray(raw) ? raw : []
  return items.flatMap((item) => {
    const record = asRecord(item)
    const content = typeof record.content === "string" ? record.content : ""
    if (content.length === 0) return []
    const status = typeof record.status === "string" ? record.status : "pending"
    return [{ content, status, priority: "medium" }]
  })
}

/**
 * Todos for a DSH session, read from the latest `todo/write` in its event log.
 * DSH sessions have no product session row, so the foreign-keyed product todo
 * table cannot hold them; live updates are published as todo.updated events.
 */
export async function getRuntimeSessionTodos(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await runtimeForSession(mapping.dshSessionID, mapping.directory)
  await refreshSessionProjection(runtime.control, {
    dshSessionID: mapping.dshSessionID,
    octoSessionID: mapping.octoSessionID,
    directory: mapping.directory,
    ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
    migrated: mapping.migrated,
    createdAt: mapping.createdAt,
  }).catch(() => undefined)
  const projection = getProjection(mapping.dshSessionID)
  const readLatest = (events: readonly unknown[]) => {
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index] as { type?: string; data?: unknown }
      if (event.type === "todo/write") return runtimeTodosOf(asRecord(event.data).todos)
    }
    return undefined
  }
  if (projection === undefined) {
    return readLatest(await collectRuntimeEvents(runtime.control, mapping.dshSessionID)) ?? []
  }
  let windowSize = 2_000
  for (;;) {
    const from = Math.max(0, projection.lastSeq - windowSize)
    const page = await readSessionEvents(runtime.control, mapping.dshSessionID, from, windowSize + 1)
    const found = readLatest(page.events)
    if (found !== undefined) return found
    if (from === 0) return []
    windowSize *= 2
  }
}

/**
 * Delete a DSH session (sixth review P1-06).
 *
 * The event log is append-only and DSH has no delete API, so the session's own
 * turn is cancelled and confirmed first, then its on-disk log directory and
 * every product-side reference are removed. Restarting the runtime later cannot
 * resurrect it.
 *
 * M9-13: a stop that could not be confirmed refuses the deletion. The in-flight
 * turn would otherwise keep writing a log that no longer exists and keep
 * calling tools with no mapping. Returns `false` in that case; the caller
 * reports it instead of pretending the session is gone.
 *
 * M10-0-1: a query that failed refuses it too (`unavailable`), and the log
 * directory is moved aside instead of being destroyed — an open write handle of
 * another host keeps writing into the moved file, and a mistaken delete stays
 * recoverable.
 */
export async function deleteRuntimeSession(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  // B07: a session is deleted, never the process that serves it. Other sessions
  // of the same workspace/provider/model share that DSH child, so stopping it
  // here killed their turns mid-flight. The session's own turn is cancelled and
  // confirmed first; its log directory is per session, so removing it cannot
  // touch another session's history.
  const outcome = await abortAndConfirmSessionDetailed(octoSessionID).catch(() => "unavailable" as const)
  // A turn that may still run — or a runtime nobody could ask — must not have
  // its log removed under it.
  if (outcome === "unconfirmed" || outcome === "unavailable") {
    log.warn("refusing to delete a session whose stop was not confirmed", { octoSessionID, outcome })
    return false
  }
  const home = Flag.OPENCODE_RUNTIME_DSH_HOME
  if (outcome === "no-runtime") {
    log.warn("deleting a session no runtime of this host serves", { octoSessionID })
    // The stop proved absence a moment ago; a host that started writing since
    // then still wins over the delete.
    if (await logWrittenRecently(home, [mapping.dshSessionID])) return false
  }

  if (home) {
    const sessionsRoot = path.join(home, "sessions")
    if (existsSync(sessionsRoot)) {
      const trash = path.join(home, ".octo-deleted")
      for (const scope of readdirSync(sessionsRoot)) {
        const dir = path.join(sessionsRoot, scope, mapping.dshSessionID)
        if (!existsSync(dir)) continue
        mkdirSync(trash, { recursive: true })
        renameSync(dir, path.join(trash, `${mapping.dshSessionID}-${Date.now()}-${randomUUID().slice(0, 8)}`))
      }
    }
  }

  // M8 B-04: the dispatch records, the evidence and the submit receipts of the
  // session would outlive it and keep the sweep busy with rows whose plan is
  // gone, so they are removed with it.
  const planIDs = Database.use((db) =>
    db
      .select({ id: RuntimeTaskTable.id })
      .from(RuntimeTaskTable)
      .where(
        and(
          eq(RuntimeTaskTable.kind, "plan"),
          or(eq(RuntimeTaskTable.session_id, mapping.dshSessionID), eq(RuntimeTaskTable.session_id, octoSessionID)),
        ),
      )
      .all(),
  ).map((row) => row.id)
  for (const planID of planIDs) Dispatch.removePlan(planID)
  Evidence.remove({ sessionIDs: [mapping.dshSessionID, octoSessionID], planIDs })
  SubmitReceiptStore.clearSession(mapping.dshSessionID)
  SubmitReceiptStore.clearSession(octoSessionID)
  // M9-13: the in-memory bindings outlive the rows otherwise: an executor
  // resolution, a turn position or a claim of the deleted session would still
  // answer for a session that no longer exists.
  forgetSessionClaims([mapping.dshSessionID, octoSessionID], planIDs)
  RuntimeInstances.forgetSession(mapping.dshSessionID)
  RuntimeTurns.clear(mapping.dshSessionID)
  requestedVariant.delete(mapping.dshSessionID)
  appliedVariant.delete(mapping.dshSessionID)
  forgetSessionOwner(mapping.dshSessionID)

  Database.use((db) =>
    db
      .delete(RuntimeTaskTable)
      .where(or(eq(RuntimeTaskTable.session_id, mapping.dshSessionID), eq(RuntimeTaskTable.session_id, octoSessionID)))
      .run(),
  )
  MessageOverlay.removeSession(octoSessionID)
  removeProjection(mapping.dshSessionID)
  SessionMeta.remove(mapping.dshSessionID)
  RuntimeSessionMap.remove(mapping.dshSessionID)
  const media = path.join(mapping.directory, ".octo", octoSessionID)
  if (existsSync(media)) rmSync(media, { recursive: true, force: true })
  return true
}

export { collectRuntimeEvents } from "./event-log"

export { RUNTIME_CAPABILITY_MATRIX } from "./capability"

export * as RuntimeSessionView from "./session-view"
