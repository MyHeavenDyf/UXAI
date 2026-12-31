import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { tracker } from "@/utils/tracker"
import audioNewPng from "./audio_new.png"
import questionmarkCirclePng from "./questionmark_circle.png"
import audioSpeakerPng from "./audio_speaker.png"

const STUDIO_AUDIO_PRESETS = [
  { tag: "背景音乐", label: "轻快的电子音乐", text: "背景播放轻快的电子音乐" },
  { tag: "环境音", label: "只有雨声", text: "只有雨声，无背景音乐" },
  { tag: "旁白", label: "平静男声", text: "用平静的男声中文旁白" },
  { tag: "音效", label: "ASMR 细节声", text: "清晰的磨砂玻璃刮擦声、绒布揉搓声" },
]

export function StudioVideoAudio(props: {
  enabled: boolean
  showNew?: boolean
  disabled: boolean
  overflow?: boolean
  prompt: string
  onPrompt: (value: string) => void
  onToggle: (enabled: boolean) => void
}) {
  const [position, setPosition] = createSignal<{ left: number; bottom: number; arrow: number }>()
  let info!: HTMLSpanElement
  let timer: ReturnType<typeof setTimeout> | undefined

  function show() {
    clearTimeout(timer)
    if (props.disabled || !props.enabled) return
    const rect = info.getBoundingClientRect()
    const left = Math.max(8, Math.min(props.overflow ? rect.left : rect.right - 270, window.innerWidth - 278))
    setPosition({
      left,
      bottom: window.innerHeight - rect.top + 8,
      arrow: Math.max(12, Math.min(rect.left + rect.width / 2 - left - 5, 246)),
    })
  }

  function close() {
    clearTimeout(timer)
    setPosition(undefined)
  }

  function hide() {
    clearTimeout(timer)
    timer = setTimeout(close, 150)
  }

  createEffect(() => {
    if (!position()) return
    if (!props.enabled || props.disabled) return close()
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".studio-composer-audio-popover, .studio-composer-audio-info")
      )
        return
      close()
    }
    document.addEventListener("pointerdown", outside, true)
    window.addEventListener("resize", show)
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside, true)
      window.removeEventListener("resize", show)
    })
  })
  onCleanup(() => clearTimeout(timer))

  function toggle() {
    const enabled = !props.enabled
    tracker.interaction({ module: "studio", name: "video-audio-toggle", extend: JSON.stringify({ enabled }) })
    props.onToggle(enabled)
  }

  const insertAudioPreset = (text: string) => {
    tracker.interaction({ module: "studio", name: "video-audio-preset-insert" })
    const current = props.prompt.trim()
    props.onPrompt(current ? `${current.replace(/[，。,.]$/, "")}，${text}。` : `${text}。`)
  }

  const popover = () => (
    <Show when={position()}>
      {(point) => (
        <div
          class="studio-composer-audio-popover"
          role="dialog"
          aria-label="生成音频说明"
          style={{ left: `${point().left}px`, bottom: `${point().bottom}px` }}
          onMouseEnter={show}
          onMouseLeave={hide}
        >
          <div class="studio-composer-audio-popover-arrow" aria-hidden="true" style={{ left: `${point().arrow}px` }} />
          <div class="studio-composer-audio-hint-row">
            <img class="studio-composer-audio-popover-icon" src={audioSpeakerPng} alt="" />
            <span class="studio-composer-audio-popover-text">
              音频已开启：把想要的声音直接写进描述里，会和画面同步生成
            </span>
          </div>
          <div class="studio-composer-audio-hint-chips">
            <For each={STUDIO_AUDIO_PRESETS}>
              {(preset) => (
                <button type="button" class="studio-composer-audio-chip" onClick={() => insertAudioPreset(preset.text)}>
                  <span class="studio-composer-audio-chip-tag">{preset.tag}</span>
                  <span>{preset.label}</span>
                </button>
              )}
            </For>
          </div>
        </div>
      )}
    </Show>
  )

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-label="音频生成"
        aria-checked={props.enabled ? "true" : "false"}
        class="studio-composer-audio-toggle"
        classList={{ active: props.enabled }}
        disabled={props.disabled}
        onClick={toggle}
      >
        <Show when={props.overflow}>
          <img src="/studio/IconAudio.svg" alt="" class="studio-composer-toolbar-more-item-icon" />
        </Show>
        <span class="studio-composer-audio-label">音频生成</span>
        <span class="studio-composer-audio-track">
          <span class="studio-composer-audio-knob" />
        </span>
        <Show when={props.showNew && !props.enabled}>
          <img class="studio-composer-audio-badge" src={audioNewPng} alt="NEW" />
        </Show>
        <Show when={props.enabled}>
          <span
            ref={info!}
            class="studio-composer-audio-info"
            classList={{ active: !!position() }}
            aria-label="生成音频说明"
            title="生成音频说明"
            onMouseEnter={show}
            onMouseLeave={hide}
            onClick={(event) => event.stopPropagation()}
          >
            <img src={questionmarkCirclePng} alt="" width="14" height="14" />
          </span>
        </Show>
      </button>
      <Show when={props.overflow} fallback={popover()}>
        <Portal>{popover()}</Portal>
      </Show>
    </>
  )
}
