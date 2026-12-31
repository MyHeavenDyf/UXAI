#!/usr/bin/env bun
/**
 * W0 freeze of the task book: writes plan.json (the executor scope of one run), capabilities.csv
 * and the business variant table. A plan lists only executors that exist; everything else is
 * reported under notPlanned with its reason and can never be counted as passed.
 *
 * Usage: bun ./e2e/octo/plan.ts --out <dir> [--g2] [--real] [--plan-version <v>]
 */
import { mkdirSync } from "node:fs"
import path from "node:path"
import { catalog, implemented } from "./catalog"
import { executors, units } from "./variants"

const CAPABILITIES = `能力,入口,运行时版本,支持条件,产品是否承诺,可见按钮,实际工具注册,验证方式,负责人,版本依据
登录门禁,打包渲染器,1.14.41,VITE_OCTO_LOGIN_REQUIRED=true,否（本构建关闭）,未挂载 .login-dialog,无本地登录接口,F02 auth-mode-as-configured,桌面端,electron.vite.config.ts:107 默认 false
计划审阅,Design/Make,DSH 0.4.0-rc.2,先用 /plan 进入计划模式后模型调用 exit_plan_mode,是,批准计划 / 发送修改意见 / 稍后答复,exit_plan_mode,F09、T1,运行时,dsh-plan-mode/lib/index.js:260
子任务级重试,Design/Make,1.14.41,子任务失败后只重试该子任务,任务书要求,未找到,subagent / send_message,F20（缺口）,前端,insight-turn.tsx 无 per-child retry
Teams 任务操作,协作面板,1.14.41,创建/认领/转派/完成,任务书要求,任务板只读,team_task_create/update（模型侧）,F25（缺口）,前端,collab-panel/task-section.tsx:8
会话搜索与归档,侧栏,1.14.41,搜索、归档会话,任务书要求,未找到,无,F07（部分）,前端,session-list.tsx 无搜索；dialog-archive 未被引用
Auto 模型,模型面板,1.14.41,自动匹配模型,任务书要求,hidden 属性渲染不可见,无,F30（缺口）,前端,dialog-select-model.tsx:396
权限预设切换,模型面板,1.14.41,会话级只读 / 工作区写入,是,本轮模型面板未渲染该控件,/permission 命令,T0 观察,前端,native-permission-control.tsx:183
工作区内写入审批,DSH 运行时,0.4.0-rc.2,默认 workspace-write 预设下工作区内 write 不请求审批；shell 命令由宿主门禁询问,部分,mkdir 等 shell 命令弹窗,write / bash,T0,运行时,profile.ts:392-414；octo-tool-bridge/recovery.js:105
状态灯,模型列表,1.14.41,模型健康与探测样本,是,model-status-dot[data-probe-only],GET /model-status,F35,前端,model-status-indicator.tsx:59
原生目录选择器,主进程,Electron 42,首启或项目卡片触发,是,选择文件夹,dialog.showOpenDialog（独立面板）,T0,桌面端,ipc.ts:643
长程目标,Design/Make,1.14.41,/goal 创建,Rounds 暂停/恢复/清除,是,data-native-goal-action,create_goal/update_goal,T5、F23,运行时,native-agent-panel.tsx:227
插件/技能/MCP/记忆/定时任务,设置与侧栏,1.14.41,本机扩展,是,设置标签页与侧栏入口,plugin / skill / mcp / schedule,F42–F45,桌面端,dialog-settings.tsx:295
预览标签页持久化,右侧面板,1.14.41,大标签保存与快照恢复,任务书要求,标签栏,待确认,F38（未实现）,前端,result-viewer/tab-bar.tsx
旧档升级,主进程与服务,1.14.41,JSON storage 迁移到 SQLite,是,无（启动时执行）,JsonMigration,F47（未实现）,运行时,json-migration.ts:26
Insight 发送按钮,Insight,1.14.41,与 Design 相同的发送与停止,是,无 data-action，仅 title,同 Design,F08、F11,前端,insight/index.tsx:3625
Chat 入口,标题栏,1.14.41,已移除并重定向到 Insight,否,无,无,F08,前端,octo.tsx:810
真实模型,模型桥,huoshan/MiniMax-M4,用户授权的本机提供商凭据,是,模型面板可选,OpenAI 兼容接口,T0/T1/T2/T4,测试负责人,~/.config/opencode/opencode.json（用户授权）
`

