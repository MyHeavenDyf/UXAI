import { baseline, manifest } from "./baseline"
import { catalog, implemented, type CaseDef } from "./catalog"

export type Status = "passed" | "failed" | "skipped" | "blocked" | "pending_review" | "not_run" | "not_applicable"
export type ExecutedStatus = "passed" | "failed" | "skipped" | "blocked" | "pending_review" | "not_applicable"
export type Gate = "G1" | "G2"
export type Mode = "A" | "B"
export type Priority = "P0" | "P1"

/** Stable identity of one executable variant. `worker` and `repeat` are part of the key only when set. */
export type Variant = {
  scenarioId: string
  variant: string
  layer: string
  platform: string
  worker?: string
  /** Independent round of the same variant (H18 uses r1–r3). */
  repeat?: string
  gate?: Gate
  mode?: Mode
  priority?: Priority
}

export type Unit = Variant & {
  executor: string
  /** Declared assertions of this variant. The authoritative verdict still comes from the run itself. */
  checks: string[]
  note: string | null
  capability?: string
  tMapping?: string[]
  /** Business catalog fields (§6/§10); absent for the old H manifest executors. */
  planId?: string
  kind?: string
  entry?: string
  trigger?: string
  expected?: string
  uiRules?: string[]
  hMap?: string[]
}

/** The five results every business case must give (§9); none may be inferred from the others. */
export type DimensionState = "pass" | "fail" | "review" | "n/a"
export type Dimensions = {
  functional: DimensionState
  content: DimensionState
  operability: DimensionState
  visual: DimensionState
  sideEffects: DimensionState
}

export type UiFinding = { rule: string; verdict: "fail" | "review"; message: string }
export type ManualStep = { step: string; evidence: string }

export type Result = Unit & {
  status: ExecutedStatus
  reason: string | null
  evidence: string[]
  junit: string | null
  testcase: string | null
  startedAt: string
  endedAt: string
  durationMs: number
  exitCode: number | null
  head: string
  /** Retry number for this variant; 1 is the first attempt. */
  attempt?: number
  planVersion?: string
  /** Formal A-class evidence must never be produced by an API permission/session shortcut. */
  apiFallback?: boolean
  /** Formal evidence must come from the installed copy, never the development bundle. */
  devPackage?: boolean
  /** SHA-256 of the installer the result was produced with; results of different packages never merge. */
  packageSha256?: string
  dimensions?: Dimensions
  uiFindings?: UiFinding[]
  screenshots?: string[]
  manual?: ManualStep[]
  /** Model the evidence was produced with; "test-model" can never be A class. */
  model?: string
}

export const keyOf = (v: Variant) =>
  [v.scenarioId, v.variant, v.layer, v.platform, v.worker ?? "-", ...(v.layer === "BIZ" && v.mode ? [v.mode] : []), ...(v.repeat ? [v.repeat] : [])].join("/")
export const rowKeyOf = (v: Variant) => keyOf({ ...v, worker: undefined, repeat: undefined })
export const resultKeyOf = (v: Variant & { attempt?: number }) => keyOf(v) + "#" + (v.attempt ?? 1)

export type Executor = {
  id: string
  kind: "browser" | "packaged"
  case: string
  file: string
  env: Record<string, string>
  command: string
  note?: string
  gate?: Gate
  mode?: Mode
  priority?: Priority
  capability?: string
  units: Omit<Unit, "platform" | "executor" | "note">[]
}

/** worker -> variant -> declared checks. */
type Declared = Record<string, Record<string, string[]>>

function browser(scenarioId: string, script: string, declared: Declared, layer = "U1", note?: string): Executor {
  return {
    id: "browser:" + scenarioId,
    kind: "browser",
    case: scenarioId,
    file: "h01.octo.ts",
    env: {},
    command: "bun run " + script,
    note,
    gate: "G2",
    mode: "B",
    priority: "P0",
    units: Object.entries(declared).flatMap(([worker, variants]) =>
      Object.entries(variants).map(([variant, checks]) => ({ scenarioId, variant, layer, worker, checks })),
    ),
  }
}

