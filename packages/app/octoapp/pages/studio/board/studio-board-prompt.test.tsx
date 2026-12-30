import { afterEach, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createEffect } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { BoardMention, BoardReference } from "@opencode-ai/core/studio-board"
import { boardPrompt } from "@opencode-ai/core/studio-board-mention"
import type { BoardPromptApi } from "./studio-board-prompt"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "board-prompt-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid transform failed")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioBoardPrompt } = await import("./studio-board-prompt")
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))
const references: BoardReference[] = ["a", "b"].map((id) => ({
  sourceID: id,
  generationID: "generation",
  mediaID: id,
  title: `${id}.png`,
  image: `https://example.test/${id}.png`,
  role: "reference",
}))

function setup(prompt = "前后") {
  const [state, setState] = createStore({
    prompt,
    mentions: undefined as BoardMention[] | undefined,
    references,
    disabled: false,
    mentionsEnabled: true,
    referencesPending: false,
    opens: 0,
    sends: [] as string[],
  })
  let api!: BoardPromptApi
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => {
    createEffect(() => {
      if (state.referencesPending) return
      const value = boardPrompt(state, state.references)
      if (value.prompt !== state.prompt || JSON.stringify(value.mentions) !== JSON.stringify(state.mentions))
        setState(value)
    })
    return createComponent(StudioBoardPrompt, {
      get prompt() {
        return state.prompt
      },
      get mentions() {
        return state.mentions
      },
      get references() {
        return state.references
      },
      get referencesPending() {
        return state.referencesPending
      },
      get disabled() {
        return state.disabled
      },
      get mentionsEnabled() {
        return state.mentionsEnabled
      },
      mediaURL: (value) => value,
      onChange: (prompt, mentions) => setState({ prompt, mentions }),
      onOpen: () => setState("opens", (count) => count + 1),
      onClose: () => {},
      onGenerate: () => setState("sends", (items) => [...items, boardPrompt(state, state.references, true).prompt]),
      onUpload: () => {},
      onReady: (value) => {
        if (value) api = value
      },
    })
  }, container)
  cleanups.push(() => {
    dispose()
    container.remove()
  })
  const input = container.querySelector<HTMLDivElement>('[role="textbox"]')!
  const caret = (node: Node, start: number, end = start) => {
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
  }
  return { state, setState, input, api: () => api, caret, container }
}

test("typing @ opens the menu and selection replaces @ at the caret with a thumbnail chip", () => {
  const value = setup("前@后")
  value.caret(value.input.firstChild!, 2)
  value.input.dispatchEvent(new Event("input", { bubbles: true }))
  expect(value.state.opens).toBe(1)
  value.api().insert(references[1])
  expect(value.state.prompt).toBe("前@b\u200B后")
  expect(value.input.querySelector(".studio-composer-at-chip-name")?.textContent).toBe("b")
  expect(value.input.querySelector("img")?.src).toBe(references[1].image)
  expect(value.input.textContent).not.toContain("@@")
  expect(value.state.mentions?.[0].mediaID).toBe("b")
  expect(window.getSelection()?.anchorNode?.previousSibling).toBe(value.input.querySelector(".studio-composer-at-chip"))
})

test("toolbar insertion restores the saved caret and replaces a selection", () => {
  const value = setup("前替换后")
  value.caret(value.input.firstChild!, 1, 3)
  value.api().capture()
  window.getSelection()?.removeAllRanges()
  value.api().insert(references[0])
  expect(value.state.prompt).toBe("前@a\u200B后")
})

test("dictation inserts at the saved caret and preserves reference identities and offsets", () => {
  const value = setup("前后")
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[0])
  value.caret(value.input.firstChild!, 1)
  window.getSelection()?.removeAllRanges()
  value.api().insertText("听写")
  expect(value.state.prompt).toBe("前听写@a\u200B后")
  expect(value.state.mentions?.[0]).toMatchObject({ mediaID: "a", start: 3 })
  expect(value.input.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
  value.setState("disabled", true)
  value.api().insertText("不应插入")
  expect(value.state.prompt).toBe("前听写@a\u200B后")
})

