import { expect, test } from "bun:test"
import { boardAssetImageFile } from "./studio-board-upload"

test.each(["", "application/octet-stream", "image/gif", "image/webp"])("asset suffix overrides response MIME: %s", async (type) => {
  const file = await boardAssetImageFile(new Blob(["image"], { type }), "https://example.test/photo.JPG?token=a.webp")
  expect(file.type).toBe("image/jpeg")
  expect(file.name).toBe("photo.JPG")
  expect(await file.text()).toBe("image")
})

test("extensionless asset uses response MIME", async () => {
  expect((await boardAssetImageFile(new Blob(["image"], { type: "image/webp" }), "/asset/123")).type).toBe("image/webp")
})

test.each([
  ["http://localhost/artifact/serve?sessionId=old&path=uploads%2Fphoto%20%231%25.JPG", "photo #1%.JPG"],
  ["http://localhost/artifact/serve?scope=project&path=uploads%2Fphoto%2520.JPG", "photo%20.JPG"],
  ["https://example.test/photo%2EJPG?token=.webp#preview", "photo.JPG"],
  ["https://example.test/photo%.JPG", "photo%.JPG"],
] as const)("legacy filename keeps its suffix: %s", async (url, name) => {
  const file = await boardAssetImageFile(new Blob(["image"], { type: "application/octet-stream" }), url)
  expect(file.name).toBe(name)
  expect(file.type).toBe("image/jpeg")
})

test.each([
  "https://example.test/asset/123?filename=wrong.gif#image.png",
  "blob:https://example.test/id.with.dots",
  "data:image/png;base64,iVBORw0KGgo=",
] as const)("opaque asset URLs use MIME fallback: %s", async (url) => {
  expect((await boardAssetImageFile(new Blob(["image"], { type: "image/png" }), url)).type).toBe("image/png")
})

test.each([
  [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
  [new Uint8Array([255, 216, 255]), "image/jpeg"],
  [new TextEncoder().encode("RIFF0000WEBP"), "image/webp"],
] as const)("extensionless asset falls back to signature: %s", async (bytes, mime) => {
  expect((await boardAssetImageFile(new Blob([bytes], { type: "application/octet-stream" }), "/asset/123")).type).toBe(mime)
})

test("unsupported suffix and unknown extensionless content are rejected", async () => {
  await expect(boardAssetImageFile(new Blob(["image"], { type: "image/png" }), "/image.gif")).rejects.toThrow("仅支持")
  await expect(boardAssetImageFile(new Blob(["unknown"]), "/asset/123")).rejects.toThrow("无法识别")
})
