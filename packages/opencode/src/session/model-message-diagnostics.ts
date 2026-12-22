import {
  InvalidPromptError,
  modelMessageSchema,
  type ModelMessage,
  type UIMessage,
} from "ai"
import { Flag } from "@opencode-ai/core/flag/flag"

export type PathSegment = string | number

export interface OriginPart {
  messageID?: string
  partID?: string
  partType: string
  synthetic?: boolean
  mediaType?: string
  toolCallId?: string
}

export interface SourceMessage {
  messageID: string
  role: "user" | "assistant"
  synthetic?: boolean
  syntheticMessageID?: string
  summary?: boolean
  differentModel?: boolean
  sourceProviderID?: string
  sourceModelID?: string
  parts: OriginPart[]
}

export interface BindingPart extends OriginPart {
  contentPartType?: string
}

export interface ModelMessageBinding {
  role: string
  messageID?: string
  synthetic?: boolean
  syntheticMessageID?: string
  summary?: boolean
  differentModel?: boolean
  sourceProviderID?: string
  sourceModelID?: string
  origin: "converted" | "system" | "unknown"
  splitIndex?: number
  convertedIndex?: number
  parts: BindingPart[]
}

export interface DiagnosticContext {
  sessionID: string
  agent: string
  providerID: string
  modelID: string
}

export interface ModelMessageSchemaDiagnostic {
  sessionID: string
  messageID: string
  partID: string
  agent: string
  providerID: string
  modelID: string
  role: string
  partType: string
  messageIndex: number | string
  contentIndex: number | string
  convertedIndex: number | string
  invalidField: string
  path: string
  expectedType: string
  actualType: string
  contentType: string
  diagnosticKind: string
  mediaType: string
  synthetic: boolean
  source: string
  summary: boolean
  differentModel: boolean
  historyProviderID: string
  historyModelID: string
  modelMismatch: boolean | string
  issueCode: string
  issueIndex: number
  issueCount: number
  issuesTruncated: boolean
  errorName: string
  causeChain: string
  fallbackValidation: boolean
}

export interface ModelMessageSchemaReport {
  errorName: string
  causeChain: string
  issueCount: number
  issuesTruncated: boolean
  fallbackValidation: boolean
  issues: ModelMessageSchemaDiagnostic[]
}

type UiPart = UIMessage["parts"][number]

type FlatIssue = {
  code: string
  path: PathSegment[]
  expected?: string
  values?: unknown[]
}

const provenance = new WeakMap<object, ModelMessageBinding>()
const MAX_DIAGNOSTIC_ISSUES = 20
const SAFE_IDENTIFIER = /^[A-Za-z0-9_.:-]{1,80}$/
const KNOWN_PATH_SEGMENTS = new Set([
  "role",
  "content",
  "providerOptions",
  "providerMetadata",
  "type",
  "text",
  "image",
  "file",
  "reasoning",
  "tool-call",
  "tool-result",
  "tool-approval-request",
  "tool-approval-response",
  "toolCallId",
  "toolName",
  "input",
  "output",
  "providerExecuted",
  "approvalId",
  "approved",
  "reason",
  "value",
  "data",
  "mediaType",
  "filename",
  "url",
  "fileId",
  "source",
  "system",
  "user",
  "assistant",
  "tool",
  "thinking_cleared",
  "compaction_replay",
  "compaction_continue",
  "compaction_skill_cleared",
  "compaction_noop",
  "leadingTextPartID",
  "octo",
  "openai",
  "anthropic",
  "bedrock",
  "amazon-bedrock",
  "google",
  "vertex",
  "google-vertex",
  "openrouter",
  "groq",
  "mistral",
  "mistralai",
  "xai",
  "deepseek",
  "azure",
  "fireworks",
  "togetherai",
  "cohere",
  "perplexity",
  "gateway",
  "opencode",
  "openai-compatible",
  "signature",
  "cache_control",
  "cacheControl",
  "assistant",
  "tool",
  "reasoning_details",
  "thinking",
  "thoughtSignature",
  "groundingMetadata",
])
const MESSAGE_ROLES = ["system", "user", "assistant", "tool"] as const
const PART_TYPES: Record<string, readonly string[]> = {
  user: ["text", "image", "file"],
  assistant: ["text", "file", "reasoning", "tool-call", "tool-result", "tool-approval-request"],
  tool: ["tool-result", "tool-approval-response"],
}
const OUTPUT_TYPES = ["text", "json", "execution-denied", "error-text", "error-json", "content"] as const

