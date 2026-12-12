# 测试报告

**状态：** 骨架，阶段 9 填充。

## 1. 执行范围

| 类别 | 命令 / 任务 | 结果 |
|---|---|---|
| `packages/opencode` 单元测试 | `bunx --bun bun@1.3.13 test --timeout 30000`（包目录内） | |
| `packages/app` 单元测试 | `bun test --preload ./happydom.ts ./src`（含 studio / voice 条件） | |
| `packages/core` / `packages/ui` / `packages/desktop` | 各包目录内 | |
| E2E（Playwright） | `packages/app/e2e` | |
| Studio 画布验收 | `packages/app/script/studio-canvas/`（NC-001…NC-120） | |
| Runtime Contract 测试 | | |
| 故障注入（F-01…F-14） | 见 `TEST_PLAN.md` | |
| Benchmark（60 项 + 专项） | 见 `BENCHMARK/` | |
| 性能与稳定性 | 见任务书第 9 章 | |

## 2. 汇总

```markdown
- 执行日期：
- DSH 版本 / commit：
- 通过率：
- P0 / P1 缺陷数：
- 与基线对比：
```

## 3. 失败清单与 triage

| 编号 | 测试 / 场景 | 失败现象 | 分类 | 负责人 | 状态 |
|---|---|---|---|---|---|
| | | | | | |

## 4. 覆盖缺口

- （列出未覆盖的功能与原因）

## 5. 结论

- 是否满足任务书第 15 章最终验收标准：是 / 否
- 遗留风险：
