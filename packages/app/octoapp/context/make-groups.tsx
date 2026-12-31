import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  on,
  useContext,
  type Accessor,
  type ParentProps,
  type Setter,
} from "solid-js"
import { createStore, produce, reconcile, type SetStoreFunction } from "solid-js/store"
import { useParams } from "@solidjs/router"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useMakeGroups, type MakeGroup } from "@/hooks/use-make-groups"
import { useSessionGroups, getMappingStore, type SessionGroupMapping } from "@/hooks/use-session-groups"
import {
  setPendingGroup,
  consumePendingGroup,
  clearPendingGroup,
  clearStalePendingGroup,
} from "./pending-group"
export { setPendingGroup, consumePendingGroup, clearPendingGroup }

/**
 * Shared groups + session-group mapping state for the "make" namespace.
 *
 * Both the left sidebar (`GroupedSidebar` → `AgentSidebar`) and the design page
 * header kebab menu consume this single store so that optimistic updates (move /
 * remove / create group) stay in sync across the two UI surfaces.
 *
 * Provided by `MakeSidebarLayout`; only available within the make route tree.
 */
export type MakeGroupsContextValue = {
  namespace: string
  groups: MakeGroup[]
  addGroup: (name: string, studio_mode?: "conversation" | "board") => Promise<string | undefined>
  renameGroup: (id: string, name: string) => Promise<void>
  removeGroup: (id: string) => Promise<void>
  moveGroup: (sourceId: string, targetId: string, position: "before" | "after") => Promise<void>
  mapping: SessionGroupMapping
  moveSessionToGroup: (sessionId: string, groupId: string, position?: number) => Promise<void>
  removeSessionFromGroup: (sessionId: string) => Promise<void>
  clearGroup: (groupId: string) => void
  reorderGroupSessions: (groupId: string, sessionIds: string[]) => Promise<void>
  sessionIdsOfGroup: (groupId: string) => string[]
  /** Expanded-group set (shared between sidebar + header kebab so the header's
   *  "移动到分组" can expand the target group in the sidebar). Module-level
   *  singleton per namespace → survives navigation. */
  expandedGroups: Accessor<Set<string>>
  setExpandedGroups: Setter<Set<string>>
  expandGroup: (groupId: string) => void
}

const MakeGroupsContext = createContext<MakeGroupsContextValue>()

export function useMakeGroupsContext(): MakeGroupsContextValue | undefined {
  return useContext(MakeGroupsContext)
}

// Module-level singleton expanded-groups signal per namespace. Persists across
// navigation (provider unmount/remount) and is shared by the sidebar and the
// header kebab so either can expand a group the other renders.
const expandedGroupSignals = new Map<string, [Accessor<Set<string>>, Setter<Set<string>>]>()
function getExpandedGroupsSignal(namespace: string): [Accessor<Set<string>>, Setter<Set<string>>] {
  let s = expandedGroupSignals.get(namespace)
  if (!s) {
    s = createSignal<Set<string>>(new Set())
    expandedGroupSignals.set(namespace, s)
  }
  return s
}

