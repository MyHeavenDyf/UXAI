#!/usr/bin/env python3
"""M10 四向核对：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本。

用法（在仓库根运行）：
    python3 docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py [--json]

目的：避免 M9-38 式的「任务书条目未执行且未登记遗留」。
判定：任务书里出现的每个 M10-x-y 条目，必须在 **执行记录**（m10/*.md）或 **账本**
（PROGRESS / TEST_MATRIX / RISK_REGISTER / UI_PARITY / RELEASE_CHECKLIST）里出现；
只出现在任务书里的条目 = **静默漏登**，脚本以非 0 退出。
同时检查：① 任务书 §14 的 AT-xx 是否逐项出现在 `m10/AT_CHECKLIST.md`；② 任务书 §16 的 D1…D11
是否在 `m10/DECISIONS_PENDING.md` 或账本中有执行记录；③ 执行记录里提到的 `R-xxx` 是否在
`RISK_REGISTER.md` 登记；④ `PROGRESS.md` 的「当前测试口径」四组数字是否与 `TEST_MATRIX.md` 最新一节一致，
以及 `TEST_REPORT.md` 的「当前口径」块若硬编码了四组数字是否同样一致；
⑤ `m10/AT_CHECKLIST.md` 的逐项状态与「汇总」小节计数是否一致；
⑥ 账本/README/报告之间引用的 `m10/*.md` 是否存在（断链），以及 `m10/` 下是否有无人引用的孤儿报告；
⑦ 基线以来的每个**实现类**提交（`fix(`）是否都出现在 README 的「提交说明索引」里
（`docs(` 提交不实现条目，不逐一登记）；
⑧ 提交说明里出现的每个「第N批」是否都在 `PROGRESS.md` 或 `m10/README.md`「批次索引」落账
（**含 HEAD 自身**——每批提交时把本批记号写进索引，SHA 可先写「(本提交)」）。
「提交说明」一栏只作参考（未启动的条目本来就没有提交），且**只统计 `fix(` 开头的实现类提交**——
`docs(` 提交里的条目只是「未执行登记」，不算实现；提交说明里的区间/斜杠简写
（`M10-A-1…A-10`、`M10-D-3/5/7/9`）会被 `expand_ranges` 展开成逐条 ID。

**退出码口径**（第七十七批核验，第九十九批扩充）：打印的 12 项检查里，**11 项会阻断**（silent / at_missing /
decision_missing / risk_missing / number_drift / at_summary_drift / broken_links / index_missing /
batch_missing / orphan_reports / committed_without_ledger）；**`no_commit` 为信息性输出，不计入退出码**——它列的是
「执行记录里还没有对应提交」的条目（未启动或合并提交），属正常状态。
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
    # ⑨ 有提交但账本缺项：提交说明里已实现，却没落 PROGRESS/TEST_MATRIX/RISK_REGISTER/UI_PARITY/
    # RELEASE_CHECKLIST —— 第九十九批新增（此前「执行记录或账本」二选一，7 条有提交的条目长期未落账）。
    committed_without_ledger = [r["item"] for r in rows if r["commit"] and not r["ledger"]]

    # 批次记录：提交说明里的「第N批」必须在 PROGRESS.md 落账（第五十六批新增——此前有 4 个批次漏记、1 条误插入表格）。
    # 只看本轮 M10 的提交（subject 含 `(M10)`）；历史 M1–M9 的「第N批」不在本检查范围。
    m10_subjects = [
        line
        for line in subprocess.run(
            ["git", "-C", str(ROOT), "log", "--format=%s", f"{BASELINE}..HEAD"],
            capture_output=True,
            text=True,
            check=False,
        ).stdout.splitlines()
        if "(M10)" in line
    ]
    # 第七十九批：取消「仅 HEAD 记号跳过」的例外——它会让每一批都留下一个「下一轮补登」的尾巴，
    # 实测已两次导致审计在下一批提交后失败。改为：**每批提交时把本批记号写进批次索引**
    # （SHA 可先写「(本提交)」），审计对所有记号一视同仁。
    batch_tokens = sorted(set(re.findall(r"第[一二三四五六七八九十百]+批", "\n".join(m10_subjects))))
    # 批次记录允许落在 PROGRESS.md 或 m10/README.md 的「批次索引」中。
    progress_for_batches = read(ROOT / "docs/goal/deepseek-harness-migration/PROGRESS.md") + "\n" + readme
    batch_missing = [token for token in batch_tokens if token not in progress_for_batches]

    # 风险登记：执行记录里提到的 R-xxx 必须在 RISK_REGISTER.md 有条目（否则是「报告里提了、账本没登」）。
    risk_tokens = set(re.findall(r"R-\d+", records))
    risk_register = read(ROOT / "docs/goal/deepseek-harness-migration/RISK_REGISTER.md")
    risk_missing = sorted(r for r in risk_tokens if r not in risk_register)

    # 数字一致性：PROGRESS 的「当前测试口径」必须与 TEST_MATRIX 最新一节的四组数字一致。
    matrix = read(ROOT / "docs/goal/deepseek-harness-migration/TEST_MATRIX.md")
    progress = read(ROOT / "docs/goal/deepseek-harness-migration/PROGRESS.md")

    def latest(lines, keyword, pattern):
        found = None
        for line in lines:
            if keyword in line:
                m = re.search(pattern, line)
                if m:
                    found = m.groups()
        return found

    specs = [
        ("runtime", "test/runtime", r"\*\*(\d+) pass / (\d+) skip / (\d+) fail"),
        ("server", "test/server", r"\*\*(\d+) pass / (\d+) todo / (\d+) fail"),
        ("app", "./octoapp", r"\*\*(\d+) pass / (\d+) fail / (\d+) errors"),
        ("desktop", "packages/desktop", r"\*\*(\d+) pass / (\d+) fail"),
    ]
    progress_block = progress.split("**当前测试口径（2026-12-18")[-1].split("\n\n")[0]
    # TEST_REPORT 的「当前口径」块若硬编码了四组数字，也必须与 TEST_MATRIX 最新一致（第五十四批新增）。
    report_text = read(ROOT / "docs/goal/deepseek-harness-migration/TEST_REPORT.md")
    report_block = ""
    if "当前口径" in report_text:
        report_block = report_text.split("当前口径", 1)[1].split("\n\n")[0]
    number_drift = []
    for name, keyword, pattern in specs:
        in_matrix = latest(matrix.split("\n"), keyword, pattern)
        in_progress = latest(progress_block.split("\n"), keyword, pattern)
        if in_matrix is None or in_progress is None:
            number_drift.append(f"{name}: 无法提取（TEST_MATRIX {in_matrix} / PROGRESS {in_progress}）")
            continue
        if in_matrix != in_progress:
            number_drift.append(f"{name}: TEST_MATRIX 最新 {in_matrix} ≠ PROGRESS {in_progress}")
        in_report = latest(report_block.split("\n"), keyword, pattern)
        if in_report is not None and in_report != in_matrix:
            number_drift.append(f"{name}: TEST_MATRIX 最新 {in_matrix} ≠ TEST_REPORT「当前口径」块 {in_report}")

    # 验收清单：任务书 §14 的 AT-xx 必须逐项出现在 m10/AT_CHECKLIST.md。
    book = read(BOOK)
    at_items = sorted(set(re.findall(r"AT-\d+", book)), key=lambda s: int(s.split("-")[1]))
    checklist = read(M10_DIR / "AT_CHECKLIST.md")
    at_missing = [at for at in at_items if at not in checklist]

    # 提交索引完整性：基线以来的每个提交都应出现在 README 的「提交说明索引」里（否则索引会悄悄过期）。
    # 只要求**实现类**提交（subject 以 `fix(` 开头）登记；`docs(` 提交不实现条目，不逐一登记。
    log_lines = subprocess.run(
        ["git", "-C", str(ROOT), "log", "--format=%h%x1f%s", f"{BASELINE}..HEAD"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.splitlines()
    shas = []
    for line in log_lines:
        if "\x1f" not in line:
            continue
        sha, subject = line.split("\x1f", 1)
        if subject.strip().startswith("fix("):
            shas.append(sha.strip())
    index_block = ""
    marker_match = re.search(r"commit-index:start -->(.*?)<!-- commit-index:end", read(M10_DIR / "README.md"), re.S)
    if marker_match:
        index_block = marker_match.group(1)
    index_missing = [sha for sha in shas if sha not in index_block]

    # 报告链接：账本/README 里提到的 `m10/*.md` 必须存在；m10/ 下的报告也不能是孤儿（无人引用）。
    haystack = readme + "\n" + ledgers + "\n" + records
    mentioned = set(re.findall(r"m10/([A-Za-z0-9_.\-]+\.md)", haystack))
    existing = {p.name for p in M10_DIR.glob("*.md")}
    broken_links = sorted(name for name in mentioned if name not in existing)
    orphan_reports = sorted(name for name in existing if name not in mentioned and name != "README.md")

    # AT 汇总计数：逐项状态与「汇总」小节的数字必须一致（防「改了行、忘了改汇总」）。
    at_rows = [line for line in checklist.split("\n") if re.match(r"\|\s*AT-\d+\s*\|", line)]
    counted = {"达成": 0, "部分达成": 0, "未执行": 0}
    for line in at_rows:
        if "**部分达成" in line:
            counted["部分达成"] += 1
        elif "**达成" in line:
            counted["达成"] += 1
        elif "**未执行" in line or "**BLOCKED" in line:
            counted["未执行"] += 1
    at_summary_drift = []
    for label in ("达成", "部分达成", "未执行"):
        m = re.search(rf"- \*\*{label}\*\*：[^\n]*（(\d+) 项）", checklist)
        if m is None:
            at_summary_drift.append(f"{label}: 汇总行缺失")
        elif int(m.group(1)) != counted[label]:
            at_summary_drift.append(f"{label}: 汇总 {m.group(1)} ≠ 逐项计数 {counted[label]}")
    if len(at_rows) != len(at_items):
        at_summary_drift.append(f"AT 行数 {len(at_rows)} ≠ 任务书 AT 数 {len(at_items)}")


    # 决策点：任务书 §16 的 D1…D11 必须在 DECISIONS_PENDING.md 或 PROGRESS.md 有执行记录。
    decisions = sorted({f"D{n}" for n in re.findall(r"\bD(\d{1,2})\b", book)}, key=lambda s: int(s[1:]))
    decisions = [d for d in decisions if int(d[1:]) <= 11]
    pending = read(M10_DIR / "DECISIONS_PENDING.md")
    # 记录里既可能写 D11 也可能写 D-11（任务书两种写法都有）→ 两种都算有记录。
    def has_record(d: str) -> bool:
        return d in pending or d in ledgers or f"{d[0]}-{d[1:]}" in pending or f"{d[0]}-{d[1:]}" in ledgers
    decision_missing = [d for d in decisions if not has_record(d)]

    if "--json" in sys.argv:
        print(
            json.dumps(
                {
                    "rows": rows,
                    "silent": silent,
                    "no_commit": no_commit,
                    "at_missing": at_missing,
                    "decision_missing": decision_missing,
                    "risk_missing": risk_missing,
                    "number_drift": number_drift,
                    "at_summary_drift": at_summary_drift,
                    "index_missing": index_missing,
                    "committed_without_ledger": committed_without_ledger,
                    "batch_missing": batch_missing,
                    "broken_links": broken_links,
                    "orphan_reports": orphan_reports,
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
        print(f"有提交但账本未落账：{len(committed_without_ledger)} → {committed_without_ledger if committed_without_ledger else '无'}")
        print(f"AT 清单缺项（任务书 §14 共 {len(at_items)} 项）：{len(at_missing)} → {at_missing if at_missing else '无'}")
        print(f"任务书决策点无执行记录（D1…D11 共 {len(decisions)} 项）：{len(decision_missing)} → {decision_missing if decision_missing else '无'}")
        print(f"执行记录提到但 RISK_REGISTER 未登记的风险：{len(risk_missing)} → {risk_missing if risk_missing else '无'}")
        print(f"PROGRESS 与 TEST_MATRIX 的测试数字漂移：{len(number_drift)} → {number_drift if number_drift else '无'}")
        print(f"AT 清单逐项状态与汇总计数不一致：{len(at_summary_drift)} → {at_summary_drift if at_summary_drift else '无'}")
        print(f"提交索引缺失的实现类提交（基线以来共 {len(shas)} 个 fix 提交）：{len(index_missing)} → {index_missing if index_missing else '无'}")
        print(f"提交说明提到但 PROGRESS / m10 README 未落账的批次（共 {len(batch_tokens)} 个批次）：{len(batch_missing)} → {batch_missing if batch_missing else '无'}")
        print(f"账本/README 引用了不存在的 m10 报告：{len(broken_links)} → {broken_links if broken_links else '无'}")
        print(f"m10/ 下无人引用的孤儿报告：{len(orphan_reports)} → {orphan_reports if orphan_reports else '无'}")

    # 孤儿报告也必须让审计失败（此前只打印、不计入退出码——第七十五批实测到一次静默漏登）。
    return 1 if (silent or at_missing or decision_missing or risk_missing or number_drift or at_summary_drift or broken_links or index_missing or batch_missing or orphan_reports or committed_without_ledger) else 0


if __name__ == "__main__":
    sys.exit(main())
