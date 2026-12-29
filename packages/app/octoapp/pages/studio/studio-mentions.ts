import {
  parseStudioMentions,
  studioMentionText,
  StudioMentionContent,
  resolveStudioMentionContent,
  type StudioMentionRange,
} from "@opencode-ai/core/studio-mentions"
export { parseStudioMentions } from "@opencode-ai/core/studio-mentions"

export function readStudioMentionContent(root?: Node) {
  const mentions: StudioMentionRange[] = []
  const mentionImages: Record<string, string> = {}
  let offset = 0
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\u200B/g, "")
      offset += text.length
      return text
    }
    if (node instanceof HTMLElement) {
      if (node.matches("[data-studio-recommendation-chip], [data-studio-recommendation-placeholder]")) return ""
      if (node.classList.contains("studio-composer-at-chip")) {
        const text = studioMentionText(node.dataset.mention ?? "")
        mentions.push({
          key: node.dataset.mentionId ?? node.dataset.mention ?? "",
          start: offset,
          end: offset + text.length,
        })
        const image = node.querySelector("img")?.src
        if (node.dataset.mention && image) mentionImages[node.dataset.mention] = image
        offset += text.length
        return text
      }
      if (node.tagName === "BR") {
        // A sole BR keeps an empty editable block visible; the block boundary supplies its newline.
        if (node.parentElement?.matches("div, p") && node.parentElement.childNodes.length === 1) return ""
        offset++
        return "\n"
      }
    }
    return Array.from(node.childNodes)
      .map((child, index) => {
        const block = index > 0 && child instanceof HTMLElement && ["DIV", "P"].includes(child.tagName)
        if (block) offset++
        return (block ? "\n" : "") + walk(child)
      })
      .join("")
  }
  return { prompt: root ? walk(root) : "", mentions, mentionImages }
}

const escape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const mentionHTML = (item: StudioMentionItem) =>
  `<span class="studio-composer-at-chip" contenteditable="false" data-mention="${escape(item.name)}"${item.key ? ` data-mention-id="${escape(item.key)}"` : ""}><img src="${escape(item.src ?? "")}" alt="${escape(item.name)}"><span class="studio-composer-at-chip-name">${escape(item.name)}</span></span>`

export function buildStudioMentionHTML(text: string, images: Record<string, string>) {
  return parseStudioMentions(text, images)
    .map((segment) => {
      if (segment.mention === undefined) return escape(segment.text ?? "").replace(/\n/g, "<br>")
      if (!images[segment.mention]) return escape(studioMentionText(segment.mention))
      return mentionHTML({ key: "", name: segment.mention, src: images[segment.mention] }) + "\u200B"
    })
    .join("")
}

export type StudioMentionItem = { key: string; name: string; src?: string }
export type StudioMentionPreview = { src: string; name: string; left: number; top: number }

