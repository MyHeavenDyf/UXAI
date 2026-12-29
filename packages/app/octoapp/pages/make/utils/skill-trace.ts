import { skillTraceFields, traceKey } from "@opencode-ai/core/design-preview-trace"
import { logDesignPreview } from "../lib/electron-api"
import type { SkillConfig } from "../components/skill-config-types"

type Skill = { name: string; label?: string }
type Origin = "auto" | "manual" | "selector"

// Keep the origin on the actual node in memory. A removed auto-inserted chip must not
// label a manually added chip of the same name, or be serialized into the user's draft.
const origins = new WeakMap<object, Origin>()

export function traceSkillAliases(config: SkillConfig) {
  for (const [key, entry] of Object.entries(config.skill ?? {})) {
    const name = entry?.skillName || key
    const fields = skillTraceFields(name, entry?.name ?? key)
    if (fields.skill !== "other" && skillTraceFields(name).skill === "other") {
      logDesignPreview({ stage: "skill.alias", ...fields })
    }
  }
}

export function traceSkillInsert(node: object, skill: Skill, source: Origin) {
  origins.set(node, source)
  logDesignPreview({ stage: "skill.insert", source, ...skillTraceFields(skill.name, skill.label) })
}

export function inheritSkillOrigin(node: object, mention: object) {
  const source = origins.get(node)
  if (source) origins.set(mention, source)
}

export function traceSkillSend(
  session: string,
  skill: Skill,
  source?: "slash" | "plan" | "unknown",
  stage: "skill.send" | "skill.stash" = "skill.send",
  messageID?: string,
) {
  logDesignPreview({
    stage, session: traceKey(session), turn: messageID ? traceKey(messageID) : undefined,
    source: source ?? origins.get(skill) ?? "unknown",
    ...skillTraceFields(skill.name, skill.label),
  })
}

export function traceSkillCommand(session: string, name: string, mentions: Skill[], count: number, messageID?: string) {
  const match = mentions.find((item) => item.name === name)
  // A command typed alongside a same-name chip cannot be attributed by name alone.
  const source = !match ? "slash" : count > 1 ? "unknown" : undefined
  traceSkillSend(session, match ?? { name }, source, "skill.send", messageID)
}