/**
 * H08/H09/H18 的 Manifest 只声明 H2 行，但现有用例由页面发起发送。冻结的预期集合
 * 不因已发现的测试反推修改，这里按 H2 行登记并在摘要中标注驱动方式，差异另列遗留。
 */
const browserDrivenH2 =
  "页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加"

function browserRecovery(window: "running" | "before-ack"): Executor {
  const writes = window === "running" ? 0 : 1
  const common = [
    "被终止的旧执行者及其子进程全部退出",
    "恢复后同一 profile 仅 1 个执行者",
    "同调用标识重投被拦截，工具结果为 Interrupted operation already submitted",
    `外部写入计数保持 ${writes}，未发生重复副作用`,
  ]
  return {
    id: "browser:H18:" + window,
    kind: "browser",
    case: "H18",
    file: "h01.octo.ts",
    env: window === "running" ? { OCTO_H18_RUNNING: "1" } : {},
    command: (window === "running" ? "OCTO_H18_RUNNING=1 " : "") + "bun run test:octo:h18",
    note: browserDrivenH2,
    gate: "G2",
    mode: "B",
    priority: "P0",
    capability: "H18",
    units: [
      {
        scenarioId: "H18",
        variant: "dsh-" + window,
        layer: "H2",
        worker: "A",
        checks: ["命中的是本测试被阻塞 shell 的 DSH 祖先（命令行与父进程核对）", ...common],
      },
      {
        scenarioId: "H18",
        variant: "service-" + window,
        layer: "H2",
        worker: "B",
        checks: ["服务终止后以原端口、原数据目录重启", "原会话可重开且答复唯一", ...common],
      },
    ],
  }
}

const H18_CHECKS = (writes: number) => [
  "故障注入命中目标进程（命令行、父子关系与进程树核对），未误杀测试进程或其他服务",
  "被终止的旧进程及其子进程全部退出",
  "恢复后同一任务仅 1 个有效执行者，无双 DSH",
  "原会话可重新打开，历史连续且无重复消息",
  "同调用标识重投被拦截，未盲目重放",
  `外部副作用计数为 ${writes}，未发生未授权重复副作用`,
  "保留进程树、调用记录、副作用计数、会话消息、恢复耗时与 Playwright trace",
  "本轮使用独立目录、全新操作编号与独立 repeatId",
]

const h18Targets = ["dsh", "service", "desktop"] as const
const h18Windows = ["running", "before-ack"] as const
const h18Rounds = ["r1", "r2", "r3"] as const

/** §7: three processes × two fault windows × three independent rounds on the installed copy. */
function packagedH18(target: (typeof h18Targets)[number], window: (typeof h18Windows)[number], round: (typeof h18Rounds)[number]): Executor {
  const writes = window === "running" ? 0 : 1
  const id = `packaged:H18:${target}:${window}:${round}`
  return {
    id,
    kind: "packaged",
    case: "H18",
    file: "h18.desktop.ts",
    env: { OCTO_H18_TARGET: target, ...(window === "running" ? { OCTO_H18_RUNNING: "1" } : {}), OCTO_REPEAT_ID: round },
    command:
      `OCTO_INSTALLED_APP=<installed> OCTO_H18_TARGET=${target} ` +
      (window === "running" ? "OCTO_H18_RUNNING=1 " : "") +
      `OCTO_REPEAT_ID=${round} bunx --bun bun@1.3.13 ./e2e/octo/run.ts --only=${id}`,
    gate: "G2",
    mode: "B",
    priority: "P0",
    capability: "H18",
    units: [
      {
        scenarioId: "H18",
        variant: target + "-" + window,
        layer: "U2",
        repeat: round,
        checks: H18_CHECKS(writes),
        planId: "F41",
        kind: "H18",
        entry: "packaged",
        uiRules: ["U16"],
        hMap: ["H07", "H18"],
      },
    ],
  }
}

