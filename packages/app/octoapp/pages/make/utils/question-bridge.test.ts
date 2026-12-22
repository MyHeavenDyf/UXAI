/**
 * question tool ↔ WeLink 桥接纯函数测试（formatQuestionRequest / parseQuestionAnswers）。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/pages/make/utils/question-bridge.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { formatQuestionRequest, parseQuestionAnswers } from "./question-bridge"
import type { QuestionInfo, QuestionRequest } from "@opencode-ai/sdk/v2"

const option = (label: string) => ({ label, description: "" })

const single: QuestionRequest = {
  id: "que_x1",
  sessionID: "ses_1",
  questions: [
    {
      question: "主色调使用哪个？",
      header: "配色方案",
      options: [option("科技蓝"), option("品牌红"), option("中性灰")],
    },
  ],
}

const multi: QuestionRequest = {
  id: "que_x2",
  sessionID: "ses_1",
  questions: [
    { question: "页面语言？", header: "语言", options: [option("中文"), option("英文")] },
    { question: "是否需要深色模式？", header: "主题", options: [option("是"), option("否")] },
  ],
}

describe("formatQuestionRequest（问题推送文本，默认格式）", () => {
  test("单问题：标题 + 问题 + 序号选项列表 + 空行 + 回复提示", () => {
    const text = formatQuestionRequest(single)
    expect(text).toContain("[等待你的选择] 配色方案")
    expect(text).toContain("主色调使用哪个？")
    expect(text).toContain("1. 科技蓝")
    expect(text).toContain("2. 品牌红")
    expect(text).toContain("请直接回复序号或选项内容")
    expect(text).toContain("3. 中性灰\n\n请直接回复序号或选项内容")
  })

  test("多问题：每问一段(空行分隔) + 各问选项独立编号 + 按行回复提示", () => {
    const text = formatQuestionRequest(multi)
    expect(text).toContain("[等待你的选择] 语言")
    expect(text).toContain("[等待你的选择] 主题")
    expect(text).toContain("请按行回复")
    expect(text).toContain("2. 英文\n\n[等待你的选择] 主题")
    expect(text).toContain("2. 否\n\n请按行回复")
    expect(text).toContain("1. 中文\n2. 英文")
    expect(text).toContain("1. 是\n2. 否")
  })

  test("无 header 兜底「需要你确认」；无选项只出问题文本", () => {
    const noHeader: QuestionRequest = {
      id: "que_x3",
      sessionID: "ses_1",
      questions: [{ question: "自由描述页面风格", header: "", options: [] }],
    }
    const text = formatQuestionRequest(noHeader)
    expect(text).toContain("[等待你的选择] 需要你确认")
    expect(text).toContain("自由描述页面风格")
  })
})

describe("parseQuestionAnswers（应答解析：换行对应各问 + 序号/label 匹配 + 自定义兜底）", () => {
  const [q] = single.questions

  test("序号选择：纯数字 1..N → 对应 label", () => {
    expect(parseQuestionAnswers(single.questions, "1")).toEqual([["科技蓝"]])
    expect(parseQuestionAnswers(single.questions, "3")).toEqual([["中性灰"]])
  })

  test("label 精确匹配：trim + 大小写不敏感", () => {
    expect(parseQuestionAnswers(single.questions, "科技蓝")).toEqual([["科技蓝"]])
    expect(parseQuestionAnswers(single.questions, " 科技蓝 ")).toEqual([["科技蓝"]])
  })

  test("多选：逗号/顿号/分号拆分逐项匹配（命中项去未匹配 token）", () => {
    expect(parseQuestionAnswers(single.questions, "1, 3")).toEqual([["科技蓝", "中性灰"]])
    expect(parseQuestionAnswers(single.questions, "科技蓝、品牌红")).toEqual([["科技蓝", "品牌红"]])
  })

  test("未命中 → 整行原样自定义兜底（透传给模型）", () => {
    expect(parseQuestionAnswers(single.questions, "我要蓝色但柔和一点的")).toEqual([["我要蓝色但柔和一点的"]])
    expect(parseQuestionAnswers(single.questions, "99")).toEqual([["99"]])
  })

  test("空文本/空行 → 空数组（未选）", () => {
    expect(parseQuestionAnswers(single.questions, "")).toEqual([[]])
    expect(parseQuestionAnswers(single.questions, "   ")).toEqual([[]])
  })

  test("多问题按行对应：第 i 行 → 第 i 问；不足 → 空数组；多余行忽略", () => {
    expect(parseQuestionAnswers(multi.questions, "中文\n是")).toEqual([["中文"], ["是"]])
    expect(parseQuestionAnswers(multi.questions, "1\n2")).toEqual([["中文"], ["否"]])
    expect(parseQuestionAnswers(multi.questions, "英文")).toEqual([["英文"], []])
    expect(parseQuestionAnswers(multi.questions, "英文\n否\n第三行多余")).toEqual([["英文"], ["否"]])
  })

  test("全局编号兜底：实测场景(3 问 7 选项，回复「4」「5」落回 B 的第 2、3 项)", () => {
    const table: QuestionInfo[] = [
      { question: "A问题", header: "A", options: [option("a1"), option("a2")] },
      { question: "B问题", header: "B", options: [option("b1"), option("b2"), option("b3")], multiple: true },
      { question: "C问题", header: "C", options: [option("c1"), option("c2")] },
    ]
    expect(parseQuestionAnswers(table, "1\n4, 5\n2")).toEqual([["a1"], ["b2", "b3"], ["c2"]])
    expect(parseQuestionAnswers(table, "2\n3\n1")).toEqual([["a2"], ["b3"], ["c1"]])
  })

  test("按问编号优先于全局兜底(冲突时按显示口径)", () => {
    const table: QuestionInfo[] = [
      { question: "A", header: "A", options: [option("a1"), option("a2")] },
      { question: "B", header: "B", options: [option("b1"), option("b2"), option("b3")] },
    ]
    expect(parseQuestionAnswers(table, "1\n3")).toEqual([["a1"], ["b3"]])
    expect(parseQuestionAnswers(table, "2\n5")).toEqual([["a2"], ["b3"]])
    expect(parseQuestionAnswers(table, "1\n6")).toEqual([["a1"], ["6"]])
  })
})
