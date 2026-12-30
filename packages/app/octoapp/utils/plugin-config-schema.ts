/**
 * Reads the form DSH describes for one plugin row.
 *
 * DSH serializes a plugin's Config as a schemastery envelope: `{ uid, refs }`
 * where `refs[uid]` is the root object and every `dict` entry points at another
 * ref by id. The form DSH's `settings.describe()` returns is already projected
 * to the live fields (the ones that apply without restarting the row) and drops
 * their `volatile` markers; a raw `schema.toJSON()` keeps every field with the
 * markers on the live ones. Either way the result is the live fields.
 */
export type PluginConfigField =
  | { kind: "text"; path: string; label: string; description?: string; secret: boolean }
  | { kind: "number"; path: string; label: string; description?: string; min?: number; max?: number; step?: number }
  | { kind: "boolean"; path: string; label: string; description?: string }
  | { kind: "select"; path: string; label: string; description?: string; options: Array<string | number | boolean> }
  | { kind: "lines"; path: string; label: string; description?: string }
  | { kind: "json"; path: string; label: string; description?: string }

type SchemaRef = {
  type?: string
  meta?: Record<string, unknown>
  value?: unknown
  list?: unknown[]
  inner?: unknown
  dict?: Record<string, unknown>
}

type SchemaEnvelope = { uid?: unknown; refs?: Record<string, SchemaRef | undefined> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function scalarOptions(ref: SchemaRef, refs: Record<string, SchemaRef | undefined>): Array<string | number | boolean> | undefined {
  if (!Array.isArray(ref.list)) return undefined
  const options: Array<string | number | boolean> = []
  for (const id of ref.list) {
    const option = refs[String(id)]
    if (!option || option.type !== "const") return undefined
    const { value } = option
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined
    options.push(value)
  }
  return options
}

function fieldOf(key: string, ref: SchemaRef, refs: Record<string, SchemaRef | undefined>, projected: boolean): PluginConfigField | undefined {
  const meta = ref.meta ?? {}
  // A live field owns a fixed object path; DSH refuses nested live fields.
  if (!projected && meta.volatile !== true) return undefined
  const label = key
  const description = typeof meta.description === "string" ? meta.description : undefined
  const base = { path: key, label, ...(description === undefined ? {} : { description }) }
  switch (ref.type) {
    case "string":
      return { kind: "text", ...base, secret: meta.role === "secret" }
    case "number": {
      const min = typeof meta.min === "number" ? meta.min : undefined
      const max = typeof meta.max === "number" ? meta.max : undefined
      const step = typeof meta.step === "number" ? meta.step : undefined
      return { kind: "number", ...base, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(step === undefined ? {} : { step }) }
    }
    case "boolean":
      return { kind: "boolean", ...base }
    case "union": {
      const options = scalarOptions(ref, refs)
      return options === undefined ? { kind: "json", ...base } : { kind: "select", ...base, options }
    }
    case "array": {
      const inner = refs[String(ref.inner)]
      const scalar = inner?.type === "string" || inner?.type === "number" || inner?.type === "boolean"
      return scalar ? { kind: "lines", ...base } : { kind: "json", ...base }
    }
    default:
      return { kind: "json", ...base }
  }
}

/**
 * The live fields of one row's Config, in declaration order. Unknown shapes
 * become raw JSON fields.
 */
export function pluginConfigFields(schema: unknown): PluginConfigField[] {
  if (!isRecord(schema)) return []
  const envelope = schema as SchemaEnvelope
  const refs = envelope.refs ?? {}
  const root = refs[String(envelope.uid)]
  if (!root || !isRecord(root.dict)) return []
  // A projected form carries no markers and lists live fields only; a raw
  // envelope marks its live fields, and the unmarked ones are not editable here.
  const projected = !Object.values(root.dict).some((id) => refs[String(id)]?.meta?.volatile === true)
  return Object.entries(root.dict).flatMap(([key, id]) => {
    const ref = refs[String(id)]
    if (!ref) return []
    const field = fieldOf(key, ref, refs, projected)
    return field === undefined ? [] : [field]
  })
}

function readPath(value: unknown, path: string): unknown {
  return isRecord(value) ? value[path] : undefined
}

export type PluginConfigDraft = { path: string; value: unknown; text: string; valid: boolean }

/**
 * The editable value of one field as text. A secret that is set shows no value
 * (DSH never returns it); an empty edit keeps the stored secret.
 */
export function pluginConfigDraft(field: PluginConfigField, value: unknown): PluginConfigDraft {
  const current = readPath(value, field.path)
  switch (field.kind) {
    case "text":
      return { path: field.path, value: current, text: field.secret ? "" : typeof current === "string" ? current : "", valid: true }
    case "number":
      return { path: field.path, value: current, text: typeof current === "number" ? String(current) : "", valid: true }
    case "boolean":
      return { path: field.path, value: current === true, text: "", valid: true }
    case "select":
      return { path: field.path, value: current, text: typeof current === "string" || typeof current === "number" ? String(current) : "", valid: true }
    case "lines":
      return {
        path: field.path,
        value: current,
        text: Array.isArray(current) ? current.map((item) => String(item)).join("\n") : "",
        valid: true,
      }
    case "json":
      return { path: field.path, value: current, text: JSON.stringify(current ?? null, null, 2), valid: true }
  }
}

/** Parse an edited field; `undefined` means the edit is not a value this field accepts. */
export function pluginConfigParse(field: PluginConfigField, text: string, current: unknown): { ok: true; value: unknown } | { ok: false } {
  switch (field.kind) {
    case "text":
      // An empty secret edit keeps the stored one.
      if (field.secret && text === "") return { ok: true, value: current }
      return { ok: true, value: text }
    case "number": {
      const parsed = Number(text.trim())
      if (text.trim() === "" || !Number.isFinite(parsed)) return { ok: false }
      if (field.min !== undefined && parsed < field.min) return { ok: false }
      if (field.max !== undefined && parsed > field.max) return { ok: false }
      return { ok: true, value: parsed }
    }
    case "select": {
      const option = field.options.find((candidate) => String(candidate) === text)
      return option === undefined ? { ok: false } : { ok: true, value: option }
    }
    case "lines":
      return { ok: true, value: text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0) }
    case "json": {
      try {
        return { ok: true, value: JSON.parse(text) }
      } catch {
        return { ok: false }
      }
    }
    case "boolean":
      // The draft holds the toggled state as text; the current value only seeds it.
      return { ok: true, value: text === "" ? current === true : text === "true" }
  }
}
