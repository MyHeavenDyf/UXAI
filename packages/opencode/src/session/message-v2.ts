import { BusEvent } from "@/bus/bus-event"
import { SessionID, MessageID, PartID } from "./schema"
import z from "zod"
import { NamedError } from "@opencode-ai/core/util/error"
import {
  APICallError,
  convertToModelMessages,
  LoadAPIKeyError,
  type ModelMessage,
  type UIMessage,
} from "ai"
import { LSP } from "@/lsp/lsp"
import { Snapshot } from "@/snapshot"
import { SyncEvent } from "../sync"
import { Database } from "@/storage/db"
import { NotFoundError } from "@/storage/storage"
import { elapsedMs, PerfPrefix, perfInfo } from "@/util/perf"
import { and } from "drizzle-orm"
import { desc } from "drizzle-orm"
import { eq } from "drizzle-orm"
import { asc } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { inArray } from "drizzle-orm"
import { lt } from "drizzle-orm"
import { or } from "drizzle-orm"
import { MessageTable, PartTable, SessionTable } from "./session.sql"
import * as ProviderError from "@/provider/error"
import { iife } from "@/util/iife"
import { errorMessage } from "@/util/error"
import { isMedia } from "@/util/media"
import type { SystemError } from "bun"
import type { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import { Effect, Schema, Types } from "effect"
import { zod, ZodOverride } from "@/util/effect-zod"
import { NonNegativeInt, withStatics } from "@/util/schema"
import { namedSchemaError } from "@/util/named-schema-error"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import * as Log from "@opencode-ai/core/util/log"
import { ModelMessageDiagnostics } from "./model-message-diagnostics"
import { SessionRecovery } from "./recovery"

const log = Log.create({ service: "session.message" })

/** Error shape thrown by Bun's fetch() when gzip/br decompression fails mid-stream */
interface FetchDecompressionError extends Error {
  code: "ZlibError"
  errno: number
  path: string
}

export const SYNTHETIC_ATTACHMENT_PROMPT = "Attached image(s) from tool result:"
export { isMedia }
export const UNKNOWN_TOOL_RESULT =
  "[Tool execution was interrupted before its result was confirmed. Verify the current file or task state before retrying; do not repeat side-effecting operations automatically.]"

export const OutputLengthError = namedSchemaError("MessageOutputLengthError", {})
export const AbortedError = namedSchemaError("MessageAbortedError", { message: Schema.String })
export const LocalInterruptionError = namedSchemaError("LocalInterruptionError", {
  message: Schema.String,
  reason: Schema.optional(Schema.String),
})
export const StructuredOutputError = namedSchemaError("StructuredOutputError", {
  message: Schema.String,
  retries: NonNegativeInt,
})
export const AuthError = namedSchemaError("ProviderAuthError", {
  providerID: Schema.String,
  message: Schema.String,
})
export const APIError = namedSchemaError("APIError", {
  message: Schema.String,
  statusCode: Schema.optional(NonNegativeInt),
  isRetryable: Schema.Boolean,
  responseHeaders: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  responseBody: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})
export const StreamIncompleteError = namedSchemaError("StreamIncompleteError", {
  message: Schema.String,
})
export type APIError = z.infer<typeof APIError.Schema>
export const ContextOverflowError = namedSchemaError("ContextOverflowError", {
  message: Schema.String,
  responseBody: Schema.optional(Schema.String),
})
export const ContentFilterError = namedSchemaError("ContentFilterError", {
  message: Schema.String,
})

export class OutputFormatText extends Schema.Class<OutputFormatText>("OutputFormatText")({
  type: Schema.Literal("text"),
}) {
  static readonly zod = zod(this)
}

export class OutputFormatJsonSchema extends Schema.Class<OutputFormatJsonSchema>("OutputFormatJsonSchema")({
  type: Schema.Literal("json_schema"),
  schema: Schema.Record(Schema.String, Schema.Any).annotate({ identifier: "JSONSchema" }),
  retryCount: NonNegativeInt.pipe(Schema.optional, Schema.withDecodingDefault(Effect.succeed(2))),
}) {
  static readonly zod = zod(this)
}

const _Format = Schema.Union([OutputFormatText, OutputFormatJsonSchema]).annotate({
  discriminator: "type",
  identifier: "OutputFormat",
})
export const Format = Object.assign(_Format, { zod: zod(_Format) })
export type OutputFormat = Schema.Schema.Type<typeof _Format>

const partBase = {
  id: PartID,
  sessionID: SessionID,
  messageID: MessageID,
}

export const SnapshotPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("snapshot"),
  snapshot: Schema.String,
})
  .annotate({ identifier: "SnapshotPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type SnapshotPart = Types.DeepMutable<Schema.Schema.Type<typeof SnapshotPart>>

export const PatchPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("patch"),
  hash: Schema.String,
  files: Schema.Array(Schema.String),
})
  .annotate({ identifier: "PatchPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type PatchPart = Types.DeepMutable<Schema.Schema.Type<typeof PatchPart>>

export const TextPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("text"),
  text: Schema.String,
  synthetic: Schema.optional(Schema.Boolean),
  ignored: Schema.optional(Schema.Boolean),
  time: Schema.optional(
    Schema.Struct({
      start: NonNegativeInt,
      end: Schema.optional(NonNegativeInt),
    }),
  ),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
})
  .annotate({ identifier: "TextPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type TextPart = Types.DeepMutable<Schema.Schema.Type<typeof TextPart>>

export const ReasoningPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("reasoning"),
  text: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
  time: Schema.Struct({
    start: NonNegativeInt,
    end: Schema.optional(NonNegativeInt),
  }),
})
  .annotate({ identifier: "ReasoningPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ReasoningPart = Types.DeepMutable<Schema.Schema.Type<typeof ReasoningPart>>

const filePartSourceBase = {
  text: Schema.Struct({
    value: Schema.String,
    start: NonNegativeInt,
    end: NonNegativeInt,
  }).annotate({ identifier: "FilePartSourceText" }),
}

export const FileSource = Schema.Struct({
  ...filePartSourceBase,
  type: Schema.Literal("file"),
  path: Schema.String,
})
  .annotate({ identifier: "FileSource" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const SymbolSource = Schema.Struct({
  ...filePartSourceBase,
  type: Schema.Literal("symbol"),
  path: Schema.String,
  range: LSP.Range,
  name: Schema.String,
  kind: NonNegativeInt,
})
  .annotate({ identifier: "SymbolSource" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const ResourceSource = Schema.Struct({
  ...filePartSourceBase,
  type: Schema.Literal("resource"),
  clientName: Schema.String,
  uri: Schema.String,
})
  .annotate({ identifier: "ResourceSource" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

const _FilePartSource = Schema.Union([FileSource, SymbolSource, ResourceSource]).annotate({
  discriminator: "type",
  identifier: "FilePartSource",
})
export const FilePartSource = Object.assign(_FilePartSource, { zod: zod(_FilePartSource) })

export const FilePart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("file"),
  mime: Schema.String,
  filename: Schema.optional(Schema.String),
  url: Schema.String,
  source: Schema.optional(_FilePartSource),
})
  .annotate({ identifier: "FilePart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type FilePart = Types.DeepMutable<Schema.Schema.Type<typeof FilePart>>

export const AgentPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("agent"),
  name: Schema.String,
  source: Schema.optional(
    Schema.Struct({
      value: Schema.String,
      start: NonNegativeInt,
      end: NonNegativeInt,
    }),
  ),
})
  .annotate({ identifier: "AgentPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type AgentPart = Types.DeepMutable<Schema.Schema.Type<typeof AgentPart>>

export const CompactionPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("compaction"),
  auto: Schema.Boolean,
  overflow: Schema.optional(Schema.Boolean),
  tail_start_id: Schema.optional(MessageID),
  estimated_tokens: Schema.optional(NonNegativeInt),
  estimated_limit: Schema.optional(NonNegativeInt),
  estimated_provider_id: Schema.optional(ProviderID),
  estimated_model_id: Schema.optional(ModelID),
})
  .annotate({ identifier: "CompactionPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type CompactionPart = Types.DeepMutable<Schema.Schema.Type<typeof CompactionPart>>

export const SubtaskPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("subtask"),
  prompt: Schema.String,
  description: Schema.String,
  agent: Schema.String,
  model: Schema.optional(
    Schema.Struct({
      providerID: ProviderID,
      modelID: ModelID,
    }),
  ),
  autoCandidates: Schema.optional(Schema.Array(Schema.String)),
  command: Schema.optional(Schema.String),
})
  .annotate({ identifier: "SubtaskPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type SubtaskPart = Types.DeepMutable<Schema.Schema.Type<typeof SubtaskPart>>

export const RetryPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("retry"),
  attempt: NonNegativeInt,
  error: APIError.EffectSchema,
  time: Schema.Struct({
    created: NonNegativeInt,
  }),
})
  .annotate({ identifier: "RetryPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type RetryPart = Omit<Types.DeepMutable<Schema.Schema.Type<typeof RetryPart>>, "error"> & {
  error: APIError
}

export const StepStartPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("step-start"),
  snapshot: Schema.optional(Schema.String),
})
  .annotate({ identifier: "StepStartPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type StepStartPart = Types.DeepMutable<Schema.Schema.Type<typeof StepStartPart>>

export const StepFinishPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("step-finish"),
  reason: Schema.String,
  snapshot: Schema.optional(Schema.String),
  cost: Schema.Finite,
  tokens: Schema.Struct({
    total: Schema.optional(NonNegativeInt),
    input: NonNegativeInt,
    output: NonNegativeInt,
    reasoning: NonNegativeInt,
    cache: Schema.Struct({
      read: NonNegativeInt,
      write: NonNegativeInt,
    }),
  }),
})
  .annotate({ identifier: "StepFinishPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type StepFinishPart = Types.DeepMutable<Schema.Schema.Type<typeof StepFinishPart>>

export const ToolStatePending = Schema.Struct({
  status: Schema.Literal("pending"),
  input: Schema.Record(Schema.String, Schema.Any),
  raw: Schema.String,
})
  .annotate({ identifier: "ToolStatePending" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ToolStatePending = Types.DeepMutable<Schema.Schema.Type<typeof ToolStatePending>>

export const ToolStateRunning = Schema.Struct({
  status: Schema.Literal("running"),
  input: Schema.Record(Schema.String, Schema.Any),
  title: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
  time: Schema.Struct({
    start: NonNegativeInt,
  }),
})
  .annotate({ identifier: "ToolStateRunning" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ToolStateRunning = Types.DeepMutable<Schema.Schema.Type<typeof ToolStateRunning>>

export const ToolStateCompleted = Schema.Struct({
  status: Schema.Literal("completed"),
  input: Schema.Record(Schema.String, Schema.Any),
  output: Schema.String,
  title: Schema.String,
  metadata: Schema.Record(Schema.String, Schema.Any),
  time: Schema.Struct({
    start: NonNegativeInt,
    end: NonNegativeInt,
    compacted: Schema.optional(NonNegativeInt),
  }),
  attachments: Schema.optional(Schema.Array(FilePart)),
})
  .annotate({ identifier: "ToolStateCompleted" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ToolStateCompleted = Types.DeepMutable<Schema.Schema.Type<typeof ToolStateCompleted>>

function truncateToolOutput(text: string, maxChars?: number) {
  if (!maxChars || text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n[Tool output truncated for compaction: omitted ${omitted} chars]`
}

export const ToolStateError = Schema.Struct({
  status: Schema.Literal("error"),
  input: Schema.Record(Schema.String, Schema.Any),
  error: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
  time: Schema.Struct({
    start: NonNegativeInt,
    end: NonNegativeInt,
  }),
})
  .annotate({ identifier: "ToolStateError" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ToolStateError = Types.DeepMutable<Schema.Schema.Type<typeof ToolStateError>>

const _ToolState = Schema.Union([ToolStatePending, ToolStateRunning, ToolStateCompleted, ToolStateError]).annotate({
  discriminator: "status",
  identifier: "ToolState",
})
// Cast the derived zod so downstream z.infer sees the same mutable shape that
// our exported TS types expose (the pre-migration Zod inferences were mutable).
export const ToolState = Object.assign(_ToolState, {
  zod: zod(_ToolState) as unknown as z.ZodType<
    ToolStatePending | ToolStateRunning | ToolStateCompleted | ToolStateError
  >,
})
export type ToolState = ToolStatePending | ToolStateRunning | ToolStateCompleted | ToolStateError

export const ToolPart = Schema.Struct({
  ...partBase,
  type: Schema.Literal("tool"),
  callID: Schema.String,
  tool: Schema.String,
  state: _ToolState,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
})
  .annotate({ identifier: "ToolPart" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type ToolPart = Omit<Types.DeepMutable<Schema.Schema.Type<typeof ToolPart>>, "state"> & {
  state: ToolState
}

const messageBase = {
  id: MessageID,
  sessionID: SessionID,
}

export const User = Schema.Struct({
  ...messageBase,
  role: Schema.Literal("user"),
  time: Schema.Struct({
    created: NonNegativeInt,
  }),
  format: Schema.optional(_Format),
  summary: Schema.optional(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      body: Schema.optional(Schema.String),
      diffs: Schema.Array(Snapshot.FileDiff),
    }),
  ),
  agent: Schema.String,
  model: Schema.Struct({
    providerID: ProviderID,
    modelID: ModelID,
    variant: Schema.optional(Schema.String),
    candidates: Schema.optional(Schema.Array(Schema.String)),
    autoCandidates: Schema.optional(Schema.Array(Schema.String)),
  }),
  system: Schema.optional(Schema.String),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
})
  .annotate({ identifier: "UserMessage" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type User = Types.DeepMutable<Schema.Schema.Type<typeof User>>

const _Part = Schema.Union([
  TextPart,
  SubtaskPart,
  ReasoningPart,
  FilePart,
  ToolPart,
  StepStartPart,
  StepFinishPart,
  SnapshotPart,
  PatchPart,
  AgentPart,
  RetryPart,
  CompactionPart,
]).annotate({ discriminator: "type", identifier: "Part" })
export const Part = Object.assign(_Part, {
  zod: zod(_Part) as unknown as z.ZodType<
    | TextPart
    | SubtaskPart
    | ReasoningPart
    | FilePart
    | ToolPart
    | StepStartPart
    | StepFinishPart
    | SnapshotPart
    | PatchPart
    | AgentPart
    | RetryPart
    | CompactionPart
  >,
})
export type Part =
  | TextPart
  | SubtaskPart
  | ReasoningPart
  | FilePart
  | ToolPart
  | StepStartPart
  | StepFinishPart
  | SnapshotPart
  | PatchPart
  | AgentPart
  | RetryPart
  | CompactionPart

// Zod discriminated union kept for the legacy Hono OpenAPI path.
const AssistantErrorZod = z.discriminatedUnion("name", [
  AuthError.Schema,
  NamedError.Unknown.Schema,
  OutputLengthError.Schema,
  AbortedError.Schema,
  LocalInterruptionError.Schema,
  StructuredOutputError.Schema,
  ContextOverflowError.Schema,
  ContentFilterError.Schema,
  APIError.Schema,
  StreamIncompleteError.Schema,
])
type AssistantError = z.infer<typeof AssistantErrorZod>

// Effect Schema for the same union — used by HttpApi OpenAPI generation.
const AssistantErrorSchema = Schema.Union([
  AuthError.EffectSchema,
  Schema.Struct({ name: Schema.Literal("UnknownError"), data: Schema.Struct({ message: Schema.String }) }).annotate({
    identifier: "UnknownError",
  }),
  OutputLengthError.EffectSchema,
  AbortedError.EffectSchema,
  LocalInterruptionError.EffectSchema,
  StructuredOutputError.EffectSchema,
  ContextOverflowError.EffectSchema,
  ContentFilterError.EffectSchema,
  APIError.EffectSchema,
  StreamIncompleteError.EffectSchema,
]).annotate({ discriminator: "name" })

// ── Prompt input schemas ─────────────────────────────────────────────────────
//
// Consumers of `SessionPrompt.PromptInput.parts` send part drafts without the
// ambient IDs (`messageID`, `sessionID`) that live on stored parts, and may
// omit `id` to let the server allocate one.  These Schema-Struct variants
// carry that shape, and `SessionPrompt.PromptInput` just references the
// derived `.zod` (no omit/partial gymnastics needed at the call site).

export const TextPartInput = Schema.Struct({
  id: Schema.optional(PartID),
  type: Schema.Literal("text"),
  text: Schema.String,
  synthetic: Schema.optional(Schema.Boolean),
  ignored: Schema.optional(Schema.Boolean),
  time: Schema.optional(
    Schema.Struct({
      start: NonNegativeInt,
      end: Schema.optional(NonNegativeInt),
    }),
  ),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
})
  .annotate({ identifier: "TextPartInput" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type TextPartInput = Types.DeepMutable<Schema.Schema.Type<typeof TextPartInput>>

export const FilePartInput = Schema.Struct({
  id: Schema.optional(PartID),
  type: Schema.Literal("file"),
  mime: Schema.String,
  filename: Schema.optional(Schema.String),
  url: Schema.String,
  source: Schema.optional(_FilePartSource),
})
  .annotate({ identifier: "FilePartInput" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type FilePartInput = Types.DeepMutable<Schema.Schema.Type<typeof FilePartInput>>

export const AgentPartInput = Schema.Struct({
  id: Schema.optional(PartID),
  type: Schema.Literal("agent"),
  name: Schema.String,
  source: Schema.optional(
    Schema.Struct({
      value: Schema.String,
      start: NonNegativeInt,
      end: NonNegativeInt,
    }),
  ),
})
  .annotate({ identifier: "AgentPartInput" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type AgentPartInput = Types.DeepMutable<Schema.Schema.Type<typeof AgentPartInput>>

export const SubtaskPartInput = Schema.Struct({
  id: Schema.optional(PartID),
  type: Schema.Literal("subtask"),
  prompt: Schema.String,
  description: Schema.String,
  agent: Schema.String,
  model: Schema.optional(
    Schema.Struct({
      providerID: ProviderID,
      modelID: ModelID,
    }),
  ),
  autoCandidates: Schema.optional(Schema.Array(Schema.String)),
  command: Schema.optional(Schema.String),
})
  .annotate({ identifier: "SubtaskPartInput" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type SubtaskPartInput = Types.DeepMutable<Schema.Schema.Type<typeof SubtaskPartInput>>

export const Assistant = Schema.Struct({
  ...messageBase,
  role: Schema.Literal("assistant"),
  time: Schema.Struct({
    created: NonNegativeInt,
    completed: Schema.optional(NonNegativeInt),
  }),
  error: Schema.optional(AssistantErrorSchema),
  parentID: MessageID,
  modelID: ModelID,
  providerID: ProviderID,
  /**
   * @deprecated
   */
  mode: Schema.String,
  agent: Schema.String,
  path: Schema.Struct({
    cwd: Schema.String,
    root: Schema.String,
  }),
  summary: Schema.optional(Schema.Boolean),
  cost: Schema.Finite,
  tokens: Schema.Struct({
    total: Schema.optional(NonNegativeInt),
    input: NonNegativeInt,
    output: NonNegativeInt,
    reasoning: NonNegativeInt,
    cache: Schema.Struct({
      read: NonNegativeInt,
      write: NonNegativeInt,
    }),
  }),
  structured: Schema.optional(Schema.Any),
  variant: Schema.optional(Schema.String),
  finish: Schema.optional(Schema.String),
})
  .annotate({ identifier: "AssistantMessage" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))
export type Assistant = Omit<Types.DeepMutable<Schema.Schema.Type<typeof Assistant>>, "error"> & {
  error?: AssistantError
}

const _Info = Schema.Union([User, Assistant]).annotate({ discriminator: "role", identifier: "Message" })
export const Info = Object.assign(_Info, {
  zod: zod(_Info) as unknown as z.ZodType<User | Assistant>,
})
export type Info = User | Assistant

const UpdatedEventSchema = Schema.Struct({
  sessionID: SessionID,
  info: _Info,
})

const RemovedEventSchema = Schema.Struct({
  sessionID: SessionID,
  messageID: MessageID,
})

const PartUpdatedEventSchema = Schema.Struct({
  sessionID: SessionID,
  part: _Part,
  time: NonNegativeInt,
})

const PartRemovedEventSchema = Schema.Struct({
  sessionID: SessionID,
  messageID: MessageID,
  partID: PartID,
})

export const Event = {
  Updated: SyncEvent.define({
    type: "message.updated",
    version: 1,
    aggregate: "sessionID",
    schema: UpdatedEventSchema,
  }),
  Removed: SyncEvent.define({
    type: "message.removed",
    version: 1,
    aggregate: "sessionID",
    schema: RemovedEventSchema,
  }),
  PartUpdated: SyncEvent.define({
    type: "message.part.updated",
    version: 1,
    aggregate: "sessionID",
    schema: PartUpdatedEventSchema,
  }),
  PartDelta: BusEvent.define(
    "message.part.delta",
    Schema.Struct({
      sessionID: SessionID,
      messageID: MessageID,
      partID: PartID,
      field: Schema.String,
      delta: Schema.String,
    }),
  ),
  PartRemoved: SyncEvent.define({
    type: "message.part.removed",
    version: 1,
    aggregate: "sessionID",
    schema: PartRemovedEventSchema,
  }),
}

export const WithParts = Schema.Struct({
  info: _Info,
  parts: Schema.Array(_Part),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type WithParts = {
  info: Info
  parts: Part[]
}

const Cursor = Schema.Struct({
  id: MessageID,
  time: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
})
type Cursor = typeof Cursor.Type

const decodeCursor = Schema.decodeUnknownSync(Cursor)

export const cursor = {
  encode(input: Cursor) {
    return Buffer.from(JSON.stringify(input)).toString("base64url")
  },
  decode(input: string) {
    return decodeCursor(JSON.parse(Buffer.from(input, "base64url").toString("utf8")))
  },
}

export function normalizeTokenValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return 0
  return value
}

type TokenContext = {
  sessionID: SessionID
  messageID: MessageID
  partID?: PartID
}

function normalizeTokenField(context: TokenContext, field: string, value: unknown) {
  const normalized = normalizeTokenValue(value)
  if (normalized !== value) {
    log.warn("invalid legacy token statistics", {
      sessionID: context.sessionID,
      messageID: context.messageID,
      partID: context.partID,
      field,
      value,
    })
  }
  return normalized
}

function normalizeTokens(tokens: unknown, context: TokenContext) {
  if (!tokens || typeof tokens !== "object") return tokens
  const source = tokens as Record<string, unknown>
  const cache = source.cache && typeof source.cache === "object" ? (source.cache as Record<string, unknown>) : {}
  return {
    ...source,
    ...(source.total === undefined ? {} : { total: normalizeTokenField(context, "total", source.total) }),
    input: normalizeTokenField(context, "input", source.input),
    output: normalizeTokenField(context, "output", source.output),
    reasoning: normalizeTokenField(context, "reasoning", source.reasoning),
    cache: {
      ...cache,
      read: normalizeTokenField(context, "cache.read", cache.read),
      write: normalizeTokenField(context, "cache.write", cache.write),
    },
  }
}

const info = (row: typeof MessageTable.$inferSelect) => {
  const data = row.data as unknown as Info
  return {
    ...data,
    id: row.id,
    sessionID: row.session_id,
    ...(data.role === "assistant"
      ? {
          tokens: normalizeTokens(data.tokens, {
            sessionID: row.session_id,
            messageID: row.id,
          }) as typeof data.tokens,
        }
      : {}),
  } as Info
}

const part = (row: typeof PartTable.$inferSelect) => {
  const data = row.data as unknown as Part
  return {
    ...data,
    id: row.id,
    sessionID: row.session_id,
    messageID: row.message_id,
    ...(data.type === "step-finish"
      ? {
          tokens: normalizeTokens(data.tokens, {
            sessionID: row.session_id,
            messageID: row.message_id,
            partID: row.id,
          }) as typeof data.tokens,
        }
      : {}),
  } as Part
}

const older = (row: Cursor) =>
  or(lt(MessageTable.time_created, row.time), and(eq(MessageTable.time_created, row.time), lt(MessageTable.id, row.id)))

function hydrate(rows: (typeof MessageTable.$inferSelect)[]) {
  const ids = rows.map((row) => row.id)
  const partByMessage = new Map<string, Part[]>()
  if (ids.length > 0) {
    const partRows = Database.use((db) =>
      db
        .select()
        .from(PartTable)
        .where(inArray(PartTable.message_id, ids))
        .orderBy(PartTable.message_id, PartTable.id)
        .all(),
    )
    for (const row of partRows) {
      const next = part(row)
      const list = partByMessage.get(row.message_id)
      if (list) list.push(next)
      else partByMessage.set(row.message_id, [next])
    }
  }

  return rows.map((row) => ({
    info: info(row),
    parts: partByMessage.get(row.id) ?? [],
  }))
}

const INTERNAL_METADATA_KEYS = new Set([
  "thinking_cleared",
  "compaction_replay",
  "compaction_continue",
  "compaction_skill_cleared",
  "compaction_noop",
  "leadingTextPartID",
  "providerExecuted",
  "octo",
])

/**
 * Keep only schema-valid provider metadata. OctoAgent business markers are
 * persisted on parts for UI/replay semantics, but must never reach provider
 * options (AI SDK expects Record<string, Record<string, JSONValue>>).
 */
function providerMeta(metadata: Record<string, any> | undefined) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined
  const result: Record<string, Record<string, any>> = {}
  for (const [key, value] of Object.entries(metadata)) {
    if (INTERNAL_METADATA_KEYS.has(key)) continue
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    result[key] = value as Record<string, any>
  }
  return Object.keys(result).length > 0 ? result : undefined
}

export const toModelMessagesEffect = Effect.fnUntraced(function* (
  input: WithParts[],
  model: Provider.Model,
  options?: { stripMedia?: boolean; toolOutputMaxChars?: number },
) {
  const diag = ModelMessageDiagnostics.isEnabled()
  const diagSources = diag ? new Map<string, ModelMessageDiagnostics.SourceMessage>() : undefined
  const result: UIMessage[] = []
  const toolNames = new Set<string>()
  // Track media from tool results that need to be injected as user messages
  // for providers that don't support media in tool results.
  //
  // OpenAI-compatible APIs only support string content in tool results, so we need
  // to extract media and inject as user messages. Other SDKs (anthropic, google,
  // bedrock) handle type: "content" with media parts natively.
  //
  // Only apply this workaround if the model actually supports image input -
  // otherwise there's no point extracting images.
  const supportsMediaInToolResults = (() => {
    if (model.api.npm === "@ai-sdk/anthropic") return true
    if (model.api.npm === "@ai-sdk/openai") return true
    if (model.api.npm === "@ai-sdk/amazon-bedrock") return true
    if (model.api.npm === "@ai-sdk/google-vertex/anthropic") return true
    if (model.api.npm === "@ai-sdk/google") {
      const id = model.api.id.toLowerCase()
      return id.includes("gemini-3") && !id.includes("gemini-2")
    }
    return false
  })()

  const toModelOutput = (options: { toolCallId: string; input: unknown; output: unknown }) => {
    const output = options.output
    if (typeof output === "string") {
      return { type: "text", value: output }
    }

    if (typeof output === "object") {
      const outputObject = output as {
        text: string
        attachments?: Array<{ mime: string; url: string }>
      }
      const attachments = (outputObject.attachments ?? []).filter((attachment) => {
        return attachment.url.startsWith("data:") && attachment.url.includes(",")
      })

      return {
        type: "content",
        value: [
          ...(outputObject.text ? [{ type: "text", text: outputObject.text }] : []),
          ...attachments.map((attachment) => ({
            type: "media",
            mediaType: attachment.mime,
            data: iife(() => {
              const commaIndex = attachment.url.indexOf(",")
              return commaIndex === -1 ? attachment.url : attachment.url.slice(commaIndex + 1)
            }),
          })),
        ],
      }
    }

    return { type: "json", value: output as never }
  }

  for (const msg of input) {
    if (msg.parts.length === 0) continue

    if (msg.info.role === "user") {
      const userMessage: UIMessage = {
        id: msg.info.id,
        role: "user",
        parts: [],
      }
      result.push(userMessage)
      const origins = diag ? ([] as ModelMessageDiagnostics.OriginPart[]) : undefined
      for (const part of msg.parts) {
        if (part.type === "text" && !part.ignored) {
          userMessage.parts.push({
            type: "text",
            text: part.text,
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "text" })
        }
        // text/plain and directory files are converted into text parts, ignore them
        if (part.type === "file" && part.mime !== "text/plain" && part.mime !== "application/x-directory") {
          if (options?.stripMedia && isMedia(part.mime)) {
            userMessage.parts.push({
              type: "text",
              text: `[Attached ${part.mime}: ${part.filename ?? "file"}]`,
            })
          } else {
            userMessage.parts.push({
              type: "file",
              url: part.url,
              mediaType: part.mime,
              filename: part.filename,
            })
          }
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "file", mediaType: part.mime })
        }

        if (part.type === "compaction") {
          userMessage.parts.push({
            type: "text",
            text: "What did we do so far?",
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "compaction", synthetic: true })
        }
        if (part.type === "subtask") {
          userMessage.parts.push({
            type: "text",
            text: "The following tool was executed by the user",
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "subtask", synthetic: true })
        }
      }
      if (diagSources && origins) {
        diagSources.set(userMessage.id, {
          messageID: msg.info.id,
          role: "user",
          parts: origins,
        })
      }
    }

    if (msg.info.role === "assistant") {
      const differentModel = `${model.providerID}/${model.id}` !== `${msg.info.providerID}/${msg.info.modelID}`
      const media: Array<{ mime: string; url: string; id: PartID; messageID: MessageID }> = []

      const error = msg.info.error
      const abortedReplay =
        error !== undefined &&
        AbortedError.isInstance(error) &&
        msg.parts.some((part) => part.type !== "step-start" && part.type !== "reasoning")
      // Stream-incomplete / local-interruption turns may contain real text, reasoning and
      // completed tools. Keep those, while the normal part conversion turns pending/running
      // tools into explicit interrupted tool results so replay never implies an unknown execution.
      const recoverableReplay =
        error !== undefined &&
        SessionRecovery.isRecoverableAssistantError(error) &&
        SessionRecovery.hasReplayableContent(msg.parts)
      if (error && !abortedReplay && !recoverableReplay) continue
      const assistantMessage: UIMessage = {
        id: msg.info.id,
        role: "assistant",
        parts: [],
      }
      const origins = diag ? ([] as ModelMessageDiagnostics.OriginPart[]) : undefined
      // Anthropic adaptive thinking can persist assistant turns like:
      // step-start, reasoning(signature), text(""), step-start,
      // reasoning(signature). The empty text part is a structural separator,
      // but it does not carry the signature metadata itself. Dropping it shifts
      // signed thinking positions after step-start splitting/provider regrouping;
      // keeping it as "" is filtered by the AI SDK and rejected by Anthropic.
      // It is unclear whether this shape originates in our stream processing,
      // a proxy, or a lower-level library, but preserving a non-empty separator
      // here is the only safe replay point we have.
      // Use a single space so the separator survives replay without changing
      // the neighboring signed reasoning blocks. Bedrock-hosted Claude stores
      // the same signature under the bedrock metadata namespace.
      const hasSignedReasoning = msg.parts.some((part) => {
        if (part.type !== "reasoning") return false
        return part.metadata?.anthropic?.signature != null || part.metadata?.bedrock?.signature != null
      })
      for (const part of msg.parts) {
        if (part.type === "text") {
          const text = part.text === "" && hasSignedReasoning ? " " : part.text
          assistantMessage.parts.push({
            type: "text",
            text,
            ...(differentModel ? {} : { providerMetadata: providerMeta(part.metadata) }),
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "text" })
        }
        if (part.type === "step-start") {
          assistantMessage.parts.push({
            type: "step-start",
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "step-start" })
        }
        if (part.type === "tool") {
          if (SessionRecovery.isInterruptedPlaceholder(part)) continue
          toolNames.add(part.tool)
          if (part.state.status === "completed") {
            const compacted = part.state.time.compacted !== undefined
            const outputText = compacted
              ? "[Old tool result content cleared]"
              : truncateToolOutput(part.state.output, options?.toolOutputMaxChars)
            const attachments = compacted || options?.stripMedia ? [] : (part.state.attachments ?? [])

            // For providers that don't support media in tool results, extract media files
            // (images, PDFs) to be sent as a separate user message
            const mediaAttachments = attachments.filter((a) => isMedia(a.mime))
            const nonMediaAttachments = attachments.filter((a) => !isMedia(a.mime))
            if (!supportsMediaInToolResults && mediaAttachments.length > 0) {
              media.push(...mediaAttachments)
            }
            const finalAttachments = supportsMediaInToolResults ? attachments : nonMediaAttachments

            const output =
              finalAttachments.length > 0
                ? {
                    text: outputText,
                    attachments: finalAttachments,
                  }
                : outputText

            assistantMessage.parts.push({
              type: ("tool-" + part.tool) as `tool-${string}`,
              state: "output-available",
              toolCallId: part.callID,
              input: part.state.input,
              output,
              ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
              ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
            })
            origins?.push({ messageID: msg.info.id, partID: part.id, partType: "tool", toolCallId: part.callID })
          }
          if (part.state.status === "error") {
            const output = part.state.metadata?.interrupted === true ? part.state.metadata.output : undefined
            if (typeof output === "string") {
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-available",
                toolCallId: part.callID,
                input: part.state.input,
                output,
                ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
                ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
              })
            } else {
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-error",
                toolCallId: part.callID,
                input: part.state.input,
                errorText: part.state.metadata?.resultUnknown ? UNKNOWN_TOOL_RESULT : part.state.error,
                ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
                ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
              })
            }
            origins?.push({ messageID: msg.info.id, partID: part.id, partType: "tool", toolCallId: part.callID })
          }
          // Handle pending/running tool calls to prevent dangling tool_use blocks.
          // pending 参数尚未形成完整 JSON 时直接丢弃，避免把残缺参数送入下一次模型请求。
          if (SessionRecovery.isIncompletePendingTool(part)) continue
          // Anthropic/Claude APIs require every tool_use to have a corresponding tool_result
          if (part.state.status === "pending" || part.state.status === "running") {
            assistantMessage.parts.push({
              type: ("tool-" + part.tool) as `tool-${string}`,
              state: "output-error",
              toolCallId: part.callID,
              input: part.state.input,
              errorText: part.state.status === "running" ? UNKNOWN_TOOL_RESULT : "[Tool execution was interrupted]",
              ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
              ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
            })
            origins?.push({ messageID: msg.info.id, partID: part.id, partType: "tool", toolCallId: part.callID })
          }
        }
        if (part.type === "reasoning") {
          if (differentModel) {
            if (part.text.trim().length > 0) {
              assistantMessage.parts.push({
                type: "text",
                text: part.text,
              })
              origins?.push({ messageID: msg.info.id, partID: part.id, partType: "reasoning" })
            }
            continue
          }
          assistantMessage.parts.push({
            type: "reasoning",
            text: part.text,
            providerMetadata: providerMeta(part.metadata),
          })
          origins?.push({ messageID: msg.info.id, partID: part.id, partType: "reasoning" })
        }
      }
      if (assistantMessage.parts.length > 0) {
        result.push(assistantMessage)
        if (diagSources && origins) {
          diagSources.set(assistantMessage.id, {
            messageID: msg.info.id,
            role: "assistant",
            summary: msg.info.summary === true,
            differentModel,
            sourceProviderID: msg.info.providerID,
            sourceModelID: msg.info.modelID,
            parts: origins,
          })
        }
        // Inject pending media as a user message for providers that don't support
        // media (images, PDFs) in tool results
        if (media.length > 0) {
          const syntheticID = MessageID.ascending()
          result.push({
            id: syntheticID,
            role: "user",
            parts: [
              {
                type: "text" as const,
                text: SYNTHETIC_ATTACHMENT_PROMPT,
              },
              ...media.map((attachment) => ({
                type: "file" as const,
                url: attachment.url,
                mediaType: attachment.mime,
              })),
            ],
          })
          if (diagSources) {
            diagSources.set(syntheticID, {
              messageID: msg.info.id,
              role: "user",
              synthetic: true,
              syntheticMessageID: syntheticID,
              differentModel,
              sourceProviderID: msg.info.providerID,
              sourceModelID: msg.info.modelID,
              parts: [
                { partType: "synthetic", synthetic: true },
                ...media.map((attachment) => ({
                  messageID: attachment.messageID,
                  partID: attachment.id,
                  partType: "file",
                  synthetic: true,
                  mediaType: attachment.mime,
                })),
              ],
            })
          }
        }
      }
    }
  }

  const tools = Object.fromEntries(Array.from(toolNames).map((toolName) => [toolName, { toModelOutput }]))
  const uiMessages = result.filter((msg) => msg.parts.some((part) => part.type !== "step-start"))
  const bindings = diag && diagSources ? ModelMessageDiagnostics.buildBindings(uiMessages, diagSources) : undefined

  const converted = yield* Effect.promise(() =>
    convertToModelMessages(
      uiMessages,
      {
        //@ts-expect-error (convertToModelMessages expects a ToolSet but only actually needs tools[name]?.toModelOutput)
        tools,
      },
    ),
  )
  if (bindings) ModelMessageDiagnostics.attachProvenance(converted, bindings)
  return converted
})

export function toModelMessages(
  input: WithParts[],
  model: Provider.Model,
  options?: { stripMedia?: boolean; toolOutputMaxChars?: number },
): Promise<ModelMessage[]> {
  return Effect.runPromise(toModelMessagesEffect(input, model, options).pipe(Effect.provide(EffectLogger.layer)))
}

export function page(input: { sessionID: SessionID; limit: number; before?: string; traceId?: string }) {
  const traceId = input.traceId ?? "-"
  const dbStarted = performance.now()
  const before = input.before ? cursor.decode(input.before) : undefined
  const where = before
    ? and(eq(MessageTable.session_id, input.sessionID), older(before))
    : eq(MessageTable.session_id, input.sessionID)
  const rows = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(where)
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(input.limit + 1)
      .all(),
  )
  if (rows.length === 0) {
    const row = Database.use((db) =>
      db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get(),
    )
    if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
    return {
      items: [] as WithParts[],
      more: false,
    }
  }

  perfInfo(PerfPrefix.message, "db.complete", {
    traceId,
    durationMs: elapsedMs(dbStarted),
    rows: rows.length,
    limit: input.limit,
  })
  const more = rows.length > input.limit
  const slice = more ? rows.slice(0, input.limit) : rows
  const hydrateStarted = performance.now()
  const items = hydrate(slice)
  perfInfo(PerfPrefix.message, "hydrate.complete", {
    traceId,
    durationMs: elapsedMs(hydrateStarted),
    items: items.length,
    parts: items.reduce((count, item) => count + item.parts.length, 0),
  })
  items.reverse()
  const tail = slice.at(-1)
  return {
    items,
    more,
    cursor: more && tail ? cursor.encode({ id: tail.id, time: tail.time_created }) : undefined,
  }
}

// ---------------------------------------------------------------------------
// 记忆提取专用:有界 keyset 读取(不改变 page/stream 语义)
// - after 游标:按 (time_created, id) 升序取游标之后的消息
// - 无 after:取最近 limit 条(降序取回后反转),用于首次/游标丢失的有界回填
// - textOnlyParts:在 SQL 层只投影 text 类型 Part,工具输出/附件不进入内存
// 两者都只读 limit + 1 条判断余量,工作量与新增消息相关、与历史总长度无关
// ---------------------------------------------------------------------------
// 复合列范围比较 (time_created, id) > (?, ?):SQLite 可直接用复合索引
// message_session_time_created_id_idx 做区间定位(SEARCH ... (time_created,id)>(?,?));
// 旧写法 time_created > ? OR (time_created = ? AND id > ?) 只能命中 session_id 前缀,
// 会扫描该会话全部索引项再过滤。语义同为「时间戳在前,同时间戳按 id 升序」。
const newer = (row: { id: string; time: number }) =>
  sql`(${MessageTable.time_created}, ${MessageTable.id}) > (${row.time}, ${row.id})`

function hydrateTextOnly(rows: (typeof MessageTable.$inferSelect)[]) {
  const ids = rows.map((row) => row.id)
  const partByMessage = new Map<string, Part[]>()
  if (ids.length > 0) {
    const partRows = Database.use((db) =>
      db
        .select()
        .from(PartTable)
        .where(and(inArray(PartTable.message_id, ids), sql`json_extract(${PartTable.data}, '$.type') = 'text'`))
        .orderBy(PartTable.message_id, PartTable.id)
        .all(),
    )
    for (const row of partRows) {
      const next = part(row)
      const list = partByMessage.get(row.message_id)
      if (list) list.push(next)
      else partByMessage.set(row.message_id, [next])
    }
  }
  return rows.map((row) => ({ info: info(row), parts: partByMessage.get(row.id) ?? [] }))
}

// 测试/诊断用:返回 readWindow 实际 SQL 的 EXPLAIN QUERY PLAN 明细
function windowClause(input: { sessionID: SessionID; after?: { id: string; time: number } }) {
  const where = input.after
    ? and(eq(MessageTable.session_id, input.sessionID), newer(input.after))
    : eq(MessageTable.session_id, input.sessionID)
  const order = input.after
    ? [asc(MessageTable.time_created), asc(MessageTable.id)]
    : [desc(MessageTable.time_created), desc(MessageTable.id)]
  return { where, order }
}

// 测试/诊断用:返回 readWindow 实际 SQL 的 EXPLAIN QUERY PLAN 明细
export function explainReadWindow(input: {
  sessionID: SessionID
  after?: { id: string; time: number }
  limit: number
}): string[] {
  const { where, order } = windowClause(input)
  const built = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(where)
      .orderBy(...order)
      .limit(input.limit + 1)
      .toSQL(),
  )
  const rows = Database.Client()
    .$client.query(`EXPLAIN QUERY PLAN ${built.sql}`)
    .all(...(built.params as Array<string | number | null>)) as Array<{ detail: string }>
  return rows.map((row) => row.detail)
}

export function readWindow(input: {
  sessionID: SessionID
  after?: { id: string; time: number }
  limit: number
  textOnlyParts?: boolean
}): { items: WithParts[]; more: boolean } {
  const { where, order } = windowClause(input)
  const rows = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(where)
      .orderBy(...order)
      .limit(input.limit + 1)
      .all(),
  )
  const more = rows.length > input.limit
  const slice = more ? rows.slice(0, input.limit) : rows.slice()
  if (!input.after) slice.reverse()
  return { items: input.textOnlyParts ? hydrateTextOnly(slice) : hydrate(slice), more }
}

// 旧游标(裸 messageID)→ keyset 排序键;消息已删除 → undefined(调用方按有界回填处理)
export function locateMessage(input: { sessionID: SessionID; messageID: string }) {
  const row = Database.use((db) =>
    db
      .select({ id: MessageTable.id, time: MessageTable.time_created })
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, input.sessionID), eq(MessageTable.id, input.messageID as MessageID)))
      .get(),
  )
  return row ? { id: row.id as string, time: row.time } : undefined
}

// 最后一条用户消息(有界单条查询,不物化历史);提取模型回退选择用
export function latestUserMessage(sessionID: SessionID): Info | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, sessionID), sql`json_extract(${MessageTable.data}, '$.role') = 'user'`))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get(),
  )
  return row ? info(row) : undefined
}

// 最新一条 assistant 消息(有界单条查询,不物化历史)。记忆提取在 Auto 路由下
// 需要「会话实际在用的模型」:有界窗口可能停在游标后较早位置,窗口里取不到最新一轮
export function latestAssistantMessage(sessionID: SessionID): Info | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, sessionID), sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get(),
  )
  return row ? info(row) : undefined
}

// 会话内消息条数的有界探测(最多读 limit 条),用于「会话是否已有对话」判断
export function countUpTo(sessionID: SessionID, limit: number) {
  return Database.use(
    (db) =>
      db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(eq(MessageTable.session_id, sessionID))
        .limit(limit)
        .all().length,
  )
}

export function* stream(sessionID: SessionID) {
  const size = 50
  let before: string | undefined
  while (true) {
    const next = page({ sessionID, limit: size, before })
    if (next.items.length === 0) break
    for (let i = next.items.length - 1; i >= 0; i--) {
      yield next.items[i]
    }
    if (!next.more || !next.cursor) break
    before = next.cursor
  }
}

/**
 * 只读取当前原始用户消息下的 assistant 消息，避免恢复阶段全量加载长会话。
 * 从最新消息向前分页，找到父用户消息即停止；页数上限防止异常会话无界扫描。
 */
export function taskMessages(input: { sessionID: SessionID; parentID: MessageID; pageSize?: number }) {
  const collected: WithParts[] = []
  const limit = input.pageSize ?? 100
  let before: string | undefined
  for (let scanned = 0; scanned < 20; scanned++) {
    const next = page({ sessionID: input.sessionID, limit, before })
    for (let i = next.items.length - 1; i >= 0; i--) {
      const message = next.items[i]
      if (message.info.role === "user" && message.info.id === input.parentID) return collected.reverse()
      if (message.info.role === "assistant" && message.info.parentID === input.parentID) collected.push(message)
    }
    if (!next.more || !next.cursor) break
    before = next.cursor
  }
  return collected.reverse()
}

/** synthetic 继续生成消息携带的原始用户任务关联字段。 */
export const RECOVERY_ROOT_USER_MESSAGE_ID = "recovery_root_user_message_id"

type UserContinuation = { continuation: boolean; root?: string }

/**
 * 判断 user 消息是否属于前一个逻辑轮次的续跑注入：
 * - 自动压缩生成的 compaction 消息（auto=true）不产生新轮次；
 * - compaction_replay / compaction_continue 是压缩后重建的续跑消息；
 * - continue_recovery 是 session.continue 注入的错误恢复消息。
 * 手动 /compact 的 auto=false compaction 消息是独立轮次，不在此列。
 */
function userContinuation(parts: readonly Part[]): UserContinuation {
  let continuation = false
  let root: string | undefined
  for (const part of parts) {
    if (part.type === "compaction" && part.auto === true) continuation = true
    if (part.type !== "text") continue
    const metadata = part.metadata as Record<string, unknown> | undefined
    if (metadata?.compaction_replay === true || metadata?.compaction_continue === true) continuation = true
    if (metadata?.continue_recovery === true) {
      continuation = true
      if (typeof metadata[RECOVERY_ROOT_USER_MESSAGE_ID] === "string") root = metadata[RECOVERY_ROOT_USER_MESSAGE_ID] as string
    }
  }
  return { continuation, root }
}

/** 有界查找当前用户消息之前最近一条真实用户消息（跳过续跑/自动压缩注入）。 */
function previousRealUserMessage(input: { sessionID: SessionID; before: MessageID }): WithParts | undefined {
  const row = Database.use((db) =>
    db
      .select({ id: MessageTable.id, time: MessageTable.time_created })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, input.before), eq(MessageTable.session_id, input.sessionID)))
      .get(),
  )
  if (!row) return undefined
  const rows = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
          older({ id: row.id as MessageID, time: row.time }),
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(100)
      .all(),
  )
  for (const candidate of rows) {
    const candidateParts = parts(candidate.id as MessageID)
    if (!userContinuation(candidateParts).continuation) {
      return { info: info(candidate), parts: candidateParts }
    }
  }
  return undefined
}

/**
 * 跟随 session.continue / 自动压缩注入的用户消息，找到原始逻辑用户任务。
 * 显式 recovery_root_user_message_id 优先；旧历史或压缩续跑消息缺少显式 root 时，
 * 有界回溯最近一条真实用户消息（最多 100 条用户消息），不做全量历史扫描。
 */
export function recoveryRootUserMessageID(input: { sessionID: SessionID; userMessageID: MessageID }): MessageID {
  let current = input.userMessageID
  for (let depth = 0; depth < 8; depth++) {
    const currentParts = parts(current)
    const marker = userContinuation(currentParts)
    if (!marker.continuation) return current
    if (marker.root) {
      const next = MessageID.make(marker.root)
      if (next === current) return current
      current = next
      continue
    }
    const previous = previousRealUserMessage({ sessionID: input.sessionID, before: current })
    if (!previous || previous.info.id === current) return current
    current = previous.info.id
  }
  return current
}

/**
 * 读取同一原始用户任务链（原始消息 + 其后的续跑/自动压缩注入消息）下的
 * assistant 消息。仅恢复路径调用，分页上限与 taskMessages 一致。
 */
export function logicalTaskMessages(input: { sessionID: SessionID; userMessageID: MessageID; pageSize?: number }) {
  const root = recoveryRootUserMessageID({ sessionID: input.sessionID, userMessageID: input.userMessageID })
  const chain = new Set<string>([root])
  const collected: WithParts[] = []
  const limit = input.pageSize ?? 100
  let before: string | undefined
  let done = false
  for (let scanned = 0; scanned < 20 && !done; scanned++) {
    const next = page({ sessionID: input.sessionID, limit, before })
    for (let i = next.items.length - 1; i >= 0; i--) {
      const message = next.items[i]
      collected.push(message)
      if (message.info.role === "user" && message.info.id === root) {
        done = true
        break
      }
    }
    if (!next.more || !next.cursor) break
    before = next.cursor
  }
  let currentRoot: string | undefined
  for (const message of collected.reverse()) {
    if (message.info.role !== "user") continue
    const marker = userContinuation(message.parts)
    if (!marker.continuation) {
      currentRoot = message.info.id
      continue
    }
    const effectiveRoot = marker.root ?? currentRoot ?? message.info.id
    if (effectiveRoot === root) chain.add(message.info.id)
  }
  return collected.filter(
    (message) =>
      message.info.role === "assistant" &&
      message.info.summary !== true &&
      chain.has(message.info.parentID),
  )
}

export function parts(message_id: MessageID) {
  const rows = Database.use((db) =>
    db.select().from(PartTable).where(eq(PartTable.message_id, message_id)).orderBy(PartTable.id).all(),
  )
  return rows.map(part)
}

export function get(input: { sessionID: SessionID; messageID: MessageID }): WithParts {
  const row = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
      .get(),
  )
  if (!row) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
  return {
    info: info(row),
    parts: parts(input.messageID),
  }
}

/**
 * 手动压缩 no-op 成功收据:summary 形态(summary+finish+无 error,客户端四态机据此
 * 显示"会话已压缩")但文本 part 带 compaction_noop 标记(嵌套在 octo 命名空间下——
 * assistant 文本 part 的 metadata 会被 toModelMessages 原样转发为 providerMetadata,
 * AI SDK 校验要求嵌套 provider record,平铺标记会导致下一次发送 InvalidPromptError)。
 * 语义上没有发生真实压缩:filterCompacted 不把它算作折叠边界,completedCompactions
 * (compaction.ts)不把它算作前次摘要——锚定链(previousSummary)不被它覆盖。
 */
export function isNoopCompactionSummary(msg: WithParts) {
  return (
    msg.info.role === "assistant" &&
    !!msg.info.summary &&
    !!msg.info.finish &&
    !msg.info.error &&
    msg.parts.some(
      (part) => part.type === "text" && part.metadata?.["octo"]?.["compaction_noop"] === true,
    )
  )
}

export function filterCompacted(msgs: Iterable<WithParts>) {
  const result = [] as WithParts[]
  const completed = new Set<string>()
  let retain: MessageID | undefined
  for (const msg of msgs) {
    result.push(msg)
    if (retain) {
      if (msg.info.id === retain) break
      continue
    }
    if (msg.info.role === "user" && completed.has(msg.info.id)) {
      const part = msg.parts.find((item): item is CompactionPart => item.type === "compaction")
      if (!part) continue
      if (!part.tail_start_id) break
      retain = part.tail_start_id
      if (msg.info.id === retain) break
      continue
    }
    if (msg.info.role === "user" && completed.has(msg.info.id) && msg.parts.some((part) => part.type === "compaction"))
      break
    if (
      msg.info.role === "assistant" &&
      msg.info.summary &&
      msg.info.finish &&
      !msg.info.error &&
      !isNoopCompactionSummary(msg)
    )
      completed.add(msg.info.parentID)
  }
  result.reverse()
  const compactionIndex = result.findLastIndex(
    (msg) =>
      msg.info.role === "user" &&
      msg.parts.some((item): item is CompactionPart => item.type === "compaction" && item.tail_start_id !== undefined),
  )
  const compaction = result[compactionIndex]
  const part = compaction?.parts.find(
    (item): item is CompactionPart => item.type === "compaction" && item.tail_start_id !== undefined,
  )
  const summaryIndex = compaction
    ? result.findIndex(
        (msg, index) =>
          index > compactionIndex &&
          msg.info.role === "assistant" &&
          msg.info.summary &&
          msg.info.parentID === compaction.info.id,
      )
    : -1
  const tailIndex = part?.tail_start_id ? result.findIndex((msg) => msg.info.id === part.tail_start_id) : -1
  if (tailIndex >= 0 && tailIndex < compactionIndex && summaryIndex > compactionIndex) {
    return [
      ...result.slice(compactionIndex, summaryIndex + 1),
      ...result.slice(tailIndex, compactionIndex),
      ...result.slice(summaryIndex + 1),
    ]
  }
  return result
}

export const filterCompactedEffect = Effect.fnUntraced(function* (sessionID: SessionID) {
  return filterCompacted(stream(sessionID))
})

export function fromError(
  e: unknown,
  ctx: { providerID: ProviderID; aborted?: boolean },
): NonNullable<Assistant["error"]> {
  switch (true) {
    case e instanceof DOMException && e.name === "AbortError":
      return new AbortedError(
        { message: e.message },
        {
          cause: e,
        },
      ).toObject()
    case OutputLengthError.isInstance(e):
      return e
    case LoadAPIKeyError.isInstance(e):
      return new AuthError(
        {
          providerID: ctx.providerID,
          message: e.message,
        },
        { cause: e },
      ).toObject()
    case (e as SystemError)?.code === "ECONNRESET":
      return new APIError(
        {
          message: "Connection reset by server",
          isRetryable: true,
          metadata: {
            code: (e as SystemError).code ?? "",
            syscall: (e as SystemError).syscall ?? "",
            message: (e as SystemError).message ?? "",
          },
        },
        { cause: e },
      ).toObject()
    case e instanceof Error && (e as FetchDecompressionError).code === "ZlibError":
      if (ctx.aborted) {
        return new AbortedError({ message: e.message }, { cause: e }).toObject()
      }
      return new APIError(
        {
          message: "Response decompression failed",
          isRetryable: true,
          metadata: {
            code: (e as FetchDecompressionError).code,
            message: e.message,
          },
        },
        { cause: e },
      ).toObject()
    case ProviderError.isCancelled(e):
      return new AbortedError(
        { message: e instanceof Error ? e.message : "Aborted" },
        { cause: e },
      ).toObject()
    case e instanceof Error && e.name === "ModelRoutingLocalInterruption":
      return new LocalInterruptionError(
        {
          message: errorMessage(e),
          reason: "reason" in e && typeof e.reason === "string" ? e.reason : undefined,
        },
        { cause: e },
      ).toObject()
    case ProviderError.isStreamIncomplete(e):
      return new StreamIncompleteError(
        { message: "Response stream ended without a finish reason." },
        { cause: e },
      ).toObject()
    case APICallError.isInstance(e):
      const parsed = ProviderError.parseAPICallError({
        providerID: ctx.providerID,
        error: e,
      })
      if (parsed.type === "context_overflow") {
        return new ContextOverflowError(
          {
            message: parsed.message,
            responseBody: parsed.responseBody,
          },
          { cause: e },
        ).toObject()
      }

      return new APIError(
        {
          message: parsed.message,
          statusCode: parsed.statusCode,
          isRetryable: parsed.isRetryable,
          responseHeaders: parsed.responseHeaders,
          responseBody: parsed.responseBody,
          metadata: parsed.metadata,
        },
        { cause: e },
      ).toObject()
    case ProviderError.isResponseProcessingFailure(e): {
      const failure = ProviderError.responseProcessingFailure(e)!
      return new APIError(
        {
          message: ProviderError.responseFailureUserMessage(e),
          isRetryable: ProviderError.isResponseFailureRecoverable(failure.category),
          metadata: ProviderError.responseFailureMetadata(e),
        },
        { cause: e },
      ).toObject()
    }
    case e instanceof Error:
      return new NamedError.Unknown({ message: errorMessage(e) }, { cause: e }).toObject()
    default:
      try {
        const parsed = ProviderError.parseStreamError(e)
        if (parsed) {
          if (parsed.type === "context_overflow") {
            return new ContextOverflowError(
              {
                message: parsed.message,
                responseBody: parsed.responseBody,
              },
              { cause: e },
            ).toObject()
          }
          return new APIError(
            {
              message: parsed.message,
              isRetryable: parsed.isRetryable,
              responseBody: parsed.responseBody,
            },
            {
              cause: e,
            },
          ).toObject()
        }
      } catch {}
      return new NamedError.Unknown({ message: JSON.stringify(e) }, { cause: e }).toObject()
  }
}

export * as MessageV2 from "./message-v2"
