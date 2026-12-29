/**
 * local:// URL 选择性转义往返测试（pathToLocalUrl ↔ localUrlToPath）。
 *
 * 背景：文件名含 `#` 会被浏览器当 fragment 截断（预览 404）、含 `%` 会让
 * decodeURIComponent 抛错——这两者转义（%25/%23）；其余字符保持裸写。
 *
 * ★ 盘符必须裸写的教训：local 是 standard scheme，Chromium 解析
 * local:///D:/foo 时会把 D: 吸收为 host（host=d）；若把 D: 编码成 D%3A，
 * percent 编码出现在 host 位置非法 → URL 解析失败 → iframe 导航被拒
 * （ResultViewer 全部空白的回归）。JSC/Node 的 URL 解析器无此吸收行为
 * （3 斜杠 = 空 host），故往返测试在 JSC 下通过不代表 Chromium 行为——
 * 盘符裸写的字面量断言才是关键防线。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/local-url.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { pathToLocalUrl } from "./artifact-file-api"
import { localUrlToPath } from "./resource-tracker"

describe("pathToLocalUrl ↔ localUrlToPath 往返", () => {
  const roundtrip = (p: string) => localUrlToPath(pathToLocalUrl(p))

  test("普通 Windows 路径", () => {
    expect(roundtrip("D:/code/site/index.html")).toBe("D:/code/site/index.html")
  })

  test("文件名含 #（会被 URL 当 fragment 截断）", () => {
    expect(roundtrip("D:/code/site/落#地.html")).toBe("D:/code/site/落#地.html")
  })

  test("文件名含 %（decodeURIComponent 会抛错）", () => {
    expect(roundtrip("D:/code/site/100%.html")).toBe("D:/code/site/100%.html")
  })

  test("文件名含空格", () => {
    expect(roundtrip("D:/code/site/a b.html")).toBe("D:/code/site/a b.html")
  })

  test("Unix 绝对路径", () => {
    expect(roundtrip("/Users/foo/bar.html")).toBe("/Users/foo/bar.html")
  })

  test("编码后 URL 不含字面 #", () => {
    const url = pathToLocalUrl("D:/code/site/落#地.html")
    expect(url).not.toContain("#")
  })
})

describe("pathToLocalUrl 字面量（Chromium host 吸收依赖盘符裸写）", () => {
  test("盘符保持裸写，不得出现 %3A（曾导致 ResultViewer 全部空白）", () => {
    expect(pathToLocalUrl("D:/code/a.html")).toBe("local:///D:/code/a.html")
    expect(pathToLocalUrl("D:/code/a.html")).not.toContain("%3A")
  })

  test("% 转义为 %25、# 转义为 %23，其余裸写", () => {
    expect(pathToLocalUrl("D:/100%.html")).toBe("local:///D:/100%25.html")
    expect(pathToLocalUrl("D:/落#地.html")).toBe("local:///D:/落%23地.html")
  })

  test("替换顺序：% 先于 #（防 %23 被二次编码成 %2523）", () => {
    expect(pathToLocalUrl("D:/a#b.html")).toContain("%23")
    expect(pathToLocalUrl("D:/a#b.html")).not.toContain("%2523")
  })
})

describe("localUrlToPath 兼容形态", () => {
  test("旧式盘符 host 形式 local://d/code/foo → D:/code/foo", () => {
    expect(localUrlToPath("local://d/code/foo/bar.png")).toBe("D:/code/foo/bar.png")
  })

  test("剥 query / hash", () => {
    expect(localUrlToPath("local:///C:/foo/bar.png?v=2#frag")).toBe("C:/foo/bar.png")
  })
})
