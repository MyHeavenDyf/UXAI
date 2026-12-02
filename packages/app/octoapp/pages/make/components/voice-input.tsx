import { createEffect, createSignal, Index, onCleanup, onMount, Show } from "solid-js"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { TooltipKeybind } from "@opencode-ai/ui/tooltip"
import { showOctoToast } from "./octo-toast"
import { getSpeechRecognitionCtor } from "@/utils/runtime-adapters"
import { getDesktopApi } from "../lib/electron-api"
import "./voice-input.css"

export type VoiceTarget = {
  insertText: (text: string) => void
  focus?: () => void
}
export type VoiceInput = {
  recording: () => boolean
  partial: () => string
  bars: () => number[]
  waveRef: (el: HTMLDivElement) => void
  toggle: () => Promise<void>
  stop: () => void
}

const liveInputs: (VoiceInput & { visible?: () => boolean })[] = []

const recordingInput = () => liveInputs.find((input) => input.recording())

const handleVoiceKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) return
  if (event.key === "Escape") {
    const active = recordingInput()
    if (active) void active.toggle()
    return
  }
  if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== "d") return
  event.preventDefault()
  for (let i = liveInputs.length - 1; i >= 0; i--) {
    if (liveInputs[i].visible?.() === false) continue
    void liveInputs[i].toggle()
    return
  }
}

let keybindBound = false
const bindKeybind = () => {
  if (keybindBound) return
  keybindBound = true
  window.addEventListener("keydown", handleVoiceKeydown)
}
const unbindKeybindIfEmpty = () => {
  if (liveInputs.length > 0 || !keybindBound) return
  keybindBound = false
  window.removeEventListener("keydown", handleVoiceKeydown)
}

;(import.meta as unknown as { hot?: { dispose: (cb: () => void) => void } }).hot?.dispose(() => {
  window.removeEventListener("keydown", handleVoiceKeydown)
})

type VoiceRecognitionResult = ArrayLike<{ transcript: string }> & { isFinal: boolean }
type VoiceRecognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { results: ArrayLike<VoiceRecognitionResult>; resultIndex: number }) => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
const voiceErrors: Record<string, string> = {
  "audio-capture": "未检测到麦克风设备，请检查系统麦克风设置",
  network: "语音识别服务连接失败，请检查网络连接后重试",
}
const micSettingsUrl = () =>
  navigator.userAgent.includes("Mac")
    ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
    : navigator.userAgent.includes("Win")
      ? "ms-settings:privacy-microphone"
      : undefined
const showMicPermissionToast = () => {
  const url = micSettingsUrl()
  showOctoToast({
    title: "语音输入失败",
    description: "麦克风权限被拒绝，请开启麦克风权限后重试",
    variant: "error",
    duration: 8000,
    placement: "top-center",
    action: url
      ? {
          label: "打开麦克风设置",
          onClick: () => {
            const api = getDesktopApi()
            if (api?.openLink) api.openLink(url)
            else window.location.href = url
          },
        }
      : undefined,
  })
}

const ensureMicPermission = async () => {
  const api = getDesktopApi()
  if (api?.askMicAccess) {
    if (await api.getMicAccess?.()) return true
    if (await api.askMicAccess()) return true
    showMicPermissionToast()
    return false
  }
  const permission = await navigator.permissions?.query({ name: "microphone" }).catch(() => undefined)
  if (permission?.state === "denied") {
    showMicPermissionToast()
    return false
  }
  return true
}

const VOICE_WAVE_BARS = 28