export function isEnabled() {
  return Flag.OCTO_MODEL_MESSAGE_SCHEMA_DIAG
}

function partType(part: unknown) {
  return isRecord(part) && typeof part.type === "string" ? part.type : "unknown"
}

function toolPart(part: unknown) {
  if (!isRecord(part) || typeof part.type !== "string" || !part.type.startsWith("tool-")) return undefined
  if (typeof part.state !== "string") return undefined
  return {
    state: part.state,
    providerExecuted: part.providerExecuted === true,
  }
}

function sourceOrigin(source: SourceMessage | undefined, index: number, part: unknown): BindingPart {
  const origin = source?.parts?.[index]
  if (!origin || typeof origin.partType !== "string") return { partType: partType(part) }
  return { ...origin }
}

/**
 * Predicts how `convertToModelMessages` splits the UI messages we built into
 * ModelMessages. Only called when the diagnostic switch is on. If anything is
 * malformed or inconsistent, the message is marked unknown instead of guessing.
 */
export function buildBindings(messages: UIMessage[], sources: Map<string, SourceMessage>): ModelMessageBinding[] {
  try {
    if (!Array.isArray(messages)) return []
    const sourceMap = sources instanceof Map ? sources : new Map<string, SourceMessage>()
    const bindings: ModelMessageBinding[] = []
    for (const message of messages) {
      if (!isRecord(message) || typeof message.role !== "string" || !Array.isArray(message.parts)) {
        bindings.push({ role: "unknown", origin: "unknown", synthetic: false, parts: [] })
        continue
      }
      const source = sourceMap.get(typeof message.id === "string" ? message.id : "")
      const originKind = source ? "converted" : "unknown"
      if (message.role === "user") {
        bindings.push({
          role: "user",
          messageID: source?.messageID,
          synthetic: source?.synthetic,
          syntheticMessageID: source?.syntheticMessageID,
          origin: originKind,
          parts: message.parts.flatMap((part, index) => {
            if (!isRecord(part) || (part.type !== "text" && part.type !== "file")) return []
            return [{ ...sourceOrigin(source, index, part), contentPartType: part.type }]
          }),
        })
        continue
      }

      if (message.role !== "assistant") {
        bindings.push({
          role: message.role,
          messageID: source?.messageID,
          synthetic: source?.synthetic,
          origin: originKind,
          parts: [],
        })
        continue
      }

      let block: Array<{ part: unknown; index: number }> = []
      let segment = 0
      const flush = () => {
        if (block.length === 0) return
        const content: BindingPart[] = []
        const toolContent: BindingPart[] = []
        for (const item of block) {
          const base = sourceOrigin(source, item.index, item.part)
          const type = partType(item.part)
          if (type === "text" || type === "file" || type === "reasoning") {
            content.push({ ...base, contentPartType: type })
            continue
          }
          const tool = toolPart(item.part)
          if (!tool) continue
          if (tool.state !== "input-streaming") {
            content.push({ ...base, contentPartType: "tool-call" })
            if (tool.providerExecuted && (tool.state === "output-available" || tool.state === "output-error")) {
              content.push({ ...base, contentPartType: "tool-result" })
            }
          }
          if (
            !tool.providerExecuted &&
            (tool.state === "output-available" || tool.state === "output-error" || tool.state === "output-denied")
          ) {
            toolContent.push({ ...base, contentPartType: "tool-result" })
          }
        }
        const splitIndex = segment++
        bindings.push({
          role: "assistant",
          messageID: source?.messageID,
          synthetic: source?.synthetic,
          summary: source?.summary,
          differentModel: source?.differentModel,
          sourceProviderID: source?.sourceProviderID,
          sourceModelID: source?.sourceModelID,
          origin: originKind,
          splitIndex,
          parts: content,
        })
        if (toolContent.length > 0) {
          bindings.push({
            role: "tool",
            messageID: source?.messageID,
            synthetic: source?.synthetic,
            differentModel: source?.differentModel,
            sourceProviderID: source?.sourceProviderID,
            sourceModelID: source?.sourceModelID,
            origin: originKind,
            splitIndex,
            parts: toolContent,
          })
        }
        block = []
      }

      for (let index = 0; index < message.parts.length; index++) {
        const part = message.parts[index]
        if (!isRecord(part)) continue
        if (part.type === "step-start") {
          flush()
          continue
        }
        block.push({ part, index })
      }
      flush()
    }
    return bindings
  } catch {
    return []
  }
}

