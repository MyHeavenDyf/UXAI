import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { ProviderID } from "@/provider/schema"
import { usable } from "@/session/overflow"
import { preserveRecentBudget } from "@/session/compaction"

/**
 * OctoAgent's compaction policy on DSH's `compaction-basic` configuration
 * surface (decision D-035).
 *
 * The in-tree engine owns the numbers: `session/overflow.ts` decides the
 * pressure line (`usable`) and `session/compaction.ts` the verbatim tail
 * (`preserveRecentBudget`), both from the routed model's own input cap. This
 * module only maps them onto DSH's knobs, so a DSH session compacts at the same
 * line and keeps the same tail as an in-tree one. What DSH cannot express (the
 * summary prompt, the shrink steps, the fixed-cost share of the tail budget)
 * stays a documented gap.
 */
export const OCTO_COMPACTION_POLICY = {
  thresholdRatio: 0.85,
  // The in-tree tail budget is `usable × 0.25`, and `usable` is `limit × 0.85`:
  // 0.2125 of the window for a model whose input cap equals its context.
  retainRatio: 0.2125,
  // The in-tree pressure line reserves nothing beyond the 85% share unless
  // `compaction.reserved` is configured, so DSH's separate headroom starts at 0.
  headroomTokens: 0,
  // The in-tree loop allows three compactions before it refuses (`overflow.ts`
  // `MAX_COMPACTION_ATTEMPTS`); DSH makes `compactionRetries + 1` attempts.
  compactionRetries: 2,
  maxOverflowRetries: 1,
  // The in-tree summary request runs on the model's own output limit; DSH caps
  // it at `maxTokens`, which defaults to `headroomTokens` — and a zero headroom
  // would then fail DSH's own load-time validation. The in-tree summary reserve
  // (`SUMMARY_RESERVE_MIN`) is the cap the product has always budgeted with.
  maxTokens: 16_000,
  auto: true,
  prune: true,
} as const

/** The in-tree tool-output clip line (`toolClipCapTokens`): `usable × 5%`, floor 350 tokens. */
export function toolClipCapTokens(usableTokens: number) {
  return Math.max(350, Math.floor(usableTokens * 0.05))
}

/**
 * DSH's pruner measures characters; the in-tree line is in tokens. DSH's own
 * fixed estimator is four characters per token, so the smallest clip line of
 * the workspace's models (converted with it) is the one that prunes at least
 * as eagerly as in-tree did on every model.
 */
export function pruneThresholdChars(usableTokens: readonly number[]) {
  const caps = usableTokens.filter((tokens) => tokens > 0).map(toolClipCapTokens)
  return caps.length === 0 ? undefined : Math.min(...caps) * 4
}

/**
 * The workspace's own policy for one DSH runtime.
 *
 * DSH's pressure line is `min(window × ratio, window − reserved output −
 * headroom)`, so one ratio cannot express a line that depends on the model: the
 * exact per-model rows go into `modelPolicies` (computed with the in-tree
 * functions themselves) and the default row keeps the ratio for models the
 * workspace does not know. A model whose retained tail would not sit below its
 * pressure line is left to the default row, because DSH refuses such a policy.
 *
 * A workspace whose configuration or catalog cannot be read falls back to the
 * default policy: compaction must still be configured, never disabled by a
 * failed lookup.
 */
export async function resolveCompactionPolicy(directory: string, providerIds: readonly string[]) {
  const settings = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const config = yield* Config.Service
          const cfg = yield* config.get()
          const provider = yield* Provider.Service
          const catalog = yield* provider.list()
          return {
            cfg,
            models: providerIds.flatMap((id) => Object.values(catalog[id as ProviderID]?.models ?? {})),
          }
        }),
      ),
  }).catch(() => undefined)
  if (settings === undefined) return { ...OCTO_COMPACTION_POLICY }
  const reserved = settings.cfg.compaction?.reserved
  const usableTokens: number[] = []
  const headroomTokens = reserved ?? OCTO_COMPACTION_POLICY.headroomTokens
  const modelPolicies = settings.models
    .flatMap((model) => {
    const context = model.limit.context
    if (!(context > 0)) return []
    const thresholdTokens = usable({ cfg: settings.cfg, model })
    if (!(thresholdTokens > 0)) return []
    usableTokens.push(thresholdTokens)
    const thresholdRatio = Math.min(1, thresholdTokens / context)
    const retainTokens = preserveRecentBudget({ cfg: settings.cfg, model })
    // DSH refuses a policy whose tail is not below the pressure line it
    // resolves at run time, and that line also subtracts the routed output
    // reservation — bounded here by the model's own output limit.
    if (retainTokens >= Math.floor(context * thresholdRatio)) return []
    if (retainTokens >= context - model.limit.output - headroomTokens) return []
    return [
      {
        provider: model.providerID,
        model: model.id,
        thresholdRatio,
        retainTokens,
        ...(reserved === undefined ? {} : { headroomTokens: reserved }),
      },
    ]
    })
    .sort((left, right) => left.provider.localeCompare(right.provider) || left.model.localeCompare(right.model))
  return {
    ...OCTO_COMPACTION_POLICY,
    ...(reserved === undefined ? {} : { headroomTokens: reserved }),
    auto: settings.cfg.compaction?.auto !== false,
    prune: settings.cfg.compaction?.prune !== false,
    ...(pruneThresholdChars(usableTokens) === undefined ? {} : { pruneThresholdChars: pruneThresholdChars(usableTokens) }),
    ...(modelPolicies.length === 0 ? {} : { modelPolicies }),
  }
}
