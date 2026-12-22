export type SessionStatusMap = Record<string, { type: string }>

type AbortSdk = {
  session: {
    abort(input: { sessionID: string }): Promise<unknown>
    status(): Promise<{ data?: SessionStatusMap }>
  }
}

type DirectoryStore = {
  path: { directory: string }
  session_status?: SessionStatusMap
}

export async function abortActiveSessionRequests(input: {
  directories: readonly string[]
  activeDirectory?: string
  storeFor: (directory: string) => DirectoryStore | undefined
  sdkFor: (directory: string) => AbortSdk
}) {
  const directories = new Set(input.directories)
  if (!directories.size && input.activeDirectory) directories.add(input.activeDirectory)
  const aborted = new Set<string>()
  const tasks: Promise<unknown>[] = []
  const abort = (sdk: AbortSdk, status: SessionStatusMap) => {
    for (const [sessionID, info] of Object.entries(status)) {
      if (info.type !== "busy" && info.type !== "retry") continue
      if (aborted.has(sessionID)) continue
      aborted.add(sessionID)
      tasks.push(sdk.session.abort({ sessionID }).catch(() => {}))
    }
  }
  for (const directory of directories) {
    const store = input.storeFor(directory)
    const sdk = input.sdkFor(store?.path.directory || directory)
    // 先用本地已知的 busy/retry 立即发取消，再补拉服务端快照，避免状态查询拖慢登出。
    abort(sdk, store?.session_status ?? {})
    const status = await sdk.session.status().catch(() => ({ data: undefined }))
    abort(sdk, status.data ?? {})
  }
  await Promise.all(tasks)
  return aborted.size
}