const BUSINESS_FILE: Record<string, string> = { P: "perf.ts", SOAK: "soak.ts" }

/** One executor per catalog item and evidence class; units are its variants. */
function business(item: CaseDef, mode: Mode, round?: string): Executor {
  const id = `packaged:${item.id}:${mode}` + (round ? `:${round}` : "")
  return {
    id,
    kind: "packaged",
    case: item.id,
    file: BUSINESS_FILE[item.kind] ?? "business.ts",
    env: { OCTO_BUSINESS_CASE: item.id, OCTO_BUSINESS_MODE: mode, ...(round ? { OCTO_REPEAT_ID: round } : {}) },
    command: `bunx --bun bun@1.3.13 ./e2e/octo/run.ts --only=${id}`,
    note: item.gap ?? undefined,
    gate: item.gate,
    mode,
    priority: item.priority,
    capability: item.kind === "T" ? item.id : item.gate,
    units: item.variants.map((variant) => ({
      scenarioId: item.id,
      variant,
      layer: "BIZ",
      mode,
      ...(round ? { repeat: round } : {}),
      checks: [item.expected],
      planId: item.id,
      kind: item.kind,
      entry: "packaged",
      trigger: item.trigger,
      expected: item.expected,
      uiRules: item.ui,
      hMap: item.hMap,
    })),
  }
}

const m3: Executor = {
  id: "packaged:M3",
  kind: "packaged",
  case: "M3",
  file: "m3.installer.ts",
  env: {},
  command: "bun ./e2e/octo/run.ts --m3",
  gate: "G1",
  mode: "B",
  priority: "P0",
  capability: "G1",
  units: [
    {
      scenarioId: "M3",
      variant: "installer-acceptance",
      layer: "BIZ",
      checks: ["12 步全部通过", "包摘要、包内构建提交与当前 HEAD 一致", "12 步属于一个套件，不折算为 12 条业务用例"],
      planId: "M3",
      kind: "M3",
      entry: "packaged",
    },
  ],
}

const businessExecutors = catalog
  .filter((item) => implemented(item) && item.id !== "F41" && item.id !== "M3")
  .flatMap((item) =>
    (item.route === "AB" ? (["B", "A"] as const) : [item.route as Mode]).flatMap((mode) =>
      // Real-model core tasks run one executor per independent round.
      mode === "A" && item.repeats > 1 ? Array.from({ length: item.repeats }, (_, index) => business(item, mode, `r${index + 1}`)) : [business(item, mode)],
    ),
  )

