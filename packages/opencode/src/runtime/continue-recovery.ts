/**
 * Recovery prompt for a DSH session continued by the product.
 *
 * DSH has no native "continue this interrupted turn" operation: the only way to
 * resume is to enqueue a normal prompt. The prompt therefore carries a private
 * marker so the projection can render it as the synthetic recovery turn the
 * rest of the product already knows how to merge into the previous user turn
 * (`visible-message.ts` `isHiddenCompactionTurn`). The marker stays in the
 * model-visible text on purpose; it is only an HTML-style comment at the top.
 */
export const CONTINUE_RECOVERY_MARKER = "<!-- octo:continue-recovery -->"

/**
 * Metadata key mirrors `MessageV2.RECOVERY_ROOT_USER_MESSAGE_ID`; kept here as
 * a literal so this module has no runtime dependency on the session layer.
 */
export const CONTINUE_RECOVERY_ROOT_KEY = "recovery_root_user_message_id"

function errorText(error: unknown) {
  if (!error || typeof error !== "object") return undefined
  const data = (error as { data?: unknown }).data
  if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
    return (data as { message: string }).message
  }
  return undefined
}

export function continueRecoveryPrompt(error?: unknown) {
  const reason = errorText(error)
  const lines = [
    CONTINUE_RECOVERY_MARKER,
    reason === undefined ? "上一轮生成中断了。" : `上一轮生成因以下错误中断：\n${reason}`,
    "",
    "请从中断处直接继续完成用户的原始任务，无需分析或复述中断原因。",
    "保留已有产出和已确认的工具结果，只完成剩余工作。不要仅凭中断记录判断工具执行失败或参数有误。",
    "重新调用工具或派发子代理时，根据原任务和当前状态生成完整、有效的参数。",
    "如果上一步可能已修改文件或执行命令，先检查实际结果。无法确认时，不要重复执行可能产生副作用的操作。",
  ]
  return lines.join("\n")
}

/** Remove the private marker from a DSH projected user text part. */
export function stripContinueRecovery(text: string) {
  if (!text.startsWith(CONTINUE_RECOVERY_MARKER)) return undefined
  return text.slice(CONTINUE_RECOVERY_MARKER.length).replace(/^\r?\n/, "")
}
