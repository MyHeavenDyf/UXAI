import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from "yaml"

const YAML_OPTIONS = {
  customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value: string) => value }],
}

export class ProfileMergeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProfileMergeError"
  }
}

export type ProfileMergeResult = {
  text: string
  changed: boolean
}

type MergeContext = {
  rowId: string
  path: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => deepEqual(value, b[index]))
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    return aKeys.length === bKeys.length && aKeys.every((key) => deepEqual(a[key], b[key]))
  }
  return false
}

function nodeValue(value: unknown): unknown {
  if (isMap(value) || isSeq(value) || isScalar(value)) return value.toJSON()
  return value
}

function sameValue(a: unknown, b: unknown): boolean {
  return deepEqual(nodeValue(a), nodeValue(b))
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (isScalar(value) && typeof value.value === "string") return value.value
  return undefined
}

function keyOf(key: unknown): unknown {
  return isScalar(key) ? key.value : key
}

function cloneNode(value: unknown): unknown {
  if (isMap(value) || isSeq(value) || isScalar(value)) return value.clone()
  return value
}

function parsePatch(text: string, label: string): { document: Document; rows: YAMLSeq } {
  const document = parseDocument(text, YAML_OPTIONS)
  if (document.errors.length > 0) {
    throw new ProfileMergeError(`cannot parse ${label}: ${document.errors[0]?.message ?? "unknown YAML error"}`)
  }
  const parsed = document.contents === null ? parseDocument("[]", YAML_OPTIONS) : document
  if (!isSeq(parsed.contents)) throw new ProfileMergeError(`${label} must be a YAML list`)
  return { document: parsed, rows: parsed.contents }
}

function replacePath(rowId: string, path: string[]): boolean {
  return rowId === "permission" && path.join(".") === "config.presets"
}

function unionPath(rowId: string, path: string[]): boolean {
  return rowId === "skill-filesystem" && path.join(".") === "config.customSkillDirs"
}

function mergeSeqNode(existing: YAMLSeq, generated: YAMLSeq, context: MergeContext): boolean {
  if (unionPath(context.rowId, context.path)) {
    const seen = existing.items.map(nodeValue)
    let changed = false
    for (const item of generated.items) {
      const value = nodeValue(item)
      if (seen.some((entry) => deepEqual(entry, value))) continue
      existing.add(cloneNode(item))
      seen.push(value)
      changed = true
    }
    return changed
  }
  if (sameValue(existing, generated)) return false
  existing.items = generated.items.map((item) => cloneNode(item))
  return true
}

function mergeMapNode(existing: YAMLMap, generated: YAMLMap, context: MergeContext): boolean {
  let changed = false
  for (const pair of generated.items) {
    const key = keyOf(pair.key)
    const generatedValue = pair.value
    const path = [...context.path, String(key)]
    if (!existing.has(key)) {
      existing.set(key, cloneNode(generatedValue))
      changed = true
      continue
    }
    const existingValue: unknown = existing.get(key, true)
    if (replacePath(context.rowId, path)) {
      if (!sameValue(existingValue, generatedValue)) {
        existing.set(key, cloneNode(generatedValue))
        changed = true
      }
      continue
    }
    if (isMap(existingValue) && isMap(generatedValue)) {
      changed = mergeMapNode(existingValue, generatedValue, { ...context, path }) || changed
      continue
    }
    if (isSeq(existingValue) && isSeq(generatedValue)) {
      changed = mergeSeqNode(existingValue, generatedValue, { ...context, path }) || changed
      continue
    }
    if (!sameValue(existingValue, generatedValue)) {
      existing.set(key, cloneNode(generatedValue))
      changed = true
    }
  }
  return changed
}

