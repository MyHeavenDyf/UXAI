// Bridge Scripts Module - Shared HTML injection scripts for artifact preview
// Used by both frontend (srcdoc-builder) and Electron (local:// protocol)

export * from "./constants"
export * from "./inject"
export * from "./insertion"
export * from "./encoding"
export { annotateElementsWithIds as annotateElementsWithIdsBrowser } from "./annotate-browser"
export { RESOURCE_COLLECTOR_BRIDGE_SCRIPT } from "./resource-collector"
export { MODEL_EDIT_BRIDGE_SCRIPT } from "./model-edit-bridge"

export * as BridgeScripts from "./index"