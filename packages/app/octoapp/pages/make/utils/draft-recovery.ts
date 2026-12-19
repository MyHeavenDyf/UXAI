export function samePromptDoc(a: any, b: any): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export function resolveRecoveredDraft(normalDoc: any, recovery: { docJSON: any }): any {
  if (normalDoc === undefined) return recovery.docJSON
  // 用户后来编辑过普通草稿时优先保留编辑后的文本，不被恢复记录覆盖
  return samePromptDoc(normalDoc, recovery.docJSON) ? recovery.docJSON : normalDoc
}
