import { describe, expect, test } from "bun:test"
import { consumePendingSessionJump, createSessionOpener, hasPendingSessionJump, sameDirectory } from "./open-session"

// 记录调用顺序的依赖(不替身实现:被测的就是 createSessionOpener 自己的编排)
const recorder = (current?: string) => {
  const calls: string[] = []
  return {
    calls,
    deps: {
      current: () => current,
      openProject: (directory: string) => void calls.push(`open:${directory}`),
      touchProject: (directory: string) => void calls.push(`touch:${directory}`),
      remember: (module: string, directory: string, sessionID: string) =>
        void calls.push(`remember:${module}:${directory}:${sessionID}`),
      navigate: (route: string) => void calls.push(`navigate:${route}`),
      onSwitched: (directory: string) => void calls.push(`switched:${directory}`),
    },
  }
}

describe("sameDirectory", () => {
  test("ignores trailing slashes and separator style", () => {
    expect(sameDirectory("/work/a", "/work/a/")).toBe(true)
    expect(sameDirectory("C:\\work\\app", "C:/work/app")).toBe(true)
    expect(sameDirectory("/work/a", "/work/b")).toBe(false)
    expect(sameDirectory(undefined, "/work/a")).toBe(false)
    expect(sameDirectory("", "/work/a")).toBe(false)
  })
})

describe("createSessionOpener", () => {
  test("only navigates when the session belongs to the current project", () => {
    const { calls, deps } = recorder("/work/a")
    createSessionOpener(deps)({ sessionID: "ses_1", directory: "/work/a/", module: "insight" })
    expect(calls).toEqual(["navigate:/insight/ses_1"])
  })

  test("only navigates when the session directory is unusable", () => {
    const { calls, deps } = recorder("/work/a")
    const open = createSessionOpener(deps)
    open({ sessionID: "ses_1", directory: "/", module: "make" })
    open({ sessionID: "ses_2", directory: "", module: "make" })
    expect(calls).toEqual(["navigate:/make/ses_1", "navigate:/make/ses_2"])
  })

  test("switches the project before navigating when the session belongs to another project", () => {
    const { calls, deps } = recorder("/work/a")
    createSessionOpener(deps)({ sessionID: "ses_1", directory: "/work/b", module: "make" })
    expect(calls).toEqual([
      "open:/work/b",
      "touch:/work/b",
      "remember:make:/work/b:ses_1",
      "navigate:/make/ses_1",
      "switched:/work/b",
    ])
    // 守卫凭证:页面按新目录重挂后按"目录 + 会话"放行,且只放行一次
    expect(consumePendingSessionJump("/work/b/", "ses_1")).toBe(true)
    expect(consumePendingSessionJump("/work/b", "ses_1")).toBe(false)
  })

  test("switches when there is no current project", () => {
    const { calls, deps } = recorder(undefined)
    createSessionOpener(deps)({ sessionID: "ses_1", directory: "/work/b", module: "insight" })
    expect(calls).toEqual([
      "open:/work/b",
      "touch:/work/b",
      "remember:insight:/work/b:ses_1",
      "navigate:/insight/ses_1",
      "switched:/work/b",
    ])
    expect(consumePendingSessionJump("/work/b", "ses_1")).toBe(true)
  })

  test("does not let the guard credential through for another session, directory or after expiry", () => {
    const { deps } = recorder("/work/a")
    createSessionOpener(deps)({ sessionID: "ses_1", directory: "/work/b", module: "insight" })
    expect(consumePendingSessionJump("/work/b", "ses_2")).toBe(false)
    expect(consumePendingSessionJump("/work/c", "ses_1")).toBe(false)
    expect(consumePendingSessionJump("/work/b", "ses_1", Date.now() + 31_000)).toBe(false)
    expect(consumePendingSessionJump("/work/b", "ses_1")).toBe(true)
  })

  test("peeks at a pending jump without consuming it", () => {
    const { deps } = recorder("/work/a")
    createSessionOpener(deps)({ sessionID: "ses_1", directory: "/work/b", module: "make" })
    expect(hasPendingSessionJump("/work/b")).toBe(true)
    expect(hasPendingSessionJump("/work/c")).toBe(false)
    expect(consumePendingSessionJump("/work/b", "ses_1")).toBe(true)
    expect(hasPendingSessionJump("/work/b")).toBe(false)
  })
})
