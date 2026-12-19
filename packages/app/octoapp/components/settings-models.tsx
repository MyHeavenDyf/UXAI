import { useFilteredList } from "@opencode-ai/ui/hooks"
// import { Button } from "@opencode-ai/ui/button"
import { ProviderIcon } from "@opencode-ai/ui/provider-icon"
import { Switch } from "@opencode-ai/ui/switch"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { TextField } from "@opencode-ai/ui/text-field"
import { createMemo, type Component, For, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import { SettingsList } from "./settings-list"
import { modelListSorting } from "@/utils/provider-sort"
import { useGlobalSync } from "@/context/global-sync"
import { showToast } from "@opencode-ai/ui/toast"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]

const ListEmptyState: Component<{ message: string; filter: string }> = (props) => {
  return (
    <div class="flex flex-col items-center justify-center py-12 text-center">
      <span class="text-14-regular text-text-weak">{props.message}</span>
      <Show when={props.filter}>
        <span class="text-14-regular text-text-strong mt-1">&quot;{props.filter}&quot;</span>
      </Show>
    </div>
  )
}

export const SettingsModels: Component = () => {
  const language = useLanguage()
  const models = useModels()
  const sync = useGlobalSync()
  const routing = () => sync.data.config.modelRouting
  const saveRouting = (patch: { failoverEnabled?: boolean; idleTimeoutMs?: number }) =>
    sync.updateConfig({ modelRouting: { ...routing(), ...patch } }).catch((error: unknown) => {
      showToast({ title: "自动选模设置保存失败", description: error instanceof Error ? error.message : String(error) })
    })
  const modelItems = createMemo(() => models.list())

  const list = useFilteredList<ModelItem>({
    items: (_filter) => modelItems(),
    key: (x) => `${x.provider.id}:${x.id}`,
    filterKeys: ["provider.name", "name", "id"],
    ...modelListSorting(),
  })

  return (
    <div data-settings-models class="flex flex-col h-full min-h-0 overflow-y-auto pb-10 sm:pb-10">
      <Show when={routing()?.enabled !== false && (routing()?.allowedModels?.length ?? 0) > 0}>
        <div class="flex flex-col gap-3 py-4">
          <Switch checked={routing()?.failoverEnabled !== false} onChange={(failoverEnabled) => void saveRouting({ failoverEnabled })}>
            Auto 超时自动切换
          </Switch>
          <label class="flex items-center justify-between gap-3 text-13-regular">
            <span>无响应等待时间（15–600 秒，仅 Auto 生效）</span>
            <input aria-label="Auto 无响应等待秒数" type="number" min="15" max="600" step="1"
              class="w-24 rounded border border-border-base px-2 py-1"
              value={(routing()?.idleTimeoutMs ?? 60_000) / 1000}
              onChange={(event) => {
                const seconds = Number(event.currentTarget.value)
                if (!Number.isInteger(seconds) || seconds < 15 || seconds > 600) {
                  event.currentTarget.value = String((routing()?.idleTimeoutMs ?? 60_000) / 1000)
                  return
                }
                void saveRouting({ idleTimeoutMs: seconds * 1000 })
              }} />
          </label>
        </div>
      </Show>
      <div class="sticky top-0 z-10" style="background: linear-gradient(to bottom, #fff calc(100% - 12px), transparent);">
        <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px", padding: "12px 0" }}>
          <div style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)", "font-weight": "bold" }}>
            {language.t("settings.models.title")}
          </div>
          {/* <Button
            size="small"
            variant="secondary"
            disabled={models.remote.loading()}
            onClick={() => void models.remote.refresh()}
          >
            {models.remote.loading() ? "刷新中" : "刷新"}
          </Button> */}
        </div>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", padding: "12px 16px", background: "rgba(0, 0, 0, 0.03)", "border-radius": "8px", "margin-bottom": "12px" }}>
          <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
          <TextField
            variant="ghost"
            type="text"
            value={list.filter()}
            onChange={list.onInput}
            placeholder={language.t("dialog.model.search.placeholder")}
            spellcheck={false}
            autocorrect="off"
            autocomplete="off"
            autocapitalize="off"
            class="flex-1"
          />
          <Show when={list.filter()}>
            <IconButton icon="circle-x" variant="ghost" onClick={list.clear} />
          </Show>
        </div>
      </div>

      <div class="flex flex-col gap-8">
        <Show
          when={list.flat().length > 0}
          fallback={<ListEmptyState message={language.t("dialog.model.empty")} filter={list.filter()} />}
        >
          <For each={list.grouped.latest}>
              {(group) => (
                  <div class="flex flex-col gap-1">
                    <div style={{ display: "flex", "align-items": "center", gap: "12px", "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)", "font-weight": "bold", padding: "12px 0" }}>
                      <ProviderIcon id={group.category} class="size-5 shrink-0 icon-strong-base" />
                      <span>{group.items[0].provider.name}</span>
                    </div>
                  <SettingsList>
                    <For each={group.items}>
                      {(item) => {
                        const key = { providerID: item.provider.id, modelID: item.id }
                        return (
                          <div style={{ display: "flex", "flex-wrap": "wrap", "align-items": "center", "justify-content": "space-between", gap: "4px", padding: "12px 16px", background: "rgba(0, 0, 0, 0.03)", "border-radius": "8px" }}>
                            <div style={{ "min-width": 0, display: "flex", "align-items": "center", gap: "8px" }}>
                              <span style={{ "font-size": "14px", "line-height": "22px", color: "rgba(0, 0, 0, 0.9)" }}>{item.name}</span>
                              {item.isExternal ? <span class="shrink-0 w-[40px] h-[20px] inline-flex items-center justify-center rounded-[2px] bg-[#fef5e8] text-[12px] text-[#191919]">{language.t("model.tag.external")}</span> : null}
                            </div>
                            <div style={{ "flex-shrink": 0 }}>
                              <Tooltip
                                inactive={!models.apiKeyMissing(key)}
                                value={language.t("provider.apiKey.missing")}
                                placement="top"
                              >
                                <div class="inline-flex" tabIndex={models.apiKeyMissing(key) ? 0 : undefined}>
                                  <Switch
                                    disabled={models.apiKeyMissing(key)}
                                    checked={models.visible(key)}
                                    onChange={(checked) => {
                                      models.setVisibility(key, checked)
                                    }}
                                    hideLabel
                                  >
                                    {item.name}
                                  </Switch>
                                </div>
                              </Tooltip>
                            </div>
                          </div>
                        )
                      }}
                    </For>
                  </SettingsList>
                </div>
              )}
          </For>
        </Show>
      </div>
    </div>
  )
}
