/**
 * downloadUI（下载按钮形态）声明矩阵——subtype-config 显式声明
 * "legacy" = 原下载按钮（自定义下载实现 subtype：prototype 选项下拉、
 * page/gts/gts-ep/components/fastui 普通按钮）；
 * 缺省/"default" = 「保存到资产库」新下拉（_default/shadcn/3d 等）。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/subtype-download.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { getSubtypeConfig } from "./subtype-config"

const downloadUI = (subtype?: string) => getSubtypeConfig(subtype).features.downloadUI ?? "default"

describe("downloadUI（subtype-config 显式声明）", () => {
  test.each([
    "prototype",
    "page",
    "components",
    "gts",
    "gts-ep",
    "fastui",
  ])("自定义下载 subtype：%s → legacy", (subtype) => {
    expect(downloadUI(subtype)).toBe("legacy")
  })

  test.each([
    "_default",
    "shadcn",
    "demo",
    "demoedit",
    "url",
    "3d",
    undefined,
    "unknown-subtype", // 未注册 → fallback _default
  ])("default 分支：%s → default", (subtype) => {
    expect(downloadUI(subtype)).toBe("default")
  })
})
