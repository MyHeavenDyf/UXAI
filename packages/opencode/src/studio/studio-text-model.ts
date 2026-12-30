import { PromptRefineFailure } from "./studio-prompt-refine-failure"
import { Effect, Exit } from "effect"
import z from "zod"
import type { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import { modelsApiCatalog } from "@/plugin/model-headers"

const expansionCatalogProvider = z.object({
  models: z.record(
    z.string(),
    z.object({
      modalities: z
        .object({ input: z.array(z.string()).optional(), output: z.array(z.string()).optional() })
        .optional(),
      capabilities: z
        .object({
          input: z.object({ text: z.boolean().optional(), image: z.boolean().optional() }).optional(),
          output: z.object({ text: z.boolean().optional() }).optional(),
        })
        .optional(),
    }),
  ),
})

type Candidate = { providerID: string; modelID: string }

export const textModelCandidates = Effect.fn("Studio.textModelCandidates")(function* (
  connected: Record<string, Provider.Info>,
  disabled: Set<string>,
  available?: Candidate[],
) {
  const catalog = Object.values(connected).some((item) => item.source === "remote")
    ? yield* Effect.promise(modelsApiCatalog)
    : undefined
  // Remote catalog conversion loses the distinction between absent and explicitly false capabilities.
  // Apply the same text defaults as the frontend only to the local model copy.
  const declarations = new Map(
    Object.values(connected)
      .filter((item) => item.source === "remote")
      .map((item) => [item.id, expansionCatalogProvider.safeParse(catalog?.[item.id]).data?.models]),
  )
  const normalize = (model: Provider.Model) => {
    const declaration = declarations.get(model.providerID)?.[model.id]
    if (!declaration) return model
    return {
      ...model,
      capabilities: {
        ...model.capabilities,
        input: {
          ...model.capabilities.input,
          text: declaration.modalities?.input?.includes("text") ?? declaration.capabilities?.input?.text ?? true,
          image: declaration.modalities?.input?.includes("image") ?? declaration.capabilities?.input?.image ?? false,
        },
        output: {
          ...model.capabilities.output,
          text: declaration.modalities?.output?.includes("text") ?? declaration.capabilities?.output?.text ?? true,
        },
      },
    }
  }
  const candidates =
    available ??
    Object.values(connected).flatMap((provider) =>
      Object.values(provider.models).map((model) => ({ providerID: model.providerID, modelID: model.id })),
    )
  const seen = new Set<string>()
  const eligible = candidates.flatMap((candidate) => {
    const key = JSON.stringify([candidate.providerID, candidate.modelID])
    if (seen.has(key) || disabled.has(candidate.providerID)) return []
    seen.add(key)
    const model = connected[ProviderID.make(candidate.providerID)]?.models[ModelID.make(candidate.modelID)]
    if (!model || disabled.has(model.providerID)) return []
    const normalized = normalize(model)
    if (!normalized.capabilities.input.text || !normalized.capabilities.output.text) return []
    return [{ candidate, model: normalized }]
  })
  return { normalize, eligible, count: seen.size }
})

// Provider.getSmallModel returns only one match. Studio needs all matches to rank text-only models first.
function smallModelIDs(provider: Provider.Info) {
  const providerID = provider.id
  const defaults = [
    "claude-haiku-4-5",
    "claude-haiku-4.5",
    "3-5-haiku",
    "3.5-haiku",
    "gemini-3-flash",
    "gemini-2.5-flash",
    "gpt-5-nano",
  ]
  const priority = providerID.startsWith("opencode")
    ? ["gpt-5-nano"]
    : providerID.startsWith("github-copilot")
      ? ["gpt-5-mini", ...defaults]
      : defaults
  return priority.flatMap((item) => {
    if (providerID === ProviderID.amazonBedrock) {
      const crossRegionPrefixes = ["global.", "us.", "eu."]
      const candidates = Object.keys(provider.models).filter((m) => m.includes(item))

      const globalMatch = candidates.find((m) => m.startsWith("global."))
      if (globalMatch) return [globalMatch]

      const region = provider.options?.region
      if (region) {
        const regionPrefix = region.split("-")[0]
        if (regionPrefix === "us" || regionPrefix === "eu") {
          const regionalMatch = candidates.find((m) => m.startsWith(`${regionPrefix}.`))
          if (regionalMatch) return [regionalMatch]
        }
      }

      const unprefixed = candidates.find((m) => !crossRegionPrefixes.some((p) => m.startsWith(p)))
      return unprefixed ? [unprefixed] : []
    }
    return Object.keys(provider.models).filter((model) => model.includes(item))
  })
}

export const selectRefineModel = Effect.fn("Studio.selectRefineModel")(function* (
  provider: Pick<Provider.Interface, "list" | "getModel" | "getLanguage">,
  disabled: Set<string>,
  available?: Candidate[],
  current?: { providerID: string; id: string },
  configured?: string,
  title?: { dedicated: boolean; attempted: Set<string> },
) {
  const connected = yield* provider.list()
  const owner = current && connected[ProviderID.make(current.providerID)]
  const titles =
    title?.dedicated && owner && owner.source !== "custom" && !owner.options?.__octo_custom_provider
      ? (owner.title_model ?? [])
      : []
  if (title?.dedicated && !titles.length) return yield* Effect.fail(new PromptRefineFailure("no_eligible_model"))
  const pool = yield* textModelCandidates(connected, disabled, available)
  const small = new Set(Object.values(connected).flatMap((item) => smallModelIDs(item).map((id) => item.id + "/" + id)))
  if (configured) small.add(configured)
  const ranked = pool.eligible
    .filter(
      ({ candidate }) =>
        !title?.dedicated || (candidate.providerID === current?.providerID && titles.includes(candidate.modelID)),
    )
    .map(({ candidate, model }) => {
      const image = model.capabilities.input.image
      const key = candidate.providerID + "/" + candidate.modelID
      const lightweight = small.has(key)
      const preferred = candidate.providerID === current?.providerID && candidate.modelID === current.id
      const tier = title?.dedicated ? titles.indexOf(candidate.modelID) : (image ? 2 : 0) + (lightweight ? 0 : 1)
      return { candidate, tier, preferred, configured: key === configured }
    })
    .sort(
      (a, b) =>
        a.tier - b.tier || Number(b.configured) - Number(a.configured) || Number(b.preferred) - Number(a.preferred),
    )

  for (const item of ranked) {
    const key = item.candidate.providerID + "/" + item.candidate.modelID
    if (title?.attempted.has(key)) continue
    title?.attempted.add(key)
    const result = yield* Effect.exit(
      Effect.gen(function* () {
        const model = pool.normalize(
          yield* provider.getModel(ProviderID.make(item.candidate.providerID), ModelID.make(item.candidate.modelID)),
        )
        if (disabled.has(model.providerID) || !model.capabilities.input.text || !model.capabilities.output.text) return
        if (title) {
          const actual = model.providerID + "/" + model.id
          if (
            actual !== key &&
            (title.attempted.has(actual) ||
              !pool.eligible.some(
                ({ candidate }) => candidate.providerID === model.providerID && candidate.modelID === model.id,
              ))
          )
            return
          title.attempted.add(actual)
        }
        yield* provider.getLanguage(model)
        return model
      }),
    )
    if (Exit.isSuccess(result) && result.value)
      return { model: result.value, tier: item.tier + 1, count: ranked.length }
  }
  return yield* Effect.fail(new PromptRefineFailure("no_eligible_model"))
})
