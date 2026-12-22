import { getArtifactRelativePath, getArtifactServeUrl, getProjectRelativePath } from "../make/utils/artifact-file-api"
import type { StudioImage } from "./types"

export function formatStudioThumbnailDuration(value?: number | string) {
  const duration = typeof value === "string" ? Number(value) : value
  if (duration === undefined || !Number.isFinite(duration) || duration < 0) return
  const seconds = Math.floor(duration)
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

export function originalMediaSrc(image: StudioImage) {
  return image.remoteUrl ?? image.url
}

function artifactServeReference(value: string) {
  try {
    const url = new URL(value)
    if (
      !/^https?:$/.test(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.pathname !== "/artifact/serve"
    )
      return
    const sessionId = url.searchParams.get("sessionId")
    const relativePath = url.searchParams.get("path")
    const scope = url.searchParams.get("scope") === "project" ? ("project" as const) : undefined
    if ((!sessionId && !scope) || !relativePath) return
    return { sessionId: sessionId ?? "", relativePath, scope }
  } catch {
    return
  }
}

function localMediaPath(value: string) {
  if (!value.startsWith("file:")) return value
  try {
    const url = new URL(value)
    return `${url.hostname ? `//${url.hostname}` : ""}${decodeURIComponent(url.pathname)}`.replace(/^\/([a-z]:\/)/i, "$1")
  } catch { return }
}

export function resolveStudioMediaUrl(input: {
  value?: string
  sdkUrl: string
  directory: string
}): string | undefined {
  if (!input.value) return undefined
  const cached = artifactServeReference(input.value)
  if (cached)
    return getArtifactServeUrl(input.sdkUrl, input.directory, cached.sessionId, cached.relativePath, cached.scope)
  if (/^(https?:|data:|blob:)/i.test(input.value)) return input.value
  const local = localMediaPath(input.value)
  if (!local) return
  const artifact = getArtifactRelativePath(local)
  if (artifact) return getArtifactServeUrl(input.sdkUrl, input.directory, artifact.sessionId, artifact.relativePath)
  const relative = getProjectRelativePath(local, input.directory)
  if (relative) return getArtifactServeUrl(input.sdkUrl, input.directory, "", relative, "project")
}

export function resolveStudioMedia(input: { image: StudioImage; sdkUrl: string; directory: string }): StudioImage {
  const resolve = (value: string) => resolveStudioMediaUrl({ ...input, value }) ?? value
  return {
    ...input.image,
    url: resolve(input.image.url),
    remoteUrl: resolve(originalMediaSrc(input.image)),
    thumbnailUrl: resolveStudioThumbnailUrl({ ...input, value: input.image.thumbnailUrl }),
  }
}

export function studioThumbnailStorageValue(value?: string) {
  if (!value) return undefined
  if (artifactServeReference(value)?.scope === "project") return value
  const artifact = getArtifactRelativePath(localMediaPath(value) ?? value) ?? artifactServeReference(value)
  if (!artifact || !artifact.relativePath.replaceAll("\\", "/").startsWith("thumbnails/")) return value
  return `.octo/${artifact.sessionId}/${artifact.relativePath.replaceAll("\\", "/")}`
}

export function resolveStudioThumbnailUrl(input: { value?: string; sdkUrl: string; directory: string }) {
  return resolveStudioMediaUrl({ ...input, value: studioThumbnailStorageValue(input.value) })
}

export function isStudioThumbnailUrl(value?: string) {
  if (!value) return false
  const artifact = getArtifactRelativePath(value)
  if (artifact) return artifact.relativePath.replaceAll("\\", "/").startsWith("thumbnails/")
  return artifactServeReference(value)?.relativePath.replaceAll("\\", "/").startsWith("thumbnails/") ?? false
}

export function thumbnailMediaSrc(image: StudioImage): string | undefined {
  if (image.thumbnailStatus === "ready" && isStudioThumbnailUrl(image.thumbnailUrl)) return image.thumbnailUrl
  if (image.kind !== "video") return originalMediaSrc(image)
  return undefined
}

// 把以数据地址保存的引用图片（@名称 对应的图片）存成文件：persist 传入数据地址、返回文件路径（不是数据地址的原样返回）。
// 名称不变，图片换成文件路径。生成记录会随后续对话一并发给大模型，其中不能带着大段的图片数据
export async function persistStudioMentionImages(
  images: Record<string, string>,
  persist: (value: string | undefined, role: string) => Promise<string | undefined>,
) {
  return Object.fromEntries(
    await Promise.all(Object.entries(images).map(async ([name, image], index) => [name, await persist(image, `mention-${index + 1}`)])),
  )
}

// 气泡里引用的图片的显示地址：以文件路径保存的图片（例如涂鸦编辑里主体物的缩略图，发送前存成了文件）换成可以访问的地址；
// 本来就能直接显示的地址（数据地址、网络地址）保持不变
export function resolveStudioMentionImages(input: { images: Record<string, string>; sdkUrl: string; directory: string }) {
  return Object.fromEntries(
    Object.entries(input.images).map(([name, value]) => [
      name,
      resolveStudioMediaUrl({ value, sdkUrl: input.sdkUrl, directory: input.directory }) ?? value,
    ]),
  )
}
