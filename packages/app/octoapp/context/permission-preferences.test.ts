import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { makePersisted } from "@solid-primitives/storage"
import { createPermissionPreferences } from "./permission-preferences"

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
