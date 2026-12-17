import { createSignal } from "solid-js"

// SPEC-DES-013:评估按钮(action-bar)与 make 页之间的通道。
// 按钮只派发事件,由 make 页拍快照、建 critic 子会话、执行命令;make 页回写「本对话是否有评审进行中」。

export const CRITIC_REVIEW_EVENT = "octo:critic-review"

export type CriticReviewEventDetail = { filePath: string }

export function requestCriticReview(filePath: string) {
  window.dispatchEvent(new CustomEvent<CriticReviewEventDetail>(CRITIC_REVIEW_EVENT, { detail: { filePath } }))
}

/** 当前对话有评审进行中:评估按钮不可点(同一个对话一次只评一个页面) */
const [criticReviewBusy, setCriticReviewBusy] = createSignal(false)
export { criticReviewBusy, setCriticReviewBusy }
