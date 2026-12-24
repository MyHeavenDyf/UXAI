import { Popover as Kobalte } from "@kobalte/core/popover"
import { For, Show, createSignal } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { MODEL_TRIGGER_BASE_CLASS } from "@/components/dialog-select-model"
import { IconPaintPalette, IconSizeCheckmark } from "../icons"
import "./design-system-selector.css"

export const DESIGN_SYSTEM_NONE = "不使用设计系统"

export function DesignSystemSelector(props: {
  options: string[]
  selected: string | null
  onSelect?: (label: string | null) => void
  displayOnly?: boolean
}) {
  const [open, setOpen] = createSignal(false)

  const items = () => [null, ...props.options]

  return (
    <Show
      when={!props.displayOnly}
      fallback={
        <span
          class="design-system-trigger flex items-center gap-1.5 min-w-0 min-h-[1lh] max-w-[180px] overflow-hidden bg-[#f3f3f3] px-3 py-1.5 rounded-full text-[13px] text-gray-800 font-medium cursor-not-allowed opacity-50"
          aria-disabled="true"
          title={props.selected ?? DESIGN_SYSTEM_NONE}
        >
          <IconPaintPalette size={16} />
          <Show when={props.selected}>
            {(label) => <span class="design-system-trigger-detail truncate">{label()}</span>}
          </Show>
        </span>
      }
    >
      <Kobalte open={open()} onOpenChange={setOpen} modal={false} placement="top-start" gutter={14}>
        <Kobalte.Trigger
          as="button"
          type="button"
          class={`design-system-trigger ${MODEL_TRIGGER_BASE_CLASS} overflow-hidden focus-visible:outline-none max-w-[180px]`}
          data-action="prompt-design-system"
          aria-label={props.selected ?? DESIGN_SYSTEM_NONE}
          title={props.selected ?? DESIGN_SYSTEM_NONE}
        >
          <IconPaintPalette size={16} />
          <Show when={props.selected}>
            {(label) => <span class="design-system-trigger-detail truncate">{label()}</span>}
          </Show>
          <Icon
            name="chevron-down"
            class="design-system-trigger-detail size-3.5 shrink-0 transition-transform duration-150 group-aria-[expanded=true]:-rotate-180"
            style="color: #000"
          />
        </Kobalte.Trigger>
        <Kobalte.Portal>
          <Kobalte.Content
            class="max-w-[320px] flex flex-col px-2 pt-2 pb-2 rounded-md bg-surface-raised-stronger-non-alpha z-50 outline-none overflow-hidden"
            style="box-shadow: 0 4px 12px rgba(0,0,0,0.16)"
          >
            <Kobalte.Title class="sr-only">选择设计系统</Kobalte.Title>
            <ScrollView class="ds-options-scroll">
              <For each={items()}>
                {(item) => (
                  <button
                    type="button"
                    class={`flex w-full items-center h-9 px-3 mb-1 rounded-[6px] text-left text-[14px] leading-[22px] transition-colors ${
                      props.selected === item
                        ? "text-[#0A59F7]"
                        : "text-[#191919] hover:bg-[rgba(0,0,0,0.1)] active:bg-[rgba(0,0,0,0.15)]"
                    }`}
                    title={item ?? DESIGN_SYSTEM_NONE}
                    onClick={() => {
                      props.onSelect?.(item)
                      setOpen(false)
                    }}
                  >
                    <span class="truncate">{item ?? DESIGN_SYSTEM_NONE}</span>
                    <Show when={props.selected === item}>
                      <IconSizeCheckmark size={14} class="ml-auto shrink-0" />
                    </Show>
                  </button>
                )}
              </For>
            </ScrollView>
          </Kobalte.Content>
        </Kobalte.Portal>
      </Kobalte>
    </Show>
  )
}
