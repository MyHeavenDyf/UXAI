const PROVIDER_ID = /^[a-z0-9][a-z0-9-_]*$/
const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"
const CUSTOM_PROVIDER_MARKER = "__octo_custom_provider"
const MODALITY_KEYS = new Set(["input", "output"])
const MODALITY_VALUES = new Set(["text", "audio", "image", "video", "pdf"])
type ModalityValue = "text" | "audio" | "image" | "video" | "pdf"

type Translator = (key: string, vars?: Record<string, string | number | boolean>) => string

export type ModelErr = {
  id?: string
  name?: string
  limit?: string
  variants?: string
  modalities: ModalityErr[]
}

export type HeaderErr = {
  key?: string
  value?: string
}

export type ModalityErr = {
  key?: string
  value?: string
}

export type ModalityRow = {
  row: string
  key: string
  value: string
  err: ModalityErr
}

export type ModelRow = {
  row: string
  id: string
  name: string
  reasoning?: boolean
  variants?: string
  limit?: { context: string; input: string; output: string }
  modalities: ModalityRow[]
  err: ModelErr
}

export type HeaderRow = {
  row: string
  key: string
  value: string
  err: HeaderErr
}

export type FormState = {
  providerID: string
  name: string
  baseURL: string
  apiKey: string
  models: ModelRow[]
  headers: HeaderRow[]
  err: {
    providerID?: string
    name?: string
    baseURL?: string
  }
}

type ValidateArgs = {
  form: FormState
  t: Translator
  disabledProviders: string[]
  existingProviderIDs: Set<string>
  editingProviderID?: string
}

const parseJson = (input: string) => {
  try {
    return JSON.parse(input) as unknown
  } catch {
    return
  }
}

export function parseModelVariants(input: string) {
  const parsed = parseJson(input)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return
  if (
    !Object.entries(parsed).every(
      ([key, value]) =>
        key.trim() &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        (!("disabled" in value) || typeof value.disabled === "boolean"),
    )
  )
    return
  return parsed as Record<string, Record<string, unknown>>
}

export function hasImageInput(rows: ModalityRow[]) {
  return rows.some((item) => {
    const value = parseJson(item.value)
    return item.key.trim() === "input" && Array.isArray(value) && value.includes("image")
  })
}

export function setImageInput(rows: ModalityRow[], checked: boolean) {
  if (!checked) return []
  const input = rows.find((item) => item.key.trim() === "input")
  const parsed = input ? parseJson(input.value) : undefined
  const values = Array.isArray(parsed) ? parsed : ["text"]
  const next = [...new Set([...values, "image"])]
  return [
    ...rows.filter((item) => item.key.trim() !== "input"),
    modalityRow("input", JSON.stringify(next.length ? next : ["text"])),
    ...(!rows.some((item) => item.key.trim() === "output") ? [modalityRow("output", '["text"]')] : []),
  ]
}

