/**
 * Resolves the authorised real model for A-class runs. The credential stays in the user's own
 * configuration: it is read at run time, handed to the isolated test copy through the
 * environment and redacted from every piece of evidence. Nothing is written to the repository.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

export type RealModel = { provider: string; model: string; baseURL: string; apiKey: string; models: string[] }

/**
 * Writes and shell commands must ask. DSH asks under its own tool name (`write`, `apply_patch`),
 * which the product key `edit` does not cover, so every writing tool is named explicitly.
 */
export const ASKS_FOR_WRITES = {
  read: "allow",
  glob: "allow",
  grep: "allow",
  list: "allow",
  todowrite: "allow",
  edit: "ask",
  write: "ask",
  apply_patch: "ask",
  bash: "ask",
  task: "ask",
  question: "ask",
  webfetch: "ask",
  websearch: "ask",
  skill: "ask",
}

/** Null when no authorised provider is configured: A-class items are then blocked, never faked. */
export function resolveRealModel(input: { provider?: string; model?: string } = {}): RealModel | null {
  const file = process.env.OCTO_REAL_MODEL_CONFIG ?? path.join(homedir(), ".config/opencode/opencode.json")
  if (!existsSync(file)) return null
  const config = JSON.parse(readFileSync(file, "utf8")) as {
    provider?: Record<string, { options?: { baseURL?: string; apiKey?: string }; models?: Record<string, unknown> }>
  }
  const provider = input.provider ?? process.env.OCTO_REAL_PROVIDER ?? "huoshan"
  const entry = config.provider?.[provider]
  const baseURL = entry?.options?.baseURL
  const apiKey = entry?.options?.apiKey
  if (!baseURL || !apiKey) return null
  const models = Object.keys(entry?.models ?? {})
  const model = input.model ?? process.env.OCTO_REAL_MODEL ?? models[0]
  if (!model || !models.includes(model)) return null
  return { provider, model, baseURL, apiKey, models }
}

/** opencode.json for the isolated test profile; the key is an environment reference, never a literal. */
export function realModelConfig(model: RealModel) {
  return {
    model: `${model.provider}/${model.model}`,
    mcp: Object.fromEntries(["octo-d2c", "uxr-tool", "pixso"].map((name) => [name, { enabled: false }])),
    enabled_providers: [model.provider],
    permission: ASKS_FOR_WRITES,
    provider: {
      [model.provider]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Real",
        options: { baseURL: model.baseURL, apiKey: "{env:OCTO_REAL_API_KEY}" },
        models: Object.fromEntries((process.env.OCTO_REAL_MODELS?.split(",").filter(Boolean) ?? [model.model]).map((id) => [id, { name: id }])),
      },
    },
  }
}

/** Environment for the installed copy and the test process. */
export function realModelEnv(model: RealModel) {
  return {
    OCTO_REAL_PROVIDER: model.provider,
    OCTO_REAL_MODEL: model.model,
    OCTO_REAL_BASE_URL: model.baseURL,
    OCTO_REAL_API_KEY: model.apiKey,
    OPENCODE_RUNTIME_PROVIDER: model.provider,
    OPENCODE_RUNTIME_MODEL: model.model,
  }
}

const SECRET = /sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{12,}/g

/** Removes the credential and anything shaped like one from text that goes into evidence. */
export function redact(text: string, model?: RealModel | null) {
  const withoutKey = model?.apiKey ? text.split(model.apiKey).join("[redacted]") : text
  return withoutKey.replace(SECRET, "[redacted]")
}
