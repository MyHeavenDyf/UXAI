import { describe, expect, test } from "bun:test"
import {
  OWN_AI_SANDBOX,
  STRICT_EXTERNAL_SANDBOX,
  STRICT_SANDBOX,
  isImportedPreviewTab,
  isRemotePreviewPath,
  isUntrustedPreviewSource,
  previewSandbox,
} from "./preview-sandbox"

const htmlRendererSource = await Bun.file(new URL("./html-renderer.tsx", import.meta.url)).text()
const indexSource = await Bun.file(new URL("./index.tsx", import.meta.url)).text()

/**
 * D-SEC-4（R-159）：预览 iframe 沙箱。
 * 改动前 html-renderer 一律 `allow-same-origin allow-scripts`（外链再加
 * `allow-popups-to-escape-sandbox`），另有 iframe 完全无 sandbox。
 */
describe("D-SEC-4②：按来源分级", () => {
  test("外链 / 导入 / 分享一律严格沙箱（无 allow-same-origin、无逃逸）", () => {
    expect(previewSandbox({ external: true })).toBe(STRICT_EXTERNAL_SANDBOX)
    expect(previewSandbox({ imported: true })).toBe(STRICT_SANDBOX)
    expect(previewSandbox({ shared: true })).toBe(STRICT_SANDBOX)
    for (const sandbox of [STRICT_SANDBOX, STRICT_EXTERNAL_SANDBOX]) {
      expect(sandbox).not.toContain("allow-same-origin")
      expect(sandbox).not.toContain("allow-popups-to-escape-sandbox")
      expect(sandbox).toContain("allow-scripts")
    }
  })

  test("自家 AI 未分享的预览过渡期保留宽松（②）；3D local:// 保持既有隔离", () => {
    expect(previewSandbox({})).toBe(OWN_AI_SANDBOX)
    expect(previewSandbox({ scene3dIsolated: true })).toBe(STRICT_SANDBOX)
    expect(previewSandbox({ scene3dIsolated: true, external: true })).toBe(STRICT_SANDBOX)
  })

  test("来源判定", () => {
    expect(isUntrustedPreviewSource({ external: true })).toBe(true)
    expect(isUntrustedPreviewSource({ imported: true })).toBe(true)
    expect(isUntrustedPreviewSource({ shared: true })).toBe(true)
    expect(isUntrustedPreviewSource({})).toBe(false)
    expect(isImportedPreviewTab("local-file-/Users/a/index.html")).toBe(true)
    expect(isImportedPreviewTab("artifact-123")).toBe(false)
    expect(isImportedPreviewTab(undefined)).toBe(false)
    expect(isRemotePreviewPath("https://example.com/a.html")).toBe(true)
    expect(isRemotePreviewPath("/Users/a/index.html")).toBe(false)
  })
})

describe("D-SEC-4：调用点接线", () => {
  test("html-renderer 不再硬编码宽松沙箱，改走分级函数", () => {
    expect(htmlRendererSource).not.toContain("allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox")
    expect(htmlRendererSource).toContain("previewSandbox(")
    expect(htmlRendererSource).toContain("isImportedPreviewTab")
  })

  test("index.tsx 的 svg / local-file iframe 不再无 sandbox", () => {
    const withoutSandbox = indexSource
      .split("<iframe")
      .slice(1)
      .filter((chunk) => !chunk.slice(0, 400).includes("sandbox="))
    expect(withoutSandbox).toEqual([])
  })
})
