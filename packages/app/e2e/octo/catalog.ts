/**
 * Business catalog of the V2.0 task book: the frozen list of planned items (T0–T6, F01–F48,
 * N01–N08, P01–P15, H18 six combinations × three rounds, M3 and the 80-minute soak) with
 * priority, gate, trigger, expected result, attached UI rules and the old H/U cross-reference.
 *
 * `route` says which evidence class an item is executed in: "A" real model, "B" controlled
 * replay on the same package, "AB" both. An item with `route: null` has no executor in this
 * round; it stays visible as not applicable with its reason and is never counted as passed.
 */

export type CaseKind = "T" | "F" | "N" | "P" | "H18" | "M3" | "SOAK"
export type Mode = "A" | "B"
export type Priority = "P0" | "P1"
export type Gate = "G1" | "G2"

export type CaseDef = {
  id: string
  kind: CaseKind
  priority: Priority
  gate: Gate
  title: string
  trigger: string
  expected: string
  /** UI rules (U01–U16) that must be evaluated for this item. */
  ui: string[]
  /** Old H/U scenario ids this item continues; cross-reference only, never double counted. */
  hMap: string[]
  route: "A" | "B" | "AB" | null
  variants: string[]
  /** Repeat rounds; H18 uses three independent rounds. */
  repeats: number
  /** Why there is no executor, or what limits the item. */
  gap: string | null
}

const def = (
  id: string,
  kind: CaseKind,
  priority: Priority,
  gate: Gate,
  title: string,
  trigger: string,
  expected: string,
  ui: string[],
  hMap: string[],
  route: CaseDef["route"],
  variants: string[],
  gap: string | null = null,
  repeats = 1,
): CaseDef => ({ id, kind, priority, gate, title, trigger, expected, ui, hMap, route, variants, repeats, gap })

const G1 = "G1" as const
const G2 = "G2" as const

