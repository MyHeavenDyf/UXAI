import { octoLog } from "@/utils/octo-log"
import { Popover as Kobalte } from "@kobalte/core/popover"
import { Component, ComponentProps, createEffect, createMemo, For, JSX, on, Show, ValidComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocal } from "@/context/local"
import { getReasoningLabel, getReasoningOptions } from "@/context/model-variant"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import { Dialog } from "@opencode-ai/ui/dialog"
import { List } from "@opencode-ai/ui/list"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { ModelTooltip } from "./model-tooltip"
import {
  ModelStatusDot,
  ModelStatusProviderHeader,
  ModelStatusRefreshButton,
  ModelStatusTooltipLine,
} from "./model-status-indicator"
import { useLanguage } from "@/context/language"
import { StudioVideoRiskDialog } from "@/pages/studio/studio-video-risk-dialog"
import { Portal } from "solid-js/web"
import { modelListSorting, modelProviderGrouping } from "@/utils/provider-sort"
import "./model-selector.css"

type ModelState = ReturnType<typeof useLocal>["model"]

type RiskModel = { id: string; provider: { id: string }; isExternal?: boolean }

const isExternalModel = (x: { isExternal?: boolean }) => !!x.isExternal

type RiskStore = { open: boolean; pending: RiskModel | undefined }

function MenuCheckmark() {
  return (
    <svg data-slot="model-selector-check" width="16" height="16" viewBox="104 102 16 16" fill="none" aria-hidden="true">
      <path
        d="M110.333 114.127C110.516 114.127 110.693 114.093 110.867 114.027C111.036 113.955 111.185 113.855 111.313 113.727L118.353 106.72C118.447 106.622 118.493 106.504 118.493 106.367C118.493 106.229 118.447 106.111 118.353 106.013C118.256 105.907 118.138 105.853 118 105.853C117.862 105.853 117.74 105.907 117.633 106.013L110.593 113.027C110.518 113.098 110.431 113.133 110.333 113.133C110.24 113.133 110.156 113.098 110.08 113.027L106.353 109.327C106.256 109.22 106.138 109.169 106 109.173C105.862 109.182 105.745 109.233 105.647 109.327C105.54 109.424 105.487 109.542 105.487 109.68C105.487 109.818 105.54 109.935 105.647 110.033L109.373 113.727C109.502 113.855 109.649 113.955 109.813 114.027C109.982 114.093 110.156 114.127 110.333 114.127Z"
        fill="currentColor"
      />
    </svg>
  )
}

const ModelList: Component<{
  provider?: string
  class?: string
  onSelect: () => void
  onExternalRisk?: (model: RiskModel) => void
  action?: JSX.Element
  header?: JSX.Element
  model?: ModelState
  search?: boolean
  submenu?: boolean
  groupHeader?: (group: { category: string; items: unknown[] }) => JSX.Element | null
}> = (props) => {
  const model = props.model ?? useLocal().model
  const language = useLanguage()

  const models = createMemo(() =>
    model
      .list()
      .filter((m) => model.visible({ modelID: m.id, providerID: m.provider.id }))
      .filter((m) => (props.provider ? m.provider.id === props.provider : true)),
  )

  const confirmSelect = (x: RiskModel | undefined) => {
    octoLog("[model-select] confirmSelect", x?.id, "isExternal=", x?.isExternal)
    model.set(x ? { modelID: x.id, providerID: x.provider.id } : undefined, {
      recent: true,
      enable: true,
    })
    props.onSelect()
  }

  const list = (
    <List
      class={`flex-1 min-h-0 [&_[data-slot=list-scroll]]:flex-1 [&_[data-slot=list-scroll]]:min-h-0 ${props.class ?? ""}`}
      search={
        props.search ?? {
          placeholder: language.t("dialog.model.search.placeholder"),
          autofocus: true,
          action: (
            <div class="flex items-center gap-1">
              {props.action}
              <ModelStatusRefreshButton />
            </div>
          ),
        }
      }
      groupHeader={
        props.groupHeader ??
        ((group) => (
          <ModelStatusProviderHeader
            name={modelProviderGrouping.groupHeader(group as never)}
            providerID={group.category}
          />
        ))
      }
      emptyMessage={language.t("dialog.model.empty")}
      key={(x) => `${x.provider.id}:${x.id}`}
      items={models}
      current={model.current()}
      filterKeys={["provider.name", "name", "id"]}
      {...modelListSorting()}
      itemWrapper={(item, node) => (
        <Tooltip
          class="w-full"
          placement="right-start"
          gutter={12}
          value={
            <>
              <ModelTooltip model={item} />
              <ModelStatusTooltipLine providerID={item.provider.id} modelID={item.id} />
            </>
          }
        >
          {node}
        </Tooltip>
      )}
      onSelect={(x) => {
        octoLog(
          "[model-select] onSelect",
          x?.id,
          "isExternal=",
          x?.isExternal,
          "isExt=",
          x ? isExternalModel(x) : false,
        )
        if (x && isExternalModel(x)) {
          props.onExternalRisk?.(x)
          return
        }
        confirmSelect(x)
      }}
    >
      {(i) => (
        <>
          <div class={`min-w-0 flex-1 flex items-center gap-2 ${props.submenu ? "" : "text-13-regular"}`}>
            <ModelStatusDot providerID={i.provider.id} modelID={i.id} />
            <span class="truncate">{i.name}</span>
            {i.isExternal ? (
              <span class="ml-[6px] shrink-0 w-[40px] h-[20px] inline-flex items-center justify-center rounded-[2px] bg-[#fef5e8] text-[12px] text-[#191919]">
                {language.t("model.tag.external")}
              </span>
            ) : null}
          </div>
          <Show when={props.submenu && model.current()?.id === i.id && model.current()?.provider.id === i.provider.id}>
            <MenuCheckmark />
          </Show>
        </>
      )}
    </List>
  )

  // 子菜单没有搜索框(action 区),单独给一个刷新入口。
  if (props.search === false)
    return (
      <div class="flex flex-col min-h-0 flex-1">
        <div data-slot="model-status-toolbar" class="flex items-center justify-end gap-1 px-2 pt-1">
          <ModelStatusRefreshButton />
        </div>
        {props.header}
        {list}
      </div>
    )

  return list
}

