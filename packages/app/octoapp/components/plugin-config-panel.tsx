import { Button } from "@opencode-ai/ui/button"
import { Switch } from "@opencode-ai/ui/switch"
import { For, Show, Suspense, createResource, type Component, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import type { useRuntimeComposition } from "@/utils/runtime-composition"
import {
  pluginConfigDraft,
  pluginConfigFields,
  pluginConfigParse,
  type PluginConfigField,
} from "@/utils/plugin-config-schema"

/** One row's live form as DSH described it (`dsh-settings` `SettingsDescriptor`). */
export type RuntimeConfigForm = {
  ns: string
  autoGenerate: boolean
  schema: unknown
  value: unknown
  revision: number
  secrets?: Array<{ path: string[]; set: boolean }>
}

type Runtime = ReturnType<typeof useRuntimeComposition>

const inputClass = "w-full rounded-[4px] border border-[rgba(0,0,0,0.12)] px-2 py-1 text-13-regular"

/**
 * Edit one plugin row's configuration through DSH's own editors.
 *
 * Live fields (the ones the plugin declares volatile) come from DSH's `settings`
 * as a schema-generated form and apply at once. The row's complete raw config is
 * edited as JSON through the config editor. DSH validates every write and
 * refuses what the plugin cannot start with, so the panel shows DSH's reason
 * instead of guessing.
 */
/**
 * `entryId` is the Loader entry id the plugin list reports (`include:<row>`),
 * which the config editor addresses. The live form is keyed differently: by the
 * row's profile patch id (`<row>`), so pass it as `formNs` when the two differ.
 */
type PanelProps = { entryId: string; formNs?: string; directory: string; runtime: Runtime }

export const PluginConfigPanel: Component<PanelProps> = (props) => {
  const language = useLanguage()
  // Its own boundary: the form and raw reads must not re-suspend the plugin
  // panel's boundary (and through it, the app-wide one) when this panel opens.
  return (
    <Suspense
      fallback={
        <div data-plugin-config={props.entryId} class="text-11-regular text-text-weak">
          {language.t("common.loading.ellipsis")}
        </div>
      }
    >
      <ConfigPanelBody entryId={props.entryId} formNs={props.formNs} directory={props.directory} runtime={props.runtime} />
    </Suspense>
  )
}

const ConfigPanelBody: Component<PanelProps> = (props) => {
  const language = useLanguage()
  const t = (key: Parameters<typeof language.t>[0], values?: Record<string, string>) => language.t(key, values)

  const [forms, { refetch: refetchForms }] = createResource(
    () => ({ directory: props.directory }),
    async (source) =>
      (await props.runtime.plugins("config-forms", {}, source.directory)) as { writable: boolean; forms: RuntimeConfigForm[] },
  )
  const [raw, { refetch: refetchRaw }] = createResource(
    () => ({ directory: props.directory, entryId: props.entryId }),
    async (source) =>
      (await props.runtime.plugins("config-raw", { entryId: source.entryId }, source.directory)) as {
        override: Record<string, unknown>
        inherited: Record<string, unknown>
      },
  )

  // `.latest` keeps the app-wide <Suspense> boundary out of this panel: a
  // resource accessor read in JSX would re-suspend it and blank the window.
  const formNs = () => props.formNs ?? props.entryId
  const form = () => forms.latest?.forms?.find((candidate) => candidate.ns === formNs())
  const fields = () => pluginConfigFields(form()?.schema)
  const formValue = () => (form()?.value ?? {}) as Record<string, unknown>
  const secretSet = (field: PluginConfigField) =>
    field.kind === "text" && field.secret && (form()?.secrets ?? []).some((secret) => secret.set && secret.path.join(".") === field.path)

  const [state, setState] = createStore<{
    drafts: Record<string, string>
    invalid: Record<string, boolean>
    rawText: string | undefined
    busy: "form" | "raw" | undefined
    error: string | undefined
    notice: string | undefined
  }>({ drafts: {}, invalid: {}, rawText: undefined, busy: undefined, error: undefined, notice: undefined })

  const draftText = (field: PluginConfigField) => state.drafts[field.path] ?? pluginConfigDraft(field, formValue()).text

  const edit = (field: PluginConfigField, text: string) => {
    setState("drafts", field.path, text)
    setState("invalid", field.path, !pluginConfigParse(field, text, formValue()[field.path]).ok)
  }

  /** Only edited fields travel, so a secret DSH never returned stays untouched. */
  const changedPatch = () => {
    const patch: Record<string, unknown> = {}
    for (const field of fields()) {
      const text = state.drafts[field.path]
      if (text === undefined) continue
      const parsed = pluginConfigParse(field, text, formValue()[field.path])
      if (!parsed.ok) continue
      if (JSON.stringify(parsed.value) === JSON.stringify(formValue()[field.path] ?? null)) continue
      patch[field.path] = parsed.value
    }
    return patch
  }

  const refresh = async (first: "forms" | "raw") => {
    await (first === "forms" ? refetchForms() : refetchRaw())
    await (first === "forms" ? refetchRaw() : refetchForms())
  }

  const saveForm = async () => {
    setState({ busy: "form", error: undefined, notice: undefined })
    try {
      await props.runtime.plugins(
        "config-form-update",
        { ns: formNs(), patch: changedPatch(), revision: form()?.revision },
        props.directory,
      )
      setState("drafts", {})
      setState("notice", t("settings.plugins.config.saved"))
    } catch (error) {
      // A conflict or a refused value: show DSH's reason and re-read the current state.
      setState("error", error instanceof Error ? error.message : String(error))
    }
    await refresh("forms")
    setState("busy", undefined)
  }

  const saveRaw = async () => {
    const parsed = (() => {
      try {
        return JSON.parse(state.rawText ?? JSON.stringify(raw.latest?.override ?? {}, null, 2)) as unknown
      } catch {
        return undefined
      }
    })()
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      setState("error", t("settings.plugins.config.invalidJson"))
      return
    }
    setState({ busy: "raw", error: undefined, notice: undefined })
    try {
      await props.runtime.plugins("config-raw-update", { entryId: props.entryId, config: parsed }, props.directory)
      setState("rawText", undefined)
      setState("notice", t("settings.plugins.config.saved"))
    } catch (error) {
      setState("error", error instanceof Error ? error.message : String(error))
    }
    await refresh("raw")
    setState("busy", undefined)
  }

  const control = (field: PluginConfigField): JSX.Element => {
    const onInput = (text: string) => edit(field, text)
    switch (field.kind) {
      case "boolean":
        return (
          <Switch
            checked={state.drafts[field.path] === "true" || (state.drafts[field.path] === undefined && formValue()[field.path] === true)}
            disabled={forms.latest?.writable === false || state.busy !== undefined}
            onChange={(checked) => edit(field, checked ? "true" : "false")}
            hideLabel
          >
            {field.label}
          </Switch>
        )
      case "select":
        return (
          <select class={inputClass} value={draftText(field)} onChange={(event) => onInput(event.currentTarget.value)}>
            <For each={field.options}>{(option) => <option value={String(option)}>{String(option)}</option>}</For>
          </select>
        )
      case "lines":
      case "json":
        return <textarea class={inputClass} rows={3} spellcheck={false} value={draftText(field)} onInput={(event) => onInput(event.currentTarget.value)} />
      case "number":
        return (
          <input
            class={inputClass}
            type="number"
            value={draftText(field)}
            min={field.min}
            max={field.max}
            step={field.step}
            onInput={(event) => onInput(event.currentTarget.value)}
          />
        )
      default:
        return (
          <input
            class={inputClass}
            type={field.secret ? "password" : "text"}
            value={draftText(field)}
            placeholder={secretSet(field) ? t("settings.plugins.config.secret.set") : undefined}
            onInput={(event) => onInput(event.currentTarget.value)}
          />
        )
    }
  }

  const hasForm = () => fields().length > 0
  // A row the config editor cannot address rejects the read; only a loaded one has a raw section.
  const hasRaw = () => raw.state === "ready" || raw.state === "refreshing"
  const settled = () => !forms.loading && !raw.loading

  return (
    <div data-plugin-config={props.entryId} class="flex flex-col gap-3 rounded-[4px] bg-[rgba(0,0,0,0.03)] p-3">
      <Show when={!settled()}>
        <div class="text-11-regular text-text-weaker">{t("common.loading.ellipsis")}</div>
      </Show>
      <Show when={settled() && !hasForm() && !hasRaw()}>
        <div class="text-11-regular text-text-weaker">{t("settings.plugins.config.none")}</div>
      </Show>

      <Show when={hasForm()}>
        <div class="flex flex-col gap-2">
          <div class="text-12-medium text-text-strong">{t("settings.plugins.config.form.title")}</div>
          <For each={fields()}>
            {(field) => (
              <label class="flex flex-col gap-1">
                <Show when={field.kind !== "boolean"}>
                  <span class="text-11-medium text-text-strong">{field.label}</span>
                </Show>
                <Show when={field.description}>
                  <span class="text-10-regular text-text-weaker">{field.description}</span>
                </Show>
                {control(field)}
                <Show when={state.invalid[field.path]}>
                  <span class="text-10-regular text-[#C62828]">{t("settings.plugins.config.invalidValue")}</span>
                </Show>
              </label>
            )}
          </For>
          <div class="flex items-center gap-2">
            <Button
              size="small"
              disabled={state.busy !== undefined || forms.latest?.writable === false || Object.keys(changedPatch()).length === 0}
              onClick={() => void saveForm()}
            >
              {t("settings.plugins.config.save")}
            </Button>
            <Show when={forms.latest?.writable === false}>
              <span class="text-10-regular text-text-weaker">{t("settings.plugins.config.readonly")}</span>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={hasRaw()}>
        <div class="flex flex-col gap-2">
          <div class="text-12-medium text-text-strong">{t("settings.plugins.config.raw.title")}</div>
          <div class="text-10-regular text-text-weaker">{t("settings.plugins.config.raw.hint")}</div>
          <textarea
            class={inputClass}
            rows={6}
            spellcheck={false}
            value={state.rawText ?? JSON.stringify(raw.latest?.override ?? {}, null, 2)}
            onInput={(event) => setState("rawText", event.currentTarget.value)}
          />
          <div>
            <Button size="small" disabled={state.busy !== undefined} onClick={() => void saveRaw()}>
              {t("settings.plugins.config.raw.save")}
            </Button>
          </div>
        </div>
      </Show>

      <Show when={state.error}>
        <div data-plugin-config-error class="text-11-regular text-[#C62828]">
          {state.error}
        </div>
      </Show>
      <Show when={state.notice}>
        <div data-plugin-config-saved class="text-11-regular text-text-weak">
          {state.notice}
        </div>
      </Show>
    </div>
  )
}