function mergeRow(existing: YAMLMap, generated: YAMLMap, requiredIds: ReadonlySet<string>): boolean {
  const id = stringValue(existing.get("id")) ?? stringValue(generated.get("id"))
  if (id === undefined) throw new ProfileMergeError("profile patch row is missing an id")
  const existingName = stringValue(existing.get("name"))
  const generatedName = stringValue(generated.get("name"))
  if (existingName !== undefined && generatedName !== undefined && existingName !== generatedName) {
    throw new ProfileMergeError(`profile row "${id}" names ${existingName}, expected ${generatedName}; refusing to overwrite`)
  }
  const required = requiredIds.has(id)
  let changed = false
  for (const pair of generated.items) {
    const key = keyOf(pair.key)
    const generatedValue = pair.value
    if (key === "id") continue
    if (key === "name") {
      if (existingName === undefined) {
        existing.set(key, cloneNode(generatedValue))
        changed = true
      }
      continue
    }
    if (key === "disabled") {
      if (required) continue
      // Preserve an explicit user/DSH disable record. The generated value is
      // only the default for a row that has never carried one.
      if (existing.has(key)) continue
      existing.set(key, cloneNode(generatedValue))
      changed = true
      continue
    }
    if (!existing.has(key)) {
      existing.set(key, cloneNode(generatedValue))
      changed = true
      continue
    }
    const existingValue: unknown = existing.get(key, true)
    if (key === "config" && isMap(existingValue) && isMap(generatedValue)) {
      changed = mergeMapNode(existingValue, generatedValue, { rowId: id, path: ["config"] }) || changed
      continue
    }
    if (key === "config" && isMap(generatedValue)) {
      existing.set(key, cloneNode(generatedValue))
      changed = true
      continue
    }
    if (isMap(existingValue) && isMap(generatedValue)) {
      changed = mergeMapNode(existingValue, generatedValue, { rowId: id, path: [String(key)] }) || changed
      continue
    }
    if (isSeq(existingValue) && isSeq(generatedValue)) {
      changed = mergeSeqNode(existingValue, generatedValue, { rowId: id, path: [String(key)] }) || changed
      continue
    }
    if (!sameValue(existingValue, generatedValue)) {
      existing.set(key, cloneNode(generatedValue))
      changed = true
    }
  }
  if (required && existing.has("disabled") && existing.get("disabled") !== false) {
    existing.set("disabled", false)
    changed = true
  }
  return changed
}

function findFirstInsertSequence(rows: YAMLSeq): YAMLSeq | undefined {
  for (const item of rows.items) {
    if (!isMap(item)) continue
    const insert = item.get("insert")
    if (isSeq(insert)) return insert
  }
  return undefined
}

function findInsertRow(rows: YAMLSeq, id: string): YAMLMap | undefined {
  for (const item of rows.items) {
    if (!isMap(item)) continue
    const insert = item.get("insert")
    if (!isSeq(insert)) continue
    for (const row of insert.items) {
      if (isMap(row) && stringValue(row.get("id")) === id) return row
    }
  }
  return undefined
}

function findLastOverride(rows: YAMLSeq, id: string): YAMLMap | undefined {
  for (let index = rows.items.length - 1; index >= 0; index -= 1) {
    const item = rows.items[index]
    if (!isMap(item) || item.has("insert")) continue
    if (stringValue(item.get("id")) === id) return item
  }
  return undefined
}

function findAllRowsById(rows: YAMLSeq, id: string): YAMLMap[] {
  const found: YAMLMap[] = []
  for (const item of rows.items) {
    if (!isMap(item)) continue
    if (stringValue(item.get("id")) === id) found.push(item)
    const insert = item.get("insert")
    if (!isSeq(insert)) continue
    for (const row of insert.items) {
      if (isMap(row) && stringValue(row.get("id")) === id) found.push(row)
    }
  }
  return found
}