type ModelSelectorTriggerProps = Omit<ComponentProps<typeof Kobalte.Trigger>, "as" | "ref">
type Dismiss = "escape" | "outside" | "select" | "manage" | "provider"

type RiskDialogComponent = Component<{ onCancel: () => void; onConfirm: () => void }>

function NetworkRiskDialog(props: {
  open: boolean
  onCancel: () => void
  onConfirm: () => void
  Dialog?: RiskDialogComponent
}) {
  const Dialog = props.Dialog ?? StudioVideoRiskDialog
  return (
    <Show when={props.open}>
      <Portal>
        <Dialog onCancel={props.onCancel} onConfirm={props.onConfirm} />
      </Portal>
    </Show>
  )
}

export const MODEL_TRIGGER_BASE_CLASS =
  "flex items-center gap-1.5 min-w-0 bg-[#f3f3f3] hover:bg-[#e8e8e8] active:bg-[#dedede] transition-colors px-3 py-1.5 rounded-full text-[13px] text-gray-800 font-medium group"

export function ModelTriggerLabel(props: { model?: ModelState; nameStyle?: string }) {
  const model = props.model ?? useLocal().model
  const language = useLanguage()
  const current = () => model.current()
  return (
    <>
      <span class="truncate" style={props.nameStyle}>
        {current()?.name ?? "选择模型"}
      </span>
      {current()?.isExternal ? (
        <span class="ml-[2px] shrink-0 w-[40px] h-[20px] inline-flex items-center justify-center rounded-[2px] bg-[#fef5e8] text-[12px] text-[#191919]">
          {language.t("model.tag.external")}
        </span>
      ) : null}
      <Icon
        name="chevron-down"
        class="size-3.5 shrink-0 transition-transform duration-150 group-aria-[expanded=true]:-rotate-180"
        style="color: #000"
      />
    </>
  )
}

