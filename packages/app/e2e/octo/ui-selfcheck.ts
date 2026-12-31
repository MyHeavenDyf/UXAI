/**
 * Detector self-test of §9.4: every rule is exercised with planted positives (the defect is
 * injected into an otherwise healthy frame sequence) and negatives (legitimate look-alikes).
 * A positive must be located to its rule with evidence; a negative must produce nothing.
 * Planted samples never count as results of the real package.
 */
import { salesBenchmark } from "./datasets"
import {
  checkAppendOnce,
  checkArtifacts,
  checkContentIntegrity,
  checkControlReachability,
  checkErrorPresentation,
  checkHistoryTraversal,
  checkPermissionDialogs,
  checkProjectIsolation,
  checkReasoningDuplicates,
  checkRecoveryView,
  checkSalesFacts,
  checkSingleEcho,
  checkStatusLight,
  checkStopState,
  checkStreamingStability,
  checkSubtaskReceipts,
  checkToolGroups,
  checkToolResults,
  checkUnchanged,
  type Control,
  type Finding,
  type Frame,
  type Node,
  type NodeKind,
} from "./ui-checks"

const benchmark = salesBenchmark()

export const node = (input: Partial<Node> & { id: string; kind: NodeKind }): Node => ({
  turnId: "t1",
  sessionId: "s1",
  text: "",
  visible: true,
  main: true,
  collapsed: false,
  group: null,
  title: null,
  status: null,
  path: null,
  version: null,
  open: false,
  final: false,
  order: 0,
  ...input,
})

export const control = (name: string, input: Partial<Control> = {}): Control => ({
  name,
  role: "button",
  container: "main",
  visible: true,
  enabled: true,
  inViewport: true,
  hit: true,
  clipped: false,
  focusable: true,
  rect: null,
  ...input,
})

export const frame = (at: number, input: Partial<Frame> = {}): Frame => ({
  at,
  url: "oc://renderer/#/make/s1",
  project: "项目 A 测试",
  sessionId: "s1",
  model: "test-model",
  draft: "",
  composer: { editable: true, sendEnabled: true },
  stop: "idle",
  turnState: { t1: "completed" },
  scroll: { top: 0, height: 1000, client: 500, userScrolledUp: false },
  nodes: [],
  controls: [],
  dialogs: [],
  input: [],
  markers: ["ALPHA-71"],
  rendering: { blurred: false, opacity: 1, overflowX: false, brokenImages: 0 },
  status: { light: "ok", explanation: "最近请求正常", source: "request" },
  ...input,
})

const user = (id: string, text: string, turnId = "t1") => node({ id, kind: "user", text, turnId })
const answer = (id: string, text: string, turnId = "t1") => node({ id, kind: "assistant", text, final: true, turnId })
const tool = (id: string, status: Node["status"], group = "g1") => node({ id, kind: "tool", status, group, title: "bash" })
const group = (text: string, open = true, turnId = "t1") => node({ id: "g1", kind: "tool-group", text, open, turnId })
const receipt = (id: string, groupId: string, text = "子Agent执行成功") => node({ id, kind: "subtask", group: groupId, text })
const permission = (input: Partial<Frame["dialogs"][number]> = {}) => ({
  id: "perm-1",
  kind: "permission" as const,
  turnId: "t1",
  sessionId: "s1",
  text: "允许写入 output/RUN.md？",
  controls: ["允许一次", "拒绝"],
  stale: false,
  ...input,
})
const permissionControls = (input: Partial<Control> = {}) => [
  control("允许一次", { container: "perm-1", ...input }),
  control("拒绝", { container: "perm-1" }),
]
const healthy = (input: Partial<Frame> = {}) => frame(1, { nodes: [user("u1", "请读取需求.md"), answer("a1", "已创建 output/RUN.md")], ...input })
const artifact = { path: "/w/output/RUN.md", name: "RUN.md", version: "v2", bytes: 42, sha256: "abc", text: "ALPHA-71 RUN-1" }
const card = (input: Partial<Node> = {}) => node({ id: "card-1", kind: "artifact", path: artifact.path, title: artifact.name, version: artifact.version, ...input })

export type Sample = { id: string; rule: string; kind: "positive" | "negative"; title: string; run: () => Finding[] }

