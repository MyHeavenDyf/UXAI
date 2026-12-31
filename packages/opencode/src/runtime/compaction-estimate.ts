import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import type { MessageV2 } from "@/session/message-v2"

/**
 * Post-compaction context estimates for DSH sessions (phase 5 parity).
 *
 * The in-tree engine stamps `estimated_tokens` / `estimated_limit` on the
 * `compaction` part and publishes `session.compaction.estimated`, which is what
 * the product's context ring reads after a compaction. The DSH log carries the
 * token facts of one compaction but not the model's limit, and the projection
 * (`memory.ts` `toWithParts`) stays a pure fold, so the limit is filled here by
 * the callers that own a directory — the history read model and the live bridge.
 */

/** The `compaction` part fields this module reads and writes. */
type EstimatePart = {
  estimated_tokens?: number
  estimated_limit?: number
  estimated_provider_id?: string
  estimated_model_id?: string
}

/**
 * The product's own limit for one routed model: the input cap first, exactly
 * like the in-tree estimate (`model.limit.input ?? model.limit.context`).
 *
 * A model the workspace no longer knows has no limit; the estimate then stays
 * incomplete and the product keeps showing its own fallback.
 */
export async function resolveModelLimit(directory: string, providerID: string, modelID: string) {
  try {
    return await WithInstance.provide({
      directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const provider = yield* Provider.Service
            const model = yield* provider.getModel(ProviderID.make(providerID), ModelID.make(modelID))
            return model.limit.input !== undefined && model.limit.input > 0 ? model.limit.input : model.limit.context
          }),
        ),
    })
  } catch {
    return undefined
  }
}

/** One compaction estimate the product can consume (both token count and limit). */
export type CompactionEstimate = {
  messageID: string
  tokens: number
  limit: number
  providerID: string
  modelID: string
}

/** Every complete post-compaction estimate carried by `rows`, in projection order. */
export function compactionEstimates(rows: readonly MessageV2.WithParts[]): CompactionEstimate[] {
  return rows.flatMap((row) =>
    row.parts.flatMap((part) => {
      if (part.type !== "compaction") return []
      const estimate = part as unknown as EstimatePart
      if (
        estimate.estimated_tokens === undefined ||
        estimate.estimated_limit === undefined ||
        estimate.estimated_provider_id === undefined ||
        estimate.estimated_model_id === undefined
      )
        return []
      return [
        {
          messageID: row.info.id,
          tokens: estimate.estimated_tokens,
          limit: estimate.estimated_limit,
          providerID: estimate.estimated_provider_id,
          modelID: estimate.estimated_model_id,
        },
      ]
    }),
  )
}

/**
 * Fill `estimated_limit` on every compaction part that already carries a token
 * estimate. Rows without an estimate are left untouched, and one model is
 * resolved once per call.
 */
export async function withCompactionEstimates(directory: string, rows: MessageV2.WithParts[]) {
  const pending = rows.flatMap((row) =>
    row.parts.filter((part) => {
      if (part.type !== "compaction") return false
      const estimate = part as unknown as EstimatePart
      return (
        estimate.estimated_tokens !== undefined &&
        estimate.estimated_limit === undefined &&
        estimate.estimated_provider_id !== undefined &&
        estimate.estimated_model_id !== undefined
      )
    }) as unknown as EstimatePart[],
  )
  if (pending.length === 0) return rows
  const limits = new Map<string, number | undefined>()
  for (const part of pending) {
    const providerID = part.estimated_provider_id!
    const modelID = part.estimated_model_id!
    const key = `${providerID}/${modelID}`
    if (!limits.has(key)) limits.set(key, await resolveModelLimit(directory, providerID, modelID))
    const limit = limits.get(key)
    if (limit !== undefined && limit > 0) part.estimated_limit = limit
  }
  return rows
}