export function ModelSelectorPopover(props: {
  provider?: string
  model?: ModelState
  children?: JSX.Element
  triggerAs?: ValidComponent
  triggerProps?: ModelSelectorTriggerProps
  closeWhen?: boolean
  onOpen?: () => void
  onClose?: (cause: "escape" | "select") => void
  onModelSelect?: (model: { modelId: string; providerId: string; isExternal: boolean }) => void
  riskDialog?: RiskDialogComponent
  /** M13: an optional root-session Teams control rendered in the same menu. */
  teamControl?: JSX.Element
}) {
  const [store, setStore] = createStore<{
    open: boolean
    dismiss: Dismiss | null
    submenu: "model" | "thinking" | null
  }>({
    open: false,
    dismiss: null,
    submenu: null,
  })
  const [risk, setRisk] = createStore<RiskStore>({ open: false, pending: undefined })

  const close = (dismiss: Dismiss) => {
    setStore("submenu", null)
    setStore("dismiss", dismiss)
    setStore("open", false)
  }

  createEffect(
    on(
      () => props.closeWhen,
      (shouldClose) => {
        if (shouldClose && store.open) close("outside")
      },
    ),
  )

  const language = useLanguage()
  const model = props.model ?? useLocal().model
  const reasoningOptions = createMemo(() => getReasoningOptions(model.variant.list()))
  const reasoningLabel = () => getReasoningLabel(model.variant.current())

  return (
    <>
      <Kobalte
        open={store.open}
        onOpenChange={(next) => {
          if (next) {
            setStore("dismiss", null)
            props.onOpen?.()
          }
          setStore("open", next)
        }}
        modal={false}
        placement="top-start"
        gutter={8}
      >
        <Kobalte.Trigger as={props.triggerAs ?? "div"} {...props.triggerProps}>
          {props.children}
        </Kobalte.Trigger>
        <Kobalte.Portal>
          <Kobalte.Content
            data-component="model-selector-menu"
            class="z-50 outline-none"
            style="box-shadow: 0 4px 12px rgba(0,0,0,0.16)"
            onEscapeKeyDown={(event) => {
              close("escape")
              event.preventDefault()
              event.stopPropagation()
            }}
            onPointerDownOutside={(event) => {
              if (risk.open) {
                event.preventDefault()
                return
              }
              close("outside")
            }}
            onFocusOutside={() => {
              if (risk.open) return
              close("outside")
            }}
            onCloseAutoFocus={(event) => {
              const dismiss = store.dismiss
              if (dismiss === "outside") event.preventDefault()
              if (dismiss === "escape" || dismiss === "select") {
                event.preventDefault()
                props.onClose?.(dismiss)
              }
              setStore("dismiss", null)
            }}
          >
            <Kobalte.Title class="sr-only">{language.t("dialog.model.select.title")}</Kobalte.Title>
            <For each={["model", "thinking"] as const}>
              {(item) => (
                <Kobalte
                  open={store.submenu === item}
                  onOpenChange={(open) => setStore("submenu", open ? item : null)}
                  modal={false}
                  placement="right-end"
                  gutter={8}
                >
                  <Kobalte.Trigger
                    data-slot="model-selector-row"
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowRight") return
                      event.preventDefault()
                      setStore("submenu", item)
                    }}
                  >
                    <span>{item === "model" ? "模型" : "深度思考"}</span>
                    <span
                      data-slot="model-selector-value"
                      title={item === "model" ? model.current()?.name : reasoningLabel()}
                    >
                      {item === "model" ? (model.current()?.name ?? "选择模型") : reasoningLabel()}
                    </span>
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <path
                        d="M5.61667 6.08333C5.87222 6.08333 6.09167 5.98889 6.275 5.8L11.0583 1.08333C11.175 0.961111 11.2333 0.813889 11.2333 0.641666C11.2333 0.469444 11.175 0.316666 11.0583 0.183333C10.9361 0.0611109 10.7889 0 10.6167 0C10.4444 0 10.2917 0.0611109 10.1583 0.183333L5.61667 4.7L1.05833 0.183333C0.936111 0.0611109 0.788889 0 0.616666 0C0.444444 0 0.297222 0.0611109 0.175 0.183333C0.0583332 0.316666 0 0.469444 0 0.641666C0 0.813889 0.0583332 0.961111 0.175 1.08333L4.95833 5.8C5.14167 5.98889 5.36111 6.08333 5.61667 6.08333Z"
                        fill="currentColor"
                        transform="matrix(0,-1,1,0,6.958,15.6166)"
                      />
                    </svg>
                  </Kobalte.Trigger>
                  <Kobalte.Portal>
                    <Kobalte.Content
                      data-component="model-selector-submenu"
                      data-kind={item}
                      class="z-50 outline-none"
                      style="box-shadow: 0 4px 12px rgba(0,0,0,0.16)"
                      onEscapeKeyDown={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        setStore("submenu", null)
                      }}
                      onPointerDownOutside={(event) => {
                        if (risk.open) event.preventDefault()
                      }}
                      onFocusOutside={(event) => {
                        if (risk.open) event.preventDefault()
                      }}
                    >
                      <Kobalte.Title class="sr-only">{item === "model" ? "模型" : "深度思考"}</Kobalte.Title>
                      <Show
                        when={item === "model"}
                        fallback={
                          <For
                            each={reasoningOptions()}
                            fallback={<span class="px-2 py-2 text-xs text-text-weak">当前模型无可选深度思考档位</span>}
                          >
                            {(level) => (
                              <button
                                type="button"
                                data-slot="model-selector-option"
                                disabled={!level.variant}
                                title={!level.variant ? "当前模型不支持此深度思考档位" : undefined}
                                aria-pressed={!!level.variant && reasoningLabel() === level.label}
                                onClick={() => {
                                  if (!level.variant) return
                                  model.variant.set(level.variant)
                                  setStore("submenu", null)
                                }}
                              >
                                <span>{level.label}</span>
                                <Show when={!!level.variant && reasoningLabel() === level.label}>
                                  <MenuCheckmark />
                                </Show>
                              </button>
                            )}
                          </For>
                        }
                      >
                        <ModelList
                          header={
                            <Show when={!props.provider && model.autoEnabled()}>
                              <button
                                type="button"
                                data-slot="model-selector-option"
                                data-kind="auto"
                                hidden
                                disabled={!model.autoAvailable()}
                                aria-pressed={model.current()?.provider.id === "auto" && model.current()?.id === "auto"}
                                onClick={() => {
                                  if (!model.autoAvailable()) return
                                  model.set({ providerID: "auto", modelID: "auto" })
                                  props.onModelSelect?.({ providerId: "auto", modelId: "auto", isExternal: false })
                                  setStore("submenu", null)
                                }}
                              >
                                <span>{model.autoLabel()}</span>
                                <span
                                  data-slot="model-selector-option-subtitle"
                                  style="font-size: 12px; line-height: 16px; color: rgba(0, 0, 0, 0.6)"
                                >
                                  根据状态自动匹配模型
                                </span>
                                <Show when={model.current()?.provider.id === "auto" && model.current()?.id === "auto"}>
                                  <MenuCheckmark />
                                </Show>
                              </button>
                              <div role="separator" hidden class="mx-2 my-1 border-t border-border-weak-base" />
                            </Show>
                          }
                          provider={props.provider}
                          model={props.model}
                          onSelect={() => {
                            const selected = model.current()
                            if (selected)
                              props.onModelSelect?.({
                                modelId: selected.id,
                                providerId: selected.provider.id,
                                isExternal: isExternalModel(selected),
                              })
                            setStore("submenu", null)
                          }}
                          onExternalRisk={(x) => {
                            setRisk("pending", x)
                            setRisk("open", true)
                          }}
                          search={false}
                          submenu
                          groupHeader={() => null}
                        />
                      </Show>
                    </Kobalte.Content>
                  </Kobalte.Portal>
                </Kobalte>
              )}
            </For>
            {props.teamControl}
          </Kobalte.Content>
        </Kobalte.Portal>
      </Kobalte>
      <NetworkRiskDialog
        open={risk.open}
        Dialog={props.riskDialog}
        onCancel={() => {
          setRisk("open", false)
          setRisk("pending", undefined)
          setStore("submenu", null)
        }}
        onConfirm={() => {
          setRisk("open", false)
          const pending = risk.pending
          if (pending) {
            model.set({ modelID: pending.id, providerID: pending.provider.id }, { recent: true, enable: true })
            props.onModelSelect?.({ modelId: pending.id, providerId: pending.provider.id, isExternal: true })
          }
          setRisk("pending", undefined)
          setStore("submenu", null)
        }}
      />
    </>
  )
}

