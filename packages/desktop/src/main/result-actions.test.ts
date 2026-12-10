import { describe, expect, mock, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

mock.module("electron-log/main.js", () => ({ default: { log() {}, warn() {} } }))
mock.module("./storage", () => ({ octoConfigDir: () => tmpdir() }))
const { inlineHtml, resultActions } = await import("./result-actions")

describe("结果页外部动作", () => {
  test("配置：只认带 id、label 和 http(s) 地址的动作；坏配置当没有", () => {
    const dir = mkdtempSync(join(tmpdir(), "octo-ra-"))
    expect(resultActions(dir)).toEqual([])
    writeFileSync(join(dir, "result-actions.json"), JSON.stringify({ actions: [{ id: "a", label: "导入", url: "https://x/y" }, { id: "b", label: "坏", url: "javascript:alert(1)" }, { label: "无 id", url: "https://x" }] }))
    expect(resultActions(dir).map((a) => a.id)).toEqual(["a"])
    writeFileSync(join(dir, "result-actions.json"), "{ bad")
    expect(resultActions(dir)).toEqual([])
  })

  test("内联本地样式表，外部地址和读不到的保留", async () => {
    const dir = mkdtempSync(join(tmpdir(), "octo-ra-"))
    mkdirSync(join(dir, "assets"))
    writeFileSync(join(dir, "assets", "tokens.css"), ":root{--a:1}")
    writeFileSync(join(dir, "p.html"), `<html><head><link rel="stylesheet" href="assets/tokens.css"><link rel="stylesheet" href="https://cdn/x.css"><link rel="stylesheet" href="missing.css"></head><body>hi</body></html>`)
    const html = await inlineHtml(join(dir, "p.html"))
    expect(html).toContain("<style>:root{--a:1}</style>")
    expect(html).toContain('href="https://cdn/x.css"')
    expect(html).toContain('href="missing.css"')
    await expect(inlineHtml(join(dir, "assets", "tokens.css"))).rejects.toThrow()
  })
})