const args = process.argv.slice(2)
const value = (name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const out = path.resolve(value("--out") ?? "e2e/octo/freeze")
const gate = args.includes("--g2") ? "G2" : "G1"
const real = args.includes("--real")
const head = (await Bun.$`git rev-parse HEAD`.text()).trim()
const planVersion = value("--plan-version") ?? `${head.slice(0, 12)}-${gate}-${real ? "A" : "B"}`
const scope = executors
  .filter((executor) => executor.kind === "packaged" && executor.id !== "packaged:M3" && (gate === "G2" || executor.gate === "G1"))
  .filter((executor) => (real ? executor.mode === "A" : executor.mode === "B"))
  .map((executor) => executor.id)
const withM3 = ["packaged:M3", ...scope]
const items = units
  .filter((unit) => withM3.includes(unit.executor))
  .map((unit) => ({
    case: unit.planId ?? unit.scenarioId,
    entry: unit.entry ?? "packaged",
    mode: unit.mode,
    variant: unit.variant,
    repeatId: unit.repeat ?? null,
    priority: unit.priority,
    expected: unit.expected ?? unit.checks[0],
    ui: unit.uiRules ?? [],
  }))
const notPlanned = catalog
  .filter((item) => !withM3.some((id) => id.startsWith(`packaged:${item.id}:`) || (item.id === "F41" && id.startsWith("packaged:H18:"))))
  .map((item) => ({ id: item.id, title: item.title, reason: item.gap ?? (implemented(item) ? "不在本次门禁范围" : "本轮未实现执行器") }))
const table = [
  "# 业务变体表",
  "",
  `计划版本 ${planVersion}，门禁 ${gate}，证据类别 ${real ? "A（真实模型）" : "B（受控回放）"}，执行器 ${withM3.length} 个，变体 ${items.length} 个。`,
  "",
  "| 计划项 | 类别 | 优先级 | 门禁 | 路由 | 变体 | 轮次 | UI 规则 | 预期 |",
  "|---|---|---|---|---|---|---|---|---|",
  ...catalog.map((item) => {
    const own = items.filter((entry) => entry.case === item.id)
    return `| ${item.id} ${item.title} | ${item.kind} | ${item.priority} | ${item.gate} | ${own.length ? [...new Set(own.map((entry) => entry.mode))].join("/") : "—"} | ${item.variants.join("、")} | ${item.repeats > 1 ? item.repeats : "—"} | ${item.ui.join("、") || "—"} | ${own.length ? item.expected : item.gap ?? "本轮未实现执行器"} |`
  }),
  "",
].join("\n")

mkdirSync(out, { recursive: true })
await Bun.write(path.join(out, "plan.json"), JSON.stringify({ schema: "octo-plan/1", planVersion, generatedAt: new Date().toISOString(), gate, mode: real ? "A" : "B", scope: withM3, items, notPlanned }, null, 2))
await Bun.write(path.join(out, "capabilities.csv"), CAPABILITIES)
await Bun.write(path.join(out, "variants.md"), table)
console.log(`plan ${planVersion}: ${withM3.length} executors, ${items.length} variants, ${notPlanned.length} items not planned → ${out}`)
console.log(`dry run: bunx --bun bun@1.3.13 ./e2e/octo/run.ts --plan=${path.join(out, "plan.json")} --installer=<dmg> --installed-app=<exe> --dry-run`)
