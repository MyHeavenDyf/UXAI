import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// 回归防线:侧栏「最近」区收起时,不得触发服务端分页加载更多。
// 此前 bug 的根因:inlineBeforeSection 模式(Insight 侧栏)收起「最近」时,
// SessionList 被卸载但滚动容器仍挂载,scrollHeight 骤降为小于 clientHeight;
// scroll 滚动条回弹、displayedRecentSessions 补页 effect、ResizeObserver 三条
// 自动补页路径都把「内容没填满视口」误判为需要下一页,循环拉取直到服务端游标
// 耗尽(把未加载的会话全部拉完),同时上报大量 load-more-sessions。
// 修复:collapsed() 作为所有自动补页路径的前置条件 —— 收起时一条请求都不发;
// 展开时恢复原有补页行为(effect 同时监听 collapsed 以便展开后重查填满视口)。
// 与 empty-folder-header.test.ts 同属源码扫描式回归防线(本仓库 octoapp 测试
// 按需运行,不被 packages/app 的 test:unit——其只跑 ./src——收集)。
//
// 另锁两处滚动行为回归防线:
// 1) 重命名自动滚回:handleSessionRenamed 原先没有 userScrolled 守卫,用户手动
//    滚动列表后从会话头部重命名当前会话,列表仍会被强制滚回该会话(顶部)。
//    修复对齐 cae0d7840 的 SSE 防护模式:入队与出队双检查。
// 2) 收起/展开滚动位置丢失:收起「最近」时 SessionList 卸载,浏览器把 scrollTop
//    钳到 0,再展开列表停在最顶部。修复:收起前保存 scrollTop,展开下一帧恢复,
//    并以 programmaticScroll 标记恢复动作,避免被当成用户手动滚动。
const SRC = readFileSync(join(import.meta.dir, "agent-sidebar.tsx"), "utf8")

