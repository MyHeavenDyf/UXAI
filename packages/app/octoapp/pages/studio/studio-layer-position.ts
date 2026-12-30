import { createStore, produce } from "solid-js/store"

// 图层在合成图上的显示范围：位置和大小都是相对底图的百分比。不传 width/height 表示保持分离出时的大小
export type StudioLayerPosition = {
  left: number
  top: number
  width?: number
  height?: number
}

const [layerPositions, setLayerPositions] = createStore<Record<string, Record<string, StudioLayerPosition>>>({})

export function getStudioLayerPosition(resultID: string, zIndex: number) {
  return layerPositions[resultID]?.[String(zIndex)]
}

export function setStudioLayerPosition(resultID: string, zIndex: number, position: StudioLayerPosition) {
  setLayerPositions(
    produce((state) => {
      state[resultID] ??= {}
      state[resultID][String(zIndex)] = position
    }),
  )
}

// 图层缩放时的最小大小（相对底图的百分比）：太小就无法再点选
export const STUDIO_LAYER_MIN_SIZE_PERCENT = 1