export function createVoiceInput(opts: {
  getTarget: () => VoiceTarget | undefined
  disabled?: () => boolean
  visible?: () => boolean
}): VoiceInput {
  const [recording, setRecording] = createSignal(false)
  const [partial, setPartial] = createSignal("")
  const [bars, setBars] = createSignal(Array.from({ length: VOICE_WAVE_BARS }, () => 0))
  let recognition: { stop: () => void; abort: () => void } | undefined
  let waveStop: (() => void) | undefined
  let waveRaf = 0
  let stopping = false
  let committedSn = 0
  let restartCount = 0
  let starting = false

  const startVoiceWave = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const ctx = new AudioContext()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    let lastWaveShift = 0
    const loop = (now: number) => {
      analyser.getByteTimeDomainData(samples)
      const rms = Math.sqrt(samples.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / samples.length)
      const level = Math.min(1, rms * 5)
      if (now - lastWaveShift >= 150) {
        lastWaveShift = now
        setBars((prev) => [...prev.slice(1), level])
      }
      waveRaf = requestAnimationFrame(loop)
    }
    waveRaf = requestAnimationFrame(loop)
    let stopped = false
    waveStop = () => {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(waveRaf)
      analyser.disconnect()
      source.disconnect()
      void ctx.close()
      stream.getTracks().forEach((track) => track.stop())
      waveStop = undefined
    }
  }

  const startDesktopVoice = async () => {
    const api = getDesktopApi()
    if (!api?.feedAsrChunk) return false
    recognition?.stop()
    const started = await api.startAsr?.()
    if (started && !started.ok) {
      showOctoToast({ title: "语音输入不可用", description: started.error ?? "语音识别服务未配置", variant: "error", placement: "top-center" })
      return false
    }
    committedSn = 0
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const feedAsrChunk = api.feedAsrChunk
    const finishAsr = api.finishAsr
    const ctx = new AudioContext({ sampleRate: 16000 })
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    let lastWaveShift = 0
    const waveLoop = (now: number) => {
      analyser.getByteTimeDomainData(samples)
      const rms = Math.sqrt(samples.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / samples.length)
      const level = Math.min(1, rms * 5)
      if (now - lastWaveShift >= 150) {
        lastWaveShift = now
        setBars((prev) => [...prev.slice(1), level])
      }
      waveRaf = requestAnimationFrame(waveLoop)
    }
    waveRaf = requestAnimationFrame(waveLoop)
    const processor = ctx.createScriptProcessor(2048, 1, 1)
    const sink = ctx.createGain()
    sink.gain.value = 0
    let pending = new Int16Array(0)
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0)
      const chunk = new Int16Array(input.length)
      for (let i = 0; i < input.length; i++) {
        const sample = Math.max(-1, Math.min(1, input[i]))
        chunk[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
      }
      const merged = new Int16Array(pending.length + chunk.length)
      merged.set(pending)
      merged.set(chunk, pending.length)
      const frameCount = Math.floor(merged.length / 1600)
      for (let i = 0; i < frameCount; i++) void feedAsrChunk(merged.subarray(i * 1600, (i + 1) * 1600).slice().buffer)
      pending = merged.subarray(frameCount * 1600)
    }
    source.connect(processor)
    processor.connect(sink)
    sink.connect(ctx.destination)
    let stopped = false
    const cleanup = () => {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(waveRaf)
      analyser.disconnect()
      processor.disconnect()
      source.disconnect()
      sink.disconnect()
      void ctx.close()
      stream.getTracks().forEach((track) => track.stop())
      const tail = pending.byteLength > 0 ? new Uint8Array(pending.buffer, pending.byteOffset, pending.byteLength) : new Uint8Array(0)
      void finishAsr?.(tail.buffer)
    }
    waveStop = cleanup
    recognition = { stop: cleanup, abort: cleanup }
    return true
  }

  const waveRef = (el: HTMLDivElement) => {
    const apply = () => {
      if (el.clientWidth <= 0) return
      setBars(Array.from({ length: Math.min(48, Math.max(12, Math.floor((el.clientWidth + 3) / 6))) }, () => 0))
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  }

  const resetVoiceWave = () => {
    waveStop?.()
    setBars((prev) => prev.map(() => 0))
  }

  createEffect(() => {
    if (!recording()) resetVoiceWave()
  })

  const startVoiceRecognition = async () => {
    if (starting) return
    starting = true
    try {
      if (getDesktopApi()?.feedAsrChunk) {
        const started = await startDesktopVoice().catch(() => {
          showOctoToast({ title: "语音输入失败", description: "无法访问麦克风，请检查设备与权限", variant: "error", placement: "top-center" })
          return false
        })
        if (started) {
          setRecording(true)
          return
        }
        if (recording()) {
          stopping = true
          resetVoiceWave()
          setRecording(false)
        }
        return
      }
      const ctor = getSpeechRecognitionCtor<VoiceRecognition>(window)
      if (!ctor) {
        stopping = true
        if (recording()) {
          resetVoiceWave()
          setRecording(false)
        }
        showOctoToast({ title: "语音输入不可用", description: "当前浏览器不支持语音识别，请使用 Chrome 或 Edge", variant: "error", placement: "top-center" })
        return
      }
    const recog = new ctor()
    recog.lang = "zh-CN"
    recog.continuous = true
    recog.interimResults = false
    recog.onresult = (event) => {
      const text = Array.from(event.results)
        .slice(event.resultIndex)
        .filter((result) => result.isFinal)
        .map((result) => result[0].transcript)
        .join("")
      if (text) opts.getTarget()?.insertText(text)
    }
    recog.onend = () => {
      if (stopping || !recording()) {
        setRecording(false)
        stopping = false
        recognition = undefined
        return
      }
      void startVoiceRecognition()
    }
    recog.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return
      stopping = true
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        showMicPermissionToast()
        return
      }
      showOctoToast({ title: "语音输入失败", description: voiceErrors[event.error] ?? "请重试", variant: "error", placement: "top-center" })
    }
    recog.start()
    recognition = recog
    setRecording(true)
    } finally {
      starting = false
    }
  }

  const stop = () => {
    stopping = true
    recognition?.stop()
    resetVoiceWave()
    setRecording(false)
    setPartial("")
  }

  const toggle = async () => {
    if (recording()) {
      stop()
      return
    }
    if (opts.disabled?.()) return
    for (const input of liveInputs) {
      if (input !== impl && input.recording()) input.stop()
    }
    if (!(await ensureMicPermission())) return
    if (recording() || starting) return
    stopping = false
    restartCount = 0
    committedSn = 0
    setPartial("")
    opts.getTarget()?.focus?.()
    if (!getDesktopApi()?.feedAsrChunk) {
      const waveReady = await startVoiceWave()
        .then(() => true)
        .catch((err: { name?: string }) => {
          if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
            showMicPermissionToast()
            return false
          }
          showOctoToast({ title: "语音输入失败", description: "无法访问麦克风，请检查设备与权限", variant: "error", placement: "top-center" })
          return false
        })
      if (!waveReady) return
    }
    await startVoiceRecognition()
  }

  const impl: VoiceInput & { visible?: () => boolean } = { recording, partial, bars, waveRef, toggle, stop, visible: opts.visible }
  liveInputs.push(impl)
  bindKeybind()

  onCleanup(() => {
    const index = liveInputs.indexOf(impl)
    if (index >= 0) liveInputs.splice(index, 1)
    unbindKeybindIfEmpty()
    stopping = true
    recognition?.abort()
    recognition = undefined
    waveStop?.()
  })

  onMount(() => {
    const unsubscribe = getDesktopApi()?.onAsrResult?.((event) => {
      if (event.type === "transcript") {
        if (!recording()) return
        const text = event.text?.trim()
        if (!text) return
        const sn = event.sn ?? 0
        if (event.sentenceType === 0) {
          setPartial(text)
          return
        }
        if (sn <= committedSn) return
        committedSn = sn
        setPartial("")
        opts.getTarget()?.insertText(text)
        return
      }
      if (event.type === "error") {
        setPartial("")
        if (!recording()) return
        stopping = true
        recognition?.stop()
        recognition = undefined
        setRecording(false)
        showOctoToast({ title: "语音输入失败", description: event.message ?? "语音识别服务异常", variant: "error", placement: "top-center" })
        return
      }
      setPartial("")
      if (stopping || !recording()) {
        setRecording(false)
        stopping = false
        recognition = undefined
        return
      }
      if (restartCount >= 3) {
        restartCount = 0
        stopping = true
        recognition = undefined
        setRecording(false)
        showOctoToast({ title: "语音输入失败", description: "语音服务连接中断，请重试", variant: "error", placement: "top-center" })
        return
      }
      restartCount += 1
      const delay = 1000 * 2 ** (restartCount - 1)
      setTimeout(() => {
        if (recording() && !stopping) void startVoiceRecognition()
      }, delay)
    })
    if (unsubscribe) onCleanup(unsubscribe)
  })

  return { recording, partial, bars, waveRef, toggle, stop }
}

