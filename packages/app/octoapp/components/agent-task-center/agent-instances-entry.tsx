import { Show, createMemo, createResource, createSignal } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Popover } from "@opencode-ai/ui/popover"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import type { RuntimeAgentInstances } from "@/utils/runtime-composition"
import { AgentTopology, optionalRuntimeComposition } from "./agent-topology"

export type AgentInstancesEntryViewProps = {
  instances?: RuntimeAgentInstances
  sessionID?: string
  count: number
  label: string
  title: string
  t?: (key: string, params?: Record<string, string | number>) => string
  sessionTitle?: (sessionID: string) => string | undefined
  onOpenSession?: (sessionID: string) => void
}

/**
 * The pure titlebar entry. The surrounding component owns the session and
 * runtime hooks; this view renders the trigger and the instance panel. It is
 * exported so the standalone AT-07 entry can be mounted without a live server.
 */
export function AgentInstancesEntryView(props: AgentInstancesEntryViewProps) {
  const [shown, setShown] = createSignal(false)
  return (
    <Show when={props.count > 0}>
      <Popover
        open={shown()}
        onOpenChange={setShown}
        triggerAs="button"
        triggerProps={{
          type: "button",
          "aria-label": props.title,
          class:
            "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
          style: { height: "32px", padding: "0 8px", cursor: "pointer", "font-size": "12px", gap: "4px" },
        }}
        trigger={
          <span data-agent-instances-entry style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
            <span>{props.label}</span>
            <span style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{props.count}</span>
          </span>
        }
        class="[&_[data-slot=popover-body]]:p-0 w-[320px] max-w-[calc(100vw-40px)] rounded-xl"
        gutter={4}
        placement="bottom-end"
      >
        <div
          data-agent-instances-panel
          style={{
            background: "#fff",
            "border-radius": "12px",
            "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
            padding: "8px 10px",
          }}
        >
          <AgentTopology
            sessionID={props.sessionID}
            instances={props.instances}
            t={props.t}
            sessionTitle={props.sessionTitle}
            onOpenSession={props.onOpenSession}
          />
        </div>
      </Popover>
    </Show>
  )
}

/**
 * AT-07 standalone entry: the task Dock only opens the topology when a product
 * plan has a delegated step. A real subagent family can exist without a plan,
 * so the titlebar exposes the same instance tree independently of the Dock.
 * It is hidden when the runtime has no agent instances for the session.
 */
export function AgentInstancesEntry(props: { sessionID?: string; instances?: RuntimeAgentInstances } = {}) {
  const params = useParams()
  const navigate = useNavigate()
  const language = useLanguage()
  const sync = useSync()
  const composition = props.instances === undefined ? optionalRuntimeComposition() : undefined
  const sessionID = () => {
    if (props.sessionID !== undefined) return props.sessionID
    const id = params.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  }
  const [instances] = createResource(
    () => (props.instances === undefined && composition !== undefined ? sessionID() : undefined),
    async (id) => {
      if (composition === undefined) return undefined
      return composition.agentInstances(id).catch(() => undefined)
    },
  )
  const runtime = () => props.instances ?? instances()
  const count = createMemo(() => runtime()?.instances.length ?? 0)
  const sessionTitle = (id: string) => {
    const info = sync.session.get(id)
    return info ? (info.title ?? id) : undefined
  }
  return (
    <AgentInstancesEntryView
      instances={runtime()}
      sessionID={sessionID()}
      count={count()}
      label={language.t("task.topology.entry")}
      title={language.t("task.topology.title")}
      t={language.t}
      sessionTitle={sessionTitle}
      onOpenSession={(id) => navigate(`/make/${id}`)}
    />
  )
}
