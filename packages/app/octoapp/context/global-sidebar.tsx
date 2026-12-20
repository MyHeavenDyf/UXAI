import { createSimpleContext } from "@opencode-ai/ui/context"
import { createEffect, onCleanup, onMount } from "solid-js"
import { useGlobalSDK } from "./global-sdk"
import { createGlobalSidebarStore } from "./global-sidebar-store"
import { importLegacyMakeDrafts } from "./legacy-drafts"

export { createGlobalSidebarStore } from "./global-sidebar-store"

export const { use: useGlobalSidebar, provider: GlobalSidebarProvider } = createSimpleContext({
  name: "GlobalSidebar",
  gate: false,
  init: () => {
    const globalSDK = useGlobalSDK()
    const store = createGlobalSidebarStore(globalSDK)
    const unsub = globalSDK.event.listen((event) => {
      if (event.name !== "global") return
      store.handleEvent(event.details)
    })
    onCleanup(unsub)
    onMount(() => {
      void store.refreshBootstrap()
    })
    let legacyImported = false
    createEffect(() => {
      if (!store.ready() || !store.enabled("make")) {
        legacyImported = false
        return
      }
      if (legacyImported) return
      legacyImported = true
      void importLegacyMakeDrafts(store)
    })
    return store
  },
})

export type { SidebarGroup, SidebarSession } from "@opencode-ai/sdk/v2/client"
