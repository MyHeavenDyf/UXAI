import { batch, onCleanup } from "solid-js"
import { createStore, produce, type SetStoreFunction } from "solid-js/store"

type Preferences = { autoAccept: Record<string, boolean> }

export function createPermissionPreferences(
  store: Preferences,
  setStore: SetStoreFunction<Preferences>,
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
