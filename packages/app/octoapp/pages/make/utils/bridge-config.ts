import { getSubtypeConfig, isFeatureEnabled } from './subtype-config'

export type BridgeInjectConfig = {
  injectSandbox: boolean
  injectAnnotate: boolean
  injectEdit: boolean
  injectEditStyle: boolean
  injectModelEdit: boolean
  injectInspect: boolean
  injectPicker: boolean
  injectComment: boolean
  injectSnapshot: boolean
  injectResourceCollector: boolean
  customBridges: string[]
}

export function getBridgeConfigForSubtype(subtype?: string): BridgeInjectConfig {
  const config = getSubtypeConfig(subtype)
  const { features } = config

  const localEdit = isFeatureEnabled(features.localEdit)
  const modelEdit = isFeatureEnabled(features.modelEdit)
  const drawEdit = isFeatureEnabled(features.drawEdit)
  const canvasEdit = isFeatureEnabled(features.canvasEdit)
  // 画布直接编辑（canvasEditing）：选中/工具条/属性浮窗体系复用 model-edit bridge，
  // 旧「局部修改」（modelEdit）关闭后由它保住 injectModelEdit / EDIT_BRIDGE_STYLE 注入
  const canvasEditing = isFeatureEnabled(features.canvasEditing ?? false)
  const editEnabled = localEdit || drawEdit || canvasEdit || modelEdit || canvasEditing
  const customBridges = config.rendering?.customBridges || []

  return {
    injectSandbox: true,
    injectAnnotate: true,
    injectPicker: true,
    injectInspect: true,

    injectEdit: editEnabled,
    injectEditStyle: editEnabled,
    injectModelEdit: modelEdit || canvasEditing,

    injectComment: isFeatureEnabled(features.comment) && !customBridges.includes('custom-comment'),
    injectSnapshot: (drawEdit || isFeatureEnabled(features.archive)) && !customBridges.includes('custom-snapshot'),
    injectResourceCollector: canvasEdit,

    customBridges
  }
}