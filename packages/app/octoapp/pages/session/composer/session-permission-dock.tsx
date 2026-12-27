import type { PermissionRequest } from "@opencode-ai/sdk/v2"
import { PermissionDialog } from "@/components/permission-dialog"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"

export function SessionPermissionDock(props: {
  request: PermissionRequest
  currentSessionID?: string
  responding: boolean
  onDecide: (response: "once" | "always" | "reject") => void
}) {
  const language = useLanguage()
  const sync = useSync()
  const source = () => {
    if (!props.currentSessionID || props.request.sessionID === props.currentSessionID) return undefined
    const session = sync.session.get(props.request.sessionID)
    const label = session?.title ?? props.request.sessionID
    return `${language.t("native.subtask.source", { source: label })} · ${language.t("native.subtask.waiting")}`
  }
  return (
    <PermissionDialog
      request={props.request}
      source={source()}
      responding={props.responding}
      onDecide={props.onDecide}
    />
  )
}