export const executors: Executor[] = [
  browser("H01", "test:octo:m1", {
    A: {
      "edit-and-test": [
        "git diff 仅 input.txt 与 writes",
        "input.txt 由 before 改为 after",
        "写入计数为 1",
        "重开原会话可见 completed 答复且不含对端标记",
        "工具序列 cat/change/verify 各一次，模型均为 test-model",
        "负向对照（缺记录、重复写入、运行时版本不符）均被判拒绝",
      ],
    },
    B: {
      "edit-and-test": [
        "git diff 仅 input.txt 与 writes",
        "input.txt 由 before 改为 after",
        "写入计数为 1",
        "重开原会话可见 completed 答复且不含对端标记",
        "工具序列 cat/change/verify 各一次，模型均为 test-model",
        "负向对照（缺记录、重复写入、运行时版本不符）均被判拒绝",
      ],
    },
  }),
  browser("H02", "test:octo:h02", {
    A: {
      "switch-stream": [
        "切到另一项目后旧会话流式前缀不出现在新项目页",
        "旧项目待审批绑定原会话，新项目待审批为 0",
        "新项目批准后只写入新项目文件，旧项目文件不变",
        "两侧会话历史互不串入对方答复",
      ],
      "late-reply": ["迟到批准返回 200", "旧项目在迟到批准后写入一行 before 标记"],
    },
    B: {
      "switch-stream": [
        "切到另一项目后旧会话流式前缀不出现在新项目页",
        "旧项目待审批绑定原会话，新项目待审批为 0",
        "新项目批准后只写入新项目文件，旧项目文件不变",
        "两侧会话历史互不串入对方答复",
      ],
      "late-reply": ["迟到拒绝返回 200", "旧项目写入保持为空"],
    },
  }),
  browser("H03", "test:octo:h03", {
    A: {
      allow: ["批准前刷新后审批仍待处理且文件为空", "允许一次后文件与写入计数均为 1", "重开后答复出现一次且计数仍为 1"],
    },
    B: {
      deny: ["拒绝后文件为空、写入 0 次", "重开后答复出现且仍为 0 次"],
      "stop-pending": ["再次发起写入时弹窗可见且待处理为 1", "停止后待处理清空、弹窗消失", "重开仍为 0 次"],
      "late-approval": ["失效票据的迟到批准返回 404"],
    },
  }),
  browser("H04", "test:octo:h04", {
    A: {
      "make-first": ["Make 页首条消息前开启 Teams，首轮即生效", "派发两个子任务且负责人不同", "最终汇总答复唯一"],
      "reversed-children": ["子任务完成顺序为 child-b 先于 child-a", "任务板两项均为 completed"],
    },
    B: {
      "insight-first": ["Insight 页首条消息前开启 Teams，首轮即生效", "派发两个子任务且负责人不同", "最终汇总答复唯一"],
      "reversed-children": ["子任务完成顺序为 child-b 先于 child-a", "任务板两项均为 completed"],
    },
  }),
  browser("H06", "test:octo:h06", {
    A: {
      "before-first": ["首帧前断开不误报完成", "重试一次后答复出现一次且无残留前缀", "写入为 0"],
      "missing-finish": ["正文后缺少结束帧按错误结尾，只保留首个终止块", "重试一次后答复出现一次", "写入为 0"],
    },
    B: {
      "after-prefix": ["正文前缀可恢复且只出现一次", "重试一次后答复出现一次", "写入为 0"],
    },
  }),
  browser("H07", "test:octo:h07", {
    A: {
      A: ["工具结果已送达后输出前缀并断流", "恢复后前缀与答复各出现一次", "写入 1 行"],
    },
    B: {
      "B-unknown": ["回执前终止 DSH，重开后可见上次操作中断提示", "拒绝重试后写入计数保持 1"],
      C: ["同一调用标识重投被拦截", "工具结果为 Interrupted operation already submitted", "写入计数仍为 1"],
      D: ["换新标识的相同操作被拦截或要求确认", "无人值守返回 Previous outcome unknown", "写入计数仍为 1"],
      E: ["明确再做并允许一次后写入计数与文件均为 2", "重开原会话后两次答复各出现一次"],
    },
  }),
  browser(
    "H08",
    "test:octo:h08",
    {
      A: {
        truncated: ["截断 JSON 返回 400 且工具账本为空", "重试有界"],
      },
      B: {
        "missing-required": ["缺必填字段返回 400 且零执行", "重试有界"],
        "wrong-type": ["类型错误返回 400 且零执行", "重试有界"],
        "valid-empty": ["合法空对象的无参工具执行一次且状态 completed"],
      },
    },
    "H2",
    browserDrivenH2,
  ),
  browser(
    "H09",
    "test:octo:h09",
    {
      A: {
        "embedded-429": ["200 内嵌 429 保留真实原因", "页面显示频率限制提示", "重试有界"],
        unauthorized: ["401 为 ProviderAuthError 且只请求 1 次", "页面显示真实原因"],
        cancel: ["取消后为 MessageAbortedError 且不再重试", "只请求 1 次"],
      },
      B: {
        forbidden: ["403 为 ProviderAuthError 且只请求 1 次", "页面显示真实原因"],
        overload: ["503 保留繁忙提示", "重试有界"],
      },
    },
    "H2",
    browserDrivenH2,
  ),
  ...h18Windows.map(browserRecovery),
  ...h18Targets.flatMap((target) => h18Windows.flatMap((window) => h18Rounds.map((round) => packagedH18(target, window, round)))),
  m3,
  ...businessExecutors,
]

