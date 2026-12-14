import { afterEach, describe, expect, test } from "bun:test"
import { runtimeEnabled, runtimeMode } from "../../src/runtime/service"

const previous = process.env.OPENCODE_RUNTIME

afterEach(() => {
  if (previous === undefined) delete process.env.OPENCODE_RUNTIME
  else process.env.OPENCODE_RUNTIME = previous
})

describe("runtime mode", () => {
  test("DeepSeek Harness is the default backend", () => {
    delete process.env.OPENCODE_RUNTIME
    expect(runtimeMode()).toBe("dsh")
    expect(runtimeEnabled()).toBe(true)
  })

  test("an explicit value keeps DSH enabled", () => {
    process.env.OPENCODE_RUNTIME = "dsh"
    expect(runtimeMode()).toBe("dsh")
  })

  test("the legacy loop is an explicit opt-out", () => {
    for (const value of ["in-tree", "legacy", "off", "false", "0", "IN-TREE"]) {
      process.env.OPENCODE_RUNTIME = value
      expect(runtimeMode()).toBe("in-tree")
      expect(runtimeEnabled()).toBe(false)
    }
  })
})