type InspectedMessage = {
  role: string
  kind: "string" | "array" | "invalid"
  parts: Array<{ type: string; toolCallId?: string }>
}

function inspectMessage(message: unknown): InspectedMessage {
  if (!isRecord(message) || typeof message.role !== "string") {
    return { role: "unknown", kind: "invalid", parts: [] }
  }
  if (typeof message.content === "string") return { role: message.role, kind: "string", parts: [] }
  if (!Array.isArray(message.content)) return { role: message.role, kind: "invalid", parts: [] }
  const parts: InspectedMessage["parts"] = []
  for (const part of message.content) {
    if (!isRecord(part) || typeof part.type !== "string") return { role: message.role, kind: "invalid", parts: [] }
    parts.push({
      type: part.type,
      toolCallId: typeof part.toolCallId === "string" ? part.toolCallId : undefined,
    })
  }
  return { role: message.role, kind: "array", parts }
}

function bindingPartsMatch(actual: InspectedMessage, binding: ModelMessageBinding) {
  if (binding.role !== actual.role) return false
  if (actual.kind === "string") return binding.parts.length === 0
  if (actual.kind !== "array" || binding.parts.length !== actual.parts.length) return false
  for (let index = 0; index < actual.parts.length; index++) {
    const expected = binding.parts[index]
    const part = actual.parts[index]
    if (!expected || !part || expected.contentPartType !== part.type) return false
    if (part.type === "tool-call" || part.type === "tool-result") {
      if (typeof part.toolCallId !== "string" || expected.toolCallId !== part.toolCallId) return false
    }
  }
  return true
}

function invalidToolMessageIndexes(messages: unknown[]) {
  const bad = new Set<number>()
  const firstCall = new Map<string, number>()
  const lastResult = new Map<string, number>()
  const callCount = new Map<string, number>()
  const resultCount = new Map<string, number>()
  const entries: Array<{ kind: "call" | "result"; id: string; index: number; seq: number }> = []
  let seq = 0
  for (let index = 0; index < messages.length; index++) {
    const actual = inspectMessage(messages[index])
    if (actual.kind !== "array") continue
    for (const part of actual.parts) {
      if (part.type !== "tool-call" && part.type !== "tool-result") continue
      if (!part.toolCallId) {
        bad.add(index)
        continue
      }
      const kind: "call" | "result" = part.type === "tool-call" ? "call" : "result"
      const entry: { kind: "call" | "result"; id: string; index: number; seq: number } = {
        kind,
        id: part.toolCallId,
        index,
        seq: seq++,
      }
      entries.push(entry)
      if (kind === "call") {
        callCount.set(entry.id, (callCount.get(entry.id) ?? 0) + 1)
        if (!firstCall.has(entry.id)) firstCall.set(entry.id, entry.seq)
      } else {
        resultCount.set(entry.id, (resultCount.get(entry.id) ?? 0) + 1)
        lastResult.set(entry.id, entry.seq)
      }
    }
  }
  for (const entry of entries) {
    const oneCall = callCount.get(entry.id) === 1
    const oneResult = resultCount.get(entry.id) === 1
    if (entry.kind === "call") {
      const result = lastResult.get(entry.id)
      if (!oneCall || !oneResult || result === undefined || result <= entry.seq) bad.add(entry.index)
      continue
    }
    const call = firstCall.get(entry.id)
    if (!oneCall || !oneResult || call === undefined || call >= entry.seq) bad.add(entry.index)
  }
  return bad
}