describe("侧栏「最近」收起时不触发加载更多", () => {
  test("loadMoreFromServer 以 collapsed() 为前置条件(所有补页路径的汇总闸口)", () => {
    expect(SRC).toMatch(/const loadMoreFromServer = async \(fromScroll = false\) => \{\s*if \(collapsed\(\) \|\| loadingMoreSessions\(\) \|\| sessionCursor\(\) === undefined\) return/)
  })

  test("补页 effect 监听 collapsed:收起早退,展开后重查填满视口", () => {
    expect(SRC).toMatch(/createEffect\(\s*on\(\[displayedRecentSessions, collapsed\], \(\) => \{\s*if \(collapsed\(\) \|\| props\.loadMoreMode === "manual"\) return\s*requestAnimationFrame/)
  })

  test("onScroll 的加载分支以 !collapsed() 为前提", () => {
    expect(SRC).toMatch(/el\.scrollHeight - el\.scrollTop - el\.clientHeight < 100 &&\s*hasMoreSessions\(\) &&\s*!collapsed\(\)/)
  })

  test("ResizeObserver 的补页分支以 !collapsed() 为前提", () => {
    expect(SRC).toMatch(/el\.scrollHeight <= el\.clientHeight &&\s*!collapsed\(\)/)
  })

  test("collapsed 声明在 loadMoreFromServer 之前(供 effect 以 on([..., collapsed]) 直接引用,避免 TDZ)", () => {
    const collapsedDecl = SRC.indexOf("const [collapsed, setCollapsed] = createSignal(false)")
    expect(collapsedDecl).toBeGreaterThan(-1)
    expect(collapsedDecl).toBeLessThan(SRC.indexOf("const loadMoreFromServer"))
  })

  test("collapsed 只声明一次(旧位置的下移声明已删除)", () => {
    expect(SRC.match(/const \[collapsed, setCollapsed\] = createSignal\(false\)/g)).toHaveLength(1)
  })
})

describe("手动滚动后重命名不再强制滚回当前会话", () => {
  const RENAME = SRC.slice(SRC.indexOf("const handleSessionRenamed"), SRC.indexOf('window.addEventListener("octo:session-renamed"'))

  test("入队即检查 userScrolled(手动滚动后直接跳过)", () => {
    expect(RENAME).toMatch(/if \(!activeId \|\| userScrolled\) return/)
  })

  test("出队二次检查 userScrolled(防 500ms 防抖窗口内的滚动竞态),两个分支都要有", () => {
    expect(RENAME.match(/if \(!userScrolled\) scrollToSession\(id\)/g)).toHaveLength(2)
  })
})

describe("收起「最近」后展开恢复滚动位置", () => {
  const TOGGLE = SRC.slice(SRC.indexOf("function toggleRecentCollapse"), SRC.indexOf("function applySessionEvent"))
  const TOGGLE_END = TOGGLE.indexOf("}\n\n")

  test("收起前保存 scrollTop(必须在 setCollapsed 之前读取)", () => {
    expect(TOGGLE).toMatch(/if \(collapsing && scrollContainer\) savedCollapseScrollTop = scrollContainer\.scrollTop/)
    expect(TOGGLE.indexOf("savedCollapseScrollTop = scrollContainer.scrollTop")).toBeLessThan(TOGGLE.indexOf("setCollapsed(collapsing)"))
  })

  test("展开后下一帧恢复,并标记 programmaticScroll 避免被误判为用户手动滚动", () => {
    expect(TOGGLE).toMatch(/requestAnimationFrame\(\(\) => \{\s*if \(!scrollContainer\) return\s*programmaticScroll = true\s*scrollContainer\.scrollTop = savedCollapseScrollTop\s*armProgrammaticScrollReset\(\)/)
  })

  test("展开分支不得重复触发埋点(收起/展开共用一次 toggle-recent-section)", () => {
    expect(TOGGLE.slice(0, TOGGLE_END).match(/toggle-recent-section/g)).toHaveLength(1)
  })

  test("JSX 的 onToggleCollapse 使用具名函数(不得回退为内联 setCollapsed 翻转)", () => {
    expect(SRC).toMatch(/onToggleCollapse=\{toggleRecentCollapse\}/)
    expect(SRC).not.toMatch(/onToggleCollapse=\{\(\) => \{.*setCollapsed/)
  })
})

describe("导入会话后定位侧栏项目", () => {
  test("导入完成事件会按目录补齐目标会话并滚动到可视区域", () => {
    expect(SRC).toMatch(/window\.addEventListener\("octo:session-imported", handleSessionImported\)/)
    expect(SRC).toMatch(/detail\.directory !== resolvedDir\(\)/)
    expect(SRC).toMatch(/detail\.agent !== props\.agentFilter/)
    expect(SRC).toMatch(/await backfillActiveSession\(detail\.sessionID\)/)
    expect(SRC).toMatch(/scrollToSession\(detail\.sessionID\)/)
  })

  test("目标会话已在可视区域时不改变滚动位置", () => {
    expect(SRC).toMatch(/itemRect\.top >= containerRect\.top \+ 46 && itemRect\.bottom <= containerRect\.bottom/)
  })
})

// 回归防线:session.created/updated/deleted SSE 事件的应用延迟必须分路径。
// 此前固定 1s 去抖:服务端分页侧栏(make/insight)的 flushSessionEvents 是纯本地
// store 合并、无网络往返,却同样等 1s——用户在会话 A 生成中切到会话 B 发消息,
// B 的 touch(排序归零 + 时间刷新)事件已即时到达,但重排要 1s 后才生效:期间 B
// 停在旧位置(排在 A 下面),随后"闪"到顶部。修复:分页路径用 50ms(约三帧,
// 足以合并同一突发内的事件),非分页路径走 refetch()(网络往返,首轮 MCP 初始化
// 可能突发大量 session.updated)维持 1s 批量去抖。
describe("session 事件去抖分路径(分页侧栏即时重排)", () => {
  test("延迟按 useServerPagination() 分支:本地合并 50ms,网络 refetch 1000ms", () => {
    expect(SRC).toMatch(/\}, useServerPagination\(\) \? 50 : 1000\)/)
  })

  test("分页分支仍走 flushSessionEvents(本地合并),非分页分支仍走 refetch(网络)", () => {
    expect(SRC).toMatch(/if \(useServerPagination\(\)\) \{\s*flushSessionEvents\(\)/)
    expect(SRC).toMatch(/pendingSessionEvents\.length = 0\s*await refetch\(\)/)
  })
})
