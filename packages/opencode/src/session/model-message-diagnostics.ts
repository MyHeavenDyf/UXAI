import {
  InvalidPromptError,
  TypeValidationError,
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
  issueMessage: string
  issueIndex: number
  issueCount: number
  errorName: string
  errorMessage: string
  causeChain: string
  causeContext: string
  fallbackValidation: boolean
}

export interface ModelMessageSchemaReport {
  errorName: string
  errorMessage: string
  causeChain: string
  causeContext: string
  issueCount: number
  fallbackValidation: boolean
  issues: ModelMessageSchemaDiagnostic[]
}

type UiPart = UIMessage["parts"][number]

type FlatIssue = {
  code: string
  path: PathSegment[]
  expected?: string
  values?: unknown[]
  message?: string
}

const provenance = new WeakMap<ModelMessage, ModelMessageBinding>()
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

function toolPart(part: UiPart) {
  if (!part.type.startsWith("tool-")) return undefined
  const candidate = part as { state?: unknown; providerExecuted?: unknown }
  if (typeof candidate.state !== "string") return undefined
  return {
    state: candidate.state,
    providerExecuted: candidate.providerExecuted === true,
  }
}

function sourceOrigin(source: SourceMessage | undefined, index: number, part: UiPart): BindingPart {
  const origin = source?.parts[index]
  if (origin) return { ...origin }
  return { messageID: source?.messageID, partType: part.type }
}

/**
 * Predicts how `convertToModelMessages` splits the UI messages we built into
 * ModelMessages. Only called when the diagnostic switch is on.
 */
export function buildBindings(messages: UIMessage[], sources: Map<string, SourceMessage>): ModelMessageBinding[] {
  const bindings: ModelMessageBinding[] = []
  for (const message of messages) {
    const source = sources.get(message.id)
    if (message.role === "user") {
      bindings.push({
        role: "user",
        messageID: source?.messageID ?? message.id,
        synthetic: source?.synthetic,
        syntheticMessageID: source?.syntheticMessageID,
        origin: source ? "converted" : "unknown",
        parts: message.parts.flatMap((part, index) => {
          if (part.type !== "text" && part.type !== "file") return []
          const origin = sourceOrigin(source, index, part)
          return [{ ...origin, contentPartType: part.type }]
        }),
      })
      continue
    }

    if (message.role !== "assistant") {
      bindings.push({
        role: message.role,
        messageID: source?.messageID ?? message.id,
        synthetic: source?.synthetic,
        origin: source ? "converted" : "unknown",
        parts: [],
      })
      continue
    }

    let block: Array<{ part: UiPart; index: number }> = []
    let segment = 0
    const flush = () => {
      if (block.length === 0) return
      const content: BindingPart[] = []
      const toolContent: BindingPart[] = []
      for (const item of block) {
        const base = sourceOrigin(source, item.index, item.part)
        if (item.part.type === "text" || item.part.type === "file" || item.part.type === "reasoning") {
          content.push({ ...base, contentPartType: item.part.type })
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
        messageID: source?.messageID ?? message.id,
        synthetic: source?.synthetic,
        summary: source?.summary,
        differentModel: source?.differentModel,
        sourceProviderID: source?.sourceProviderID,
        sourceModelID: source?.sourceModelID,
        origin: source ? "converted" : "unknown",
        splitIndex,
        parts: content,
      })
      if (toolContent.length > 0) {
        bindings.push({
          role: "tool",
          messageID: source?.messageID ?? message.id,
          synthetic: source?.synthetic,
          differentModel: source?.differentModel,
          sourceProviderID: source?.sourceProviderID,
          sourceModelID: source?.sourceModelID,
          origin: source ? "converted" : "unknown",
          splitIndex,
          parts: toolContent,
        })
      }
      block = []
    }

    for (let index = 0; index < message.parts.length; index++) {
      const part = message.parts[index]
      if (!part) continue
      if (part.type === "step-start") {
        flush()
        continue
      }
      block.push({ part, index })
    }
    flush()
  }
  return bindings
}

export function attachProvenance(messages: ModelMessage[], bindings: ModelMessageBinding[]) {
  if (!isEnabled()) return
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (!message) continue
    const binding = bindings[index]
    if (!binding || binding.role !== message.role) {
      provenance.set(message, {
        role: message.role,
        origin: "unknown",
        synthetic: true,
        convertedIndex: index,
        parts: [],
      })
      continue
    }
    provenance.set(message, { ...binding, convertedIndex: index })
  }
}

export function getModelMessageProvenance(message: ModelMessage) {
  return provenance.get(message)
}

function fallbackBinding(message: ModelMessage): ModelMessageBinding {
  if (message.role === "system") {
    return { role: "system", origin: "system", synthetic: true, parts: [{ partType: "system" }] }
  }
  if (typeof message.content === "string") {
    return { role: message.role, origin: "unknown", synthetic: true, parts: [] }
  }
  return {
    role: message.role,
    origin: "unknown",
    synthetic: true,
    parts: message.content.map((part) => ({
      partType: part.type,
      contentPartType: part.type,
      mediaType: "mediaType" in part && typeof part.mediaType === "string" ? part.mediaType : undefined,
    })),
  }
}

