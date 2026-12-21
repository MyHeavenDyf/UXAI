import { createSimpleContext } from "@opencode-ai/ui/context"
import { createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { persisted } from "@/utils/persist"
import { useGlobalSDK } from "./global-sdk"
import { createGlobalSidebarStore } from "./global-sidebar-store"
import { importLegacyDrafts } from "./legacy-drafts"

export { createGlobalSidebarStore } from "./global-sidebar-store"

export const { use: useGlobalSidebar, provider: GlobalSidebarProvider } = createSimpleContext({
  name: "GlobalSidebar",
  gate: false,
  init: () => {
    const globalSDK = useGlobalSDK()
    const store = createGlobalSidebarStore(globalSDK)
    const [view, setView] = createStore<{ expandedProjects: string[]; expandedGroups: string[]; recentProjects: string[] }>({
      expandedProjects: [],
      expandedGroups: [],
      recentProjects: [],
    })
    const [, , , viewReady] = persisted("octo.sidebar.view", [view, setView])
    const [viewRevision, setViewRevision] = createSignal(0)
    const expandedProject = (id: string) => view.expandedProjects.includes(id)
    const setProjectExpanded = (id: string, open: boolean) => {
      const ids = view.expandedProjects
      if (open) {
        if (ids.includes(id)) return
        setView("expandedProjects", [...ids, id])
      } else {
        if (!ids.includes(id)) return
        setView("expandedProjects", ids.filter((item) => item !== id))
      }
      setViewRevision((value) => value + 1)
    }
    const collapseAllProjects = () => {
      if (view.expandedProjects.length === 0) return
      setView("expandedProjects", [])
      setViewRevision((value) => value + 1)
    }
    const expandedGroup = (id: string) => view.expandedGroups.includes(id)
    const setGroupExpanded = (id: string, open: boolean) => {
      const ids = view.expandedGroups
      if (open) {
        if (ids.includes(id)) return
        setView("expandedGroups", [...ids, id])
      } else {
        if (!ids.includes(id)) return
        setView("expandedGroups", ids.filter((item) => item !== id))
      }
      setViewRevision((value) => value + 1)
    }
    const recentProjects = () => view.recentProjects
    createEffect(() => store.setActiveProjects(view.expandedProjects))
    createEffect(() => store.setActiveGroups(view.expandedGroups))
    const markProjectRecent = (id: string) => {
      setView("recentProjects", (ids) => [id, ...ids.filter((item) => item !== id)].slice(0, 8))
    }
    const unsub = globalSDK.event.listen((event) => {
      store.handleEvent(event.details)
    })
    onCleanup(unsub)
    onMount(() => {
      void store.refreshBootstrap().then(() => store.refreshActivity())
      const focus = () => void store.refreshActivity()
      const online = () => void store.reconcile()
      window.addEventListener("focus", focus)
      window.addEventListener("online", online)
      onCleanup(() => {
        window.removeEventListener("focus", focus)
        window.removeEventListener("online", online)
      })
    })
    const legacyImported = new Set<"make" | "insight">()
    createEffect(() => {
      for (const scope of ["make", "insight"] as const) {
        if (!store.ready() || !store.enabled(scope)) {
          legacyImported.delete(scope)
          continue
        }
        if (legacyImported.has(scope)) continue
        legacyImported.add(scope)
        void importLegacyDrafts(store, scope)
      }
    })
    return {
      ...store,
      expandedProject,
      setProjectExpanded,
      collapseAllProjects,
      expandedGroup,
      setGroupExpanded,
      recentProjects,
      markProjectRecent,
      viewRevision,
      viewReady,
    }
  },
})

export type { SidebarGroup, SidebarSession } from "@opencode-ai/sdk/v2/client"