export function createStudioMentionEditor(
  element: () => HTMLElement | undefined,
  options: {
    enabled: () => boolean
    mentionsEnabled?: () => boolean
    changed: () => void
    preview: (value: StudioMentionPreview | undefined) => void
    unresolved?: () => void
  },
) {
  let saved: Range | undefined
  const capture = () => {
    const selection = window.getSelection()
    if (selection?.rangeCount && element()?.contains(selection.anchorNode)) saved = selection.getRangeAt(0).cloneRange()
  }
  const place = (range: Range) => {
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    saved = range.cloneRange()
  }
  const range = () => {
    const input = element()
    if (!input) return
    capture()
    input.focus()
    if (saved && input.contains(saved.startContainer) && input.contains(saved.endContainer)) return saved.cloneRange()
    const value = document.createRange()
    value.selectNodeContents(input)
    value.collapse(false)
    return value
  }
  const hydrate = (chip: HTMLElement, item: StudioMentionItem) => {
    chip.dataset.mentionId = item.key
    chip.dataset.mention = item.name
    const image = chip.querySelector("img")!
    if (item.src) image.src = item.src
    image.hidden = !item.src
    image.alt = item.name
    chip.querySelector(".studio-composer-at-chip-name")!.textContent = item.name
    chip.onmouseenter = () => {
      if (!item.src) return
      const rect = image.getBoundingClientRect()
      options.preview({
        src: image.src,
        name: chip.dataset.mention ?? "",
        left: Math.max(8, Math.min(rect.left + rect.width / 2 - 70, window.innerWidth - 148)),
        top: Math.max(8, rect.top - 148),
      })
    }
    chip.onmouseleave = () => options.preview(undefined)
  }
  const chip = (item: StudioMentionItem) => {
    const template = document.createElement("template")
    template.innerHTML = mentionHTML(item)
    const chip = template.content.firstElementChild as HTMLElement
    hydrate(chip, item)
    return chip
  }
  const fragment = (
    content: Pick<ReturnType<typeof readStudioMentionContent>, "prompt" | "mentions">,
    items: StudioMentionItem[],
  ) => {
    const root = document.createDocumentFragment()
    if (options.mentionsEnabled?.() === false) {
      root.append(document.createTextNode(content.prompt.replace(/\u200B/g, "")))
      return root
    }
    content.mentions.reduce((end, mention) => {
      root.append(document.createTextNode(content.prompt.slice(end, mention.start)))
      const item = items.find((item) => item.key === mention.key)
      if (item) root.append(chip(item), document.createTextNode("\u200B"))
      return mention.end
    }, 0)
    root.append(document.createTextNode(content.prompt.slice(content.mentions.at(-1)?.end ?? 0)))
    return root
  }
  const replaceSelection = (content: Node, reference = false) => {
    if (!options.enabled()) return false
    const value = range()
    if (!value) return false
    if (
      reference &&
      value.collapsed &&
      value.startContainer.nodeType === Node.TEXT_NODE &&
      value.startContainer.textContent?.[value.startOffset - 1] === "@"
    )
      value.setStart(value.startContainer, value.startOffset - 1)
    value.deleteContents()
    const root = document.createDocumentFragment()
    const tail = document.createTextNode(reference ? "\u200B" : "")
    root.append(content, tail)
    value.insertNode(root)
    value.setStart(tail, tail.length)
    value.collapse(true)
    place(value)
    options.changed()
    return true
  }
  const insert = (item: StudioMentionItem) =>
    options.enabled() && options.mentionsEnabled?.() !== false && replaceSelection(chip(item), true)
  const removeBeforeCaret = () => {
    if (!options.enabled()) return false
    capture()
    if (!saved?.collapsed) return false
    const node = saved.startContainer
    const candidate =
      node.nodeType === Node.TEXT_NODE && /^(?:\u200B)*$/.test((node.textContent ?? "").slice(0, saved.startOffset))
        ? node.previousSibling
        : node === element()
          ? node.childNodes[saved.startOffset - 1]
          : undefined
    if (!(candidate instanceof HTMLElement) || !candidate.classList.contains("studio-composer-at-chip")) return false
    const value = document.createRange()
    value.setStartBefore(candidate)
    value.collapse(true)
    candidate.remove()
    place(value)
    options.preview(undefined)
    options.changed()
    return true
  }
  const atRect = () => {
    capture()
    if (
      !saved?.collapsed ||
      saved.startContainer.nodeType !== Node.TEXT_NODE ||
      saved.startContainer.textContent?.[saved.startOffset - 1] !== "@"
    )
      return
    const value = saved.cloneRange()
    value.setStart(value.startContainer, value.startOffset - 1)
    return typeof value.getBoundingClientRect === "function"
      ? value.getBoundingClientRect()
      : element()?.getBoundingClientRect()
  }
  const clipboard = (event: ClipboardEvent) => {
    capture()
    if (!saved || saved.collapsed || !event.clipboardData) return
    event.preventDefault()
    const snapshot = readStudioMentionContent(saved.cloneContents())
    const content = { prompt: snapshot.prompt, mentions: snapshot.mentions }
    event.clipboardData.setData("text/plain", content.prompt)
    event.clipboardData.setData("application/x-octo-studio-mentions", JSON.stringify(content))
    if (event.type !== "cut" || !options.enabled()) return
    saved.deleteContents()
    place(saved)
    options.changed()
  }
  const paste = (event: ClipboardEvent, items: StudioMentionItem[]) => {
    if (!options.enabled()) return
    event.preventDefault()
    const payload = (() => {
      if (options.mentionsEnabled?.() === false) return
      const data = event.clipboardData?.getData("application/x-octo-studio-mentions")
      if (!data) return
      try {
        const value = StudioMentionContent.safeParse(JSON.parse(data))
        if (value.success) return resolveStudioMentionContent(value.data, items)
      } catch {
        return
      }
    })()
    const content = payload ?? { prompt: event.clipboardData?.getData("text/plain") ?? "", mentions: [] }
    replaceSelection(fragment(content, items))
  }

  const reconcile = (items: StudioMentionItem[], pending = false, restored = false) => {
    let changed = false
    element()
      ?.querySelectorAll<HTMLElement>(".studio-composer-at-chip")
      .forEach((chip) => {
        if (options.mentionsEnabled?.() === false) {
          const tail = chip.nextSibling
          if (tail?.nodeType === Node.TEXT_NODE && tail.textContent?.startsWith("\u200B"))
            tail.textContent = tail.textContent.slice(1)
          chip.replaceWith(document.createTextNode(`@${chip.dataset.mention ?? ""}`))
          options.preview(undefined)
          changed = true
          return
        }
        const key = chip.dataset.mentionId
        const matches = items.filter((item) => item.name === chip.dataset.mention)
        const images = items.filter((item) => item.src && item.src === chip.querySelector("img")?.getAttribute("src"))
        const item = items.find((item) => item.key === key) ??
          (!key || restored ? (images.length === 1 ? images[0] : matches.length === 1 ? matches[0] : undefined) : undefined)
        if (item) {
          delete chip.dataset.mentionUnresolved
          if (chip.dataset.mention !== item.name) changed = true
          hydrate(chip, item)
          return
        }
        if ((restored && (images.length > 1 || matches.length > 1)) || (!pending && chip.dataset.mentionUnresolved)) {
          options.unresolved?.()
          chip.replaceWith(document.createTextNode(studioMentionText(chip.dataset.mention ?? "")))
          changed = true
          return
        }
        if (restored) {
          delete chip.dataset.mentionId
          chip.dataset.mentionUnresolved = "true"
        }
        if (pending) return
        const tail = chip.nextSibling
        if (tail?.nodeType === Node.TEXT_NODE && tail.textContent?.startsWith("\u200B"))
          tail.textContent = tail.textContent.slice(1)
        chip.remove()
        options.preview(undefined)
        changed = true
      })
    return changed
  }
  return {
    capture,
    insert,
    insertText: (text: string) => replaceSelection(document.createTextNode(text)),
    removeBeforeCaret,
    atRect,
    clipboard,
    paste,
    fragment,
    reconcile,
    restore: (html: string, items: StudioMentionItem[]) => {
      const input = element()
      if (!input) return
      input.innerHTML = html
      reconcile(items, true, true)
      options.changed()
    },
    read: (root = element()) => readStudioMentionContent(root),
    reset: () => {
      saved = undefined
    },
  }
}
