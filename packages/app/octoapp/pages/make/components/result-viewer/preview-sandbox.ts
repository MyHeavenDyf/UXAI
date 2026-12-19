/**
 * D-SEC-4（R-159）：原型预览 iframe 的沙箱分级。
 *
 * 改动前 `html-renderer.tsx` 的 `iframeSandbox()` 除「3D 且非编辑态且走 local://」外一律
 * `allow-same-origin allow-scripts`（外链再加 `allow-popups-to-escape-sandbox`）：
 * 预览内容与渲染进程同源且可执行脚本 → 可读 `parent.api.awaitInitialization()` 的
 * `{url, username, password}` → 本地服务 → PTY ticket → 本机 shell。
 *
 * 裁决（2026-12-19）：① 长期一律严格沙箱（去 `allow-same-origin`、保留 `allow-scripts`，
 * 跨文档通信走 `postMessage`）；② 过渡期按来源分级——自家 AI 未分享的预览保留宽松，
 * 分享 / 导入 / 外链用严格沙箱。
 *
 * 现状落地的是 ②（① 的机制已就位：注入的 bridge 全部走 `window.parent.postMessage`，
 * 宿主侧也只用 `postMessage` / `event.source` 校验，不读 iframe 文档，
 * 因此把 `OWN_AI_SANDBOX` 换成严格值即可完成 ①）。
 */

/** 严格沙箱：去掉 `allow-same-origin`，预览内容拿到不透明 origin，无法读父文档 / `window.api`。 */
export const STRICT_SANDBOX = "allow-scripts"

/** 外链严格沙箱：保留表单与弹窗（弹窗不再逃逸沙箱）。 */
export const STRICT_EXTERNAL_SANDBOX = "allow-scripts allow-forms allow-popups"

/**
 * 自家 AI 生成且未分享的预览（过渡期保留，D-SEC-4②）。
 * 长期目标（D-SEC-4①）是换成 `STRICT_SANDBOX`。
 */
export const OWN_AI_SANDBOX = "allow-same-origin allow-scripts"

export type PreviewSandboxInput = {
  /** 走外链（fastui / http(s) 预览地址） */
  external?: boolean
  /** 导入 / 用户打开的本地或远端文件 */
  imported?: boolean
  /** 分享而来 */
  shared?: boolean
  /** 3D 且非编辑态且走 local://（既有隔离，保持不变） */
  scene3dIsolated?: boolean
}

export function isImportedPreviewTab(tabId: string | undefined | null) {
  return !!tabId && tabId.startsWith(IMPORTED_TAB_PREFIX)
}

export const IMPORTED_TAB_PREFIX = "local-file-"

export function isRemotePreviewPath(filePath: string | undefined | null) {
  return !!filePath && /^https?:\/\//i.test(filePath)
}

/** 内容来源是否属于「分享 / 导入 / 外链」——一律严格沙箱。 */
export function isUntrustedPreviewSource(input: PreviewSandboxInput) {
  return input.external === true || input.imported === true || input.shared === true
}

export function previewSandbox(input: PreviewSandboxInput) {
  if (input.scene3dIsolated) return STRICT_SANDBOX
  if (input.external) return STRICT_EXTERNAL_SANDBOX
  if (input.imported || input.shared) return STRICT_SANDBOX
  return OWN_AI_SANDBOX
}