function bindingFor(message: ModelMessage) {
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

function causeContext(error: unknown) {
  let current: unknown = error
  for (let depth = 0; depth < 10 && current !== undefined && current !== null; depth++) {
    if (TypeValidationError.isInstance(current) && current.context) {
      const context = current.context as Record<string, unknown>
      const safe = Object.fromEntries(
        Object.entries({
          field: context.field,
          entityName: context.entityName,
          entityId: context.entityId,
        }).filter(([, value]) => typeof value === "string"),
      )
      if (Object.keys(safe).length > 0) return JSON.stringify(safe)
    }
    if (!isRecord(current) || !("cause" in current)) break
    current = current.cause
  }
  return "-"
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
    const key = `${issue.code}|${JSON.stringify(issue.path)}|${issue.expected ?? ""}|${issue.message ?? ""}`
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
      if (typeof item.message === "string") leaf.message = item.message
      leaves.push(leaf)
    }
  }
  walk(raw, basePath, 0)
  return dedupe(leaves)
}

function formatFieldPath(path: PathSegment[]) {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`
      return index === 0 ? segment : `.${segment}`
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

function expectedFromIssue(issue: FlatIssue) {
  if (issue.expected) return issue.expected
  if (issue.values) {
    return `one of ${issue.values
      .map((value) => {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
          return JSON.stringify(value)
        }
        return typeof value
      })
      .join(" | ")}`
  }
  return issue.code
}

function safeMessage(message: string) {
  const collapsed = message.replace(/\s+/g, " ").slice(0, 200)
  if (collapsed.includes("data:") || collapsed.toLowerCase().includes("base64")) return "[redacted]"
  return collapsed
}

function safeErrorMessage(error: InvalidPromptError) {
  if (error.message.startsWith("Invalid prompt:") && error.message.length <= 200) return error.message
  return "-"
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
  const invalid = findInvalidPromptError(error)
  if (!invalid) return undefined

  const sources = causeChain(invalid)
  const raw = findIssues(invalid)
  let issues = focusIssues(raw, messages)
  let fallback = false

  const schemaError =
    raw.length > 0 ||
    invalid.message.includes("ModelMessage") ||
    sources.some((name) => name.includes("TypeValidationError"))
  const sufficient = issues.some((issue) => issue.path.length >= 2 && typeof issue.path[0] === "number")
  if (schemaError && !sufficient) {
    fallback = true
    issues = []
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      if (!message) continue
      const result = modelMessageSchema.safeParse(message)
      if (result.success) continue
      issues.push(...focusIssues(result.error.issues, messages, [index]))
    }
  }

  const errorName = invalid.name || "AI_InvalidPromptError"
  const errorMessage = safeErrorMessage(invalid)
  const causeChainText = sources.join(" > ")
  const causeContextText = causeContext(invalid)
  const diagnostics: ModelMessageSchemaDiagnostic[] = []

  for (let index = 0; index < issues.length; index++) {
    const issue = issues[index]!
    const messageIndex = typeof issue.path[0] === "number" ? issue.path[0] : undefined
    const message = messageIndex !== undefined ? messages[messageIndex] : undefined
    const binding = message ? bindingFor(message) : undefined
    const fieldInfo = fieldFromPath(issue.path)
    const contentIndex = fieldInfo.contentIndex
    const part = contentIndex !== undefined ? binding?.parts[contentIndex] : undefined
    const field = fieldInfo.field
    const actual = actualType(messages, issue.path)
    const historyProviderID = binding?.sourceProviderID ?? "-"
    const historyModelID = binding?.sourceModelID ?? "-"
    const modelMismatch =
      binding?.sourceProviderID && binding?.sourceModelID
        ? binding.sourceProviderID !== context.providerID || binding.sourceModelID !== context.modelID
        : "-"

    diagnostics.push({
      sessionID: context.sessionID,
      messageID: part?.messageID ?? binding?.messageID ?? "-",
      partID: part?.partID ?? "-",
      agent: context.agent,
      providerID: context.providerID,
      modelID: context.modelID,
      role: binding?.role ?? message?.role ?? "-",
      partType: part?.partType ?? "-",
      messageIndex: messageIndex ?? "-",
      contentIndex: contentIndex ?? "-",
      convertedIndex: binding?.convertedIndex ?? "-",
      invalidField: field,
      path: formatFieldPath(issue.path),
      expectedType: expectedFromIssue(issue),
      actualType: actual,
      contentType: part?.contentPartType ?? "-",
      diagnosticKind: classify(part?.partType ?? "-", part?.contentPartType ?? "-", field, part?.mediaType),
      mediaType: part?.mediaType ?? "-",
      synthetic: binding?.synthetic === true,
      source: binding?.origin ?? "-",
      summary: binding?.summary === true,
      differentModel: binding?.differentModel === true,
      historyProviderID,
      historyModelID,
      modelMismatch,
      issueCode: issue.code,
      issueMessage: issue.message ? safeMessage(issue.message) : "-",
      issueIndex: index,
      issueCount: issues.length,
      errorName,
      errorMessage,
      causeChain: causeChainText,
      causeContext: causeContextText,
      fallbackValidation: fallback,
    })
  }

  return {
    errorName,
    errorMessage,
    causeChain: causeChainText,
    causeContext: causeContextText,
    issueCount: issues.length,
    fallbackValidation: fallback,
    issues: diagnostics,
  }
}

export * as ModelMessageDiagnostics from "./model-message-diagnostics"