export function validateCustomProvider(input: ValidateArgs) {
  const providerID = input.form.providerID.trim()
  const name = input.form.name.trim()
  const baseURL = input.form.baseURL.trim()
  const apiKey = input.form.apiKey.trim()

  const env = apiKey.match(/^\{env:([^}]+)\}$/)?.[1]?.trim()
  const key = apiKey && !env ? apiKey : undefined

  const idError = !providerID
    ? input.t("provider.custom.error.providerID.required")
    : !PROVIDER_ID.test(providerID)
      ? input.t("provider.custom.error.providerID.format")
      : undefined

  const nameError = !name ? input.t("provider.custom.error.name.required") : undefined
  const urlError = !baseURL
    ? input.t("provider.custom.error.baseURL.required")
    : !/^https?:\/\//.test(baseURL)
      ? input.t("provider.custom.error.baseURL.format")
      : undefined

  const disabled = input.disabledProviders.includes(providerID)
  const existsError = idError
    ? undefined
    : input.existingProviderIDs.has(providerID) && !disabled && providerID !== input.editingProviderID
      ? input.t("provider.custom.error.providerID.exists")
      : undefined

  const seenModels = new Set<string>()
  const models = input.form.models.map((m) => {
    const id = m.id.trim()
    const idError = !id
      ? input.t("provider.custom.error.required")
      : seenModels.has(id)
        ? input.t("provider.custom.error.duplicate")
        : (() => {
            seenModels.add(id)
            return undefined
          })()
    const nameError = !m.name.trim() ? input.t("provider.custom.error.required") : undefined
    const seenModalities = new Set<string>()
    const modalities = m.modalities.map((item) => {
      const key = item.key.trim()
      const value = item.value.trim()
      const parsed = parseJson(value)
      const keyError = !key
        ? input.t("provider.custom.error.required")
        : !MODALITY_KEYS.has(key)
          ? input.t("provider.custom.error.modalities.key")
          : seenModalities.has(key)
            ? input.t("provider.custom.error.duplicate")
            : (() => {
                seenModalities.add(key)
                return undefined
              })()
      const valueError = !value
        ? input.t("provider.custom.error.required")
        : !Array.isArray(parsed)
          ? input.t("provider.custom.error.modalities.array")
          : parsed.length === 0
            ? input.t("provider.custom.error.modalities.empty")
            : parsed.some((value) => typeof value !== "string" || !MODALITY_VALUES.has(value))
              ? input.t("provider.custom.error.modalities.value")
              : new Set(parsed).size !== parsed.length
                ? input.t("provider.custom.error.duplicate")
                : undefined
      return { key: keyError, value: valueError }
    })
    const missingModalities =
      m.modalities.length > 0 && (!seenModalities.has("input") || !seenModalities.has("output"))
        ? input.t("provider.custom.error.modalities.required")
        : undefined
    if (missingModalities) {
      modalities[0] = { ...modalities[0], key: missingModalities }
    }
    const limitError = Object.entries(m.limit ?? {}).some(
      ([, value]) => value.trim() && (!Number.isSafeInteger(Number(value)) || Number(value) <= 0),
    )
      ? input.t("provider.custom.error.limit.number")
      : m.limit?.context.trim() &&
          [m.limit.input, m.limit.output].some((value) => value.trim() && Number(value) > Number(m.limit!.context))
        ? input.t("provider.custom.error.limit.context")
        : undefined
    const variantsError =
      m.variants?.trim() && !parseModelVariants(m.variants) ? input.t("provider.custom.error.variants") : undefined
    return {
      id: idError,
      name: nameError,
      modalities,
      ...(limitError ? { limit: limitError } : {}),
      ...(variantsError ? { variants: variantsError } : {}),
    }
  })
  const modelsValid = models.every(
    (m) => !m.id && !m.name && !m.limit && !m.variants && m.modalities.every((item) => !item.key && !item.value),
  )
  const modelConfig = Object.fromEntries(
    input.form.models.map((m) => {
      const modalities = Object.fromEntries(
        m.modalities.map((item) => [item.key.trim(), parseJson(item.value.trim())]),
      ) as { input: ModalityValue[]; output: ModalityValue[] }
      return [
        m.id.trim(),
        {
          name: m.name.trim(),
          ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
          ...(m.variants?.trim() ? { variants: parseModelVariants(m.variants) } : {}),
          ...(Object.values(m.limit ?? {}).some((value) => value.trim())
            ? {
                limit: Object.fromEntries(
                  Object.entries(m.limit ?? {})
                    .filter(([, value]) => value.trim())
                    .map(([key, value]) => [key, Number(value)]),
                ),
              }
            : {}),
          ...(m.modalities.length > 0 ? { modalities } : {}),
        },
      ]
    }),
  )

  const seenHeaders = new Set<string>()
  const headers = input.form.headers.map((h) => {
    const key = h.key.trim()
    const value = h.value.trim()

    if (!key && !value) return {}
    const keyError = !key
      ? input.t("provider.custom.error.required")
      : seenHeaders.has(key.toLowerCase())
        ? input.t("provider.custom.error.duplicate")
        : (() => {
            seenHeaders.add(key.toLowerCase())
            return undefined
          })()
    const valueError = !value ? input.t("provider.custom.error.required") : undefined
    return { key: keyError, value: valueError }
  })
  const headersValid = headers.every((h) => !h.key && !h.value)
  const headerConfig = Object.fromEntries(
    input.form.headers
      .map((h) => ({ key: h.key.trim(), value: h.value.trim() }))
      .filter((h) => !!h.key && !!h.value)
      .map((h) => [h.key, h.value]),
  )

  const err = {
    providerID: idError ?? existsError,
    name: nameError,
    baseURL: urlError,
  }

  const ok = !idError && !existsError && !nameError && !urlError && modelsValid && headersValid
  if (!ok) return { err, models, headers }

  return {
    err,
    models,
    headers,
    result: {
      providerID,
      name,
      key,
      config: {
        npm: OPENAI_COMPATIBLE,
        name,
        ...(env ? { env: [env] } : {}),
        options: {
          baseURL,
          [CUSTOM_PROVIDER_MARKER]: true,
          ...(Object.keys(headerConfig).length ? { headers: headerConfig } : {}),
        },
        models: modelConfig,
      },
    },
  }
}

let row = 0

const nextRow = () => `row-${row++}`

export const modelRow = (model?: {
  id: string
  name?: string
  reasoning?: boolean
  variants?: Record<string, unknown>
}): ModelRow => ({
  row: nextRow(),
  id: model?.id ?? "",
  name: model?.name ?? model?.id ?? "",
  ...(model?.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
  ...(model?.variants !== undefined ? { variants: JSON.stringify(model.variants, null, 2) } : {}),
  modalities: [],
  err: { modalities: [] },
})
export const headerRow = (): HeaderRow => ({ row: nextRow(), key: "", value: "", err: {} })
export const modalityRow = (key = "", value = ""): ModalityRow => ({
  row: nextRow(),
  key,
  value,
  err: {},
})
