import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { createSimpleContext } from "@opencode-ai/ui/context"
import type { PermissionRequest } from "@opencode-ai/sdk/v2/client"
import { Persist, persisted } from "@/utils/persist"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "./global-sync"
import { insertMissingSession } from "./global-sync/bootstrap"
import { useParams } from "@solidjs/router"
import { decode64 } from "@/utils/base64"
import {
  acceptKey,
  directoryAcceptKey,
  directoryDecision,
  ensurePermissionLineage,
  permissionDecision,
  sessionAutoAcceptScope,
} from "./permission-auto-respond"
import { createPermissionPreferences } from "./permission-preferences"
import { createPermissionRequests } from "./permission-requests"

function isNonAllowRule(rule: unknown) {
  if (!rule) return false
  if (typeof rule === "string") return rule !== "allow"
  if (typeof rule !== "object") return false
  if (Array.isArray(rule)) return false

  for (const action of Object.values(rule)) {
    if (action !== "allow") return true
  }

  return false
}

function hasPermissionPromptRules(permission: unknown) {
  if (!permission) return false
  if (typeof permission === "string") return permission !== "allow"
  if (typeof permission !== "object") return false
  if (Array.isArray(permission)) return false

  const config = permission as Record<string, unknown>
  return Object.values(config).some(isNonAllowRule)
}