const h18Ids = (target?: (typeof h18Targets)[number], window?: (typeof h18Windows)[number]) =>
  h18Targets
    .filter((item) => !target || item === target)
    .flatMap((item) => h18Windows.filter((candidate) => !window || candidate === window).flatMap((candidate) => h18Rounds.map((round) => `packaged:H18:${item}:${candidate}:${round}`)))

const businessIds = (pick: (item: CaseDef) => boolean, mode?: Mode) =>
  executors.filter((executor) => executor.id.startsWith("packaged:") && !executor.id.startsWith("packaged:H18") && executor.id !== "packaged:M3" && pick(catalog.find((item) => item.id === executor.case)!) && (!mode || executor.mode === mode)).map((executor) => executor.id)

/** CLI selector -> executor ids, in execution order. */
export const selectors: Record<string, string[]> = {
  "--h01": ["browser:H01"],
  "--h02": ["browser:H02"],
  "--h03": ["browser:H03"],
  "--h04": ["browser:H04"],
  "--h06": ["browser:H06"],
  "--h07": ["browser:H07"],
  "--h08": ["browser:H08"],
  "--h09": ["browser:H09"],
  "--h18": h18Windows.map((window) => "browser:H18:" + window),
  "--h18-desktop": h18Ids(),
  ...Object.fromEntries(
    h18Targets.map((target) => ["--h18-desktop:" + target, h18Ids(target)]),
  ),
  ...Object.fromEntries(
    h18Targets.flatMap((target) => h18Windows.map((window) => [`--h18-desktop:${target}:${window}`, h18Ids(target, window)])),
  ),
  "--m3": ["packaged:M3"],
  "--g1": ["packaged:M3", ...businessIds((item) => item.gate === "G1")],
  "--g2": ["packaged:M3", ...businessIds(() => true), ...h18Ids()],
  "--t0": businessIds((item) => item.id === "T0"),
  "--business": businessIds(() => true),
  "--perf": businessIds((item) => item.kind === "P"),
  "--soak": businessIds((item) => item.kind === "SOAK"),
}

/** Executor ids kept for the commands of earlier rounds; each names round 1. */
export const aliases: Record<string, string> = Object.fromEntries(
  h18Targets.flatMap((target) => h18Windows.map((window) => [`packaged:H18:${target}:${window}`, `packaged:H18:${target}:${window}:r1`])),
)

export const resolveExecutor = (id: string) => executors.find((executor) => executor.id === (aliases[id] ?? id))

export const units = executors.flatMap((executor) =>
  executor.units.map((unit) => ({
    ...unit,
    platform: baseline.platform,
    executor: executor.id,
    note: executor.note ?? null,
    gate: unit.gate ?? executor.gate ?? "G2",
    mode: unit.mode ?? executor.mode ?? "B",
    priority: unit.priority ?? executor.priority ?? "P0",
    capability: unit.capability ?? executor.capability,
  })),
)

/** Frozen manifest rows plus one row per business variant; F41 is carried by the H18 rows. */
export const rows: Variant[] = [
  ...manifest.map((row) => ({ scenarioId: row.id, variant: row.variant, layer: row.layer, platform: row.platform })),
  ...catalog
    .filter((item) => item.id !== "F41")
    .flatMap((item) =>
      (item.route === "AB" ? (["B", "A"] as const) : [item.route]).flatMap((mode) =>
        item.variants.map((variant) => ({ scenarioId: item.id, variant, layer: "BIZ", platform: baseline.platform, ...(mode ? { mode } : {}) })),
      ),
    ),
]

export function unitsFor(executor: string, worker?: string) {
  return units.filter((unit) => unit.executor === executor && unit.worker === worker)
}

export function unitsOf(executor: string) {
  return units.filter((unit) => unit.executor === executor)
}
