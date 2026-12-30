import { dirname, isAbsolute, join, parse, resolve } from "node:path"
import { lstat, writeFile } from "node:fs/promises"

export type ScheduleDownload = (directory: string, sessionID: string, uri: string, name: string) => Promise<string>

// worker 已创建目录。下载前后重查这些路径，不能通过链接覆盖外部文件或清单。
export async function checkScheduledFolder(dir: string, manifest: string) {
  for (const folder of [dirname(dirname(dir)), dirname(dir), dir]) {
    if (!(await lstat(folder)).isDirectory()) throw new Error("Invalid scheduled output directory")
  }
  const info = await lstat(join(dir, manifest)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("Invalid scheduled resource manifest")
}

export async function handleScheduleResources(message: unknown, download: ScheduleDownload) {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== "schedule-resources") return
  const data = message as Record<string, unknown>
  const { id, directory, sessionID, files } = data
  if (
    typeof id !== "string" ||
    typeof directory !== "string" ||
    !isAbsolute(directory) ||
    typeof sessionID !== "string" ||
    !/^ses_[A-Za-z0-9_-]+$/.test(sessionID) ||
    !Array.isArray(files)
  )
    return
  const results = await Promise.allSettled(
    files.map(async (file: unknown) => {
      if (
        !Array.isArray(file) ||
        typeof file[0] !== "string" ||
        !/^https?:\/\//i.test(file[0]) ||
        typeof file[1] !== "string" ||
        !file[1] ||
        file[1].startsWith(".") ||
        /[\\/\0]/.test(file[1])
      )
        throw new Error("Invalid scheduled resource")
      return download(directory, sessionID, file[0], file[1])
    }),
  )
  return { type: "schedule-resources-result", id, ok: results.every((r) => r.status === "fulfilled") }
}

// 后台与已打开页面可同时请求同一产物。只有涉及定时任务的并发请求才合并。
export function shareScheduledDownloads(
  materialize: (
    url: string,
    namespace: string,
    name: string,
    directory?: string,
    sessionID?: string,
    scheduled?: boolean,
  ) => Promise<string>,
) {
  const pending = new Map<string, { scheduled: boolean; result: Promise<string> }>()
  const names = new Map<string, { scheduled: boolean; result: Promise<string> }>()
  return (...args: Parameters<typeof materialize>) => {
    const [url, namespace, filename, directory, sessionID, scheduled = false] = args
    if (!directory || !sessionID) return materialize(...args)
    const folder = resolve(directory)
    const key = JSON.stringify([folder, sessionID, namespace, url])
    const active = pending.get(key)
    if (active && (active.scheduled || scheduled)) return active.result
    const name = JSON.stringify([folder, sessionID, filename.toLowerCase()])
    const previous = names.get(name)
    const start = () => materialize(...args)
    const task = previous && (previous.scheduled || scheduled) ? previous.result.then(start, start) : start()
    const result = task.finally(() => {
      if (pending.get(key)?.result === result) pending.delete(key)
      if (names.get(name)?.result === result) names.delete(name)
    })
    pending.set(key, { scheduled, result })
    names.set(name, { scheduled, result })
    return result
  }
}

// 不同 URI 的同名文件可能同时下载完毕。独占创建，已有文件（包括链接）一律跳过。
export async function saveScheduledResource(dir: string, name: string, buffer: Buffer) {
  const parsed = parse(name)
  for (let index = 1; ; index++) {
    const file = join(dir, index === 1 ? name : `${parsed.name} (${index})${parsed.ext}`)
    const saved = await writeFile(file, buffer, { flag: "wx" }).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
        return false
      },
    )
    if (saved) return file
  }
}
