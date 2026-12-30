import { expect, test } from "bun:test"
import { buildStudioMentionHTML, parseStudioMentions, readStudioMentionContent, createStudioMentionEditor } from "./studio-mentions"

const images = { 人物: "https://example.test/person.png", 人物1: "https://example.test/person1.png" }

test("reference capability gates paste, restore and existing chips without disabling text editing", () => {
  const input = document.createElement("div")
  document.body.append(input)
  const capability = { mentions: true }
  const editor = createStudioMentionEditor(() => input, {
    enabled: () => true,
    mentionsEnabled: () => capability.mentions,
    changed: () => {},
    preview: () => {},
  })
  const items = [{ key: "person", name: "人物", src: images.人物 }]
  expect(editor.insert(items[0])).toBe(true)
  const selection = document.createRange()
  selection.selectNodeContents(input)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(selection)
  const clipboard = new DataTransfer()
  editor.clipboard(new ClipboardEvent("copy", { clipboardData: clipboard }))
  capability.mentions = false
  expect(editor.reconcile(items)).toBe(true)
  expect(editor.read()).toEqual({ prompt: "@人物", mentions: [], mentionImages: {} })
  input.replaceChildren()
  editor.reset()
  editor.paste(new ClipboardEvent("paste", { clipboardData: clipboard }), items)
  expect(editor.read()).toEqual({ prompt: "@人物", mentions: [], mentionImages: {} })
  expect(editor.insert(items[0])).toBe(false)
  editor.restore(buildStudioMentionHTML("前@人物\u200B后", images), items)
  expect(editor.read()).toEqual({ prompt: "前@人物后", mentions: [], mentionImages: {} })
  capability.mentions = true
  input.replaceChildren()
  editor.reset()
  editor.paste(new ClipboardEvent("paste", { clipboardData: clipboard }), items)
  expect(editor.read().mentionImages).toEqual({ 人物: images.人物 })
  expect(input.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
  input.remove()
})

test("literal @ names round-trip through persisted HTML and DOM snapshots", () => {
  const input = document.createElement("div")
  input.innerHTML = buildStudioMentionHTML("@person@home\u200B，海报", { "person@home": images.人物 })
  expect(input.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
  expect(readStudioMentionContent(input).prompt).toBe("@person@home\u200B，海报")
  expect(readStudioMentionContent(input).mentionImages).toEqual({ "person@home": images.人物 })
})

test("restoring renamed same-name chips uses unique image identity and preserves ambiguous text", () => {
  const input = document.createElement("div")
  const warnings: string[] = []
  const editor = createStudioMentionEditor(() => input, { enabled: () => true, changed: () => {}, preview: () => {}, unresolved: () => warnings.push("unresolved") })
  editor.restore(buildStudioMentionHTML("@same\u200B", { same: images.人物 }), [
    { key: "b", name: "same (2)", src: images.人物1 },
    { key: "a", name: "same (1)", src: images.人物 },
  ])
  expect(editor.read().mentions[0].key).toBe("a")
  expect(editor.read().mentionImages).toEqual({ "same (1)": images.人物 })
  editor.restore(buildStudioMentionHTML("@same\u200B", { same: images.人物 }), [
    { key: "a", name: "same (1)", src: images.人物 },
    { key: "b", name: "same (2)", src: images.人物 },
  ])
  expect(input.textContent).toBe("@same\u200B\u200B")
  expect(editor.read().mentions).toEqual([])
  expect(warnings).toEqual(["unresolved"])
})

test.each(["div", "p"])("empty %s blocks do not duplicate line breaks or shift reference offsets", (tag) => {
  const input = document.createElement("div")
  input.innerHTML = `前<${tag}><br></${tag}><${tag}>${buildStudioMentionHTML("@人物\u200B，", images)}</${tag}>`
  expect(readStudioMentionContent(input).prompt).toBe("前\n\n@人物\u200B，")
  expect(readStudioMentionContent(input).mentions[0]).toMatchObject({ start: 3, end: 7 })
  input.innerHTML = `前<${tag}><br></${tag}>`
  expect(readStudioMentionContent(input).prompt).toBe("前\n")
  input.lastChild!.remove()
  expect(readStudioMentionContent(input).prompt).toBe("前")
  input.innerHTML = "<br>"
  expect(readStudioMentionContent(input).prompt).toBe("")
})

test("serializing real chips supplies their boundary even without a trailing editor node", () => {
  const input = document.createElement("div")
  input.innerHTML = '<span data-studio-recommendation-chip>AI推荐 ×</span><span data-studio-recommendation-placeholder>占位</span>画出\u200B<span class="studio-composer-at-chip" data-mention="人物"><img src="person.png">人物</span>海报<br>夜景'
  const text = readStudioMentionContent(input).prompt
  expect(text).toBe("画出@人物\u200B海报\n夜景")
  expect(parseStudioMentions(text, images)).toEqual([
    { text: "画出" }, { mention: "人物" }, { text: "海报\n夜景" },
  ])
  input.innerHTML = buildStudioMentionHTML(text, images)
  expect(input.querySelector("img")?.getAttribute("src")).toBe(images.人物)
  expect(input.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
  expect(readStudioMentionContent(input).prompt).toBe(text)
})

test.each(["@人物\u200B制作海报", "@人物制作海报"])("restores historical references: %s", (text) => {
  expect(parseStudioMentions(text, images)).toEqual([{ mention: "人物" }, { text: "制作海报" }])
  const input = document.createElement("div")
  input.innerHTML = buildStudioMentionHTML(text, images)
  expect(input.querySelector(".studio-composer-at-chip")?.getAttribute("data-mention")).toBe("人物")
  expect(readStudioMentionContent(input).prompt).toBe("@人物\u200B制作海报")
})

test("mixed formats, adjacent and repeated references use explicit boundaries and longest names", () => {
  expect(parseStudioMentions("@人物1海报，@人物\u200B和@人物", images)).toEqual([
    { mention: "人物1" }, { text: "海报，" }, { mention: "人物" }, { text: "和" }, { mention: "人物" },
  ])
  expect(parseStudioMentions("@人物\u200B1", images)).toEqual([{ mention: "人物" }, { text: "1" }])
  expect(parseStudioMentions("@人物@人物1", images)).toEqual([{ mention: "人物" }, { mention: "人物1" }])
})

test("plain text, email and URL mentions are not inferred without a reference boundary", () => {
  const text = "@未知 user@人物.com https://example.test/@人物 www.example.test/@人物"
  expect(parseStudioMentions(text, images)).toEqual([{ text }])
  expect(parseStudioMentions("@人物制作海报", {})).toEqual([{ text: "@人物制作海报" }])
  expect(parseStudioMentions("@人物制作海报", { 其他: images.人物 })).toEqual([{ text: "@人物制作海报" }])
  expect(parseStudioMentions("@人物\u200B制作海报", {})).toEqual([{ mention: "人物" }, { text: "制作海报" }])
})

test("names are literal and restored HTML escapes text, names and image attributes", () => {
  const name = '人物 [1].+"<>&'
  const input = document.createElement("div")
  input.innerHTML = buildStudioMentionHTML(`正文<script>\n@${name}海报`, { [name]: 'https://example.test/a?x="&y=1' })
  expect(input.querySelector("script")).toBeNull()
  expect(input.querySelector(".studio-composer-at-chip")?.getAttribute("data-mention")).toBe(name)
  expect(input.querySelector("img")?.getAttribute("src")).toBe('https://example.test/a?x="&y=1')
  expect(readStudioMentionContent(input).prompt).toBe(`正文<script>\n@${name}\u200B海报`)
})


test("one DOM snapshot captures text, stable ranges and only real reference images", () => {
  const input = document.createElement("div")
  input.innerHTML = '<span data-studio-recommendation-chip>AI推荐</span>user@人物.com <span class="studio-composer-at-chip" data-mention="人物" data-mention-id="person"><img src="https://example.test/person.png">人物</span>海报'
  const snapshot = readStudioMentionContent(input)
  expect(snapshot.prompt).toBe("user@人物.com @人物\u200B海报")
  expect(snapshot.mentions).toEqual([{ key: "person", start: 12, end: 16 }])
  expect(snapshot.mentionImages).toEqual({ 人物: images.人物 })
  input.replaceChildren()
  expect(snapshot.mentionImages).toEqual({ 人物: images.人物 })
  expect(readStudioMentionContent(input)).toEqual({ prompt: "", mentions: [], mentionImages: {} })
})
