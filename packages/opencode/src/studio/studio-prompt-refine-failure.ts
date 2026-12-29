type FailureReason =
  | "no_eligible_model"
  | "model_request_failed"
  | "stream_incomplete"
  | "invalid_output"
  | "meaningless_prompt"
  | "output_limit_exceeded"

export class PromptRefineFailure extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason)
  }
}

export function refineFailureDetails(error: unknown, stage: string, timedOut: boolean) {
  if (timedOut) return { stage, reason: "timeout" }
  if (error instanceof PromptRefineFailure) {
    const reason = error.reason
    if (reason === "invalid_output" || reason === "meaningless_prompt") return { stage: "parse", reason }
    if (reason === "stream_incomplete" || reason === "output_limit_exceeded") return { stage: "stream", reason }
    return { stage, reason }
  }
  return { stage, reason: stage === "request" ? "model_request_failed" : stage + "_failed" }
}
