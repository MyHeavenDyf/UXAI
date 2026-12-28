import { describe, expect, test } from "bun:test"
import { MEMORY_NAV_KEY, isNavItemActive, resolveNavItems } from "./sidebar-shell-nav"

// 与 SidebarShell 的默认导航同构(只保留测试需要的字段)
const defaults = [
  { key: "schedule", label: "定时任务" },
  { key: "ccae_assets", label: "CCAE资产" },
  { key: "memory", label: "记忆" },
  { key: "design_system", label: "设计系统" },
  { key: "skill_market", label: "技能库" },
  { key: "knowledge_base", label: "资产库" },
  { key: "best_practice", label: "优秀实践" },
]
const keys = (items: { key: string }[]) => items.map((item) => item.key)

describe("SidebarShell 导航项:记忆入口为显式开启的可选能力", () => {
  test("默认(未开启)不显示记忆入口,其余入口保持不变", () => {
    expect(keys(resolveNavItems({ defaults, showMemoryEntry: false }))).toEqual([
      "schedule",
      "ccae_assets",
      "design_system",
      "skill_market",
      "knowledge_base",
      "best_practice",
    ])
  })

  test("显式开启后显示记忆入口,位置与默认导航一致", () => {
    expect(keys(resolveNavItems({ defaults, showMemoryEntry: true }))).toEqual([
      "schedule",
      "ccae_assets",
      "memory",
      "design_system",
      "skill_market",
      "knowledge_base",
      "best_practice",
    ])
  })

  test("自定义 navItems 原样使用,不受记忆开关影响,也不被修改", () => {
    const custom = [{ key: "schedule", label: "定时任务" }, { key: "custom", label: "自定义" }]
    expect(resolveNavItems({ custom, defaults, showMemoryEntry: true })).toEqual(custom)
    expect(resolveNavItems({ custom, defaults, showMemoryEntry: false })).toEqual(custom)
    expect(custom).toHaveLength(2)
  })

  test("定时任务等原有入口在两种模式下都存在", () => {
    for (const showMemoryEntry of [true, false]) {
      expect(keys(resolveNavItems({ defaults, showMemoryEntry }))).toContain("schedule")
      expect(keys(resolveNavItems({ defaults, showMemoryEntry }))).toContain("design_system")
    }
  })
})

describe("SidebarShell 导航选中态:记忆弹窗打开期间互斥,关闭后恢复", () => {
  const active = (key: string, memoryActive: boolean, settingsActive = false, activeNav = "design_system") =>
    isNavItemActive({ key, activeNav, memoryActive, settingsActive })

  test("记忆弹窗打开时只有记忆入口选中,当前路由项让位", () => {
    expect(active(MEMORY_NAV_KEY, true)).toBe(true)
    expect(active("design_system", true)).toBe(false)
    expect(active("schedule", true)).toBe(false)
  })

  test("关闭弹窗后原路由的选中状态恢复", () => {
    expect(active(MEMORY_NAV_KEY, false)).toBe(false)
    expect(active("design_system", false)).toBe(true)
  })

  test("设置打开时所有导航项都不选中", () => {
    expect(active(MEMORY_NAV_KEY, true, true)).toBe(false)
    expect(active("design_system", false, true)).toBe(false)
  })

  test("未命中路由的项不选中(如定时任务在非定时页面)", () => {
    expect(active("schedule", false)).toBe(false)
  })
})
