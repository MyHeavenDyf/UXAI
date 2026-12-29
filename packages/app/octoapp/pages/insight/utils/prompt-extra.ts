import { MANUAL_INTERACTION } from "@/utils/manual-interaction"
import { currentAccount, currentUserId } from "./account"
import { artifactTrackingExtra } from "./artifact-tracking"

/**
 * Insight 用户主动发送（普通消息、排队消息）共用的 extra 构建器。
 * 每轮都传齐原有字段，避免排队入口与即时入口漂移；手动来源标记只用于本次请求，
 * 服务端读取后会从 sessionExtras 中剥离。
 */
export function buildInsightPromptExtra(input?: { skills?: string[] }) {
  const account = currentAccount()
  const userId = currentUserId()
  return {
    ...(input?.skills?.length ? { skills: input.skills } : {}),
    ...(account ? { account } : {}),
    ...(userId ? { userId } : {}),
    ...artifactTrackingExtra(),
    ...MANUAL_INTERACTION,
  }
}
