import { describe, expect, test } from "bun:test"
import { mockEnabled } from "./mock"

/**
 * R-158：mock API 开关必须让**构建期**值生效。
 *
 * `electron.vite.config.ts:113-114` 注入 `import.meta.env.MOCK_API`（注释明示 `mockEnabled()` 检查它），
 * 但实现只读运行时 `process.env.MOCK_API`，`.env.beta:3` 的 `MOCK_API=false` 因此完全失效。
 * 默认值口径（未设置时是否开启）仍待 D-SEC-3 裁决，本测试只锁定「构建期开关生效 + 运行期可覆盖」。
 */
describe("mock API 开关（R-158）", () => {
  test("构建期 MOCK_API=false 生效（此前被忽略）", () => {
    expect(mockEnabled("false", undefined)).toBe(false)
  })

  test("运行期显式值优先于构建期", () => {
    expect(mockEnabled("false", "true")).toBe(true)
    expect(mockEnabled("true", "false")).toBe(false)
  })

  test("未设置 / 空值一律关闭——D-SEC-3②（2026-12-19 用户裁决）", () => {
    expect(mockEnabled(undefined, undefined)).toBe(false)
    expect(mockEnabled("", undefined)).toBe(false)
    expect(mockEnabled(undefined, "")).toBe(false)
  })

  test("只有显式 true 才开（大小写与空白容错）", () => {
    expect(mockEnabled("true", undefined)).toBe(true)
    expect(mockEnabled(undefined, "true")).toBe(true)
    expect(mockEnabled("TRUE", undefined)).toBe(true)
    expect(mockEnabled(" true ", undefined)).toBe(true)
    expect(mockEnabled("1", undefined)).toBe(false)
    expect(mockEnabled("yes", undefined)).toBe(false)
    expect(mockEnabled("false", undefined)).toBe(false)
  })
})