test("same-name references preserve underscore aliases through selection, reordering and removal", () => {
  const value = setup("")
  const refs = references.map((reference) => ({ ...reference, title: "person@home.png" }))
  value.setState("references", refs)
  value.api().insert(refs[1])
  value.api().insert(refs[0])
  expect(value.state.prompt).toBe("@person@home_2\u200B@person@home_1\u200B")
  expect(Array.from(value.input.querySelectorAll("img"), (image) => image.src)).toEqual([refs[1].image, refs[0].image])
  value.setState("references", refs.toReversed())
  expect(value.state.prompt).toBe("@person@home_2\u200B@person@home_1\u200B")
  value.setState("references", [refs[1]])
  expect(value.state.prompt).toBe("@person@home_2\u200B")
  value.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
  expect(value.state.sends).toEqual(["@person@home_2\u200B"])
})

test("reordering and deleting references retains the correct image in the submitted prompt", () => {
  const value = setup("前后")
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[1])
  value.setState("references", [references[1], references[0]])
  expect(value.state.prompt).toBe("前@b\u200B后")
  value.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
  expect(value.state.sends).toEqual(["前@b\u200B后"])
  value.setState("references", [references[1]])
  expect(value.input.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
  value.setState("references", [])
  expect(value.state.prompt).toBe("前后")
  expect(value.input.querySelector(".studio-composer-at-chip")).toBeNull()
})

test("one backspace removes a complete chip and keeps surrounding text", () => {
  const value = setup()
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[0])
  const event = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
  value.input.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(value.state.prompt).toBe("前后")
  expect(value.state.mentions).toEqual([])
})

test.each([
  { key: "Enter", sends: 1 },
  { key: "Enter", ctrlKey: true, sends: 1 },
  { key: "Enter", metaKey: true, sends: 1 },
  { key: "Enter", shiftKey: true, sends: 0 },
  { key: "Enter", isComposing: true, sends: 0 },
  { key: "Enter", keyCode: 229, sends: 0 },
])("prompt keyboard submission respects %j", (options) => {
  const value = setup("生成图片")
  const event = new KeyboardEvent("keydown", { ...options, bubbles: true, cancelable: true })
  value.input.dispatchEvent(event)
  expect(value.state.sends).toHaveLength(options.sends)
  expect(event.defaultPrevented).toBe(options.sends === 1)
})

test("composition state and disabled prompts prevent Enter submission", () => {
  const value = setup("生成图片")
  value.input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
  value.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  expect(value.state.sends).toHaveLength(0)
  value.input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
  value.setState("disabled", true)
  value.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  expect(value.state.sends).toHaveLength(0)
})

test("IME does not open a menu until composition ends, and disabled input cannot insert", () => {
  const value = setup("前@后")
  value.caret(value.input.firstChild!, 2)
  value.input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
  value.input.dispatchEvent(new Event("input", { bubbles: true }))
  expect(value.state.opens).toBe(0)
  value.input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
  expect(value.state.opens).toBe(1)
  value.setState("disabled", true)
  value.api().insert(references[0])
  expect(value.state.prompt).toBe("前@后")
})

test.each(["，", "。", "中文"])("composition after a reference preserves %s, the caret and subsequent edits", (text) => {
  const value = setup("前后")
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[0])
  const chip = value.input.querySelector(".studio-composer-at-chip")!
  const tail = chip.nextSibling as Text
  value.input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
  tail.insertData(1, text)
  value.caret(tail, 1 + text.length)
  value.input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }))
  value.input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }))
  expect(value.state.prompt).toBe(`前@a\u200B${text}后`)
  expect(chip.nextSibling).toBe(tail)
  expect(window.getSelection()?.anchorNode).toBe(tail)
  expect(window.getSelection()?.anchorOffset).toBe(1 + text.length)
  tail.insertData(1 + text.length, "!")
  value.caret(tail, 2 + text.length)
  value.input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "!" }))
  expect(value.state.prompt).toBe(`前@a\u200B${text}!后`)
  const backspace = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
  value.input.dispatchEvent(backspace)
  expect(backspace.defaultPrevented).toBe(false)
  tail.deleteData(1, text.length + 1)
  value.caret(tail, 1)
  value.input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
  expect(value.state.prompt).toBe("前@a\u200B后")
  expect(value.input.querySelector(".studio-composer-at-chip")).toBe(chip)
})

