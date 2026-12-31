import { describe, expect, test } from "bun:test"
import {
  STUDIO_LAYER_SEPARATION_MAX_PIXELS,
  STUDIO_LAYER_SEPARATION_MAX_SIZE,
  STUDIO_LAYER_SEPARATION_MIN_PIXELS,
  studioImageAcceptAttribute,
  studioImageDataSizeError,
  studioImageDimensionError,
  studioImageExtensionError,
  studioImageFileError,
} from "./studio-upload-validation"

describe("studio layer separation upload validation", () => {
  test("only allows png and jpeg", () => {
    const options = { layerSeparation: true }
    expect(studioImageExtensionError("image/png", options)).toBeUndefined()
    expect(studioImageExtensionError("image/jpeg", options)).toBeUndefined()
    expect(studioImageExtensionError("image/webp", options)).toBe("上传失败：仅支持 .png、.jpg、.jpeg 格式文件。")
    expect(studioImageFileError(new File([new Uint8Array(1)], "a.webp"), options)).toBe("上传失败：仅支持 .png、.jpg、.jpeg 格式文件。")
    expect(studioImageFileError(new File([new Uint8Array(1)], "a.jpg"), options)).toBeUndefined()
    expect(studioImageExtensionError("image/webp")).toBeUndefined()
  })

  test("builds the file picker accept list from the active upload rules", () => {
    expect(studioImageAcceptAttribute({ layerSeparation: true })).toBe(".png,.jpg,.jpeg")
    expect(studioImageAcceptAttribute({ jimeng: true })).toBe(".png,.jpg,.jpeg")
    expect(studioImageAcceptAttribute()).toBe(".png,.jpg,.jpeg,.webp")
  })

  test("allows up to 30MB while other modes keep their limits", () => {
    const options = { layerSeparation: true }
    expect(studioImageDataSizeError(STUDIO_LAYER_SEPARATION_MAX_SIZE, options)).toBeUndefined()
    expect(studioImageDataSizeError(STUDIO_LAYER_SEPARATION_MAX_SIZE + 1, options)).toBe("上传失败：图片文件大小不能超过 30MB。")
    expect(studioImageDataSizeError(9 * 1024 * 1024)).toBe("上传失败：图片文件大小不能超过 8MB。")
    expect(studioImageDataSizeError(16 * 1024 * 1024, { jimeng: true })).toBe("上传失败：图片文件大小不能超过 15MB。")
  })

  test("checks total pixels within [512x512, 6000x6000]", () => {
    const options = { layerSeparation: true }
    expect(studioImageDimensionError(512, 512, options)).toBeUndefined()
    expect(studioImageDimensionError(2048, 128, options)).toBeUndefined()
    expect(studioImageDimensionError(6000, 6000, options)).toBeUndefined()
    expect(studioImageDimensionError(511, 512, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
    expect(studioImageDimensionError(1, STUDIO_LAYER_SEPARATION_MIN_PIXELS - 1, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
    expect(studioImageDimensionError(6001, 6000, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
    expect(studioImageDimensionError(1, STUDIO_LAYER_SEPARATION_MAX_PIXELS + 1, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
  })

  test("checks aspect ratio within [1/16, 16]", () => {
    const options = { layerSeparation: true }
    expect(studioImageDimensionError(16 * 128, 128, options)).toBeUndefined()
    expect(studioImageDimensionError(128, 16 * 128, options)).toBeUndefined()
    expect(studioImageDimensionError(17 * 128, 128, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
    expect(studioImageDimensionError(128, 17 * 128, options)).toBe("上传失败：图片总像素需在 512×512 到 6000×6000 之间，宽高比需在 1:16 到 16:1 之间。")
  })

  test("keeps the existing max dimension rule for other modes", () => {
    expect(studioImageDimensionError(7500, 7500)).toBeUndefined()
    expect(studioImageDimensionError(7501, 100)).toBe("上传失败：图片最大尺寸不能超过 7500px。")
  })
})