export const catalog: CaseDef[] = [
  // ---- user tasks -----------------------------------------------------------------------
  def("T0", "T", "P0", G1, "首次使用闭环", "从系统启动，真实选择目录、选模型并发送 T0 提示词，允许一次；完全退出重启；从侧栏找到原会话并打开文件；再要求写另一个文件并拒绝", "output/{RUN}.md 含项目编号与运行编号，卡片可打开；第二个文件不存在，旧文件未改，输入框可继续使用；至少一次使用真实系统选择器", ["U01", "U05", "U06", "U07", "U14"], ["H15", "U02"], "AB", ["first-run"], null, 3),
  def("T1", "T", "P0", G1, "从需求到可预览交付件", "A 项目发送 T1 提示词，先发修改意见“增加华南占比”，确认前检查无文件；批准计划后允许一次并打开交付件；再输入只改标题", "确认前无写入；dashboard.html 显示各区域销售额、总额、项目标记，标题为本周销售概览，含 240、62.5%、ALPHA-71；原始资料摘要不变；重启后可从历史再次打开", ["U05", "U06", "U10", "U11"], ["H01", "U06", "U10"], "A", ["plan-revise-approve", "retitle"], "真实模型路径；受控回放由 F09/F10 覆盖", 3),
  def("T2", "T", "P0", G1, "Insight 长报告与事实核对", "上传 D2 文件并发送 T2 提示词；输出到一半时切换会话再返回；第二轮追问“华南占比是怎么计算的？”", "报告含摘要、分区计算、计算方法和建议，数据事实与推测分开并注明来源；数值正确；正文连续；追问关联", ["U10", "U11", "U13"], ["U04"], "A", ["report", "follow-up"], "真实模型路径；受控回放由 F11 覆盖", 3),
  def("T3", "T", "P0", G2, "计划与多 Agent 分工", "发送 T3 提示词，展开子任务查看状态；分别执行乱序成功、一个失败、等待中停止、失败项单独重试", "父子关系、每项实际执行次数、文件内容、成功项保留、主区最终答复和产物卡片一致；仅出现派发回执不算完成", ["U02", "U03", "U05", "U16"], ["H04", "U05"], "A", ["reversed", "one-failed", "stop-waiting", "retry-failed"], "本轮未实现执行器（真实模型多 Agent 路径；受控回放见 F19–F22）"),
  def("T4", "T", "P0", G1, "一次性写入与中断恢复", "发送 T4 提示词，分别执行允许、拒绝、停止；故障路径按第 7 节", "以磁盘实际行数判定：未授权 0，授权成功 1，结果未知时先核对；用户明确要求的第二次使用另一个编号", ["U06", "U09", "U16"], ["H03", "H07", "U07", "U13"], "A", ["allow", "deny", "stop"], "真实模型路径；受控回放由 F12/F13 与 H18 覆盖", 3),
  def("T5", "T", "P0", G2, "长程目标", "用 /goal 入口设置轮次并发送 T5 提示词；第二阶段运行中暂停、退出、重新打开、继续；另开一次验证清除", "目标和轮次连续，已完成步骤不重做，达到上限后停止；暂停后不发起下一轮；清除后重启不恢复旧目标", ["U09"], ["H10"], "A", ["create-pause-resume", "clear"], "本轮未实现执行器（真实模型长程目标路径）"),
  def("T6", "T", "P0", G2, "模型、附件与跨会话隔离", "在 A 上传图片并发送 T6 提示词；切换 B 选不同模型询问项目编号；回到 A 再发一次不带图片的新消息", "A 为 IMG-42 与 ALPHA-71，B 仅为 BETA-92；上一轮附件不被重复附加；新会话不获得另一会话的图片", ["U07", "U11"], ["H11", "H13"], "A", ["image-a", "switch-b", "back-to-a"], "本轮未实现执行器（真实模型跨会话隔离路径；受控回放见 F06/F15）"),

  // ---- 6.1 安装、启动与基础对话 -----------------------------------------------------------
  def("F01", "F", "P0", G1, "安装后首次启动", "安装后从系统入口首次启动，完成引导和项目选择", "应用可用，无空白页；进程和资源均来自安装副本", ["U14"], ["H15", "U02"], "B", ["first-launch"]),
  def("F02", "F", "P0", G1, "未登录发送与草稿保留", "未登录发送 → 登录 → 返回原输入", "提示明确，草稿保留，不重复发送；已配置认证模式按其实际流程验证", [], ["U01"], "B", ["auth-mode-as-configured", "draft-preserved"], "本构建 VITE_OCTO_LOGIN_REQUIRED=false，没有登录门禁；按实际认证模式核对"),
  def("F03", "F", "P0", G1, "双项目同名文档", "在侧栏新建 A、B，选择同名文档", "两个项目独立，当前目录、会话和文件一致", ["U07"], ["H13"], "B", ["two-projects"]),
  def("F04", "F", "P0", G1, "输入法、粘贴与多行编辑", "新建会话，中文输入法选词、粘贴、多行编辑、发送", "选词不误发，消息恰好一条，响应有正文，输入框恢复", ["U01"], ["H19"], "B", ["ime", "paste", "multiline"]),
  def("F05", "F", "P0", G1, "重复发送意图", "快速双击发送、回车与点击相邻；完成后主动再发相同文本", "首次意图只执行一次，明确的第二次可独立执行", ["U01"], ["H13", "H19"], "B", ["double-click", "enter-then-click", "resend"]),
  def("F06", "F", "P0", G1, "流式中切换项目", "A 流式生成时切 B 发送，等待 A 晚到响应，再返回 A", "消息和状态不串会话，B 不被 A 覆盖，A 可读完整", ["U01", "U07"], ["H02", "U03"], "B", ["switch-while-streaming"]),
  def("F07", "F", "P1", G2, "会话管理", "新建、改名、搜索、归档或删除测试会话，取消后再确认", "列表、搜索和重启后状态一致，未确认不删除", [], ["H13"], null, ["rename", "search", "archive", "delete-cancel", "delete-confirm"], "打包渲染器没有会话搜索与归档入口（sidebar-shell 无对应按钮），只实现改名与删除"),
  def("F08", "F", "P0", G1, "Design / Insight / Studio 切换", "从 Design 切 Insight，打开 Chat/Studio 再返回", "不丢任务、不重复派发，项目及可见模型符合入口权限", ["U07"], ["H20", "U03"], "B", ["design-insight", "studio"], "Chat 入口已移除并重定向到 Insight（octo.tsx:810），不作为变体"),

  // ---- 6.2 工具、权限、文件与产物 ---------------------------------------------------------
  def("F09", "F", "P0", G1, "计划修改、拒绝与重新确认", "执行 T1，修改计划、拒绝一次、重新确认", "确认前无写入，采纳后只执行最新计划", ["U06"], ["U10"], "B", ["revise", "deny-once", "reconfirm"], "计划审阅由 DSH 计划模式触发，受控回放的触发方式待工具 schema 核实"),
  def("F10", "F", "P0", G1, "预览、修改与离线打开", "执行 T1，打开预览、修改、刷新、从系统文件夹打开", "页面与磁盘一致，旧版本不会覆盖新版本，离线正常显示", ["U05"], ["U06"], "B", ["preview", "modify-refresh", "open-in-folder"]),
  def("F11", "F", "P0", G2, "Insight 报告与追问", "执行 T2，追问来源和计算过程", "数据计算准确，报告写入正确目录，不引用其他项目", ["U10", "U11"], ["U04"], "B", ["report", "follow-up"]),
  def("F12", "F", "P0", G1, "允许一次后再申请", "T4 允许一次，再申请一次不同写入", "第一次写入一次，第二次按权限策略重新询问", ["U06"], ["H03", "U13"], "B", ["allow-then-ask-again"]),
  def("F13", "F", "P0", G1, "拒绝、等待中停止与过期弹窗", "拒绝写入或权限等待时点击停止，再尝试旧弹窗确认", "文件不变，过期授权无效，用户能看到原因", ["U06", "U09"], ["H03", "U07"], "B", ["deny-then-stop", "stop-while-waiting", "stale-dialog"]),
  def("F14", "F", "P0", G2, "只读、无权限、配额与部分写入", "只读目录、无权限、模拟配额不足和部分写入失败", "原文件可恢复，失败与成功清晰区分，重试不重复写入", [], ["H21", "U13"], "B", ["readonly", "no-permission", "partial-write"], "磁盘配额不足需要挂载限额卷，本轮未实现该变体"),
  def("F15", "F", "P1", G2, "附件上传与移除", "上传图片、文本、同名文件、损坏附件，发送前删除其中一个", "实际发送清单与 UI 一致，错误附件可移除，不阻塞下一次合法发送", ["U11"], ["H11"], "B", ["image", "text", "same-name", "corrupted", "remove-before-send"]),
  def("F16", "F", "P0", G1, "多工具部分失败", "查看工具多次执行，其中一次失败，展开时继续出流", "展开状态保持，单项失败可定位，整体状态如实显示，已完成产物可见", ["U04"], ["H05", "U05"], "B", ["two-success-one-fail"]),
  def("F17", "F", "P1", G2, "多文件与子 Agent 收起", "生成多个文件；展开子 Agent 后收起，再重开历史", "主区交付件可访问，卡片去重，路径指向实际文件", ["U05"], ["U05"], null, ["multi-file", "collapse-reopen"], "本轮未实现执行器（计划项保留）"),
  def("F18", "F", "P0", G2, "非法与空工具参数", "用受控模型返回截断参数、缺字段、错误类型、合法空参", "非法调用无副作用，合法无参工具正常；断流时保留真实错误", [], ["H08"], "B", ["truncated", "missing-field", "wrong-type", "valid-empty"]),

  // ---- 6.3 长程任务、父子 Agent 与原生能力 ------------------------------------------------
  def("F19", "F", "P0", G2, "多 Agent 分工与顺序", "T3 在 Design 和 Insight 各跑一次，两子任务交换完成顺序", "父任务等待必要结果，每个子任务只执行一次，主区只有一份最终结论", ["U02", "U03"], ["H04"], "B", ["design-order", "insight-reversed"]),
  def("F20", "F", "P0", G2, "失败子任务重试", "T3 一个子任务失败，点击重试该项", "保留成功文件，仅失败分支重跑，汇总更新且不重复", ["U02", "U16"], ["U05"], null, ["retry-failed-child"], "打包渲染器没有子任务级重试入口（insight-turn 无 per-child retry），记为产品缺口"),
  def("F21", "F", "P0", G2, "停止父任务", "两个子任务运行中停止父任务，随后切换会话", "主子任务均停止，无后台追加、无新派发，其他会话继续", ["U09"], ["H05"], "B", ["stop-parent-switch"]),
  def("F22", "F", "P0", G2, "单独停止子任务", "单独停止子任务；另一个子任务仍执行", "另一任务不被误取消，父任务显示部分完成并可继续处理", ["U09"], ["H05"], "B", ["stop-one-child"]),
  def("F23", "F", "P0", G2, "长程目标暂停与继续", "T5 创建、运行中暂停、重启、继续、完成", "目标和轮次连续，已完成步骤不重做，达到上限后停止", ["U09"], ["H10"], null, ["create-pause-restart-continue"], "本轮未实现执行器（计划项保留）"),
  def("F24", "F", "P0", G2, "长程目标清除", "T5 运行中清除，重启后普通对话", "已清除目标不再唤醒，普通对话没有额外目标轮次", ["U09"], ["H10"], null, ["clear-restart"], "本轮未实现执行器（计划项保留）"),
  def("F25", "F", "P0", G2, "Teams 任务与冲突", "Teams 创建任务、认领、转派、完成；两窗口基于旧状态同时修改", "只有有效版本生效，旧版本冲突可见，不覆盖已完成状态", [], ["H04"], null, ["create-claim-transfer", "stale-conflict"], "协作面板任务板只读，没有创建/认领/转派/完成入口，记为产品缺口"),
  def("F26", "F", "P1", G2, "写入范围重叠", "两个 Agent 指向重叠写入范围、关闭团队面板再打开", "冲突按产品策略提示或阻止，无静默覆盖；仅关闭面板不误停任务", [], ["H04"], null, ["overlap", "panel-close"], "本轮未实现执行器（计划项保留）"),
  def("F27", "F", "P0", G2, "旧会话兼容", "打开旧版会话，尝试原生 Goal/Team 写入；再打开新会话", "旧会话按兼容规则限制，不发生两套执行器同时写入，新会话正常", [], ["U09"], null, ["old-session", "new-session"], "依赖 F47 旧档夹具，本轮未实现执行器"),
  def("F28", "F", "P1", G2, "计划评审", "计划评审中修订、拒绝、再次提交、双击确认", "原稿与修订稿可辨认，审批只生效一次，拒绝后不执行", ["U06"], ["U10"], null, ["revise", "reject", "resubmit", "double-confirm"], "界面不区分原稿与修订稿（native-plan-review 只显示当前计划），记为产品缺口"),

  // ---- 6.4 模型、异常与停止 ---------------------------------------------------------------
  def("F29", "F", "P0", G2, "运行中切换模型", "A/B 用模型 M，A 忙时改选 N，下一轮不再选模，重启后各发一轮", "运行中的 A 不被打断；后续 A 用 N，B 仍用 M；按上游实际请求核对", ["U07"], ["H16"], "B", ["switch-while-busy"]),
  def("F30", "F", "P0", G2, "模型能力与候选", "手选模型、Auto、图像、上下文不足、无可用候选", "满足能力和权限；无法选模时可操作，不发送不兼容请求", [], ["H16"], "B", ["manual", "no-candidate"], "Auto 选项以 hidden 属性渲染、不可见；图像与上下文不足变体本轮未实现"),
  def("F31", "F", "P0", G2, "断流恢复", "首字前、正文一半、工具完成后断流，另测缺少结束标记", "可恢复时保留已有内容并有界续写；不可恢复时明确提示，已执行工具不重放", ["U08"], ["H06"], "B", ["before-first", "mid-text", "after-tool", "missing-finish"]),
  def("F32", "F", "P0", G2, "上游错误提示", "429 分钟限制、配额为零、401、403、服务繁忙、HTTP 200 流内报错", "原因和下一步分别正确，限流不导致退出登录，不用通用提示覆盖真实原因", ["U08"], ["H09"], "B", ["429", "quota-zero", "401", "403", "busy", "embedded-200"]),
  def("F33", "F", "P0", G2, "各阶段停止", "发送未确认、等待首字、生成中、执行工具中、自动重试等待时停止", "立即显示反馈；确认停止后无后续写入、重试或尾部假成功", ["U09"], ["H09", "U08"], "B", ["unconfirmed-send", "waiting-first", "generating", "tool-running", "auto-retry"]),
  def("F34", "F", "P0", G2, "停止未确认时发送与取消失败", "停止未确认时立即发送新任务；模拟取消失败再重试", "新任务不被旧取消误伤；取消失败保留实际状态和可重试入口", ["U09"], ["U07", "U08"], null, ["stop-then-send", "cancel-fail-retry"], "本轮未实现执行器（计划项保留）"),
  def("F35", "F", "P1", G2, "状态灯与探测", "模拟慢模型、忙碌及随后仅探测成功，观察状态灯", "健康探测与真实推理样本分开，慢模型不因一次探测立即报高速", ["U15"], ["H16"], null, ["slow-then-probe"], "本轮未实现执行器（计划项保留）"),
  def("F36", "F", "P0", G2, "上下文压缩", "上传附件后触发上下文压缩，压缩中取消或失败，再追问", "已确认目标、文件关联和关键约束可追溯，不丢草稿、不重复执行", [], ["H12"], null, ["compact-cancel", "compact-fail"], "本轮未实现执行器（计划项保留）"),

  // ---- 6.5 历史、故障、扩展与卸载 ---------------------------------------------------------
  def("F37", "F", "P0", G2, "长会话翻页", "侧栏打开 D4 长会话，连续上翻到最早，返回最新，再切换回来", "首中尾锚点正确，有序 ID 与基准一致，无提前触底、跳页和重复", ["U12"], ["U04"], null, ["traverse-to-earliest", "back-to-latest", "switch-away-back"], "需要 D4 历史夹具（十万级事件），本轮未实现执行器"),
  def("F38", "F", "P0", G2, "大标签快照恢复", "D6 已保存大标签后切换活动项，在空闲写入前强退，再重启", "至少恢复上次完整快照；正常退出恢复最新快照，旧内容不降为空白", [], ["U09"], null, ["force-quit-before-idle-write", "normal-exit"], "“标签”在本产品中对应预览标签页，需先确认其持久化实现，本轮未实现执行器"),
  def("F39", "F", "P1", G2, "大内容保存窗口", "首次大内容保存、配额不足、超内联上限、清空后空闲写回", "记录首次未持久化窗口，不能虚报保存成功；清空后旧数据不复活", [], ["U09"], null, ["first-large-save", "quota", "over-inline", "clear-idle"], "同 F38，本轮未实现执行器"),
  def("F40", "F", "P0", G2, "重启后从历史打开", "T1、T2、T4 退出重启，分别从最近使用与项目列表打开", "页面可见、历史与文件连续，新权限弹窗可实际点击并生效", ["U12"], ["H13", "H20"], "B", ["t4-restart"], "T1/T2 的重启复查并入真实模型 T1/T2 执行器"),
  def("F41", "F", "P0", G2, "H18 三进程两窗口故障", "T4 按第 7 节执行三进程、两窗口故障", "六种组合全部取证，单一执行者，无未知结果盲重试", ["U16"], ["H07", "H18"], "B", ["dsh-running", "dsh-before-ack", "service-running", "service-before-ack", "desktop-running", "desktop-before-ack"], null, 3),
  def("F42", "F", "P1", G2, "插件生命周期", "安装本地插件，查看命令、执行、修改配置、禁用、移除、重启", "生效方式可见，命令有回执，移除后不可调用，原会话可继续", [], ["H14"], null, ["install", "command", "config", "disable", "remove", "restart"], "本轮未实现执行器（计划项保留）"),
  def("F43", "F", "P1", G2, "技能与 MCP", "启用技能和 MCP，执行带唯一标记的只读查询，断连重连后禁用", "工具实际调用、结果匹配，断连可恢复，禁用后无残留调用", [], ["H14"], null, ["skill", "mcp-reconnect", "disable"], "本轮未实现执行器（计划项保留）"),
  def("F44", "F", "P1", G2, "记忆条目", "录入测试记忆、查看、修改、删除，再用新会话追问", "记忆来源、范围和删除效果符合设置，不泄露隔离项目内容", [], [], null, ["create", "edit", "delete", "cross-session"], "本轮未实现执行器（计划项保留）"),
  def("F45", "F", "P1", G2, "本地定时任务", "创建一次性本地定时写入、等待触发，再取消另一个任务，重启验证", "首个按时写一次，取消项零写入，结果与历史一致，无外部推送", [], [], null, ["fire-once", "cancel", "restart"], "本轮未实现执行器（计划项保留）"),
  def("F46", "F", "P0", G2, "休眠、网络、刷新与登录过期", "模拟休眠唤醒、网络恢复、刷新窗口、登录过期后重新登录", "草稿可找回、任务有明确状态，重新连接不重复工具执行", [], ["U11", "U12"], "B", ["refresh-window", "network-recover"], "休眠唤醒与登录过期需要系统级或账号级条件，本轮未实现"),
  def("F47", "F", "P0", G2, "旧档升级", "旧版测试档案本机升级，打开历史、附件、设置，再关闭重开", "数据可读，迁移不重复；无旧版包时记录升级路径阻塞", ["U12"], ["U09"], null, ["migrate-on", "restart-twice", "failed-keep-copy"], "需要合成旧档（JSON storage 树），本轮未实现执行器"),
  def("F48", "F", "P0", G2, "退出、重启与卸载清理", "正常退出、再次启动、卸载测试副本，检查目录、进程及端口", "无测试残留执行者、无异常后台写入，受保护文件摘要一致", [], ["H15"], "B", ["quit-relaunch", "cleanup"]),

  // ---- 10.1 新增专项 ---------------------------------------------------------------------
  def("N01", "N", "P1", G2, "旧工作流只读", "在 0.4 无 Workflow 工具环境打开旧工作流，尝试重新发送", "可读旧记录；没有无效工具调用；不会未经确认转成普通模型请求", [], [], null, ["open-old-workflow", "resend"], "本轮未实现执行器（计划项保留）"),
  def("N02", "N", "P1", G2, "扩展列表切换隔离", "A 加载扩展列表时切到 B，B 禁用工具，随后 A 请求返回", "B 仍按自身配置展示并执行；A 的结果不污染 B", ["U07"], [], null, ["switch-during-load"], "本轮未实现执行器（计划项保留）"),
  def("N03", "N", "P0", G2, "待审计划重启后批准", "目标等待计划批准时重启，再从旧窗口与新窗口先后批准", "只有当前有效修订生效一次，写入仍需现行授权", ["U06"], [], null, ["restart-then-approve"], "本轮未实现执行器（计划项保留）"),
  def("N04", "N", "P0", G2, "部分失败后重启仅重试失败项", "子任务 A 成功、B 失败，主任务等待中重启，仅重试 B", "A 的文件摘要和执行次数不变，汇总引用最终有效版本", ["U16"], [], null, ["restart-retry-b"], "依赖子任务级重试入口（F20 缺口），本轮未实现执行器"),
  def("N05", "N", "P0", G2, "停止与自然完成竞争", "后台任务停止的同时自然完成，再断开连接", "以最终状态为准，无法确认则如实显示，不覆盖已完成结果", ["U09"], [], null, ["stop-vs-complete"], "本轮未实现执行器（计划项保留）"),
  def("N06", "N", "P1", G2, "无开发工具安装插件", "在无开发工具的本机安装副本中安装、启用、执行并移除插件", "用户不需终端；若缺依赖，提前提示并记为尚未完成该能力", [], [], null, ["install-enable-execute-remove"], "本轮未实现执行器（计划项保留）"),
  def("N07", "N", "P0", G2, "跨项目错误并存", "切换项目后旧会话返回 401，当前会话同时收到模型 429", "两类错误互不覆盖，不误登出、不向错误项目重发", ["U07", "U08"], [], null, ["401-and-429"], "本轮未实现执行器（计划项保留）"),
  def("N08", "N", "P0", G2, "回退含写入的消息", "用户回退一条包含文件写入的会话消息，再打开磁盘文件", "界面提前说明范围，实际文件行为与说明一致，未授权不覆盖外部修改", [], [], null, ["rollback-with-write"], "本轮未实现执行器（计划项保留）"),

  // ---- 8.2 性能 ---------------------------------------------------------------------------
  def("P01", "P", "P0", G2, "冷启动", "完全退出后启动；另记录首次安装启动", "常规冷启动中位数 ≤5 秒、最大 ≤10 秒", [], [], "B", ["cold-start"]),
  def("P02", "P", "P0", G2, "新建会话", "30、100、500 会话，连续新建 3 次", "P95 ≤500 毫秒；第三次无明显累积卡顿", [], [], null, ["30", "100", "500"], "需要 D4 会话档位夹具，本轮未实现执行器"),
  def("P03", "P", "P0", G2, "会话切换", "100 会话来回切换 100 次，含流式输出", "普通 P95 ≤800 毫秒；流式 P95 ≤1.2 秒；错误会话闪现 0 次", [], [], null, ["plain", "streaming"], "需要 D4 会话档位夹具，本轮未实现执行器"),
  def("P04", "P", "P0", G2, "长会话首屏与翻页", "20,003 事件长会话；超 10 万事件压力档", "标准档首屏 P95 ≤2 秒、单页 ≤800 毫秒；压力档首屏 ≤4 秒、单页 ≤2 秒", ["U12"], [], null, ["standard", "stress"], "需要 D4 历史夹具，本轮未实现执行器"),
  def("P05", "P", "P0", G2, "连续读取到最早", "每页 20 条连续读取至最早，稀疏和同时间戳", "全部可达；最后四分之一页 P95 不超过最前四分之一的 3 倍", ["U12"], [], null, ["sparse", "same-timestamp"], "需要 D4 历史夹具，本轮未实现执行器"),
  def("P06", "P", "P0", G2, "发送回显", "短文本、10 KB 长输入、带图片发送", "本地回显 P95 ≤150 毫秒；纯文本请求发出 ≤500 毫秒", [], [], "B", ["short", "long-10kb", "image"]),
  def("P07", "P", "P0", G2, "首字与收尾", "固定首包等待 500 毫秒，连续输出 60 秒", "首字绘制 P95 ≤200 毫秒；末包收尾 ≤500 毫秒", [], [], "B", ["first-token", "tail"]),
  def("P08", "P", "P0", G2, "长输出时的交互", "长输出时输入、滚动、展开工具详情", "交互 P95 ≤200 毫秒；无超过 1 秒的主线程冻结，展开状态保持", ["U13"], [], "B", ["input", "scroll", "expand"]),
  def("P09", "P", "P0", G2, "停止时延", "单 Agent、双子 Agent、工具执行中停止", "UI 反馈 P95 ≤200 毫秒；可控任务停止 P95 ≤3 秒", ["U09"], [], "B", ["single", "two-children", "tool-running"]),
  def("P10", "P", "P0", G2, "并发子任务", "两个 Agent 并发，单次任务延迟 2 秒和 8 秒", "可并行任务存在重叠执行；最终汇总 UI 开销 P95 ≤1 秒", ["U13"], [], "B", ["parallel"]),
  def("P11", "P", "P0", G2, "标签切换与保存", "20 个大标签、切换 100 次、保存重启", "切换 P95 ≤300 毫秒；单次同步保存 P95 ≤50 毫秒", [], [], null, ["switch", "save-restart"], "依赖 F38 的标签持久化确认，本轮未实现执行器"),
  def("P12", "P", "P0", G2, "空闲与持续工作", "空闲 10 分钟、持续工作 60 分钟、再空闲 10 分钟", "空闲 CPU 均值 ≤单核 5%；稳定后 RSS 增量 ≤较大值（20%、150 MiB）", [], [], null, ["idle-work-idle"], "由 SOAK 80 分钟长稳覆盖，本轮不单独实现"),
  def("P13", "P", "P0", G2, "订阅与重连", "后台空闲、前台流式、多次切换项目", "同类订阅不随切换次数增长；无空闲重连风暴", [], [], "B", ["idle", "streaming", "project-switch"]),
  def("P14", "P", "P0", G2, "故障恢复时延", "H18 三类恢复", "异常可见 ≤5 秒；服务可用 ≤60 秒；桌面重启 ≤15 秒", [], [], "B", ["dsh", "service", "desktop"]),
  def("P15", "P", "P0", G2, "真实模型任务耗时", "真实模型 T1、T2、T3、T5", "按任务列成功率、总耗时、模型时间、工具时间、重试次数、Token 与请求数", [], [], null, ["t1", "t2", "t4"], "本轮未实现独立执行器；T1/T2/T4 证据中含耗时、请求数与重试次数"),

  // ---- 套件 -------------------------------------------------------------------------------
  def("M3", "M3", "P0", G1, "M3 本机安装包验收", "从同一包临时安装并执行 12 步验收", "12 步全部通过，包摘要与构建身份一致", [], [], "B", ["installer-acceptance"]),
  def("SOAK", "SOAK", "P0", G2, "80 分钟长稳", "按 8.3 脚本执行 0–80 分钟", "无串话、滚动跳变、残留执行者；首尾内存与 CPU 对比", ["U13"], [], "B", ["soak-80min"]),
]