test("a browser-created empty line after a reference can be removed without restoring it", () => {
  const value = setup("")
  value.api().insert(references[0])
  const chip = value.input.querySelector(".studio-composer-at-chip")!
  const line = document.createElement("div")
  line.append(document.createElement("br"))
  value.input.append(line)
  value.caret(line, 0)
  value.input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertParagraph" }))
  expect(value.state.prompt).toBe("@a\u200B\n")
  expect(value.input.lastChild).toBe(line)
  const backspace = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
  value.input.dispatchEvent(backspace)
  expect(backspace.defaultPrevented).toBe(false)
  line.remove()
  value.caret(chip.nextSibling!, 1)
  value.input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
  expect(value.state.prompt).toBe("@a\u200B")
  expect(value.input.querySelector("div, br")).toBeNull()
  expect(value.state.mentions?.[0].mediaID).toBe("a")
})

test("copy and paste preserve image identity after reference reordering and ignore pasted HTML", () => {
  const value = setup()
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[1])
  const chip = value.input.querySelector(".studio-composer-at-chip")!
  const selection = document.createRange()
  selection.selectNode(chip)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(selection)
  const clipboard = new DataTransfer()
  value.input.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  expect(clipboard.getData("text/plain")).toBe("@b\u200B")
  value.setState("references", [references[1], references[0]])
  value.caret(value.input.lastChild!, value.input.lastChild!.textContent!.length)
  clipboard.setData("text/html", '<img src=x onerror="alert(1)">')
  value.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  expect(value.state.prompt).toBe("前@b\u200B后@b\u200B")
  expect(value.state.mentions?.map((mention) => mention.mediaID)).toEqual(["b", "b"])
  expect(value.input.querySelector("[onerror]")).toBeNull()
})

test("disabling references flattens existing and restored chips and pastes copied references as text", () => {
  const value = setup("前后")
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[1])
  const selection = document.createRange()
  selection.selectNode(value.input.querySelector(".studio-composer-at-chip")!)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(selection)
  const clipboard = new DataTransfer()
  value.input.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  value.setState("mentionsEnabled", false)
  expect(value.input.querySelector(".studio-composer-at-chip")).toBeNull()
  expect(value.state.prompt).toBe("前@b后")
  expect(value.state.mentions).toEqual([])
  value.caret(value.input.lastChild!, value.input.lastChild!.textContent!.length)
  value.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  expect(value.state.prompt).toBe("前@b后@b")
  expect(value.state.mentions).toEqual([])
  value.api().insert(references[0])
  expect(value.state.prompt).toBe("前@b后@b")
  value.setState(boardPrompt({ prompt: "历史@参考图1" }, references))
  expect(value.input.textContent).toBe("历史@a")
  expect(value.state.mentions).toEqual([])
  expect(value.input.querySelector(".studio-composer-at-chip")).toBeNull()
})

test("cut removes the selected chip as a unit and pasted plain text cannot inject HTML", () => {
  const value = setup()
  value.caret(value.input.firstChild!, 1)
  value.api().insert(references[0])
  const selection = document.createRange()
  selection.selectNode(value.input.querySelector(".studio-composer-at-chip")!)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(selection)
  const clipboard = new DataTransfer()
  value.input.dispatchEvent(new ClipboardEvent("cut", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  expect(value.state.prompt).toBe("前后")
  expect(value.state.mentions).toEqual([])
  clipboard.clearData()
  clipboard.setData("text/plain", "<b>文字</b>")
  value.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }))
  expect(value.state.prompt).toBe("前<b>文字</b>后")
  expect(value.input.querySelector("b")).toBeNull()
})

test("reopening a persisted draft keeps mention identities while upstream images are still loading", () => {
  const value = setup()
  value.setState({ ...boardPrompt({ prompt: "前@参考图2后" }, references), references: [], referencesPending: true })
  expect(value.input.querySelector(".studio-composer-at-chip")).not.toBeNull()
  const before = value.input.firstChild!
  before.textContent = "前加"
  value.caret(before, 2)
  value.input.dispatchEvent(new Event("input", { bubbles: true }))
  expect(value.state.prompt).toBe("前加@b\u200B后")
  expect(value.state.mentions?.[0].mediaID).toBe("b")
  value.setState({ references: [references[1], references[0]], referencesPending: false })
  expect(value.state.prompt).toBe("前加@b\u200B后")
  expect(value.input.querySelector(".studio-composer-at-chip-name")?.textContent).toBe("b")
})
