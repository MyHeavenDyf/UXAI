import type {
  GlobalSidebarProjectsSummaryResponse,
  SidebarGroup,
  SidebarProject,
  SidebarSession,
} from "@opencode-ai/sdk/v2/client"
import { For, Show, createSignal } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { SidebarShell } from "@/components/sidebar-shell"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useLayout } from "@/context/layout"

const NAV_ROUTES: Record<string, string> = {
  skill_market: "/skills",
  knowledge_base: "/assets",
  design_system: "/design-system",
  best_practice: "/best-practices",
  schedule: "/schedule",
}

function projectName(project: SidebarProject, fallback = "默认工作区") {
  if (project.kind === "default") return project.displayName ?? fallback
  return project.displayName ?? project.path.split(/[\\/]/).filter(Boolean).at(-1) ?? project.id
}

function SectionLabel(props: { children: string; total?: number }) {
  return (
    <div class="flex items-center gap-1 px-3 pt-2 pb-1 text-[11px] leading-4" style={{ color: "#999" }}>
      <span>{props.children}</span>
      <Show when={props.total !== undefined}>
        <span>{props.total}</span>
      </Show>
    </div>
  )
}

function SessionRow(props: { session: SidebarSession }) {
  const navigate = useNavigate()
  const location = useLocation()
  const active = () => location.pathname === `/make/${props.session.id}`
  return (
    <button
      type="button"
      class="flex h-[30px] w-full items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5 transition-colors hover:bg-black/5"
      classList={{ "bg-[rgba(10,89,247,0.08)]": active() }}
      style={{ color: active() ? "#0A59F7" : "rgba(0,0,0,0.9)" }}
      title={props.session.title || "未命名会话"}
      onClick={() => navigate(`/make/${props.session.id}`)}
    >
      <Show when={props.session.pinned}>
        <span class="shrink-0 text-[10px]" style={{ color: "#F5A623" }}>★</span>
      </Show>
      <span class="min-w-0 flex-1 truncate">{props.session.title || "未命名会话"}</span>
      <Show when={props.session.scheduled}>
        <span class="shrink-0 text-[10px]" style={{ color: "#999" }}>◷</span>
      </Show>
    </button>
  )
}

