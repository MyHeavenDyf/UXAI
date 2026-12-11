import { expect, test } from "bun:test"
import { loadAttachmentURL } from "./attachment-url"

test("attachment URL cleanup aborts pending requests without publishing stale state", async () => {
  const states: { url?: string; failed: boolean }[] = []
  let signal: AbortSignal | undefined
  let finish: ((blob: Blob) => void) | undefined
  const dispose = loadAttachmentURL(
    (current) => {
      signal = current
      return new Promise<Blob>((resolve) => {
        finish = resolve
      })
    },
    (state) => states.push(state),
  )
  dispose()
  expect(signal?.aborted).toBe(true)
  finish!(new Blob(["late"]))
  await Promise.resolve()
  await Promise.resolve()
  expect(states).toEqual([{ url: undefined, failed: false }])
})

test("successful URLs are revoked and failed reads expose a placeholder state", async () => {
  const states: { url?: string; failed: boolean }[] = []
  const dispose = loadAttachmentURL(
    async () => new Blob(["content"]),
    (state) => states.push(state),
  )
  await Promise.resolve()
  await Promise.resolve()
  const url = states.at(-1)?.url
  expect(url?.startsWith("blob:")).toBe(true)
  expect(await (await fetch(url!)).text()).toBe("content")
  dispose()
  await expect(fetch(url!)).rejects.toThrow()
  const errors: { url?: string; failed: boolean }[] = []
  const stop = loadAttachmentURL(
    async () => {
      throw new Error("Unavailable")
    },
    (state) => errors.push(state),
  )
  await Promise.resolve()
  await Promise.resolve()
  expect(errors.at(-1)).toEqual({ url: undefined, failed: true })
  stop()
})