export const DialogSelectModel: Component<{ provider?: string; model?: ModelState }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const model = props.model ?? useLocal().model
  const [risk, setRisk] = createStore<RiskStore>({ open: false, pending: undefined })

  const provider = () => {
    void import("./dialog-select-provider").then((x) => {
      dialog.show(() => <x.DialogSelectProvider />)
    })
  }

  const manage = () => {
    void import("./dialog-manage-models").then((x) => {
      dialog.show(() => <x.DialogManageModels />)
    })
  }

  return (
    <Dialog
      title={language.t("dialog.model.select.title")}
      action={
        <Button class="h-7 -my-1 text-14-medium" icon="plus-small" tabIndex={-1} onClick={provider}>
          {language.t("command.provider.connect")}
        </Button>
      }
    >
      <ModelList
        provider={props.provider}
        model={props.model}
        onSelect={() => dialog.close()}
        onExternalRisk={(x) => {
          setRisk("pending", x)
          setRisk("open", true)
        }}
      />
      <Button variant="ghost" class="ml-3 mt-5 mb-6 text-text-base self-start" onClick={manage}>
        {language.t("dialog.model.manage")}
      </Button>
      <NetworkRiskDialog
        open={risk.open}
        onCancel={() => {
          setRisk("open", false)
          setRisk("pending", undefined)
          dialog.close()
        }}
        onConfirm={() => {
          setRisk("open", false)
          const pending = risk.pending
          if (pending) {
            model.set({ modelID: pending.id, providerID: pending.provider.id }, { recent: true, enable: true })
          }
          setRisk("pending", undefined)
          dialog.close()
        }}
      />
    </Dialog>
  )
}
