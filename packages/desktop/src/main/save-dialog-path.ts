import { win32 } from "node:path"

/**
 *
 * 在对话框返回后做确定性校正`
 *
 * @param defaultPath 调用方给对话框的建议名(后缀的事实来源,与内容格式一致)
 * @param chosenPath  对话框确认返回的路径,原样使用
 * @param platform    便于单测;生产调用不传,取 `process.platform`。
 */
export function ensureSaveDialogExtension(
  defaultPath: string | undefined,
  chosenPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return chosenPath
  const expected = win32.extname(defaultPath ?? "").replace(/^\./, "").toLowerCase()
  if (!expected) return chosenPath
  const cleaned = chosenPath.replace(/[. ]+$/, "")
  const actual = win32.extname(cleaned).replace(/^\./, "").toLowerCase()
  if (actual === expected) return cleaned
  return `${cleaned}.${expected}`
}

/**
 * 按建议名后缀合成保存对话框 filters(仅 win32 使用):
 * combobox 从 "All Files" 变为 `ZIP (*.zip)`,且 Windows 在确认时刻就为无后缀名
 * 补全 → 覆盖确认弹窗基于正确文件名。macOS/Linux 不传,对话框外观保持现状
 * (NSSavePanel 带 filters 会多出格式下拉并校验类型,无 bug 侧不引入行为变化)。
 */
export function saveDialogFiltersFor(
  defaultPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): { name: string; extensions: string[] }[] | undefined {
  if (platform !== "win32") return undefined
  const expected = win32.extname(defaultPath ?? "").replace(/^\./, "").toLowerCase()
  if (!expected) return undefined
  return [{ name: expected.toUpperCase(), extensions: [expected] }]
}
