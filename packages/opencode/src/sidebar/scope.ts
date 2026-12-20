export const SCOPES = ["make", "insight", "studio", "pattern", "general", "legacy"] as const
export type SidebarScope = (typeof SCOPES)[number]

const scopeSet = new Set<string>(SCOPES)

export function isScope(value: string): value is SidebarScope {
  return scopeSet.has(value)
}

export const ROOT_AGENT_SCOPES: Readonly<Record<string, SidebarScope>> = {
  octo_make: "make",
  octo_make_plan: "make",
  octo_insight: "insight",
  octo_studio: "studio",
  proto_triage: "pattern",
  octo_ai: "general",
  build: "general",
  general: "general",
  explore: "general",
  plan: "general",
  title: "general",
  summary: "general",
  compaction: "general",
  memory: "general",
}

// Unknown agents are deliberately not guessed: historical root sessions with
// an unknown/ambiguous agent fall back to legacy in migration. Module IDs such
// as ict_pattern / octo_design / octo_code are child flows and inherit their
// root instead of being inferred here.
export function scopeForRootAgent(agent: string | null | undefined): SidebarScope | undefined {
  return agent ? ROOT_AGENT_SCOPES[agent] : undefined
}

export function enabledScopes(): SidebarScope[] {
  const raw = process.env.OCTO_SIDEBAR_V2_SCOPES ?? ""
  return [...new Set(raw.split(",").map((item) => item.trim()).filter(isScope))]
}

export * as SidebarScopeModule from "./scope"
