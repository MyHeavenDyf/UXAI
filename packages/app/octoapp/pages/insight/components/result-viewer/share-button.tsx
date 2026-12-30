import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { isLoggedIn } from "@/context/auth"
import { DialogShareArtifact } from "../../../make/components/result-viewer/dialog-share-artifact"
import shareSvg from "../../../make/icons/share.svg"
import { createShareLink, shareTarget, type ShareTarget } from "../../utils/artifact-share"
import { trackInsight } from "../../utils/interaction-tracking"
import { materializeStateOf } from "../../utils/local-resource"
import type { ResultTab } from "./tab-store"

export function ShareButton(props: { tab: ResultTab; directory: string; sessionId?: string; working?: boolean }) {
  const pending = () => props.tab.source === "uri" && materializeStateOf(props.tab.id)?.state === "pending"
  const target = createMemo(() => pending() ? undefined : shareTarget(props.tab, props.directory, props.sessionId))
  const disabledReason = () => {
    if (!isLoggedIn()) return "请登录后分享"
    if (props.working) return "生成完成后可分享"
    if (!target()) return "文件下载完成后可分享"
    return ""
  }
  let button: HTMLButtonElement | undefined
  const [popup, setPopup] = createSignal<{ anchor: DOMRect; target: ShareTarget }>()
  createEffect(() => {
    const open = popup()
    if (open && (open.target.filePath !== target()?.filePath || disabledReason())) setPopup(undefined)
  })
  const toggle = () => {
    if (popup()) return setPopup(undefined)
    const file = target()
    if (!button || !file || disabledReason()) return
    trackInsight("share-artifact", { type: file.type })
    setPopup({ anchor: button.getBoundingClientRect(), target: file })
  }

  return (
    <Show when={target() || pending()}>
      <Tooltip value={disabledReason() || "分享"} placement="top">
        <button
          ref={button}
          type="button"
          aria-label="分享"
          aria-expanded={!!popup()}
          disabled={!!disabledReason()}
          onClick={toggle}
          class="disabled:opacity-40 disabled:cursor-not-allowed"
          classList={{
            "octo-action-btn": props.tab.fromAttachment,
            "flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors octo-btn-action": !props.tab.fromAttachment,
          }}
        >
          <img src={shareSvg} width="14" height="14" alt="" />
          <span>分享</span>
        </button>
      </Tooltip>
      <Show when={popup()} keyed>
        {(open) => (
          <DialogShareArtifact
            anchorRect={open.anchor}
            fileName={open.target.fileName}
            createLink={() => createShareLink(open.target)}
            hint="任何获得链接的 W3 用户都可以访问该文件，请谨慎分享。"
            ignoreRef={() => button}
            onClose={() => setPopup(undefined)}
          />
        )}
      </Show>
    </Show>
  )
}
