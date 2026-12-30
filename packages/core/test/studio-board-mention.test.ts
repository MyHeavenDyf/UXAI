import { expect, test } from "bun:test"
import { BoardDocument, emptyBoard, newBoardCard, type BoardReference } from "../src/studio-board"
import { boardPrompt, boardReferenceNames, boardMentionImages } from "../src/studio-board-mention"
import { studioReferenceNames } from "../src/studio-mentions"
import { copyBoardCards } from "../src/studio-board-edit"

const references: BoardReference[] = ["a", "b", "c"].map((id) => ({
  sourceID: id,
  generationID: `generation-${id}`,
  mediaID: id,
  title: `${id}.png`,
  image: `https://example.test/${id}.png`,
  role: "reference",
}))

test("reference filenames allocate underscore suffixes once and reserve existing basenames", () => {
  const items = studioReferenceNames([{ id: "a", name: "a.jpg" }, { id: "b", name: "a.png" }, { id: "c", name: "a_1.png" }])
  expect(items.map((item) => item.name)).toEqual(["a_2.jpg", "a_3.png", "a_1.png"])
  expect(studioReferenceNames(items.toReversed(), items)).toEqual(items.toReversed())
  expect(studioReferenceNames([items[1]], items)).toEqual([items[1]])
  const batch = studioReferenceNames([{ id: "one", name: "a.png" }, { id: "two", name: "a.png" }])
  expect(studioReferenceNames([...batch, { id: "three", name: "a.png" }], batch).map((item) => item.name)).toEqual(["a_1.png", "a_2.png", "a_3.png"])
  const first = studioReferenceNames([{ id: "first", name: "a.png" }])
  expect(studioReferenceNames([...first, { id: "next", name: "a.jpg" }], first).map((item) => item.name)).toEqual(["a.png", "a_1.jpg"])
})

test("homepage aliases survive new IDs in reverse sort order without rebinding images", () => {
  const assets = studioReferenceNames([{ id: "a", name: "same.png" }, { id: "b", name: "same.png" }])
  const refs = references.slice(0, 2).map((reference, index) => ({ ...reference, title: assets[index].name }))
  const draft = boardPrompt({ prompt: "@参考图1和@参考图2" }, refs, true)
  const transferred = refs.map((reference, index) => ({ ...reference, sourceID: index ? "y" : "z", mediaID: index ? "y" : "z" }))
  const restored = boardPrompt({ prompt: draft.prompt }, transferred, true)
  expect(restored.mentions.map((mention) => mention.mediaID)).toEqual(["z", "y"])
  expect(boardMentionImages(restored.prompt, transferred)).toEqual({ same_1: refs[0].image, same_2: refs[1].image })
})

test("historical duplicate aliases are repaired by mention identity and remain stable", () => {
  const refs = references.map((reference, index) => ({ ...reference, title: index === 2 ? "same_1.png" : "same.png" }))
  const card = newBoardCard("legacy", "image")
  card.draft.prompt = "前@same\u200B和@same\u200B再@same\u200B及@same_1\u200B后"
  card.draft.mentions = [
    { ...references[1], start: 1, end: 7 },
    { ...references[0], start: 8, end: 14 },
    { ...references[1], start: 15, end: 21 },
    { ...references[2], start: 22, end: 30 },
  ]
  const named = boardReferenceNames(card.draft, refs)
  expect(named.map((reference) => reference.title)).toEqual(["same_3.png", "same_2.png", "same_1.png"])
  expect(boardReferenceNames(card.draft, refs.toReversed())).toEqual(named.toReversed())
  expect(boardReferenceNames(card.draft, named)).toEqual(named)
  const repaired = boardPrompt(card.draft, refs, true)
  expect(repaired.prompt).toBe("前@same_2\u200B和@same_3\u200B再@same_2\u200B及@same_1\u200B后")
  expect(repaired.mentions.map((mention) => mention.mediaID)).toEqual(["b", "a", "b", "c"])
  expect(repaired.mentions.map((mention) => repaired.prompt.slice(mention.start, mention.end)))
    .toEqual(["@same_2\u200B", "@same_3\u200B", "@same_2\u200B", "@same_1\u200B"])
  Object.assign(card.draft, repaired)
  const saved = BoardDocument.parse(JSON.parse(JSON.stringify({ ...emptyBoard(), cards: [card] }))).cards[0].draft
  expect(boardPrompt(saved, refs.toReversed(), true)).toEqual(repaired)
  expect(boardPrompt(saved, [refs[1], refs[2]], true).prompt).toBe("前@same_2\u200B和再@same_2\u200B及@same_1\u200B后")
  expect(boardMentionImages(repaired.prompt, boardReferenceNames(saved, refs))).toEqual({
    same_3: refs[0].image, same_2: refs[1].image, same_1: refs[2].image,
  })
})