function unknownBinding(message: unknown, index: number, origin: ModelMessageBinding["origin"]): ModelMessageBinding {
  const fallback = fallbackBinding(message)
  return {
    role: fallback.role,
    origin,
    synthetic: origin === "system",
    convertedIndex: index,
    parts: fallback.parts.map((part) => ({
      partType: part.partType,
      contentPartType: part.contentPartType,
      mediaType: part.mediaType,
      toolCallId: part.toolCallId,
    })),
  }
}

export function attachProvenance(messages: ModelMessage[], bindings: ModelMessageBinding[]) {
  if (!isEnabled()) return
  try {
    const list = Array.isArray(messages) ? messages : []
    const listBindings = Array.isArray(bindings) ? bindings : []
    const inspected = list.map(inspectMessage)
    const countMatches = list.length === listBindings.length
    const roleMismatch = inspected.some((actual, index) => {
      const binding = listBindings[index]
      return !binding || binding.role !== actual.role
    })
    const globalInvalid = !countMatches || roleMismatch
    const badTools = invalidToolMessageIndexes(list)
    for (let index = 0; index < list.length; index++) {
      const message = list[index]
      if (!isRecord(message)) continue
      const binding = listBindings[index]
      const actual = inspected[index]
      const valid =
        !globalInvalid && !badTools.has(index) && actual && binding && bindingPartsMatch(actual, binding)
      if (valid) provenance.set(message, { ...binding!, convertedIndex: index })
      else provenance.set(message, unknownBinding(message, index, actual?.role === "system" ? "system" : "unknown"))
    }
  } catch {
    // Diagnostics are best-effort and must never affect the conversion result.
  }
}

export function getModelMessageProvenance(message: ModelMessage) {
  return isRecord(message) ? provenance.get(message) : undefined
}

function fallbackBinding(message: unknown): ModelMessageBinding {
  if (!isRecord(message)) return { role: "unknown", origin: "unknown", synthetic: false, parts: [] }
  const role = typeof message.role === "string" ? message.role : "unknown"
  if (role === "system") {
    return { role, origin: "system", synthetic: true, parts: [{ partType: "system" }] }
  }
  if (typeof message.content === "string") return { role, origin: "unknown", synthetic: false, parts: [] }
  if (!Array.isArray(message.content)) return { role, origin: "unknown", synthetic: false, parts: [] }
  return {
    role,
    origin: "unknown",
    synthetic: false,
    parts: message.content.map((part) => {
      if (!isRecord(part) || typeof part.type !== "string") {
        return { partType: "invalid", contentPartType: "invalid" }
      }
      return {
        partType: part.type,
        contentPartType: part.type,
        mediaType: typeof part.mediaType === "string" ? part.mediaType : undefined,
        toolCallId: typeof part.toolCallId === "string" ? part.toolCallId : undefined,
      }
    }),
  }
}

function bindingFor(message: unknown) {
  if (!isRecord(message)) return fallbackBinding(message)
  return provenance.get(message) ?? fallbackBinding(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPathSegment(value: unknown): value is PathSegment {
  return typeof value === "string" || typeof value === "number"
}

export function findInvalidPromptError(error: unknown): InvalidPromptError | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 10; depth++) {
    if (InvalidPromptError.isInstance(current)) return current
    if (current instanceof Error && current.name === "AI_InvalidPromptError") return current as InvalidPromptError
    if (!isRecord(current) || !("cause" in current)) return undefined
    current = current.cause
  }
  return undefined
}

function causeChain(error: unknown) {
  const names: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < 10 && current !== undefined && current !== null; depth++) {
    if (current instanceof Error) names.push(current.name)
    else if (isRecord(current) && typeof current.name === "string") names.push(current.name)
    if (!isRecord(current) || !("cause" in current)) break
    current = current.cause
  }
  return names
}

function findIssues(error: unknown) {
  let current: unknown = error
  for (let depth = 0; depth < 10 && current !== undefined && current !== null; depth++) {
    if (isRecord(current)) {
      if (Array.isArray(current.issues)) return current.issues
      if (Array.isArray(current.errors)) return current.errors
      if ("cause" in current) {
        current = current.cause
        continue
      }
    }
    break
  }
  return [] as unknown[]
}

