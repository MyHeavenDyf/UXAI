import { useMutation } from "@tanstack/solid-query"
import { createStore } from "solid-js/store"
import type { QuestionRequest, QuestionAnswer } from "@opencode-ai/sdk/v2"
import { showToast } from "@opencode-ai/ui/toast"
import { QuestionDockView } from "../../insight/components/question-dock"
import { useSDK } from "@/context/sdk"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"

/** Design 的 question 工具复用 insight 展示层，保持所有样式及滚动行为一致。 */
export function MakeQuestionDock(props: {
  request: QuestionRequest
  currentSessionID?: string
  onSubmitted?: () => void
}) {
  const sdk = useSDK()
  const language = useLanguage()
  const sync = useSync()
  const [state, setState] = createStore({ sending: false })

  const source = () => {
    if (!props.currentSessionID || props.request.sessionID === props.currentSessionID) return undefined
    const session = sync.session.get(props.request.sessionID)
    const label = session?.title ?? props.request.sessionID
    return `${language.t("native.subtask.source", { source: label })} · ${language.t("native.subtask.waiting")}`
  }

  const response = useMutation(() => ({
    mutationFn: async (answers: QuestionAnswer[] | undefined) => {
      if (answers === undefined) {
        await sdk.client.question.reject({ requestID: props.request.id })
        return
      }
      await sdk.client.question.reply({ requestID: props.request.id, answers })
    },
    onSuccess: () => {
      props.onSubmitted?.()
    },
    onError: (err) => {
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    },
    onSettled: () => setState("sending", false),
  }))

  const respond = (answers: QuestionAnswer[] | undefined) => {
    if (state.sending) return
    setState("sending", true)
    response.mutate(answers)
  }

  return (
    <QuestionDockView
      questions={props.request.questions}
      cacheKey={props.request.id}
      busy={state.sending}
      source={source()}
      labels={{
        dismiss: language.t("ui.common.dismiss"),
        back: language.t("ui.common.back"),
        next: language.t("ui.common.next"),
        submit: language.t("ui.common.submit"),
        typeOwnAnswer: language.t("ui.messagePart.option.typeOwnAnswer"),
        customPlaceholder: language.t("ui.question.custom.placeholder"),
        singleHint: language.t("ui.question.singleHint"),
        multiHint: language.t("ui.question.multiHint"),
        questions: language.t("ui.tool.questions"),
        progress: (current, total) => language.t("session.question.progress", { current, total }),
      }}
      onReply={respond}
      onReject={() => respond(undefined)}
    />
  )
}