export const { use: usePermission, provider: PermissionProvider } = createSimpleContext({
  name: "Permission",
  gate: false,
  init: () => {
    const params = useParams()
    const globalSDK = useGlobalSDK()
    const globalSync = useGlobalSync()

    const permissionsEnabled = createMemo(() => {
      const directory = decode64(params.dir)
      if (!directory) return false
      const [store] = globalSync.child(directory)
      return hasPermissionPromptRules(store.config.permission)
    })

    const [failed, setFailed] = createSignal(false)
    const [store, setStore, init] = persisted(
      {
        ...Persist.global("permission", ["permission.v3"]),
        onReadError: () => setFailed(true),
        migrate(value) {
          if (!value || typeof value !== "object" || Array.isArray(value)) return value

          const data = value as Record<string, unknown>
          if (data.autoAccept) return value

          return {
            ...data,
            autoAccept:
              typeof data.autoAcceptEdits === "object" && data.autoAcceptEdits && !Array.isArray(data.autoAcceptEdits)
                ? data.autoAcceptEdits
                : {},
          }
        },
      },
      createStore({
        autoAccept: {} as Record<string, boolean>,
      }),
    )

    const preferences = createPermissionPreferences(store, setStore, init, failed)
    const ready = preferences.ready

    const childFor = (directory: string) => globalSync.child(directory, { bootstrap: false })
    const pending = (perm: PermissionRequest, directory: string) => {
      const child = childFor(directory)[0]
      return (
        !child.deleted?.[perm.sessionID] &&
        !!child.permission[perm.sessionID]?.some((item) => item.id === perm.id && item.sessionID === perm.sessionID)
      )
    }

    const requests = createPermissionRequests({
      pending,
      allowed: (perm, directory) => isAutoAccepting(perm.sessionID, directory),
      remove(perm, directory) {
        const [child, update] = childFor(directory)
        const items = child.permission[perm.sessionID]
        if (items?.some((item) => item.id === perm.id)) {
          update(
            "permission",
            perm.sessionID,
            items.filter((item) => item.id !== perm.id),
          )
        }
      },
      send: (perm, directory, response) =>
        globalSDK.client.permission.respond(
          { sessionID: perm.sessionID, permissionID: perm.id, directory, response },
          { throwOnError: false, signal: AbortSignal.timeout(15000) },
        ),
    })
    let disposed = false
    onCleanup(() => {
      disposed = true
      requests.dispose()
    })

    function directoryDefault(directory: string) {
      const key = directoryAcceptKey(directory)
      if (!ready() || failed()) return preferences.values()[key] ?? (ready() ? false : "pending")
      const child = childFor(directory)[0]
      return directoryDecision(store.autoAccept[key], child.configStatus, child.config.permission === "allow")
    }

    function decision(sessionID: string, directory: string) {
      const child = childFor(directory)[0]
      if (!ready()) return preferences.values()[acceptKey(sessionID, directory)] ?? "pending"
      return permissionDecision(
        preferences.values(),
        child.session,
        { sessionID },
        directory,
        child.deleted,
        directoryDefault(directory),
      )
    }

    function isAutoAccepting(sessionID: string, directory: string) {
      return decision(sessionID, directory) === true
    }

    function isAutoAcceptingDirectory(directory: string) {
      return directoryDefault(directory) === true
    }

    async function resolve(sessionID: string, directory: string, perm?: PermissionRequest) {
      if (!ready()) await preferences.restored
      if (disposed) return
      const [child, update] = childFor(directory)
      const requested = new Set<string>()
      while (!disposed && childFor(directory)[0] === child && (!perm || pending(perm, directory))) {
        const result = decision(sessionID, directory)
        if (typeof result !== "object") return result
        if (requested.has(result.missing) || requested.size >= 32) return
        const id = result.missing
        requested.add(id)
        const data = await globalSync.fetchSessionMeta(directory, id)
        if (disposed || child.deleted?.[id] || childFor(directory)[0] !== child) return
        if (data?.id === id) insertMissingSession(update, data)
      }
    }

    async function ensureLineage(sessionID: string, directory: string, perm?: PermissionRequest) {
      const [child, update] = childFor(directory)
      const valid = () => !disposed && childFor(directory)[0] === child && (!perm || pending(perm, directory))
      await ensurePermissionLineage({
        session: () => child.session,
        sessionID,
        deleted: () => child.deleted,
        load: async (id) => {
          const data = await globalSync.fetchSessionMeta(directory, id)
          if (!valid() || child.deleted?.[id]) return undefined
          return data
        },
        insert: (data) => {
          if (!valid() || child.deleted?.[data.id]) return
          insertMissingSession(update, data)
        },
        valid,
      })
    }

    async function respondIfAllowed(perm: PermissionRequest, directory: string) {
      if (requests.completed(perm, directory)) return requests.finish(perm, directory)
      if (!ready()) await preferences.restored
      if (disposed || !pending(perm, directory)) return
      let result: ReturnType<typeof decision> | undefined = decision(perm.sessionID, directory)
      if (typeof result === "object") {
        result = await resolve(perm.sessionID, directory, perm)
        // A failed metadata fetch must not authorize or discard the pending request.
        if (result === undefined) return
      }
      if (result === true) {
        await requests.run(perm, directory)
        if (disposed || !pending(perm, directory)) return
        // Retry exhaustion or cancellation restores the manual card, which still
        // needs the child/ancestor chain even though the preference is unchanged.
        if (requests.hidden(perm, directory)) return
      } else if (result !== false && result !== "pending") {
        return
      }
      if (disposed || !pending(perm, directory)) return
      await ensureLineage(perm.sessionID, directory, perm)
    }

    function handleRequest(perm: PermissionRequest, directory: string) {
      void respondIfAllowed(perm, directory).catch(() => {
        // Missing session data cannot authorize an action. Leave the card available.
        console.warn("Could not resolve permission preferences")
      })
    }

    function processRequests(directory: string, permissions = Object.values(childFor(directory)[0].permission).flat()) {
      requests.recheck()
      for (const perm of permissions) {
        if (!perm?.id || !perm.sessionID) continue
        handleRequest(perm, directory)
      }
    }

    async function handleSessionRequest(perm: PermissionRequest, directory: string, rootID: string) {
      const current = () => childFor(directory)[0]
      const scope = () =>
        sessionAutoAcceptScope(
          preferences.values(),
          current().session,
          perm.sessionID,
          rootID,
          directory,
          current().deleted,
        )
      let allowed = scope()
      if (typeof allowed === "object") {
        await ensureLineage(perm.sessionID, directory, perm)
        if (disposed || !pending(perm, directory)) return
        allowed = scope()
      }
      if (allowed !== true) return
      await respondIfAllowed(perm, directory)
    }

    /** Session-level toggles must not become a trigger for unrelated directory asks. */
    function processSessionRequests(directory: string, sessionID: string) {
      requests.recheck()
      for (const perm of Object.values(childFor(directory)[0].permission).flat()) {
        if (!perm?.id || !perm.sessionID) continue
        void handleSessionRequest(perm, directory, sessionID).catch(() => {
          console.warn("Could not resolve permission preferences")
        })
      }
    }

    onCleanup(
      globalSDK.event.listen((e) => {
        const event = e.details
        if (event.type === "permission.replied") {
          requests.finish({ id: event.properties.requestID, sessionID: event.properties.sessionID }, e.name)
          return
        }
        if (event.type === "session.deleted") return requests.recheck()
        if (event.type !== "permission.asked") return
        const perm = event.properties
        const [child, update] = childFor(e.name)
        if (child.deleted?.[perm.sessionID]) return
        // The global reducer skips directories that have not been opened yet.
        if (!pending(perm, e.name)) {
          update(
            "permission",
            perm.sessionID,
            [...(child.permission[perm.sessionID] ?? []), perm].sort((a, b) =>
              a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
            ),
          )
        }
        processRequests(e.name, [perm])
      }),
    )
    onCleanup(globalSync.onPermissionsLoaded(processRequests))

    // The directory can already have pending asks before this provider subscribes.
    createEffect(() => {
      const directory = decode64(params.dir)
      if (!directory || !ready()) return
      const [child] = globalSync.child(directory)
      const key = directoryAcceptKey(directory)
      if (
        !failed() &&
        child.configStatus === "ready" &&
        child.config.permission === "allow" &&
        store.autoAccept[key] === undefined
      )
        preferences.save(key, true)
      untrack(() => processRequests(directory))
    })

    function enableDirectory(directory: string) {
      preferences.save(directoryAcceptKey(directory), true)
      processRequests(directory)
    }

    function disableDirectory(directory: string) {
      preferences.save(directoryAcceptKey(directory), false)
      requests.recheck()
    }

    function enable(sessionID: string, directory: string) {
      preferences.save(acceptKey(sessionID, directory), true, sessionID)
      processSessionRequests(directory, sessionID)
    }

    function disable(sessionID: string, directory?: string) {
      preferences.save(acceptKey(sessionID, directory), false, directory ? sessionID : undefined)
      requests.recheck()
    }

    return {
      ready,
      decision,
      directoryDefault,
      resolve,
      respond(perm: PermissionRequest, directory: string, response: "once" | "always" | "reject") {
        return requests.run(perm, directory, response)
      },
      autoResponds(permission: PermissionRequest, directory?: string) {
        return !!directory && requests.hidden(permission, directory)
      },
      waiting(permission: PermissionRequest, directory?: string) {
        return !!directory && requests.waiting(permission, directory)
      },
      isAutoAccepting,
      isAutoAcceptingDirectory,
      initializeSession(sessionID: string, directory: string, choice: boolean | undefined) {
        if (choice === undefined) return
        preferences.save(acceptKey(sessionID, directory), choice, sessionID)
        // A permission.asked event can arrive before session.create returns.
        const cached = childFor(directory)[0].permission[sessionID]
        if (cached?.length) processRequests(directory, cached)
      },
      toggleAutoAccept(sessionID: string, directory: string) {
        if (isAutoAccepting(sessionID, directory)) {
          disable(sessionID, directory)
          return
        }

        enable(sessionID, directory)
      },
      toggleAutoAcceptDirectory(directory: string) {
        if (isAutoAcceptingDirectory(directory)) {
          disableDirectory(directory)
          return
        }
        enableDirectory(directory)
      },
      enableAutoAccept(sessionID: string, directory: string) {
        if (isAutoAccepting(sessionID, directory)) return
        enable(sessionID, directory)
      },
      disableAutoAccept(sessionID: string, directory?: string) {
        disable(sessionID, directory)
      },
      permissionsEnabled,
      isPermissionAllowAll(directory: string) {
        const [childStore] = globalSync.child(directory)
        const perm = childStore.config.permission
        return typeof perm === "string" && perm === "allow"
      },
    }
  },
})
