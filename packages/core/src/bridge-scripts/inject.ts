import {
  SANDBOX_SHIM_SCRIPT,
  FOCUS_GUARD_SCRIPT,
  getDeckBridgeScript,
  getPaletteBridgeScript,
  PICKER_BRIDGE_SCRIPT,
  SNAPSHOT_BRIDGE_SCRIPT,
  INSPECT_STYLE_BRIDGE_SCRIPT,
  EDIT_BRIDGE_SCRIPT,
  EDIT_BRIDGE_STYLE,
} from "./constants"
import { COMMENT_BRIDGE_SCRIPT, COMMENT_OUTLINE_CSS, injectCommentBridge as injectCommentBridgeImpl } from "./comment"
import { ASSESSMENT_BRIDGE_SCRIPT, ASSESSMENT_PIN_CSS, injectAssessmentBridge as injectAssessmentBridgeImpl } from "./assessment"
import { RESOURCE_COLLECTOR_BRIDGE_SCRIPT } from "./resource-collector"
import { MODEL_EDIT_BRIDGE_SCRIPT } from "./model-edit-bridge"
import { insertAfterOpenTag, insertBeforeCloseTag } from "./insertion"

// All injectors insert at context-aware positions (see ./insertion.ts): matches
// inside <script>/<style>/<textarea>/<title> content or HTML comments never
// receive injections. When no real tag exists, fall back to appending at the
// end of the document (scripts appended after </html> still execute after the
// DOM is parsed).

export function injectSandboxShim(doc: string): string {
  return (
    insertAfterOpenTag(doc, "head", SANDBOX_SHIM_SCRIPT) ??
    insertAfterOpenTag(doc, "body", SANDBOX_SHIM_SCRIPT) ??
    SANDBOX_SHIM_SCRIPT + doc
  )
}

export function injectFocusGuard(doc: string): string {
  return insertAfterOpenTag(doc, "head", FOCUS_GUARD_SCRIPT) ?? doc
}

export function injectDeckBridge(doc: string, initialSlide: number = 0): string {
  const script = getDeckBridgeScript(initialSlide)
  return insertBeforeCloseTag(doc, "body", script) ?? doc + script
}

export function injectPaletteBridge(doc: string, initialPalette: string | null = null): string {
  const script = getPaletteBridgeScript(initialPalette)
  return insertBeforeCloseTag(doc, "body", script) ?? doc + script
}

export function injectPickerBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", PICKER_BRIDGE_SCRIPT) ?? doc + PICKER_BRIDGE_SCRIPT
}

export function injectSnapshotBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", SNAPSHOT_BRIDGE_SCRIPT) ?? doc + SNAPSHOT_BRIDGE_SCRIPT
}

export function injectInspectStyleBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", INSPECT_STYLE_BRIDGE_SCRIPT) ?? doc + INSPECT_STYLE_BRIDGE_SCRIPT
}

export function injectEditBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", EDIT_BRIDGE_SCRIPT) ?? doc + EDIT_BRIDGE_SCRIPT
}

export function injectEditBridgeStyle(doc: string): string {
  return (
    insertBeforeCloseTag(doc, "head", EDIT_BRIDGE_STYLE) ??
    insertAfterOpenTag(doc, "body", EDIT_BRIDGE_STYLE) ??
    doc + EDIT_BRIDGE_STYLE
  )
}

export function injectCommentBridge(doc: string): string {
  return injectCommentBridgeImpl(doc)
}

export function injectAssessmentBridge(doc: string): string {
  return injectAssessmentBridgeImpl(doc)
}

export function injectResourceCollectorBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", RESOURCE_COLLECTOR_BRIDGE_SCRIPT) ?? doc + RESOURCE_COLLECTOR_BRIDGE_SCRIPT
}

export function injectModelEditBridge(doc: string): string {
  return insertBeforeCloseTag(doc, "body", MODEL_EDIT_BRIDGE_SCRIPT) ?? doc + MODEL_EDIT_BRIDGE_SCRIPT
}

export function injectCustomBridge(
  doc: string,
  script: string,
  options?: {
    style?: string
    position?: 'head' | 'body'
  }
): string {
  const position = options?.position || 'body'

  if (options?.style) {
    const styleTag = `<style data-od-custom-bridge-style>${options.style}</style>`
    // Old behavior: style is dropped (not appended) when no real head/body exists
    doc = insertBeforeCloseTag(doc, "head", styleTag) ?? insertAfterOpenTag(doc, "body", styleTag) ?? doc
  }

  const scriptTag = `<script data-od-custom-bridge>${script}</script>`
  if (position === 'head') {
    return insertBeforeCloseTag(doc, "head", scriptTag) ?? doc + scriptTag
  }
  return insertBeforeCloseTag(doc, "body", scriptTag) ?? doc + scriptTag
}

export * as BridgeInject from "./inject"
