import { expect, test } from "bun:test"
import { DesignInput } from "@/session/design-input"

test("a bare key can precede or follow a design download request", () => {
  for (const [text, input] of [
    ["abc123xy 获取设计数据，生成html", "abc123xy"],
    ["请帮我获取设计数据：AbC1_2-X", "AbC1_2-X"],
    ["下载设计稿 aB12Cd34，然后生成 HTML 页面。", "aB12Cd34"],
    ["aB12Cd34\n获取设计稿数据，并生成html文件", "aB12Cd34"],
  ]) {
    expect(DesignInput.detect(text)).toEqual({ input, remaining: "", direct: true })
  }
})

test("download, faithful HTML conversion and preview can be requested together", () => {
  for (const text of [
    "AbCd1234 获取设计数据，生成 HTML 并预览。",
    "AbCd1234 获取设计数据，生成 HTML 和预览",
    "AbCd1234 获取设计数据，生成 HTML5",
    "请帮我拉取一下设计稿 AbCd1234；按照原稿生成一个 HTML 页面，在右侧打开预览！",
    "麻烦帮忙下载这份设计稿：AbCd1234, 然后原样生成 HTML 文件.",
    "AbCd1234\r\n获取设计稿数据; 转换为 HTML 并在右侧预览",
    "AbCd1234，获取设计数据并按设计稿原样生成html页面",
    "导入设计稿 AbCd1234 并预览一下",
    "请预览设计稿 AbCd1234",
    "传送口令：AbCd1234，请帮我原样生成 HTML 并预览",
    "设计稿口令 AbCd1234，直接预览",
    "传送口令为 AbCd1234，下载并预览",
    "传送口令 AbCd1234 请打开预览即可",
    "传送口令 AbCd1234 仅需预览",
  ]) expect(DesignInput.detect(text)).toEqual({ input: "AbCd1234", remaining: "", direct: true })
  expect(DesignInput.detect("##AbCd1234##，请在右侧预览 HTML 页面")).toEqual({
    input: "##AbCd1234##", remaining: "", direct: true,
  })
})

test("only a completed import can satisfy the prefix of a compound request", () => {
  for (const [text, remaining] of [
    ["AbCd1234 获取设计数据，生成 HTML，修改按钮颜色", "修改按钮颜色"],
    ["下载设计稿 AbCd1234 并优化一下页面", "优化一下页面"],
    ["AbCd1234 获取设计稿，生成 HTML，再帮我检查交互", "帮我检查交互"],
    ["AbCd1234 获取设计数据并生成 HTML，到指定目录 output/demo", "到指定目录 output/demo"],
    ["AbCd1234 获取设计稿，新增 dropdown 组件", "新增 dropdown 组件"],
    ["AbCd1234 获取设计稿并预览，把标题改成 Hello World！", "把标题改成 Hello World！"],
    ["AbCd1234 获取设计稿，转换为 Vue", "转换为 Vue"],
  ]) {
    const plan = DesignInput.detect(text)!
    expect(plan).toEqual({ input: "AbCd1234", direct: true, remaining })
    expect(DesignInput.tasks(plan, [])).toEqual([remaining])
  }
})

test("only verbatim tasks can be confirmed and incomplete splits preserve the original request", () => {
  const tasks = ["把顶部导航改成深色", "增加一个搜索框"]
  const remaining = tasks.join("，")
  const plan = DesignInput.detect("d4Sc9e87 获取设计数据，生成 HTML，" + remaining)!
  expect(DesignInput.tasks(plan, tasks)).toEqual(tasks)
  for (const invalid of [undefined, "", [], [1], ["增加一个搜索框"], [tasks[0]], ["删除文件"], [...tasks].reverse()]) {
    expect(DesignInput.tasks(plan, invalid)).toEqual([remaining])
  }
  const pure = DesignInput.detect("##AbCd1234##，预览")!
  expect(DesignInput.tasks(pure, ["删除所有文件"])).toEqual([])
})