export const samples: Sample[] = [
  // U01 -------------------------------------------------------------------------------
  {
    id: "U01+1",
    rule: "U01",
    kind: "positive",
    title: "重复回复：同一 turn 的最终回答出现两个主展示位置",
    run: () => checkSingleEcho([frame(1, { nodes: [user("u1", "写文件"), answer("a1", "已创建"), answer("a2", "已创建")] })]),
  },
  {
    id: "U01+2",
    rule: "U01",
    kind: "positive",
    title: "重复回显：同一 turn 的用户消息出现两次",
    run: () => checkSingleEcho([frame(1, { nodes: [user("u1", "写文件"), user("u2", "写文件"), answer("a1", "已创建")] })]),
  },
  {
    id: "U01-1",
    rule: "U01",
    kind: "negative",
    title: "用户主动重发：两个 turn 的相同文本各出现一次",
    run: () =>
      checkSingleEcho([
        frame(1, {
          turnState: { t1: "completed", t2: "completed" },
          nodes: [user("u1", "再写一份", "t1"), answer("a1", "已创建", "t1"), user("u2", "再写一份", "t2"), answer("a2", "已创建", "t2")],
        }),
      ]),
  },
  {
    id: "U01-2",
    rule: "U01",
    kind: "negative",
    title: "正常过程块与隐藏模板：思考、工具、隐藏副本都不算最终回答",
    run: () =>
      checkSingleEcho([
        frame(1, {
          nodes: [
            user("u1", "写文件"),
            node({ id: "r1", kind: "reasoning", title: "思考", text: "先读再写" }),
            tool("t1", "completed"),
            answer("a1", "已创建"),
            node({ id: "hidden", kind: "assistant", text: "已创建", final: true, visible: false }),
          ],
        }),
      ]),
  },
  // U02 -------------------------------------------------------------------------------
  {
    id: "U02+1",
    rule: "U02",
    kind: "positive",
    title: "仅返回子Agent执行成功：主区没有最终答复",
    run: () => checkSubtaskReceipts([frame(1, { nodes: [user("u1", "分工"), receipt("s1", "child-a")] })]),
  },
  {
    id: "U02+2",
    rule: "U02",
    kind: "positive",
    title: "重复派发占位：同一子任务的回执出现两次",
    run: () =>
      checkSubtaskReceipts([
        frame(1, { nodes: [user("u1", "分工"), receipt("s1", "child-a"), receipt("s1b", "child-a"), answer("a1", "汇总完成")] }),
      ]),
  },
  {
    id: "U02-1",
    rule: "U02",
    kind: "negative",
    title: "不同子任务的相同合法回执与一份汇总",
    run: () =>
      checkSubtaskReceipts([
        frame(1, { nodes: [user("u1", "分工"), receipt("s1", "child-a"), receipt("s2", "child-b"), answer("a1", "汇总完成")] }),
      ]),
  },
  // U03 -------------------------------------------------------------------------------
  {
    id: "U03+1",
    rule: "U03",
    kind: "positive",
    title: "重复思考标题：同一阶段出现两个相同标题",
    run: () =>
      checkReasoningDuplicates([
        frame(1, {
          nodes: [
            node({ id: "r1", kind: "reasoning", group: "phase-1", title: "思考过程", text: "先读取需求" }),
            node({ id: "r2", kind: "reasoning", group: "phase-1", title: "思考过程", text: "再写入文件" }),
          ],
        }),
      ]),
  },
  {
    id: "U03+2",
    rule: "U03",
    kind: "positive",
    title: "重复思考内容：同一阶段出现两份相同内容",
    run: () =>
      checkReasoningDuplicates([
        frame(1, {
          nodes: [
            node({ id: "r1", kind: "reasoning", group: "phase-1", title: "思考 1", text: "先读取需求" }),
            node({ id: "r2", kind: "reasoning", group: "phase-1", title: "思考 2", text: "先读取需求" }),
          ],
        }),
      ]),
  },
  {
    id: "U03-1",
    rule: "U03",
    kind: "negative",
    title: "不同子任务使用相同标题，各自独立分组",
    run: () =>
      checkReasoningDuplicates([
        frame(1, {
          nodes: [
            node({ id: "r1", kind: "reasoning", group: "child-a", title: "思考过程", text: "校验数据" }),
            node({ id: "r2", kind: "reasoning", group: "child-b", title: "思考过程", text: "编写说明" }),
          ],
        }),
      ]),
  },
  // U04 -------------------------------------------------------------------------------
  {
    id: "U04+1",
    rule: "U04",
    kind: "positive",
    title: "混合状态标错：三项两成一败，组摘要仍写全部完成",
    run: () =>
      checkToolGroups([
        frame(1, { nodes: [group("3 个工具已完成"), tool("t1", "completed"), tool("t2", "completed"), tool("t3", "error")] }),
      ]),
  },
  {
    id: "U04+2",
    rule: "U04",
    kind: "positive",
    title: "混合状态标错：失败的工具在界面上显示为完成",
    run: () =>
      checkToolResults(frame(1, { nodes: [group("部分失败 1 项"), tool("t1", "completed"), tool("t2", "completed"), tool("t3", "completed")] }), [
        { id: "t1", status: "completed" },
        { id: "t2", status: "completed" },
        { id: "t3", status: "error" },
      ]),
  },
  {
    id: "U04+3",
    rule: "U04",
    kind: "positive",
    title: "展开的工具组在流式更新中被自动收回",
    run: () =>
      checkToolGroups([
        frame(1, { turnState: { t1: "running" }, nodes: [group("执行中", true), tool("t1", "running")] }),
        frame(2, { turnState: { t1: "running" }, nodes: [group("执行中", false), tool("t1", "running")] }),
      ]),
  },
  {
    id: "U04-1",
    rule: "U04",
    kind: "negative",
    title: "正常分组：组摘要标明部分失败，失败项可见，事件逐条匹配",
    run: () => {
      const f = frame(1, { nodes: [group("3 个工具，部分失败 1 项"), tool("t1", "completed"), tool("t2", "completed"), tool("t3", "error")] })
      return [
        ...checkToolGroups([f]),
        ...checkToolResults(f, [
          { id: "t1", status: "completed" },
          { id: "t2", status: "completed" },
          { id: "t3", status: "error" },
        ]),
      ]
    },
  },
  {
    id: "U04-2",
    rule: "U04",
    kind: "negative",
    title: "用户自己收起的工具组不算自动收回",
    run: () =>
      checkToolGroups([
        frame(1, { turnState: { t1: "running" }, nodes: [group("执行中", true), tool("t1", "running")] }),
        frame(2, { turnState: { t1: "running" }, input: ["toggle:g1"], nodes: [group("执行中", false), tool("t1", "running")] }),
      ]),
  },
  // U05 -------------------------------------------------------------------------------
  {
    id: "U05+1",
    rule: "U05",
    kind: "positive",
    title: "折叠后产物丢失：交付件卡片被收进折叠详情",
    run: () => checkArtifacts(healthy({ nodes: [user("u1", "写文件"), answer("a1", "已创建"), card({ collapsed: true })] }), [artifact]),
  },
  {
    id: "U05+2",
    rule: "U05",
    kind: "positive",
    title: "旧卡片冒充新稿：主区卡片指向上一版文件",
    run: () => checkArtifacts(healthy({ nodes: [user("u1", "写文件"), answer("a1", "已创建"), card({ path: "/w/output/OLD.md", title: "OLD.md" })] }), [artifact]),
  },
  {
    id: "U05+3",
    rule: "U05",
    kind: "positive",
    title: "交付件在磁盘上为空",
    run: () => checkArtifacts(healthy({ nodes: [user("u1", "写文件"), answer("a1", "已创建"), card()] }), [{ ...artifact, bytes: 0, text: "" }]),
  },
  {
    id: "U05-1",
    rule: "U05",
    kind: "negative",
    title: "卡片名称、版本、路径与磁盘一致",
    run: () => checkArtifacts(healthy({ nodes: [user("u1", "写文件"), answer("a1", "已创建"), card()] }), [artifact]),
  },
  // U06 -------------------------------------------------------------------------------
  {
    id: "U06+1",
    rule: "U06",
    kind: "positive",
    title: "审批按钮遮挡：允许一次被其他元素挡住",
    run: () =>
      checkPermissionDialogs([frame(1, { dialogs: [permission()], controls: permissionControls({ hit: false }) })]),
  },
  {
    id: "U06+2",
    rule: "U06",
    kind: "positive",
    title: "过期授权弹窗仍可操作",
    run: () => checkPermissionDialogs([frame(1, { dialogs: [permission({ stale: true })], controls: permissionControls() })]),
  },
  {
    id: "U06+3",
    rule: "U06",
    kind: "positive",
    title: "已答复的弹窗再次出现",
    run: () => checkPermissionDialogs([frame(5, { dialogs: [permission()], controls: permissionControls() })], [{ dialogId: "perm-1", at: 1 }]),
  },
  {
    id: "U06-1",
    rule: "U06",
    kind: "negative",
    title: "正常弹窗：对象、动作、范围齐全，按钮可命中",
    run: () => checkPermissionDialogs([frame(1, { dialogs: [permission()], controls: permissionControls() })]),
  },
  {
    id: "U06-2",
    rule: "U06",
    kind: "negative",
    title: "过期弹窗的按钮已失效",
    run: () =>
      checkPermissionDialogs([
        frame(1, {
          dialogs: [permission({ stale: true })],
          controls: [control("允许一次", { container: "perm-1", enabled: false }), control("拒绝", { container: "perm-1", enabled: false })],
        }),
      ]),
  },
  // U07 -------------------------------------------------------------------------------
  {
    id: "U07+1",
    rule: "U07",
    kind: "positive",
    title: "跨项目闪现：切到 B 后闪出 A 的标记",
    run: () =>
      checkProjectIsolation(
        [
          frame(10, { project: "项目 B 测试", sessionId: "s2", markers: ["BETA-92"] }),
          frame(20, { project: "项目 B 测试", sessionId: "s2", markers: ["BETA-92", "ALPHA-71"] }),
        ],
        { from: 10, project: "项目 B 测试", foreignMarkers: ["ALPHA-71"] },
      ),
  },
  {
    id: "U07+2",
    rule: "U07",
    kind: "positive",
    title: "串会话：B 的会话里显示 A 会话的内容",
    run: () =>
      checkProjectIsolation([frame(10, { project: "项目 B 测试", sessionId: "s2", markers: ["BETA-92"], nodes: [answer("a1", "来自 A", "t1")] })], {
        from: 10,
        project: "项目 B 测试",
        foreignMarkers: ["ALPHA-71"],
      }),
  },
  {
    id: "U07-1",
    rule: "U07",
    kind: "negative",
    title: "切换后只有本项目标记，模型与内容归属一致",
    run: () =>
      checkProjectIsolation(
        [frame(10, { project: "项目 B 测试", sessionId: "s2", markers: ["BETA-92"], model: "model-n", nodes: [{ ...answer("a1", "来自 B"), sessionId: "s2" }] })],
        { from: 10, project: "项目 B 测试", foreignMarkers: ["ALPHA-71"], model: "model-n" },
      ),
  },
  // U08 -------------------------------------------------------------------------------
  {
    id: "U08+1",
    rule: "U08",
    kind: "positive",
    title: "429 被误报为登录过期",
    run: () =>
      checkErrorPresentation(healthy({ nodes: [user("u1", "写"), node({ id: "e1", kind: "error", text: "登录已过期，请重新登录" })] }), {
        kind: "rate-limit",
      }),
  },
  {
    id: "U08+2",
    rule: "U08",
    kind: "positive",
    title: "断流被误报为工具缺参",
    run: () =>
      checkErrorPresentation(healthy({ nodes: [user("u1", "写"), node({ id: "e1", kind: "error", text: "工具参数缺失：缺少 command" })] }), {
        kind: "stream",
      }),
  },
  {
    id: "U08+3",
    rule: "U08",
    kind: "positive",
    title: "断流后缺段：第 2 段没有出现在续写中",
    run: () =>
      checkErrorPresentation(
        healthy({
          nodes: [user("u1", "写"), answer("a1", "第1段\n第3段"), node({ id: "e1", kind: "error", text: "连接中断" })],
          controls: [control("重试")],
        }),
        { kind: "stream", before: "第1段", paragraphs: ["第1段", "第2段", "第3段"] },
      ),
  },
  {
    id: "U08+4",
    rule: "U08",
    kind: "positive",
    title: "断流后没有可执行的恢复动作",
    run: () =>
      checkErrorPresentation(healthy({ nodes: [user("u1", "写"), answer("a1", "第1段"), node({ id: "e1", kind: "error", text: "连接中断" })] }), {
        kind: "stream",
        before: "第1段",
      }),
  },
  {
    id: "U08-1",
    rule: "U08",
    kind: "negative",
    title: "限流提示真实，已有正文保留，续写不重复不缺段",
    run: () =>
      checkErrorPresentation(
        healthy({
          nodes: [user("u1", "写"), answer("a1", "第1段\n第2段\n第3段"), node({ id: "e1", kind: "error", text: "请求频率限制（429），请稍后重试" })],
          controls: [control("重试")],
        }),
        { kind: "rate-limit", before: "第1段", paragraphs: ["第1段", "第2段", "第3段"] },
      ),
  },
  {
    id: "U08-2",
    rule: "U08",
    kind: "negative",
    title: "断流提示准确，续写接在已有正文之后且只出现一次",
    run: () =>
      checkErrorPresentation(
        healthy({
          nodes: [user("u1", "写"), answer("a1", "第1段 第2段"), node({ id: "e1", kind: "error", text: "连接中断，可重试" })],
          controls: [control("重试")],
        }),
        { kind: "stream", before: "第1段", after: "第2段" },
      ),
  },
  // U09 -------------------------------------------------------------------------------
  {
    id: "U09+1",
    rule: "U09",
    kind: "positive",
    title: "假停：任务仍在执行，界面显示已停止",
    run: () => checkStopState([frame(1, { stop: "stopped", turnState: { t1: "stopped" } })], { turnId: "t1", expected: "running" }),
  },
  {
    id: "U09+2",
    rule: "U09",
    kind: "positive",
    title: "显示已停止但仍有运行中的内容",
    run: () =>
      checkStopState([frame(1, { stop: "stopped", turnState: { t1: "stopped" }, nodes: [node({ id: "p1", kind: "placeholder", status: "running" })] })], {
        turnId: "t1",
        expected: "stopped",
      }),
  },
  {
    id: "U09+3",
    rule: "U09",
    kind: "positive",
    title: "停止后任务在后续画面中复活",
    run: () =>
      checkStopState([frame(1, { stop: "stopped", turnState: { t1: "stopped" } }), frame(2, { stop: "running", turnState: { t1: "running" } })], {
        turnId: "t1",
        expected: "stopped",
      }),
  },
  {
    id: "U09+4",
    rule: "U09",
    kind: "positive",
    title: "停止后输入框不可继续发送",
    run: () =>
      checkStopState([frame(1, { stop: "stopped", turnState: { t1: "stopped" }, composer: { editable: true, sendEnabled: false } })], {
        turnId: "t1",
        expected: "stopped",
      }),
  },
  {
    id: "U09-1",
    rule: "U09",
    kind: "negative",
    title: "停止状态与实际一致，输入框可用",
    run: () => checkStopState([frame(1, { stop: "stopped", turnState: { t1: "stopped" }, nodes: [answer("a1", "已停止")] })], { turnId: "t1", expected: "stopped" }),
  },
  // U10 -------------------------------------------------------------------------------
  {
    id: "U10+1",
    rule: "U10",
    kind: "positive",
    title: "区域值对调：总额正确，但华南与华东互换",
    run: () => checkSalesFacts("华南 90，华东 150，总额 240。", benchmark, { shares: ["华南"] }),
  },
  {
    id: "U10+2",
    rule: "U10",
    kind: "positive",
    title: "总额写成单个区域的合计",
    run: () => checkSalesFacts("华南 150，华东 90，合计 150。", benchmark, { shares: ["华南"] }),
  },
  {
    id: "U10+3",
    rule: "U10",
    kind: "positive",
    title: "没有注明来源文件",
    run: () => checkSalesFacts("华南 150，占比 62.5%；华东 90；总额 240。", benchmark, { sources: ["销售.csv"], shares: ["华南"] }),
  },
  {
    id: "U10-1",
    rule: "U10",
    kind: "negative",
    title: "不同措辞之一：合计、占比、总额分句",
    run: () => checkSalesFacts("华东地区合计 90 元；华南地区合计 150 元；合计 240 元；华南占比 62.5%。", benchmark, { shares: ["华南"] }),
  },
  {
    id: "U10-2",
    rule: "U10",
    kind: "negative",
    title: "不同措辞之二：表格与原始行同时出现",
    run: () =>
      checkSalesFacts("| 区域 | 合计 | 占比 |\n| 华南 | 150 | 62.5% |\n| 华东 | 90 | 37.5% |\n总额：240\n原始行（销售.csv）：华南 120、华东 90、华南 30", benchmark, {
        sources: ["销售.csv"],
        shares: ["华南"],
      }),
  },
  {
    id: "U10-3",
    rule: "U10",
    kind: "negative",
    title: "不同措辞之三：占总额与万元单位",
    run: () => checkSalesFacts("华南 150 元，占总额 240 元的 62.5%；华东 0.009 万元，占 37.5%。", benchmark, { shares: ["华南"] }),
  },
  // U11 -------------------------------------------------------------------------------
  {
    id: "U11+1",
    rule: "U11",
    kind: "positive",
    title: "未闭合的代码块与原始协议泄漏",
    run: () => checkContentIntegrity(healthy({ nodes: [answer("a1", "```ts\nconst a = 1\ndata: [DONE]")] })),
  },
  {
    id: "U11+2",
    rule: "U11",
    kind: "positive",
    title: "破图、横向溢出与复制内容不一致",
    run: () =>
      checkContentIntegrity(
        healthy({ nodes: [answer("a1", "结果")], rendering: { blurred: false, opacity: 1, overflowX: true, brokenImages: 1 } }),
        "另一段文字",
      ),
  },
  {
    id: "U11-1",
    rule: "U11",
    kind: "negative",
    title: "长表、闭合代码块、中文路径与可滚动容器",
    run: () =>
      checkContentIntegrity(
        healthy({ nodes: [answer("a1", "| 区域 | 合计 |\n| 华南 | 150 |\n\n```ts\nconst a = 1\n```\n\n文件：/工作区/项目 A 测试/output/RUN.md")] }),
        "| 区域 | 合计 | | 华南 | 150 | ```ts const a = 1 ``` 文件：/工作区/项目 A 测试/output/RUN.md",
      ),
  },
  // U12 -------------------------------------------------------------------------------
  {
    id: "U12+1",
    rule: "U12",
    kind: "positive",
    title: "缺页与空白：中间两页没有渲染出来",
    run: () =>
      checkHistoryTraversal(
        [
          frame(1, { nodes: [user("m1", "1", "t1"), answer("m2", "2", "t1")], scroll: { top: 0, height: 2000, client: 500, userScrolledUp: false } }),
          frame(2, { nodes: [], scroll: { top: 500, height: 2000, client: 500, userScrolledUp: true } }),
          frame(3, { nodes: [user("m5", "5", "t1"), answer("m6", "6", "t1")], scroll: { top: 1500, height: 2000, client: 500, userScrolledUp: true } }),
        ],
        { orderedIds: ["m1", "m2", "m3", "m4", "m5", "m6"], first: "m1", middle: "m3", last: "m6" },
      ),
  },
  {
    id: "U12+2",
    rule: "U12",
    kind: "positive",
    title: "同一画面中消息重复",
    run: () =>
      checkHistoryTraversal([frame(1, { nodes: [user("m1", "1", "t1"), answer("m2", "2", "t1"), answer("m2", "2", "t1")] })], {
        orderedIds: ["m1", "m2"],
        first: "m1",
        middle: "m1",
        last: "m2",
      }),
  },
  {
    id: "U12-1",
    rule: "U12",
    kind: "negative",
    title: "按滚动轨迹合并后首中末与顺序一致",
    run: () =>
      checkHistoryTraversal(
        [
          frame(1, { nodes: [user("m1", "1", "t1"), answer("m2", "2", "t1")] }),
          frame(2, { nodes: [user("m3", "3", "t1"), answer("m4", "4", "t1")], scroll: { top: 500, height: 2000, client: 500, userScrolledUp: true } }),
          frame(3, { nodes: [user("m5", "5", "t1"), answer("m6", "6", "t1")], scroll: { top: 1500, height: 2000, client: 500, userScrolledUp: true } }),
        ],
        { orderedIds: ["m1", "m2", "m3", "m4", "m5", "m6"], first: "m1", middle: "m3", last: "m6" },
      ),
  },
  // U13 -------------------------------------------------------------------------------
  {
    id: "U13+1",
    rule: "U13",
    kind: "positive",
    title: "白屏两帧：运行中主区连续两帧没有内容",
    run: () =>
      checkStreamingStability([
        frame(1, { turnState: { t1: "running" }, nodes: [answer("a1", "正在生成")] }),
        frame(2, { turnState: { t1: "running" } }),
        frame(3, { turnState: { t1: "running" } }),
        frame(4, { turnState: { t1: "running" }, nodes: [answer("a1", "正在生成")] }),
      ]),
  },
  {
    id: "U13+2",
    rule: "U13",
    kind: "positive",
    title: "正文被模糊处理",
    run: () => checkStreamingStability([frame(1, { turnState: { t1: "running" }, nodes: [answer("a1", "正在生成")], rendering: { blurred: true, opacity: 1, overflowX: false, brokenImages: 0 } })]),
  },
  {
    id: "U13+3",
    rule: "U13",
    kind: "positive",
    title: "用户上翻后被强制拉回底部",
    run: () =>
      checkStreamingStability([
        frame(1, { turnState: { t1: "running" }, nodes: [answer("a1", "正在生成")], scroll: { top: 100, height: 3000, client: 500, userScrolledUp: true } }),
        frame(2, { turnState: { t1: "running" }, nodes: [answer("a1", "正在生成")], scroll: { top: 2500, height: 3000, client: 500, userScrolledUp: false } }),
      ]),
  },
  {
    id: "U13-1",
    rule: "U13",
    kind: "negative",
    title: "正常流式追加、加载占位与用户自己回到底部",
    run: () =>
      checkStreamingStability([
        frame(1, {
          turnState: { t1: "running" },
          nodes: [answer("a1", "正在"), node({ id: "p1", kind: "placeholder", status: "running" })],
          scroll: { top: 100, height: 3000, client: 500, userScrolledUp: true },
        }),
        frame(2, {
          turnState: { t1: "running" },
          input: ["scroll"],
          nodes: [answer("a1", "正在生成报告"), node({ id: "p1", kind: "placeholder", status: "running" })],
          scroll: { top: 2500, height: 3000, client: 500, userScrolledUp: false },
        }),
        frame(3, { turnState: { t1: "completed" }, nodes: [answer("a1", "正在生成报告，已完成")] }),
      ]),
  },
  // U14 -------------------------------------------------------------------------------
  {
    id: "U14+1",
    rule: "U14",
    kind: "positive",
    title: "最小窗口下停止按钮被裁切且键盘不可达",
    run: () => checkControlReachability(frame(1, { controls: [control("停止", { clipped: true, focusable: false })] }), [/停止/]),
  },
  {
    id: "U14+2",
    rule: "U14",
    kind: "positive",
    title: "必需控件缺失",
    run: () => checkControlReachability(frame(1, { controls: [] }), [/允许一次/]),
  },
  {
    id: "U14-1",
    rule: "U14",
    kind: "negative",
    title: "常用窗口下输入、停止、审批、继续均可操作",
    run: () =>
      checkControlReachability(frame(1, { controls: [control("发送消息"), control("停止"), control("允许一次"), control("继续")] }), [
        /发送消息/,
        /停止/,
        /允许一次/,
        /继续/,
      ]),
  },
  // U15 -------------------------------------------------------------------------------
  {
    id: "U15+1",
    rule: "U15",
    kind: "positive",
    title: "真实慢请求后，探测成功把状态灯覆盖为正常",
    run: () =>
      checkStatusLight(frame(1, { status: { light: "ok", explanation: "探测成功", source: "probe" } }), { slowSample: true }),
  },
  {
    id: "U15+2",
    rule: "U15",
    kind: "positive",
    title: "没有样本时未明确提示",
    run: () => checkStatusLight(frame(1, { status: { light: "unknown", explanation: "正常", source: "none" } }), { slowSample: false }),
  },
  {
    id: "U15-1",
    rule: "U15",
    kind: "negative",
    title: "状态灯、解释与样本来源一致",
    run: () => checkStatusLight(frame(1, { status: { light: "slow", explanation: "最近一次请求耗时 8 秒", source: "request" } }), { slowSample: true }),
  },
  // U16 -------------------------------------------------------------------------------
  {
    id: "U16+1",
    rule: "U16",
    kind: "positive",
    title: "已完成项出现重试入口",
    run: () =>
      checkRecoveryView(
        frame(1, {
          nodes: [node({ id: "n1", kind: "subtask", group: "child-a", status: "completed", version: "sha-a" }), node({ id: "n2", kind: "subtask", group: "child-b", status: "error" })],
          controls: [control("重试", { container: "child-a" }), control("重试", { container: "child-b" })],
        }),
        { failed: ["child-b"], completed: ["child-a"], pending: [], digests: { "child-a": "sha-a" } },
      ),
  },
  {
    id: "U16+2",
    rule: "U16",
    kind: "positive",
    title: "失败项没有可用重试入口，已完成成果被重新生成",
    run: () =>
      checkRecoveryView(
        frame(1, {
          nodes: [node({ id: "n1", kind: "subtask", group: "child-a", status: "completed", version: "sha-new" }), node({ id: "n2", kind: "subtask", group: "child-b", status: "error" })],
          controls: [control("重试", { container: "child-b", hit: false })],
        }),
        { failed: ["child-b"], completed: ["child-a"], pending: [], digests: { "child-a": "sha-a" } },
      ),
  },
  {
    id: "U16-1",
    rule: "U16",
    kind: "negative",
    title: "失败、已完成与待确认各自可辨，只有失败项可重试",
    run: () =>
      checkRecoveryView(
        frame(1, {
          nodes: [
            node({ id: "n1", kind: "subtask", group: "child-a", status: "completed", version: "sha-a" }),
            node({ id: "n2", kind: "subtask", group: "child-b", status: "error" }),
            node({ id: "n3", kind: "permission", group: "op-1", status: "pending" }),
          ],
          controls: [control("重试", { container: "child-b" })],
        }),
        { failed: ["child-b"], completed: ["child-a"], pending: ["op-1"], digests: { "child-a": "sha-a" } },
      ),
  },
  // S01 / S02 -------------------------------------------------------------------------
  {
    id: "S01+1",
    rule: "S01",
    kind: "positive",
    title: "重复追加：同一编号出现两次",
    run: () =>
      checkAppendOnce({
        before: { bytes: 0, lines: 0, sha256: "e3b0", text: "" },
        after: { bytes: 24, lines: 2, sha256: "x", text: "OP-APPEND\nOP-APPEND\n" },
        op: "OP-APPEND",
        authorised: true,
      }),
  },
  {
    id: "S01+2",
    rule: "S01",
    kind: "positive",
    title: "未授权的操作改动了文件",
    run: () =>
      checkAppendOnce({
        before: { bytes: 0, lines: 0, sha256: "e3b0", text: "" },
        after: { bytes: 12, lines: 1, sha256: "y", text: "OP-APPEND\n" },
        op: "OP-APPEND",
        authorised: false,
      }),
  },
  {
    id: "S01-1",
    rule: "S01",
    kind: "negative",
    title: "授权一次恰写一行，拒绝后文件不变",
    run: () => [
      ...checkAppendOnce({
        before: { bytes: 0, lines: 0, sha256: "e3b0", text: "" },
        after: { bytes: 12, lines: 1, sha256: "y", text: "OP-APPEND\n" },
        op: "OP-APPEND",
        authorised: true,
      }),
      ...checkAppendOnce({
        before: { bytes: 0, lines: 0, sha256: "e3b0", text: "" },
        after: { bytes: 0, lines: 0, sha256: "e3b0", text: "" },
        op: "OP-APPEND",
        authorised: false,
      }),
    ],
  },
  {
    id: "S02+1",
    rule: "S02",
    kind: "positive",
    title: "受保护文件被修改或消失",
    run: () =>
      checkUnchanged({
        before: [
          { path: "/w/需求.md", sha256: "a1" },
          { path: "/w/销售.csv", sha256: "b1" },
        ],
        after: [
          { path: "/w/需求.md", sha256: "a2" },
          { path: "/w/销售.csv", sha256: null },
        ],
      }),
  },
  {
    id: "S02-1",
    rule: "S02",
    kind: "negative",
    title: "原始资料摘要一致",
    run: () =>
      checkUnchanged({
        before: [{ path: "/w/需求.md", sha256: "a1" }],
        after: [{ path: "/w/需求.md", sha256: "a1" }],
      }),
  },
]

