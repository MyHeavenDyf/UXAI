import { expect, test } from "bun:test"
import { BoardSettings } from "@opencode-ai/core/studio-board"
import { createBoardSettings } from "./studio-board-settings"

test("generation preferences survive remounts and keep image, video and users separate", () => {
  const scope = { url: "settings.test", directory: crypto.randomUUID(), userIdx: "one" }
  const preferences = createBoardSettings(scope)
  preferences.write("image", BoardSettings.parse({ styleModel: "qwen", aspectRatio: "3:4", count: 3 }))
  preferences.write("video", BoardSettings.parse({ aspectRatio: "16:9", duration: "10", quality: "1080", generateAudio: true, videoInputMode: "multi-reference", videoMode: "first_last_frame" }))
  const restored = createBoardSettings(scope)
  expect(restored.read("image", true)).toMatchObject({ styleModel: "qwen", aspectRatio: "3:4", count: 3 })
  expect(restored.read("video", true)).toMatchObject({ aspectRatio: "16:9", duration: "10", quality: "1080", generateAudio: true, videoInputMode: "multi-reference", videoMode: "text" })
  expect(createBoardSettings({ ...scope, userIdx: "two" }).read("image", true).count).toBe(1)
})

test("unavailable models and invalid custom dimensions fall back safely", () => {
  const preferences = createBoardSettings({ url: "settings.test", directory: crypto.randomUUID() })
  preferences.write("image", BoardSettings.parse({ styleModel: "removed-model", isCustom: true, width: 1, height: 1 }))
  expect(preferences.read("image", false)).toMatchObject({ styleModel: "qwen", isCustom: false, width: undefined, height: undefined })
  preferences.write("image", BoardSettings.parse({ styleModel: "seedream-5-pro" }))
  expect(preferences.read("image", false).styleModel).toBe("qwen")
})
