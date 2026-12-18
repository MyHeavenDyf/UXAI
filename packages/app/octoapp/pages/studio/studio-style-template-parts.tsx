import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { createMemo, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { tracker } from "@/utils/tracker"
import type { StudioTemplateDefinition } from "@opencode-ai/core/studio-style-template"
import {
  STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS,
  type StudioStyleDescriptionFieldId,
  type StudioTemplateStyleDescription,
} from "./studio-style-template-utils"

export function StudioRecipeInput(props: { main: JSX.Element; extra: JSX.Element; onFocusMain: () => void }) {
  return (
    <div
      class="studio-composer-recipe-input"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        props.onFocusMain()
      }}
    >
      {props.main}
      {props.extra}
    </div>
  )
}

export function SelectedTemplateButton(props: {
  title: string
  active?: boolean
  disabled?: boolean
  editable?: boolean
  editorOpen?: boolean
  toolbarMore?: boolean
  onClick: () => void
  onPointerDown?: () => void
  onEdit?: () => void
  onClear?: () => void
}): JSX.Element {
  const displayTitle = () =>
    Array.from(props.title).length > 6 ? `${Array.from(props.title).slice(0, 6).join("")}...` : props.title

  return (
    <div
      role="button"
      tabIndex={props.disabled ? undefined : 0}
      onPointerDown={props.onPointerDown}
      onClick={() => {
        if (!props.disabled) props.onClick()
      }}
      onKeyDown={(event) => {
        if (props.disabled || (event.key !== "Enter" && event.key !== " ")) return
        event.preventDefault()
        props.onClick()
      }}
      class="studio-composer-template-applied"
      classList={{ active: props.active, disabled: props.disabled }}
      aria-disabled={props.disabled ? "true" : undefined}
    >
      <Show when={props.toolbarMore}>
        <img
          alt=""
          class="studio-composer-toolbar-more-item-icon studio-composer-template-applied-placeholder"
          src="/studio/studio-template-icon.svg"
        />
      </Show>
      <span class="studio-composer-template-applied-label">{displayTitle()}</span>
      <div class="studio-composer-template-applied-actions">
        <Show when={props.editable}>
          <StudioTemplateActionTooltip label="编辑模板">
            <button
              type="button"
              class="studio-composer-template-applied-icon"
              classList={{ active: props.editorOpen }}
              disabled={props.disabled}
              aria-label="编辑模板"
              onClick={(event) => {
                event.stopPropagation()
                props.onEdit?.()
              }}
            />
          </StudioTemplateActionTooltip>
        </Show>
        <StudioTemplateActionTooltip label="移除模板">
          <button
            type="button"
            class="studio-composer-template-applied-clear"
            disabled={props.disabled}
            aria-label="移除模板"
            onClick={(event) => {
              event.stopPropagation()
              props.onClear?.()
            }}
          />
        </StudioTemplateActionTooltip>
      </div>
    </div>
  )
}

function StudioTemplateActionTooltip(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <Tooltip
      placement="top"
      gutter={6}
      arrow
      value={props.label}
      class="studio-composer-template-applied-tooltip-trigger"
      contentClass="studio-composer-template-applied-tooltip"
    >
      {props.children}
    </Tooltip>
  )
}

