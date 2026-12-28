import type { UpdateIssue } from "@/context/platform"

export const updateFeedback = {
  busy: { message: "还有任务正在进行，等任务结束后就可以更新了。", action: "重新检查" },
  unavailable: { message: "暂时无法确认任务进度，请稍后再试。", action: "重新检查" },
  download: { message: "更新包下载未完成，请检查网络后重试。", action: "重新下载" },
  install: { message: "更新包已下载，请稍后再试。", action: "重试安装" },
  unknown: { message: "暂时无法完成更新，请稍后再试。", action: "重试" },
} satisfies Record<UpdateIssue, { message: string; action: string }>
