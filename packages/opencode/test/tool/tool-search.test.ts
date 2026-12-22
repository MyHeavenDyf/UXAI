import { describe, expect, test } from "bun:test"
import {
  EXECUTE_TOOL_DESCRIPTION,
  OUTPUT_BUDGET_CHARS,
  SEARCH_TOOLS_DESCRIPTION,
  clampMaxResults,
  formatAnnouncement,
  guardExecuteParams,
  parseQuery,
  rankTools,
  scoreTool,
  searchDeferredTools,
  unwrapMetaTool,
  type DeferredTool,
} from "../../src/tool/tool-search"

function entry(name: string, description: string, schema: object = { type: "object" }): DeferredTool {
  return {
    name,
    description,
    schema: schema as DeferredTool["schema"],
    execute: async () => undefined,
  }
}

const bucket: Record<string, DeferredTool> = {
  bash: entry(
    "bash",
    "Runs a shell command. Supports background commands, timeouts, and file argument appending.",
    { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  ),
  fetch: entry("fetch", "Fetches a file from a URL and converts it to markdown for the model."),
  pixso_get_file: entry("pixso_get_file", "Get a design file from Pixso by file key."),
}

describe("tool-search.parseQuery", () => {
  test("select form parses comma-separated names", () => {
    expect(parseQuery("select:bash, fetch")).toEqual({ kind: "select", names: ["bash", "fetch"] })
  })

  test("select form drops empty segments", () => {
    expect(parseQuery("select: bash ,,")).toEqual({ kind: "select", names: ["bash"] })
  })

  test("discover form falls back to keyword tokens", () => {
    expect(parseQuery("discover: run shell")).toEqual({ kind: "keywords", terms: ["run", "shell"] })
  })

  test("plain text becomes lowercase keyword tokens", () => {
    expect(parseQuery("  Run SHELL! ")).toEqual({ kind: "keywords", terms: ["run", "shell"] })
  })

  test("empty query yields no terms", () => {
    expect(parseQuery("   ")).toEqual({ kind: "keywords", terms: [] })
  })
})

describe("tool-search.scoreTool", () => {
  test("exact name match scores highest", () => {
    expect(scoreTool("bash", "Runs shell commands", ["bash"])).toBe(6)
  })

  test("word-boundary name match beats substring", () => {
    const word = scoreTool("pixso_get_file", "design file", ["get"])
    const substring = scoreTool("pixso_get_file", "design file", ["g"])
    expect(word).toBe(4)
    expect(substring).toBe(3)
  })

  test("description-only match scores lowest", () => {
    expect(scoreTool("bash", "Runs shell commands", ["design"])).toBe(0)
    expect(scoreTool("bash", "design file export", ["design"])).toBe(1)
  })

  test("score accumulates across terms", () => {
    // bash exact name (6) + "shell" description (1) + "background" description (1)
    const score = scoreTool("bash", "Runs shell commands in the background", ["bash", "shell", "background"])
    expect(score).toBe(8)
  })
})

describe("tool-search.rankTools", () => {
  test("ranks by score desc, name asc on ties, caps at limit", () => {
    const ranked = rankTools(bucket, ["file", "design"], 2)
    // pixso_get_file: "file" word match (4) + "design" description (1) = 5;
    // bash 与 fetch 均只有 "file" description (1) 分,并列后按名字序 bash 在前
    expect(ranked.map((e) => e.name)).toEqual(["pixso_get_file", "bash"])

    const single = rankTools(bucket, ["file", "design"], 1)
    expect(single.map((e) => e.name)).toEqual(["pixso_get_file"])
  })

  test("ties break alphabetically", () => {
    const local: Record<string, DeferredTool> = {
      b_tool: entry("b_tool", "batch export"),
      a_tool: entry("a_tool", "batch export"),
    }
    expect(rankTools(local, ["export"], 5).map((e) => e.name)).toEqual(["a_tool", "b_tool"])
  })

  test("zero-score tools are excluded", () => {
    expect(rankTools(bucket, ["kubernetes"], 5)).toEqual([])
  })
})

describe("tool-search.searchDeferredTools", () => {
  test("select returns full details with schema", () => {
    const out = searchDeferredTools(bucket, "select:bash", 5)
    expect(out).toContain("Found 1 deferred tool(s)")
    expect(out).toContain("### bash")
    expect(out).toContain('"required": [')
    expect(out).toContain('"command"')
    expect(out).toContain('execute_tool: {"tool_name": "<name>", "params": {...}}')
  })

  test("select reports missing names with available list", () => {
    const out = searchDeferredTools(bucket, "select:nope", 5)
    expect(out).toContain('No deferred tool named "nope"')
    expect(out).toContain("Available deferred tools: bash, fetch, pixso_get_file")
  })

  test("keyword search formats ranked matches", () => {
    const out = searchDeferredTools(bucket, "design", 5)
    expect(out).toContain("### pixso_get_file")
    expect(out).not.toContain("### bash")
  })

  test("keyword miss lists available tools", () => {
    const out = searchDeferredTools(bucket, "kubernetes", 5)
    expect(out).toContain("No deferred tools matched kubernetes")
  })

  test("empty query lists available tools", () => {
    expect(searchDeferredTools(bucket, "", 5)).toContain("Empty query")
  })

  test("empty select query returns guidance with available list", () => {
    const out = searchDeferredTools(bucket, "select:", 5)
    expect(out).toContain("Empty select: query")
    expect(out).toContain("Available deferred tools: bash, fetch, pixso_get_file")
  })

  test("non-numeric max_results falls back to 5 instead of clearing results", () => {
    // 历史缺陷:Number("notanumber") || 5 兜底前,NaN 直接流入 slice(0, NaN) 会清空结果
    const out = searchDeferredTools(bucket, "file", "notanumber")
    expect(out).toContain("Found 3 deferred tool(s)")
  })

  test("max_results below 1 is clamped up to 1", () => {
    const out = searchDeferredTools(bucket, "file", 0)
    expect(out).toContain("Found 1 deferred tool(s)")
    expect(out).toContain("### pixso_get_file")
  })

  test("max_results above 20 is clamped down", () => {
    const local: Record<string, DeferredTool> = {}
    for (let i = 0; i < 25; i++) local[`kw_${i}`] = entry(`kw_${i}`, "shared description keyword")
    const out = searchDeferredTools(local, "keyword", 500)
    expect(out).toContain("Found 20 deferred tool(s)")
  })

  test("select caps requested names at 16 with footer", () => {
    const local: Record<string, DeferredTool> = {}
    for (let i = 0; i < 20; i++) local[`sel_${i}`] = entry(`sel_${i}`, "selected tool")
    const names = Array.from({ length: 20 }, (_, i) => `sel_${i}`).join(",")
    const out = searchDeferredTools(local, `select:${names}`, 5)
    expect(out).toContain("Only the first 16 of 20 requested names")
    expect(out).toContain("### sel_0")
    expect(out).not.toContain("### sel_16")
  })

  test("budget truncates whole entries and keeps the first entry complete", () => {
    // 15k×2 ≈ 30k > 24k 预算 → 第二条起进省略名单;首条(即使单独超预算)完整保留
    const big = "x".repeat(15_000)
    const local: Record<string, DeferredTool> = {
      big_a: entry("big_a", big),
      big_b: entry("big_b", big),
      big_c: entry("big_c", big),
    }
    const out = searchDeferredTools(local, "select:big_a,big_b,big_c", 5)
    expect(out).toContain("### big_a")
    expect(out).not.toContain("### big_b")
    expect(out).toContain("+2 more tools not shown (big_b, big_c)")
    expect(out).toContain("Call select:Name to fetch them individually.")
  })

  test("first entry is kept whole even when it alone exceeds the budget", () => {
    const huge = "y".repeat(OUTPUT_BUDGET_CHARS + 1_000)
    const local: Record<string, DeferredTool> = {
      huge_a: entry("huge_a", huge),
      small_b: entry("small_b", "tiny"),
    }
    const out = searchDeferredTools(local, "select:huge_a,small_b", 5)
    expect(out).toContain("### huge_a")
    expect(out.length).toBeGreaterThan(OUTPUT_BUDGET_CHARS)
    expect(out).toContain("+1 more tools not shown (small_b)")
  })

  test("available name list caps at 50 with pointer to announcement", () => {
    const local: Record<string, DeferredTool> = {}
    for (let i = 0; i < 60; i++) local[`mcp_tool_${i}`] = entry(`mcp_tool_${i}`, "desc")
    const out = searchDeferredTools(local, "nomatchkeyword", 5)
    expect(out).toContain("(+10 more, see <available-deferred-tools> in system)")
    expect(out).not.toContain("mcp_tool_59")
  })
})

describe("tool-search.clampMaxResults", () => {
  test("clamps into [1, 20] and falls back to 5 on non-finite input", () => {
    expect(clampMaxResults(0)).toBe(1)
    expect(clampMaxResults(-3)).toBe(1)
    expect(clampMaxResults(2.7)).toBe(2)
    expect(clampMaxResults(500)).toBe(20)
    expect(clampMaxResults(NaN)).toBe(5)
    expect(clampMaxResults(undefined)).toBe(5)
    expect(clampMaxResults("notanumber")).toBe(5)
  })
})

describe("tool-search.formatAnnouncement", () => {
  test("lists sorted names inside the tag", () => {
    const out = formatAnnouncement(["fetch", "bash", "pixso_get_file"])
    expect(out).toStartWith("<available-deferred-tools>")
    expect(out).toEndWith("</available-deferred-tools>")
    const body = out.split("\n")
    expect(body.slice(2, 5)).toEqual(["- bash", "- fetch", "- pixso_get_file"])
  })
})

describe("tool-search descriptions", () => {
  test("meta tool descriptions reference each other and the announcement tag", () => {
    expect(SEARCH_TOOLS_DESCRIPTION).toContain("<available-deferred-tools>")
    expect(SEARCH_TOOLS_DESCRIPTION).toContain("execute_tool")
    expect(EXECUTE_TOOL_DESCRIPTION).toContain("search_tools")
    expect(EXECUTE_TOOL_DESCRIPTION).toContain("NOT a remote or external tool")
  })
})

describe("tool-search.unwrapMetaTool", () => {
  test("unwraps the execute_tool envelope into inner tool and params", () => {
    expect(
      unwrapMetaTool("execute_tool", { tool_name: "write", params: { filePath: "report.md", content: "# hi" } }),
    ).toEqual({ tool: "write", input: { filePath: "report.md", content: "# hi" } })
  })

  test("non-meta tools return undefined (caller falls back to raw values)", () => {
    expect(unwrapMetaTool("write", { filePath: "report.md" })).toBeUndefined()
    expect(unwrapMetaTool("read", {})).toBeUndefined()
  })

  test("malformed envelopes return undefined instead of guessing", () => {
    expect(unwrapMetaTool("execute_tool", {})).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", { tool_name: "", params: {} })).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", { tool_name: 42 })).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", "pending-input-string")).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", null)).toBeUndefined()
  })

  test("missing params degrades to an empty input object", () => {
    expect(unwrapMetaTool("execute_tool", { tool_name: "bash" })).toEqual({ tool: "bash", input: {} })
  })
})

