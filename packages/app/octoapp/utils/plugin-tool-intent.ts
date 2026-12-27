export type PluginToolSelection = { name: string }

export const PLUGIN_TOOL_CONTEXT_PREFIX = "[Plugin tool intent]"

/**
 * M15 T2.2: a selected plugin tool is a per-turn intent, not user text.
 * It travels as a synthetic context part so it never changes the visible
 * prompt, the next message or another session. The model still decides
 * whether the request actually needs the tool; selecting it is not proof of
 * execution.
 */
export function pluginToolIntentPart(selection: PluginToolSelection | null | undefined) {
  const name = selection?.name?.trim()
  if (!name) return undefined
  return {
    type: "text" as const,
    text: `${PLUGIN_TOOL_CONTEXT_PREFIX} The user selected the plugin tool \`${name}\` for this turn. Consider invoking it when the request requires it; this note is not user-visible text.`,
    synthetic: true as const,
    metadata: { context: true as const, pluginTool: name },
  }
}

export function pluginToolIntentText(selection: PluginToolSelection | null | undefined) {
  return pluginToolIntentPart(selection)?.text
}