export function mergeProfilePatch(
  existingText: string,
  generatedText: string,
  requiredIds: ReadonlySet<string>,
  /** Row id → config keys that the current composition no longer emits (version-obsolete). */
  obsoleteConfigKeys?: Record<string, string[]>,
): ProfileMergeResult {
  const existing = parsePatch(existingText, "profile cordis.patch.yml")
  const generated = parsePatch(generatedText, "generated profile patch")
  let changed = false

  for (const item of generated.rows.items) {
    if (!isMap(item)) continue
    const insert = item.get("insert")
    if (isSeq(insert)) {
      for (const row of insert.items) {
        if (!isMap(row)) continue
        const id = stringValue(row.get("id"))
        if (id === undefined) throw new ProfileMergeError("generated insert row is missing an id")
        const existingRow = findInsertRow(existing.rows, id)
        if (existingRow) {
          changed = mergeRow(existingRow, row, requiredIds) || changed
          continue
        }
        const target = findFirstInsertSequence(existing.rows)
        if (target) {
          target.add(row.clone())
        } else {
          const rows = new YAMLSeq()
          rows.add(row.clone())
          const next = new YAMLMap()
          next.set("insert", rows)
          existing.rows.items.push(next)
        }
        changed = true
      }
      continue
    }
    const id = stringValue(item.get("id"))
    if (id === undefined) continue
    const existingRow = findLastOverride(existing.rows, id)
    if (existingRow) {
      changed = mergeRow(existingRow, item, requiredIds) || changed
      continue
    }
    existing.rows.items.push(item.clone())
    changed = true
  }

  for (const id of requiredIds) {
    for (const row of findAllRowsById(existing.rows, id)) {
      if (!row.has("disabled") || row.get("disabled") === false) continue
      row.set("disabled", false)
      changed = true
    }
  }

  // Version-obsolete config keys our own policy no longer emits. Without this
  // strip, a home composed by an older DSH version keeps the stale key: 0.4's
  // strict schema fails the whole plugin fiber ("unknown key") and the service
  // silently goes down after an upgrade. Targeted per row — never a generic
  // key sweep — so user/DSH edits to unrelated keys stay untouched.
  if (obsoleteConfigKeys) {
    for (const [id, keys] of Object.entries(obsoleteConfigKeys)) {
      for (const row of findAllRowsById(existing.rows, id)) {
        const config = row.get("config")
        if (!isMap(config)) continue
        for (const key of keys) {
          if (!config.has(key)) continue
          config.delete(key)
          changed = true
        }
      }
    }
  }

  if (!changed) return { text: existingText, changed: false }
  return { text: String(existing.document), changed: true }
}

export function mergeProfilePackage(
  existingText: string,
  generated: Record<string, unknown>,
  requiredBundles: readonly string[],
): ProfileMergeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(existingText)
  } catch (error) {
    throw new ProfileMergeError(
      `cannot parse profile package.json: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!isRecord(parsed)) throw new ProfileMergeError("profile package.json must be an object")
  const merged = JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>

  if (merged.name === undefined) merged.name = generated.name
  if (merged.private === undefined) merged.private = generated.private
  if (merged.dependencies === undefined) {
    merged.dependencies = {}
  } else if (!isRecord(merged.dependencies)) {
    throw new ProfileMergeError("profile package.json dependencies must be an object")
  }

  if (merged.dsh === undefined) {
    merged.dsh = generated.dsh
  } else if (!isRecord(merged.dsh)) {
    throw new ProfileMergeError("profile package.json dsh must be an object")
  } else if (merged.dsh.profile === undefined) {
    merged.dsh.profile = { bundles: [...requiredBundles] }
  } else if (!isRecord(merged.dsh.profile)) {
    throw new ProfileMergeError("profile package.json dsh.profile must be an object")
  } else {
    const bundles = merged.dsh.profile.bundles
    if (bundles === undefined) {
      merged.dsh.profile.bundles = [...requiredBundles]
    } else if (!Array.isArray(bundles)) {
      throw new ProfileMergeError("profile package.json dsh.profile.bundles must be a list")
    } else {
      const required = [...new Set(requiredBundles)]
      const rest = bundles.filter((bundle) => !required.includes(bundle as string))
      const next = [...required, ...rest]
      if (!deepEqual(bundles, next)) merged.dsh.profile.bundles = next
    }
  }

  if (deepEqual(parsed, merged)) return { text: existingText, changed: false }
  return { text: JSON.stringify(merged, null, 2), changed: true }
}
