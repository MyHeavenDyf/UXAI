import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { makePersisted } from "@solid-primitives/storage"
import { acceptKey, directoryAcceptKey } from "./permission-auto-respond"
import {
  createPermissionPreferences,
  migratePermissionPreferences,
  permissionPreferencesVersion,
} from "./permission-preferences"

test("late storage hydration merges the last explicit choice before queued approvals resume", async () => {
  await createRoot(async (dispose) => {
    const read = Promise.withResolvers<string>()
    const writes: string[] = []
    const [store, setStore, init] = makePersisted(createStore({ autoAccept: {} as Record<string, boolean> }), {
      name: "permission",
      storage: {
        getItem: () => read.promise,
        setItem: async (_, value) => {
          writes.push(value)
        },
        removeItem: async () => {},
      },
    })
    const prefs = createPermissionPreferences(store, setStore, init, () => false)
    const after = prefs.restored.then(() => prefs.values()["repo/child"])
    expect(prefs.ready()).toBe(false)
    prefs.save("repo/child", true, "child")
    prefs.save("repo/child", false, "child")
    expect(prefs.values()["repo/child"]).toBe(false)
    expect(writes).toHaveLength(0)
    read.resolve(JSON.stringify({ autoAccept: { child: true, other: true, "repo/child": true } }))
    expect(await after).toBe(false)
    expect(prefs.ready()).toBe(true)
    expect(prefs.values()).toEqual({ other: true, "repo/child": false })
    expect(writes).toHaveLength(1)
    dispose()
  })
})

test("clears legacy directory auto-approval once while keeping session choices", () => {
  const directory = "/repo"
  const migrated = migratePermissionPreferences({
    autoAccept: {
      [directoryAcceptKey(directory)]: true,
      [directoryAcceptKey("/other")]: true,
      [directoryAcceptKey("/manual")]: false,
      [acceptKey("child", directory)]: true,
      [acceptKey("parent", directory)]: false,
      child: true,
    },
  })

  expect(migrated).toEqual({
    autoAccept: {
      [directoryAcceptKey("/manual")]: false,
      [acceptKey("child", directory)]: true,
      [acceptKey("parent", directory)]: false,
      child: true,
    },
    autoAcceptVersion: permissionPreferencesVersion,
  })

  // User re-enables directory auto-accept after the upgrade: the migration must not run again.
  const current = {
    autoAccept: { [directoryAcceptKey(directory)]: true },
    autoAcceptVersion: permissionPreferencesVersion,
  }
  expect(migratePermissionPreferences(current)).toBe(current)
})

test("keeps legacy session preferences while clearing migrated directory entries", () => {
  const directory = "/repo"
  const legacy = {
    autoAcceptEdits: {
      [directoryAcceptKey(directory)]: true,
      [acceptKey("child", directory)]: true,
    },
  }

  expect(migratePermissionPreferences(legacy)).toEqual({
    autoAcceptEdits: legacy.autoAcceptEdits,
    autoAccept: { [acceptKey("child", directory)]: true },
    autoAcceptVersion: permissionPreferencesVersion,
  })
})

test("failed storage restores manual control without overwriting unread settings", async () => {
  await createRoot(async (dispose) => {
    const [store, setStore] = createStore({ autoAccept: { existing: true } as Record<string, boolean> })
    const prefs = createPermissionPreferences(store, setStore, Promise.resolve(null), () => true)
    await prefs.restored
    expect(prefs.ready()).toBe(true)
    expect(prefs.values().existing).toBeUndefined()
    prefs.save("repo/child", true)
    expect(prefs.values()["repo/child"]).toBe(true)
    expect(store.autoAccept).toEqual({ existing: true })
    dispose()
  })
})
