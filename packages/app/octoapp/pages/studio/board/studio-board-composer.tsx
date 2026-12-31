import { boardTemplateReferenceLimit } from "@opencode-ai/core/studio-board-template"
import { supportsStyleTemplate, type StudioTemplateInput } from "@opencode-ai/core/studio-style-template"
import {
  StudioStyleTemplateMenu,
  type StudioStyleTemplateListInput,
  type StudioStyleTemplateListItem,
  type StudioStyleTemplateListResult,
} from "../studio-style-template-menu"
import { SelectedTemplateButton, StyleTemplatePresetEditor } from "../studio-style-template-parts"
import type { StudioStyleDescriptionFieldId } from "../studio-style-template-utils"
import { StudioBoardTemplateInput } from "./studio-board-template-input"
import { batch, createEffect, For, on, Show } from "solid-js"
import { createVoiceInput, VoiceInputButton, VoiceWave } from "../../make/components/voice-input"
import {
  boardFrameSourceCount,
  boardReferenceSlots,
  BOARD_VIDEO_REFERENCE_LIMIT,
  type BoardCard,
  type BoardDocument,
  type BoardReference,
  type BoardSettings,
  type BoardMention,
} from "@opencode-ai/core/studio-board"
import {
  StyleMenu,
  ImageSettings,
  VideoSettings,
  ToolButton,
  IconTool,
  StudioToolbarTooltip,
  VideoFrameButton,
  VideoModeMenu,
} from "../studio-composer"
import { studioPermissionState } from "../studio-permission-store"
import { styleModelLabel } from "../data"
import { StudioReferenceImages, StudioImageSettingsLabel, StudioMentionMenu } from "../studio-composer-parts"
import { getDefaultDimensions, STUDIO_VIDEO_INPUT_MODES } from "../studio-shared"
import { StudioBoardPrompt, type BoardPromptApi } from "./studio-board-prompt"
import { StudioVideoAudio } from "../studio-video-audio"
import { showFloatingNotice } from "@/components/floating-notice"

