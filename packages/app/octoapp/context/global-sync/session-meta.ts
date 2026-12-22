import type { Session } from "@opencode-ai/sdk/v2/client"
import { createInflightCache } from "@/utils/inflight-cache"

export type SessionMetaLoadOptions = { force?: boolean; canApply?: () => boolean }

export function createSessionMetaLoader(input: {
  read: (directory: string, sessionID: string) => Session | undefined
  load: (directory: string, sessionID: string) => Promise<Session | undefined>
  apply: (directory: string, sessionID: string, session: Session, canApply?: () => boolean) => void
  key?: (directory: string, sessionID: string) => string
}) {
  const cache = createInflightCache<
    string,
    Session,
    { directory: string; sessionID: string; canApply?: () => boolean }
  >({
    read: (_key, ctx) => input.read(ctx.directory, ctx.sessionID),
    write: (_key, value, ctx) => input.apply(ctx.directory, ctx.sessionID, value, ctx.canApply),
    load: (_key, ctx) => input.load(ctx.directory, ctx.sessionID),
  })

  return {
    ensure(directory: string, sessionID: string, opts?: SessionMetaLoadOptions) {
      return cache.get(
        input.key ? input.key(directory, sessionID) : `${directory}\n${sessionID}`,
        { directory, sessionID, canApply: opts?.canApply },
        { force: opts?.force },
      )
    },
    get size() {
      return cache.size
    },
  }
}