export function MakeGroupsProvider(props: ParentProps<{ namespace?: string; dir?: () => string | undefined }>) {
  const namespace = props.namespace ?? "make"
  const projectDir = useProjectDir()
  const globalSync = useGlobalSync()

  // Mirror GroupedSidebar's resolved-dir derivation so the fetch trigger is
  // identical to what the sidebar previously used. Callers with a non-project
  // directory model (studio: config sessions dir) override it via props.dir.
  const [resolvedDir, setResolvedDir] = createSignal<string | undefined>()
  const resolveDir = props.dir ?? (() => projectDir() || undefined)

  // Register the hooks BEFORE the dir-resolving effects. The hooks create
  // `on(dir, ..., { defer: true })` effects that must track dir()=undefined
  // on their first run; if the dir effects ran first and set resolvedDir to
  // a value, the deferred callbacks would never fire (no subsequent change
  // to trigger them), and groups/mappings would never load after restart.
  const mg = useMakeGroups(() => resolvedDir(), namespace)
  const sg = useSessionGroups(() => resolvedDir(), namespace)

  createEffect(() => {
    const d = resolveDir()
    if (d) setResolvedDir(d)
  })
  createEffect(() => {
    if (!globalSync.data.ready) {
      const d = resolveDir()
      if (d) setResolvedDir(d)
    }
  })

  // Drop a stale pending-group entry when the active project directory changes
  // (e.g. switching from project A to B). The entry is bound to its origin
  // directory; once that no longer matches the current directory it must not
  // survive into the new project's session-creation flow.
  createEffect(on(resolvedDir, (dir) => {
    if (dir === undefined) return
    clearStalePendingGroup(namespace, dir)
  }, { defer: true }))

  const [expandedGroups, setExpandedGroups] = getExpandedGroupsSignal(namespace)
  const expandGroup = (groupId: string) =>
    setExpandedGroups((prev) => {
      if (prev.has(groupId)) return prev
      const next = new Set(prev)
      next.add(groupId)
      return next
    })

  const value: MakeGroupsContextValue = {
    namespace,
    groups: mg.groups,
    addGroup: mg.addGroup,
    renameGroup: mg.renameGroup,
    removeGroup: mg.removeGroup,
    moveGroup: mg.moveGroup,
    mapping: sg.mapping,
    moveSessionToGroup: sg.moveSessionToGroup,
    removeSessionFromGroup: sg.removeSessionFromGroup,
    clearGroup: sg.clearGroup,
    reorderGroupSessions: sg.reorderGroupSessions,
    sessionIdsOfGroup: sg.sessionIdsOfGroup,
    expandedGroups,
    setExpandedGroups,
    expandGroup,
  }

  return <MakeGroupsContext.Provider value={value}>{props.children}</MakeGroupsContext.Provider>
}

/**
 * Groups provider for the global sidebar API. It never opens a project
 * instance: it resolves the sidebar project from the global bootstrap index and
 * reads/writes groups through `/global/sidebar`.
 */
