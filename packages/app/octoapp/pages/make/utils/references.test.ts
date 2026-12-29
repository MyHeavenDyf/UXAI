/**
 * extractReferences（引用静态提取）纯逻辑测试。
 *
 * 重点覆盖运行时加载兜底扫描：loadModule/fetch 等普通函数调用的字面量路径
 * 对 import 正则不可见，兜底扫描把「形如路径」的字符串字面量收为候选引用。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/references.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { extractReferences } from "./references"

describe("extractReferences（运行时加载兜底扫描）", () => {
  test("loadModule/fetch/importScripts 等普通函数调用的字面量路径被收集", () => {
    const refs = extractReferences(
      `const app = loadModule('./app.js', opts); fetch("./api/data.json"); importScripts('worker.js')`,
      "js",
    )
    expect(refs).toContain("app.js")
    expect(refs).toContain("api/data.json")
    expect(refs).toContain("worker.js")
  })

  test("无路径形态的字符串被过滤（编码名/纯数字版本号/普通单词不进候选）", () => {
    const refs = extractReferences(
      `const enc = "utf-8"; const v = "1.0.0"; const type = "module"; const n = "vue3"`,
      "js",
    )
    expect(refs).toEqual([])
  })

  test("插值模板字面量不误收（${} 拼接路径属运行时构造，扫描无能为力）", () => {
    const refs = extractReferences("const p = `./assets/${name}.svg`", "js")
    expect(refs).toEqual([])
  })

  test("html 内联脚本里的运行时加载入口同样可见（BFS 可走进子树）", () => {
    const refs = extractReferences(
      `<html><body><script type="module">loadModule("./app.js", options)</script></body></html>`,
      "html",
    )
    expect(refs).toContain("app.js")
  })

  test("css 不做兜底扫描（无运行时加载语义，url()/@import 由既有正则覆盖）", () => {
    const refs = extractReferences(`.a { background: url("./bg.png"); } .b::after { content: "text/html"; }`, "css")
    expect(refs).toContain("bg.png")
    expect(refs).not.toContain("text/html")
  })
})
