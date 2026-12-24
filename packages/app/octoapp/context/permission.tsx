import { createEffect, createMemo, onCleanup, untrack } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { createSimpleContext } from "@opencode-ai/ui/context"
import type { PermissionRequest } from "@opencode-ai/sdk/v2/client"
import { Persist, persisted } from "@/utils/persist"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "./global-sync"
import { mergeSession } from "./global-sync/bootstrap"
import { useParams } from "@solidjs/router"
import { decode64 } from "@/utils/base64"
import {
  acceptKey,
  directoryAcceptKey,
  isDirectoryAutoAccepting,
  autoRespondsPermission,
  permissionDecision,
} from "./permission-auto-respond"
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

    const [store, setStore, _, ready] = persisted(
      {
        ...Persist.global("permission", ["permission.v3"]),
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

    // When config has permission: "allow", auto-enable directory-level auto-accept
    createEffect(() => {
      if (!ready()) return
      const directory = decode64(params.dir)
      if (!directory) return
      const [childStore] = globalSync.child(directory)
      const perm = childStore.config.permission
      if (typeof perm === "string" && perm === "allow") {
        const key = directoryAcceptKey(directory)
        if (store.autoAccept[key] === undefined) {
          setStore(
            produce((draft) => {
              draft.autoAccept[key] = true
            }),
          )
          untrack(() => processRequests(directory))
        }
      }
    })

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

    function isAutoAccepting(sessionID: string, directory?: string) {
      const child = directory ? childFor(directory)[0] : undefined
      return autoRespondsPermission(store.autoAccept, child?.session ?? [], { sessionID }, directory, child?.deleted)
    }

    function isAutoAcceptingDirectory(directory: string) {
      return isDirectoryAutoAccepting(store.autoAccept, directory)
    }

    const loading = new Map<string, Promise<void>>()
    async function respondIfAllowed(perm: PermissionRequest, directory: string) {
      if (requests.completed(perm, directory)) return requests.finish(perm, directory)
      if (!ready()) await ready.promise
      const [child, update] = childFor(directory)
      const requested = new Set<string>()
      while (!disposed && childFor(directory)[0] === child && pending(perm, directory)) {
        const decision = permissionDecision(store.autoAccept, child.session, perm, directory, child.deleted)
        if (decision === true) return requests.run(perm, directory)
        if (!decision || requested.has(decision.missing) || requested.size >= 32) return
        const id = decision.missing
        requested.add(id)
        const key = acceptKey(id, directory)
        const load =
          loading.get(key) ??
          globalSDK.client.session
            .get({ directory, sessionID: id }, { signal: AbortSignal.timeout(15000) })
            .then(({ data }) => {
              if (disposed || child.deleted?.[id] || childFor(directory)[0] !== child) return
              if (data?.id === id && !child.session.some((item) => item.id === id)) mergeSession(update, data)
            })
            .finally(() => loading.delete(key))
        loading.set(key, load)
        await load
      }
    }

    function processRequests(directory: string, permissions = Object.values(childFor(directory)[0].permission).flat()) {
      requests.recheck()
      for (const perm of permissions) {
        if (!perm?.id || !perm.sessionID) continue
        void respondIfAllowed(perm, directory).catch(() => {
          // Missing session data cannot authorize an action. Leave the card available.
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

    function enableDirectory(directory: string) {
      const key = directoryAcceptKey(directory)
      setStore(
        produce((draft) => {
          draft.autoAccept[key] = true
        }),
      )

      processRequests(directory)
    }

    function disableDirectory(directory: string) {
      const key = directoryAcceptKey(directory)
      setStore(
        produce((draft) => {
          draft.autoAccept[key] = false
        }),
      )
      requests.recheck()
    }

    function enable(sessionID: string, directory: string) {
      const key = acceptKey(sessionID, directory)
      setStore(
        produce((draft) => {
          draft.autoAccept[key] = true
          delete draft.autoAccept[sessionID]
        }),
      )

      processRequests(directory)
    }

    function disable(sessionID: string, directory?: string) {
      const key = directory ? acceptKey(sessionID, directory) : sessionID
      setStore(
        produce((draft) => {
          draft.autoAccept[key] = false
          if (!directory) return
          delete draft.autoAccept[sessionID]
        }),
      )
      requests.recheck()
    }

    return {
      ready,
      respond(perm: PermissionRequest, directory: string, response: "once" | "always" | "reject") {
        return requests.run(perm, directory, response)
      },
      autoResponds(permission: PermissionRequest, directory?: string) {
        return !!directory && requests.hidden(permission, directory)
      },
      isAutoAccepting,
      isAutoAcceptingDirectory,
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
