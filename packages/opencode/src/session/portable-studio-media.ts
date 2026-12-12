import path from "node:path"
import { realpath } from "node:fs/promises"
import { createHash } from "node:crypto"
import type { MessageV2 } from "./message-v2"
import type { SessionID } from "./schema"
import { isExcludedPortableFile } from "./portable-exclusions"

/** Embedded Tool JSON carries managed thumbnail references outside File Parts. */
export function portableStudioThumbnailAssets(value: unknown): string[] {
  if (typeof value === "string") {
    if (!/^\s*[\[{]/.test(value)) return []
    try {
      return portableStudioThumbnailAssets(JSON.parse(value))
    } catch {
      return []
    }
  }
  if (Array.isArray(value)) return value.flatMap(portableStudioThumbnailAssets)
  if (!value || typeof value !== "object") return []
  return [
    ...new Set(
      Object.entries(value).flatMap(([key, item]) =>
        key === "thumbnailAssetID" && typeof item === "string" && /^ast_[a-f0-9]{64}$/.test(item)
          ? [item]
          : portableStudioThumbnailAssets(item),
      ),
    ),
  ]
}

/** V1 has no managed asset inventory; retain its portable file URLs without source-machine IDs. */
export function stripPortableStudioThumbnailAssets(value: unknown): unknown {
  if (typeof value === "string") {
    if (!/^\s*[\[{]/.test(value)) return value
    try {
      const parsed: unknown = JSON.parse(value)
      const mapped = stripPortableStudioThumbnailAssets(parsed)
      return JSON.stringify(parsed) === JSON.stringify(mapped) ? value : JSON.stringify(mapped)
    } catch {
      return value
    }
  }
  if (Array.isArray(value)) return value.map(stripPortableStudioThumbnailAssets)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "thumbnailAssetID")
      .map(([key, item]) => [key, stripPortableStudioThumbnailAssets(item)]),
  )
}

/** Local serve URLs are file locators, not remote assets to download. */
export function portableStudioMediaPath(value: string) {
  if (!/^(?:https?|file):/i.test(value)) return value.replaceAll("\\", "/")
  if (!URL.canParse(value)) return value.replaceAll("\\", "/")
  const url = new URL(value)
  if (url.protocol === "file:") {
    try {
      return `${url.hostname ? `//${url.hostname}` : ""}${decodeURIComponent(url.pathname)}`.replace(
        /^\/([a-z]:\/)/i,
        "$1",
      )
    } catch {
      return
    }
  }
  if (
    !/^https?:$/.test(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/artifact/serve"
  )
    return
  const directory = url.searchParams.get("directory")
  const session = url.searchParams.get("sessionId")
  const relative = url.searchParams.get("path")
  if (!directory || !relative || relative.includes("\0")) return
  if (
    url.searchParams.get("scope") !== "project" &&
    (!session || /[\\/]/.test(session) || session === "." || session === "..")
  )
    return
  return path.posix.join(
    directory.replaceAll("\\", "/"),
    ...(url.searchParams.get("scope") === "project" ? [] : [".octo", session!]),
    relative.replaceAll("\\", "/"),
  )
}

/** Tool output is often JSON stored inside a string; visit its URLs too. */
export function mapPortableStudioMedia(value: unknown, rewrite: (value: string) => string): unknown {
  if (typeof value === "string") {
    if (/^\s*[\[{]/.test(value)) {
      try {
        const parsed = JSON.parse(value)
        const mapped = mapPortableStudioMedia(parsed, rewrite)
        const serialized = JSON.stringify(mapped)
        return serialized === JSON.stringify(parsed) ? value : serialized
      } catch {
        /* Ordinary text and incomplete JSON are still usable. */
      }
    }
    return value
      .split(/(https?:\/\/[^\s"'<>\\()[\]{}]+)/g)
      .map(rewrite)
      .join("")
  }
  if (Array.isArray(value)) return value.map((item) => mapPortableStudioMedia(item, rewrite))
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPortableStudioMedia(item, rewrite)]))
}

export async function collectPortableStudioMedia(input: {
  sessions: { info: { id: SessionID; agent?: string }; messages: MessageV2.WithParts[] }[]
  roots: string[]
  blacklist: readonly string[]
}) {
  const sessions = input.sessions.filter((session) => session.info.agent === "octo_studio")
  const roots = sessions.flatMap((session) =>
    input.roots.flatMap((root) => [
      { sessionID: session.info.id, root: path.resolve(root, ".octo", session.info.id), private: true },
      {
        sessionID: session.info.id,
        root: path.resolve(root, ".octo", "artifacts", "make", session.info.id),
        private: false,
      },
    ]),
  )
  const candidates = new Map<string, { sessionID: SessionID; source: string; relative: string }>()
  mapPortableStudioMedia(
    sessions.flatMap((session) => session.messages),
    (value) => {
      const source = portableStudioMediaPath(value)
      if (!source || !/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|mp4|webm|mov|mp3|wav|ogg)$/i.test(source)) return value
      // Never interpret another platform's absolute path as a local relative path.
      if (!path.isAbsolute(source) || isExcludedPortableFile(source, input.blacklist)) return value
      const owner = roots.find((item) => {
        const relative = path.relative(item.root, source)
        return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
      })
      if (!owner) return value
      candidates.set(source, {
        sessionID: owner.sessionID,
        source,
        relative: owner.private
          ? path.relative(owner.root, source)
          : `uploads/studio-media/${createHash("sha256").update(source).digest("hex").slice(0, 16)}/${path.basename(source)}`,
      })
      return value
    },
  )
  const result: { sessionID: SessionID; source: string; relative: string }[] = []
  const selected = [...candidates.values()]
  for (let index = 0; index < selected.length; index += 8) {
    await Promise.all(
      selected.slice(index, index + 8).map(async (item) => {
        const resolved = await realpath(item.source).catch(() => undefined)
        // Skip missing files and links rather than reading unrelated local files.
        if (
          !resolved ||
          (process.platform === "win32"
            ? path.resolve(resolved).toLowerCase() !== path.resolve(item.source).toLowerCase()
            : path.resolve(resolved) !== path.resolve(item.source))
        )
          return
        result.push(item)
      }),
    )
  }
  return result.sort((a, b) => a.source.localeCompare(b.source))
}
