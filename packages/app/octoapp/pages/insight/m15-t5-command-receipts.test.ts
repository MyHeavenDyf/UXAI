import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T2 Insight command receipts", () => {
  test("Insight uses the shared command result interpreter and verifies ambiguous state", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain("interpretSessionCommandResult")
    expect(source).toContain("verifyCommandState")
    expect(source).toContain("Promise.race")
    expect(source).toContain('outcome === "rejected"')
    expect(source).toContain('outcome === "unknown"')
  })
})