test("historical filenames repair cross-extension collisions without renaming unique aliases", () => {
  const items = [{ id: "b", name: "same.jpg" }, { id: "a", name: "same.png" }, { id: "c", name: "same_1.png" }]
  const named = studioReferenceNames(items.toReversed(), [...items, items[0]])
  expect(named.map((item) => item.name)).toEqual(["same_1.png", "same_3.png", "same_2.jpg"])
  expect(studioReferenceNames(named, items)).toEqual(named)
  expect(studioReferenceNames(named.toReversed(), named)).toEqual(named.toReversed())
})

test("connected same-name references keep selected names after deleting, reordering and copying", () => {
  const refs = references.slice(0, 2).map((reference) => ({ ...reference, title: "same.png" }))
  const draft = boardPrompt({ prompt: "@参考图1和@参考图2" }, refs, true)
  expect(draft.prompt).toBe("@same_1\u200B和@same_2\u200B")
  expect(boardPrompt(draft, refs.toReversed(), true)).toEqual(draft)
  expect(boardPrompt(draft, [refs[1]], true).prompt).toBe("和@same_2\u200B")
  expect(boardMentionImages(draft.prompt, boardReferenceNames(draft, refs))).toEqual({ same_1: refs[0].image, same_2: refs[1].image })
  const target = newBoardCard("target", "image")
  Object.assign(target.draft, draft)
  const copy = copyBoardCards({ ...emptyBoard(), cards: [newBoardCard("a", "image"), newBoardCard("b", "image"), target] },
    ["a", "b", "target"], { x: 0, y: 0 })
  expect(boardPrompt(copy.cards[2].draft, refs.map((ref, index) => ({ ...ref, sourceID: copy.cards[index].id })), true).prompt).toBe(draft.prompt)
})

test("literal @ filenames round-trip without confusing emails and URLs", () => {
  const refs = [{ ...references[0], title: "person@home.final.png" }]
  const draft = boardPrompt({ prompt: "@参考图1制作海报 user@example.com" }, refs, true)
  expect(draft.prompt).toBe("@person@home.final\u200B制作海报 user@example.com")
  expect(boardPrompt(draft, refs, true)).toEqual(draft)
  expect(boardPrompt({ prompt: draft.prompt }, refs, true)).toEqual(draft)
})

test("legacy numbered mentions bind to identities and survive persistence and reordering", () => {
  const card = newBoardCard("target", "image")
  card.draft = { ...card.draft, ...boardPrompt({ prompt: "使用@参考图2和@参考图1" }, references) }
  const saved = BoardDocument.parse({ ...emptyBoard(), cards: [card] }).cards[0].draft
  expect(boardPrompt(saved, [references[2], references[0], references[1]], true).prompt).toBe("使用@b\u200B和@a\u200B")
  expect(boardPrompt(saved, references, true).prompt).toBe("使用@b\u200B和@a\u200B")
})

