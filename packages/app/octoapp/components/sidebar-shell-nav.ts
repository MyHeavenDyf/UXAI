// SidebarShell 底部导航的纯逻辑(无 UI 依赖,便于单元测试)。
// - 记忆入口是可选能力:共享侧边栏默认不显示,由需要它的页面(Design 外壳)显式开启,
//   避免记忆入口出现在原本不具备该功能的产品页面
// - 记忆弹窗打开期间导航选中态互斥:记忆是唯一选中项,关闭后路由项的选中态自动恢复
export const MEMORY_NAV_KEY = "memory"

export function withoutMemoryItem<T extends { key: string }>(items: readonly T[]): T[] {
  return items.filter((item) => item.key !== MEMORY_NAV_KEY)
}

// 自定义 navItems 原样使用(不受记忆开关影响);默认导航按开关决定是否包含记忆入口
export function resolveNavItems<T extends { key: string }>(input: {
  custom?: readonly T[]
  defaults: readonly T[]
  showMemoryEntry: boolean
}): T[] {
  if (input.custom) return [...input.custom]
  return input.showMemoryEntry ? [...input.defaults] : withoutMemoryItem(input.defaults)
}

export function isNavItemActive(input: {
  key: string
  activeNav: string | null | undefined
  memoryActive: boolean
  settingsActive: boolean
}) {
  if (input.settingsActive) return false
  if (input.key === MEMORY_NAV_KEY) return input.memoryActive
  return input.activeNav === input.key && !input.memoryActive
}
