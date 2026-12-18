#!/usr/bin/env python3
"""M10 四向核对：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本。

用法（在仓库根运行）：
    python3 docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py [--json]

目的：避免 M9-38 式的「任务书条目未执行且未登记遗留」。
判定：任务书里出现的每个 M10-x-y 条目，必须在 **执行记录**（m10/*.md）或 **账本**
（PROGRESS / TEST_MATRIX / RISK_REGISTER / UI_PARITY / RELEASE_CHECKLIST）里出现；
只出现在任务书里的条目 = **静默漏登**，脚本以非 0 退出。
同时检查：任务书 §14 的 AT-xx 是否逐项出现在 `m10/AT_CHECKLIST.md`；任务书 §16 的 D1…D11
是否在 `m10/DECISIONS_PENDING.md` 或账本中有执行记录。
「提交说明」一栏只作参考（未启动的条目本来就没有提交），且**只统计 `fix(` 开头的实现类提交**——
`docs(` 提交里的条目只是「未执行登记」，不算实现；提交说明里的区间/斜杠简写
（`M10-A-1…A-10`、`M10-D-3/5/7/9`）会被 `expand_ranges` 展开成逐条 ID。
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
BOOK = ROOT / "docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md"
M10_DIR = ROOT / "docs/goal/deepseek-harness-migration/m10"
LEDGERS = [
    ROOT / "docs/goal/deepseek-harness-migration/PROGRESS.md",
    ROOT / "docs/goal/deepseek-harness-migration/TEST_MATRIX.md",
    ROOT / "docs/goal/deepseek-harness-migration/RISK_REGISTER.md",
    ROOT / "docs/goal/deepseek-harness-migration/UI_PARITY.md",
    ROOT / "docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md",
    ROOT / "docs/goal/deepseek-harness-migration/CAPABILITY_MAP.md",
]
ITEM = re.compile(r"M10-[0-9A-J]-\d+")
BASELINE = "02bd77c9c"


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


RANGE = re.compile(r"M10-([0-9A-J])-(\d+)\s*(?:…|\.\.\.|~|—)\s*(?:[0-9A-J]-)?(\d+)")
SLASH = re.compile(r"M10-([0-9A-J])-(\d+(?:\s*/\s*(?:[0-9A-J]-)?\d+)+)")


def expand_ranges(text: str) -> set:
    """提交说明常用区间/斜杠简写（如 `M10-A-1…A-10`、`M10-D-3/5/7/9`），展开成逐条 ID。"""
    found: set = set()
    for phase, start, end in RANGE.findall(text):
        lo, hi = sorted((int(start), int(end)))
        found.update(f"M10-{phase}-{n}" for n in range(lo, hi + 1))
    for phase, group in SLASH.findall(text):
        found.update(f"M10-{phase}-{n}" for n in re.findall(r"\d+", group))
    return found


def main() -> int:
    items = sorted(set(ITEM.findall(read(BOOK))), key=lambda s: (s.split("-")[1], int(s.split("-")[2])))
    records = "\n".join(read(p) for p in sorted(M10_DIR.glob("*.md")))
    ledgers = "\n".join(read(p) for p in LEDGERS)
    # 只统计**实现类**提交（subject 以 `fix(` 开头）；`docs(` 提交里的条目只是登记，不算实现。
    log = subprocess.run(
        ["git", "-C", str(ROOT), "log", "--format=%H%x1f%s%x1f%B%x1e", f"{BASELINE}..HEAD"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout
    commits = "\n".join(
        body for entry in log.split("\x1e") if entry.strip() for _sha, subject, body in [entry.split("\x1f", 2)]
        if subject.strip().startswith("fix(")
    )
    commit_items = set(ITEM.findall(commits)) | expand_ranges(commits)
    # 提交正文常用 `C-2` / `D-1` 简写，四向核对以 README 的「提交说明索引」为准。
    readme = read(M10_DIR / "README.md")
    marker = re.search(r"commit-index:start -->(.*?)<!-- commit-index:end", readme, re.S)
    if marker:
        commit_items |= set(ITEM.findall(marker.group(1))) | expand_ranges(marker.group(1))

    rows = []
    for item in items:
        rows.append(
            {
                "item": item,
                "record": item in records,
                "commit": item in commit_items,
                "ledger": item in ledgers,
            }
        )

    silent = [r["item"] for r in rows if not r["record"] and not r["ledger"]]
    no_commit = [r["item"] for r in rows if not r["commit"]]

    # 验收清单：任务书 §14 的 AT-xx 必须逐项出现在 m10/AT_CHECKLIST.md。
    book = read(BOOK)
    at_items = sorted(set(re.findall(r"AT-\d+", book)), key=lambda s: int(s.split("-")[1]))
    checklist = read(M10_DIR / "AT_CHECKLIST.md")
    at_missing = [at for at in at_items if at not in checklist]

    # 决策点：任务书 §16 的 D1…D11 必须在 DECISIONS_PENDING.md 或 PROGRESS.md 有执行记录。
    decisions = sorted({f"D{n}" for n in re.findall(r"\bD(\d{1,2})\b", book)}, key=lambda s: int(s[1:]))
    decisions = [d for d in decisions if int(d[1:]) <= 11]
    pending = read(M10_DIR / "DECISIONS_PENDING.md")
    decision_missing = [d for d in decisions if d not in pending and d not in ledgers]

    if "--json" in sys.argv:
        print(
            json.dumps(
                {
                    "rows": rows,
                    "silent": silent,
                    "no_commit": no_commit,
                    "at_missing": at_missing,
                    "decision_missing": decision_missing,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(f"任务书条目 {len(items)} 个（基线 {BASELINE}）\n")
        print(f"{'条目':<10} {'执行记录':<8} {'提交说明':<8} 账本")
        for r in rows:
            mark = lambda ok: "✓" if ok else "·"  # noqa: E731
            print(f"{r['item']:<10} {mark(r['record']):<9} {mark(r['commit']):<9} {mark(r['ledger'])}")
        print(f"\n执行记录或账本均未出现（静默漏登）：{len(silent)} → {silent if silent else '无'}")
        print(f"提交说明未出现（未启动或合并提交）：{len(no_commit)} → {no_commit if no_commit else '无'}")
        print(f"AT 清单缺项（任务书 §14 共 {len(at_items)} 项）：{len(at_missing)} → {at_missing if at_missing else '无'}")
        print(f"任务书决策点无执行记录（D1…D11 共 {len(decisions)} 项）：{len(decision_missing)} → {decision_missing if decision_missing else '无'}")

    return 1 if (silent or at_missing or decision_missing) else 0


if __name__ == "__main__":
    sys.exit(main())
