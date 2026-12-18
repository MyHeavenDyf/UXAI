import { evaluate } from "@/permission/evaluate"
import { Wildcard } from "@/util/wildcard"
import type { Ruleset } from "@/permission"

/**
 * M10-C-5: the one place the DSH ↔ product tool-name alias pairs are defined.
 *
 * DSH sends its own tool names while product rulesets are written with the
 * product permission keys, so a rule on either side has to bind the call.
 * Before this module the same table was written three times (approval bridge,
 * tool bridge, `packages/octo-agent-tools`) and **both** sides judged it: the
 * host denied when any name of a pair evaluated to `deny`, while the preset
 * plugin took a single last-wins pass over the union of the two names — so a
 * ruleset like `[{webfetch: deny}, {web_fetch: allow}]` was refused by the host
 * and still exposed by the plugin.
 *
 * The host is now the only side that judges; the plugin asks for a mask over
 * the loopback bridge (`POST /runtime/tool/permission-mask`) and forwards it.
 */
export const TOOL_PERMISSION_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["web_fetch", "webfetch"],
  ["subagent", "task"],
  ["ask_user_question", "question"],
  ["todo_write", "todowrite"],
]

/** Every permission key a tool name may be governed by (itself plus its alias). */
export function permissionKeys(toolName: string) {
  const pair = TOOL_PERMISSION_ALIASES.find(([dsh, product]) => dsh === toolName || product === toolName)
  return pair ? [...new Set([toolName, pair[0], pair[1]])] : [toolName]
}

/** The product permission key a DSH tool name is asked under (itself when it has no alias). */
export function productKey(toolName: string) {
  return TOOL_PERMISSION_ALIASES.find(([dsh]) => dsh === toolName)?.[1] ?? toolName
}

/**
 * The authoritative deny decision for one tool name: a deny on **any** name of
 * the alias pair wins, each name resolved last-rule-wins at pattern `*`.
 * Pattern-scoped rules never match `*`, so they stay with the approval prompt.
 */
export function deniedByRuleset(toolName: string, ruleset: Ruleset) {
  return permissionKeys(toolName).some((key) => evaluate(key, "*", ruleset).action === "deny")
}

const wholeTool = (rule: { pattern?: string }) => rule.pattern === undefined || rule.pattern === "*"

/**
 * The tool mask one agent preset's scope must carry, as a deny list over the
 * live global tool names (M10-A-5's dynamic mask, judged by the host since
 * M10-C-5).
 *
 * A tool is hidden when the agent's ruleset denies it under any name of its
 * alias pair and no pattern-scoped rule can still let a call through. A tool
 * mask cannot express per-argument policy, so every other pattern-scoped case
 * (`task: {explore: "allow"}`, `read: {"*.env": "ask"}`) stays with the
 * approval prompt, exactly as the plugin judged it before.
 */
export function presetToolMask(names: string[], ruleset: Ruleset) {
  const globalDeny = ruleset.some((rule) => rule.permission === "*" && wholeTool(rule) && rule.action === "deny")
  const allowlisted = ruleset.some((rule) => rule.permission !== "*" && wholeTool(rule) && rule.action === "allow")
  // A global deny with no allowlist at all would mask every tool; the product
  // has no such agent, and hiding the whole registry is never the intent.
  if (globalDeny && !allowlisted) return { deny: [] as string[], skipped: "global deny without an allowlist" }
  const deny = names.filter((name) => {
    const keys = permissionKeys(name)
    const matching = ruleset.filter((rule) => keys.some((key) => Wildcard.match(key, rule.permission)))
    // A pattern-scoped allow may still admit a call at execution time, so the
    // tool must stay visible and be judged by the approval prompt.
    if (matching.some((rule) => !wholeTool(rule) && rule.action === "allow")) return false
    if (deniedByRuleset(name, ruleset)) return true
    const rule = matching.filter(wholeTool).at(-1)
    if (rule?.action === "allow") return false
    if (rule?.action === "deny") return true
    // Only pattern-scoped rules (or none at all): leave it to the prompt.
    if (matching.some((rule) => !wholeTool(rule))) return false
    return globalDeny
  })
  return { deny: [...new Set(deny)] }
}

export * as RuntimePermissionAlias from "./permission-alias"
