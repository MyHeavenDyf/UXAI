// Agent 协作层角色池(单一事实源)。
// 角色名单散落四处,全部从本模块派生或由测试锚定:
//   1. 产物契约 ARTIFACTS(collab/index.ts 校验用)——本文件直接导出
//   2. agent.ts 的 COLLAB_AGENTS 过滤组与 octo_collab task 派发白名单——从 ROLE_AGENTS 派生
//   3. octo_collab.txt 的角色菜单(散文,写给 lead 选角)——测试锚定:菜单提及的
//      collab_* 角色必须 ∈ 池,池内角色必须出现在菜单(防删行失同步)
//   4. 各角色 prompt 文件(agent.ts 导入)——名字即键
// 加角色:本文件加条目 + agent.ts 补 prompt 导入与 agent 定义 + octo_collab.txt 菜单补行。

// ---- 产物契约(从 index.ts 迁移,语义不变)----
// markdown:front matter title/summary 非空 + 正文非空(Phase 1 契约,issue 文案不变);
//   extra 挂角色专属必填字段(verdict 的 pass/issues);requires 是伴随必存非空文件
//   (集成的 index.html——缺了走格式层重试通道,零成本暴露,不用烧一整轮 verdict 循环)。
// htmldir:目录下 ≥1 个非空 .html 文件(页面设计的 pages/)。

export type FrontMatterExtra = (data: Record<string, unknown>) => string[]

export type ArtifactSpec =
  | { kind: "markdown"; file: string; extra?: FrontMatterExtra; requires?: string[]; verdict?: true }
  | { kind: "htmldir"; dir: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

// verdict 契约:pass 必填 boolean(YAML1.1 下 yes/no 是字符串,gray-matter 实测);
// pass=false 时 issues 必须非空且每条 stage 非空;pass=true 时 issues 若存在仍查结构。
const checkVerdict: FrontMatterExtra = (data) => {
  if (typeof data.pass !== "boolean") return ["front matter 缺少必填布尔字段: pass(需 true/false)"]
  const issues = data.issues
  if (issues === undefined) return data.pass ? [] : ["pass=false 时 issues 不能缺省"]
  if (!Array.isArray(issues)) return ["front matter issues 必须是数组"]
  const entries = issues.flatMap((item) =>
    isRecord(item) && typeof item.stage === "string" && item.stage.trim().length > 0
      ? []
      : ["issues 条目缺少非空字符串字段: stage"],
  )
  return data.pass || issues.length > 0 ? entries : [...entries, "pass=false 时 issues 不能为空"]
}

export type RoleSpec = {
  name: string
  /** 一句话能力描述(测试锚定菜单用;未来可注入 lead 选角) */
  description: string
  artifact: ArtifactSpec
  /** parallel = 可多实例并行(页面类,每实例一页);serial = 计划中同时至多一个 */
  parallel: "parallel" | "serial"
}

export const ROLES: Record<string, RoleSpec> = {
  collab_requirement: {
    name: "collab_requirement",
    description: "需求分析,产出结构化需求文档",
    artifact: { kind: "markdown", file: "requirement.md" },
    parallel: "serial",
  },
  collab_design_spec: {
    name: "collab_design_spec",
    description: "设计规范与页面清单",
    artifact: { kind: "markdown", file: "design-spec.md" },
    parallel: "serial",
  },
  collab_page_design: {
    name: "collab_page_design",
    description: "单页 HTML 原型(每页一个 task)",
    artifact: { kind: "htmldir", dir: "pages" },
    parallel: "parallel",
  },
  collab_interaction: {
    name: "collab_interaction",
    description: "交互设计文档",
    artifact: { kind: "markdown", file: "interaction.md" },
    parallel: "serial",
  },
  collab_integration: {
    name: "collab_integration",
    description: "装配导航壳与集成(index.html + 报告)",
    artifact: { kind: "markdown", file: "integration-report.md", requires: ["index.html"] },
    parallel: "serial",
  },
  collab_check: {
    name: "collab_check",
    description: "独立质量检查(只读裁判,永远新开会话)",
    artifact: { kind: "markdown", file: "verdict.md", extra: checkVerdict, verdict: true },
    parallel: "serial",
  },
  collab_progress_review: {
    name: "collab_progress_review",
    description: "批间进度检查(轻量只读裁判,批次验收,不终裁)",
    artifact: { kind: "markdown", file: "progress-review.md", extra: checkVerdict, verdict: true },
    parallel: "serial",
  },
  collab_review: {
    name: "collab_review",
    description: "同行评审辩论(对抗性挑战设计判断,lead 中转裁决)",
    artifact: { kind: "markdown", file: "review.md", extra: checkVerdict, verdict: true },
    parallel: "serial",
  },
}

/** 产物契约映射(index.ts 的 validateArtifact/checkHtmlDir 按此校验;非映射内 agent 跳过校验) */
export const ARTIFACTS: Record<string, ArtifactSpec> = Object.fromEntries(
  Object.entries(ROLES).map(([name, role]) => [name, role.artifact]),
)

/** 协作角色名集合(prompt.ts defer 桶豁免 / agent.ts 白名单派生源) */
export const ROLE_AGENTS = new Set(Object.keys(ROLES))

// 检查不变量服务端兜底(数字与 octo_collab.txt 的预算约定同源,改一处同步两处):
// 距上次 collab_check 派发以来的不同任务数达到上限 → beginDispatch 拒绝(硬闸,
// 防「收尾必须有检查」被无视后的无限派发);达到软阈值 → task 返回注入提醒。
// 派发 collab_check 本身永不触发闸门(闸门的存在就是为了逼出 check)。
// 批间检查 collab_progress_review 按普通任务计数(不豁免、不重置):只有真正的
// 终局检查能清账,防「批间检查与产出交替派发、永远不终检」绕过闸门。
export const MAX_TASKS_WITHOUT_CHECK = 12
export const WARN_TASKS_WITHOUT_CHECK = 8

export * as CollabRoles from "./roles"