function resolveForType(root: unknown, path: PathSegment[]): { found: boolean; value: unknown } {
  let current: unknown = root
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index =
        typeof segment === "number" ? segment : typeof segment === "string" && /^\d+$/.test(segment) ? Number(segment) : NaN
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return { found: false, value: undefined }
      current = current[index]
      continue
    }
    if (!isRecord(current)) return { found: false, value: undefined }
    if (typeof segment === "number") {
      if (!(segment in current)) return { found: false, value: undefined }
      current = current[segment]
      continue
    }
    if (!(segment in current)) return { found: false, value: undefined }
    current = current[segment]
  }
  return { found: true, value: current }
}

function describeType(value: unknown) {
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (value instanceof Uint8Array) return "Uint8Array"
  if (typeof URL !== "undefined" && value instanceof URL) return "URL"
  if (typeof value === "object") return "object"
  return typeof value
}

function actualType(root: unknown, path: PathSegment[]) {
  const resolved = resolveForType(root, path)
  return resolved.found ? describeType(resolved.value) : "missing"
}

function selectUnionBranch(path: PathSegment[], messages: ModelMessage[]) {
  const value = resolveForType(messages, path)
  if (!value.found) return undefined

  if (path.length === 1 && typeof path[0] === "number") {
    if (!isRecord(value.value) || typeof value.value.role !== "string") return undefined
    const index = MESSAGE_ROLES.indexOf(value.value.role as (typeof MESSAGE_ROLES)[number])
    return index >= 0 ? index : undefined
  }

  const last = path[path.length - 1]
  const prev = path[path.length - 2]

  if (last === "content" && path.length === 2 && typeof path[0] === "number") {
    if (typeof value.value === "string") return 0
    if (Array.isArray(value.value)) return 1
    return undefined
  }

  if (typeof last === "number" && prev === "content" && path.length === 3 && typeof path[0] === "number") {
    const message = resolveForType(messages, [path[0]])
    if (!message.found || !isRecord(message.value) || typeof message.value.role !== "string") return undefined
    const order = PART_TYPES[message.value.role]
    if (!order || !isRecord(value.value) || typeof value.value.type !== "string") return undefined
    const index = order.indexOf(value.value.type)
    return index >= 0 ? index : undefined
  }

  if (last === "output") {
    if (!isRecord(value.value) || typeof value.value.type !== "string") return undefined
    const index = OUTPUT_TYPES.indexOf(value.value.type as (typeof OUTPUT_TYPES)[number])
    return index >= 0 ? index : undefined
  }

  return undefined
}

