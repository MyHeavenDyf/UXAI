import { Show, createMemo, createResource, createSignal } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Popover } from "@opencode-ai/ui/popover"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { AgentTopology, optionalRuntimeComposition } from "./agent-topology"

/**
 * AT-07 standalone entry: the task Dock only opens the topology when a product
 * plan has a delegated step. A real subagent family can exist without a plan,
 * so the titlebar exposes the same instance tree independently of the Dock.
 * It is hidden when the runtime has no agent instances for the session.
 */
export function AgentInstancesEntry(props: { sessionID?: string } = {}) {
  const params = useParams()
  const navigate = useNavigate()
  const language = useLanguage()
  const sync = useSync()
  const composition = optionalRuntimeComposition()
  const [shown, setShown] = createSignal(false)
  const sessionID = () => {
    if (props.sessionID !== undefined) return props.sessionID
    const id = params.id
    return typeof id === "string" && id.length > 0 ? id : undefined
  }
  const [instances] = createResource(
    () => (composition !== undefined ? sessionID() : undefined),
    async (id) => {
      if (composition === undefined) return undefined
      return composition.agentInstances(id).catch(() => undefined)
    },
  )
  const count = createMemo(() => instances()?.instances.length ?? 0)
  const sessionTitle = (id: string) => {
    const info = sync.session.get(id)
    return info ? (info.title ?? id) : undefined
  }
  return (
    <Show when={count() > 0}>
      <Popover
        open={shown()}
        onOpenChange={setShown}
        triggerAs="button"
        triggerProps={{
          type: "button",
          "aria-label": language.t("task.topology.title"),
          class:
            "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
          style: { height: "32px", padding: "0 8px", cursor: "pointer", "font-size": "12px", gap: "4px" },
        }}
        trigger={
          <span data-agent-instances-entry style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
            <span>{language.t("task.topology.entry")}</span>
            <span style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{count()}</span>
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
            sessionID={sessionID()}
            t={language.t}
            sessionTitle={sessionTitle}
            onOpenSession={(id) => navigate(`/make/${id}`)}
          />
        </div>
      </Popover>
    </Show>
  )
}