function GroupBlock(props: { group: SidebarGroup }) {
  const sidebar = useGlobalSidebar()
  const [open, setOpen] = createSignal(false)
  const entry = () => sidebar.groupSessions(props.group.id, "make")
  const toggle = () => {
    const next = !open()
    setOpen(next)
    if (next) void sidebar.loadGroupSessions(props.group.id, "make")
  }
  return (
    <div class="flex flex-col">
      <button
        type="button"
        class="flex h-[32px] w-full items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5 transition-colors hover:bg-black/5"
        style={{ color: "rgba(0,0,0,0.9)" }}
        onClick={toggle}
      >
        <span class="shrink-0 text-[10px]" style={{ color: "#777" }}>{open() ? "▾" : "▸"}</span>
        <span class="min-w-0 flex-1 truncate">{props.group.name}</span>
        <span class="shrink-0 text-[11px]" style={{ color: "#999" }}>{Number(props.group.sessionCount)}</span>
      </button>
      <Show when={open()}>
        <div class="flex flex-col pl-4">
          <Show when={entry()?.loading}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <Show when={entry()?.error}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>{entry()!.error}</div>
          </Show>
          <For each={entry()?.data?.items ?? []}>{(session) => <SessionRow session={session} />}</For>
          <Show when={entry()?.data?.nextCursor}>
            <button
              type="button"
              class="px-3 py-1 text-left text-[11px] hover:underline"
              style={{ color: "#0A59F7" }}
              disabled={entry()?.loadingMore}
              onClick={() => void sidebar.loadMoreGroupSessions(props.group.id, "make")}
            >
              {entry()?.loadingMore ? "加载中…" : "显示更多"}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function PageSection(props: {
  section: "pinned" | "scheduled" | "recent"
  label: string
  summary: GlobalSidebarProjectsSummaryResponse
  total: number
}) {
  const sidebar = useGlobalSidebar()
  const page = () => props.summary[props.section]
  return (
    <Show when={page().items.length > 0}>
      <SectionLabel total={Number(page().total)}>{props.label}</SectionLabel>
      <For each={page().items}>{(session) => <SessionRow session={session} />}</For>
      <Show when={page().nextCursor}>
        <button
          type="button"
          class="px-3 py-1 text-left text-[11px] hover:underline"
          style={{ color: "#0A59F7" }}
          disabled={sidebar.summary(props.summary.project.id, "make")?.loadingMore}
          onClick={() => void sidebar.loadMoreSessions(props.summary.project.id, "make", props.section)}
        >
          {sidebar.summary(props.summary.project.id, "make")?.loadingMore ? "加载中…" : `显示更多（共 ${props.total} 条）`}
        </button>
      </Show>
    </Show>
  )
}

function GroupSection(props: { summary: GlobalSidebarProjectsSummaryResponse }) {
  const sidebar = useGlobalSidebar()
  const summary = () => props.summary
  return (
    <Show when={Number(summary().groupCount) > 0}>
      <SectionLabel total={Number(summary().groupCount)}>分组</SectionLabel>
      <For each={summary().groups.items}>{(group) => <GroupBlock group={group} />}</For>
      <Show when={summary().groups.nextCursor}>
        <button
          type="button"
          class="px-3 py-1 text-left text-[11px] hover:underline"
          style={{ color: "#0A59F7" }}
          disabled={sidebar.summary(summary().project.id, "make")?.loadingMore}
          onClick={() => void sidebar.loadMoreGroups(summary().project.id, "make")}
        >
          {sidebar.summary(summary().project.id, "make")?.loadingMore
            ? "加载中…"
            : `显示更多分组（共 ${Number(summary().groups.total)} 个）`}
        </button>
      </Show>
    </Show>
  )
}

function ProjectBlock(props: { project: SidebarProject }) {
  const sidebar = useGlobalSidebar()
  const [open, setOpen] = createSignal(false)
  const entry = () => sidebar.summary(props.project.id, "make")
  const toggle = () => {
    const next = !open()
    setOpen(next)
    if (next) void sidebar.loadSummary(props.project.id, "make")
  }
  return (
    <div class="flex flex-col" data-sidebar-project={props.project.id}>
      <button
        type="button"
        class="flex h-[34px] w-full items-center gap-2 rounded-[8px] px-2 text-left text-[12px] leading-5 transition-colors hover:bg-black/5"
        style={{ color: "rgba(0,0,0,0.9)" }}
        title={props.project.path}
        onClick={toggle}
      >
        <span class="shrink-0 text-[10px]" style={{ color: "#777" }}>{open() ? "▾" : "▸"}</span>
        <span class="min-w-0 flex-1 truncate font-medium">{projectName(props.project)}</span>
        <Show when={props.project.pinned}>
          <span class="shrink-0 text-[10px]" style={{ color: "#F5A623" }}>★</span>
        </Show>
        <Show when={props.project.hiddenAt}>
          <span class="shrink-0 text-[10px]" style={{ color: "#999" }}>已隐藏</span>
        </Show>
      </button>
      <Show when={open()}>
        <div class="flex flex-col pl-3">
          <Show when={entry()?.loading && !entry()?.data}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <Show when={entry()?.error}>
            <div class="flex items-center gap-2 px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>
              <span class="min-w-0 flex-1 truncate">{entry()!.error}</span>
              <button
                type="button"
                class="shrink-0 hover:underline"
                style={{ color: "#0A59F7" }}
                onClick={() => void sidebar.loadSummary(props.project.id, "make", true)}
              >
                重试
              </button>
            </div>
          </Show>
          <Show when={entry()?.data}>
            {(data) => (
              <ProjectContent summary={data()} />
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}

function ProjectContent(props: { summary: GlobalSidebarProjectsSummaryResponse }) {
  return (
    <div class="flex flex-col">
      <GroupSection summary={props.summary} />
      <PageSection section="pinned" label="置顶" summary={props.summary} total={Number(props.summary.pinned.total)} />
      <PageSection
        section="scheduled"
        label="定时任务"
        summary={props.summary}
        total={Number(props.summary.scheduled.total)}
      />
      <PageSection section="recent" label="最近" summary={props.summary} total={Number(props.summary.recent.total)} />
      <Show when={props.summary.recent.items.length === 0 && props.summary.pinned.items.length === 0}>
        <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>暂无会话</div>
      </Show>
      <Show when={Number(props.summary.draftCount) > 0}>
        <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>草稿 {Number(props.summary.draftCount)}</div>
      </Show>
      <Show when={Number(props.summary.activity.running) > 0 || Number(props.summary.activity.pending) > 0}>
        <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>
          活动：运行 {Number(props.summary.activity.running)} / 待确认 {Number(props.summary.activity.pending)}
        </div>
      </Show>
    </div>
  )
}

export function MakeSidebarV2() {
  const sidebar = useGlobalSidebar()
  const navigate = useNavigate()
  const location = useLocation()
  const layout = useLayout()
  const [collapsed, setCollapsed] = createSignal(false)
  const boot = () => sidebar.bootstrap()
  const projects = () => {
    const current = boot()
    return current ? [current.defaultProject, ...current.projects] : []
  }
  const activeNav = () => {
    if (location.pathname === "/skills") return "skill_market"
    if (location.pathname === "/assets") return "knowledge_base"
    if (location.pathname === "/design-system") return "design_system"
    if (location.pathname === "/best-practices") return "best_practice"
    if (location.pathname === "/schedule") return "schedule"
    return null
  }
  const newSession = () => {
    layout.lastSessionPerTab.setNewConversation("make", true)
    navigate("/make")
  }
  return (
    <SidebarShell
      showProjectInfo={false}
      showMemoryEntry
      newButtonText="新建对话"
      onNewClick={newSession}
      sectionTitle="项目"
      collapsed={collapsed()}
      onToggleCollapse={() => setCollapsed((value) => !value)}
      inlineBeforeSection
      activeNav={activeNav()}
      onNavigation={(target) => {
        const route = NAV_ROUTES[target]
        if (route) navigate(route)
      }}
      onNavClick={(key) => {
        const route = NAV_ROUTES[key]
        if (route) navigate(route)
      }}
    >
      <div class="flex flex-col gap-1 px-1 pb-3">
        <Show when={sidebar.ready()} fallback={<div class="px-3 py-2 text-[12px]" style={{ color: "#999" }}>加载中…</div>}>
          <Show
            when={sidebar.error()}
            fallback={
              <>
                <Show when={boot() && boot()!.migration.state !== "done"}>
                  <div class="mx-2 mb-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
                    {boot()!.migration.state === "failed" ? "项目索引更新失败，请稍后重试。" : "正在准备项目索引…"}
                  </div>
                </Show>
                <Show when={boot() && Number(boot()!.conflicts.count) > 0}>
                  <div class="mx-2 mb-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
                    发现 {Number(boot()!.conflicts.count)} 组同路径项目，暂未自动合并。
                  </div>
                </Show>
                <For each={projects()}>
                  {(project) => <ProjectBlock project={project} />}
                </For>
                <Show when={projects().length === 0 && boot()?.migration.state === "done"}>
                  <div class="px-3 py-2 text-[12px]" style={{ color: "#999" }}>暂无项目</div>
                </Show>
              </>
            }
          >
            <div class="px-3 py-2 text-[12px]" style={{ color: "#C7254E" }}>
              {sidebar.error()}
              <button
                type="button"
                class="ml-2 hover:underline"
                style={{ color: "#0A59F7" }}
                onClick={() => void sidebar.refreshBootstrap()}
              >
                重试
              </button>
            </div>
          </Show>
        </Show>
      </div>
    </SidebarShell>
  )
}
