import { describe, expect, test } from "bun:test"
import {
  formatStudioThumbnailDuration,
  isStudioThumbnailUrl,
  persistStudioMentionImages,
  resolveStudioMediaUrl,
  resolveStudioMedia,
  resolveStudioMentionImages,
  originalMediaSrc,
  resolveStudioThumbnailUrl,
  studioThumbnailStorageValue,
  thumbnailMediaSrc,
} from "./studio-media"

describe("Studio media URL selection", () => {
  test.each([
    ["/Users/new/sessions/.octo/ses_new/outputs/图 #1.png", "/Users/new/sessions", "outputs/图 #1.png", undefined],
    ["C:\\Users\\new\\sessions\\.octo\\ses_new\\outputs\\result.mp4", "C:\\Users\\new\\sessions", "outputs/result.mp4", undefined],
    ["file:///Users/new/sessions/.octo/ses_new/outputs/image%20%231.png", "/Users/new/sessions", "outputs/image #1.png", undefined],
    ["/Users/new/sessions/make/ses_old/result.png", "/Users/new/sessions", "make/ses_old/result.png", "project"],
  ])("resolves imported original media for rendering (%s)", (value, directory, relative, scope) => {
    const image = resolveStudioMedia({ image: { id: "local", url: value!, remoteUrl: value! }, sdkUrl: "http://127.0.0.1:4096", directory: directory! })
    const url = new URL(originalMediaSrc(image))
    expect(url.origin).toBe("http://127.0.0.1:4096")
    expect(url.pathname).toBe("/artifact/serve")
    expect(url.searchParams.get("path")).toBe(relative!)
    expect(url.searchParams.get("scope")).toBe(scope ?? null)
    expect(image.url).toBe(image.remoteUrl!)
  })

  test("keeps remote originals while resolving file URL thumbnails without double-encoding", () => {
    const image = resolveStudioMedia({
      image: { id: "remote", url: "https://example.com/image.png", thumbnailUrl: "file:///Users/new/sessions/.octo/ses_new/thumbnails/image%20%231.webp" },
      sdkUrl: "http://127.0.0.1:4096", directory: "/Users/new/sessions",
    })
    expect(originalMediaSrc(image)).toBe("https://example.com/image.png")
    expect(new URL(image.thumbnailUrl!).searchParams.get("path")).toBe("thumbnails/image #1.webp")
  })
  test("formats the result video duration as minutes and seconds", () => {
    expect(formatStudioThumbnailDuration(5)).toBe("00:05")
    expect(formatStudioThumbnailDuration("65")).toBe("01:05")
  })

  test("converts a local thumbnail path to artifact serve", () => {
    const url = resolveStudioMediaUrl({
      value: ".octo/ses_1/thumbnails/studio_gen_1-0.webp",
      sdkUrl: "http://127.0.0.1:4096",
      directory: "/config/octo/sessions",
    })
    expect(url).toContain("/artifact/serve?")
    expect(url).toContain("sessionId=ses_1")
    expect(url).toContain("path=thumbnails%2Fstudio_gen_1-0.webp")
    expect(isStudioThumbnailUrl(url)).toBe(true)
  })

  test("rebases a cached thumbnail URL onto the current server port", () => {
    const cached = "http://127.0.0.1:10859/artifact/serve?directory=%2Fconfig%2Focto%2Fsessions&sessionId=ses_1&path=thumbnails%2Fstudio_gen_1-0.webp"
    expect(studioThumbnailStorageValue(cached)).toBe(".octo/ses_1/thumbnails/studio_gen_1-0.webp")
    expect(resolveStudioMediaUrl({
      value: cached,
      sdkUrl: "http://127.0.0.1:37770",
      directory: "/config/octo/sessions",
    })).toStartWith("http://127.0.0.1:37770/artifact/serve?")
    expect(resolveStudioThumbnailUrl({
      value: cached,
      sdkUrl: "http://127.0.0.1:37770",
      directory: "/config/octo/sessions",
    })).toStartWith("http://127.0.0.1:37770/artifact/serve?")
  })

  test("keeps existing remote, data, blob, and non-thumbnail artifact behavior", () => {
    const input = { sdkUrl: "http://127.0.0.1:37770", directory: "/config/octo/sessions" }
    expect(resolveStudioMediaUrl({ ...input, value: "https://example.com/original.png" }))
      .toBe("https://example.com/original.png")
    expect(resolveStudioMediaUrl({ ...input, value: "https://example.com/artifact/serve?sessionId=artifacts&path=image.png" }))
      .toBe("https://example.com/artifact/serve?sessionId=artifacts&path=image.png")
    expect(resolveStudioMediaUrl({ ...input, value: "data:image/png;base64,QUJD" }))
      .toBe("data:image/png;base64,QUJD")
    expect(resolveStudioMediaUrl({ ...input, value: "blob:http://127.0.0.1:10859/asset" }))
      .toBe("blob:http://127.0.0.1:10859/asset")
    expect(resolveStudioMediaUrl({ ...input, value: ".octo/ses_1/uploads/source.png" }))
      .toContain("path=uploads%2Fsource.png")
    expect(resolveStudioThumbnailUrl({ ...input, value: "https://example.com/original.png" }))
      .toBe("https://example.com/original.png")
    expect(studioThumbnailStorageValue("https://example.com/original.png"))
      .toBe("https://example.com/original.png")
  })

  test("rebases an imported Studio input onto the current directory and port", () => {
    const url = resolveStudioMediaUrl({
      value:
        "http://127.0.0.1:53161/artifact/serve?directory=C%3A%5CUsers%5Cold%5Csessions&path=make%2Fses_old%2Fupload-files%2Fstudio-inputs%2Fsource.jpg&sessionId=artifacts",
      sdkUrl: "http://127.0.0.1:4096",
      directory: "/Users/new/sessions",
    })!
    expect(new URL(url).origin).toBe("http://127.0.0.1:4096")
    expect(new URL(url).searchParams.get("directory")).toBe("/Users/new/sessions")
    expect(new URL(url).searchParams.get("path")).toBe("make/ses_old/upload-files/studio-inputs/source.jpg")
    expect(
      resolveStudioMediaUrl({
        value: "/Users/new/sessions/.octo/ses_new/uploads/source.jpg",
        sdkUrl: "http://127.0.0.1:4096",
        directory: "/Users/new/sessions",
      }),
    ).toContain("sessionId=ses_new")
    const shared = resolveStudioMediaUrl({
      value: "http://127.0.0.1:53161/artifact/serve?directory=%2Fold&scope=project&path=images%2Fsource.jpg",
      sdkUrl: "http://127.0.0.1:4096",
      directory: "/new",
    })!
    expect(new URL(shared).searchParams.get("scope")).toBe("project")
    expect(new URL(shared).searchParams.has("sessionId")).toBe(false)
  })

  test("rejects a remote thumbnail value but keeps displaying the original image", () => {
    expect(isStudioThumbnailUrl("https://example.com/original.png")).toBe(false)
    expect(thumbnailMediaSrc({
      id: "image",
      url: "https://example.com/original.png",
      thumbnailUrl: "https://example.com/original.png",
      thumbnailStatus: "ready",
    })).toBe("https://example.com/original.png")
  })

  test("uses the original image until a local thumbnail is ready", () => {
    const image = { id: "image", kind: "image" as const, url: "http://localhost:3000/image.png" }
    expect(thumbnailMediaSrc(image)).toBe(image.url)
    expect(thumbnailMediaSrc({ ...image, thumbnailStatus: "pending" })).toBe(image.url)
    expect(thumbnailMediaSrc({ ...image, thumbnailStatus: "failed" })).toBe(image.url)
    expect(thumbnailMediaSrc({ ...image, kind: "video", thumbnailStatus: "failed" })).toBeUndefined()
  })

  test("stores mention images saved as data urls as files and keeps their names", async () => {
    const uploads: string[] = []
    const persisted = await persistStudioMentionImages(
      { 主体1: "data:image/png;base64,AAAA", 主体2: "data:image/png;base64,BBBB", 参考: "https://example.com/reference.png" },
      async (value, role) => {
        uploads.push(role)
        return value?.startsWith("data:image/") ? `.octo/ses_1/uploads/${role}.png` : value
      },
    )
    // data urls become file paths, and values that are not data urls are kept as they are
    expect(persisted).toEqual({
      主体1: ".octo/ses_1/uploads/mention-1.png",
      主体2: ".octo/ses_1/uploads/mention-2.png",
      参考: "https://example.com/reference.png",
    })
    expect(uploads).toEqual(["mention-1", "mention-2", "mention-3"])
  })

  test("shows mention images stored as file paths through the artifact server and keeps other addresses unchanged", () => {
    const images = resolveStudioMentionImages({
      images: { 主体1: ".octo/ses_1/uploads/mention-1.png", 参考: "https://example.com/reference.png", 生成中: "data:image/png;base64,AAAA" },
      sdkUrl: "http://127.0.0.1:4096",
      directory: "/config/octo/sessions",
    })
    expect(images.主体1).toContain("/artifact/serve?")
    expect(images.主体1).toContain("path=uploads%2Fmention-1.png")
    expect(images.参考).toBe("https://example.com/reference.png")
    expect(images.生成中).toBe("data:image/png;base64,AAAA")
  })
})