export function StudioBoardComposer(props: {
  card: BoardCard
  audioBadge?: { show: boolean; dismiss: () => void }
  onListStyleTemplates?: (input: StudioStyleTemplateListInput) => Promise<StudioStyleTemplateListResult>
  styleTemplateListRevision?: number
  onSelectStyleTemplate?: (template: StudioStyleTemplateListItem) => void
  onClearStyleTemplate?: () => void
  onTemplateInput?: (field: keyof StudioTemplateInput, value: string, mentions?: BoardMention[]) => void
  onTemplateDescription?: (field: StudioStyleDescriptionFieldId, value?: string) => void
  document: BoardDocument
  references: BoardReference[]
  referencesPending?: boolean
  referenceCapacityWarning?: string
  anchor: { left: number; top: number; width: number }
  hidden?: boolean
  blocked: boolean
  canGenerate: boolean
  menusBlocked: boolean
  menuTab: string
  showMentionEntry: boolean
  demo?: boolean
  mediaURL: (value?: string) => string | undefined
  elements: {
    composer: (element: HTMLDivElement) => void
    uploadInput: (element: HTMLInputElement) => void
    dropdown: (element: HTMLDivElement) => void
    menuButton: (tab: string, element: HTMLElement) => void
  }
  onUpload: (files: File[]) => void
  onDropUpload: (files: File[], role: BoardReference["role"]) => void
  onSwapFrames: () => void
  onPickUpload: (role: BoardReference["role"]) => void
  onRemoveReference: (reference: BoardReference) => void
  onRemovePendingReference?: (edgeID: string) => void
  onPrompt: (value: string, mentions?: BoardMention[]) => void
  onMenuTab: (tab: string) => void
  onStyleModel: (model: string) => void
  onSetting: <K extends keyof BoardSettings>(key: K, value: BoardSettings[K]) => void
  onGenerate: () => void
  onRetryPermission: () => void
}) {
  let input!: HTMLTextAreaElement
  let templateInput: HTMLTextAreaElement | undefined
  let prompt: BoardPromptApi | undefined
  let referenceButton!: HTMLDivElement
  const inputMode = () => props.card.draft.settings.videoInputMode ?? "first-last-frame"
  const firstLastFrame = () => props.card.kind === "video" && inputMode() === "first-last-frame"
  const voiceDisabled = () => !!props.hidden || props.blocked || props.card.draft.styleTemplate?.definition.prompt_setting === "not_supported"
  const voice = createVoiceInput({
    visible: () => !props.hidden,
    disabled: voiceDisabled,
    getTarget: () => {
      if (voiceDisabled()) return undefined
      const usage = props.card.draft.styleTemplate
      if (props.showMentionEntry || usage?.definition.template_type === "preset_recipe") return prompt
      const element = usage ? templateInput : input
      if (!element?.isConnected) return undefined
      return {
        focus: () => element.focus(),
        insertText: (text: string) => {
          element.focus()
          element.setRangeText(text, element.selectionStart, element.selectionEnd, "end")
          if (usage) {
            props.onTemplateInput?.("custom", element.value, [])
            return
          }
          props.onPrompt(element.value)
        },
      }
    },
  })
  createEffect(on(
    () => [props.card.id, props.card.draft.styleTemplate?.definition, props.showMentionEntry, inputMode(), props.hidden, props.blocked],
    () => voice.stop(),
  ))
  const generate = () => {
    voice.stop()
    props.onGenerate()
  }
  const slots = () => boardReferenceSlots(props.document, props.card.id, props.references)
  const frame = (role: BoardReference["role"]) => props.references.find((ref) => ref.role === role)
  const pendingFrame = (role: BoardReference["role"]) => slots().find((ref) => "pending" in ref && ref.role === role)
  const drop = (event: DragEvent, role: BoardReference["role"]) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith("image/"))
    if (!files.length || props.blocked) return
    event.preventDefault()
    event.stopPropagation()
    props.onDropUpload(files, role)
  }
  return (
    <div
      ref={props.elements.composer}
      class="studio-board-composer"
      classList={{ video: firstLastFrame() }}
      role="region"
      aria-label={`${props.card.title}的生成输入区`}
      style={{
        left: `${props.anchor.left}px`,
        top: `${props.anchor.top}px`,
        width: `${props.anchor.width}px`,
        visibility: props.hidden ? "hidden" : undefined,
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => drop(event, firstLastFrame() ? "firstFrame" : "reference")}
    >
      <input
        ref={props.elements.uploadInput}
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          props.onUpload(files)
        }}
      />
      <Show when={firstLastFrame()}>
        <div class="studio-composer-video-frames">
          <For
            each={
              [
                { role: "firstFrame", label: "首帧" },
                { role: "lastFrame", label: "尾帧" },
              ] as const
            }
          >
            {(slot, index) => (
              <>
                <Show when={index() === 1}>
                  <button
                    type="button"
                    class="studio-composer-video-swap"
                    aria-label="交换首尾帧"
                    title="交换首尾帧"
                    disabled={props.blocked}
                    onClick={props.onSwapFrames}
                  >
                    <img src="/studio/ic_public_switchover.svg" class="studio-composer-video-swap-icon" alt="" />
                  </button>
                </Show>
                <VideoFrameButton
                  label={slot.label}
                  asset={
                    frame(slot.role)
                      ? { dataUrl: props.mediaURL(frame(slot.role)!.image) ?? "", name: frame(slot.role)!.title }
                      : undefined
                  }
                  pending={pendingFrame(slot.role)?.title}
                  disabled={props.blocked}
                  pickDisabled={!frame(slot.role) && !!boardFrameSourceCount(props.document, props.card.id, slot.role)}
                  onPick={() => props.onPickUpload(slot.role)}
                  onRemove={() => {
                    const ref = frame(slot.role)
                    if (ref) props.onRemoveReference(ref)
                    const pending = pendingFrame(slot.role)
                    if (pending && "pending" in pending) props.onRemovePendingReference?.(pending.edgeID)
                  }}
                  onDrop={(event) => drop(event, slot.role)}
                />
              </>
            )}
          </For>
        </div>
      </Show>
      <div class="studio-composer-input-row" classList={{ "with-reference": !firstLastFrame() }}>
        <Show when={!firstLastFrame()}>
          <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => drop(event, "reference")}>
            <StudioReferenceImages
              assets={slots()}
              name={(ref) => ref.title}
              source={(ref) => "image" in ref ? props.mediaURL(ref.image) : undefined}
              placeholder={(ref) => "pending" in ref ? "待生成" : undefined}
              canAdd={
                slots().length <
                (props.card.kind === "video"
                  ? BOARD_VIDEO_REFERENCE_LIMIT
                  : boardTemplateReferenceLimit(props.card.draft))
              }
              disabled={props.blocked}
              uploadUnavailable={props.card.draft.styleTemplate?.definition.reference_image_setting === "not_supported"}
              onPick={() => props.onPickUpload("reference")}
              onRemove={(ref) => "pending" in ref ? props.onRemovePendingReference?.(ref.edgeID) : props.onRemoveReference(ref)}
            />
          </div>
        </Show>
        <Show
          when={props.card.draft.styleTemplate}
          fallback={
            <Show
              when={props.showMentionEntry}
              fallback={
                <textarea
                  ref={input!}
                  aria-label="生成提示词"
                  placeholder={
                    props.card.kind === "image" ? "上传参考图、输入文字，描述你想生成的图片。" : "描述你想生成的画面…"
                  }
                  value={props.card.draft.prompt}
                  disabled={props.blocked}
                  onInput={(event) => props.onPrompt(event.currentTarget.value)}
                  onPaste={(event) => {
                    const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
                      file.type.startsWith("image/"),
                    )
                    if (!files.length || props.blocked) return
                    event.preventDefault()
                    props.onDropUpload(files, firstLastFrame() ? "firstFrame" : "reference")
                  }}
                  onKeyDown={(event) => {
                    if (!props.blocked && !event.isComposing && event.keyCode !== 229 && event.key === "Enter" && !event.shiftKey && !event.altKey) {
                      event.preventDefault()
                      generate()
                    }
                  }}
                />
              }
            >
              <StudioBoardPrompt
                prompt={props.card.draft.prompt}
                mentions={props.card.draft.mentions}
                references={props.references}
                referencesPending={props.referencesPending}
                disabled={props.blocked}
                mediaURL={props.mediaURL}
                onChange={props.onPrompt}
                onReady={(api) => {
                  prompt = api
                }}
                onOpen={(anchor) => {
                  props.elements.menuButton("references", anchor)
                  props.onMenuTab("references")
                }}
                onClose={() => props.onMenuTab("")}
                onGenerate={generate}
                onUpload={(files) => props.onDropUpload(files, "reference")}
              />
            </Show>
          }
        >
          {(usage) => (
            <StudioBoardTemplateInput
              usage={usage()}
              references={props.references}
              referencesPending={props.referencesPending}
              disabled={props.blocked}
              showMentionEntry={props.showMentionEntry}
              mediaURL={props.mediaURL}
              onChange={(field, value, mentions) => props.onTemplateInput?.(field, value, mentions)}
              onReady={(api) => {
                prompt = api
              }}
              onTextareaReady={(element) => { templateInput = element }}
              onOpen={(anchor) => {
                props.elements.menuButton("references", anchor)
                props.onMenuTab("references")
              }}
              onClose={() => props.onMenuTab("")}
              onGenerate={generate}
              onUpload={(files) => props.onDropUpload(files, "reference")}
            />
          )}
        </Show>
      </div>
      <div class="studio-board-composer-footer">
        <div class="studio-board-parameters" classList={{ "voice-active": voice.recording() }}>
          <Show
            when={props.card.kind === "image"}
            fallback={
              <div
                class="studio-composer-toolbar-item--expanded"
                ref={(el) => props.elements.menuButton("video-input", el)}
              >
                <ToolButton
                  label={inputMode() === "multi-reference" ? "多图参考" : "首尾帧"}
                  active={props.menuTab === "video-input"}
                  disabled={props.blocked}
                  onClick={() => props.onMenuTab(props.menuTab === "video-input" ? "" : "video-input")}
                />
              </div>
            }
          >
            <div class="studio-composer-toolbar-item--expanded" ref={(el) => props.elements.menuButton("style", el)}>
              <ToolButton
                label={styleModelLabel(props.card.draft.settings.styleModel)}
                active={props.menuTab === "style"}
                disabled={props.blocked}
                onClick={() => props.onMenuTab(props.menuTab === "style" ? "" : "style")}
              />
            </div>
          </Show>
          <div ref={(el) => props.elements.menuButton("settings", el)}>
            <IconTool
              label="参数"
              title={props.card.kind === "image" ? "图片设置" : "视频设置"}
              disabled={props.blocked}
              onClick={() => props.onMenuTab(props.menuTab === "settings" ? "" : "settings")}
            >
              <StudioImageSettingsLabel
                aspectRatio={props.card.draft.settings.aspectRatio}
                count={props.card.draft.settings.count}
                styleModel={props.card.draft.settings.styleModel}
                customWidth={props.card.draft.settings.width ?? 0}
                customHeight={props.card.draft.settings.height ?? 0}
                isCustom={props.card.kind === "image" && props.card.draft.settings.isCustom}
                open={props.menuTab === "settings"}
              />
            </IconTool>
          </div>
          <Show when={props.card.kind === "video"}>
            <div class="studio-composer-audio-cluster">
              <StudioVideoAudio
                enabled={props.card.draft.settings.generateAudio ?? false}
                showNew={props.audioBadge?.show}
                disabled={props.blocked || !!props.hidden || voice.recording()}
                prompt={props.card.draft.prompt}
                onPrompt={props.onPrompt}
                onToggle={(enabled) => {
                  props.onMenuTab("")
                  props.onSetting("generateAudio", enabled)
                  props.audioBadge?.dismiss()
                }}
              />
            </div>
          </Show>
          <Show when={props.card.kind === "image" && supportsStyleTemplate(props.card.draft.settings.styleModel)}>
            <div
              ref={(el) => {
                props.elements.menuButton("style-template", el)
                props.elements.menuButton("template-preset", el)
              }}
            >
              <Show
                when={props.card.draft.styleTemplate}
                fallback={
                  <ToolButton
                    label="风格模板"
                    active={props.menuTab === "style-template"}
                    disabled={props.blocked}
                    onClick={() => props.onMenuTab(props.menuTab === "style-template" ? "" : "style-template")}
                  />
                }
              >
                {(usage) => (
                  <SelectedTemplateButton
                    title={usage().definition.title}
                    active={props.menuTab === "style-template"}
                    disabled={props.blocked}
                    editable={usage().definition.template_type === "extract_style"}
                    editorOpen={props.menuTab === "template-preset"}
                    onClick={() => props.onMenuTab(props.menuTab === "style-template" ? "" : "style-template")}
                    onEdit={() => props.onMenuTab(props.menuTab === "template-preset" ? "" : "template-preset")}
                    onClear={props.onClearStyleTemplate}
                  />
                )}
              </Show>
            </div>
          </Show>
          <Show when={props.showMentionEntry}>
            <div
              ref={(el) => {
                referenceButton = el
                props.elements.menuButton("references", el)
              }}
            >
              <StudioToolbarTooltip label="引用参考">
                <IconTool
                  label="引用参考"
                  title=""
                  class="studio-composer-icon-at"
                  disabled={props.blocked}
                  onPointerDown={() => prompt?.capture()}
                  onClick={() => {
                    props.elements.menuButton("references", referenceButton)
                    props.onMenuTab(props.menuTab === "references" ? "" : "references")
                  }}
                />
              </StudioToolbarTooltip>
            </div>
          </Show>
          <VoiceWave input={voice} class="studio-composer-voice-wave" />
        </div>
        <div class="flex items-center gap-1 flex-shrink-0">
          <VoiceInputButton input={voice} disabled={voiceDisabled()} />
          <span title={props.referenceCapacityWarning} onClick={() => {
            if (props.referenceCapacityWarning && !props.blocked) showFloatingNotice("info", props.referenceCapacityWarning)
          }}>
            <button
              type="button"
              class="studio-board-generate studio-composer-send"
              title="发送新任务（Enter 发送，Shift + Enter 换行）"
              aria-label="发送新任务"
              disabled={!props.canGenerate || !!props.referenceCapacityWarning}
              style={{ "pointer-events": props.referenceCapacityWarning ? "none" : undefined }}
              onClick={generate}
            />
          </span>
        </div>
      </div>
      <Show when={props.menuTab && !props.menusBlocked}>
        <div
          ref={props.elements.dropdown}
          class="studio-board-dropdown"
          role="dialog"
          aria-label={
            props.menuTab === "style"
              ? "风格模型"
              : props.menuTab === "style-template"
                ? "风格模板"
                : props.menuTab === "template-preset"
                  ? "预设调整"
                  : props.menuTab === "settings"
                    ? props.card.kind === "image"
                      ? "图片设置"
                      : "视频设置"
                    : props.menuTab === "video-input"
                      ? "视频输入方式"
                      : "引用参考"
          }
        >
          <Show
            when={
              props.card.kind === "image" &&
              supportsStyleTemplate(props.card.draft.settings.styleModel) &&
              props.menuTab === "style-template"
            }
          >
            <StudioStyleTemplateMenu
              selectionOnly
              canCreateTemplate={false}
              onListTemplates={props.onListStyleTemplates}
              listRevision={props.styleTemplateListRevision}
              onSelectTemplate={props.onSelectStyleTemplate}
            />
          </Show>
          <Show
            when={
              props.menuTab === "template-preset" &&
              props.card.draft.styleTemplate?.definition.template_type === "extract_style"
            }
          >
            <StyleTemplatePresetEditor
              embedded
              template={
                props.card.draft.styleTemplate!.definition as Extract<
                  NonNullable<BoardCard["draft"]["styleTemplate"]>["definition"],
                  { template_type: "extract_style" }
                >
              }
              value={props.card.draft.styleTemplate!.descriptionDraft ?? { overview: "" }}
              onChange={(field, value) => props.onTemplateDescription?.(field, value)}
              onRestore={(field) => props.onTemplateDescription?.(field)}
              onClose={() => props.onMenuTab("")}
            />
          </Show>
          <Show when={props.card.kind === "video" && props.menuTab === "video-input"}>
            <VideoModeMenu
              value={inputMode()}
              modes={STUDIO_VIDEO_INPUT_MODES}
              onSelect={(mode) => {
                props.onSetting("videoInputMode", mode)
                props.onMenuTab("")
              }}
            />
          </Show>
          <Show when={props.card.kind === "image" && props.menuTab === "style"}>
            <StyleMenu
              value={props.card.draft.settings.styleModel}
              canUseSeedream={!!props.demo || studioPermissionState.seedream}
              permissionStatus={
                props.demo
                  ? "ready"
                  : studioPermissionState.status === "idle"
                    ? "loading"
                    : studioPermissionState.status
              }
              onRetry={props.onRetryPermission}
              onSelect={props.onStyleModel}
            />
          </Show>
          <Show when={props.menuTab === "settings"}>
            <Show
              when={props.card.kind === "image"}
              fallback={
                <VideoSettings
                  aspectRatio={props.card.draft.settings.aspectRatio}
                  count={props.card.draft.settings.count}
                  duration={props.card.draft.settings.duration}
                  qualityMode={props.card.draft.settings.quality}
                  onAspectRatio={(value) => props.onSetting("aspectRatio", value)}
                  onCount={(value) => props.onSetting("count", value)}
                  onDuration={(value) => props.onSetting("duration", value)}
                  onQualityMode={(value) => {
                    props.onSetting("quality", value)
                    if (value === "4k") props.onSetting("count", 1)
                  }}
                />
              }
            >
              <ImageSettings
                aspectRatio={props.card.draft.settings.aspectRatio}
                count={props.card.draft.settings.count}
                styleModel={props.card.draft.settings.styleModel}
                customWidth={props.card.draft.settings.width ?? 0}
                customHeight={props.card.draft.settings.height ?? 0}
                isCustom={props.card.draft.settings.isCustom}
                onAspectRatio={(value) => props.onSetting("aspectRatio", value)}
                onCount={(value) => props.onSetting("count", value)}
                onCustomWidth={(value) => props.onSetting("width", value || undefined)}
                onCustomHeight={(value) => props.onSetting("height", value || undefined)}
                onLiveCustomSize={(width, height) =>
                  batch(() => {
                    props.onSetting("width", width)
                    props.onSetting("height", height)
                  })
                }
                onIsCustom={(value) => {
                  if (value === props.card.draft.settings.isCustom) return
                  props.onSetting("isCustom", value)
                  const dimensions = value
                    ? getDefaultDimensions(props.card.draft.settings.styleModel, props.card.draft.settings.aspectRatio)
                    : undefined
                  props.onSetting("width", dimensions?.width)
                  props.onSetting("height", dimensions?.height)
                }}
              />
            </Show>
          </Show>
          <Show when={props.showMentionEntry && props.menuTab === "references"}>
            <StudioMentionMenu
              assets={props.references}
              name={(ref) => ref.title}
              source={(ref) => props.mediaURL(ref.image)}
              onSelect={(reference) => prompt?.insert(reference)}
              onClose={() => props.onMenuTab("")}
            />
          </Show>
        </div>
      </Show>
    </div>
  )
}