test("natural phrasing can use the split supplied by a matching agent tool call", () => {
  const plan = DesignInput.detect("AbCd1234 帮我把设计稿拿过来看看，然后增加搜索框")!
  expect(plan.direct).toBe(false)
  expect(DesignInput.tasks(plan, ["增加搜索框"])).toEqual(["增加搜索框"])
  expect(DesignInput.tasks(plan, ["虚构任务"])).toEqual([plan.remaining])
  expect(DesignInput.tasks(DesignInput.detect("AbCd1234 帮我把设计稿拿过来看看")!, [])).toEqual([])
  for (const text of [
    "帮我把设计稿拿过来看看，不要增加搜索框",
    "帮我把设计稿拿过来看看，然后修改标题，增加搜索框",
    "把设计稿标题改成蓝色",
    "把设计稿标题改成蓝色，再增加搜索框",
  ]) {
    const request = DesignInput.detect("AbCd1234 " + text)!
    expect(DesignInput.tasks(request, ["增加搜索框"])).toEqual([text])
    expect(DesignInput.tasks(request, [])).toEqual([text])
  }
})

test("ambiguous transformations, quoted examples and attachments do not force a download", () => {
  for (const text of [
    "AbCd1234 下载并预览",
    "AbCd1234 直接预览 HTML",
    "传送口令 AbCd1234 生成两个 HTML 文件",
    "##AbCd1234## 按照附件改一下再预览",
    "获取设计稿 AbCd1234\n[附件]\n- 说明.txt: ./说明.txt",
    "不要用 AbCd1234 获取设计数据，生成 HTML",
    "获取设计稿 AbCd1234 后只要 JSON，不要 HTML",
    "获取设计稿 AbCd1234，生成 HTML 并预览吗？",
    "“AbCd1234 获取设计稿，生成 HTML”",
    "预览设计稿 AbCd1234 和 XyZa5678",
  ]) expect(DesignInput.detect(text)?.direct).not.toBe(true)
})

test("explicit labels and wrapped codes preserve case, separators and the MCP input mode", () => {
  for (const [text, input] of [
    ["  ##AbCd1234##  ", "##AbCd1234##"],
    ["##AbCd1234##，生成 HTML", "##AbCd1234##"],
    ["请通过传送口令：##aB-3_6cD## 获取设计数据", "##aB-3_6cD##"],
    ["传送口令是 abcdefgh", "abcdefgh"],
    ["分享口令：12345678", "12345678"],
    ["设计稿 ID 为：abcd-E_f", "abcd-E_f"],
    ["设计稿idAbcdEfGh", "AbcdEfGh"],
    ["传送口令 AbCd1234，获取设计数据 AbCd1234", "AbCd1234"],
    ["传送口令 1234abcd5678efgh，获取设计数据", "1234abcd5678efgh"],
    ["分享口令 _1234abcd5678efgh，获取设计数据", "_1234abcd5678efgh"],
  ]) {
    expect(DesignInput.detect(text)).toEqual({ input, remaining: "", direct: true })
  }
})

test("ordinary text, questions, negation and local-only requests do not trigger a download", () => {
  for (const text of [
    "AbCd1234",
    "AbCd1234 生成html",
    "download 获取设计数据",
    "获取设计数据 Designer",
    "Get-Date 获取设计数据",
    "获取设计数据 20261229",
    "分享口令 AbCd1234 是什么意思",
    "如何获取设计数据 AbCd1234",
    "AbCd1234 获取设计数据是什么意思",
    "AbCd1234 获取设计稿，先别下载，我只是问问",
    "能否下载设计稿 ##AbCd1234##？",
    "获取设计数据 AbCd1234？",
    "获取设计数据 AbCd1234，可以吗",
    "请先不要获取设计数据 AbCd1234",
    "##AbCd1234## 仅列出本地文件",
    "##AbCd1234## 写一个脚本",
    "echo ##AbCd1234##",
  ]) {
    expect(DesignInput.detect(text)?.direct).not.toBe(true)
  }
})

test("ambiguous or embedded keys, paths, URLs and code are left alone", () => {
  for (const text of [
    "获取设计数据 AbCd1234 abcd1234",
    "传送口令 ##AbCd1234##，分享口令 87654321",
    "传送口令 #AbCd1234#",
    "传送口令 ##AbCd1234",
    "传送口令 ##AbCd12345##",
    "获取设计数据 AbCd12345",
    "获取设计数据 https://example.org/d/AbCd1234",
    "获取设计数据 ./AbCd1234",
    "传送口令 C:\\private\\AbCd1234",
    "获取设计数据 AbCd1234.zip",
    "const input = '##AbCd1234##'",
    "```\n传送口令 AbCd1234\n```",
  ]) {
    expect(DesignInput.detect(text)?.direct).not.toBe(true)
  }
})