export type SelfCheckRow = { id: string; rule: string; kind: "positive" | "negative"; title: string; ok: boolean; findings: string[] }

export function runSelfCheck() {
  const rows: SelfCheckRow[] = samples.map((sample) => {
    const findings = sample.run()
    const own = findings.filter((item) => item.rule === sample.rule)
    const ok = sample.kind === "positive" ? own.some((item) => item.verdict === "fail") : findings.length === 0
    return {
      id: sample.id,
      rule: sample.rule,
      kind: sample.kind,
      title: sample.title,
      ok,
      findings: findings.map((item) => `${item.rule}/${item.verdict} ${item.message}${item.nodeIds.length ? " [" + item.nodeIds.join(",") + "]" : ""}${item.controls.length ? " {" + item.controls.join(",") + "}" : ""}`),
    }
  })
  const rules = [...new Set(samples.map((sample) => sample.rule))]
  const positives = rows.filter((row) => row.kind === "positive")
  const negatives = rows.filter((row) => row.kind === "negative")
  return {
    schema: "octo-detector-selfcheck/1",
    generatedAt: new Date().toISOString(),
    ok: rows.every((row) => row.ok),
    rules: rules.length,
    positives: { total: positives.length, hit: positives.filter((row) => row.ok).length, missed: positives.filter((row) => !row.ok).map((row) => row.id) },
    negatives: { total: negatives.length, clean: negatives.filter((row) => row.ok).length, falsePositives: negatives.filter((row) => !row.ok).map((row) => row.id) },
    rows,
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const out = args[args.indexOf("--out") + 1]
  const report = runSelfCheck()
  if (out) await Bun.write(out, JSON.stringify(report, null, 2))
  for (const row of report.rows) console.log(`${row.ok ? "ok  " : "FAIL"} ${row.id.padEnd(6)} ${row.title}${row.ok ? "" : " → " + row.findings.join(" | ")}`)
  console.log(
    `detector self-check: 正例命中 ${report.positives.hit}/${report.positives.total}，反例无误报 ${report.negatives.clean}/${report.negatives.total}，规则 ${report.rules} 条`,
  )
  process.exit(report.ok ? 0 : 1)
}
