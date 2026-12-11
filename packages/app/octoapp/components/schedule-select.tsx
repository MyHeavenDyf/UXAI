import { Select } from "@kobalte/core/select"
import { createSignal, type JSX } from "solid-js"
import "./schedule-select.css"

type ScheduleOption<T extends string> = { value: T; label: string; disabled?: boolean }

export function ScheduleSelect<T extends string>(props: {
  label: string
  options: ScheduleOption<T>[]
  value: T
  onChange?: (value: T) => void
  icon?: JSX.Element
}) {
  const [container, setContainer] = createSignal<HTMLElement>()
  return (
    <Select<ScheduleOption<T>>
      class="min-w-0 flex-1"
      options={props.options}
      value={props.options.find((option) => option.value === props.value)}
      onChange={(option) => {
        if (option) props.onChange?.(option.value)
      }}
      optionValue={(option) => `schedule:${option.value}`}
      optionTextValue="label"
      optionDisabled="disabled"
      placement="bottom-start"
      gutter={4}
      sameWidth
      fitViewport
      itemComponent={(item) => (
        <Select.Item item={item.item} class="schedule-select-option">
          <Select.ItemLabel>{item.item.rawValue.label}</Select.ItemLabel>
        </Select.Item>
      )}
    >
      <Select.Trigger
        ref={(element) => setContainer(element.closest<HTMLElement>("[data-slot=dialog-content]") ?? undefined)}
        aria-label={props.label}
        class="schedule-select-trigger w-full min-w-0 px-3 h-8 text-sm rounded-lg outline-none transition-colors"
      >
        <Select.Value<ScheduleOption<T>> class="min-w-0 truncate">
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
      <Select.Portal mount={container()}>
        <Select.Content class="schedule-select-panel">
          <Select.Listbox class="schedule-select-list" />
        </Select.Content>
      </Select.Portal>
    </Select>
  )
}
