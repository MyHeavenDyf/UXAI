import { createEffect, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Dynamic } from "solid-js/web"
import type { BoardMention, BoardReference } from "@opencode-ai/core/studio-board"
import { boardMentionContent, boardMentionDraft, boardMentionKey, boardReferenceNames } from "@opencode-ai/core/studio-board-mention"
import { studioMentionName } from "@opencode-ai/core/studio-mentions"
import { createStudioMentionEditor, type StudioMentionPreview } from "../studio-mentions"
import { StudioReferencePreview } from "../studio-composer-parts"

export type BoardPromptApi = { capture: () => void; focus: () => void; insertText: (text: string) => void; insert: (reference: BoardReference) => void }

export function StudioBoardPrompt(props: {
  inline?: "main" | "extra"
  mentionsEnabled?: boolean
  onFocus?: () => void
  label?: string
  placeholder?: string
  prompt: string
  mentions?: BoardMention[]
  references: BoardReference[]
  referencesPending?: boolean
  disabled: boolean
  mediaURL: (value?: string) => string | undefined
  onChange: (prompt: string, mentions?: BoardMention[]) => void
  onOpen: (anchor: HTMLElement) => void
  onClose: () => void
  onGenerate: () => void
  onUpload: (files: File[]) => void
  onReady: (api: BoardPromptApi | undefined) => void
}) {
  let input!: HTMLElement
  let anchor!: HTMLSpanElement
  const [state, setState] = createStore({ composing: false, preview: undefined as StudioMentionPreview | undefined })
  const references = () => props.references.filter((reference) => reference.role === "reference")
  const item = (reference: BoardReference) => ({
    key: boardMentionKey(reference),
    name: studioMentionName(boardReferenceNames(props, references()).find((item) => boardMentionKey(item) === boardMentionKey(reference))?.title ?? reference.title),
    src: props.mediaURL(reference.image),
  })
  const items = () => [
    ...references().map(item),
    ...(props.referencesPending
      ? (props.mentions ?? [])
          .filter(
            (mention) => !references().some((reference) => boardMentionKey(reference) === boardMentionKey(mention)),
          )
          .map((mention) => ({
            key: boardMentionKey(mention),
            name: props.prompt
              .slice(mention.start, mention.end)
              .replace(/\u200B/g, "")
              .slice(1),
            src: undefined,
          }))
      : []),
  ]
  const editor = createStudioMentionEditor(() => input, {
    enabled: () => !props.disabled,
    mentionsEnabled: () => props.mentionsEnabled !== false,
    changed: () => sync(),
    preview: (value) => setState("preview", value),
  })
  const sync = () => {
    const value = boardMentionDraft(editor.read(), [...references(), ...(props.mentions ?? [])])
    if (!value.prompt || props.inline && !value.prompt.trim()) input.replaceChildren()
    props.onChange(value.prompt, props.referencesPending && !props.mentions && !value.mentions.length ? undefined : value.mentions)
    editor.capture()
  }
  const typed = () => {
    if (props.disabled || state.composing || props.mentionsEnabled === false) return
    const rect = editor.atRect()
    if (!rect) return
    anchor.style.left = `${rect.right}px`
    anchor.style.top = `${rect.top}px`
    props.onOpen(anchor)
  }
  onMount(() => {
    props.onReady({
      capture: editor.capture,
      focus: () => input.focus(),
      insertText: (text) => { editor.insertText(text) },
      insert: (reference) => {
        if (props.mentionsEnabled === false) return
        if (editor.insert(item(reference))) props.onClose()
      },
    })
    document.addEventListener("selectionchange", editor.capture)
    onCleanup(() => {
      props.onReady(undefined)
      document.removeEventListener("selectionchange", editor.capture)
    })
  })
  createEffect(() => {
    if (!input || state.composing) return
    const content =
      props.mentionsEnabled === false
        ? { prompt: props.prompt.replace(/\u200B/g, ""), mentions: [] }
        : boardMentionContent(props)
    editor.reconcile(items(), props.referencesPending)
    const current = editor.read()
    if (current.prompt === content.prompt && JSON.stringify(current.mentions) === JSON.stringify(content.mentions)) {
      if (props.mentionsEnabled === false && (props.mentions?.length || props.prompt !== current.prompt)) sync()
      return
    }
    input.replaceChildren(editor.fragment(content, items()))
    setState("preview", undefined)
    editor.reset()
    if (props.mentionsEnabled === false) sync()
  })
  return (
    <>
      <Dynamic
        component={props.inline ? "span" : "div"}
        ref={input!}
        class={props.inline ? `studio-composer-recipe-${props.inline}` : "studio-composer-input studio-board-prompt"}
        tabIndex={props.inline ? 0 : undefined}
        role="textbox"
        aria-label={props.label ?? "生成提示词"}
        aria-multiline="true"
        aria-disabled={props.disabled}
        contenteditable={!props.disabled}
        data-placeholder={props.placeholder ?? "上传参考图、输入文字或@主体，描述你想生成的图片。"}
        onFocus={props.onFocus}
        onInput={() => {
          if (!state.composing) {
            sync()
            typed()
          }
        }}
        onMouseUp={editor.capture}
        onKeyUp={editor.capture}
        onBlur={editor.capture}
        onCopy={editor.clipboard}
        onCut={editor.clipboard}
        onCompositionStart={() => setState("composing", true)}
        onCompositionEnd={() => {
          // Commit the browser's composition before allowing draft updates to rebuild the DOM.
          sync()
          setState("composing", false)
          typed()
        }}
        onPaste={(event: ClipboardEvent) => {
          if (props.disabled) {
            event.preventDefault()
            return
          }
          if (props.inline) {
            event.preventDefault()
            if (event.clipboardData?.getData("text/plain")) editor.paste(event, items())
            return
          }
          const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"))
          if (files.length) {
            event.preventDefault()
            props.onUpload(files)
            return
          }
          editor.paste(event, items())
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.isComposing || event.keyCode === 229 || state.composing || props.disabled) return
          editor.capture()
          if (event.key === "Escape") {
            event.preventDefault()
            props.onClose()
            return
          }
          if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
            event.preventDefault()
            sync()
            props.onGenerate()
            return
          }
          if (event.key === "Backspace" && editor.removeBeforeCaret()) event.preventDefault()
        }}
      />
      <span
        ref={anchor!}
        aria-hidden="true"
        style={{ position: "fixed", width: "0", height: "0", "pointer-events": "none" }}
      />
      <StudioReferencePreview value={state.preview} />
    </>
  )
}