export function GlobalMakeGroupsProvider(props: ParentProps<{ namespace?: string; dir?: () => string | undefined }>) {
  const namespace = props.namespace ?? "make"
  const projectDir = useProjectDir()
  const globalSDK = useGlobalSDK()
  const sidebar = useGlobalSidebar()
  const params = useParams<{ id?: string }>()
  const { groups, setGroups } = getGlobalGroupStore(namespace)
  const { mapping, setMapping } = getMappingStore(namespace)
  const [expandedGroups, setExpandedGroups] = getExpandedGroupsSignal(namespace)
  const directory = () => (props.dir ?? projectDir)()
  const project = createMemo(() => sidebar.projectByPath(directory() ?? ""))
  const client = () => globalSDK.client.global.sidebar
  const scope = namespace as "make" | "insight" | "studio"

  async function loadGroups(projectId: string) {
    const result = await client().projects.groups({ projectId, scope, limit: "100" })
    if (!result.data) return
    setGroups(
      reconcile(
        result.data.items.map((group) => ({
          id: group.id,
          name: group.name,
          created_at: group.timeCreated as number,
        })),
        { key: "id" },
      ),
    )
  }

  const projectId = () => project()?.id
  let locateGeneration = 0

  createEffect(() => {
    const id = projectId()
    setGroups(reconcile([], { key: "id" }))
    setMapping(reconcile({}))
    if (id) void loadGroups(id)
  })

  createEffect(() => {
    const id = params.id
    const pid = projectId()
    const generation = ++locateGeneration
    if (!id || !pid) return
    void sidebar.locateSession(id, scope).then((result) => {
      if (generation !== locateGeneration || params.id !== id) return
      if (result?.session.groupId) {
        setMapping(id, { groupId: result.session.groupId, position: 0 })
        return
      }
      setMapping(produce((draft) => { delete draft[id] }))
    })
  })

  const groupProjectId = () => {
    const id = projectId()
    if (!id) throw new Error("No sidebar project is selected")
    return id
  }

  const addGroup = async (name: string) => {
    const id = groupProjectId()
    const created = await sidebar.createGroup(id, scope, name)
    await loadGroups(id)
    return created.id
  }

  const renameGroup = async (groupId: string, name: string) => {
    const id = groupProjectId()
    await sidebar.renameGroup(id, groupId, scope, name)
    await loadGroups(id)
  }

  const removeGroup = async (groupId: string) => {
    const id = groupProjectId()
    await sidebar.dissolveGroup(id, groupId, scope)
    setMapping(produce((draft) => {
      for (const [sessionId, value] of Object.entries(draft)) {
        if (value.groupId === groupId) delete draft[sessionId]
      }
    }))
    await loadGroups(id)
  }

  const moveGroup = async (sourceId: string, targetId: string, position: "before" | "after") => {
    const id = groupProjectId()
    const current = groups.map((group) => group.id)
    const sourceIndex = current.indexOf(sourceId)
    const targetIndex = current.indexOf(targetId)
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return
    const next = [...current]
    next.splice(sourceIndex, 1)
    const insert = targetIndex - (sourceIndex < targetIndex ? 1 : 0) + (position === "after" ? 1 : 0)
    next.splice(insert, 0, sourceId)
    await sidebar.reorderGroups(id, scope, next)
    await loadGroups(id)
  }

  const moveSessionToGroup = async (sessionId: string, groupId: string, position?: number) => {
    const id = groupProjectId()
    await sidebar.moveSessionToGroup(id, scope, sessionId, groupId)
    setMapping(sessionId, { groupId, position: position ?? 0 })
    await loadGroups(id)
  }

  const removeSessionFromGroup = async (sessionId: string) => {
    const id = groupProjectId()
    await sidebar.moveSessionToGroup(id, scope, sessionId, null)
    setMapping(produce((draft) => { delete draft[sessionId] }))
    await loadGroups(id)
  }

  const clearGroup = (groupId: string) => {
    setMapping(produce((draft) => {
      for (const [sessionId, value] of Object.entries(draft)) {
        if (value.groupId === groupId) delete draft[sessionId]
      }
    }))
  }

  const reorderGroupSessions = async (groupId: string, sessionIds: string[]) => {
    const id = groupProjectId()
    await sidebar.reorderGroupSessions(id, scope, groupId, sessionIds)
    setMapping(produce((draft) => {
      for (const [index, sessionId] of sessionIds.entries()) {
        if (draft[sessionId]) draft[sessionId] = { groupId, position: index }
      }
    }))
  }

  const sessionIdsOfGroup = (groupId: string) =>
    Object.entries(mapping)
      .filter(([, value]) => value.groupId === groupId)
      .map(([sessionId]) => sessionId)

  const expandGroup = (groupId: string) =>
    setExpandedGroups((prev) => {
      if (prev.has(groupId)) return prev
      const next = new Set(prev)
      next.add(groupId)
      return next
    })

  const value: MakeGroupsContextValue = {
    namespace,
    groups,
    addGroup,
    renameGroup,
    removeGroup,
    moveGroup,
    mapping,
    moveSessionToGroup,
    removeSessionFromGroup,
    clearGroup,
    reorderGroupSessions,
    sessionIdsOfGroup,
    expandedGroups,
    setExpandedGroups,
    expandGroup,
  }

  return <MakeGroupsContext.Provider value={value}>{props.children}</MakeGroupsContext.Provider>
}

const globalGroupStores = new Map<string, { groups: MakeGroup[]; setGroups: SetStoreFunction<MakeGroup[]> }>()
function getGlobalGroupStore(namespace: string) {
  let store = globalGroupStores.get(namespace)
  if (!store) {
    const [groups, setGroups] = createStore<MakeGroup[]>([])
    store = { groups, setGroups }
    globalGroupStores.set(namespace, store)
  }
  return store
}
