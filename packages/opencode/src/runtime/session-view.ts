import { Effect } from "effect"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Project } from "@/project/project"
import { ProjectID } from "@/project/schema"
import { SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import type { MessageV2 } from "@/session/message-v2"
import { toWithParts } from "./memory"
import { getProjection, refreshSessionProjection } from "./read-model"
import { RuntimeSessionMap } from "./session-map"
import { getRuntime } from "./service"

/** Sessions whose projection is rebuilt from the event log per list call. */
const MAX_PROJECTION_REFRESH = 10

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
  if (existing) return existing
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory: item.cwd ?? directory,
    migrated: false,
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
export async function listRuntimeSessionInfos(options: { directory?: string; search?: string; limit?: number } = {}) {
  const runtime = await getRuntime()
  const list = await runtime.control.listSessions()
  const items = (list.items as unknown[]).map((entry) => asRecord(entry) as DshListItem)
  const projectIDs = new Map<string, ProjectID>()
  let refreshed = 0

  const infos: Session.Info[] = []
  for (const item of items) {
    if (!item.sessionId) continue
    // A blank session holds no turn; DSH keeps one around to reuse for the
    // next conversation, and the product list never showed such rows.
    if (item.blank === true) continue
    const mapping = await ensureMapping(item, process.cwd())
    if (options.directory !== undefined && mapping.directory !== options.directory) continue

    let projection = getProjection(mapping.dshSessionID)
    const updatedAt = typeof item.updatedAt === "number" ? item.updatedAt : 0
    if ((!projection || projection.updatedAt < updatedAt) && refreshed < MAX_PROJECTION_REFRESH) {
      refreshed += 1
      projection = await refreshSessionProjection(runtime.control, {
        dshSessionID: mapping.dshSessionID,
        octoSessionID: mapping.octoSessionID,
        directory: mapping.directory,
        ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
        migrated: mapping.migrated,
        createdAt: mapping.createdAt,
      })
    }

    const title = projection?.title ?? mapping.title ?? "DeepSeek Harness session"
    if (options.search !== undefined && !title.toLowerCase().includes(options.search.toLowerCase())) continue

    if (!projectIDs.has(mapping.directory)) projectIDs.set(mapping.directory, await resolveProjectID(mapping.directory))
    const parent = item.parentSessionId ? RuntimeSessionMap.get(item.parentSessionId) : undefined

    infos.push({
      id: SessionID.make(mapping.octoSessionID),
      slug: `dsh-${mapping.dshSessionID}`,
      projectID: projectIDs.get(mapping.directory)!,
      directory: mapping.directory,
      title,
      version: InstallationVersion,
      time: { created: mapping.createdAt, updated: Math.max(updatedAt, projection?.updatedAt ?? 0) },
      sort_order: 0,
      pinned: false,
      ...(mapping.agent === undefined ? {} : { agent: mapping.agent }),
      ...(parent === undefined ? {} : { parentID: SessionID.make(parent.octoSessionID) }),
    } as unknown as Session.Info)
  }

  infos.sort((a, b) => b.time.updated - a.time.updated)
  return options.limit === undefined ? infos : infos.slice(0, options.limit)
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
  options: { directory?: string; search?: string; roots?: boolean; limit?: number } = {},
): Promise<T[]> {
  const runtimeSessions = (await listRuntimeSessionInfos({
    ...(options.directory === undefined ? {} : { directory: options.directory }),
    ...(options.search === undefined ? {} : { search: options.search }),
  })) as unknown as T[]
  const roots = options.roots === true ? runtimeSessions.filter((info) => info.parentID === undefined) : runtimeSessions
  const seen = new Set(inTree.map((info) => info.id))
  const merged = [...inTree, ...roots.filter((info) => !seen.has(info.id))].sort(
    (a, b) => b.time.updated - a.time.updated,
  )
  return options.limit === undefined ? merged : merged.slice(0, options.limit)
}

/** One DSH session in the product's `Session.Info` shape, or undefined when it is not a runtime session. */
export async function getRuntimeSessionInfo(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const infos = await listRuntimeSessionInfos()
  return infos.find((info) => info.id === octoSessionID)
}

/** One DSH session's messages in the product's `MessageV2.WithParts` shape. */
export async function getRuntimeSessionMessages(octoSessionID: string): Promise<MessageV2.WithParts[] | undefined> {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const runtime = await getRuntime()
  const page = await runtime.control.events(mapping.dshSessionID, 0, 100_000)
  return toWithParts(page.events, octoSessionID, { directory: mapping.directory })
}

export * as RuntimeSessionView from "./session-view"
