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

  test("M12-2-8 自家 AI 预览同样严格沙箱（D-SEC-4①）；3D local:// 保持既有隔离", () => {
    expect(OWN_AI_SANDBOX).toBe(STRICT_SANDBOX)
    expect(previewSandbox({})).toBe(STRICT_SANDBOX)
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

describe("D-SEC-4-1（M11-0-4）：7 处无 sandbox iframe 一律严格沙箱", () => {
  // 任务书 §2 M11-0-4 点名的 7 处（library-dialog 两处）：pdf / insight result-viewer /
  // product-assets / library-dialog ×2 / asset-upload-dialog / pattern preview。
  const sources = [
    "./pdf-renderer.tsx",
    "../../../insight/components/result-viewer/index.tsx",
    "../../../../components/assets-content/product-assets.tsx",
    "../addon-menu/library-dialog.tsx",
    "./asset-upload-dialog.tsx",
    "../../../pattern/modules/preview/index.tsx",
  ]

  test("每个 iframe 都有严格沙箱（allow-scripts，无 allow-same-origin）", async () => {
    for (const path of sources) {
      const source = await Bun.file(new URL(path, import.meta.url)).text()
      const iframes = source.split("<iframe").slice(1)
      expect(iframes.length, path).toBeGreaterThan(0)
      for (const chunk of iframes) {
        expect(chunk.slice(0, 600).includes("sandbox="), `${path} 仍有未加 sandbox 的 iframe`).toBe(true)
      }
      expect(source, `${path} 未引用 STRICT_SANDBOX`).toContain("STRICT_SANDBOX")
    }
  })
})
