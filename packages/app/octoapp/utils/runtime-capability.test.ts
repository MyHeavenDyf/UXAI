import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { dict as zh } from "@/i18n/zh"
import {
  diffEmptyTextKey,
  displayOnlyNoticeKey,
  isRuntimeSession,
  RUNTIME_UNSUPPORTED_OPERATIONS,
  RUNTIME_SESSION_SLUG_PREFIX,
  reasoningEffortRefusalOf,
  sessionCommandVisibility,
  sharePreviewPlan,
  shellSubmitPlan,
  unsupportedOperationOf,
} from "./runtime-capability"

/**
 * M10-C-2: the product UI must not offer (or must explain) what a DSH session
 * cannot do. These are the pure decisions the components consume; the
 * components themselves stay untested here on purpose (importing `.tsx`
 * providers into a suite poisons the JSX transform cache of the process).
 */

const runtime = { id: "ses_1", slug: `${RUNTIME_SESSION_SLUG_PREFIX}dsh-session-1` }
const inTree = { id: "ses_2", slug: "quiet-harbor" }

describe("runtime capability mirror", () => {
  test("the unsupported list mirrors packages/opencode/src/runtime/capability.ts", () => {
    expect(([...RUNTIME_UNSUPPORTED_OPERATIONS] as string[]).sort()).toEqual(
      [
        "session.init",
        "session.share",
        "session.sharePreview",
        "session.shell",
        "session.summarize",
        "session.unshare",
        "session.update.permission",
      ].sort(),
    )
  })

  test("only sessions the DSH backend minted are runtime sessions", () => {
    expect(isRuntimeSession(runtime)).toBe(true)
    expect(isRuntimeSession(inTree)).toBe(false)
    expect(isRuntimeSession(undefined)).toBe(false)
    expect(isRuntimeSession(null)).toBe(false)
    expect(isRuntimeSession({ slug: "dsh" })).toBe(false)
    expect(isRuntimeSession({ slug: 7 })).toBe(false)
  })
})

describe("unsupportedOperationOf", () => {
  test("reads the 501 payload wherever the SDK client put it", () => {
    const payload = { code: "runtime/unsupported", operation: "session.shell" }
    expect(unsupportedOperationOf(payload)).toBe("session.shell")
    expect(unsupportedOperationOf({ error: payload })).toBe("session.shell")
    expect(unsupportedOperationOf({ data: { error: payload } })).toBe("session.shell")
    expect(unsupportedOperationOf({ data: { error: payload }, response: { status: 501 } })).toBe("session.shell")
    expect(unsupportedOperationOf(Object.assign(new Error("501"), { error: payload }))).toBe("session.shell")
  })

  test("ignores every other failure", () => {
    expect(unsupportedOperationOf(new Error("network down"))).toBeUndefined()
    expect(unsupportedOperationOf({ code: "runtime/unsupported", operation: "session.notAThing" })).toBeUndefined()
    expect(unsupportedOperationOf({ error: { code: "other", operation: "session.shell" } })).toBeUndefined()
    expect(unsupportedOperationOf(undefined)).toBeUndefined()
    expect(unsupportedOperationOf("session.shell")).toBeUndefined()
  })

  test("does not walk into cycles or unrelated deep graphs", () => {
    const cyclic: Record<string, unknown> = { code: "other" }
    cyclic.self = cyclic
    expect(unsupportedOperationOf(cyclic)).toBeUndefined()
  })
})

describe("M11-0-13 reasoning effort refusal", () => {
  test("reads the 400 payload wherever the SDK client put it", () => {
    const payload = {
      code: "session/reasoning-effort-unavailable",
      message: "effort unsupported",
      reasoningEffort: "xhigh",
      supported: ["low", "high"],
    }
    expect(reasoningEffortRefusalOf(payload)).toEqual({
      code: "session/reasoning-effort-unavailable",
      message: "effort unsupported",
      reasoningEffort: "xhigh",
      supported: ["low", "high"],
    })
    expect(reasoningEffortRefusalOf({ error: payload })?.reasoningEffort).toBe("xhigh")
    expect(reasoningEffortRefusalOf({ data: { error: payload } })?.supported).toEqual(["low", "high"])
    expect(reasoningEffortRefusalOf(Object.assign(new Error("400"), { error: payload }))?.message).toBe(
      "effort unsupported",
    )
  })

  test("ignores unrelated failures and cycles", () => {
    expect(reasoningEffortRefusalOf(new Error("network down"))).toBeUndefined()
    expect(reasoningEffortRefusalOf({ code: "other", reasoningEffort: "xhigh" })).toBeUndefined()
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(reasoningEffortRefusalOf(cyclic)).toBeUndefined()
  })
})

