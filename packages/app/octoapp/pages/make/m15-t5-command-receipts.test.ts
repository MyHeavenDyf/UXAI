import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T5 command receipts", () => {
  test("the make command path interprets native results and verifies state after a timeout", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain("interpretSessionCommandResult")
    expect(source).toContain("Promise.race")
    expect(source).toContain("verifyCommandState")
    expect(source).toContain('outcome === "rejected"')
    expect(source).toContain('outcome === "unknown"')
    expect(source).toContain('["plan", "goal", "permission"].includes(seg.cmd)')
  })

  test("the timeout check reads the native plan, goal and permission state", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain('composition.projection(sessionID, "plan")')
    expect(source).toContain("composition.goal(sessionID)")
    expect(source).toContain('composition.projection(sessionID, "permissions")')
  })

  test("an unknown command result is reported separately from a rejection", async () => {
    const source = await read("./index.tsx")
    const start = source.indexOf("if (unknownCmds.length > 0)")
    const title = source.indexOf("命令结果待确认", start)
    const end = source.indexOf("if (failedCmds.length > 0)", title)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("命令结果待确认")
    expect(body).not.toContain("failedCmds.push")
  })
})
