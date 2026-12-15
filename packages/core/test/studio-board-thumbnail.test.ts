import { expect, test } from "bun:test"
import { emptyBoard, newBoardCard } from "../src/studio-board"
import { selectBoardThumbnail } from "../src/studio-board-thumbnail"

const generations = {
  old: { status: "succeeded", createdAt: 1, completedAt: 30, images: [{ id: "old-image", url: "old.png" }] },
  new: { status: "succeeded", createdAt: 10, completedAt: 20, images: [{ id: "new-image", url: "new.png" }] },
  hidden: { status: "succeeded", completedAt: 100, images: [{ id: "hidden-image", url: "hidden.png" }] },
  failed: { status: "failed", completedAt: 200, images: [{ id: "failed-image", url: "failed.png" }] },
}
const generation = (id: string) => generations[id as keyof typeof generations]
function card(id: keyof typeof generations) {
  const result = newBoardCard(id, "image")
  result.cover = { generationID: id, mediaID: `${id}-image` }
  result.taskLinks = [
    { generationID: id, submissionID: id, visible: true, snapshot: { ...result.draft, references: [] } },
  ]
  return result
}

test("automatic board cover follows displayed media by completion time and excludes hidden and deleted cards", () => {
  const hidden = card("hidden")
  hidden.taskLinks[0].visible = false
  const document = { ...emptyBoard(), cards: [card("old"), card("new"), hidden, card("failed")] }
  expect(selectBoardThumbnail(document, generation)).toMatchObject({
    manual: false,
    generationID: "old",
    media: { url: "old.png" },
  })
  document.cards.shift()
  expect(selectBoardThumbnail(document, generation)).toMatchObject({ generationID: "new", media: { url: "new.png" } })
})

test("manual cover wins over a later generation and invalid manual references fall back automatically", () => {
  const document = {
    ...emptyBoard(),
    cards: [card("old"), card("new")],
    canvasCover: { cardID: "new", generationID: "new", mediaID: "new-image" },
  }
  expect(selectBoardThumbnail(document, generation)).toMatchObject({ manual: true, media: { url: "new.png" } })
  document.canvasCover.cardID = "removed"
  expect(selectBoardThumbnail(document, generation)).toMatchObject({ manual: false, media: { url: "old.png" } })
})

test("uploaded-only canvases have a cover without any generation or messages", () => {
  const uploaded = newBoardCard("upload", "image")
  uploaded.uploadedImage = { id: "photo", url: "local.png", name: "local.png", mime: "image/png", width: 1, height: 1 }
  expect(selectBoardThumbnail({ ...emptyBoard(), cards: [uploaded] }, () => undefined)).toMatchObject({
    manual: false,
    media: { id: "photo", url: "local.png", kind: "image" },
  })
  expect(selectBoardThumbnail(emptyBoard(), generation)).toEqual({ manual: false })
})

test("preview, imported media and legacy cards resolve only media belonging to the card", () => {
  const source = card("old")
  source.taskLinks.push(...card("new").taskLinks)
  source.preview = { generationID: "new", mediaID: "new-image" }
  expect(selectBoardThumbnail({ ...emptyBoard(), cards: [source] }, generation)).toMatchObject({
    media: { url: "new.png" },
  })
  source.preview = { generationID: "hidden", mediaID: "hidden-image" }
  expect(selectBoardThumbnail({ ...emptyBoard(), cards: [source] }, generation)).toMatchObject({
    media: { url: "old.png" },
  })
  source.cover = undefined
  source.preview = undefined
  expect(selectBoardThumbnail({ ...emptyBoard(), cards: [source] }, generation)).toMatchObject({
    media: { url: "old.png" },
  })
  source.taskLinks = []
  source.mediaSource = {
    sourceID: "source",
    generationID: "new",
    mediaID: "new-image",
    image: "new.png",
    title: "素材",
    role: "reference",
  }
  expect(selectBoardThumbnail({ ...emptyBoard(), cards: [source] }, generation)).toMatchObject({
    media: { url: "new.png" },
  })
})

test("video covers preserve the thumbnail job reference and ready poster metadata", () => {
  const video = newBoardCard("video", "video")
  video.initialMedia = {
    sourceID: "source",
    generationID: "video-task",
    mediaID: "clip",
    image: "clip.mp4",
    title: "视频",
    role: "reference",
  }
  expect(
    selectBoardThumbnail({ ...emptyBoard(), cards: [video] }, () => ({
      status: "succeeded",
      images: [
        {
          id: "clip",
          kind: "video",
          url: "clip.mp4",
          thumbnailUrl: ".octo/ses/thumbnails/clip.webp",
          thumbnailStatus: "ready",
        },
      ],
    })),
  ).toMatchObject({
    generationID: "video-task",
    mediaIndex: 0,
    media: { kind: "video", thumbnailStatus: "ready", thumbnailUrl: ".octo/ses/thumbnails/clip.webp" },
  })
})
