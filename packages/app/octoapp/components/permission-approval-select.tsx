import { Select } from "@opencode-ai/ui/select"
import { createMemo, createResource } from "solid-js"
import { acceptKey, approvalMode } from "@/context/permission-auto-respond"
import { createApprovalDraft } from "./permission-approval-draft"
import { useLanguage } from "@/context/language"
import { usePermission } from "@/context/permission"
import { useSDK } from "@/context/sdk"
import askIcon from "@/pages/_shell/icons/permission-ask.png"
import autoIcon from "@/pages/_shell/icons/permission-auto.png"
import selectedIcon from "@/pages/_shell/icons/permission-selected.png"
import "./permission-approval-select.css"

type ApprovalMode = "ask" | "auto"
const modes: ApprovalMode[] = ["ask", "auto"]

export function createPermissionApprovalDraft(worktree?: () => string | undefined) {
  const sdk = useSDK()
  const permission = usePermission()
  return createApprovalDraft(() => sdk.directory, permission.directoryDefault, worktree)
}

export function approvalSelectorDisabled(creatingSession: boolean, directory?: string) {
  return creatingSession || !directory
}

export function PermissionApprovalSelect(props: {
  sessionID?: string
  draft: ReturnType<typeof createPermissionApprovalDraft>
  creatingSession?: boolean
  onSelect?: () => void
}) {
  const language = useLanguage()
  const permission = usePermission()
  const sdk = useSDK()
  const label = (mode: ApprovalMode) => language.t(mode === "auto" ? "prompt.approval.auto" : "prompt.approval.ask")
  const decision = createMemo(() => {
    if (!sdk.directory) return "pending"
    return props.sessionID ? permission.decision(props.sessionID, sdk.directory) : props.draft.accepting
  })
  // Keep the source stable while resolve walks the ancestor chain.
  const missing = createMemo(() =>
    props.sessionID && typeof decision() === "object" ? acceptKey(props.sessionID, sdk.directory) : false,
  )
  const [lookup] = createResource(missing, async () => {
    if (props.sessionID) await permission.resolve(props.sessionID, sdk.directory).catch(() => undefined)
  })
  const current = createMemo(() => {
    const mode = approvalMode(decision())
    return mode === "pending" ? null : mode
  })
  const compactLabel = () => {
    if (current() === "auto") return language.t("prompt.approval.compact.auto")
    if (current() === "ask") return language.t("prompt.approval.compact.ask")
    return language.t("prompt.approval.compact")
  }
  const disabled = () => approvalSelectorDisabled(!!props.creatingSession, sdk.directory)
  const select = (mode: ApprovalMode | undefined) => {
    const directory = sdk.directory
    if (disabled() || !mode || !directory || mode === current()) return

    if (!props.sessionID) props.draft.set(mode === "auto")
    if (props.sessionID && mode === "auto") permission.enableAutoAccept(props.sessionID, directory)
    if (props.sessionID && mode === "ask") permission.disableAutoAccept(props.sessionID, directory)
    props.onSelect?.()
  }

  return (
    <Select
      options={modes}
      current={current()}
      placeholder={language.t(lookup.loading || !permission.ready() ? "common.loading" : "prompt.approval.label")}
      label={label}
      onSelect={select}
      disabled={disabled()}
      size="normal"
      variant="ghost"
      class="min-w-0"
      valueClass="truncate"
      contentClass="prompt-approval-menu"
      itemIndicator={() => <img src={selectedIcon} width="16" height="16" alt="" />}
      placement="top-start"
      triggerProps={{
        "data-action": "prompt-permission-approval",
        get "data-compact-label"() {
          return compactLabel()
        },
        get "aria-label"() {
          return language.t("prompt.approval.label")
        },
      }}
    >
      {(mode) => (
        <span class="prompt-approval-option">
          <img src={mode === "auto" ? autoIcon : askIcon} width="16" height="16" alt="" />
          <span>
            <span class="prompt-approval-option-title">{label(mode ?? "ask")}</span>
            <span class="prompt-approval-option-description">
              {language.t(mode === "auto" ? "prompt.approval.auto.description" : "prompt.approval.ask.description")}
            </span>
          </span>
        </span>
      )}
    </Select>
  )
}
