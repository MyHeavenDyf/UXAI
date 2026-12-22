// 设置弹窗的 tab 清单与初始 tab 解析(纯逻辑,便于单元测试)。
// TabsRoot 的 defaultValue 必须对应一个实际渲染的 TabsTrigger,否则选中态落空、右侧内容区空白。
// 记忆管理 tab 暂时隐藏期间,旧入口 initialTab="memory" 回退到"通用",不产生空白设置页。
export const SETTINGS_TABS = ["general", "cloudSync", "providers", "models", "mcp"] as const
export const MEMORY_TAB = "memory"
export const DEFAULT_SETTINGS_TAB = "general"

export function resolveInitialTab(requested: string | undefined, memoryTabVisible: boolean): string {
  if (requested === MEMORY_TAB) return memoryTabVisible ? MEMORY_TAB : DEFAULT_SETTINGS_TAB
  if (requested && (SETTINGS_TABS as readonly string[]).includes(requested)) return requested
  return DEFAULT_SETTINGS_TAB
}
