import { createStore, produce } from "solid-js/store"

const [hiddenLayers, setHiddenLayers] = createStore<Record<string, Record<string, boolean>>>({})

export function isStudioLayerHidden(resultID: string, zIndex: number) {
  return Boolean(hiddenLayers[resultID]?.[String(zIndex)])
}

export function setStudioLayerHidden(resultID: string, zIndex: number, hidden: boolean) {
  setHiddenLayers(
    produce((state) => {
      if (hidden) {
        state[resultID] ??= {}
        state[resultID][String(zIndex)] = true
        return
      }
      const layers = state[resultID]
      if (!layers) return
      delete layers[String(zIndex)]
      if (Object.keys(layers).length === 0) delete state[resultID]
    }),
  )
}