describe("tool-search.guardExecuteParams", () => {
  const bashSchema: DeferredTool["schema"] = { type: "object", properties: { command: { type: "string" } }, required: ["command"] }

  test("valid envelope passes the params object through by identity", () => {
    const params = { command: "ls -la" }
    const result = guardExecuteParams({ tool_name: "bash", params }, bashSchema)
    expect(result).toEqual({ ok: true, params })
    expect(result.ok && result.params).toBe(params)
  })

  test("fields at envelope level instead of inside params are caught as nesting errors", () => {
    // 事故形态:参数与 tool_name 平级 → 旧行为静默变空参数 {} 发给服务端
    const result = guardExecuteParams({ tool_name: "octo-d2c_get_design_data", fileKey: "cVrRHXAg" }, {
      type: "object",
      properties: { fileKey: { type: "string" } },
      required: ["fileKey"],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.guidance).toContain("INSIDE \"params\"")
      expect(result.guidance).toContain("fileKey")
      expect(result.guidance).toContain("once more")
    }
  })

  test("missing params with required fields reports the required list", () => {
    const result = guardExecuteParams({ tool_name: "bash" }, bashSchema)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.guidance).toContain("command")
  })

  test("missing params on an all-optional schema degrades to empty object (legacy-equivalent)", () => {
    // 全可选参数工具省略 params 属合法调用:旧行为 entry.execute(undefined),
    // 各工具自行兜底;守卫补 {} 保持等价且不依赖工具兜底
    expect(guardExecuteParams({ tool_name: "fetch" }, { type: "object", properties: { url: { type: "string" } } })).toEqual({
      ok: true,
      params: {},
    })
  })

  test("missing params on a zero-param schema degrades to empty object", () => {
    expect(guardExecuteParams({ tool_name: "list" }, { type: "object" })).toEqual({ ok: true, params: {} })
    expect(guardExecuteParams({ tool_name: "list" }, undefined)).toEqual({ ok: true, params: {} })
  })

  test("non-object params (array/string/number) is rejected with the correct form", () => {
    for (const params of [[], "fileKey", 42]) {
      const result = guardExecuteParams({ tool_name: "bash", params }, bashSchema)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.guidance).toContain("\"params\" must be an object")
    }
  })

  test("params object missing required fields lists them", () => {
    const result = guardExecuteParams(
      { tool_name: "bash", params: { timeout: 5000 } },
      { type: "object", properties: { command: { type: "string" }, timeout: { type: "number" } }, required: ["command"] },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.guidance).toContain("command")
      expect(result.guidance).not.toContain("timeout")
    }
  })

  test("stray envelope fields alongside a valid params object are ignored (pass-through)", () => {
    const params = { command: "true" }
    const result = guardExecuteParams({ tool_name: "bash", params, junk: "noise" }, bashSchema)
    expect(result).toEqual({ ok: true, params })
  })

  test("non-object whole input is rejected", () => {
    for (const args of ["text", 42, null, undefined]) {
      expect(guardExecuteParams(args, bashSchema).ok).toBe(false)
    }
  })
})
