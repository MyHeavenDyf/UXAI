import type { Session } from "@opencode-ai/sdk/v2/client"

/** 同一目录的 SSE 包含所有 Agent。子代理的提问按根会话归属分发。 */
export async function assistantRootSession(
  sessionID: string,
  load: (id: string) => Promise<Session | undefined>,
) {
  const seen = new Set<string>()
  let id = sessionID
  while (id && !seen.has(id)) {
    seen.add(id)
    const session = await load(id)
    if (!session || !session.parentID) return session
    id = session.parentID
  }
}
