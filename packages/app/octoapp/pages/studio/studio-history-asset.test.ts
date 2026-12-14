import { expect, test, spyOn } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { useStudioHistoryAsset } from "./studio-history-asset"

test("failed history asset reads leave no Blob URL so the component can use its legacy fallback", async () => {
  const view = createRoot((dispose) => ({
    dispose,
    state: useStudioHistoryAsset({
      item: () => ({ id: "missing", thumbnailAssetID: `ast_${"b".repeat(64)}` }),
      read: async () => {
        throw new Error("HTTP 404")
      },
    }),
  }))
  try {
    await Bun.sleep(0)
    expect(view.state.failed).toBe(true)
    expect(view.state.url).toBeUndefined()
  } finally {
    view.dispose()
  }
})

test("history asset preview cancels stale reads, releases URLs and clears state for legacy items", async () => {
  const id = `ast_${"a".repeat(64)}`
  const [item, setItem] = createSignal<{ id: string; thumbnailAssetID?: string }>({ id: "old", thumbnailAssetID: id })
  const reads: { signal: AbortSignal; finish: (blob: Blob) => void; historyID: string }[] = []
  const revoke = spyOn(URL, "revokeObjectURL")
  const view = createRoot((dispose) => ({
    dispose,
    state: useStudioHistoryAsset({
      item,
      read: (part, signal) => new Promise<Blob>((finish) => reads.push({ signal, finish, historyID: part.historyID })),
    }),
  }))
  try {
    expect(reads[0]?.historyID).toBe("old")
    setItem({ id: "new", thumbnailAssetID: id })
    expect(reads[0]?.signal.aborted).toBe(true)
    reads[0]!.finish(new Blob(["old"]))
    await Bun.sleep(0)
    expect(view.state.url).toBeUndefined()
    reads[1]!.finish(new Blob(["new"]))
    await Bun.sleep(0)
    const url = view.state.url
    expect(url?.startsWith("blob:")).toBe(true)
    setItem({ id: "legacy" })
    expect(revoke).toHaveBeenCalledWith(url!)
    expect(view.state.url).toBeUndefined()
    expect(view.state.failed).toBe(false)
  } finally {
    view.dispose()
    revoke.mockRestore()
  }
})

test("closing an active history preview cancels its read and ignores a late response", async () => {
  const [active, setActive] = createSignal<{ id: string; thumbnailAssetID: string } | undefined>({
    id: "active",
    thumbnailAssetID: `ast_${"c".repeat(64)}`,
  })
  const done = Promise.withResolvers<Blob>()
  const signals: AbortSignal[] = []
  const view = createRoot((dispose) => ({
    dispose,
    state: useStudioHistoryAsset({
      item: () => active() ?? { id: "" },
      read: (_part, signal) => {
        signals.push(signal)
        return done.promise
      },
    }),
  }))
  try {
    setActive(undefined)
    expect(signals[0]?.aborted).toBe(true)
    done.resolve(new Blob(["late response"]))
    await Bun.sleep(0)
    expect(view.state.url).toBeUndefined()
    expect(view.state.failed).toBe(false)
  } finally {
    view.dispose()
  }
})
