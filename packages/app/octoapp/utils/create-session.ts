// 新建会话单飞(P1-2「多个会话并发创建合并」):同一 key 已有 in-flight 创建时,
// 后续调用共享同一 Promise 而不是再发一次 POST /session。
//
// 动机:卡顿期该请求可达 19s(2026-12-17 新建会话卡 HAR),用户等不到反馈会
// 重复点击「新建对话」,产生孤儿空会话并进一步放大服务端压力;侧栏与页面内
// 入口同时触发时也会重复。in-flight 合并后,重复点击/跨入口并发都只创建一次。
//
// 只合并进行中的调用:创建完成后立刻再次调用是合法意图(再开一个会话),
// 不设冷却窗口;失败在 finally 里清掉 in-flight,允许立刻重试。
// key 由调用方编码意图(如 `insight:${dir}`、`make:${dir}`、含 parentID 的子会话)。
const inflight = new Map<string, Promise<unknown>>()

export function createSessionSingleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing as Promise<T>
  const task = run().finally(() => {
    if (inflight.get(key) === task) inflight.delete(key)
  })
  inflight.set(key, task)
  return task
}

/** 测试钩子:当前挂起的 in-flight 数。 */
export const createSessionInflightSize = () => inflight.size
