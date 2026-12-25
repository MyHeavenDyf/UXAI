export type InsightSlashCommandName = "goal" | "plan"

/**
 * `/goal` 与 `/plan` 是 DSH 的 host 命令，参数原样交给服务端；
 * `/compact` 仍由 context-usage 的专用压缩链路处理，不在这里重复解析。
 */
export function parseInsightSlashCommand(text: string): { name: InsightSlashCommandName; args: string } | undefined {
  const match = text.trim().match(/^\/(goal|plan)(?:\s+([\s\S]*))?$/)
  if (!match) return undefined
  return { name: match[1] as InsightSlashCommandName, args: (match[2] ?? "").trim() }
}