/** H18 target/window ids of §7 mapped to the executor naming used by the packaged runner. */
export const H18_TARGETS = { "H18-D": "dsh", "H18-S": "service", "H18-E": "desktop" } as const
export const H18_WINDOWS = { A: "running", B: "before-ack" } as const

/**
 * Executors implemented in this round. Every other planned item keeps its trigger, expectation
 * and gap, but has no executor: it is reported as not run with a reason, never as passed.
 */
const IMPLEMENTED_THIS_ROUND = new Set(["T0", "M3", "F41", "F01", "F02", "F03", "F04", "F05", "F06", "F08", "F09", "F10", "F12", "F13", "F16"])
for (const item of catalog) {
  if (IMPLEMENTED_THIS_ROUND.has(item.id)) continue
  const productGap = item.gap && !/^真实模型路径|^随真实模型|^本轮未实现/.test(item.gap)
  item.route = null
  item.gap = productGap ? item.gap : "本轮未实现执行器（计划项保留）"
}

export const byId = (id: string) => catalog.find((item) => item.id === id)

/** Executors that exist in this round: an item with a route and no blocking gap. */
export const implemented = (item: CaseDef) => item.route !== null && !(item.gap && item.gap.startsWith("本轮未实现"))

/** Unique planned items, counted once regardless of variants and repeats. */
export const planItemCount = () => catalog.length