function dedupe(issues: FlatIssue[]) {
  const seen = new Set<string>()
  const result: FlatIssue[] = []
  for (const issue of issues) {
    const key = `${issue.code}|${JSON.stringify(issue.path)}|${issue.expected ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(issue)
  }
  return result
}

/**
 * Walks Zod's union error tree and follows only the branch that matches the
 * actual message/part discriminator. This keeps flat provider metadata errors
 * from being buried under dozens of unrelated union-branch errors.
 */
function focusIssues(raw: unknown[], messages: ModelMessage[], basePath: PathSegment[] = []) {
  const leaves: FlatIssue[] = []
  const walk = (issues: unknown[], base: PathSegment[], depth: number) => {
    if (depth > 32) return
    for (const item of issues) {
      if (!isRecord(item)) continue
      const ownPath = Array.isArray(item.path) ? item.path.filter(isPathSegment) : []
      const path = base.concat(ownPath)
      const code = typeof item.code === "string" ? item.code : "unknown"
      const nested = item.errors
      if (code === "invalid_union" && Array.isArray(nested)) {
        const branches = nested.map((branch) => (Array.isArray(branch) ? branch : []))
        const branchIndex = selectUnionBranch(path, messages)
        const selected = branchIndex !== undefined ? branches[branchIndex] : undefined
        if (selected) {
          walk(selected, path, depth + 1)
          continue
        }
        for (const branch of branches) walk(branch, path, depth + 1)
        continue
      }
      if (Array.isArray(nested)) {
        for (const branch of nested) walk(Array.isArray(branch) ? branch : [branch], path, depth + 1)
        continue
      }
      const leaf: FlatIssue = { code, path }
      if (typeof item.expected === "string") leaf.expected = item.expected
      if (Array.isArray(item.values)) leaf.values = item.values
      leaves.push(leaf)
    }
  }
  walk(raw, basePath, 0)
  return dedupe(leaves)
}

function safeIdentifier(value: unknown) {
  if (typeof value !== "string" || !SAFE_IDENTIFIER.test(value)) return "unknown"
  return value
}

function safeToken(value: unknown) {
  if (typeof value !== "string" || value.length === 0) return "-"
  if (value.length > 80 || !SAFE_IDENTIFIER.test(value)) return "redacted"
  return value
}

function safeMediaType(value: unknown) {
  if (typeof value !== "string") return "-"
  return /^[A-Za-z0-9.+-]{1,40}\/[A-Za-z0-9.+-]{1,80}$/.test(value) ? value : "redacted"
}

function dynamicSegment(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `dynamic:${(hash >>> 0).toString(16).padStart(8, "0")}`
}

function safePathSegment(value: string) {
  if (KNOWN_PATH_SEGMENTS.has(value)) return value
  return dynamicSegment(value)
}

function formatFieldPath(path: PathSegment[]) {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${Number.isSafeInteger(segment) ? segment : "?"}]`
      const safe = safePathSegment(segment)
      return index === 0 ? safe : `.${safe}`
    })
    .join("")
}

function fieldFromPath(path: PathSegment[]) {
  let rest = path.slice(1)
  let contentIndex: number | undefined
  if (rest[0] === "content") {
    rest = rest.slice(1)
    if (typeof rest[0] === "number") {
      contentIndex = rest[0]
      rest = rest.slice(1)
    }
    if (rest.length === 0) return { contentIndex, field: "content" }
  }
  return { contentIndex, field: rest.length > 0 ? formatFieldPath(rest) : "-" }
}

function safeLiteral(value: unknown) {
  if (typeof value === "string") return SAFE_IDENTIFIER.test(value) ? JSON.stringify(value) : "redacted"
  if (typeof value === "number" || typeof value === "boolean" || value === null) return JSON.stringify(value)
  return typeof value
}

function expectedFromIssue(issue: FlatIssue) {
  if (issue.expected) return safeIdentifier(issue.expected)
  if (issue.values) return `one of ${issue.values.map(safeLiteral).join(" | ")}`
  return safeIdentifier(issue.code)
}

function classify(partType: string, contentType: string, field: string, mediaType?: string) {
  if (field.includes("providerOptions") || field.includes("providerMetadata")) return "provider-metadata"
  if (partType === "compaction" || partType === "subtask") return "compaction"
  if (partType === "tool" || contentType.startsWith("tool-")) return "tool"
  if (partType === "reasoning" || contentType === "reasoning") return "reasoning"
  if (mediaType?.startsWith("image/")) return "image"
  if (partType === "file" || contentType === "file") return "file"
  if (partType === "text" || contentType === "text") return "text"
  if (partType === "system") return "system"
  if (partType === "synthetic") return "synthetic"
  return partType !== "-" ? partType : "unknown"
}

