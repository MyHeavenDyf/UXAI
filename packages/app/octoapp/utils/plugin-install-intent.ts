import { createSignal } from "solid-js"

export type PluginInstallIntent = {
  spec: string
  registry?: string
}

const [pluginInstallIntent, setPluginInstallIntent] = createSignal<PluginInstallIntent>()

/** M15 T2.3: a plugin market result can open the native settings confirmation prefilled. */
export { pluginInstallIntent }

export function requestPluginInstall(intent: PluginInstallIntent) {
  setPluginInstallIntent({
    spec: intent.spec,
    ...(intent.registry === undefined ? {} : { registry: intent.registry }),
  })
}

export function clearPluginInstallIntent() {
  setPluginInstallIntent(undefined)
}
