import { Select } from "@kobalte/core/select"
import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import "./schedule-select.css"

type ScheduleOption<T extends string> = { value: T; label: string; disabled?: boolean }

export function ScheduleSelect<T extends string>(props: {
  label: string
  options: ScheduleOption<T>[]
  value: T
  onChange?: (value: T) => void
  icon?: JSX.Element
  editable?: { onInput: (value: string) => void; invalid: boolean }
  wrapLongLabels?: boolean
}) {
  const [container, setContainer] = createSignal<HTMLElement>()
  const [tooltip, setTooltip] = createSignal<{ anchor: HTMLElement; label: string; left: number; top: number }>()
  const hideTooltip = () => setTooltip(undefined)
  const showTooltip = (element: HTMLElement) => {
    if (!props.wrapLongLabels || element.getAttribute("aria-expanded") === "true") return
    const label = element.querySelector(".schedule-select-label")
    if (!label?.textContent || (label.scrollWidth <= label.clientWidth && label.scrollHeight <= label.clientHeight)) {
      hideTooltip()
      return
    }
    const rect = element.getBoundingClientRect()
    setTooltip({
      anchor: element,
      label: label.textContent,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 488)),
      top: rect.top,
    })
  }
  const hideAnchorTooltip = (event: Event & { currentTarget: HTMLElement }) => {
    if (tooltip()?.anchor === event.currentTarget) hideTooltip()
  }
  const tooltipEvents = {
    onMouseEnter: (event: MouseEvent & { currentTarget: HTMLElement }) => showTooltip(event.currentTarget),
    onMouseLeave: hideAnchorTooltip,
    onFocus: (event: FocusEvent & { currentTarget: HTMLElement }) => {
      if (event.currentTarget.matches(":focus-visible")) showTooltip(event.currentTarget)
    },
    onBlur: hideAnchorTooltip,
  }

  createEffect(() => {
    if (!tooltip()) return
    window.addEventListener("scroll", hideTooltip, true)
    window.addEventListener("resize", hideTooltip)
    onCleanup(() => {
      window.removeEventListener("scroll", hideTooltip, true)
      window.removeEventListener("resize", hideTooltip)
    })
  })

  return (
    <Select<ScheduleOption<T>>
      class="schedule-select min-w-0 flex-1"
      options={props.options}
      value={props.options.find((option) => option.value === props.value)}
      onChange={(option) => {
        if (option) props.onChange?.(option.value)
      }}
      onOpenChange={hideTooltip}
      optionValue={(option) => `schedule:${option.value}`}
      optionTextValue="label"
      optionDisabled="disabled"
      placement="bottom-start"
      gutter={4}
      sameWidth
      fitViewport
      itemComponent={(item) => (
        <Select.Item
          item={item.item}
          class="schedule-select-option"
          onMouseEnter={tooltipEvents.onMouseEnter}
          onMouseLeave={tooltipEvents.onMouseLeave}
          onFocus={tooltipEvents.onFocus}
          onBlur={tooltipEvents.onBlur}
        >
          <Select.ItemLabel class={props.wrapLongLabels ? "schedule-select-label schedule-select-option-label" : undefined}>
            {item.item.rawValue.label}
          </Select.ItemLabel>
        </Select.Item>
      )}
    >
      <Select.Trigger
        as="button"
        ref={(element) => setContainer(element.closest<HTMLElement>("[data-slot=dialog-content]") ?? undefined)}
        aria-label={props.editable ? `选择${props.label}` : props.label}
        class="schedule-select-trigger w-full min-w-0 px-3 h-8 text-sm rounded-lg outline-none transition-colors"
        onMouseEnter={tooltipEvents.onMouseEnter}
        onMouseLeave={tooltipEvents.onMouseLeave}
        onFocus={tooltipEvents.onFocus}
        onBlur={tooltipEvents.onBlur}
        onKeyDown={(event) => {
          if (event.key === "Escape") hideTooltip()
        }}
      >
        <Select.Value<ScheduleOption<T>>
          class="min-w-0 truncate"
          classList={{ invisible: !!props.editable, "schedule-select-label": props.wrapLongLabels }}
        >
          {(state) => state.selectedOption()?.label}
        </Select.Value>
        <Select.Icon class="shrink-0">
          {props.icon ?? (
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
              <path d="m2 4 4 4 4-4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          )}
        </Select.Icon>
      </Select.Trigger>
      {props.editable && (
        <input
          type="text"
          aria-label={props.label}
          aria-invalid={props.editable.invalid}
          placeholder="HH:MM"
          autocomplete="off"
          maxlength={5}
          class="schedule-select-input"
          value={props.value}
          onInput={(event) => props.editable?.onInput(event.currentTarget.value)}
        />
      )}
      <Select.Portal mount={container()}>
        <Select.Content
          class="schedule-select-panel"
          classList={{ "schedule-select-panel-wrap-labels": props.wrapLongLabels }}
        >
          <Select.Listbox class="schedule-select-list" />
        </Select.Content>
      </Select.Portal>
      <Show when={tooltip()} keyed>
        {(tooltip) => (
          <Portal>
            <div
              aria-hidden="true"
              class="schedule-select-label-tooltip"
              style={{ left: `${tooltip.left}px`, top: `${tooltip.top}px` }}
            >
              {tooltip.label}
            </div>
          </Portal>
        )}
      </Show>
    </Select>
  )
}
