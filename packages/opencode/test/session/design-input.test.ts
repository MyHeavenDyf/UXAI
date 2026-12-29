import { expect, test } from "bun:test"
import { DesignInput } from "@/session/design-input"

test("a bare key can precede or follow a design download request", () => {
  for (const [text, input] of [
    ["abc123xy 获取设计数据，生成html", "abc123xy"],
    ["请帮我获取设计数据：AbC1_2-X", "AbC1_2-X"],
    ["下载设计稿 aB12Cd34，然后生成 HTML 页面。", "aB12Cd34"],
    ["aB12Cd34\n获取设计稿数据，并生成html文件", "aB12Cd34"],
  ]) {
    expect(DesignInput.detect(text)).toBe(input)
  }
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
  ]) {
    expect(DesignInput.detect(text)).toBe(input)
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
    "能否下载设计稿 ##AbCd1234##？",
    "获取设计数据 AbCd1234？",
    "请先不要获取设计数据 AbCd1234",
    "##AbCd1234## 仅列出本地文件",
    "##AbCd1234## 写一个脚本",
    "echo ##AbCd1234##",
  ]) {
    expect(DesignInput.detect(text)).toBeUndefined()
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
    expect(DesignInput.detect(text)).toBeUndefined()
  }
})
