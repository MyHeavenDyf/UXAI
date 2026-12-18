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

  test("未设置时保持既有默认（开启）——默认值口径待 D-SEC-3", () => {
    expect(mockEnabled(undefined, undefined)).toBe(true)
    expect(mockEnabled("", undefined)).toBe(true)
  })
})
