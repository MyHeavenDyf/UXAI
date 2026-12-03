// jk-j60099994-replace-with-60062650-octoapp-pages-design-system-1-start
// alpha 扩展：设计系统列表 + 详情（详情即转化 Skill 生成的设计系统网站，由主进程本机服务提供，编辑 / 关联 / 发布都在网站内完成）
import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { requestAdminSession } from "../make/utils/ds-admin"

/** 与 desktop/src/preload/types.ts 的 DsmItem 一致 */
type DsmItem = {
  id: string
  name: string
  author: string
  description?: string
  cover: string
  coverUrl?: string
  managed: boolean
  usage?: number
  isDefault?: boolean
  version?: number | string
  dirty?: boolean
  linked?: number
  siteUrl?: string
  canManage?: boolean
  /** 连后台模式：作者 = 这个设计系统的管理员（后台从权限平台查的名字和头像） */
  authors?: { employeeId: string; name: string; avatar?: string }[]
}

/** 版本号按 1.0、1.1、1.2 显示：末位是 0 时省略 */
const shortVersion = (v: number | string) => String(v).replace(/^(\d+\.\d+)\.0$/, "$1")

type DsmApi = { dsmList?: () => Promise<DsmItem[]> }
const desktop = () => (window as unknown as { api?: DsmApi }).api

const BulbIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
    <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3Z" />
    <path d="M12 1v0M4.2 4.2l.7.7M1 12h1M22 12h1M19.1 4.9l.7-.7" />
  </svg>
)
const SearchIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
)

function Card(props: { item: DsmItem; onOpen: (item: DsmItem) => void }): JSX.Element {
  const status = () =>
    !props.item.managed ? undefined : props.item.dirty ? "有未发布的修改" : props.item.version ? `V${shortVersion(props.item.version)}` : "尚未发布"
  return (
    <button
      type="button"
      class="group flex flex-col text-left min-w-0 cursor-pointer"
      onClick={() => props.onOpen(props.item)}
      title={props.item.description ? `${props.item.name}：${props.item.description}` : props.item.name}
    >
      <div class="relative w-full overflow-hidden rounded-2xl" style={{ "aspect-ratio": "433 / 266", background: "#eef3ff" }}>
        <img
          src={props.item.coverUrl ?? `/design-system/${props.item.cover}`}
          alt=""
          class="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
        <Show when={props.item.isDefault}>
          <span class="absolute left-3 top-3 rounded-md px-2 py-0.5 text-[13px] font-medium text-white" style={{ background: "#0A59F7" }}>
            默认
          </span>
        </Show>
        <Show when={status()}>
          <span
            class="absolute right-3 top-3 rounded-full px-2.5 py-0.5 text-[12px]"
            style={{ background: props.item.dirty ? "#FFF4E5" : "rgba(255,255,255,.9)", color: props.item.dirty ? "#B9660B" : "#4B5563" }}
          >
            {status()}
          </span>
        </Show>
      </div>
      <div class="mt-4 truncate text-[16px] font-medium leading-6" style={{ color: "var(--octo-text-primary, #191919)" }}>
        {props.item.name}
      </div>
      <div class="mt-2 flex items-center gap-2 text-[14px] leading-5" style={{ color: "var(--octo-text-secondary, #666)" }}>
        <img src={props.item.authors?.[0]?.avatar || "/design-system/avatar-author.png"} alt="" class="h-4 w-4 rounded-full object-cover" />
        <span class="truncate" title={props.item.authors?.map((a) => a.name).join("、")}>
          {props.item.authors?.length
            ? `${props.item.authors[0].name}${props.item.authors.length > 1 ? ` 等 ${props.item.authors.length} 人` : ""}`
            : props.item.author || "—"}
        </span>
        <span class="ml-auto flex items-center gap-1">
          <Show when={props.item.managed} fallback={<><BulbIcon />{props.item.usage ?? 0}</>}>
            <span>已关联 {props.item.linked ?? 0}</span>
          </Show>
        </span>
      </div>
    </button>
  )
}

