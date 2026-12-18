#!/usr/bin/env python3
"""四向核对脚本的**反向验证**（自测）：逐个注入违规 → 期望 exit 1 → 逐字节还原。

用途：让「11 个阻断项全部有效」这句话**可复现**，而不是一次性的人工验证。

用法（在仓库根运行）：
    python3 docs/goal/deepseek-harness-migration/scripts/m10-fourway-selftest.py

纪律：
- 每个用例先备份原文件、注入违规、跑审计、**无条件还原**（finally）；
- 结束后应满足：工作树与运行前一致、审计 exit 0。
- 用例里的占位文件名/风险编号**不写进任何账本文件**，以免被审计当成真实断链或未登记风险。
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(".")
BASE = ROOT / "docs/goal/deepseek-harness-migration"
BOOK = ROOT / "docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md"
AUDIT = ["python3", str(BASE / "scripts/m10-fourway-check.py")]
LEDGERS = [BASE / n for n in ("PROGRESS.md", "TEST_MATRIX.md", "RISK_REGISTER.md",
                              "UI_PARITY.md", "RELEASE_CHECKLIST.md", "FINAL_ACCEPTANCE.md")]


def run_audit() -> tuple[int, str]:
    proc = subprocess.run(AUDIT, capture_output=True, text=True)
    return proc.returncode, proc.stdout


def case(name: str, files: list[pathlib.Path], mutate) -> bool:
    backups = {p: p.read_text() for p in files}
    try:
        for p in files:
            p.write_text(mutate(backups[p]))
        code, _ = run_audit()
        ok = code == 1
        print(f"{name:<26} exit {code}  {'OK（已阻断）' if ok else '未阻断'}")
        return ok
    finally:
        for p in files:
            p.write_text(backups[p])


def main() -> int:
    m10 = BASE / "m10"
    results = [
        case("silent", [BOOK], lambda s: s.replace("M10-J-6", "M10-J-96")),
        case("at_missing", [m10 / "AT_CHECKLIST.md"], lambda s: s.replace("AT-07", "AT-97")),
        case("at_summary_drift", [m10 / "AT_CHECKLIST.md"],
             lambda s: s.replace("AT-12、AT-24（6 项）", "AT-12、AT-24（5 项）")),
        case("decision_missing", [p for p in BASE.rglob("*.md") if p != BOOK],
             lambda s: s.replace("D-11", "D-99").replace("D11", "D99")),
        # 注入一个未登记的风险编号（临时写入 M10-J-2.md，用例结束即还原；不写进任何提交）。
        case("risk_missing", [m10 / "M10-J-2.md"], lambda s: s + "\n本用例临时注入一个未登记的风险编号：R-999\n"),
        case("number_drift", [BASE / "PROGRESS.md"], lambda s: s.replace("636", "999")),
        case("broken_links", [m10 / "README.md"],
             lambda s: s.replace("m10/M10-J-2.md", "m10/" + "M10-SELFTEST-" + "PLACEHOLDER.md")),
        case("index_missing", [m10 / "README.md"],
             lambda s: "\n".join(line for line in s.split("\n") if "`c8717d6e9`" not in line)),
        case("batch_missing", [m10 / "README.md"], lambda s: s.replace("第七十批", "第七百批")),
        case("committed_without_ledger", LEDGERS, lambda s: s.replace("M10-D-10", "M10-D-XX")),
    ]

    # orphan_reports：临时创建一个无人引用的报告，跑完即删
    orphan = m10 / "M10-SELFTEST-tmp-orphan.md"
    orphan.write_text("# selftest placeholder\n")
    try:
        code, _ = run_audit()
        ok = code == 1
        print(f"{'orphan_reports':<26} exit {code}  {'OK（已阻断）' if ok else '未阻断'}")
    finally:
        orphan.unlink(missing_ok=True)

    results.append(ok)
    passed = sum(1 for r in results if r)
    print(f"\n通过 {passed}/{len(results)}")
    code, _ = run_audit()
    print(f"还原后审计 exit {code}（期望 0）")
    return 0 if passed == len(results) and code == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