test("deletion removes only the deleted image's mentions, including repeated mentions", () => {
  const draft = boardPrompt({ prompt: "甲@参考图2乙@参考图1丙@参考图2丁" }, references)
  const resolved = boardPrompt(draft, [references[1]], true)
  expect(resolved.prompt).toBe("甲@b\u200B乙丙@b\u200B丁")
  expect(resolved.mentions.map((mention) => resolved.prompt.slice(mention.start, mention.end))).toEqual([
    "@b\u200B",
    "@b\u200B",
  ])
  expect(boardPrompt(draft, [], true)).toEqual({ prompt: "甲乙丙丁", mentions: [] })
})

test("replacement, duplicate names and duplicate URLs do not silently rebind an image", () => {
  const draft = boardPrompt({ prompt: "@参考图2" }, references)
  expect(
    boardPrompt(
      draft,
      references.map((ref) => ({ ...ref, title: "same.png", image: "https://example.test/same.png" })),
      true,
    ).mentions[0].mediaID,
  ).toBe("b")
  expect(boardPrompt(draft, [{ ...references[1], mediaID: "replacement" }], true).prompt).toBe("")
})

test("multi-digit numbering is resolved as a whole token and preserves adjacent text", () => {
  const refs = Array.from({ length: 10 }, (_, index) => ({
    ...references[0],
    title: `p${index}.png`,
    sourceID: `${index}`,
    mediaID: `${index}`,
  }))
  const draft = boardPrompt({ prompt: "前@参考图10后@参考图1" }, refs)
  expect(boardPrompt(draft, refs.toReversed(), true).prompt).toBe("前@p9\u200B后@p0\u200B")
})

test("unbound and malformed references are rejected before submission", () => {
  expect(() => boardPrompt({ prompt: "@参考图9" }, references, true)).toThrow("未绑定")
  expect(() => boardPrompt({ prompt: "@参考图1", mentions: [] }, references, true)).toThrow("未绑定")
  const draft = boardPrompt({ prompt: "@参考图1" }, references)
  expect(() => boardPrompt({ ...draft, prompt: "changed" }, references, true)).toThrow("失效")
})

test("copying connected cards remaps mention identities to the copied source", () => {
  const source = newBoardCard("a", "image")
  const target = newBoardCard("target", "image")
  target.draft = { ...target.draft, ...boardPrompt({ prompt: "@参考图1" }, references) }
  const copy = copyBoardCards(
    { ...emptyBoard(), cards: [source, target] },
    ["a", "target"],
    { x: 0, y: 0 },
    (() => {
      let id = 0
      return () => `copy-${id++}`
    })(),
  )
  expect(copy.cards[1].draft.mentions?.[0].sourceID).toBe(copy.cards[0].id)
})

test("copying cards retains identities of explicitly pinned original references", () => {
  const source = newBoardCard("a", "image")
  const target = newBoardCard("target", "image")
  target.draft = { ...target.draft, references: [references[0]], ...boardPrompt({ prompt: "@参考图1" }, references) }
  const copy = copyBoardCards({ ...emptyBoard(), cards: [source, target] }, ["a", "target"], { x: 0, y: 0 })
  expect(copy.cards[1].draft.mentions?.[0].sourceID).toBe("a")
  expect(boardPrompt(copy.cards[1].draft, copy.cards[1].draft.references!, true).prompt).toBe("@a\u200B")
})

test("named boundaries and historical bare names use the shared longest-name decoder", () => {
  const refs = references
    .slice(0, 2)
    .map((reference, index) => ({ ...reference, title: `${index ? "人物1" : "人物"}.png` }))
  const draft = boardPrompt({ prompt: "@人物1做海报，@人物\u200B1；user@人物.com" }, refs, true)
  expect(draft.prompt).toBe("@人物1\u200B做海报，@人物\u200B1；user@人物.com")
  expect(draft.mentions.map((mention) => mention.mediaID)).toEqual(["b", "a"])
  expect(boardPrompt(draft, [refs[1]], true).prompt).toBe("@人物1\u200B做海报，1；user@人物.com")
})