export default function DesignSystemPage(): JSX.Element {
  const [items, { refetch }] = createResource(async () => (await desktop()?.dsmList?.()) ?? null)
  const [query, setQuery] = createSignal("")
  const [open, setOpen] = createSignal<DsmItem>()
  const [notice, setNotice] = createSignal("")
  const shown = createMemo(() => {
    const q = query().trim().toLowerCase()
    return (items() ?? []).filter((item) => !q || `${item.name} ${item.author}`.toLowerCase().includes(q))
  })
  const navigate = useNavigate()
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; id?: string; name?: string }
    // W9：网站里点「用 Agent 编辑」→ 打开这个设计系统的管理会话（只有管理员；网站对非管理员不显示这个按钮）
    if (data?.type === "dsm:agent-edit" && data.id) {
      if (!open()?.canManage) return
      requestAdminSession(data.id, data.name ?? data.id)
      navigate("/make")
      return
    }
    if (data?.type !== "dsm:back") return
    setOpen(undefined)
    void refetch()
  }
  onMount(() => window.addEventListener("message", onMessage))
  onCleanup(() => window.removeEventListener("message", onMessage))
  let timer: ReturnType<typeof setTimeout> | undefined
  const openItem = (item: DsmItem) => {
    if (item.managed && item.siteUrl) return setOpen(item)
    setNotice(`「${item.name}」不是由规范转化 Skill 生成的设计系统，暂不支持在这里查看和管理。`)
    clearTimeout(timer)
    timer = setTimeout(() => setNotice(""), 3200)
  }

  return (
    <Show
      when={!open()}
      fallback={<iframe src={open()!.siteUrl} title={open()!.name} class="h-full w-full border-0" style={{ background: "#fff" }} />}
    >
      <div class="relative h-full w-full overflow-y-auto" style={{ background: "var(--octo-surface-page, #ffffff)" }}>
        <div class="mx-auto w-full max-w-[1680px] px-[85px] pb-16 pt-[48px]">
          <div class="flex items-end justify-between gap-6">
            <div class="min-w-0">
              <h1 class="text-[30px] font-bold leading-[40px]" style={{ color: "var(--octo-text-primary, #191919)" }}>
                设计系统
              </h1>
              <p class="mt-2 text-[14px] leading-[22px]" style={{ color: "var(--octo-text-secondary, #666)" }}>
                帮助你规范 Octo Design 在生成界面时所使用的风格、组件与布局
              </p>
            </div>
            <label
              class="flex h-[40px] w-[184px] shrink-0 items-center gap-2 rounded-full px-4"
              style={{ background: "rgba(0,0,0,0.04)", color: "var(--octo-text-tertiary, #999)" }}
            >
              <SearchIcon />
              <input
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
                placeholder="搜索设计系统"
                aria-label="搜索设计系统"
                class="min-w-0 flex-1 bg-transparent text-[14px] outline-none"
                style={{ color: "var(--octo-text-primary, #191919)" }}
              />
            </label>
          </div>

          <Show when={items() !== null} fallback={<p class="mt-16 text-sm" style={{ color: "var(--octo-text-secondary)" }}>设计系统管理需要在 Octo 桌面端使用。</p>}>
            <Show
              when={!items.loading}
              fallback={
                <div class="mt-8 grid gap-x-5 gap-y-8" style={{ "grid-template-columns": "repeat(auto-fill, minmax(216px, 1fr))" }}>
                  <For each={[0, 1, 2]}>{() => <div class="rounded-2xl animate-pulse" style={{ "aspect-ratio": "433 / 266", background: "rgba(0,0,0,0.06)" }} />}</For>
                </div>
              }
            >
              <Show when={!items.error} fallback={<p class="mt-16 text-sm" style={{ color: "#D33E36" }}>读取设计系统失败：{String(items.error?.message ?? items.error)}</p>}>
                <Show when={shown().length} fallback={<p class="mt-16 text-sm" style={{ color: "var(--octo-text-secondary)" }}>{query() ? "没有匹配的设计系统" : "暂无数据"}</p>}>
                  <div class="mt-8 grid gap-x-5 gap-y-8" style={{ "grid-template-columns": "repeat(auto-fill, minmax(216px, 1fr))" }}>
                    <For each={shown()}>{(item) => <Card item={item} onOpen={openItem} />}</For>
                  </div>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
        <Show when={notice()}>
          <div class="fixed left-1/2 top-6 z-50 -translate-x-1/2 rounded-lg px-4 py-2 text-[13px] text-white shadow-lg" style={{ background: "#1F2329" }}>
            {notice()}
          </div>
        </Show>
      </div>
    </Show>
  )
}
// jk-j60099994-replace-with-60062650-octoapp-pages-design-system-1-end