export function StyleTemplatePresetEditor(props: {
  embedded?: boolean
  template: Extract<StudioTemplateDefinition, { template_type: "extract_style" }>
  value: StudioTemplateStyleDescription
  onChange: (field: StudioStyleDescriptionFieldId, value: string) => void
  onRestore: (field: StudioStyleDescriptionFieldId) => void
  onClose: () => void
}): JSX.Element {
  let editorRef!: HTMLDivElement
  const originalDescription = createMemo(() => props.template.style_description as Record<string, string | undefined>)
  const fields = createMemo(() =>
    STUDIO_STYLE_TEMPLATE_DESCRIPTION_FIELDS.filter((field) =>
      Object.prototype.hasOwnProperty.call(originalDescription(), field.id),
    ),
  )

  onMount(() => {
    if (props.embedded) return
    const composer = editorRef.parentElement
    if (!composer) return
    const center = composer.closest(".studio-center")
    const visibleArea =
      center?.querySelector<HTMLElement>(".studio-center-scroll") ??
      composer.closest<HTMLElement>(".studio-empty-workspace") ??
      composer.closest<HTMLElement>(".studio-page")

    const updateSize = () => {
      const composerRect = composer.getBoundingClientRect()
      const visibleAreaRect = visibleArea?.getBoundingClientRect()
      const viewportLeft = window.visualViewport?.offsetLeft ?? 0
      const viewportRight = viewportLeft + (window.visualViewport?.width ?? window.innerWidth)
      const visibleLeft = Math.max(viewportLeft, visibleAreaRect?.left ?? 0)
      const visibleRight = Math.min(viewportRight, visibleAreaRect?.right ?? window.innerWidth)
      const editorCenter = composerRect.left + composerRect.width / 2
      const availableWidth = Math.max(
        0,
        2 * Math.min(editorCenter - visibleLeft - 24, visibleRight - editorCenter - 24),
      )
      const visibleTop = Math.max(0, window.visualViewport?.offsetTop ?? 0, visibleAreaRect?.top ?? 0)
      const availableHeight = Math.max(0, composerRect.top - visibleTop - 24)
      editorRef.style.width = `${Math.min(556, availableWidth)}px`
      editorRef.style.height = `${Math.min(590, availableHeight)}px`
    }

    const observer = new ResizeObserver(updateSize)
    observer.observe(composer)
    if (visibleArea) observer.observe(visibleArea)
    window.addEventListener("resize", updateSize)
    window.visualViewport?.addEventListener("resize", updateSize)
    updateSize()

    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", updateSize)
      window.visualViewport?.removeEventListener("resize", updateSize)
    })
  })

  return (
    <div ref={editorRef} class="studio-composer-template-preset-editor">
      <div class="studio-composer-template-preset-editor-head">
        <div>
          <div class="studio-composer-template-preset-editor-title">预设调整</div>
          <div class="studio-composer-template-preset-editor-tip">
            提醒：此处对提示词进行的修改不会影响原始图片模板提示词
          </div>
        </div>
        <button
          type="button"
          class="studio-composer-template-preset-editor-close"
          aria-label="关闭预设调整"
          title="关闭预设调整"
          onClick={() => {
            tracker.interaction({ module: "studio", name: "template-preset-editor-close" })
            props.onClose()
          }}
        />
      </div>
      <div class="studio-composer-template-preset-editor-summary">
        <Show
          when={props.template.example_images?.[0]?.url}
          fallback={<div class="studio-composer-template-preset-editor-cover placeholder" />}
        >
          {(src) => <img src={src()} alt="" class="studio-composer-template-preset-editor-cover" />}
        </Show>
        <div class="studio-composer-template-preset-editor-meta">
          <div class="studio-composer-template-preset-editor-name">{props.template.title}</div>
          <div class="studio-composer-template-preset-editor-usage">{props.template.usage_instructions}</div>
        </div>
      </div>
      <ScrollView class="studio-composer-template-preset-editor-fields">
        <div class="studio-composer-template-preset-editor-fields-inner">
          <For each={fields()}>
            {(field) => {
              const currentValue = () => (props.value as Record<string, string | undefined>)[field.id] ?? ""
              const originalValue = () => originalDescription()[field.id] ?? ""
              const changed = () => currentValue() !== originalValue()
              return (
                <div class="studio-composer-template-preset-editor-field">
                  <div class="studio-composer-template-preset-editor-field-head">
                    <div class="studio-composer-template-preset-editor-field-label">{field.label}</div>
                    <button
                      type="button"
                      class="studio-composer-template-preset-editor-restore"
                      disabled={!changed()}
                      onClick={() => {
                        tracker.interaction({
                          module: "studio",
                          name: "template-preset-restore",
                          extend: JSON.stringify({ field: field.id }),
                        })
                        props.onRestore(field.id)
                      }}
                    >
                      <span class="studio-composer-template-preset-editor-restore-icon" aria-hidden="true" />
                      <span>还原</span>
                    </button>
                  </div>
                  <textarea
                    class="studio-composer-template-preset-editor-textarea"
                    value={currentValue()}
                    onInput={(event) => props.onChange(field.id, event.currentTarget.value)}
                  />
                </div>
              )
            }}
          </For>
        </div>
      </ScrollView>
    </div>
  )
}
