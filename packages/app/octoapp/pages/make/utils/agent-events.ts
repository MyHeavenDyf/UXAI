import type { MentionAttrs } from '../components/prosemirror-editor/schema'

export const SEND_TEXT_EVENT = 'octo:send-text'

/** 问 Octo 的元素上下文（画布直接编辑 §M8） */
export type AskElementRef = {
  name: string
  selector: string
  dataOdId: string
  filePath?: string
}

export interface SendTextEventDetail {
  text: string
  source?: string
  mentions?: MentionAttrs[]
  /** 针对选中元素（source='ask-octo'/'comment-octo'）；页面侧拼 prompt 上下文 */
  elementRef?: AskElementRef
  ack?: (result: { ok: boolean; message?: string }) => void
}

export function sendTextToAgent(
  text: string,
  opts?: { source?: string; timeoutMs?: number; mentions?: MentionAttrs[]; elementRef?: AskElementRef }
): Promise<{ ok: boolean; message?: string }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (r: { ok: boolean; message?: string }) => {
      if (settled) return
      settled = true
      resolve(r)
    }
    const timeout = opts?.timeoutMs ?? 30000
    const timer = window.setTimeout(
      () => finish({ ok: false, message: 'timeout' }),
      timeout
    )
    const detail: SendTextEventDetail = {
      text,
      source: opts?.source,
      mentions: opts?.mentions,
      elementRef: opts?.elementRef,
      ack: (r) => {
        window.clearTimeout(timer)
        finish(r)
      },
    }
    window.dispatchEvent(new CustomEvent(SEND_TEXT_EVENT, { detail }))
  })
}

export const APPEND_TO_COMPOSER_EVENT = 'octo:append-to-composer'

export interface AppendToComposerEventDetail {
  prefix: string
  docJSON?: any
}

export function appendToMainComposer(prefix: string, docJSON?: any): void {
  window.dispatchEvent(new CustomEvent(APPEND_TO_COMPOSER_EVENT, { detail: { prefix, docJSON } }))
}

export const SUBMIT_COMPOSER_EVENT = 'octo:submit-composer'

export function submitMainComposer(): void {
  window.dispatchEvent(new CustomEvent(SUBMIT_COMPOSER_EVENT))
}
