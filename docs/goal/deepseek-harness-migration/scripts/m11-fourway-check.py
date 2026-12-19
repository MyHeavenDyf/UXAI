#!/usr/bin/env python3
"""M11 四向核对：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本。

用法（在仓库根运行）：
    python3 docs/goal/deepseek-harness-migration/scripts/m11-fourway-check.py [--json]

检查项：
  ① 任务书里每个 M11-x-y 条目必须在 m11/*.md 或账本中出现（否则 = 静默漏登，exit 1）；
  ② M11 任务书 §10.2 的决策点必须在 DECISIONS_PENDING 或 m11 记录中有登记；
  ③ M11 记录里提到的 R-xxx 必须在 RISK_REGISTER.md 登记；
  ④ M11 新增 AT-25…AT-30 必须在 m11/AT_CHECKLIST.md 出现；
  ⑤ 每个 fix(M11) 提交必须出现在 m11/README.md 的提交索引；
  ⑥ fix(M11) 提交说明里的「第N批」必须在 PROGRESS 或 m11/README.md 落账；
  ⑦ m11/ 报告的断链与孤儿报告。
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
BOOK = ROOT / "docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md"
M11_DIR = ROOT / "docs/goal/deepseek-harness-migration/m11"
LEDGERS = [
    ROOT / "docs/goal/deepseek-harness-migration/PROGRESS.md",
    ROOT / "docs/goal/deepseek-harness-migration/TEST_MATRIX.md",
    ROOT / "docs/goal/deepseek-harness-migration/RISK_REGISTER.md",
    ROOT / "docs/goal/deepseek-harness-migration/UI_PARITY.md",
    ROOT / "docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md",
    ROOT / "docs/goal/deepseek-harness-migration/CAPABILITY_MAP.md",
]
BASELINE = "0e1196a99"
ITEM = re.compile(r"M11-(?:[0-9A-D]|E)-\d+")

DECISIONS = [
    "D-SEC-6-5", "D-SEC-5-1", "D-SEC-6-6", "D-SEC-1-1", "D-SEC-4-1", "D-SEC-4-2",
    "D-C4-1", "D-C4-2", "D-C4-3", "D-C4-4",
    "D-I4-1", "D-I4-2", "D-I4-3", "D-I4-4", "D-I5-1", "D-I5-2",
    "D-TM-1", "D-TM-2", "D-TM-3", "D-TM-4", "D13", "D05", "D14", "D4", "D5",
    "D7", "D8", "D9", "D10", "D11", "D15", "D16", "D-DRIFT-1", "D-C3-1",
    "D-C3-2", "D-C6-1", "D6", "D12", "D17", "D-AT08-1", "D-12", "D-12-1",
    "D-CORS-1", "R-164",
]
ATS = ["AT-25", "AT-26", "AT-27", "AT-28", "AT-29", "AT-30"]


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


def main() -> int:
    items = sorted(set(ITEM.findall(read(BOOK))), key=lambda s: (s.split("-")[1], int(s.split("-")[2])))
    records = "\n".join(read(p) for p in sorted(M11_DIR.glob("*.md")))
    ledgers = "\n".join(read(p) for p in LEDGERS)
    readme = read(M11_DIR / "README.md")

    silent = [item for item in items if item not in records and item not in ledgers]
    pending = read(ROOT / "docs/goal/deepseek-harness-migration/m10/DECISIONS_PENDING.md")
    decision_missing = [d for d in DECISIONS if d not in pending and d not in records]

    risk_tokens = set(re.findall(r"R-\d+", records))
    risk_register = read(ROOT / "docs/goal/deepseek-harness-migration/RISK_REGISTER.md")
    risk_missing = sorted(r for r in risk_tokens if r not in risk_register)

    checklist = read(M11_DIR / "AT_CHECKLIST.md")
    at_missing = [at for at in ATS if at not in checklist]

    log_lines = subprocess.run(
        ["git", "-C", str(ROOT), "log", "--format=%h%x1f%s", f"{BASELINE}..HEAD"],
        capture_output=True, text=True, check=False,
    ).stdout.splitlines()
    shas = []
    subjects = []
    for line in log_lines:
        if "\x1f" not in line:
            continue
        sha, subject = line.split("\x1f", 1)
        if subject.strip().startswith("fix(M11)"):
            shas.append(sha.strip())
            subjects.append(subject.strip())
    marker = re.search(r"m11-commit-index:start -->(.*?)<!-- m11-commit-index:end", readme, re.S)
    index_block = marker.group(1) if marker else ""
    index_missing = [sha for sha in shas if sha not in index_block]

    batch_tokens = sorted(set(re.findall(r"第[一二三四五六七八九十百]+批", "\n".join(subjects))))
    progress = read(ROOT / "docs/goal/deepseek-harness-migration/PROGRESS.md") + "\n" + readme
    batch_missing = [token for token in batch_tokens if token not in progress]

    haystack = readme + "\n" + ledgers + "\n" + records
    mentioned = set(re.findall(r"m11/([A-Za-z0-9_.\-]+\.md)", haystack))
    existing = {p.name for p in M11_DIR.glob("*.md")}
    broken_links = sorted(name for name in mentioned if name not in existing)
    orphan_reports = sorted(name for name in existing if name not in mentioned and name != "README.md")

    result = {
        "items": len(items),
        "silent": silent,
        "decision_missing": decision_missing,
        "risk_missing": risk_missing,
        "at_missing": at_missing,
        "index_missing": index_missing,
        "batch_missing": batch_missing,
        "broken_links": broken_links,
        "orphan_reports": orphan_reports,
    }
    if "--json" in sys.argv:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"M11 任务书条目 {len(items)} 个（基线 {BASELINE}）")
        print(f"执行记录/账本均未出现（静默漏登）：{len(silent)} → {silent or '无'}")
        print(f"决策点无登记：{len(decision_missing)} → {decision_missing or '无'}")
        print(f"风险未登记：{len(risk_missing)} → {risk_missing or '无'}")
        print(f"AT 清单缺项：{len(at_missing)} → {at_missing or '无'}")
        print(f"提交索引缺失：{len(index_missing)} → {index_missing or '无'}")
        print(f"批次未落账：{len(batch_missing)} → {batch_missing or '无'}")
        print(f"断链：{len(broken_links)} → {broken_links or '无'}")
        print(f"孤儿报告：{len(orphan_reports)} → {orphan_reports or '无'}")

    failed = any(
        result[key]
        for key in ("silent", "decision_missing", "risk_missing", "at_missing", "index_missing", "batch_missing", "broken_links", "orphan_reports")
    )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
