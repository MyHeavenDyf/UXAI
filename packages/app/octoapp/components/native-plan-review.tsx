import { createMemo, createSignal, Show, type Component } from "solid-js"
import type { QuestionAnswer, QuestionInfo } from "@opencode-ai/sdk/v2"
import { Button } from "@opencode-ai/ui/button"
import { DockPrompt } from "@opencode-ai/ui/dock-prompt"
import { Markdown } from "@opencode-ai/ui/markdown"
import { useLanguage } from "@/context/language"

/**
 * M16-T1: the live plan-review decision card.
 *
 * A pending question whose `intent.kind === "plan-review"` (S-M16-1) renders
 * here instead of the generic question form: the plan body comes from the
 * question `detail`, approving answers with the intent's approve label, and a
 * custom answer is user feedback — DSH turns it into PLAN_REVISION_REQUESTED
 * and hands it back to the model. Dismissing keeps planning without feedback.
 *
 * The component is presentation-only: the embedding dock owns the reply and
 * reject calls, so both the session and the insight docks reuse it unchanged.
 */

/** Whether one question is a DSH plan review. */
export const isPlanReviewQuestion = (
  question: { intent?: { kind?: string } } | undefined,
): question is QuestionInfo => question?.intent?.kind === "plan-review"

export const NativePlanReview: Component<{
  question: QuestionInfo
  busy: boolean
  onAnswer: (answers: QuestionAnswer[]) => void | Promise<void>
  onDismiss: () => void | Promise<void>
}> = (props) => {
  const language = useLanguage()
  const [feedback, setFeedback] = createSignal("")

  const plan = createMemo(() => props.question.detail)
  const approveLabel = createMemo(() => props.question.intent?.approve ?? "Approve")

  const answerOnce = async (value: string) => {
    const trimmed = value.trim()
    // The draft is cleared only after the answer resolves: a failed reply
    // (mutation/network error) must not silently discard the user's feedback.
    await props.onAnswer([trimmed.length > 0 ? [trimmed] : []])
    setFeedback("")
  }

  return (
    <div data-native-plan-review>
      <DockPrompt
        kind="question"
        header={<span data-slot="question-title">{language.t("plan.review.live.title")}</span>}
        footer={
          <>
            <Button variant="ghost" size="large" disabled={props.busy} onClick={() => void props.onDismiss()}>
              {language.t("plan.review.live.dismiss")}
            </Button>
            <div data-slot="question-footer-actions">
              <Button
                variant="primary"
                size="large"
                disabled={props.busy}
                onClick={() => void answerOnce(approveLabel())}
                aria-keyshortcuts="Meta+Enter Control+Enter"
              >
                {language.t("plan.review.live.approve")}
              </Button>
            </div>
          </>
        }
      >
        <div data-slot="question-text">{props.question.question}</div>
        <div data-slot="question-hint">{language.t("plan.review.live.hint")}</div>
        <div data-native-plan-review-plan>
          <Show when={plan()} fallback={<div data-slot="question-hint">{language.t("plan.review.live.missing")}</div>}>
            <Markdown text={plan()!} />
          </Show>
        </div>
        <style>{`
          [data-native-plan-review-plan] {
            /* R3 缺陷①:计划正文无高度约束——长计划(实测 2859px)把反馈输入框与
             * 按钮(含 footer 的批准/稍后)推出视口,物理不可点击。限制为视口内
             * 滚动区,反馈控件与 footer 始终可达。 */
            max-height: 40vh;
            overflow-y: auto;
          }
        `}</style>
        <div data-native-plan-review-feedback>
          <textarea
            data-native-plan-review-input
            value={feedback()}
            disabled={props.busy}
            placeholder={language.t("plan.review.live.feedback.placeholder")}
            rows={2}
            onInput={(event) => setFeedback(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && feedback().trim().length > 0) {
                event.preventDefault()
                void answerOnce(feedback())
              }
            }}
          />
          <Button
            variant="secondary"
            size="large"
            disabled={props.busy || feedback().trim().length === 0}
            onClick={() => void answerOnce(feedback())}
          >
            {language.t("plan.review.live.feedback.send")}
          </Button>
        </div>
      </DockPrompt>
    </div>
  )
}
