import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Instruction } from "@/session/instruction"
import { SystemPrompt } from "@/session/system"
import { MemoryStore } from "@/memory/store"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import type { Provider } from "@/provider/provider"

export type RuntimeContextInput = {
  directory: string
  /** Agent used for the DSH session; falls back to the configured default. */
  agent?: string
  model: Provider.Model
  /** Inject cross-session memory (skipped for hidden/subagent agents). */
  memory?: boolean
}

export type RuntimeContext = {
  agent: string
  /** Ordered system prompt blocks contributed by OctoAgent. */
  system: string[]
  /** True when memory injection was skipped (disabled config / subagent). */
  memorySkipped: boolean
}

/**
 * Compose OctoAgent's system prompt for a DSH session: agent prompt,
 * environment block, project instructions, cross-session memory and skills.
 *
 * DSH builds its own system message (persona + runtime context + skills
 * catalog + time context); the model bridge sends OctoAgent's blocks first so
 * the agent identity and project rules dominate, then DSH's message follows.
 */
export async function buildRuntimeContext(input: RuntimeContextInput): Promise<RuntimeContext> {
  return WithInstance.provide({
    directory: input.directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const config = yield* Config.Service
          const system = yield* SystemPrompt.Service
          const instruction = yield* Instruction.Service

          const agentName = input.agent ?? (yield* agents.defaultAgent())
          const agent = yield* agents.get(agentName)
          const cfg = yield* config.get()

          const env = yield* system.environment(input.model)
          const instructions = yield* instruction.system().pipe(Effect.orDie)
          const skills = yield* system.skills(agent).pipe(Effect.catch(() => Effect.succeed(undefined)))

          const memoryEnabled =
            input.memory !== false &&
            !MemoryStore.disabled(cfg.memory) &&
            agent.hidden !== true &&
            agent.mode !== "subagent"
          const memory = memoryEnabled
            ? MemoryStore.system(
                MemoryStore.scopeID(input.directory),
                MemoryStore.effectiveBudget(cfg.memory?.budget_tokens ?? MemoryStore.DEFAULT_BUDGET_TOKENS, input.model.limit?.context),
                !MemoryStore.personalDisabled(cfg.memory),
              )
            : ""

          // Mirror session/prompt.ts:1068 — an agent prompt replaces the
          // provider-specific base prompt.
          const base = agent.prompt ? [agent.prompt] : SystemPrompt.provider(input.model)
          const blocks = [
            ...base,
            ...env,
            ...instructions,
            ...(memory ? [memory] : []),
            ...(skills ? [skills] : []),
          ]

          return { agent: agentName, system: blocks, memorySkipped: !memoryEnabled } satisfies RuntimeContext
        }).pipe(Effect.provide(SystemPrompt.defaultLayer)),
      ),
  })
}

/** Merge OctoAgent blocks with the DSH system message, preserving order. */
export function mergeSystemPrompts(octoBlocks: readonly string[], dshSystem: string | undefined): string[] {
  const blocks = octoBlocks.filter((block) => block.trim().length > 0)
  if (dshSystem && dshSystem.trim().length > 0) blocks.push(dshSystem)
  return blocks
}