export function VoiceWave(props: { input: VoiceInput; class?: string }) {
  return (
    <Show when={props.input.recording()}>
      <div
        ref={props.input.waveRef}
        class={props.class ?? "h-8 flex-1 flex items-center justify-between mr-[20px] min-w-0"}
        data-action="voice-wave"
      >
        <Index each={props.input.bars()}>
          {(level) => (
            <span
              class="w-[3px] flex-shrink-0 rounded-full bg-[rgba(0,0,0,0.2)]"
              style={{ height: `${level() > 0 ? Math.max(6, Math.round(6 + level() * 18)) : 2}px` }}
            />
          )}
        </Index>
      </div>
    </Show>
  )
}

export function VoiceInputButton(props: { input: VoiceInput; disabled?: boolean; interimPlacement?: "top" | "bottom" | "none" }) {
  return (
    <>
      <Show when={props.input.recording() && props.interimPlacement !== "none"}>
        <div class={props.interimPlacement === "bottom" ? "make-voice-interim make-voice-interim--below" : "make-voice-interim"}>
          <span class="make-voice-wave" aria-hidden="true"><i /><i /><i /><i /></span>
          <Show when={props.input.partial()}>
            <span class="make-voice-interim-text">{props.input.partial()}</span>
          </Show>
        </div>
      </Show>
      <TooltipKeybind placement="top" title={props.input.recording() ? "停止听写" : "听写"} keybind={props.input.recording() ? "Esc" : "Ctrl+Shift+D"} arrow contentClass="make-voice-tooltip">
        <IconButton
          data-action="prompt-voice"
          icon={props.input.recording() ? "stop-rounded" : "mic"}
          iconSize="normal"
          variant="ghost"
          class={`size-8 rounded-full ${props.input.recording() ? "bg-[rgba(10,89,247,0.08)] [&_[data-slot]]:text-[#0a59f7]" : "hover:bg-[#2c2e34]/5 [&_[data-slot]]:text-[rgba(0,0,0,0.9)]"}`}
          data-recording={props.input.recording() ? "true" : undefined}
          onClick={() => void props.input.toggle()}
          disabled={!props.input.recording() && props.disabled}
          aria-label={props.input.recording() ? "停止听写" : "听写"}
        />
      </TooltipKeybind>
    </>
  )
}
