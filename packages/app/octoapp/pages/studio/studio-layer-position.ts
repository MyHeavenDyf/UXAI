import { createStore, produce } from "solid-js/store"

export type StudioLayerPosition = {
  left: number
  top: number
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
