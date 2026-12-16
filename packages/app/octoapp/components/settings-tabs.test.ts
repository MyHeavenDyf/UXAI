import { describe, expect, test } from "bun:test"
import { DEFAULT_SETTINGS_TAB, MEMORY_TAB, SETTINGS_TABS, resolveInitialTab } from "./settings-tabs"

describe("设置弹窗初始 tab:只允许选中实际存在的 tab", () => {
  test("未指定时打开默认(通用)", () => {
    expect(resolveInitialTab(undefined, false)).toBe(DEFAULT_SETTINGS_TAB)
    expect(resolveInitialTab(undefined, true)).toBe(DEFAULT_SETTINGS_TAB)
  })

  test("五个原有设置页面按请求打开", () => {
    for (const tab of SETTINGS_TABS) expect(resolveInitialTab(tab, false)).toBe(tab)
  })

  test("记忆 tab 隐藏时 initialTab=memory 回退到通用,不会产生空白设置页", () => {
    expect(resolveInitialTab(MEMORY_TAB, false)).toBe(DEFAULT_SETTINGS_TAB)
  })

  test("记忆 tab 恢复显示后 initialTab=memory 正常打开", () => {
    expect(resolveInitialTab(MEMORY_TAB, true)).toBe(MEMORY_TAB)
  })

  test("未知 tab 值回退到通用", () => {
    expect(resolveInitialTab("not-a-tab", false)).toBe(DEFAULT_SETTINGS_TAB)
    expect(resolveInitialTab("", false)).toBe(DEFAULT_SETTINGS_TAB)
  })
})
