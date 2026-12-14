import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { exportPortableSession, sharePortableSession } from "@/session/portable"
import { SessionID } from "@/session/schema"
import { getRuntimeSessionInfo, getRuntimeSessionMessages } from "./session-view"
import { RuntimeSessionMap } from "./session-map"

/**
 * Portable export/share for DSH sessions (P0-03).
 *
 * DSH has no share service, but export only needs the session metadata and its
 * messages. Both are projected from the event log and handed to the existing
 * portable exporter, so the produced bundle is the same format the in-tree
 * importer reads (round-trip covered by tests).
 */
async function runtimePortableEntries(octoSessionID: string) {
  const mapping = RuntimeSessionMap.byOctoSession(octoSessionID)
  if (!mapping) return undefined
  const info = await getRuntimeSessionInfo(octoSessionID)
  if (!info) return undefined
  const messages = (await getRuntimeSessionMessages(octoSessionID)) ?? []
  return {
    mapping,
    sessionID: SessionID.make(octoSessionID),
    entries: [{ info, messages, todos: [] }],
  }
}

export async function exportRuntimeSession(octoSessionID: string, output: string, operationID?: string) {
  const portable = await runtimePortableEntries(octoSessionID)
  if (!portable) return undefined
  return WithInstance.provide({
    directory: portable.mapping.directory,
    fn: () =>
      AppRuntime.runPromise(
        exportPortableSession({
          sessionID: portable.sessionID,
          output,
          entries: portable.entries,
          ...(operationID === undefined ? {} : { operationID }),
        }),
      ),
  })
}

export async function shareRuntimeSession(
  octoSessionID: string,
  headers?: Record<string, string | undefined>,
  operationID?: string,
) {
  const portable = await runtimePortableEntries(octoSessionID)
  if (!portable) return undefined
  return WithInstance.provide({
    directory: portable.mapping.directory,
    fn: () =>
      AppRuntime.runPromise(
        sharePortableSession({
          sessionID: portable.sessionID,
          entries: portable.entries,
          ...(headers === undefined ? {} : { headers }),
          ...(operationID === undefined ? {} : { operationID }),
        }),
      ),
  })
}

export * as RuntimePortable from "./portable"
