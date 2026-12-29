import { StudioRecipeInput } from "../studio-style-template-parts"
import { onCleanup, Show } from "solid-js"
import type { BoardDraft, BoardMention, BoardReference } from "@opencode-ai/core/studio-board"
import { splitStyleTemplatePlayDescription, type StudioTemplateInput } from "@opencode-ai/core/studio-style-template"
import { StudioBoardPrompt, type BoardPromptApi } from "./studio-board-prompt"

export function StudioBoardTemplateInput(props: {
  usage: NonNullable<BoardDraft["styleTemplate"]>
  references: BoardReference[]
  referencesPending?: boolean
  disabled: boolean
  showMentionEntry: boolean
  mediaURL: (value?: string) => string | undefined
  onChange: (field: keyof StudioTemplateInput, value: string, mentions?: BoardMention[]) => void
  onReady: (api: BoardPromptApi | undefined) => void
  onTextareaReady: (element: HTMLTextAreaElement) => void
  onOpen: (anchor: HTMLElement) => void
  onClose: () => void
  onGenerate: () => void
  onUpload: (files: File[]) => void
}) {
  onCleanup(() => props.onReady(undefined))
  const parts = () =>
    splitStyleTemplatePlayDescription(
      props.usage.definition.template_type === "preset_recipe" ? props.usage.definition.play_description : "",
    )
  const apis = new Map<string, BoardPromptApi>()
  const recipeField = (field: "mainPrompt" | "extraPrompt") => (
    <StudioBoardPrompt
      inline={field === "mainPrompt" ? "main" : "extra"}
      mentionsEnabled={props.showMentionEntry}
      label={field === "mainPrompt" ? "模板主体提示词" : "模板补充提示词"}
      placeholder={field === "mainPrompt" ? parts().placeholder : "可选输入补充提示词"}
      prompt={props.usage.input[field]}
      mentions={props.usage.mentions?.[field]}
      references={props.references}
      referencesPending={props.referencesPending}
      disabled={props.disabled}
      mediaURL={props.mediaURL}
      onFocus={() => props.onReady(apis.get(field))}
      onChange={(value, mentions) => props.onChange(field, value, mentions)}
      onReady={(api) => {
        if (!api) {
          apis.delete(field)
          return
        }
        apis.set(field, api)
        if (field === "mainPrompt") props.onReady(api)
      }}
      onOpen={props.onOpen}
      onClose={props.onClose}
      onGenerate={props.onGenerate}
      onUpload={props.onUpload}
    />
  )
  return (
    <div class="studio-board-template-input">
      <Show
        when={props.usage.definition.prompt_setting !== "not_supported"}
        fallback={<div class="studio-composer-template-prompt-disabled">此图片模板不支持输入提示词</div>}
      >
        <Show
          when={props.usage.definition.template_type === "preset_recipe"}
          fallback={
            <Show
              when={props.showMentionEntry}
              fallback={
                <textarea
                  ref={props.onTextareaReady}
                  aria-label="生成提示词"
                  placeholder="上传参考图、输入文字，描述你想生成的图片。"
                  value={props.usage.input.custom}
                  disabled={props.disabled}
                  onInput={(event) => props.onChange("custom", event.currentTarget.value, [])}
                  onKeyDown={(event) => {
                    if (props.disabled || event.isComposing || event.keyCode === 229 || event.key !== "Enter" || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    props.onGenerate()
                  }}
                  onPaste={(event) => {
                    const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
                      file.type.startsWith("image/"),
                    )
                    if (!files.length || props.disabled) return
                    event.preventDefault()
                    props.onUpload(files)
                  }}
                />
              }
            >
              <StudioBoardPrompt
                prompt={props.usage.input.custom}
                mentions={props.usage.mentions?.custom}
                references={props.references}
                referencesPending={props.referencesPending}
                disabled={props.disabled}
                mediaURL={props.mediaURL}
                onChange={(value, mentions) => props.onChange("custom", value, mentions)}
                onReady={props.onReady}
                onOpen={props.onOpen}
                onClose={props.onClose}
                onGenerate={props.onGenerate}
                onUpload={props.onUpload}
              />
            </Show>
          }
        >
          <StudioRecipeInput
            main={recipeField("mainPrompt")}
            extra={recipeField("extraPrompt")}
            onFocusMain={() => apis.get("mainPrompt")?.focus()}
          />
        </Show>
      </Show>
    </div>
  )
}
