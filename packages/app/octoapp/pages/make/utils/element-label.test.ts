import { describe, expect, test } from "bun:test"

import { deriveElementLabel, joinElementPath, textToLabel } from "./element-label"

describe("deriveElementLabel 优先级链", () => {
  test("data-name 最优先", () => {
    expect(deriveElementLabel({ attributes: { "data-name": "排行项", "aria-label": "列表" }, text: "文本", tagName: "div" })).toBe("排行项")
  })

  test("data-od-label 次之，aria-label 再次", () => {
    expect(deriveElementLabel({ attributes: { "data-od-label": "指标卡片" }, text: "文本" })).toBe("指标卡片")
    expect(deriveElementLabel({ attributes: { "aria-label": "关闭" }, text: "文本" })).toBe("关闭")
  })

  test("aria-label 优先于 title", () => {
    expect(deriveElementLabel({ attributes: { "aria-label": "按钮A", title: "按钮B" } })).toBe("按钮A")
  })

  test("图片 alt 兜底（在 aria-label 之后）", () => {
    expect(deriveElementLabel({ attributes: { alt: "头图插画" }, tagName: "img" })).toBe("头图插画")
  })

  test("alt 让位于 aria-label", () => {
    expect(deriveElementLabel({ attributes: { alt: "无障碍描述", "aria-label": "图标" }, tagName: "img" })).toBe("图标")
  })

  test("文本截断到 12 字 + 省略号", () => {
    expect(deriveElementLabel({ text: "鸿蒙企业数字安全空间很长很长的名字" })).toBe("鸿蒙企业数字安全空间很长…")
  })

  test("文本换行折叠为空格", () => {
    expect(deriveElementLabel({ text: "  多行\n\n文本  " })).toBe("多行 文本")
  })

  test("空文本跳过，落到标签名兜底", () => {
    expect(deriveElementLabel({ text: "   ", tagName: "button" })).toBe("按钮")
  })

  test("常用标签兜底表", () => {
    expect(deriveElementLabel({ tagName: "a" })).toBe("链接")
    expect(deriveElementLabel({ tagName: "IMG" })).toBe("图片")
    expect(deriveElementLabel({ tagName: "svg" })).toBe("图标")
    expect(deriveElementLabel({ tagName: "li" })).toBe("列表项")
    expect(deriveElementLabel({ tagName: "section" })).toBe("区块")
  })

  test("未知标签兜底为 <tag> 形式", () => {
    expect(deriveElementLabel({ tagName: "custom-widget" })).toBe("<custom-widget>")
  })

  test("全部为空 → 元素", () => {
    expect(deriveElementLabel({})).toBe("元素")
  })

  test("超长显式命名截到 20 字 + 省略号", () => {
    expect(deriveElementLabel({ attributes: { "data-name": "一".repeat(30) } })).toHaveLength(21)
    expect(deriveElementLabel({ attributes: { "data-name": "一".repeat(30) } }).endsWith("…")).toBe(true)
  })
})

describe("textToLabel", () => {
  test("空与纯空白返回空串", () => {
    expect(textToLabel(undefined)).toBe("")
    expect(textToLabel("  \n ")).toBe("")
  })

  test("12 字以内原样（折叠空白）", () => {
    expect(textToLabel("本周 Token 用量")).toBe("本周 Token 用量")
  })
})

describe("joinElementPath", () => {
  test("取最近 3 层用 · 连接", () => {
    expect(joinElementPath(["页面", "项目TOP5卡片", "排行列表", "排行项"])).toBe("项目TOP5卡片 · 排行列表 · 排行项")
  })

  test("空段过滤", () => {
    expect(joinElementPath(["页面", "", "标题"])).toBe("页面 · 标题")
  })

  test("空数组与不足 3 层", () => {
    expect(joinElementPath([])).toBe("")
    expect(joinElementPath(["页面"])).toBe("页面")
  })
})