describe("entry points of an unsupported operation", () => {
  test("share preview is explained instead of requested for a runtime session", () => {
    expect(sharePreviewPlan(runtime)).toEqual({
      request: false,
      reasonKey: "session.runtime.sharePreviewUnavailable",
    })
    expect(sharePreviewPlan(inTree)).toEqual({ request: true })
  })

  test("shell is refused with an explanation for a runtime session", () => {
    expect(shellSubmitPlan(runtime)).toEqual({
      send: false,
      titleKey: "prompt.toast.shellUnsupported.title",
      descriptionKey: "prompt.toast.shellUnsupported.description",
    })
    expect(shellSubmitPlan(inTree)).toEqual({ send: true })
  })

  test("share / unshare / summarize commands are hidden for a runtime session", () => {
    expect(sessionCommandVisibility(runtime)).toEqual({ share: false, unshare: false, summarize: false })
    expect(sessionCommandVisibility(inTree)).toEqual({ share: true, unshare: true, summarize: true })
    expect(sessionCommandVisibility(undefined)).toEqual({ share: true, unshare: true, summarize: true })
  })
})

describe("display-layer message operations", () => {
  test("a runtime session says the operation only changes the display layer", () => {
    expect(displayOnlyNoticeKey(runtime)).toBe("session.runtime.displayOnlyNotice")
    expect(displayOnlyNoticeKey(inTree)).toBeUndefined()
  })
})

describe("empty diff", () => {
  test("an empty diff of a runtime session is 'cannot get changes', not 'nothing changed'", () => {
    expect(diffEmptyTextKey(runtime, [])).toBe("session.review.diffUnavailable")
    expect(diffEmptyTextKey(runtime, [{ file: "a.ts" }])).toBeUndefined()
  })

  test("an in-tree session keeps the ordinary empty state", () => {
    expect(diffEmptyTextKey(inTree, [])).toBeUndefined()
    expect(diffEmptyTextKey(undefined, [])).toBeUndefined()
  })
})

describe("i18n", () => {
  const keys = [
    "session.runtime.sharePreviewUnavailable",
    "prompt.toast.shellUnsupported.title",
    "prompt.toast.shellUnsupported.description",
    "session.runtime.displayOnlyNotice",
    "session.review.diffUnavailable",
    "session.runtime.summarizeUnsupported",
  ] as const

  test("every key exists in English and Chinese", () => {
    for (const key of keys) {
      expect(en[key]).toBeDefined()
      expect(zh[key]).toBeDefined()
      expect(en[key].length).toBeGreaterThan(0)
      expect(zh[key].length).toBeGreaterThan(0)
      expect(zh[key]).not.toBe(en[key])
    }
  })

  test("the required Chinese copy is the required wording", () => {
    expect(zh["session.review.diffUnavailable"]).toBe("当前无法获取变更")
    expect(zh["session.runtime.displayOnlyNotice"]).toContain("仅影响显示层")
    expect(zh["session.runtime.displayOnlyNotice"]).toContain("上下文")
    expect(zh["prompt.toast.shellUnsupported.title"]).toContain("shell")
    expect(zh["session.runtime.sharePreviewUnavailable"]).toContain("预览")
  })

  test("the required English copy says the same", () => {
    expect(en["session.review.diffUnavailable"]).toBe("Changes are currently unavailable")
    expect(en["session.runtime.displayOnlyNotice"]).toContain("display")
    expect(en["session.runtime.displayOnlyNotice"]).toContain("context")
  })
})
