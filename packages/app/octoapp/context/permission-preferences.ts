import { batch, onCleanup } from "solid-js"
import { createStore, produce, type SetStoreFunction } from "solid-js/store"

type Preferences = { autoAccept: Record<string, boolean>; autoAcceptVersion?: number }

export const permissionPreferencesVersion = 2

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Older builds silently wrote directory-level auto-accept when a directory used
 * `permission: "allow"`. Those entries cannot be distinguished from an explicit
 * user choice, so clear them once and let the user opt in again.
 */
export function migratePermissionPreferences(value: unknown) {
  if (!isRecord(value)) return value
  if (value.autoAcceptVersion === permissionPreferencesVersion) return value

  const autoAccept = isRecord(value.autoAccept)
    ? value.autoAccept
    : isRecord(value.autoAcceptEdits)
      ? value.autoAcceptEdits
      : {}

  return {
    ...value,
    autoAccept: Object.fromEntries(
      Object.entries(autoAccept).filter(([key, enabled]) => !(enabled === true && key.endsWith("/*"))),
    ),
    autoAcceptVersion: permissionPreferencesVersion,
  }
}

export function createPermissionPreferences<T extends Preferences>(
  store: T,
  setStore: SetStoreFunction<T>,
  init: Promise<unknown> | string | null,
  failed: () => boolean,
) {
  const [state, setState] = createStore({
    ready: !(init instanceof Promise),
    queued: {} as Record<string, boolean>,
  })
  const legacyKeys = new Set<string>()
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  // makePersisted skips hydration after the first write. Merge early choices only after its read.
  const restored = Promise.resolve(init).then(() => {
    if (disposed) return
    batch(() => {
      if (!failed() && Object.keys(state.queued).length) {
        setStore(
          produce((draft) => {
            for (const key of legacyKeys) delete draft.autoAccept[key]
            Object.assign(draft.autoAccept, state.queued)
          }),
        )
      }
      legacyKeys.clear()
      setState("ready", true)
    })
  })

  return {
    restored,
    ready: () => state.ready,
    values: () => (state.ready && !failed() ? store.autoAccept : state.queued),
    save(key: string, value: boolean, legacy?: string) {
      // Never overwrite unread preferences if desktop storage is unavailable.
      if (!state.ready || failed()) {
        if (!state.ready && legacy) legacyKeys.add(legacy)
        setState("queued", key, value)
        return
      }
      setStore(
        produce((draft) => {
          draft.autoAccept[key] = value
          if (legacy) delete draft.autoAccept[legacy]
        }),
      )
    },
  }
}