export function diagnoseInvalidPrompt(
  error: unknown,
  messages: ModelMessage[],
  context: DiagnosticContext,
): ModelMessageSchemaReport | undefined {
  if (!isEnabled()) return undefined
  try {
    const invalid = findInvalidPromptError(error)
    if (!invalid) return undefined

    const list = Array.isArray(messages) ? messages : []
    const sources = causeChain(invalid).map(safeIdentifier)
    const raw = findIssues(invalid)
    let issues = focusIssues(raw, list)
    let fallback = false

    const schemaError =
      raw.length > 0 ||
      (typeof invalid.message === "string" && invalid.message.includes("ModelMessage")) ||
      sources.some((name) => name.includes("TypeValidationError"))
    const sufficient = issues.some((issue) => issue.path.length >= 2 && typeof issue.path[0] === "number")
    if (schemaError && !sufficient) {
      fallback = true
      issues = []
      for (let index = 0; index < list.length; index++) {
        const message = list[index]
        if (!isRecord(message)) {
          issues.push({ code: "invalid_type", path: [index], expected: "object" })
          continue
        }
        try {
          const result = modelMessageSchema.safeParse(message)
          if (result.success) continue
          issues.push(...focusIssues(result.error.issues, list, [index]))
        } catch {
          // A malformed candidate must not break diagnostics for other messages.
        }
      }
    }

    const errorName = safeIdentifier(invalid.name || "AI_InvalidPromptError")
    const causeChainText = sources.length > 0 ? sources.join(" > ") : "-"
    const totalIssues = issues.length
    const issuesTruncated = totalIssues > MAX_DIAGNOSTIC_ISSUES
    const selected = issuesTruncated ? issues.slice(0, MAX_DIAGNOSTIC_ISSUES) : issues
    const diagnostics: ModelMessageSchemaDiagnostic[] = []

    for (let index = 0; index < selected.length; index++) {
      const issue = selected[index]!
      const messageIndex =
        typeof issue.path[0] === "number" && Number.isSafeInteger(issue.path[0]) ? issue.path[0] : undefined
      const message = messageIndex !== undefined ? list[messageIndex] : undefined
      const binding = message !== undefined ? bindingFor(message) : undefined
      const fieldInfo = fieldFromPath(issue.path)
      const contentIndex = fieldInfo.contentIndex
      const part = contentIndex !== undefined ? binding?.parts?.[contentIndex] : undefined
      const field = fieldInfo.field
      const actual = actualType(list, issue.path)
      const historyProviderID = safeToken(binding?.sourceProviderID ?? "-")
      const historyModelID = safeToken(binding?.sourceModelID ?? "-")
      const modelMismatch =
        binding?.sourceProviderID && binding?.sourceModelID
          ? binding.sourceProviderID !== context.providerID || binding.sourceModelID !== context.modelID
          : "-"
      const role = safeToken(
        binding?.role ?? (isRecord(message) && typeof message.role === "string" ? message.role : "-"),
      )
      const partTypeValue = safeToken(part?.partType ?? "-")
      const contentType = safeToken(part?.contentPartType ?? "-")

      diagnostics.push({
        sessionID: context.sessionID,
        messageID: safeToken(part?.messageID ?? binding?.messageID ?? "-"),
        partID: safeToken(part?.partID ?? "-"),
        agent: context.agent,
        providerID: context.providerID,
        modelID: context.modelID,
        role,
        partType: partTypeValue,
        messageIndex: messageIndex ?? "-",
        contentIndex: contentIndex ?? "-",
        convertedIndex: binding?.convertedIndex ?? "-",
        invalidField: field,
        path: formatFieldPath(issue.path),
        expectedType: expectedFromIssue(issue),
        actualType: actual,
        contentType,
        diagnosticKind: safeToken(classify(partTypeValue, contentType, field, part?.mediaType)),
        mediaType: safeMediaType(part?.mediaType),
        synthetic: binding?.synthetic === true,
        source: safeToken(binding?.origin ?? "-"),
        summary: binding?.summary === true,
        differentModel: binding?.differentModel === true,
        historyProviderID,
        historyModelID,
        modelMismatch,
        issueCode: safeIdentifier(issue.code),
        issueIndex: index,
        issueCount: totalIssues,
        issuesTruncated,
        errorName,
        causeChain: causeChainText,
        fallbackValidation: fallback,
      })
    }

    return {
      errorName,
      causeChain: causeChainText,
      issueCount: totalIssues,
      issuesTruncated,
      fallbackValidation: fallback,
      issues: diagnostics,
    }
  } catch {
    return {
      errorName: "diagnostic-failed",
      causeChain: "-",
      issueCount: 0,
      issuesTruncated: false,
      fallbackValidation: false,
      issues: [],
    }
  }
}

export * as ModelMessageDiagnostics from "./model-message-diagnostics"
