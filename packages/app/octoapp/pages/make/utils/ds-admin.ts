// 设计系统管理会话（W9）。
// 设计系统页点「用 Agent 编辑」→ 记一个意图 → 跳到 Make 页 → 打开这个设计系统的管理会话（每个设计系统一个，再点回到同一个）。
// 管理会话本身是普通的 octo_make 会话（出现在 Make 列表里，标题「管理 · <名称>」），
// 但在其中发送的消息用 octo_ds_admin agent（只有设计系统管理工具），消息 metadata 带 dsAdmin=<设计系统 id>。
// 会话与设计系统的对应记在 localStorage。只有管理员能打开和使用（权限由桌面端给出的 canManage 决定）。

export type DsmItem = { id: string; name: string; managed: boolean; siteUrl?: string; canManage?: boolean }
type DsmApi = { dsmList?: () => Promise<DsmItem[]> }
const api = () => (window as unknown as { api?: DsmApi }).api

const INTENT = "octo_ds_admin:intent"
const bySession = (sid: string) => `octo_ds_admin:session:${sid}`
const bySystem = (id: string) => `octo_ds_admin:system:${id}`

export function requestAdminSession(id: string, name: string) {
  localStorage.setItem(INTENT, JSON.stringify({ id, name, at: Date.now() }))
}
/** 取出并清除意图（超过 1 分钟的视为过期）。 */
export function takeAdminIntent(): { id: string; name: string } | undefined {
  const raw = localStorage.getItem(INTENT)
  if (!raw) return undefined
  localStorage.removeItem(INTENT)
  try {
    const v = JSON.parse(raw) as { id: string; name: string; at: number }
    return Date.now() - v.at < 60_000 ? { id: v.id, name: v.name } : undefined
  } catch {
    return undefined
  }
}
export const adminSystemOf = (sid: string | undefined) => (sid ? localStorage.getItem(bySession(sid)) ?? undefined : undefined)
export const adminSessionOf = (id: string) => localStorage.getItem(bySystem(id)) ?? undefined
export function bindAdminSession(id: string, sid: string) {
  localStorage.setItem(bySession(sid), id)
  localStorage.setItem(bySystem(id), sid)
}
export async function dsmItem(id: string) {
  const list = await api()?.dsmList?.().catch(() => undefined)
  return list?.find((x) => x.id === id)
}
