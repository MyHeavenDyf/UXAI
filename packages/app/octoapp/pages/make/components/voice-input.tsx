import { createEffect, createSignal, Index, onCleanup, onMount, Show } from "solid-js"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { TooltipKeybind } from "@opencode-ai/ui/tooltip"
import { showOctoToast } from "./octo-toast"
import { getSpeechRecognitionCtor } from "@/utils/runtime-adapters"
import { useLanguage } from "@/context/language"
import { getDesktopApi } from "../lib/electron-api"
import "./voice-input.css"

export type VoiceTarget = {
  insertText: (text: string) => void
  focus?: () => void
}
export type VoiceInput = {
  recording: () => boolean
  busy: () => boolean
  partial: () => string
  bars: () => number[]
  waveRef: (el: HTMLDivElement) => void
  toggle: () => Promise<void>
  stop: (opts?: { flush?: boolean }) => void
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
    description: "麦克风权限未开启，请开启麦克风权限后重试",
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

const ensureMicPermission = async (armReask: () => Promise<undefined>) => {
  const api = getDesktopApi()
  if (api?.askMicAccess) {
    if (await api.getMicAccess?.()) return true
    // macOS:用户直接关掉系统授权弹框时,askMicAccess 底层请求可能永不 settle,直接 await 会把
    // toggling 永久卡死 —— 之后点击麦克风静默无反应,只能重启或刷新页面。这里改为与
    // 「等待期间再次点击」竞速:再次点击时重新发起授权请求,系统对未决状态会重新弹框;
    // 只有明确拒绝才提示去系统设置开启权限。
    for (;;) {
      const outcome = await Promise.race([api.askMicAccess(), armReask()])
      if (outcome === undefined) continue
      if (outcome) return true
      showMicPermissionToast()
      return false
    }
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
  let startGen = 0
  let toggling = false
  let micReaskResolve: (() => void) | undefined
  // 正常停止后的迟到转写接收截止时间戳:ASR 有数秒在途延迟,end=1 后服务端会补发最终句,
  // 窗口内继续插入;closed 事件或新会话开始时提前结束
  let flushUntil = 0

  const startVoiceWave = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    // 麦克风流所有权已取得:初始化失败(如 AudioContext 不可用)必须立即释放,避免泄漏
    let ctx: AudioContext | undefined
    try {
      ctx = new AudioContext()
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
        void ctx?.close()
        stream.getTracks().forEach((track) => track.stop())
        waveStop = undefined
      }
    } catch (err) {
      cancelAnimationFrame(waveRaf)
      stream.getTracks().forEach((track) => track.stop())
      void ctx?.close()
      throw err
    }
  }

  const startDesktopVoice = async (token: number) => {
    const api = getDesktopApi()
    if (!api?.feedAsrChunk) return false
    recognition?.stop()
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const disposeStream = () => stream.getTracks().forEach((track) => track.stop())
    if (token !== startGen) {
      disposeStream()
      return false
    }
    // 启动期任何失败路径(含 startAsr 抛异常、AudioContext 不可用)都必须释放麦克风流;
    // 只有完整启动成功后才把流的所有权移交给长期运行的 cleanup
    let ctx: AudioContext | undefined
    let asrStarted = false
    try {
      const started = await api.startAsr?.()
      if (token !== startGen) {
        disposeStream()
        if (started?.ok) void api.finishAsr?.()
        return false
      }
      if (started && !started.ok) {
        disposeStream()
        showOctoToast({ title: "语音输入不可用", description: started.error ?? "语音识别服务未配置", variant: "error", placement: "top-center" })
        return false
      }
      asrStarted = true
      committedSn = 0
      const feedAsrChunk = api.feedAsrChunk
      const finishAsr = api.finishAsr
      ctx = new AudioContext({ sampleRate: 16000 })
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
        void ctx?.close()
        stream.getTracks().forEach((track) => track.stop())
        const tail = pending.byteLength > 0 ? new Uint8Array(pending.buffer, pending.byteOffset, pending.byteLength) : new Uint8Array(0)
        void finishAsr?.(tail.buffer)
      }
      waveStop = cleanup
      recognition = { stop: cleanup, abort: cleanup }
      return true
    } catch (err) {
      cancelAnimationFrame(waveRaf)
      disposeStream()
      void ctx?.close()
      // ASR 会话已建立但本地音频链路初始化失败(AudioContext/音频节点):必须 best-effort 结束
      // 服务端会话,否则主进程全局 session 持续占用 WebSocket,下次启动还会复用失败会话
      if (asrStarted) void api.finishAsr?.()
      throw err
    }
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
    const token = startGen
    try {
      if (getDesktopApi()?.feedAsrChunk) {
        const started = await startDesktopVoice(token).catch(() => {
          showOctoToast({ title: "语音输入失败", description: "无法访问麦克风，请检查设备与权限", variant: "error", placement: "top-center" })
          return false
        })
        if (token !== startGen) return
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
        resetVoiceWave()
        setRecording(false)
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

  const busy = () => recording() || starting || toggling

  const stop = (opts?: { flush?: boolean }) => {
    startGen++
    stopping = true
    // flush=正常停止(点停止按钮/Esc):保留时间窗接收服务端延迟补发的最终句;
    // 硬停止(切会话/实例互斥/确认提交)一律丢弃在途转写
    flushUntil = opts?.flush ? Date.now() + 8000 : 0
    recognition?.stop()
    resetVoiceWave()
    setRecording(false)
    setPartial("")
  }

  const toggle = async () => {
    if (recording()) {
      stop({ flush: true })
      return
    }
    if (opts.disabled?.()) return
    if (toggling) {
      // 正在等系统授权弹框时再次点击:重新发起授权(弹框可能已被用户关掉,原请求永不返回)
      micReaskResolve?.()
      return
    }
    toggling = true
    try {
      // 全局互斥:硬停止其他所有实例(含其 flush 窗口)——否则新会话的转写事件会被
      // 旧实例仍在生效的 flush 窗口重复消费,插进错误的编辑器
      for (const input of liveInputs) {
        if (input !== impl) input.stop()
      }
      const token = startGen
      if (!(await ensureMicPermission(() => new Promise<undefined>((resolve) => { micReaskResolve = () => resolve(undefined) })))) return
      if (token !== startGen) return
      if (recording() || starting) return
      stopping = false
      restartCount = 0
      committedSn = 0
      flushUntil = 0
      setPartial("")
      opts.getTarget()?.focus?.()
      if (!getDesktopApi()?.feedAsrChunk) {
        if (!getSpeechRecognitionCtor<VoiceRecognition>(window)) {
          showOctoToast({ title: "语音输入不可用", description: "当前浏览器不支持语音识别，请使用 Chrome 或 Edge", variant: "error", placement: "top-center" })
          return
        }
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
        if (token !== startGen) {
          resetVoiceWave()
          return
        }
      }
      await startVoiceRecognition()
    } finally {
      micReaskResolve = undefined
      toggling = false
    }
  }

  const impl: VoiceInput & { visible?: () => boolean } = { recording, busy, partial, bars, waveRef, toggle, stop, visible: opts.visible }
  liveInputs.push(impl)
  bindKeybind()

  onCleanup(() => {
    const index = liveInputs.indexOf(impl)
    if (index >= 0) liveInputs.splice(index, 1)
    unbindKeybindIfEmpty()
    startGen++
    stopping = true
    recognition?.abort()
    recognition = undefined
    waveStop?.()
  })

  onMount(() => {
    const unsubscribe = getDesktopApi()?.onAsrResult?.((event) => {
      if (event.type === "transcript") {
        const text = event.text?.trim()
        if (!text) return
        const sn = event.sn ?? 0
        if (event.sentenceType === 0) {
          if (!recording()) return
          setPartial(text)
          return
        }
        // 最终句:录音中提交;正常停止后的 flush 窗口内也提交(ASR 在途延迟数秒,
        // 立即点停止时服务端仍会补发已发送音频的最终转写,不能丢弃)
        if (!recording() && Date.now() > flushUntil) return
        if (sn <= committedSn) return
        committedSn = sn
        setPartial("")
        opts.getTarget()?.insertText(text)
        return
      }
      if (event.type === "error") {
        setPartial("")
        flushUntil = 0
        if (!recording()) return
        stopping = true
        recognition?.stop()
        recognition = undefined
        setRecording(false)
        showOctoToast({ title: "语音输入失败", description: event.message ?? "语音识别服务异常", variant: "error", placement: "top-center" })
        return
      }
      setPartial("")
      // 会话结束:服务端已补发完所有在途转写,结束 flush 窗口
      flushUntil = 0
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

  return { recording, busy, partial, bars, waveRef, toggle, stop }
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

export function VoiceInputButton(props: { input: VoiceInput; disabled?: boolean }) {
  const language = useLanguage()

  return (
    <>
      <TooltipKeybind placement="top" title={props.input.recording() ? language.t("voice.stopDictation") : language.t("voice.dictation")} keybind={props.input.recording() ? "Esc" : "Ctrl+Shift+D"} arrow contentClass="make-voice-tooltip">
        <IconButton
          data-action="prompt-voice"
          icon={props.input.recording() ? "stop-rounded" : "mic"}
          iconSize="normal"
          variant="ghost"
          class={`size-8 rounded-full ${props.input.recording() ? "bg-[rgba(10,89,247,0.08)] [&_[data-slot]]:text-[#0a59f7]" : "hover:bg-[#2c2e34]/5 [&_[data-slot]]:text-[rgba(0,0,0,0.9)]"}`}
          data-recording={props.input.recording() ? "true" : undefined}
          onClick={() => void props.input.toggle()}
          disabled={!props.input.recording() && props.disabled}
          aria-label={props.input.recording() ? language.t("voice.stopDictation") : language.t("voice.dictation")}
        />
      </TooltipKeybind>
    </>
  )
}
