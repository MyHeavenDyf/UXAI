import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const dir = join(import.meta.dir, "../../src/bridge-scripts")

/** 结构性 DOM 写入（会被静态页面判定 observer 计为"脚本动态渲染"） */
const STRUCTURAL_WRITE = /\.(appendChild|replaceChild|insertBefore|removeChild)\s*\(|\.innerHTML\s*=|\.textContent\s*=/

describe("bridge 静态页面判定自污染防护守卫", () => {
  const files = readdirSync(dir).filter(f => f.endsWith(".ts"))

  test("model-edit bridge 包含静态页面判定与共享 drain API", () => {
    const src = readFileSync(join(dir, "model-edit-bridge.ts"), "utf8")
    expect(src.includes("od:page-dynamic")).toBe(true)
    expect(src.includes("__odTakeDynamicRecords")).toBe(true)
    // 旧 edit bridge 的 od:edit-text 原地改文本必须 drain
    const constants = readFileSync(join(dir, "constants.ts"), "utf8")
    expect(constants.includes("od:edit-text")).toBe(true)
    expect(constants.split("od:edit-text")[1].includes("__odTakeDynamicRecords")).toBe(true)
  })

  test("含结构性 DOM 写入的 bridge 必须有防护（drain API 或 data-od- 标记）", () => {
    for (const f of files) {
      const src = readFileSync(join(dir, f), "utf8")
      if (!STRUCTURAL_WRITE.test(src)) continue
      const hasDrain = src.includes("__odTakeDynamicRecords")
      const hasMarker = /setAttribute\(\s*["']data-od-/.test(src)
      expect(hasDrain || hasMarker, `${f} 含结构性 DOM 写入但既未调用 __odTakeDynamicRecords，注入元素也未带 data-od- 标记——会被静态页面判定 observer 误计为脚本行为`).toBe(true)
    }
  })

  test("注入的 script/style 标签必须带 data-od- 标记（cleanBridgeContent 前缀识别依赖此约定）", () => {
    for (const f of files) {
      const raw = readFileSync(join(dir, f), "utf8")
      // 跳过注释中的标签字面量（只剥离整行注释与块注释）
      const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")
      const tagRe = /<(script|style)\b[^>]*>/gi
      let m: RegExpExecArray | null
      while ((m = tagRe.exec(src))) {
        expect(m[0].includes("data-od-"), `${f}: 标签字面量 ${m[0]} 缺少 data-od- 标记，cleanBridgeContent 将无法识别并清理`).toBe(true)
      }
    }
  })
})
