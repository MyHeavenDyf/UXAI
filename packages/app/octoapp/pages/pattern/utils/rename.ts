import type { Session } from "@opencode-ai/sdk/v2/client"
import { getModelRequest } from "@/context/model-variant"
import { getResultFromMessages } from "./json-parser"
import { throwIfAborted } from "./error-msg"

export async function autoRenameSession(input: {
  sync: any
  client: any
  directory: string
  targetSessionID: string
  userText: string
  modelKey: { providerID: string; modelID: string; variant?: string; candidates?: string[]; autoCandidates?: string[] } | undefined
  signal?: AbortSignal
}): Promise<string | null> {
  const { sync, client, directory, targetSessionID, userText, modelKey, signal } = input
  throwIfAborted(signal)
  const ts = await client.session.create({ directory, agent: "title" })
  const tsid = (ts.data as Session | undefined)?.id
  if (!tsid) return null
  try {
    throwIfAborted(signal)
    if (sync?.session?.sync) await sync.session.sync(tsid)
    throwIfAborted(signal)
    const existing = ((sync?.data?.message?.[tsid] ?? []) as Array<Record<string, unknown>>)
    const knownIds = new Set(existing.map((m) => m.id as string))
    await client.session.promptAsync({
      sessionID: tsid,
      agent: "title",
      model: getModelRequest(modelKey).model,
      parts: [{ type: "text", text: `${userText}\n\n请务必用中文生成标题。` }],
    })
    const raw = await getResultFromMessages(sync, tsid, knownIds, signal)
    throwIfAborted(signal)
    const clean = raw.includes("</think>")
      ? raw.slice(raw.indexOf("</think>") + "</think>".length).trim().split("\n")[0].slice(0, 50)
      : raw.trim().split("\n")[0].slice(0, 50)
    if (clean) {
      await client.session.update({ sessionID: targetSessionID, title: clean }).catch(() => {})
      return clean
    }
    return null
  } finally {
    await client.session.delete({ sessionID: tsid }).catch(() => {})
  }
}
