import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T8 insight native steer", () => {
  test("a local queued item is locked, sent, reconciled and steered", async () => {
    const source = await read("./index.tsx")
    const start = source.indexOf("async function steerQueued")
    const end = source.indexOf("async function handleAbort", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("setQueueFor(sessionID, (q) => q.filter((_, i) => i !== index))")
    expect(body).toContain("sendQueuedItem(")
    expect(body).toContain("reconcileSubmitReceipt(")
    expect(body).toContain('action: "steer"')
    expect(body).toContain("insight.queue.steerQueued")
  })

  test("the insight page mounts the native queue dock and offers steer only while native and running", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain('<NativeQueueDock sessionID={params.id ?? ""} />')
    expect(source).toContain('nativeEngine() === "native" && isBusy()')
    expect(source).toContain("octo-queue-banner-steer")
    expect(source).toContain("disabled={steeringQueue()}")
    expect(source).toContain('language.t("insight.queue.steer")')
  })
})
