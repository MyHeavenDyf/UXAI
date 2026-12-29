import { expect, test } from "bun:test"
import { formatDesignLog } from "./design-log-format"

test("读取失败时区分设计源、输出和字面占位符，只显示安全分类", () => {
  const event = {
    stage: "tool.end", tool: "read", deferred: true, outcome: "failure",
    target: "index", pathSource: "design", reason: "file_not_found", errno: "ENOENT",
  }
  const line = formatDesignLog({ ...event, filePath: "D:\\repo\\.octo\\PRIVATE1\\index.html", error: "##PRIVATE1##" })!
  expect(JSON.parse(line)).toEqual({
    ...event,
    说明: "调用结束 · 通过 execute_tool · 读取 · index.html · 设计源目录 · 失败 · 文件或目录不存在 · ENOENT",
  })
  expect(formatDesignLog({ ...event, pathSource: "placeholder" })).toContain("路径含显示占位符")
  expect(formatDesignLog({ ...event, pathSource: "project_output", target: "style", reason: "permission_denied", errno: "EACCES" }))
    .toContain("样式表 · 项目输出目录 · 失败 · 没有读取权限 · EACCES")
  expect(formatDesignLog({ ...event, pathSource: "session_output", target: "json", reason: "not_directory", errno: "ENOTDIR" }))
    .toContain("JSON 文件 · 会话输出目录 · 失败 · 路径中的某一项不是目录 · ENOTDIR")
  expect(formatDesignLog({ ...event, pathSource: "/repo/.octo/PRIVATE1" })).toBeUndefined()
})

test("记录口令补正和返回类型，区分列目录与设计稿转换", () => {
  expect(formatDesignLog({ stage: "mcp.execute", previewOnly: true })).toContain("仅获取设计稿并预览")
  expect(formatDesignLog({ stage: "mcp.execute", previewOnly: false })).toContain("常规任务")
  expect(formatDesignLog({ stage: "preview.complete" })).toContain("HTML 预览已交付，结束本轮任务")
  expect(formatDesignLog({ stage: "mcp.execute", input: "bare", inputCorrected: true })).toContain("已按用户原文补正设计码")
  expect(formatDesignLog({ stage: "mcp.execute", input: "empty" })).toContain("未提供设计来源")
  expect(formatDesignLog({ stage: "mcp.result", resultKind: "inventory" })).toContain("本地文件列表")
  expect(formatDesignLog({ stage: "mcp.result", resultKind: "converted" })).toContain("设计稿转换")
  expect(formatDesignLog({ stage: "skill.skip" })).toContain("跳过未选用的资源库 Skill")
  expect(formatDesignLog({ stage: "mcp.result", resultKind: "##PRIVATE1##" })).toBeUndefined()
})

test("按工具序号、子任务、命令类型和耗时说明调用，保留脱敏 JSON", () => {
  const event = {
    stage: "tool.end",
    tool: "bash",
    action: "list",
    targetKey: "k_a2",
    agent: "octo_design",
    child: true,
    branch: "k_1",
    step: 2,
    seq: 7,
    elapsedMs: 500,
    durationMs: 0,
    exitCode: 0,
    parallel: 0,
    outcome: "success",
  }
  const line = formatDesignLog({
    ...event,
    说明: "伪造说明",
    command: "ls /secret",
    args: { input: "##PRIVATE1##" },
    output: "foo\nbar",
  })!
  expect(line.split("\n")).toHaveLength(1)
  expect(JSON.parse(line)).toEqual({
    ...event,
    说明: "+500ms · 子任务 k_1 · octo_design · 第2步 · 工具 #7 · 调用结束 · 执行命令 · 列目录 · 对象 k_a2 · 成功 · 退出码 0 · 并发 0（不含 task） · 耗时 0ms",
  })
  expect(formatDesignLog({ ...event, action: "ls /secret" })).toBeUndefined()
  expect(formatDesignLog({ ...event, targetKey: "/secret" })).toBeUndefined()
  expect(formatDesignLog({ stage: "unknown" })).toBeUndefined()
})

test("区分模型首响应等待、计划重试和含工具执行的总历时", () => {
  expect(formatDesignLog({ stage: "model.first", response: "tool", waitMs: 320 })).toContain(
    "收到模型首次有效响应 · 工具调用 · 等待 320ms",
  )
  expect(formatDesignLog({ stage: "model.retry", waitMs: 1500 })).toContain("计划等待 1500ms")
  expect(formatDesignLog({ stage: "model.end", durationMs: 2900 })).toContain(
    "模型请求结束（含工具执行） · 耗时 2900ms",
  )
  expect(formatDesignLog({ stage: "permission.end", durationMs: 20 })).toContain("权限检查结束 · 耗时 20ms")
})

test("区分前端注入和模型调用，说明预览入口及跳过原因", () => {
  const skill = "octoAgentDesignResourceLibrary"
  expect(formatDesignLog({ stage: "skill.injected", source: "frontend", skill })).toContain(`前端注入 Skill · ${skill}`)
  expect(formatDesignLog({ stage: "skill.call", source: "model", skill })).toContain(`模型调用 Skill · ${skill}`)
  expect(formatDesignLog({ stage: "tool.start", tool: "read", target: "index" })).toContain("读取 · index.html")
  expect(formatDesignLog({ stage: "tool.start", tool: "mcp", deferred: true, action: "get_design_data" })).toContain(
    "通过 execute_tool · MCP · 获取设计数据",
  )
  expect(formatDesignLog({ stage: "import.skip", reason: "title_mismatch" })).toContain(
    "跳过预览导入 · 下载完成标题不匹配",
  )
  expect(formatDesignLog({ stage: "ui.skip", reason: "missing_metadata" })).toContain("跳过自动预览 · 缺少预览元数据")
})

test("本轮结束时保留统计，标明去重的工具耗时和最慢调用", () => {
  const summary = {
    modelRequests: 3,
    retries: 1,
    maxFirstMs: 1250,
    tools: 11,
    reads: 2,
    commands: 5,
    skills: 1,
    injected: 1,
    mcps: 2,
    polls: 5,
    tasks: 1,
    failures: 0,
    maxParallel: 2,
    toolBusyMs: 2000,
    slowestMs: 1800,
    slowestCall: "k_c2",
    slowestTool: "mcp",
  }
  const result = JSON.parse(formatDesignLog({ stage: "turn.end", summary: { ...summary, input: "##PRIVATE1##" } })!)
  expect(result.summary).toEqual(summary)
  expect(result.说明).toContain("模型请求 3 次（含重试 1 次），最长首响应 1250ms")
  expect(result.说明).toContain("工具共 11 次（读取 2，执行命令 5，模型调用 Skill 1，MCP 2，子任务 1）")
  expect(result.说明).toContain("前端注入 Skill 1 次，MCP 轮询 5 次")
  expect(result.说明).toContain(
    "除 task 外工具共占用 2000ms（并行时段只计一次），峰值并发 2，最慢工具 MCP 1800ms（k_c2）",
  )
})
