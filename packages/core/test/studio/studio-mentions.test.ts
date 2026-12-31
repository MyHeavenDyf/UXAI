import { expect, test } from "bun:test"
import { parseStudioMentions } from "../../src/studio-mentions"

const images = { 主体1: "data:image/png;base64,AAAA", 主体2: "data:image/png;base64,BBBB", 人物: "data:image/png;base64,CCCC" }

test("adjacent mentions are recognized even when the name before them ends with a digit or letter", () => {
  // 两个引用相邻：第二个 @ 前面紧挨着的是「@主体1」（以数字结尾），不能当成邮箱的一部分
  expect(parseStudioMentions("@主体1@主体2换成蓝色", images)).toEqual([{ mention: "主体1" }, { mention: "主体2" }, { text: "换成蓝色" }])
  expect(parseStudioMentions("@主体1@主体2@人物", images)).toEqual([{ mention: "主体1" }, { mention: "主体2" }, { mention: "人物" }])
  // 引用之间有文字、引用排在文字中间
  expect(parseStudioMentions("@主体1把@主体2换成蓝色", images)).toEqual([{ mention: "主体1" }, { text: "把" }, { mention: "主体2" }, { text: "换成蓝色" }])
  expect(parseStudioMentions("把@人物换成红色", images)).toEqual([{ text: "把" }, { mention: "人物" }, { text: "换成红色" }])
})

test("email addresses and urls are not mentions", () => {
  expect(parseStudioMentions("发到 test@人物.com", images)).toEqual([{ text: "发到 test@人物.com" }])
  expect(parseStudioMentions("看 http://a.com/@人物", images)).toEqual([{ text: "看 http://a.com/@人物" }])
  // 没有对应图片的名称不是引用
  expect(parseStudioMentions("@主体3换成蓝色", images)).toEqual([{ text: "@主体3换成蓝色" }])
})

test("mentions followed by a zero width space are read directly", () => {
  expect(parseStudioMentions("@主体1\u200B@主体2\u200B换成蓝色", images)).toEqual([{ mention: "主体1" }, { mention: "主体2" }, { text: "换成蓝色" }])
})
