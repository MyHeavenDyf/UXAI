import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { useNavigate } from "@solidjs/router"
import type { SidebarSession } from "@opencode-ai/sdk/v2/client"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { showOctoToast } from "./components/octo-toast"

export function DialogArchivedSessions(props: {
  projectId: string
  projectName: string
  scope?: "make" | "insight"
  routeBase?: string
}) {
  const scope = () => props.scope ?? "make"
  const routeBase = () => props.routeBase ?? "/make"
  const dialog = useDialog()
  const navigate = useNavigate()
  const sidebar = useGlobalSidebar()
  const [items, setItems] = createSignal<SidebarSession[]>([])
  const [cursor, setCursor] = createSignal<string>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [query, setQuery] = createSignal("")

  let generation = 0
  let queryTimer: ReturnType<typeof setTimeout> | undefined
  const load = async (next?: string) => {
    const current = ++generation
    setLoading(true)
    setError(undefined)
    try {
      const page = await sidebar.archivedSessions({
        scope: scope(),
        projectId: props.projectId,
        q: query().trim() || undefined,
        cursor: next,
        limit: 20,
      })
      if (current !== generation) return
      setItems((items) => (next ? [...items, ...page.items] : page.items))
      setCursor(page.nextCursor)
    } catch (err) {
      if (current === generation) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (current === generation) setLoading(false)
    }
  }

  createEffect(
    on(
      query,
      () => {
        if (queryTimer) clearTimeout(queryTimer)
        queryTimer = setTimeout(() => {
          queryTimer = undefined
          void load()
        }, 150)
      },
      { defer: true },
    ),
  )
  onCleanup(() => {
    if (queryTimer) clearTimeout(queryTimer)
  })

  const visible = () => {
    const value = query().trim().toLowerCase()
    if (!value) return items()
    return items().filter((item) => (item.title || "未命名会话").toLowerCase().includes(value))
  }

  const open = (session: SidebarSession) => {
    navigate(`${routeBase()}/${session.id}`)
    dialog.close()
  }

  const remove = async (session: SidebarSession) => {
    if (!window.confirm(`恢复会话“${session.title || "未命名会话"}”？`)) return
    try {
      await sidebar.updateSession(session.id, {
        scope: scope(),
        projectId: props.projectId,
        archived: false,
      })
      setItems((current) => current.filter((item) => item.id !== session.id))
    } catch (err) {
      showOctoToast({
        title: "恢复会话失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    }
  }

  onMount(() => void load())

  return (
    <Dialog title={`已归档会话 · ${props.projectName}`} fit class="archived-sessions-dialog">
      <div class="flex flex-col gap-2">
        <input
          aria-label="搜索已归档会话"
          placeholder="搜索已归档会话"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          class="h-[32px] rounded-[8px] border border-black/10 px-2 text-[12px] outline-none"
        />
        <Show when={error()}>
          <div class="px-1 py-2 text-[11px]" style={{ color: "#C7254E" }}>
            {error()}
          </div>
        </Show>
        <Show when={visible().length > 0} fallback={<div class="px-1 py-4 text-[12px]" style={{ color: "#999" }}>暂无已归档会话</div>}>
          <For each={visible()}>
            {(session) => (
              <div class="flex items-center gap-2 rounded-[8px] border border-black/10 px-2 py-2" data-archived-session={session.id}>
                <div class="min-w-0 flex-1">
                  <div class="truncate text-[12px]" style={{ color: "rgba(0,0,0,0.9)" }}>
                    {session.title || "未命名会话"}
                  </div>
                  <div class="truncate text-[10px]" style={{ color: "#999" }}>
                    {session.directory}
                  </div>
                </div>
                <button
                  type="button"
                  class="shrink-0 rounded-[6px] px-2 py-1 text-[11px] hover:bg-black/5"
                  style={{ color: "#0A59F7" }}
                  onClick={() => open(session)}
                >
                  打开
                </button>
                <button
                  type="button"
                  class="shrink-0 rounded-[6px] px-2 py-1 text-[11px] hover:bg-black/5"
                  style={{ color: "#0A59F7" }}
                  onClick={() => void remove(session)}
                >
                  恢复
                </button>
              </div>
            )}
          </For>
        </Show>
        <Show when={cursor()}>
          <button
            type="button"
            class="self-start rounded-[6px] px-2 py-1 text-[11px] hover:underline"
            style={{ color: "#0A59F7" }}
            disabled={loading()}
            onClick={() => void load(cursor())}
          >
            {loading() ? "加载中…" : "显示更多"}
          </button>
        </Show>
        <Show when={loading() && items().length === 0}>
          <div class="px-1 py-4 text-[12px]" style={{ color: "#999" }}>加载中…</div>
        </Show>
      </div>
    </Dialog>
  )
}
