import { Component, For, Show } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import type { ImageAttachmentPart } from "@/context/prompt"
import { useDraftAttachmentPreview } from "@/hooks/use-draft-attachment-preview"
import { ImagePreview } from "@opencode-ai/ui/image-preview"
import { useLanguage } from "@/context/language"

export function PromptAttachmentPreview(props: { attachment: ImageAttachmentPart }) {
  const language = useLanguage()
  const preview = useDraftAttachmentPreview(() => props.attachment.dataUrl)
  return (
    <Show
      when={preview.url()}
      fallback={
        <div role={preview.failed() ? "alert" : "status"}>
          {language.t(preview.failed() ? "prompt.attachment.unavailable" : "prompt.attachment.loading")}
        </div>
      }
    >
      <ImagePreview src={preview.url()!} alt={props.attachment.filename} />
    </Show>
  )
}

type PromptImageAttachmentsProps = {
  attachments: ImageAttachmentPart[]
  onOpen: (attachment: ImageAttachmentPart) => void
  onRemove: (id: string) => void
  removeLabel: string
}

const fallbackClass = "size-16 rounded-md bg-surface-base flex items-center justify-center border border-border-base"
const imageClass =
  "size-16 rounded-md object-cover border border-border-base hover:border-border-strong-base transition-colors"
const removeClass =
  "absolute -top-1.5 -right-1.5 size-5 rounded-full bg-surface-raised-stronger-non-alpha border border-border-base flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-surface-raised-base-hover"
const nameClass = "absolute bottom-0 left-0 right-0 px-1 py-0.5 bg-black/50 rounded-b-md"

export const PromptImageAttachments: Component<PromptImageAttachmentsProps> = (props) => {
  const language = useLanguage()
  return (
    <Show when={props.attachments.length > 0}>
      <div class="flex flex-wrap gap-2 px-3 pt-3">
        <For each={props.attachments}>
          {(attachment) => {
            const preview = useDraftAttachmentPreview(() => attachment.dataUrl)
            return (
              <Tooltip value={attachment.filename} placement="top" contentClass="break-all">
                <div class="relative group">
                  <Show
                    when={!preview.failed()}
                    fallback={
                      <div role="alert" class={fallbackClass} title={language.t("prompt.attachment.unavailable")}>
                        <span class="text-10-regular p-1">{language.t("prompt.attachment.unavailable")}</span>
                      </div>
                    }
                  >
                    <Show
                      when={attachment.mime.startsWith("image/")}
                      fallback={
                        <div class={fallbackClass}>
                          <Icon name="folder" class="size-6 text-text-weak" />
                        </div>
                      }
                    >
                      <img
                        src={preview.url()}
                        alt={attachment.filename}
                        class={imageClass}
                        onClick={() => props.onOpen(attachment)}
                      />
                    </Show>
                  </Show>
                  <button
                    type="button"
                    onClick={() => props.onRemove(attachment.id)}
                    class={removeClass}
                    aria-label={props.removeLabel}
                  >
                    <Icon name="close" class="size-3 text-text-weak" />
                  </button>
                  <div class={nameClass}>
                    <span class="text-10-regular text-white truncate block">{attachment.filename}</span>
                  </div>
                </div>
              </Tooltip>
            )
          }}
        </For>
      </div>
    </Show>
  )
}
